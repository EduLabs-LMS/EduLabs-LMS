const test = require('node:test'), assert = require('node:assert/strict'), fs = require('fs'), vm = require('vm'), ts = require('typescript'), crypto = require('node:crypto');
const localization = require('./localization-test-loader.cjs');
const { messages } = localization.load('frontend/locales/messages.ts');
const teacherHome = localization.load('shared/teacher-home.ts');

function load(file, deps = {}) {
 const m = { exports: {} };
 vm.runInNewContext(ts.transpileModule(fs.readFileSync(file, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, jsx: ts.JsxEmit.ReactJSX } }).outputText,
  { module: m, exports: m.exports, URL, Buffer, console, require: n => n === 'zod' || n === 'node:crypto' ? require(n) : n in deps ? deps[n] : (() => { throw Error('Unexpected import ' + n); })() });
 return m.exports;
}
const read = f => fs.readFileSync(f, 'utf8');
const uuid = n => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
const contract = load('shared/contracts/platform-demo.ts');
const plain = v => JSON.parse(JSON.stringify(v)); // objects built inside the vm are a different realm
const failure = (message, status, reason) => Object.assign(new Error(message), { status, reason });

const MIGRATION = 'supabase/migrations/20261027120000_demo_spaces.sql';
const migrations = () => fs.readdirSync('supabase/migrations').filter(n => n.endsWith('.sql')).sort().map(n => read('supabase/migrations/' + n));

