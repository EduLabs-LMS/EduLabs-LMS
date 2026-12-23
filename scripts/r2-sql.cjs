'use strict';
// The R2 migration against the real schema, in an in-memory PostgreSQL that exists only while this runs (PGlite, the same
// runtime as exam-sql-local.cjs). Nothing hosted is touched.
//   LMS_SQL_RUNTIME=.local/step03a/runtime/node_modules node scripts/r2-sql.cjs
// 1. Parity: inside the fixtures of the suites that have files, for every known path, identity and action, what the Storage
//    policies allow must equal what storage_access answers: before (policies) and after (the function).
// 2. Uploads that exist only on R2: recorded only with the server's proof and only by their owner, then completed by the
//    unchanged completion functions; refused otherwise.
const fs = require('node:fs'), path = require('node:path'), assert = require('node:assert/strict');
const runtime = path.resolve(process.env.LMS_SQL_RUNTIME || '.local/step03a/runtime/node_modules');
const { PGlite } = require(path.join(runtime, '@electric-sql/pglite'));
const read = (p) => fs.readFileSync(path.resolve(__dirname, '..', p), 'utf8');

/** `before`: stop ahead of this migration file (to compare with the schema as it was). */
async function build({ before } = {}) {
  const db = new PGlite();
  await db.exec("set timezone = 'UTC'"); // the suites assume hosted Supabase's UTC (docs/ai/TESTING.md)
  await db.exec(read('supabase/tests/local-bootstrap.sql'));
  for (const name of fs.readdirSync(path.resolve(__dirname, '..', 'supabase/migrations')).filter((n) => n.endsWith('.sql') && !(before && n >= before)).sort()) {
    if (name.endsWith('_complete_lesson_workflows.sql')) await db.exec(read('supabase/seed.sql'));
    // As the SQL runner does: two migrations rewrite data and have rows made before and checked after them.
    const around = name.endsWith('_course_content_tree.sql') ? 'course-content-rewrite' : name.endsWith('_homework_marks_immediate.sql') ? 'homework-marks' : null;
    if (around) await db.exec(read(`supabase/tests/${around}-before.sql`));
    try { await db.exec(read(`supabase/migrations/${name}`)); } catch (e) { throw new Error(`Migration ${name}: ${e.message}`, { cause: e }); }
    if (around) await db.exec(read(`supabase/tests/${around}-after.sql`));
  }
  // The homework suite expires a seeded enrollment "a second ago": it must not have been seeded within the last second.
  await new Promise((done) => setTimeout(done, 1500));
  return db;
}

// Run at chosen points inside a suite, then undone with its savepoint, so the suite carries on as if nothing happened.
const PROBE = `
savepoint r2_probe;
reset role;
create temp table r2_parity(bucket text, action text, who text, path text, policy boolean, function boolean);
do $probe$
declare who record; o record; act text; by_policy boolean; by_function boolean; claims text; n int;
begin
  -- A Storage row for every upload the fixtures know, so the policies have something to judge.
  insert into storage.objects(bucket_id,name,owner_id,metadata)
    select 'lms-course-media', m.object_path, 'x', '{"size":1,"mimetype":"image/png"}'::jsonb from public.media_assets m where m.bucket='lms-course-media' and m.storage_provider='supabase'
    union all select 'lms-homework', u.path, 'x', '{"size":1,"mimetype":"image/png"}'::jsonb from private.homework_uploads u
    union all select 'lms-exams', u.path, 'x', '{"size":1,"mimetype":"image/png"}'::jsonb from private.exam_uploads u
    union all select 'lms-avatars', a.object_path, 'x', '{"size":1,"mimetype":"image/webp"}'::jsonb from private.account_avatar_assets a
    on conflict (bucket_id,name) do nothing;
  for who in
    select e.subject as label, jsonb_build_object('iss',e.issuer,'sub',e.subject,'aud',coalesce(t.audience,'authenticated'),'role','authenticated',
      'auth_time',floor(extract(epoch from now()))::bigint,'email_verified',true) c
    from private.external_identities e left join private.trusted_issuers t on t.issuer=e.issuer and t.active
    -- The claims the suite holds right now carry any server proof it just made (avatar_upload, hw_upload).
    union all select 'current', nullif(current_setting('request.jwt.claims', true), '')::jsonb where nullif(current_setting('request.jwt.claims', true), '') is not null
    union all select 'stranger', jsonb_build_object('iss','https://gmvouqgjbtbkbhrdruzu.supabase.co/auth/v1','sub','99999999-9999-9999-9999-999999999999','aud','authenticated','role','authenticated')
  loop
    for o in select bucket_id, name from storage.objects where bucket_id like 'lms-%' loop
      foreach act in array array['read','insert','delete'] loop
        perform set_config('request.jwt.claims', who.c::text, true);
        -- By the policies: do the real operation as this person, then undo it.
        by_policy := false;
        begin
          if act = 'insert' then
            reset role; delete from storage.objects where bucket_id=o.bucket_id and name=o.name;
            set local role authenticated;
            insert into storage.objects(bucket_id,name,owner_id,metadata) values(o.bucket_id,o.name,who.c->>'sub','{}');
            by_policy := true;
          elsif act = 'read' then
            set local role authenticated;
            select count(*)>0 into by_policy from storage.objects where bucket_id=o.bucket_id and name=o.name;
          else
            set local role authenticated;
            delete from storage.objects where bucket_id=o.bucket_id and name=o.name;
            get diagnostics n = row_count; by_policy := n>0;
          end if;
          raise exception 'r2_probe_undo';
        exception when others then
          if sqlerrm <> 'r2_probe_undo' then by_policy := false; end if;
        end;
        reset role;
        by_function := false;
        begin
          set local role authenticated;
          by_function := public.storage_access(o.bucket_id, o.name, act);
          raise exception 'r2_probe_undo';
        exception when others then
          if sqlerrm <> 'r2_probe_undo' then raise; end if;
        end;
        reset role;
        insert into r2_parity values(o.bucket_id, act, who.label, o.name, by_policy, by_function);
      end loop;
    end loop;
  end loop;
end $probe$;
select bucket, action, count(*) filter (where policy)::int allowed, count(*) filter (where not policy)::int refused,
  count(*) filter (where policy is distinct from function)::int different from r2_parity group by 1,2 order by 1,2;
rollback to savepoint r2_probe;
release savepoint r2_probe;
`;

