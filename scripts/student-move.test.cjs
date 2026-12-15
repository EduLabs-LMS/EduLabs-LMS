// Moving a student between Groups (claude/student-move-01): draft migration 20261214120000 statically (the read, its privileges, group_command
// untouched, demo seed 11's two bodies equal to seed 10's except the stated change), and the groups route and service on a fake database: the
// 'move-targets' view, the move, the repeated move ("already moved"), and each database refusal with its reason and its words in English and Arabic.
// Fast, static, no git. Behaviour against PostgreSQL is in supabase/tests/group-move.sql.
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), vm = require('node:vm'), ts = require('typescript');
const { load } = require('./localization-test-loader.cjs');
const read = f => fs.readFileSync(f, 'utf8').replace(/\r\n/g, '\n');

const NAME = '20261214120000_student_move.sql';
const sql = read('supabase/migrations/' + NAME), code = sql.replace(/--.*$/gm, '');
const body = (src, start) => { const i = src.indexOf(start); assert.ok(i >= 0, start); return src.slice(i, src.indexOf('end $$;', i) + 'end $$;'.length); };
const PREVIOUS = read('supabase/migrations/20261213120000_helper.sql');

// ------------------------------------------------------------------ the migration
test('migration: LF only, pinned as text, registered once, one transaction, no auth.uid, a draft', () => {
  assert.ok(!sql.includes('\r'), 'the staging manager hashes the Git blob');
  assert.match(read('.gitattributes'), /^supabase\/migrations\/20261214120000_student_move\.sql -text$/m);
  assert.equal((read('scripts/migrations.sha256').match(/^[0-9a-f]{64}  20261214120000_student_move\.sql$/gm) || []).length, 1, 'one line in the migration registry');
  assert.match(code, /^\s*begin;/); assert.match(code, /commit;\s*$/);
  assert.equal((code.match(/^begin;$/gm) || []).length, 1); assert.equal((code.match(/^commit;$/gm) || []).length, 1);
  assert.doesNotMatch(code, /auth\.uid/);
  assert.match(sql, /^-- [^\n]*DRAFT: not applied anywhere/m);
});

