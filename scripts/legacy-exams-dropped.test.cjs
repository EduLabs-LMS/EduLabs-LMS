// The legacy exam system is removed (FIX_LIST A6b-07, A6b-08, A6b-09; audit Part 6b; Track 10).
// Static: the migration 20261217120000 is read as text, the tree is walked with fs. No git, no network, no database, nothing outside the checkout.
// Behaviour against PostgreSQL is in supabase/tests/legacy-exams-dropped.sql.
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path');
const read = f => fs.readFileSync(f, 'utf8').replace(/\r\n/g, '\n');
const NAME = '20261217120000_legacy_exams_drop.sql';
const sql = read('supabase/migrations/' + NAME), code = sql.replace(/--.*$/gm, '');
// Statements at the top level: a dollar-quoted function body is one token, so the semicolons inside it do not split anything.
const bodies = [];
const flat = code.replace(/\$function\$[\s\S]*?\$function\$/g, m => { bodies.push(m); return '$BODY' + (bodies.length - 1) + '$'; });
const statements = flat.split(';').map(s => s.trim().replace(/\s+/g, ' ')).filter(Boolean);

const TABLES = ['public.assessment_responses', 'private.assessment_question_outcomes', 'private.exam_grade_changes', 'private.assessment_answer_keys', 'public.assessment_attempts', 'private.assessment_participations',
  'public.assessment_options', 'public.assessment_questions', 'public.offering_assessments', 'public.assessments'];

test('migration: LF, pinned as text, registered once, one transaction, a draft, ends with the schema reload', () => {
  assert.ok(!fs.readFileSync('supabase/migrations/' + NAME, 'utf8').includes('\r'));
  assert.match(read('.gitattributes'), /^supabase\/migrations\/20261217120000_legacy_exams_drop\.sql -text$/m);
  assert.equal((read('scripts/migrations.sha256').match(/^[0-9a-f]{64}  20261217120000_legacy_exams_drop\.sql$/gm) || []).length, 1);
  assert.equal((code.match(/^begin;$/gm) || []).length, 1); assert.equal((code.match(/^commit;$/gm) || []).length, 1);
  assert.match(sql, /DRAFT: not applied/); for (const id of ['A6b-07', 'A6b-08', 'A6b-09']) assert.match(sql, new RegExp(id));
  assert.match(code.trim(), /^begin;[\s\S]*notify pgrst,'reload schema';\s*commit;$/, 'ends with the notify, inside the transaction');
});

test('migration: no CASCADE, no "if exists" on any drop, and nothing else is dropped', () => {
  assert.doesNotMatch(flat, /\bcascade\b/i);
  const drops = statements.filter(s => /^drop /i.test(s));
  assert.ok(drops.length > 0);
  for (const d of drops) { assert.doesNotMatch(d, /if exists/i, d); assert.match(d, /^drop (table|function) /, d); }
  assert.doesNotMatch(flat, /\b(truncate|delete from|insert into|update [a-z_.]+ set|alter table|drop (view|policy|trigger|schema|type|column|constraint|index))\b/i, 'only create or replace, drop table, drop function, notify');
  assert.doesNotMatch(flat, /\bgrant\b|\brevoke\b/i, 'no privilege change: create or replace keeps the grants');
});

test('migration: the ten tables go, children first, then the functions, public wrappers before private definers', () => {
  const tableDrops = statements.filter(s => /^drop table /.test(s));
  const dropped = tableDrops.flatMap(s => s.replace(/^drop table /, '').split(',').map(x => x.trim()));
  assert.deepEqual(dropped, TABLES, 'the ten legacy tables, in this order');
  const order = statements.map(s => /^drop table /.test(s) ? 'T' : /^drop function /.test(s) ? 'F' : /^create or replace /i.test(s) ? 'C' : '-').join('');
  assert.match(order, /^-C+T+F+-+$/, 'begin, the shared pieces, the tables, the functions, then notify and commit');
  const fns = statements.filter(s => /^drop function /.test(s)).map(s => s.replace(/^drop function /, ''));
  assert.equal(fns.length, 77); assert.equal(new Set(fns).size, 77, 'none twice');
  const firstPrivate = fns.findIndex(f => f.startsWith('private.'));
  assert.equal(fns.filter(f => f.startsWith('public.')).length, 27); assert.equal(fns.filter(f => f.startsWith('private.')).length, 50);
  assert.ok(fns.slice(0, firstPrivate).every(f => f.startsWith('public.')) && fns.slice(firstPrivate).every(f => f.startsWith('private.')), 'public wrappers first');
  for (const f of fns) assert.match(f, /^(public|private)\.[a-z0-9_]+\([a-z0-9_ ,\[\]]*\)$/, 'a full signature: ' + f);
});

