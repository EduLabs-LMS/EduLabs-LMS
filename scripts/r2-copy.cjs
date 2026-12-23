'use strict';
// Copies every stored file from Supabase Storage to R2 and checks each one by size and SHA-256 (docs/ai/R2-STORAGE.md).
// Safe to run again: objects already copied and unchanged are not downloaded again. Operator only.
//
//   node scripts/r2-copy.cjs --dry-run            what would be copied; writes nothing
//   node scripts/r2-copy.cjs                      copy and check
//   node scripts/r2-copy.cjs --verify             also download and compare everything already copied
//   node scripts/r2-copy.cjs --prune-orphans      also delete R2 files that neither Supabase nor the database knows
//   node scripts/r2-copy.cjs --restore            put files that exist only on R2 back into Supabase (before going to off)
//   --no-register     do not record copied files in the database (only before the migration is applied)
//   --force           prune even when most of a bucket would go
//   --report <file>   where to write the report (default r2-copy-report.json)
//
// Environment: NEXT_PUBLIC_SUPABASE_URL, LMS_MAINTENANCE_SECRET_KEY, R2_ENDPOINT, R2_BUCKET, R2_ACCESS_KEY_ID,
// R2_SECRET_ACCESS_KEY. Nothing is printed or reported but bucket names, object paths (ids), sizes and hashes.
const fs = require('node:fs');
const loadTs = require('./lib/load-server-ts.cjs');

const BUCKETS = ['lms-course-media', 'lms-submissions', 'lms-homework', 'lms-exams', 'lms-avatars', 'lms-website-assets'];
/** An R2 object with no source is pruned only when it is this much older than the run: an upload may be under way. */
const ORPHAN_AGE_MS = 3600 * 1000;

/** The database's record of files (service role; migration 20261231160000). */
function registryOf(client) {
  const call = async (name, args) => {
    const { data, error } = await client.rpc(name, args);
    if (error) throw new Error(`${name} failed (${error.code ?? 'no code'}): is the migration applied?`);
    return data;
  };
  return {
    register: (bucket, name, sha256) => call('storage_register', { p_bucket: bucket, p_name: name, p_sha256: sha256 }),
    async registered(bucket) {
      const out = new Map();
      for (let after = ''; ;) {
        const page = await call('storage_registered', { p_bucket: bucket, p_after: after, p_limit: 1000 });
        for (const row of page) out.set(row.name, { size: Number(row.size), sha256: row.sha256, type: row.mimetype });
        if (page.length < 1000) return out;
        after = page[page.length - 1].name;
      }
    },
  };
}

/** Every object of one Supabase bucket, folders walked. Throws if any page cannot be read: a partial list is never used. */
async function listSource(storage, bucket) {
  const out = [];
  const folders = [''];
  while (folders.length) {
    const folder = folders.pop();
    for (let offset = 0; ; offset += 1000) {
      const { data, error } = await storage.from(bucket).list(folder, { limit: 1000, offset, sortBy: { column: 'name', order: 'asc' } });
      if (error || !data) throw new Error(`Cannot list ${bucket}/${folder}`);
      for (const item of data) {
        const path = folder ? `${folder}/${item.name}` : item.name;
        if (item.id === null) folders.push(path);
        else out.push({ path, size: Number(item.metadata?.size), type: item.metadata?.mimetype || 'application/octet-stream', tag: String(item.metadata?.eTag ?? item.updated_at ?? '').replace(/[^\w.:-]/g, '') });
      }
      if (data.length < 1000) break;
    }
  }
  return out;
}

async function copyOne(storage, s3, bucket, object, { dryRun, verify }) {
  const key = `${bucket}/${object.path}`;
  const there = await s3.head(key);
  const looksDone = there && there.size === object.size && there.sha256 && there.sourceTag === object.tag;
  if (looksDone && !verify) return { status: 'present', sha256: there.sha256 };
  if (dryRun) return { status: looksDone ? 'present' : 'would-copy' };

  const { data, error } = await storage.from(bucket).download(object.path);
  if (error || !data) return { status: 'failed', reason: 'cannot download from Supabase' };
  const bytes = new Uint8Array(await data.arrayBuffer());
  if (bytes.length !== object.size) return { status: 'failed', reason: `Supabase returned ${bytes.length} bytes, it lists ${object.size}` };
  const hash = s3.sha256(bytes);
  if (looksDone) {
    const copy = await s3.get(key);
    if (copy && copy.length === bytes.length && s3.sha256(copy) === hash) return { status: 'verified', sha256: hash };
  }
  await s3.put(key, bytes, object.type, { sourceTag: object.tag });
  const copy = await s3.get(key);
  if (!copy || copy.length !== bytes.length || s3.sha256(copy) !== hash) return { status: 'mismatch', reason: 'the copy read back differs', sha256: hash };
  return { status: looksDone ? 'repaired' : 'copied', sha256: hash };
}