// ---------------------------------------------------------------- migration and version consistency
test('migration: the reviewed demo-spaces SQL is byte-identical to the approved draft and is checked out without line-ending conversion', () => {
 const raw = fs.readFileSync(MIGRATION), hash = b => crypto.createHash('sha256').update(b).digest('hex');
 const lf = hash(Buffer.from(raw.toString('latin1').replace(/\r\n/g, '\n'), 'latin1'));
 assert.equal(hash(raw) === 'e8638ca13c9b5bbc1ec84894928479d8e3301924a3ca49a2bb4b76b37d3bfa4c' || lf === 'e8638ca13c9b5bbc1ec84894928479d8e3301924a3ca49a2bb4b76b37d3bfa4c', true);
 assert.match(read('.gitattributes'), /supabase\/migrations\/20261027120000_demo_spaces\.sql -text/);
});
test('migration: demo_clear_core is replaced (not edited in 34), keeps its signature and grants, and removes what a teacher added inside the Groups and courses', () => {
 const sql = read('supabase/migrations/20261029120000_demo_clear_robust.sql'), code = sql.replace(/--.*$/gm, '');
 assert.match(code, /create or replace function private\.demo_clear_core\(p_org uuid,p_actor uuid\) returns jsonb/);
 assert.match(code, /revoke all on function private\.demo_clear_core\(uuid,uuid\) from public,anon,authenticated;/);
 assert.doesNotMatch(code, /create (table|function (?!or replace))|alter table|drop /i, 'no new objects, no schema change');
 for (const t of ['group_sessions', 'group_schedules', 'group_memberships', 'group_staff', 'study_groups', 'session_attendance', 'notification_events', 'notifications', 'notification_deliveries', 'group_notification_state', 'group_audit', 'course_stage_assignments', 'course_stage_versions', 'course_offerings']) assert.match(code, new RegExp('delete from (public|private)\\.' + t + '\\b'), t + ' is cleared');
 assert.match(code, /delete from public\.courses where id=any\(courses_\)/, 'chapters, lessons and blocks go with the recorded courses (ON DELETE CASCADE)');
 assert.match(code, /enrolled students cannot be cleared/, 'still refuses a space with students');
 for (const blocker of ['homework', 'exams', 'media', 'lesson segments', 'website courses', 'student access']) assert.ok(code.includes("'" + blocker + "'"), blocker + ' is a named refusal');
 assert.doesNotMatch(code, /(name|title|slug)\s+(like|ilike|=)/i, 'nothing is matched by name or content');
 assert.match(code, /'removedRows',n_tracked\+n_added/);
 assert.match(read('.gitattributes'), /20261029120000_demo_clear_robust\.sql -text/);
 assert.ok(fs.existsSync('supabase/tests/demo-clear-robust.sql'));
});
test('migration: demo students (seed 2) are recorded, count as demo in the guards, and Clear still refuses real enrollments', () => {
 const sql = read('supabase/migrations/20261030120000_demo_students.sql'), code = sql.replace(/--.*$/gm, '');
 for (const fn of ['space_has_real_students(p_org uuid)', 'platform_set_demo_space', 'demo_fill_core', 'demo_clear_core', 'platform_demo_status']) assert.ok(code.includes('function private.' + fn.split('(')[0]) || code.includes(fn), fn + ' is (re)defined');
 assert.match(code, /revoke all on function private\.space_has_real_students\(uuid\) from public,anon,authenticated;/);
 const guard = /function private\.space_has_real_students[\s\S]*?\$\$;/.exec(code)[0];
 assert.match(guard, /not exists\s*\(select 1 from private\.demo_seed_rows d[\s\S]*table_name='enrollments'/, 'only enrollments NOT recorded as demo seed rows count');
 assert.equal(code.split('private.space_has_real_students(').length - 1 >= 4, true, 'mark, fill and clear use the helper');
 assert.match(code, /'enrolled students'/, 'Clear and Fill name the blocker');
 assert.match(code, /array_append\(blockers_,'enrolled students'::text\)/, 'the blocker pattern is unchanged');
 assert.match(code, /'latestSeedVersion',\s*2/);
 assert.match(code, /seed_version=2/);
 const tables = /demo_seed_rows_table_name_check\s+check \(table_name in\s*\(([^)]*)\)\)/.exec(code)[1].match(/'([a-z_]+)'/g).map(x => x.slice(1, -1));
 for (const t of ['profiles', 'enrollments', 'group_memberships', 'courses', 'group_sessions']) assert.ok(tables.includes(t), t + ' may be recorded');
 const doc = read('docs/ai/DEMO_DATA.md');
 for (const t of tables) assert.ok(doc.includes('`' + t + '`'), t + ' is documented');
 assert.doesNotMatch(code, /(insert into|update|delete from)\s+(auth\.users|private\.external_identities|public\.organization_memberships)/i, 'a demo student gets no authentication account, identity or membership');
 assert.doesNotMatch(code, /@/, 'no e-mail address anywhere in the seed');
 assert.match(read('.gitattributes'), /20261030120000_demo_students\.sql -text/);
 assert.ok(fs.existsSync('supabase/tests/demo-students.sql'));
});
test('migration: Clear for the Students screen removes only the links and audit rows the teacher made, and refuses what a real person did', () => {
 const sql = read('supabase/migrations/20261104120000_demo_students_screen.sql'), code = sql.replace(/--.*$/gm, '');
 assert.match(code, /create or replace function private\.demo_clear_core\(p_org uuid,p_actor uuid\) returns jsonb/);
 assert.doesNotMatch(code, /alter table|drop |create (table|function (?!or replace))|grant |revoke /i, 'no new object, no grant change, no schema change');
 assert.ok(!code.includes("'student access'"), 'the old blanket refusal is gone');
 for (const blocker of ['join requests or invitations from real people', 'student administration records of real people', 'enrolled students']) assert.ok(code.includes("'" + blocker + "'"), blocker + ' is a named refusal');
 for (const t of ['private.student_access_links', 'public.enrollment_requests', 'private.student_admin_audit']) assert.match(code, new RegExp('delete from ' + t.replace('.', '\\.') + ' where offering_id=any\\(offerings_\\)'), t + ' is removed only through the recorded offerings of the space');
 assert.match(code, /not \(user_id=any\(profiles_\)\)/, 'a request is real unless its student is a recorded demo student');
 assert.match(code, /subject_id is not null and not \(subject_id=any\(profiles_\)\)/);
 assert.match(code, /'removedByTable',added/, 'the platform audit row records what was removed');
 assert.doesNotMatch(code, /demo_fill_core|latestSeedVersion|seed_version\s*=\s*[0-9]/, 'the seed does not change');
 assert.doesNotMatch(code, /(name|title|slug)\s+(like|ilike|=)/i, 'nothing is matched by name or content');
 assert.match(read('.gitattributes'), /20261104120000_demo_students_screen\.sql -text/);
 assert.ok(!read('supabase/migrations/20261104120000_demo_students_screen.sql').includes(String.fromCharCode(13)), 'LF only: the staging manager hashes the Git blob');
 assert.ok(fs.existsSync('supabase/tests/demo-students-screen.sql'));
 assert.match(read('scripts/exam-sql-local.cjs'), /'demo-students-screen'/);
});
test('migration: demo notifications (seed 3) are keyed demo:<org>:, never queued for push, and Clear is not replaced', () => {
 const sql = read('supabase/migrations/20261031120000_demo_notifications.sql'), code = sql.replace(/--.*$/gm, '');
 for (const fn of ['demo_fill_core(p_org uuid,p_actor uuid) returns jsonb', 'platform_demo_status(p_org uuid) returns jsonb']) assert.ok(code.includes('create or replace function private.' + fn), fn + ' is replaced with the same signature');
 assert.doesNotMatch(code, /function private\.demo_clear_core|alter table|drop |create (table|function (?!or replace))/i, 'Clear is not replaced and nothing else changes');
 assert.match(code, /'latestSeedVersion',\s*3/);
 assert.match(code, /seed_version=3/);
 assert.match(code, /event_key,event_type,organization_id,resource_id\)\s*values\('demo:'\|\|p_org::text\|\|':notification:'/, 'every event key starts with demo:<org id>:');
 assert.doesNotMatch(code, /emit_notification|notification_deliveries|push_subscriptions/, 'inserted directly: nothing is queued for push');
 assert.doesNotMatch(code, /'session_details'|'session_starting'/, 'session events are never current for staff, so none is seeded');
 const clear = read('supabase/migrations/20261029120000_demo_clear_robust.sql') + read('supabase/migrations/20261030120000_demo_students.sql');
 assert.match(clear, /event_key like 'demo:'\|\|p_org::text\|\|':%'/, 'the Clear that already exists removes that prefix');
 assert.doesNotMatch(code, /@/, 'no e-mail address anywhere in the seed');
 assert.match(read('.gitattributes'), /20261031120000_demo_notifications\.sql -text/);
 assert.ok(fs.existsSync('supabase/tests/demo-notifications.sql'));
});
test('migration: platform administrators only, every call audited, nothing runs by itself', () => {
 const sql = read(MIGRATION);
 for (const fn of ['platform_set_demo_space', 'platform_demo_fill', 'platform_demo_clear', 'platform_demo_status']) assert.match(sql, new RegExp('function private\\.' + fn + '[\\s\\S]*?is_platform_admin\\(\\)'));
 assert.match(sql, /demo\.mark.*demo\.unmark.*demo\.fill.*demo\.clear/s);
 assert.doesNotMatch(sql.replace(/--.*$/gm, ''), /\bpg_cron\b|\btrigger\b.*demo/i);
});

