// Draft migration 20261230120000 (teacher pages speed) and the app code that uses it: fewer round trips, no helper per run, the same answers and the same access rules.
// The SQL itself is proved in supabase/tests/teacher-pages-speed.sql (before and after, person by person, both sign-ins); this file checks the migration's shape, the
// fallbacks that let the app and the database be deployed in either order, and that the three pages ask for what they should.
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), vm = require('node:vm'), ts = require('typescript');
const read = f => fs.readFileSync(f, 'utf8');
const NAME = '20261230120000_teacher_pages_speed.sql';
const sql = read('supabase/migrations/' + NAME);
const prev = read('supabase/migrations/20261221120000_enrollment_reports.sql');
const code = s => s.replace(/--.*$/gm, '');
// Objects built inside the vm have another Object.prototype: compare what they say, not what realm they come from.
const same = (a, b, message) => assert.equal(JSON.stringify(a), JSON.stringify(b), message);
const fn = (text, start) => { const i = text.indexOf(start); assert.ok(i >= 0, start); const j = text.indexOf('$function$;', text.indexOf('AS $function$', i)) + '$function$;'.length; return text.slice(i, j); };

test('migration: LF only, pinned as text, one transaction, the three things and nothing else', () => {
  assert.ok(!sql.includes('\r')); assert.match(read('.gitattributes'), /20261230120000_teacher_pages_speed\.sql -text/);
  assert.match(sql, /\nbegin;\n/); assert.match(sql, /\ncommit;\n$/);
  const c = code(sql);
  assert.deepEqual([...c.matchAll(/create (?:or replace )?function ([a-z_.]+)\(/gi)].map(m => m[1]), ['private.current_viewer', 'public.current_viewer', 'private.group_recent_sessions', 'public.group_recent_sessions', 'private.student_administration']);
  const outside = c.replace(fn(c, 'CREATE OR REPLACE FUNCTION private.student_administration('), '');
  assert.doesNotMatch(outside, /\b(create\s+(table|index|policy|trigger)|alter\s+(table|policy)|drop\s|insert\s+into|update\s+public|delete\s+from)/i, 'no table, index, policy or row changes (student_administration\'s own body is compared line by line below)');
  assert.doesNotMatch(c, /auth\.uid\(\)/, 'the caller is current_app_user_id(): a Firebase subject is not a UUID');
  assert.match(c, /alter function private\.student_administration\(text,uuid,uuid,bigint,uuid,jsonb\) set lock_timeout = '3s';/, 'create or replace drops the SET clause: lock_timeout is set again');
  assert.match(c, /notify pgrst,'reload schema';/);
});
test('grants: signed-in users only, never anonymous, for the two new functions and their wrappers', () => {
  const c = code(sql);
  for (const f of ['private.current_viewer()', 'public.current_viewer()', 'private.group_recent_sessions(uuid[])', 'public.group_recent_sessions(uuid[])']) {
    assert.ok(c.includes(`revoke all on function ${f} from public,anon;`), 'revoked from public and anon: ' + f);
    assert.ok(c.includes(`grant execute on function ${f} to authenticated;`), 'granted to signed-in users: ' + f);
  }
  assert.match(c, /create function public\.current_viewer\(\) returns jsonb\s+language sql stable security invoker set search_path=''/);
  assert.match(c, /create function public\.group_recent_sessions\(p_groups uuid\[\]\) returns jsonb\s+language sql security invoker set search_path=''/);
  assert.match(c, /create function private\.current_viewer\(\) returns jsonb\s+language sql stable security definer set search_path=''/);
  assert.match(c, /create function private\.group_recent_sessions\(p_groups uuid\[\]\) returns jsonb\s+language plpgsql security definer set search_path=''/);
});
test('current_viewer asks private.current_app_user_id() once and returns the profile row of that id', () => {
  const body = sql.slice(sql.indexOf('create function private.current_viewer()'), sql.indexOf('create function public.current_viewer()'));
  assert.match(body, /where p\.id=\(select private\.current_app_user_id\(\)\)/);
  assert.match(body, /jsonb_build_object\('id',p\.id,'display_name',p\.display_name,'status',p\.status\)/);
});
test('group_recent_sessions runs the single call for each Group and refuses a missing list, a missing id and more than 10', () => {
  const body = sql.slice(sql.indexOf('create function private.group_recent_sessions'), sql.indexOf('create function public.group_recent_sessions'));
  assert.match(body, /private\.group_view\(g,'sessions',0,''\)/, 'the very call the app made for each Group');
  assert.match(body, /p_groups is null or cardinality\(p_groups\)>10 or exists\(select 1 from unnest\(p_groups\) x where x is null\) then raise exception 'Invalid input' using errcode='23514'/);
  assert.equal((body.match(/private\.group_view\(/g) ?? []).length, 1, 'one place asks, so there is one access rule: group_view\'s own');
  assert.doesNotMatch(body, /can_view_group|can_manage_group/, 'no second access rule of its own');
});
test('student_administration: only the two lines that decided the supported runs change; every other line is copied from 20261221120000', () => {
  const before = fn(prev, 'CREATE OR REPLACE FUNCTION private.student_administration('), after = fn(sql, 'CREATE OR REPLACE FUNCTION private.student_administration(');
  const oldLine = "with sup as materialized (select o2.id from public.course_offerings o2 join public.courses c2 on c2.id=o2.course_id where c2.organization_id in (select m.organization_id from public.organization_memberships m where m.user_id=u and m.status='active') and private.can_support_offering(o2.id))";
  const newLine = 'with sup as materialized (select private.my_supported_offerings() as id)';
  assert.equal(before.split(oldLine).length - 1, 2, 'the previous body asks can_support_offering per run in exactly two places (offerings, metrics)');
  assert.equal(after, before.split(oldLine).join(newLine), 'the new body is the previous one with those two lines replaced, byte for byte');
  assert.doesNotMatch(after, /can_support_offering\(o2\.id\)/);
  assert.equal(after.split('private.my_supported_offerings()').length - 1, 2);
});

// ------------------------------------------------------------------ the app: loading a server module with fake dependencies
function load(file, deps, clock = { now: 1_000_000 }) {
  const module = { exports: {} };
  const source = ts.transpileModule(read(file), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText;
  vm.runInNewContext(source, { module, exports: module.exports, Promise, Array, Object, Error, Boolean, String, Number, JSON, Date: { now: () => clock.now },
    require(name) { if (name === 'server-only') return {}; assert.ok(name in deps, 'unexpected import ' + name); return deps[name]; } });
  return module.exports;
}
/** A fake Supabase client that records every call and answers by name. */
function client(answers) {
  const calls = [];
  return { calls, rpc: async (name, args) => { calls.push(['rpc', name, args]); const a = answers[name]; if (!a) throw new Error('unexpected rpc ' + name); return typeof a === 'function' ? a(args) : a; },
    from: table => ({ select: () => ({ eq: (col, id) => ({ maybeSingle: async () => { calls.push(['from', table, col, id]); return answers.profiles ?? { data: null, error: null }; } }) }) }) };
}
const MISSING = { code: 'PGRST202', message: 'Could not find the function public.current_viewer without parameters in the schema cache' };

test('viewer lookup: one call when the database has current_viewer, and the profile is what the old two calls returned', async () => {
  const { lookupViewer } = load('server/services/viewer-lookup.ts', {});
  const c = client({ current_viewer: { data: { id: 'p1', display_name: 'Teacher', status: 'active' }, error: null } });
  same(await lookupViewer(c), { id: 'p1', display_name: 'Teacher', status: 'active' });
  same(c.calls.map(x => x.slice(0, 2)), [['rpc', 'current_viewer']], 'a single round trip');
  assert.equal(await lookupViewer(client({ current_viewer: { data: null, error: null } })), null, 'no active identity or profile: nobody');
  same(await lookupViewer(client({ current_viewer: { data: { id: 'p2', display_name: null, status: 'suspended' }, error: null } })), { id: 'p2', display_name: null, status: 'suspended' }, 'the caller still decides on the status');
});
test('viewer lookup: a database without the function gets the two calls it always got; any other failure is a failure', async () => {
  for (const code of ['PGRST202', '42883']) {
    const { lookupViewer } = load('server/services/viewer-lookup.ts', {});
    const c = client({ current_viewer: { data: null, error: { code } }, current_profile_id: { data: 'p1', error: null }, profiles: { data: { id: 'p1', display_name: 'T', status: 'active' }, error: null } });
    same(await lookupViewer(c), { id: 'p1', display_name: 'T', status: 'active' });
    same(c.calls.map(x => x[1]), ['current_viewer', 'current_profile_id', 'profiles']);
  }
  const fresh = () => load('server/services/viewer-lookup.ts', {}).lookupViewer;
  assert.equal(await fresh()(client({ current_viewer: { data: null, error: MISSING }, current_profile_id: { data: null, error: null } })), null, 'the old path: no profile id is nobody');
  assert.equal(await fresh()(client({ current_viewer: { data: null, error: MISSING }, current_profile_id: { data: 'p1', error: null }, profiles: { data: null, error: null } })), null);
  for (const error of [{ code: '42501' }, { code: 'PGRST301' }, { code: '57014' }, { message: 'network' }]) {
    const c = client({ current_viewer: { data: null, error }, current_profile_id: { data: 'p1', error: null } });
    await assert.rejects(fresh()(c), /Unable to resolve LMS identity/, JSON.stringify(error));
    assert.equal(c.calls.length, 1, 'no fallback for ' + JSON.stringify(error) + ': a refusal is not a missing function');
  }
  await assert.rejects(fresh()(client({ current_viewer: { data: null, error: MISSING }, current_profile_id: { data: null, error: { code: '500' } } })), /Unable to resolve LMS identity/);
  await assert.rejects(fresh()(client({ current_viewer: { data: null, error: MISSING }, current_profile_id: { data: 'p1', error: null }, profiles: { data: null, error: { code: '500' } } })), /Unable to load LMS profile/);
  await assert.rejects(fresh()(client({ current_viewer: { data: { id: 7 }, error: null } })), /Unable to load LMS profile/, 'a malformed answer is an error, never a profile');
});
test('application-auth: the Firebase viewer comes from lookupViewer, memoized per request and token as before, and an inactive profile is nobody', () => {
  const src = read('server/services/application-auth.ts');
  assert.match(src, /import \{ lookupViewer \} from '@\/server\/services\/viewer-lookup';/);
  assert.match(src, /requestMemo\('viewer', session\.token,/);
  assert.match(src, /const profile = await lookupViewer\(client\);\s+if \(!profile \|\| profile\.status !== 'active'\) return null;/);
  assert.doesNotMatch(src, /rpc\('current_profile_id'\)|from\('profiles'\)/, 'the two separate reads are gone from the request path');
});

test('viewer lookup: a missing function is remembered for a minute (no wasted call per request), then asked again, and a refusal is never remembered', async () => {
  const clock = { now: 5_000_000 };
  const { lookupViewer } = load('server/services/viewer-lookup.ts', {}, clock);
  const answers = { current_viewer: { data: null, error: MISSING }, current_profile_id: { data: 'p1', error: null }, profiles: { data: { id: 'p1', display_name: 'T', status: 'active' }, error: null } };
  const first = client(answers); await lookupViewer(first);
  same(first.calls.map(x => x[1]), ['current_viewer', 'current_profile_id', 'profiles']);
  clock.now += 30_000;
  const second = client(answers); same(await lookupViewer(second), { id: 'p1', display_name: 'T', status: 'active' });
  same(second.calls.map(x => x[1]), ['current_profile_id', 'profiles'], 'within the minute the app goes straight to the two calls');
  clock.now += 31_000;
  const applied = client({ current_viewer: { data: { id: 'p1', display_name: 'T', status: 'active' }, error: null } });
  same(await lookupViewer(applied), { id: 'p1', display_name: 'T', status: 'active' });
  same(applied.calls.map(x => x[1]), ['current_viewer'], 'after the minute it asks again and uses the function the migration added');
  const refused = load('server/services/viewer-lookup.ts', {}, clock).lookupViewer;
  await assert.rejects(refused(client({ current_viewer: { data: null, error: { code: '42501' } } })), /Unable to resolve LMS identity/);
  const after = client({ current_viewer: { data: { id: 'p1', display_name: 'T', status: 'active' }, error: null } });
  await refused(after); same(after.calls.map(x => x[1]), ['current_viewer'], 'a refusal left nothing remembered');
});

async function groupsWith(answers, clock) {
  const c = client(answers);
  const mod = load('server/services/groups.ts', { '@/server/integrations/supabase': { getSupabaseServerClient: async () => c }, '@/shared/teacher-groups': { groupRefusal: () => undefined } }, clock);
  return { service: await mod.groupService(), c, mod };
}
const sessionsOf = g => ({ rows: [{ id: 's-' + g, group_id: g, title: 'Class', attendance_state: 'draft' }], page: 0, hasMore: false, serverNow: 'x' });
test('groups.recent: one call for up to 10 Groups; the answers keep the order and shape of the single calls', async () => {
  const ids = ['g1', 'g2', 'g3'];
  const { service, c } = await groupsWith({ group_recent_sessions: { data: ids.map(g => ({ groupId: g, page: sessionsOf(g) })), error: null } });
  const out = await service.recent(ids);
  same(c.calls.map(x => [x[1], x[2]]), [['group_recent_sessions', { p_groups: ids }]]);
  same(out.map(o => o.groupId), ids); assert.equal(out[1].page.rows[0].group_id, 'g2');
});
test('groups.recent: a database without the function reads the same pages one call per Group; a refusal is a refusal, not a fallback', async () => {
  const ids = ['g1', 'g2'];
  for (const code of ['PGRST202', '42883']) {
    const { service, c } = await groupsWith({ group_recent_sessions: { data: null, error: { code } }, group_view: args => ({ data: sessionsOf(args.p_group), error: null }) });
    const out = await service.recent(ids);
    same(c.calls.map(x => x[1]), ['group_recent_sessions', 'group_view', 'group_view']);
    same(c.calls.slice(1).map(x => x[2]), ids.map(g => ({ p_group: g, p_section: 'sessions', p_page: 0, p_search: '' })));
    same(out.map(o => o.groupId), ids);
  }
  const { service, c } = await groupsWith({ group_recent_sessions: { data: null, error: { code: '42501', message: 'Group unavailable' } }, group_view: { data: {}, error: null } });
  await assert.rejects(service.recent(ids), e => e.status === 403);
  same(c.calls.map(x => x[1]), ['group_recent_sessions'], 'no per-Group retry after a refusal');
  const bad = await groupsWith({ group_recent_sessions: { data: null, error: { code: '23514' } } });
  await assert.rejects(bad.service.recent(ids), e => e.status === 400);
});
test('groups.recent: a missing function is remembered for a minute too, then asked again', async () => {
  const clock = { now: 9_000_000 }, ids = ['g1'];
  const { service, c, mod } = await groupsWith({ group_recent_sessions: { data: null, error: { code: 'PGRST202' } }, group_view: args => ({ data: sessionsOf(args.p_group), error: null }) }, clock);
  await service.recent(ids);
  same(c.calls.map(x => x[1]), ['group_recent_sessions', 'group_view']);
  clock.now += 10_000; c.calls.length = 0;
  same((await (await mod.groupService()).recent(ids)).map(o => o.groupId), ids);
  same(c.calls.map(x => x[1]), ['group_view'], 'within the minute: straight to the per-Group reads');
  clock.now += 55_000; c.calls.length = 0;
  await (await mod.groupService()).recent(ids);
  same(c.calls.map(x => x[1]), ['group_recent_sessions', 'group_view'], 'after the minute it asks again');
});
test('Home: "attendance not saved" is one read for the first 10 staffed Groups, none when there are none', () => {
  const src = read('server/services/teacher-home.ts');
  assert.match(src, /if \(!ids\.length\) return \[\];\s+return \(await service\.recent<GroupSession>\(ids\)\)\.map\(\(\{ groupId, page \}\) => \(\{ groupId, rows: page\.rows, more: Boolean\(page\.hasMore\) \}\)\);/);
  assert.doesNotMatch(src, /ids\.map\(async groupId/, 'no call per Group');
  assert.match(src, /all\.slice\(0, UNSAVED_GROUP_LIMIT\)/, 'the same first Groups as before');
});
test('attendance: after the first page the others are read together, at most four at a time, then one by one only if the list grew', () => {
  const src = read('frontend/features/teacher-attendance/attendance-view.tsx');
  assert.match(src, /const head = await read\(0\);/);
  assert.match(src, /head\.counts\.attended \+ head\.counts\.absent \+ head\.counts\.not_marked/);
  assert.match(src, /Math\.min\(ROSTER_PAGES, Math\.ceil\(total \/ ROSTER_PAGE_SIZE\)\)/);
  assert.match(src, /Math\.min\(ROSTER_TOGETHER, pages - page\)/);
  assert.match(src, /for \(; hasMore && page < ROSTER_PAGES; page\+\+\) take\(await read\(page\)\);/, 'the one-by-one read stays for a list that grew');
  assert.match(read('shared/teacher-attendance.ts'), /export const ROSTER_TOGETHER = 4;/);
});
test('typed functions: the generated types know the two new calls', () => {
  const types = read('shared/contracts/database.types.ts');
  assert.match(types, /current_viewer: \{ Args: never; Returns: Json \}/);
  assert.match(types, /group_recent_sessions: \{ Args: \{ p_groups: string\[\] \}; Returns: Json \}/);
});