test('migration: only the read, the two demo functions and the two Group reports change; group_command and its locking are untouched; no table', () => {
  const functions = [...code.matchAll(/create or replace function ([a-z_]+\.[a-z_]+)\(/g)].map(m => m[1]).sort();
  assert.deepEqual(functions, ['private.demo_fill_core', 'private.group_move_targets', 'private.platform_demo_status', 'private.report_group', 'private.report_groups', 'private.report_moved_out', 'public.group_move_targets']);
  assert.doesNotMatch(code, /group_command/, 'the move is group_command\'s transfer as it is');
  assert.doesNotMatch(code, /create table|alter table|drop |create policy|create trigger/i);
});

test('migration: the read is a stable private definer with the empty search path, the caller from current_app_user_id, writing nothing', () => {
  const read_ = body(code, 'create or replace function private.group_move_targets(');
  assert.match(read_, /^create or replace function private\.group_move_targets\(p_group uuid,p_user uuid\) returns jsonb\nlanguage plpgsql stable security definer set search_path='' as \$\$/);
  assert.match(read_, /u uuid := private\.current_app_user_id\(\)/);
  assert.match(read_, /not private\.can_manage_group\(p_group\) then raise exception 'Group unavailable' using errcode='42501'/, 'the same check transfer makes');
  assert.match(read_, /raise exception 'Membership changed' using errcode='PT409'/, 'a student who is not in the Group: transfer\'s own answer');
  assert.match(read_, /private\.can_manage_group\(x\.id\)/, 'only Groups the caller manages are listed');
  assert.match(read_, /'examOpen',x\.exam_open,/, 'each target says whether one of its exam windows is open now (the dialog warns)');
  assert.match(read_, /'sourceOpen',x\.source_open,'tryInProgress',x\.in_progress/, 'the exams the dialog warns about');
  assert.match(read_, /e\.status='published' and e\.kind='online' and e\.timing='per_group'/, 'per-Group online exams only: a same-time exam does not change with a move');
  assert.doesNotMatch(read_, /\b(insert|update|delete)\s|materialize_group|for update/i, 'reads only, locks nothing');
  assert.match(code, /alter function private\.group_move_targets\(uuid,uuid\) owner to postgres;/);
  assert.match(code, /revoke all on function private\.group_move_targets\(uuid,uuid\) from public,anon;\ngrant execute on function private\.group_move_targets\(uuid,uuid\) to authenticated;/);
  assert.match(code, /create or replace function public\.group_move_targets\(p_group uuid,p_user uuid\) returns jsonb\nlanguage sql stable security invoker set search_path='' as \$\$ select private\.group_move_targets\(p_group,p_user\) \$\$;/);
  assert.match(code, /revoke all on function public\.group_move_targets\(uuid,uuid\) from public,anon;\ngrant execute on function public\.group_move_targets\(uuid,uuid\) to authenticated;/);
  assert.doesNotMatch(code, /grant [^;]*to [^;]*anon/, 'nothing is granted to anon');
});

// The method of scripts/helper.test.cjs: take the added block out and put the version back; what is left is the previous body byte for byte.
test('migration: demo_fill_core is the 20261213120000 body byte for byte plus the move block, with the version 11', () => {
  const before = body(PREVIOUS, 'create or replace function private.demo_fill_core(');
  const after = body(sql, 'create or replace function private.demo_fill_core(');
  const start = after.indexOf(' -- Seed version 11 (student move)'), end = after.indexOf(' update private.demo_spaces set seed_version=11,');
  assert.ok(start > 0 && end > start, 'the block sits right before the version is stored');
  const block = after.slice(start, end);
  assert.match(block, /pid := studs_\[14\]; st := now\(\)-interval '14 days';/, 'Demo Student 14, fourteen days before the Fill');
  assert.match(block, /update public\.group_memberships set ends_at=st where id=mid;/);
  assert.match(block, /insert into public\.group_memberships\(group_id,offering_id,user_id,enrollment_id,starts_at,created_by\)\n  values\(g2,off_id,pid,eid,st,v_owner\) returning id into mid;/);
  assert.match(block, /perform private\.demo_track\(p_org,'student_move','group_memberships',mid\);/, 'the new membership is recorded, so Clear removes it');
  assert.match(block, /'transfer','Moved to the online Group for the evening timetable'/); assert.match(block, /'transfer_in','Moved to the online Group for the evening timetable'/);
  const back = after.replace(block, '').replace('seed_version=11,', 'seed_version=10,').split("jsonb_build_object('seedVersion',11,").join("jsonb_build_object('seedVersion',10,");
  assert.equal(back, before);
  assert.equal((after.match(/'seedVersion',11,/g) || []).length, 2, 'the audit row and the reply say 11');
  assert.doesNotMatch(after, /'seedVersion',10,|seed_version=10,/);
});

test('migration: platform_demo_status is the 20261213120000 body byte for byte with latestSeedVersion 11', () => {
  const before = body(PREVIOUS, 'create or replace function private.platform_demo_status(');
  const after = body(sql, 'create or replace function private.platform_demo_status(');
  assert.equal((after.match(/'latestSeedVersion',11\)/g) || []).length, 2);
  assert.equal(after.split("'latestSeedVersion',11)").join("'latestSeedVersion',10)"), before);
});