test('versions: the latest seed version in the SQL, the service constant and docs/ai/DEMO_DATA.md agree', () => {
 const sqlVersions = migrations().flatMap(sql => [...sql.matchAll(/'latestSeedVersion',\s*(\d+)/g)].map(m => Number(m[1])));
 assert.ok(sqlVersions.length >= 1, 'platform_demo_status reports the latest seed version');
 const sqlLatest = Math.max(...sqlVersions);
 const filled = migrations().flatMap(sql => [...sql.matchAll(/update private\.demo_spaces set seed_version=(\d+)/g)].map(m => Number(m[1])));
 assert.equal(Math.max(...filled), sqlLatest, 'the version the fill stores is the version the status reports as latest');
 const constant = Number(/latestDemoSeedVersion\s*=\s*(\d+)/.exec(read('shared/contracts/platform-demo.ts'))[1]);
 const doc = read('docs/ai/DEMO_DATA.md');
 const rows = doc.split('\n').filter(l => /^\|\s*[^|-]/.test(l) && !/Teacher feature/.test(l) && /`[a-z_]+`/.test(l)).map(l => l.split('|').map(c => c.trim()).filter(Boolean));
 assert.ok(rows.length >= 1, 'the seed table has rows');
 const docLatest = Math.max(...rows.map(r => Number(r[2])));
 assert.equal(constant, sqlLatest, 'service constant vs SQL');
 assert.equal(docLatest, sqlLatest, 'DEMO_DATA.md table vs SQL');
 assert.equal(contract.latestDemoSeedVersion, constant);
});
test('versions: every module and table the SQL seeds is documented in DEMO_DATA.md', () => {
 const doc = read('docs/ai/DEMO_DATA.md'), all = migrations().join('\n');
 const modules = new Set([...all.matchAll(/demo_track\(p_org,'([a-z_]+)'/g)].map(m => m[1]));
 assert.ok(modules.size >= 2);
 for (const m of modules) assert.ok(doc.includes('`' + m + '`'), 'seed module ' + m + ' is not in DEMO_DATA.md');
 const allowed = /table_name text not null check \(table_name in \(([^)]*)\)\)/.exec(all)[1].match(/'([a-z_]+)'/g).map(s => s.slice(1, -1));
 for (const t of allowed) assert.ok(doc.includes('`' + t + '`'), 'seed table ' + t + ' is not in DEMO_DATA.md');
 for (const f of ['docs/ai/DECISIONS.md', 'docs/ai/TESTING.md']) assert.match(read(f), /DEMO_DATA\.md/, f + ' mentions the rule');
 assert.match(read('docs/ai/DECISIONS.md'), /extend\s+the demo seed in the same change/);
});