test('migration: every dropped table and function was created by an earlier migration; the shared pieces start from their latest definition', () => {
  const all = fs.readdirSync('supabase/migrations').filter(f => f.endsWith('.sql') && f < NAME).sort().map(f => read('supabase/migrations/' + f)).join('\n').replace(/\s+/g, ' ');
  for (const t of TABLES) assert.ok(new RegExp('create table (if not exists )?' + t.replace('.', '\\.') + '\\b').test(all) || new RegExp('create table (if not exists )?' + t.split('.')[1] + '\\b').test(all), t + ' is created earlier');
  for (const s of statements.filter(x => /^drop function /.test(x))) {
    const [schema, rest] = s.replace(/^drop function /, '').split('.'), name = rest.slice(0, rest.indexOf('('));
    // The public wrappers are generated by a loop (create or replace function public.<name> from a list of "name(args)"), so for them the name and argument list in the generator or a revoke is the evidence.
    const made = schema === 'private' ? new RegExp('create (or replace )?function private\\.' + name + '\\(').test(all) || new RegExp('alter function private\\.[a-z0-9_]+\\([^)]*\\) rename to ' + name + '\\b').test(all) : all.includes(name + '(') || all.includes('public.' + name + '(');
    assert.ok(made, s + ' is created earlier');
  }
  const header = sql.slice(0, sql.indexOf('begin;'));
  for (const piece of ['check_lms_integrity', 'can_upload_media', 'complete_media_upload', 'can_remove_lesson_upload', 'archive_unused_lesson_upload', 'notification_business_event', 'notification_link', 'demo_clear_core', 'expired_media_uploads']) {
    assert.match(header, new RegExp(piece), piece + ' is listed in the header with its starting migration');
    assert.ok(new RegExp('create or replace (function|view) private\\.' + piece + '\\b', 'i').test(code.replace(/\s+/g, ' ')), piece + ' is rewritten');
  }
  for (const m of header.matchAll(/(\d{14}_[a-z0-9_]+\.sql)/g)) assert.ok(fs.existsSync('supabase/migrations/' + m[1]), m[1] + ' exists');
});

test('migration: the shared pieces lose their legacy branch and keep their other branches', () => {
  const body = name => { const m = new RegExp('create or replace function private\\.' + name + '\\([\\s\\S]*?\\$function\\$;', 'i').exec(code); assert.ok(m, name); return m[0]; };
  for (const name of ['check_lms_integrity', 'can_upload_media', 'complete_media_upload', 'can_remove_lesson_upload', 'archive_unused_lesson_upload', 'notification_business_event', 'notification_link', 'demo_clear_core'])
    assert.doesNotMatch(body(name), /assessment|lms-submissions|offering_assessments/, name + ' no longer names a legacy object');
  assert.match(body('check_lms_integrity'), /tg_table_name='course_staff'[\s\S]*tg_table_name='offering_staff'[\s\S]*tg_table_name='course_offerings'[\s\S]*tg_table_name='lesson_progress'[\s\S]*tg_table_name='lesson_blocks'[\s\S]*tg_table_name='media_assets'/, 'the other branches stay');
  assert.match(body('can_upload_media'), /m\.bucket='lms-course-media'/); assert.match(body('complete_media_upload'), /m\.bucket='lms-course-media'/);
  assert.match(body('notification_business_event'), /tg_table_name='homework_corrections'[\s\S]*tg_table_name='group_sessions'/, 'the homework and group branches stay');
  assert.match(body('notification_link'), /private\.exam_results[\s\S]*private\.exam_released/, 'the new exam result link stays');
  assert.match(body('demo_clear_core'), /private\.exam_attempts[\s\S]*'exams from real people'/, 'the new exam blockers stay');
  const view = /create or replace view private\.expired_media_uploads[\s\S]*?;/.exec(code)[0];
  assert.match(view, /security_invoker=true/); assert.doesNotMatch(view, /assessment/);
  // No exam_* function is created, replaced or dropped except the three legacy-rooted ones.
  const touched = [...code.matchAll(/(?:create or replace function|drop function) (?:public|private)\.(exam_[a-z0-9_]+)/gi)].map(m => m[1]).sort();
  assert.deepEqual(touched, ['exam_enrolled', 'exam_integrity', 'exam_state'], 'only exam_enrolled, exam_integrity and exam_state (the legacy ones) are dropped');
});