/** A file the database knows and Supabase no longer lists: it must be on R2, whole. */
async function checkRecorded(s3, bucket, name, record, verify) {
  const key = `${bucket}/${name}`;
  const there = await s3.head(key);
  if (!there || there.size !== record.size) return { status: 'missing', reason: there ? 'the R2 copy has another size' : 'recorded, but not on R2' };
  if (verify && record.sha256) {
    const copy = await s3.get(key);
    if (!copy || s3.sha256(copy) !== record.sha256) return { status: 'mismatch', reason: 'the R2 file differs from its record' };
  }
  return { status: 'r2-only' };
}

async function restoreOne(storage, s3, bucket, name, record, dryRun) {
  if (dryRun) return { status: 'would-restore' };
  const bytes = await s3.get(`${bucket}/${name}`);
  if (!bytes || bytes.length !== record.size) return { status: 'missing', reason: 'cannot restore: not whole on R2' };
  const { error } = await storage.from(bucket).upload(name, bytes, { contentType: record.type || 'application/octet-stream', upsert: false });
  return error ? { status: 'failed', reason: 'Supabase refused the restore' } : { status: 'restored' };
}

/**
 * `registry` (null = do not use): copied files are recorded in the database, so they stay known after the Supabase buckets
 * are emptied, and files uploaded straight to R2 are not mistaken for leftovers.
 */
async function copyAll({ storage, s3, registry = null, buckets = BUCKETS, dryRun = false, verify = false, restore = false, pruneOrphans = false, force = false, now = Date.now(), log = () => {} }) {
  const report = { startedAt: new Date(now).toISOString(), mode: dryRun ? 'dry-run' : restore ? 'restore' : verify ? 'copy and verify' : 'copy', totals: {}, problems: [], orphans: [], clean: false };
  const count = (status, size = 0) => {
    const t = (report.totals[status] ??= { objects: 0, bytes: 0 });
    t.objects++;
    t.bytes += size;
  };
  const problem = (entry, size) => { count(entry.status, size); report.problems.push(entry); };
  for (const bucket of buckets) {
    let source, recorded = new Map();
    try {
      source = await listSource(storage, bucket);
      if (registry) recorded = await registry.registered(bucket);
    } catch (err) {
      problem({ bucket, status: 'failed', reason: err.message });
      continue; // without both lists nothing may be called an orphan
    }
    log(`${bucket}: ${source.length} object(s) in Supabase, ${recorded.size} recorded`);
    for (const object of source) {
      let result;
      try { result = await copyOne(storage, s3, bucket, object, { dryRun, verify }); } catch (err) { result = { status: 'failed', reason: err.message }; }
      count(result.status, object.size);
      if (result.status === 'failed' || result.status === 'mismatch' || result.status === 'repaired') report.problems.push({ bucket, path: object.path, size: object.size, ...result });
      if (registry && !dryRun && result.sha256 && result.status !== 'mismatch') {
        try {
          if (!(await registry.register(bucket, object.path, result.sha256))) problem({ bucket, path: object.path, status: 'unregistered', reason: 'the database has no such file' });
        } catch (err) { problem({ bucket, path: object.path, status: 'unregistered', reason: err.message }); }
      }
    }
    const listed = new Set(source.map((o) => o.path));
    for (const [name, record] of recorded) {
      if (listed.has(name)) continue;
      let result;
      try { result = restore ? await restoreOne(storage, s3, bucket, name, record, dryRun) : await checkRecorded(s3, bucket, name, record, verify); } catch (err) { result = { status: 'failed', reason: err.message }; }
      if (['missing', 'mismatch', 'failed'].includes(result.status)) problem({ bucket, path: name, ...result }, record.size);
      else count(result.status, record.size);
    }
    // Files on R2 that nothing knows: deleted in the app or by retention, or an upload that was never finished.
    const known = new Set([...listed, ...recorded.keys()].map((n) => `${bucket}/${n}`));
    const all = await s3.list(`${bucket}/`);
    const orphans = all.filter((o) => !known.has(o.key));
    // Nothing known, or most of a bucket unknown, looks like a wrong project or key rather than a clean-up.
    const suspicious = known.size === 0 || (orphans.length > 20 && orphans.length > all.length / 2);
    if (pruneOrphans && suspicious && orphans.length && !force) report.problems.push({ bucket, status: 'warning', reason: `not pruned: ${orphans.length} of ${all.length} files are unknown (--force if that is right)` });
    for (const orphan of orphans) {
      const prune = pruneOrphans && !dryRun && (!suspicious || force) && orphan.modified > 0 && now - orphan.modified > ORPHAN_AGE_MS;
      if (prune) await s3.remove(orphan.key);
      report.orphans.push({ key: orphan.key, size: orphan.size, pruned: prune });
    }
  }
  const bad = ['failed', 'mismatch', 'missing', 'unregistered', 'would-copy'].reduce((n, k) => n + (report.totals[k]?.objects ?? 0), 0);
  report.clean = !dryRun && bad === 0;
  report.finishedAt = new Date().toISOString();
  return report;
}