// ---------------------------------------------------------------- service
function service(rpc) {
 const calls = [];
 const mod = load('server/services/platform-demo.ts', { 'server-only': {}, '@/server/services/platform-provisioning': { provisioningFailure: failure }, '@/shared/contracts/platform-demo': contract });
 return { calls, svc: mod.platformDemoService({ rpc: async (name, args) => { calls.push([name, args]); return rpc(name, args); } }), mod };
}
test('service: each operation calls exactly one platform function with only the space id (and the on/off flag); no actor, user or role is sent', async () => {
 const { calls, svc } = service(async name => ({ data: name === 'platform_demo_status' ? { demo: true, filled: true, seedVersion: 2, filledAt: '2030-01-01T00:00:00Z', latestSeedVersion: 2 } : name === 'platform_set_demo_space' ? { demo: true } : name === 'platform_demo_fill' ? { seedVersion: 2, courses: 2, lessons: 5, groups: 2, sessions: 9, students: 28 } : { removedRows: 108 }, error: null }));
 assert.deepEqual(plain(await svc.status(uuid(1))), { demo: true, filled: true, seedVersion: 2, filledAt: '2030-01-01T00:00:00Z', filledDaysAgo: null, latestSeedVersion: 2 });
 assert.deepEqual(plain(await svc.setDemo(uuid(1), true)), { organizationId: uuid(1), demo: true });
 assert.deepEqual(plain(await svc.fill(uuid(1))), { seedVersion: 2, courses: 2, lessons: 5, groups: 2, sessions: 9, students: 28 });
 assert.deepEqual(plain(await svc.clear(uuid(1))), { removedRows: 108 });
 assert.deepEqual(calls.map(c => c[0]), ['platform_demo_status', 'platform_set_demo_space', 'platform_demo_fill', 'platform_demo_clear']);
 assert.deepEqual(calls.map(c => Object.keys(c[1]).sort().join()), ['p_org', 'p_on,p_org', 'p_org', 'p_org']);
});
test('service: Refresh is one database call with only the space id; the answer is the Fill counts plus the rows removed; a malformed answer is unavailable', async () => {
 const { calls, svc } = service(async () => ({ data: { seedVersion: 12, courses: 2, lessons: 6, groups: 2, sessions: 10, students: 28, removedRows: 1500 }, error: null }));
 assert.deepEqual(plain(await svc.refresh(uuid(1))), { seedVersion: 12, courses: 2, lessons: 6, groups: 2, sessions: 10, students: 28, removedRows: 1500 });
 assert.deepEqual(plain(calls), [['platform_demo_refresh', { p_org: uuid(1) }]]);
 for (const data of [null, {}, { seedVersion: 12, courses: 2, lessons: 6, groups: 2, sessions: 10, students: 28 }, { seedVersion: 12, courses: 2, lessons: 6, groups: 2, sessions: 10, students: 28, removedRows: -1 }]) {
  const { svc: bad } = service(async () => ({ data, error: null }));
  await assert.rejects(bad.refresh(uuid(1)), e => e.status === 503 && e.reason === 'unavailable');
 }
 const { svc: refused } = service(async () => ({ data: null, error: { code: 'PT409', message: 'This demo space holds content that Clear does not remove: enrolled students. Remove it first.' } }));
 await assert.rejects(refused.refresh(uuid(1)), e => e.status === 409 && e.reason === 'has_students');
});
test('service: database refusals map to a closed vocabulary; unknown text and unknown codes never leak', () => {
 const { mod } = service(async () => ({}));
 const cases = [
  [{ code: '42501', message: 'Platform administration denied' }, 403, 'forbidden'],
  [{ code: 'PT404', message: 'Portal unavailable' }, 404, 'not_found'],
  [{ code: 'PT409', message: 'This space is not marked as a demo space' }, 409, 'demo_not_marked'],
  [{ code: 'PT409', message: 'Demo data is already present. Clear it first.' }, 409, 'demo_filled'],
  [{ code: 'PT409', message: 'The teacher has not accepted the invitation yet' }, 409, 'not_accepted'],
  [{ code: 'PT409', message: 'A space with enrolled students cannot receive demo data' }, 409, 'has_students'],
  [{ code: 'PT409', message: 'A space with enrolled students cannot become a demo space' }, 409, 'has_students'],
  [{ code: 'PT409', message: 'Clear the demo data before turning demo off' }, 409, 'demo_not_cleared'],
  [{ code: 'PT409', message: 'something else entirely' }, 409, 'conflict'],
  [{ code: '22023', message: 'x' }, 400, 'invalid'],
  [{ code: 'XX000', message: 'relation "private.demo_spaces" does not exist' }, 503, 'unavailable'],
  [{}, 503, 'unavailable'],
 ];
 for (const [error, status, reason] of cases) { const e = mod.demoError(error); assert.equal(e.status, status); assert.equal(e.reason, reason); assert.doesNotMatch(e.message, /private\.|relation|does not exist/); }
});
test('service: a malformed or missing reply is unavailable, never success', async () => {
 for (const data of [null, undefined, {}, { demo: 'yes' }, 'ok']) {
  const { svc } = service(async () => ({ data, error: null }));
  await assert.rejects(svc.status(uuid(1)), e => e.status === 503 && e.reason === 'unavailable');
 }
 for (const [op, data] of [['fill', {}], ['fill', { seedVersion: 2, courses: -1, lessons: 1, groups: 1, sessions: 1, students: 1 }], ['fill', { seedVersion: '2', courses: 1, lessons: 1, groups: 1, sessions: 1, students: 1 }], ['fill', { seedVersion: 2, courses: 1, lessons: 1, groups: 1, sessions: 1 }], ['clear', {}], ['clear', { removedRows: 'many' }], ['setDemo', {}], ['setDemo', { demo: false }]]) {
  const { svc } = service(async () => ({ data, error: null }));
  await assert.rejects(op === 'setDemo' ? svc.setDemo(uuid(1), true) : svc[op](uuid(1)), e => e.status === 503, op + JSON.stringify(data));
 }
 const { svc } = service(async () => ({ data: null, error: { code: 'PT409', message: 'Demo data is already present. Clear it first.' } }));
 await assert.rejects(svc.fill(uuid(1)), e => e.reason === 'demo_filled');
});