// Owner decision 2026-12-13: a student moved out of a Group leaves its Needs attention list; its history stays.
test('migration: report_group and report_groups are the 20261128130000 bodies byte for byte plus one moved-out condition each', () => {
  const REPORTS = read('supabase/migrations/20261128130000_reports_scope.sql');
  const g0 = body(REPORTS, 'create or replace function private.report_group('), g1 = body(sql, 'create or replace function private.report_group(');
  const added = "\n     and not private.report_moved_out(p_group,r.user_id) active, -- student move: moved out of this Group, so not in its Needs attention";
  assert.equal((g1.match(/report_moved_out/g) || []).length, 1); assert.equal(g1.replace(added, ' active,'), g0);
  const s0 = body(REPORTS, 'create or replace function private.report_groups('), s1 = body(sql, 'create or replace function private.report_groups(');
  assert.equal((s1.match(/report_moved_out/g) || []).length, 1); assert.equal(s1.replace(' and not private.report_moved_out(gid,s.user_id) /* student move */', ''), s0);
  const moved = /create or replace function private\.report_moved_out\(p_group uuid,p_user uuid\) returns boolean\nlanguage sql stable security definer set search_path='' as \$\$([\s\S]*?)\$\$;/.exec(code);
  assert.ok(moved, 'a stable private definer with the empty search path');
  assert.match(moved[1], /not exists\(select 1 from public\.group_memberships m where m\.group_id=p_group and m\.user_id=p_user and m\.ends_at is null\)/, 'no open membership in this Group');
  assert.match(moved[1], /m\.offering_id=g\.offering_id and m\.user_id=p_user and m\.group_id<>p_group and m\.ends_at is null/, 'an open one in another Group of the same run');
  assert.match(code, /revoke all on function private\.report_moved_out\(uuid,uuid\) from public,anon,authenticated;/);
  assert.doesNotMatch(code, /grant [^;]*report_moved_out/, 'no client may call it');
});

test('the service constant is the latest seed version and DEMO_DATA.md has the version 11 row; the suite runs before live-class', () => {
  assert.match(read('shared/contracts/platform-demo.ts'), /latestDemoSeedVersion = 12;/);
  assert.match(read('docs/ai/DEMO_DATA.md'), /^\| Moving a student between Groups \| `student_move` \| 11 \| /m);
  const suites = JSON.parse(/const SUITES = (\[[^\]]*\]);/.exec(read('scripts/exam-sql-local.cjs'))[1].replace(/'/g, '"'));
  assert.ok(suites.includes('group-move')); assert.equal(suites.at(-1), 'live-class');
});

// ------------------------------------------------------------------ the route and service on a fake database
function loadWith(file, deps) {
  const m = { exports: {} };
  vm.runInNewContext(ts.transpileModule(read(file), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true } }).outputText,
    { module: m, exports: m.exports, Buffer, URL, process, require: n => n in deps ? deps[n] : n === 'zod' ? require('zod') : (() => { throw Error('Unexpected import ' + n); })() });
  return m.exports;
}
const plain = v => JSON.parse(JSON.stringify(v));
const contracts = loadWith('shared/contracts/groups.ts', {});
const groups = loadWith('shared/teacher-groups.ts', { '@/shared/contracts/groups': contracts });
let rpc; const calls = [];
const client = { rpc: async (name, args) => { calls.push([name, plain(args)]); return rpc(name, args); } };
const service = loadWith('server/services/groups.ts', { 'server-only': {}, '@/server/integrations/supabase': { getSupabaseServerClient: async () => client }, '@/shared/teacher-groups': groups, '@/shared/contracts/groups': contracts });
const route = loadWith('server/http/groups.ts', {
  'server-only': {}, 'next/server': { NextResponse: { json: (body, init) => ({ body: plain(body), status: init?.status ?? 200, headers: init?.headers }) } },
  '@/shared/auth-config': { isFirebaseStaging: () => true }, '@/server/http/firebase/route': { validFirebaseOrigin: () => true },
  '@/server/services/application-auth': { getApplicationViewer: async () => ({ backend: 'firebase' }) },
  '@/server/services/groups': service, '@/shared/contracts/groups': contracts,
});
process.env.LMS_DATA_BACKEND = 'supabase-staging';
const post = async payload => {
  const bytes = Buffer.from(JSON.stringify(payload)); let sent = false;
  return route.groupsPOST({ headers: { get: n => n === 'content-type' ? 'application/json' : null }, body: { getReader: () => ({ read: async () => sent ? { done: true } : (sent = true, { done: false, value: bytes }), cancel: async () => {} }) } });
};
const G = '11111111-1111-4111-8111-111111111111', T = '22222222-2222-4222-8222-222222222222', S = '33333333-3333-4333-8333-333333333333';
const fail = (code, message) => ({ data: null, error: { code, message } });

