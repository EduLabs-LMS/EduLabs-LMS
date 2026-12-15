// Track 5, part D1 (FIX_LIST group 5: A0-04, A3-02, A4-03, A4-04, A5-04, A5-10, A6a-11): the lock set of the course-run row and the Group rows.
// Static: the draft migration 20261218120000 is read as text. No git, no network, no database, no bash; paths are relative to the repository root.
// Behaviour against PostgreSQL is in supabase/tests/lock-set-run.sql and scripts/run-locks-concurrency.cjs (SQL runner).
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs');
const read = f => fs.readFileSync(f, 'utf8').replace(/\r\n/g, '\n');
const NAME = '20261218120000_run_locks.sql';
const sql = read('supabase/migrations/' + NAME), code = sql.replace(/--.*$/gm, '');

const FUNCTIONS = ['group_command(uuid,text,integer,jsonb)', 'materialize_group(uuid)', 'snapshot_group_roster(uuid)', 'live_class_open(uuid,boolean)', 'enforce_capacity()',
  'group_enrollment_interval()', 'student_administration(text,uuid,uuid,bigint,uuid,jsonb)', 'save_homework(uuid,uuid,uuid,uuid,bigint,jsonb,boolean)',
  'homework_work(uuid,text,uuid,bigint,jsonb)', 'exam_work(uuid,text,bigint,jsonb)', 'exam_materialize(uuid)'];

test('migration: LF, pinned as text, registered once, one transaction, a draft', () => {
  assert.ok(!fs.readFileSync('supabase/migrations/' + NAME, 'utf8').includes('\r'));
  assert.match(read('.gitattributes'), /^supabase\/migrations\/20261218120000_run_locks\.sql -text$/m);
  assert.equal((read('scripts/migrations.sha256').match(/^[0-9a-f]{64}  20261218120000_run_locks\.sql$/gm) || []).length, 1);
  assert.equal((code.match(/^begin;$/gm) || []).length, 1); assert.equal((code.match(/^commit;$/gm) || []).length, 1);
  assert.match(sql, /DRAFT: not applied/);
  for (const id of ['A0-04', 'A3-02', 'A4-03', 'A4-04', 'A5-04', 'A5-10', 'A6a-11']) assert.ok(sql.includes(id), id + ' is named');
});

test('migration: exactly the eleven functions are replaced, each once, all in schema private', () => {
  const defined = [...code.matchAll(/create or replace function ([a-z_]+)\.([a-z_]+)\(([^)]*)\)/gi)];
  assert.equal(defined.length, 11);
  assert.ok(defined.every(m => m[1] === 'private'), 'every function is private');
  const names = defined.map(m => m[2] + '(' + m[3].replace(/\s+/g, ' ').split(',').map(a => a.trim().split(' ').slice(-1)[0]).join(',') + ')');
  assert.equal(new Set(names).size, 11);
  assert.equal(defined.length, (sql.match(/^CREATE OR REPLACE FUNCTION /gm) || []).length + (sql.match(/^create or replace function /gm) || []).length);
  for (const f of FUNCTIONS) assert.ok(sql.includes('private.' + f.slice(0, f.indexOf('('))), f + ' is named');
});

test('migration: no grant, revoke, policy, table, trigger, column, data change, notify or lock_timeout', () => {
  const outside = code.replace(/\$function\$[\s\S]*?\$function\$/g, '');
  const statements = outside.split(';').map(s => s.trim().replace(/\s+/g, ' ')).filter(Boolean).map(s => s.replace(/^(create or replace function [^ ]+\(.*?\)).*$/i, 'create or replace function').toLowerCase());
  assert.deepEqual([...new Set(statements)].sort(), ['begin', 'commit', 'create or replace function'], 'only the transaction and the eleven function bodies');
  assert.doesNotMatch(outside, /\b(grant|revoke|drop|truncate|insert|delete|alter|comment|notify)\b/i);
  assert.doesNotMatch(code, /create (table|trigger|policy|index|view|type|extension)/i);
  assert.doesNotMatch(code, /lock_timeout/i, 'the lock timeout belongs to group 6 (A0-06, A6a-12)');
  assert.doesNotMatch(code, /\bfor\s+update\s+nowait\b|\bnowait\b|\bskip\s+locked\b/i);
});