// ---------------------------------------------------------------- HTTP
class Response { constructor(body, init) { this.body = body; this.status = init?.status ?? 200; this.headers = init?.headers ?? {}; } }
const req = (method, body, { url = 'https://admin.example/api/platform-admin/portals/x/demo', type = 'application/json' } = {}) => ({ method, url, headers: { get: k => ({ 'content-type': type })[k.toLowerCase()] ?? null },
 body: body === undefined ? null : { getReader() { const bytes = Buffer.from(typeof body === 'string' ? body : JSON.stringify(body)); let done = false; return { read: async () => done ? { done: true } : (done = true, { done: false, value: new Uint8Array(bytes) }), cancel: async () => {} }; } } });
function http({ status = 'ok', origin = true, svc = {} } = {}) {
 const calls = [];
 const portals = load('server/http/platform-admin-portals.ts', {
  'server-only': {}, 'next/server': { NextResponse: { json: (body, init) => new Response(body, init) }, NextRequest: class {} },
  '@/shared/contracts/platform-provisioning': load('shared/contracts/platform-provisioning.ts'),
  '@/server/services/platform-admin': { getPlatformAdminAccess: async () => { calls.push(['access']); return status === 'ok' ? { status, client: { id: 'client' } } : { status }; } },
  '@/server/services/platform-provisioning': { platformProvisioningService: () => ({}), acceptTeacherInvitation: async () => ({}), previewTeacherInvitation: async () => ({}) },
  '@/server/http/firebase/route': { validFirebaseOrigin: () => origin }, '@/server/services/application-auth': { getApplicationViewer: async () => null },
  '@/server/integrations/supabase': { getSupabaseServerClient: async () => ({}) }, '@/shared/auth-config': { isFirebaseStaging: () => true },
 });
 const service = {
  status: async id => { calls.push(['status', id]); return { demo: false, filled: false, seedVersion: null, filledAt: null, latestSeedVersion: 2 }; },
  setDemo: async (id, on) => { calls.push(['setDemo', id, on]); return { organizationId: id, demo: on }; },
  fill: async id => { calls.push(['fill', id]); return { seedVersion: 2, courses: 2, lessons: 5, groups: 2, sessions: 9, students: 28 }; },
  clear: async id => { calls.push(['clear', id]); return { removedRows: 108 }; },
  refresh: async id => { calls.push(['refresh', id]); return { seedVersion: 12, courses: 2, lessons: 6, groups: 2, sessions: 10, students: 28, removedRows: 108 }; }, ...svc,
 };
 const mod = load('server/http/platform-admin-demo.ts', { 'server-only': {}, 'next/server': { NextRequest: class {} }, '@/shared/contracts/platform-demo': contract, '@/server/http/platform-admin-portals': portals, '@/server/services/platform-demo': { platformDemoService: () => service } });
 return { mod, calls };
}
test('HTTP: anonymous, unavailable and non-administrators never reach any demo operation', async () => {
 for (const [status, expected] of [['anonymous', 401], ['forbidden', 403], ['unavailable', 404]]) {
  for (const body of [undefined, { action: 'mark' }, { action: 'unmark' }, { action: 'fill' }, { action: 'clear' }, { action: 'refresh' }]) {
   const h = http({ status }); const r = await h.mod.platformDemoHTTP(req(body === undefined ? 'GET' : 'POST', body), uuid(1));
   assert.equal(r.status, expected, status + JSON.stringify(body)); assert.deepEqual(h.calls.map(c => c[0]), ['access']);
  }
 }
});
test('HTTP: writes need an exact origin first, JSON, a bounded size and a strict verb-only body; the space comes only from the path', async () => {
 const cross = http({ origin: false }); assert.equal((await cross.mod.platformDemoHTTP(req('POST', { action: 'fill' }), uuid(1))).status, 403); assert.deepEqual(cross.calls, []);
 assert.equal((await http().mod.platformDemoHTTP(req('POST', { action: 'fill' }, { type: 'text/plain' }), uuid(1))).status, 415);
 assert.equal((await http().mod.platformDemoHTTP(req('POST', 'x'.repeat(32001)), uuid(1))).status, 413);
 assert.equal((await http().mod.platformDemoHTTP(req('POST', '{'), uuid(1))).status, 400);
 for (const bad of [{ action: 'fill', organizationId: uuid(2) }, { action: 'fill', userId: uuid(3) }, { action: 'mark', role: 'owner' }, { action: 'clear', email: 'x@example.test' }, { action: 'delete' }, { action: ['fill'] }, {}, []]) {
  const h = http(); const r = await h.mod.platformDemoHTTP(req('POST', bad), uuid(1)); assert.equal(r.status, 400, JSON.stringify(bad));
  assert.equal(h.calls.some(c => ['setDemo', 'fill', 'clear', 'refresh'].includes(c[0])), false, 'nothing ran for ' + JSON.stringify(bad));
 }
 assert.equal((await http().mod.platformDemoHTTP(req('POST', { action: 'fill' }, { url: 'https://admin.example/x?org=1' }), uuid(1))).status, 400);
 assert.equal((await http().mod.platformDemoHTTP(req('GET', undefined, { url: 'https://admin.example/x?org=1' }), uuid(1))).status, 400);
 for (const id of ['x', '../1', uuid(1) + '0', uuid(1).toUpperCase().replace(/-/g, '_')]) assert.equal((await http().mod.platformDemoHTTP(req('GET'), id)).status, 404, id);
});
test('HTTP: each verb runs exactly its operation for the path space; replies are never cached', async () => {
 for (const [action, expected] of [['mark', ['setDemo', uuid(1), true]], ['unmark', ['setDemo', uuid(1), false]], ['fill', ['fill', uuid(1)]], ['clear', ['clear', uuid(1)]]]) {
  const h = http(); const r = await h.mod.platformDemoHTTP(req('POST', { action }), uuid(1));
  assert.equal(r.status, 200); assert.deepEqual(h.calls.filter(c => c[0] !== 'access'), [expected]); assert.match(r.headers['Cache-Control'], /no-store/);
 }
 const h = http(); const s = await h.mod.platformDemoHTTP(req('GET'), uuid(1)); assert.equal(s.status, 200); assert.deepEqual(h.calls.filter(c => c[0] !== 'access'), [['status', uuid(1)]]);
});
test('HTTP: a database refusal keeps its status and reason; anything unexpected becomes a generic 503', async () => {
 const h = http({ svc: { fill: async () => { throw failure('The teacher has not accepted the invitation yet.', 409, 'not_accepted'); } } });
 const r = await h.mod.platformDemoHTTP(req('POST', { action: 'fill' }), uuid(1)); assert.equal(r.status, 409); assert.equal(r.body.reason, 'not_accepted');
 const boom = http({ svc: { clear: async () => { throw new Error('relation private.demo_spaces exploded'); } } });
 const b = await boom.mod.platformDemoHTTP(req('POST', { action: 'clear' }), uuid(1)); assert.equal(b.status, 503); assert.doesNotMatch(JSON.stringify(b.body), /private\.|exploded/);
});
test('route: the demo endpoint exists once, as GET and POST, and the source has no console output or injectable identifiers', () => {
 assert.match(read('app/api/platform-admin/portals/[portalId]/demo/route.ts'), /timedPlatformDemoRoute as GET, timedPlatformDemoRoute as POST/);
 const code = (read('server/http/platform-admin-demo.ts') + read('server/services/platform-demo.ts')).replace(/\/\*[\s\S]*?\*\/|(^|[^:])\/\/.*$/gm, '$1');
 assert.doesNotMatch(code, /console\.|p_user|p_role|p_actor|searchParams/);
});