async function main(argv, env) {
  const known = new Set(['--dry-run', '--verify', '--prune-orphans', '--restore', '--no-register', '--force', '--report']);
  for (let i = 0; i < argv.length; i++) {
    if (!known.has(argv[i])) throw new Error(`Unknown option ${argv[i]}`);
    if (argv[i] === '--report') i++;
  }
  const need = ['NEXT_PUBLIC_SUPABASE_URL', 'LMS_MAINTENANCE_SECRET_KEY', 'R2_ENDPOINT', 'R2_BUCKET', 'R2_ACCESS_KEY_ID', 'R2_SECRET_ACCESS_KEY'];
  const missing = need.filter((n) => !env[n]);
  if (missing.length) throw new Error(`Missing: ${missing.join(', ')}`);
  const { createClient } = require('@supabase/supabase-js');
  const { createS3 } = loadTs('server/storage/s3.ts');
  const client = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.LMS_MAINTENANCE_SECRET_KEY, { auth: { persistSession: false, autoRefreshToken: false } });
  const s3 = createS3({ endpoint: env.R2_ENDPOINT, bucket: env.R2_BUCKET, accessKeyId: env.R2_ACCESS_KEY_ID, secretAccessKey: env.R2_SECRET_ACCESS_KEY });
  console.log(`From ${new URL(env.NEXT_PUBLIC_SUPABASE_URL).host} to R2 bucket ${env.R2_BUCKET}${argv.includes('--dry-run') ? ' (dry run)' : ''}`);
  const listed = await client.storage.listBuckets();
  const extra = (listed.data ?? []).map((b) => b.name).filter((n) => !BUCKETS.includes(n));
  const has = (flag) => argv.includes(flag);
  const report = await copyAll({ storage: client.storage, s3, registry: has('--no-register') ? null : registryOf(client), dryRun: has('--dry-run'), verify: has('--verify'), restore: has('--restore'), pruneOrphans: has('--prune-orphans'), force: has('--force'), log: console.log });
  if (listed.error) report.problems.push({ status: 'warning', reason: 'could not list Supabase buckets to check none is missed' });
  if (extra.length) { report.problems.push({ status: 'failed', reason: `buckets this script does not copy: ${extra.join(', ')}` }); report.clean = false; }
  const file = argv.includes('--report') ? argv[argv.indexOf('--report') + 1] : 'r2-copy-report.json';
  fs.writeFileSync(file, JSON.stringify(report, null, 2), { mode: 0o600 });
  console.log(JSON.stringify(report.totals));
  console.log(`${report.problems.length} problem(s), ${report.orphans.length} orphan(s). ${report.clean ? 'CLEAN' : 'NOT CLEAN'}. Report: ${file}`);
  if (!report.clean && !argv.includes('--dry-run')) process.exitCode = 1;
}

module.exports = { copyAll, listSource, registryOf, main, BUCKETS };
if (require.main === module) main(process.argv.slice(2), process.env).catch((err) => { console.error(err.message); process.exitCode = 1; });