test('migration: the run row is taken FOR NO KEY UPDATE or FOR KEY SHARE by the paths of A0-04 and A3-02, never FOR UPDATE', () => {
  assert.match(code, /p_action in \('add','remove','transfer','staff','unarchive'\) then perform 1 from public\.course_offerings where id=target for no key update;/);
  assert.doesNotMatch(code, /from public\.course_offerings where id=target for update/);
  assert.match(code, /p_action='request' then select \* into f from public\.course_offerings where id=f\.id for key share; else select \* into f from public\.course_offerings where id=f\.id for no key update;/);
  assert.doesNotMatch(code, /from public\.course_offerings where id=f\.id for update/);
  assert.match(code, /o\.id=new\.offering_id for no key update/, 'the capacity trigger');
  assert.match(code, /where id=new\.offering_id for no key update;\s*for m in select \* from public\.group_memberships where enrollment_id=new\.id and ends_at is null for no key update/, 'the enrollment trigger: run and memberships');
  assert.equal((code.match(/from public\.course_offerings (x |o )?where [^;]*for key share/g) || []).length >= 2, true, 'save_homework takes the run FOR KEY SHARE');
});

test('migration: group_command locks the Group and the session FOR NO KEY UPDATE, and a transfer takes its two Groups in ascending id order', () => {
  assert.match(code, /select \* into g from public\.study_groups where id=p_group for no key update;/);
  assert.match(code, /from public\.group_sessions where id=\(p_data->>'sessionId'\)::uuid and group_id=g\.id for no key update;/);
  assert.match(code, /lower_ < p_group and private\.can_manage_group\(lower_\) then perform 1 from public\.study_groups where id=lower_ and offering_id=target for update;/);
  const transfer = code.indexOf("perform 1 from public.study_groups where id=sid and offering_id=g.offering_id for update;");
  assert.ok(transfer > 0 && transfer < code.indexOf("'Target offering mismatch'", transfer), 'the target is locked before its state is read');
  assert.ok(code.indexOf('lower_ < p_group') < code.indexOf('for no key update;', code.indexOf('lower_ < p_group')), 'the lower Group first, then the caller\'s');
});

test('migration: reads stop taking write locks (A4-03) and a submission is checked before it is locked (A5-10)', () => {
  assert.match(code, /select \* into s from public\.group_sessions where id=p_session for key share;/, 'live_class_open');
  assert.match(code, /select \* into g from public\.study_groups where id=p_group;\s*if g\.id is null or g\.status<>'active' then return; end if;\s*if not exists\(select 1 from public\.group_schedules x/, 'materialize_group looks first');
  assert.match(code, /select \* into s from public\.group_sessions where id=p_session;\s*if s\.roster_at is not null then return; end if;/, 'snapshot_group_roster looks first');
  const hw = code.slice(code.indexOf('private.homework_work('));
  assert.ok(hw.indexOf("'Correction denied'") < hw.indexOf('from public.homework_submissions where id=p_submission and assignment_id=a.id for update'), 'the permission check comes before the lock');
});

test('migration: the exam start waits for no session edit and the 100-Group stop says so (A6a-11)', () => {
  assert.match(code, /where s\.id=sess for key share;/);
  assert.doesNotMatch(code, /where s\.id=sess for share;/);
  assert.match(code, /limit 101 loop/); assert.match(code, /raise warning 'Exam %: only the first 100 active Groups of the run were prepared; the others were not', p_exam; exit;/);
});

test('no earlier migration is edited: the four applied or earlier migrations keep their hashes, and this one is registered', () => {
  const pinned = new Map(read('scripts/migrations.sha256').split('\n').filter(l => /^[0-9a-f]{64}  /.test(l)).map(l => l.split(/\s+/).reverse()));
  assert.equal(pinned.get('20261214120000_student_move.sql'), 'f9b7dc72d02c85add1008b5dcb45c076e92330944a357fb7b5d64be1d67be969');
  assert.equal(pinned.get('20261215120000_report_reasons_div0.sql'), '3010191d055846d2762f66f50c38b8f82b6b6f16f26eade7e47721ad74b8c43b');
  assert.equal(pinned.get('20261216120000_website_off.sql'), '94e5d77597df63f5c6ad1640506ca5536982b86a5b3e4fd69057298a9d8c06f0');
  assert.equal(pinned.get('20261217120000_legacy_exams_drop.sql'), '1ae42495ad20de3939a6891021814fddef908f3ce918c62cf458290c19eb8746');
  assert.ok(pinned.has(NAME), 'this migration stays registered (part D2 adds the next one after it)');
});

test('the SQL runner registers the suite and the race, and group-move is not edited', () => {
  const runner = read('scripts/exam-sql-local.cjs');
  assert.match(runner, /'group-move','lock-set-run','lock-set-content',(?:'time-limits-fanout',)?(?:'enrollment-reports',)?(?:'worker-retention',)?(?:'support-push-email',)?(?:'single-fixes',)?(?:'demo-polish',)?'live-class'\]/);
  assert.match(runner, /'run-locks-concurrency'/);
  assert.ok(fs.existsSync('supabase/tests/lock-set-run.sql') && fs.existsSync('scripts/run-locks-concurrency.cjs'));
});