// ---------------------------------------------------------------- teacher Home label
test('Home label: shown only when every teaching space was confirmed as a demo space', () => {
 const { showDemoLabel, teachingSpaceIds } = teacherHome;
 assert.equal(showDemoLabel([uuid(1)], [true]), true);
 assert.equal(showDemoLabel([uuid(1), uuid(2)], [true, true]), true);
 assert.equal(showDemoLabel([uuid(1)], [false]), false, 'a non-demo space is never labelled');
 assert.equal(showDemoLabel([uuid(1), uuid(2)], [true, false]), false, 'a real space next to a demo space is not labelled');
 assert.equal(showDemoLabel([], []), false, 'no space, no label');
 assert.equal(showDemoLabel([uuid(1)], []), false, 'no answer, no label');
 assert.equal(showDemoLabel([uuid(1), uuid(2)], [true]), false, 'a missing answer, no label');
 assert.equal(showDemoLabel([uuid(1)], ['true']), false, 'only a real boolean true counts');
 assert.equal(showDemoLabel(Array.from({ length: 11 }, (_, i) => uuid(i)), Array(11).fill(true)), false, 'too many spaces to confirm');
 const ids = teachingSpaceIds([{ id: uuid(1), name: 'A' }], { ok: true, value: [{ id: uuid(9), organization_id: uuid(2), title: 't', status: 'draft' }, { id: uuid(8), organization_id: uuid(1), title: 't', status: 'draft' }] });
 assert.deepEqual([...ids].sort(), [uuid(1), uuid(2)].sort(), 'creation spaces plus the spaces of listed courses, once each');
 assert.deepEqual([...teachingSpaceIds([{ id: uuid(1), name: 'A' }], { ok: false, status: 503 })], [uuid(1)]);
});
test('Home label: the database check never throws or shows an error to the teacher', async () => {
 const mod = load('server/services/demo-space.ts', { 'server-only': {} });
 assert.equal(await mod.spaceIsDemo({ rpc: async () => ({ data: true, error: null }) }, uuid(1)), true);
 for (const result of [{ data: false, error: null }, { data: null, error: null }, { data: 'true', error: null }, { data: true, error: { code: '42501' } }, { data: 1, error: null }]) assert.equal(await mod.spaceIsDemo({ rpc: async () => result }, uuid(1)), false);
 assert.equal(await mod.spaceIsDemo({ rpc: async () => { throw new Error('network'); } }, uuid(1)), false);
 assert.equal(await mod.spaceIsDemo({ rpc: async (name, args) => { assert.equal(name, 'space_is_demo'); assert.deepEqual(Object.keys(args), ['p_org']); return { data: true, error: null }; } }, uuid(1)), true);
});
test('Home label: the Home loader answers with demo=false on any failure, and the view renders the label only when the server said so', () => {
 const loader = read('server/services/teacher-home.ts');
 assert.match(loader, /async function demoLabel[\s\S]*catch \{ return false; \}/);
 assert.match(loader, /const demo = demoLabel\(/); assert.match(loader, /demo: demoShown/);
 const view = read('frontend/features/teacher-home/home-view.tsx');
 assert.equal((view.match(/<DemoLabel \/>/g) || []).length, 2, 'Home and first visit only');
 for (const m of view.matchAll(/<DemoLabel \/>/g)) assert.match(view.slice(Math.max(0, m.index - 20), m.index), /data\.demo (?:&&|\?) $/, 'always behind data.demo');
 assert.doesNotMatch(view, /demo\s*\|\|\s*true|demo: true|data\.demo\s*=/);
});

// ---------------------------------------------------------------- locales
test('locales: every demo string exists in English and Arabic with the same placeholders; teacher words only on teacher screens', () => {
 const ours = k => /^(pa\.demo\.|pa\.activity\.demo_|pa\.err\.(demo_|not_accepted|has_students)|demo\.)/.test(k);
 assert.deepEqual(Object.keys(messages.en).sort(), Object.keys(messages.ar).sort(), 'en and ar keys are in sync');
 const keys = Object.keys(messages.en).filter(ours);
 assert.ok(keys.length >= 45);
 const holes = s => (s.match(/\{\w+\}/g) ?? []).sort().join();
 for (const k of keys) {
  assert.ok(messages.en[k].trim() && messages.ar[k].trim(), k);
  assert.equal(holes(messages.en[k]), holes(messages.ar[k]), k + ' placeholders');
  assert.match(messages.ar[k], /[؀-ۿ]/, k + ' has Arabic text');
  assert.notEqual(messages.ar[k], messages.en[k], k);
 }
 const teacher = ['demo.space_label'];
 for (const k of teacher) assert.doesNotMatch(messages.en[k] + messages.ar[k], /organi[sz]ation|tenant|slug|program|stage|module|website studio|منظمة|مؤسسة|برنامج|مرحلة|وحدة/i, k);
 for (const k of ['pa.demo.filled']) for (const v of ['courses', 'lessons', 'groups', 'sessions', 'students']) assert.match(messages.en[k], new RegExp('\\{' + v + '\\}'));
});
test('admin UI: demo controls block double clicks, lock after an unknown outcome and never retry it automatically', () => {
 const ui = read('frontend/features/platform-admin/demo-section.tsx');
 assert.match(ui, /if \(inflight\.current \|\| unknown\) return/);
 assert.match(ui, /out\.reason === 'network'\) \{ setUnknown\(true\); return; \}/);
 assert.doesNotMatch(ui, /setTimeout|setInterval|retry\(/);
 assert.match(ui, /disabled=\{locked \|\| status\.filled \|\| !accepted\}/, 'Fill needs an accepted invitation');
 assert.match(ui, /disabled=\{locked \|\| status\.filled\}/, 'Turn demo off only when cleared');
 assert.match(ui, /disabled=\{locked \|\| !status\.filled\}/, 'Clear only when filled');
 const form = read('frontend/features/platform-admin/provision-form.tsx');
 assert.match(form, /useState\(false\);\s*\n\s*const \[demoState/, 'the Demo space checkbox is off by default');
 assert.match(form, /if \(demo\) void markDemo\(out\.data\.organizationId\)/, 'demo is marked only after provisioning succeeded');
 assert.doesNotMatch(form, /toRequest\([^)]*demo/, 'the provisioning request never carries demo');
 assert.match(form, /demoState === 'unknown'[\s\S]*pa\.demo\.partial_unknown/);
});

// ---------------------------------------------------------------- the real middleware (Firebase staging)
test('middleware: with Firebase staging on, the demo route is reachable for exactly /api/platform-admin/portals/<uuid>/demo and nothing near it', () => {
 class NextResponse { constructor(body, options = {}) { this.status = options.status ?? 200; this.kind = options.kind ?? 'response'; } static next() { return new NextResponse('', { kind: 'next' }); } static json(body, options) { return new NextResponse('', { ...options, kind: 'json' }); } static redirect() { return new NextResponse('', { status: 307, kind: 'redirect' }); } }
 const middleware = load('middleware.ts', {
  '@/shared/public-website': load('shared/public-website.ts', { zod: require('zod') }), '@/shared/website-routes': load('shared/website-routes.ts'),
  '@clerk/nextjs/server': { clerkMiddleware: () => () => assert.fail('the legacy handler must not run in Firebase staging'), createRouteMatcher: () => () => false },
  '@/shared/auth-config': { isFirebaseStaging: () => true }, 'next/server': { NextResponse },
 }).default;
 const run = path => middleware({ nextUrl: new URL('https://platform.example' + path), url: 'https://platform.example' + path }, {});
 const id = '1234abcd-0000-4000-8000-00000000000f', base = '/api/platform-admin/portals/';
 for (const ok of [base + id + '/demo', base + id, '/api/platform-admin/portals']) assert.equal(run(ok).kind, 'next', ok + ' passes through');
 const refused = [base + id + '/demo/', base + id + '/demo/extra', base + id + '/other', base + id + '/demo2', base + id + '//demo', base + 'not-a-uuid/demo', base + id.slice(1) + '/demo', base + id + 'a/demo', base + '/demo', base + id + '/Demo', base + id.toUpperCase() + '/demo', '/api/platform-admin/demo', base + id + '/demo.json'];
 for (const path of refused) { const r = run(path); assert.equal(r.kind, 'json', path + ' stays behind the catch-all'); assert.equal(r.status, 503, path); }
});