test('route: the move-targets view reads group_move_targets for the student; other shapes are refused before the database', async () => {
  const answer = { group: { id: G, version: 4, status: 'active' }, student: { userId: S, name: 'A', access: true }, rows: [], serverNow: '2026-12-13T10:00:00Z' };
  rpc = async () => ({ data: answer, error: null }); calls.length = 0;
  const r = await post({ action: 'view', groupId: G, data: { section: 'move-targets', userId: S } });
  assert.equal(r.status, 200); assert.deepEqual(r.body, answer); assert.equal(r.headers['Cache-Control'], 'no-store');
  assert.deepEqual(calls, [['group_move_targets', { p_group: G, p_user: S }]]);
  for (const data of [{ section: 'move-targets' }, { section: 'move-targets', userId: 'x' }, { section: 'move-targets', userId: S, page: 1 }]) {
    calls.length = 0; const bad = await post({ action: 'view', groupId: G, data });
    assert.equal(bad.status, 400, JSON.stringify(data)); assert.deepEqual(calls, [], 'nothing reaches the database');
  }
  calls.length = 0; assert.equal((await post({ action: 'view', groupId: null, data: { section: 'move-targets', userId: S } })).status, 400, 'a Group is required');
  assert.ok(contracts.groupMoveTargetsRead.safeParse({ groupId: G, section: 'move-targets', userId: S }).success);
  rpc = async () => ({ data: { rows: [], page: 0 }, error: null }); calls.length = 0;
  assert.equal((await post({ action: 'view', groupId: G, data: { section: 'members' } })).status, 200, 'the other sections are unchanged');
  assert.deepEqual(calls, [['group_view', { p_group: G, p_section: 'members', p_page: 0, p_search: '' }]]);
});

test('route: a move is transfer as it is, with the reason kept; the answer says moved', async () => {
  rpc = async () => ({ data: { id: G, version: 5 }, error: null }); calls.length = 0;
  const r = await post({ action: 'transfer', groupId: G, version: 4, data: { userId: S, targetGroupId: T, reason: 'Evening timetable' } });
  assert.equal(r.status, 200); assert.deepEqual(r.body, { id: G, version: 5, moved: true });
  assert.deepEqual(calls, [['group_command', { p_group: G, p_action: 'transfer', p_version: 4, p_data: { userId: S, targetGroupId: T, reason: 'Evening timetable' } }]]);
  for (const data of [{ userId: S }, { userId: S, targetGroupId: T, reason: 'x'.repeat(1001) }, { userId: S, targetGroupId: T, other: 1 }]) {
    calls.length = 0; assert.equal((await post({ action: 'transfer', groupId: G, version: 4, data })).status, 400, JSON.stringify(data).slice(0, 60)); assert.deepEqual(calls, []);
  }
});

test('route: a repeated move (refused as changed) is read again: when the student is in the target now, the answer is {moved, already}', async () => {
  for (const message of ['Membership changed', 'Stale group']) {
    rpc = async name => name === 'group_command' ? fail('PT409', message) : { data: { group: { id: T } }, error: null }; calls.length = 0;
    const r = await post({ action: 'transfer', groupId: G, version: 4, data: { userId: S, targetGroupId: T } });
    assert.equal(r.status, 200, message); assert.deepEqual(r.body, { moved: true, already: true });
    assert.deepEqual(calls.map(c => c[0]), ['group_command', 'group_move_targets']); assert.deepEqual(calls[1][1], { p_group: T, p_user: S }, 'the target, the same student');
  }
  // Not in the target: the refusal stands, with its reason.
  rpc = async name => name === 'group_command' ? fail('PT409', 'Membership changed') : fail('PT409', 'Membership changed'); calls.length = 0;
  const r = await post({ action: 'transfer', groupId: G, version: 4, data: { userId: S, targetGroupId: T } });
  assert.equal(r.status, 409); assert.deepEqual(r.body, { error: 'This record changed. Reload before saving.', reason: 'changed' });
  rpc = async name => name === 'group_command' ? fail('PT409', 'Stale group') : fail('42501', 'Group unavailable');
  assert.deepEqual((await post({ action: 'transfer', groupId: G, version: 4, data: { userId: S, targetGroupId: T } })).body, { error: 'This record changed. Reload before saving.' });
  // Only a 409 is read again.
  rpc = async () => fail('23514', 'Group is full'); calls.length = 0;
  assert.equal((await post({ action: 'transfer', groupId: G, version: 4, data: { userId: S, targetGroupId: T } })).status, 400); assert.deepEqual(calls.map(c => c[0]), ['group_command']);
});