test('the SQL proof suite lists the same 77 functions as the migration, and is wired into the runner', () => {
  const fns = statements.filter(x => /^drop function /.test(x)).map(s => s.replace(/^drop function /, '')).sort();
  const suite = read('supabase/tests/legacy-exams-dropped.sql');
  const listed = [...suite.slice(suite.indexOf('create temp table lea_functions'), suite.indexOf("select pg_temp.ok((select count(*)=77")).matchAll(/\('((?:public|private)\.[^']+)'\)/g)].map(m => m[1]).sort();
  assert.deepEqual(listed, fns);
  const runner = read('scripts/exam-sql-local.cjs');
  assert.match(runner, /'legacy-exams-dropped'/);
  for (const gone of ['exam-attempts-results', 'exam-authoring', 'exam-completion']) assert.doesNotMatch(runner, new RegExp("'" + gone + "'"), gone + ' is no longer a suite');
  assert.doesNotMatch(runner, /assessment_attempts/, 'the rollback baseline counts the new exam attempts');
  assert.match(runner, /count\(\*\)::int n from private\.exam_attempts/);
  assert.match(read('package.json'), /scripts\/legacy-exams-dropped\.test\.cjs/);
});

test('the deleted files stay deleted', () => {
  const gone = [
    'app/api/secure-exams', 'server/http/retired-route.ts', 'server/http/exam-runner.ts',
    'server/services/exam-runner.ts', 'server/services/exam-grading.ts', 'server/services/exam-authoring.ts', 'server/services/exam-security.ts', 'server/services/lms-staging.ts',
    'server/repositories/exam-security.ts', 'server/repositories/exams.ts', 'server/repositories/lms.ts',
    'shared/exams.ts', 'shared/contracts/exams.ts', 'shared/contracts/exam-security.ts', 'shared/contracts/exam-authoring.ts', 'shared/contracts/exam-listing.ts', 'shared/contracts/lms.ts',
    'frontend/features/exams',
    'scripts/exam-runner.test.cjs', 'scripts/exam-security.test.cjs', 'scripts/exam-concurrency.cjs', 'scripts/exam-deadline.cjs',
    'supabase/tests/exam-attempts-results.sql', 'supabase/tests/exam-authoring.sql', 'supabase/tests/exam-completion.sql',
  ];
  for (const f of gone) assert.equal(fs.existsSync(f), false, f + ' stays deleted');
  const pkg = read('package.json');
  for (const f of ['exam-runner.test.cjs', 'exam-security.test.cjs']) assert.doesNotMatch(pkg, new RegExp(f), f + ' is not in test:files');
});

test('no code, locale or seed names a legacy object; the middleware 410 for /api/secure-exams stays', () => {
  const files = [];
  const walk = d => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else if (/\.(ts|tsx|sql)$/.test(e.name)) files.push(p); } };
  for (const d of ['app', 'frontend', 'server', 'shared']) walk(d);
  files.push('middleware.ts', 'supabase/seed.sql');
  const words = /assessment_|offering_assessments|public\.assessments|from\('assessments'\)|lms-submissions|get_exam_summaries|exam_grade_changes|secure-exams/;
  const hits = [];
  for (const f of files) { const t = read(f).split('\n'); t.forEach((l, i) => { if (words.test(l)) hits.push(f + ':' + (i + 1) + ' ' + l.trim().slice(0, 100)); }); }
  const other = hits.filter(h => !h.startsWith('middleware.ts:'));
  assert.deepEqual(other, [], 'only middleware.ts may name a legacy object (the 410 rule):\n' + other.join('\n'));
  const mw = hits.filter(h => h.startsWith('middleware.ts:'));
  assert.ok(mw.length >= 1 && mw.every(h => /secure-exams/.test(h) && !/lms-submissions|assessment/.test(h)), 'the middleware names only the 410 rule: ' + mw.join(' | '));
  assert.match(read('middleware.ts'), /path === '\/api\/secure-exams' \|\| path\.startsWith\('\/api\/secure-exams\/'\)\) return NextResponse\.json\(\{ error: 'This exam route has been retired\.' \}, \{ status: 410/);
  // The seed has no legacy quiz any more (the new exams have their own fixtures in their suites).
  assert.doesNotMatch(read('supabase/seed.sql'), /Electricity Quiz|70000000-0000-0000-0000-000000000001|a0000000-0000-0000-0000-000000000001/);
});

test('shared/contracts/database.types.ts has no legacy table or function', () => {
  const t = read('shared/contracts/database.types.ts');
  assert.doesNotMatch(t, /assessment|offering_assessments|exam_grade_changes|get_exam_summaries|get_exam_review|save_exam_definition|clone_exam_schedule|sync_exam_participation|decide_exam_retry|release_exam_(result|review)\b|get_exam_(definition|grad|attempt|submission)/);
  for (const keep of ['exam_save', 'exam_lifecycle', 'exam_student_list', 'exam_get']) assert.match(t, new RegExp('\\b' + keep + ':'), keep + ' (new exams) stays');
});
