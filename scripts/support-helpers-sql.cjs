// Only called by the localhost disposable database harness. No development access, no Firebase: the account directory is a stand-in.
// The Support helpers route for real against real functions: the HTTP handler, the administrator gate, the service and the contract, with a client that
// calls the local database as the signed-in person (what PostgREST does). Then the notification settings' question, through its own route.
const assert = require('node:assert/strict'), { randomUUID } = require('node:crypto'), fs = require('fs'), vm = require('vm'), ts = require('typescript');
function load(file, deps = {}, env = {}) {
  const m = { exports: {} };
  vm.runInNewContext(ts.transpileModule(fs.readFileSync(file, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText,
    { module: m, exports: m.exports, URL, Buffer, Response, process: { env }, require: n => n === 'server-only' ? {} : n === 'zod' ? require(n) : n in deps ? deps[n] : (() => { throw Error('Unexpected import ' + n); })() });
  return m.exports;
}
const claimsFor = sub => JSON.stringify({ iss: 'https://securetoken.google.com/diagonproduction', aud: 'diagonproduction', role: 'authenticated', email_verified: true, email: sub + '@example.test', auth_time: Math.floor(Date.now() / 1000), sub });

module.exports = async function (makeClient, admin) {
  const c = await makeClient();
  const run = randomUUID(), sub = who => `shr-${run}-${who}`;
  let signedIn = null;
  const asPerson = async work => {
    await c.query('begin'); await c.query('set local role authenticated'); await c.query("select set_config('request.jwt.claims',$1,true)", [claimsFor(sub(signedIn))]);
    try { const out = await work(); await c.query('commit'); return out; } catch (e) { await c.query('rollback'); throw e; }
  };
  // supabase-js as far as these routes use it: named arguments, { data, error }.
  const rpc = async (name, args = {}) => {
    assert.match(name, /^[a-z_]+$/);
    const keys = Object.keys(args), list = keys.map((k, i) => { assert.match(k, /^p_[a-z_]+$/); return `${k} => $${i + 1}`; }).join(',');
    const values = keys.map(k => args[k] !== null && typeof args[k] === 'object' ? JSON.stringify(args[k]) : args[k]);
    try { return { data: await asPerson(async () => (await c.query(`select public.${name}(${list}) v`, values)).rows[0].v), error: null }; }
    catch (e) { if (!e.code) throw e; return { data: null, error: { code: e.code, message: e.message } }; }
  };
  // The sign-in provider: who owns which address.
  const accounts = ['owner', 'assistant', 'helper', 'student'].map(who => ({ uid: sub(who), email: `${who}@example.test`, emailVerified: true, disabled: false }))
    .concat({ uid: sub('unverified'), email: 'unverified@example.test', emailVerified: false, disabled: false }, { uid: sub('never'), email: 'never@example.test', emailVerified: true, disabled: false });
  const directory = {
    getUserByEmail: async email => accounts.find(a => a.email === email) ?? Promise.reject(Object.assign(new Error('none'), { code: 'auth/user-not-found' })),
    getUsers: async ids => ({ users: accounts.filter(a => ids.some(i => i.uid === a.uid)) }),
  };
  const viewer = async () => signedIn && { backend: 'firebase', id: 'x', displayName: signedIn };
  const shared = {
    'next/server': { NextResponse: Response }, '@/shared/auth-config': { isFirebaseStaging: () => true }, '@/server/services/application-auth': { getApplicationViewer: viewer },
    '@/server/integrations/supabase': { getSupabaseServerClient: async () => ({ rpc }) }, '@/server/services/rate-limit': { personLimit: async () => ({ allowed: true }), tooManyTries: '' }, '@/server/http/firebase/route': { validFirebaseOrigin: r => r.headers.get('origin') === 'https://lms.example.test' },
    'next/navigation': {}, '@/server/integrations/firebase-admin': { getFirebaseAdminAuth: () => directory },
  };
  const gate = load('server/services/platform-admin.ts', shared);
  const provisioning = load('server/services/platform-provisioning.ts', { 'node:crypto': require('node:crypto'), '@/server/services/invitation-delivery': {}, '@/shared/invitation-link': {} });
  const portals = load('server/http/platform-admin-portals.ts', { ...shared, '@/shared/contracts/platform-provisioning': {}, '@/server/services/platform-admin': gate, '@/server/services/platform-provisioning': provisioning });
  const { platformSupportHelpersHTTP } = load('server/http/platform-admin-support.ts', { ...shared, '@/server/http/platform-admin-portals': portals,
    '@/shared/contracts/platform-support': load('shared/contracts/platform-support.ts'), '@/server/services/platform-support': load('server/services/platform-support.ts', { ...shared, '@/server/services/platform-provisioning': provisioning }) });
  const contract = load('shared/contracts/communications.ts');
  const { communicationsPOST } = load('server/http/communications.ts', { ...shared, zod: require('zod'), '@/shared/contracts/communications': contract,
    '@/server/services/communications': load('server/services/communications.ts', { ...shared, '@/shared/contracts/communications': contract }) }, { LMS_DATA_BACKEND: 'supabase-staging' });
  const call = async (who, handler, url, body) => {
    signedIn = who;
    const r = await handler(new Request('https://lms.example.test' + url, body ? { method: 'POST', headers: { origin: 'https://lms.example.test', 'content-type': 'application/json' }, body: JSON.stringify(body) } : {}));
    return { status: r.status, body: await r.json() };
  };
  const helpers = (who, body) => call(who, platformSupportHelpersHTTP, '/api/platform-admin/support-helpers', body);
  const talk = (who, body) => call(who, communicationsPOST, '/api/communications', body);

  try {
    const ids = {};
    for (const who of ['platform', 'owner', 'assistant', 'helper', 'student']) { signedIn = who; ids[who] = await asPerson(async () => (await c.query('select public.onboard_firebase_profile() v')).rows[0].v); }
    await admin.query("insert into private.platform_admins(user_id,note) values($1,'synthetic')", [ids.platform]);
    const org = randomUUID(), course = randomUUID(), off = randomUUID();
    await admin.query("insert into public.organizations(id,name,slug) values($1,'Synthetic support space',$2)", [org, 'shr-' + org]);
    await admin.query("insert into public.organization_memberships(organization_id,user_id,role,status,joined_at) values($1,$2,'owner','active',now()),($1,$3,'assistant','active',now())", [org, ids.owner, ids.assistant]);
    await admin.query("insert into public.courses(id,organization_id,title,slug,status) values($1,$2,'Course','shr-course','published')", [course, org]);
    await admin.query("insert into public.course_offerings(id,course_id,name,status) values($1,$2,'Run','active')", [off, course]);
    await admin.query("insert into public.enrollments(offering_id,user_id,status) values($1,$2,'active')", [off, ids.student]);

    const add = { action: 'add', email: 'helper@example.test' }, remove = { action: 'remove', userId: ids.helper };
    for (const who of ['owner', 'assistant', 'helper', 'student']) for (const body of [undefined, add, remove]) assert.equal((await helpers(who, body)).status, 403, `${who} ${body?.action ?? 'list'}`);
    for (const body of [undefined, add, remove]) assert.equal((await helpers(null, body)).status, 401, 'signed out');
    assert.equal((await admin.query('select count(*)::int n from private.support_operators where user_id=$1', [ids.helper])).rows[0].n, 0, 'nothing was written');
    console.log('PASS support helpers route: an owner, an assistant, a helper, a student and a signed-out caller are refused');

    const ticket = (await talk('student', { domain: 'support', action: 'create', requestId: randomUUID(), data: { organizationId: org, category: 'other', subject: 'Synthetic', body: 'Help' } })).body.id;
    const assignees = async () => (await talk('owner', { domain: 'support', action: 'get', id: ticket })).body.assignees.map(a => a.id);
    assert.equal((await assignees()).includes(ids.helper), false);
    assert.deepEqual(await helpers('platform', add), { status: 200, body: { userId: ids.helper, active: true, changed: true } });
    assert.deepEqual(await helpers('platform', add), { status: 200, body: { userId: ids.helper, active: true, changed: false } }, 'twice is harmless');
    assert.equal((await assignees()).includes(ids.helper), true, 'the added helper can be assigned');
    const item = (await helpers('platform')).body.items.find(i => i.userId === ids.helper);
    assert.deepEqual({ email: item.email, accountActive: item.accountActive, keys: Object.keys(item).sort() }, { email: 'helper@example.test', accountActive: true, keys: ['accountActive', 'email', 'name', 'userId'] });
    assert.deepEqual(await helpers('platform', remove), { status: 200, body: { userId: ids.helper, active: false, changed: true } });
    assert.equal((await assignees()).includes(ids.helper), false, 'the removed helper cannot');
    assert.equal((await helpers('platform')).body.items.some(i => i.userId === ids.helper), false);
    for (const [email, status, reason] of [['nobody@example.test', 404, 'no_account'], ['unverified@example.test', 409, 'account_not_ready'], ['never@example.test', 409, 'account_not_ready']]) {
      const r = await helpers('platform', { action: 'add', email }); assert.deepEqual([r.status, r.body.reason], [status, reason], email);
    }
    console.log('PASS support helpers route: add and remove show up in the list and in the ticket assignees; unknown, unverified and never signed-in accounts are refused');

    const offered = async who => (await talk(who, { domain: 'notifications', action: 'events' })).body.events.includes('support_ticket');
    assert.deepEqual([await offered('owner'), await offered('assistant'), await offered('student')], [true, false, false]);
    signedIn = 'owner';
    await rpc('staff_command', { p_action: 'set', p_organization_id: org, p_data: { userId: ids.assistant, revision: 0, preset: 'helper', switches: { handleSupport: true } } }).then(r => assert.equal(r.error, null));
    assert.equal(await offered('assistant'), true, 'the "answer support tickets" permission brings the switch');
    console.log('PASS notification settings: the ticket switch is offered to the owner and to an assistant with the permission, not to an assistant without it or a student');
  } finally { await c.end(); }
};