const TABLE = [
  ['target_not_allowed', '42501', 'Target permission denied', 403, 'Group unavailable or permission denied.'],
  ['target_unavailable', '23514', 'Target offering mismatch', 400, 'Check the entered details.'],
  ['full', '23514', 'Group is full', 400, 'Check the entered details.'],
  ['changed', 'PT409', 'Membership changed', 409, 'This record changed. Reload before saving.'],
  ['no_access', '23514', 'Active eligible enrollment required', 400, 'Check the entered details.'],
];
test('refusals: each database refusal reaches the answer as its reason, with its status; a sentence with another code is no reason', async () => {
  for (const [reason, code, message, status, error] of TABLE) {
    assert.equal(groups.groupRefusal(message, code), reason); assert.equal(groups.groupRefusal(message), reason, 'without a code, by the sentence');
    assert.ok(groups.isGroupRefusal(reason));
    rpc = async name => name === 'group_command' ? fail(code, message) : fail('PT409', 'Membership changed');
    const r = await post({ action: 'transfer', groupId: G, version: 4, data: { userId: S, targetGroupId: T } });
    assert.equal(r.status, status, reason); assert.deepEqual(r.body, { error, reason }, reason);
  }
  assert.equal(groups.groupRefusal('Target permission denied', '23514'), undefined); assert.equal(groups.groupRefusal('Membership changed', '23514'), undefined);
  assert.equal(groups.groupRefusal('Group is full', '42501'), undefined); assert.equal(groups.groupRefusal('constructor', '23514'), undefined);
  rpc = async () => fail('42501', 'Permission denied');
  assert.deepEqual((await post({ action: 'transfer', groupId: G, version: 4, data: { userId: S, targetGroupId: T } })).body, { error: 'Group unavailable or permission denied.' }, 'any other refusal carries no reason');
  assert.equal(groups.groupRefusal('Already assigned; use transfer', '23514'), 'other_group', 'the Add reasons are unchanged');
});

test('refusals: each reason has words for the teacher in English and Arabic, with the same placeholders', () => {
  const en = load('frontend/locales/en.ts').en, ar = load('frontend/locales/ar.ts').ar;
  const view = read('frontend/features/teacher-groups/group-view.tsx');
  for (const [reason] of TABLE) {
    const key = `tg.students.move_failed.${reason}`;
    assert.ok(en[key] && ar[key], key); assert.notEqual(en[key], ar[key], key);
    assert.deepEqual((en[key].match(/\{\w+\}/g) || []).sort(), (ar[key].match(/\{\w+\}/g) || []).sort(), key);
    assert.doesNotMatch(en[key], /42501|23514|PT409|offering|enrollment|permission denied/i, 'teacher words, not database words: ' + key);
  }
  assert.ok(en['tg.students.moved_already'] && ar['tg.students.moved_already']);
  assert.equal((en['tg.students.moved_already'].match(/\{name\}/g) || []).length, (ar['tg.students.moved_already'].match(/\{name\}/g) || []).length);
  for (const reason of ['target_not_allowed', 'target_unavailable', 'changed']) assert.match(view, new RegExp(`${reason}: 'tg\\.students\\.move_failed\\.${reason}'`), 'every reason has a sentence where reasons are shown');
});
