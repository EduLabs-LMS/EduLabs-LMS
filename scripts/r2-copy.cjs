'use strict';
// Copies every stored file from Supabase Storage to R2 and checks each one by size and SHA-256 (docs/ai/R2-STORAGE.md).
// Safe to run again: objects already copied and unchanged are not downloaded again. Operator only.
//
//   node scripts/r2-copy.cjs --dry-run            what would be copied; writes nothing
//   node scripts/r2-copy.cjs                      copy and check
//   node scripts/r2-copy.cjs --verify             also download and compare everything already copied
//   node scripts/r2-copy.cjs --prune-orphans      also delete R2 copies of files that no longer exist in Supabase
//   --report <file>   where to write the report (default r2-copy-report.json)
//
// Environment: NEXT_PUBLIC_SUPABASE_URL, LMS_MAINTENANCE_SECRET_KEY, R2_ENDPOINT, R2_BUCKET, R2_ACCESS_KEY_ID,
// R2_SECRET_ACCESS_KEY. Nothing is printed or reported but bucket names, object paths (ids), sizes and hashes.
const fs = require('node:fs');
const loadTs = require('./lib/load-server-ts.cjs');

const BUCKETS = ['lms-course-media', 'lms-submissions', 'lms-homework', 'lms-exams', 'lms-avatars', 'lms-website-assets'];
/** An R2 object with no source is pruned only when it is this much older than the run: an upload may be under way. */
const ORPHAN_AGE_MS = 3600 * 1000;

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

async function copyAll({ storage, s3, buckets = BUCKETS, dryRun = false, verify = false, pruneOrphans = false, now = Date.now(), log = () => {} }) {
  const report = { startedAt: new Date(now).toISOString(), mode: dryRun ? 'dry-run' : verify ? 'copy and verify' : 'copy', totals: {}, problems: [], orphans: [], clean: false };
  const count = (status, size = 0) => {
    const t = (report.totals[status] ??= { objects: 0, bytes: 0 });
    t.objects++;
    t.bytes += size;
  };
  for (const bucket of buckets) {
    let source;
    try { source = await listSource(storage, bucket); } catch (err) {
      report.problems.push({ bucket, status: 'failed', reason: err.message });
      count('failed');
      continue;
    }
    log(`${bucket}: ${source.length} object(s)`);
    for (const object of source) {
      let result;
      try { result = await copyOne(storage, s3, bucket, object, { dryRun, verify }); } catch (err) { result = { status: 'failed', reason: err.message }; }
      count(result.status, object.size);
      if (result.status === 'failed' || result.status === 'mismatch' || result.status === 'repaired') report.problems.push({ bucket, path: object.path, size: object.size, ...result });
    }
    // Copies whose source is gone (deleted in the app, or by retention).
    const known = new Set(source.map((o) => `${bucket}/${o.path}`));
    const orphans = (await s3.list(`${bucket}/`)).filter((o) => !known.has(o.key));
    for (const orphan of orphans) {
      // An empty source list with copies present looks like a wrong project or key, not like 'everything was deleted'.
      const prune = pruneOrphans && !dryRun && source.length > 0 && orphan.modified > 0 && now - orphan.modified > ORPHAN_AGE_MS;
      if (prune) await s3.remove(orphan.key);
      report.orphans.push({ key: orphan.key, size: orphan.size, pruned: prune });
    }
  }
  const bad = (report.totals.failed?.objects ?? 0) + (report.totals.mismatch?.objects ?? 0) + (report.totals['would-copy']?.objects ?? 0);
  report.clean = !dryRun && bad === 0;
  report.finishedAt = new Date().toISOString();
  return report;
}

async function main(argv, env) {
  const known = new Set(['--dry-run', '--verify', '--prune-orphans', '--report']);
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
  const report = await copyAll({ storage: client.storage, s3, dryRun: argv.includes('--dry-run'), verify: argv.includes('--verify'), pruneOrphans: argv.includes('--prune-orphans'), log: console.log });
  if (listed.error) report.problems.push({ status: 'warning', reason: 'could not list Supabase buckets to check none is missed' });
  if (extra.length) { report.problems.push({ status: 'failed', reason: `buckets this script does not copy: ${extra.join(', ')}` }); report.clean = false; }
  const file = argv.includes('--report') ? argv[argv.indexOf('--report') + 1] : 'r2-copy-report.json';
  fs.writeFileSync(file, JSON.stringify(report, null, 2), { mode: 0o600 });
  console.log(JSON.stringify(report.totals));
  console.log(`${report.problems.length} problem(s), ${report.orphans.length} orphan(s). ${report.clean ? 'CLEAN' : 'NOT CLEAN'}. Report: ${file}`);
  if (!report.clean && !argv.includes('--dry-run')) process.exitCode = 1;
}

module.exports = { copyAll, listSource, main, BUCKETS };
if (require.main === module) main(process.argv.slice(2), process.env).catch((err) => { console.error(err.message); process.exitCode = 1; });