const SUITES = ['lessons', 'lesson-covers', 'homework', 'homework-rules', 'exams', 'account-profiles'];
/** Probe before every upload lands (pending: inserts allowed), after every archive or image deletion (deletes allowed), and at the end. */
function withProbes(sql) {
  const points = new Set([sql.lastIndexOf('rollback;')]);
  for (const m of sql.matchAll(/^insert into storage\.objects.*$/gm)) points.add(m.index);
  for (const m of sql.matchAll(/^select .*(?:'archive'|archive_unused_lesson_upload\(|homework_delete_images|commit-avatar|'remove-avatar').*;[ \t]*$/gm)) points.add(m.index + m[0].length);
  let out = sql;
  for (const at of [...points].sort((x, y) => y - x)) out = `${out.slice(0, at)}\n${PROBE}\n${out.slice(at)}`;
  return { sql: out, probes: points.size };
}

async function parity(db, log) {
  const totals = new Map();
  for (const suite of SUITES) {
    const { sql, probes } = withProbes(read(`supabase/tests/${suite}.sql`));
    const results = await db.exec(sql).catch((e) => { throw new Error(`Suite ${suite}: ${e.message}`, { cause: e }); });
    const rows = results.flatMap((r) => r.rows ?? []).filter((r) => 'different' in r);
    assert.ok(rows.length, `${suite}: the probe ran`);
    for (const r of rows) {
      const key = `${r.bucket} ${r.action}`;
      const t = totals.get(key) ?? { allowed: 0, refused: 0, different: 0 };
      totals.set(key, { allowed: t.allowed + r.allowed, refused: t.refused + r.refused, different: t.different + r.different });
    }
    const sum = (k) => rows.reduce((n, r) => n + r[k], 0);
    log(`parity ${suite} (${probes} points): ${sum('allowed')} allowed, ${sum('refused')} refused, ${sum('different')} different`);
  }
  return totals;
}

/**
 * The same suites with every upload they fake in Supabase made an R2-only upload instead: recorded through storage_record
 * with the server's proof. Their completion and permission checks must all still pass.
 */
const R2_PUT = `
create function pg_temp.r2_put(p_bucket text, p_name text, p_owner text, p_meta jsonb) returns void language plpgsql as $f$
declare before text := current_setting('request.jwt.claims');
begin
  perform set_config('request.jwt.claims', (before::jsonb || jsonb_build_object('r2_object', jsonb_build_object('bucket', p_bucket, 'name', p_name,
    'size', (p_meta->>'size')::bigint, 'mime', p_meta->>'mimetype', 'sha256', repeat('d', 64))))::text, true);
  perform public.storage_record(p_bucket, p_name);
  perform set_config('request.jwt.claims', before, true);
end $f$;
create function pg_temp.r2_put(p_bucket text, p_name text, p_meta jsonb) returns void language sql as $f$ select pg_temp.r2_put(p_bucket, p_name, null::text, p_meta) $f$;
-- What "can this person see the file in Storage?" becomes: a Storage row the policies show, or an R2 record the caller may read.
create function pg_temp.r2_records() returns table(bucket_id text, name text, owner_id text, metadata jsonb) language sql security definer as $f$
  select s.bucket_id, s.name, s.owner_id, s.metadata from private.stored_objects s $f$;
create function pg_temp.r2_objects() returns table(bucket_id text, name text, owner_id text, metadata jsonb) language sql security invoker as $f$
  select o.bucket_id, o.name, o.owner_id::text, o.metadata from storage.objects o
  union all select r.bucket_id, r.name, r.owner_id, r.metadata from pg_temp.r2_records() r where public.storage_access(r.bucket_id, r.name, 'read') $f$;
-- Where a suite swaps the stored file for another (the app cannot: R2 writes never overwrite), the record is swapped.
create function pg_temp.r2_replace(p_meta jsonb, p_name text) returns void language sql security definer as $f$
  update private.stored_objects set metadata = metadata || p_meta where name = p_name $f$;
grant execute on function pg_temp.r2_objects(), pg_temp.r2_records(), pg_temp.r2_replace(jsonb, text) to authenticated, anon;`;

function onR2Only(sql) {
  let moved = 0;
  // `values(...)` is passed on as it stands: three values (no owner) or four.
  const out = sql.replace(/^insert into storage\.objects\([^)]*\) values\((.*)\);[ \t]*$/gm, (_line, values) => {
    moved++;
    return `select pg_temp.r2_put(${values});`;
  });
  const swapped = out.replace(/^update storage\.objects set metadata=('[^']*') where name=(.*);[ \t]*$/gm, (_line, meta, name) => `select pg_temp.r2_replace(${meta}, ${name});`);
  // Deleting a file: the Storage row and, for an R2 file, storage_forget (which decides by the same delete rules).
  const dropped = swapped.replace(/^delete from storage\.objects where (.*);[ \t]*$/gm, (line, where) => `${line}\nselect public.storage_forget(r.bucket_id, r.name) from (select * from pg_temp.r2_records()) r where ${where};`);
  // Read checks ("from storage.objects" in a select) ask the same question of both places. Writes are left on the real table.
  const asked = dropped.replace(/(?<!delete )\bfrom storage\.objects\b/g, 'from pg_temp.r2_objects()');
  return { sql: asked.replace(/^begin;$/m, `begin;\n${R2_PUT}`), moved };
}

async function r2Only(db, log) {
  let checks = 0;
  for (const suite of ['lessons', 'lesson-covers', 'homework', 'homework-rules', 'exams', 'account-profiles']) {
    const { sql, moved } = onR2Only(read(`supabase/tests/${suite}.sql`));
    const extra = suite === 'lessons' ? read('supabase/tests/r2-only-uploads.sql') : '';
    const cut = sql.lastIndexOf('rollback;');
    const results = await db.exec(`${sql.slice(0, cut)}\n${extra}\nrollback;`).catch((e) => { throw new Error(`R2-only ${suite}: ${e.message}`, { cause: e }); });
    checks += results.flatMap((r) => r.rows ?? []).find((r) => 'r2_checks' in r)?.r2_checks ?? 0;
    log(`PASS ${suite} with ${moved} upload(s) only on R2`);
  }
  return checks;
}

async function main(log = console.log) {
  const db = await build();
  try {
    const totals = await parity(db, log);
    for (const [key, t] of [...totals].sort()) log(`  ${key}: ${t.allowed} allowed, ${t.refused} refused${t.different ? `, ${t.different} DIFFERENT` : ''}`);
    assert.equal([...totals.values()].reduce((n, t) => n + t.different, 0), 0, 'storage_access must answer exactly as the policies do');
    // Both answers must actually occur, or the comparison proves nothing.
    // (No suite reaches a state where the homework policies allow a delete, and no policy allows one for exam pictures.)
    for (const key of ['lms-course-media read', 'lms-course-media insert', 'lms-course-media delete', 'lms-homework read', 'lms-homework insert', 'lms-exams read', 'lms-exams insert', 'lms-avatars read', 'lms-avatars insert', 'lms-avatars delete']) {
      assert.ok(totals.get(key)?.allowed > 0 && totals.get(key)?.refused > 0, `${key}: both allowed and refused cases exist`);
    }
    const checks = await r2Only(db, log);
    assert.ok(checks >= 25, `the R2-only checks ran (${checks})`);
    log(`PASS ${checks} checks on recording and dropping R2-only files`);
    return totals;
  } finally { await db.close(); }
}
module.exports = { main, build };
if (require.main === module) main().catch((e) => { console.error(e.message); process.exitCode = 1; });
