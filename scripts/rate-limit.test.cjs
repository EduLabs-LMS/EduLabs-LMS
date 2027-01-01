// Rate limits in the database (20261231200000, SECURITY-REVIEW-V1.md L-5): the migration's shape, the server limiter around it (keys, fallback, its own sign-in) and the
// routes that use it. Counting under concurrency, time and a restart are in supabase/tests/rate-limits.sql and scripts/rate-limits-concurrency.cjs.
const { test } = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), vm = require('node:vm'), ts = require('typescript'), crypto = require('node:crypto');
const limiterCases = require('./lib/limiter-cases.cjs');
const read = f => fs.readFileSync(f, 'utf8'), plain = v => JSON.parse(JSON.stringify(v));
function load(file, deps = {}, extra = {}) {
  const m = { exports: {} };
  vm.runInNewContext(ts.transpileModule(read(file), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText,
    { module: m, exports: m.exports, URL, Buffer, Request, Response, AbortController, AbortSignal, setTimeout, clearTimeout, process: { env: {} }, console, ...extra, require: n => n === 'server-only' ? {} : ['zod', 'node:crypto', 'node:net'].includes(n) ? require(n) : n in deps ? deps[n] : (() => { throw Error('Unexpected import ' + n); })() });
  return m.exports;
}
const memory = load('server/services/password-reset-limiter.ts');
const shared = load('shared/password-reset.ts');
const { requestPasswordReset } = load('server/services/password-reset.ts', { '@/shared/password-reset': shared, '@/server/services/password-reset-email': {}, '@/server/services/invitation-delivery': {} });
function service({ staging = true, rpc, exchange, minted = [], warnings = [] } = {}) {
  const clients = [];
  const mod = load('server/services/rate-limit.ts', { '@/server/busy': { busyFetch: () => fetch },
    '@supabase/supabase-js': { createClient: (url, key, options) => ({ rpc: (name, args) => ({ abortSignal: async signal => { const token = await options.accessToken(); clients.push({ url, key, name, args, token }); return rpc(name, args, signal); } }) }) },
    '@/server/integrations/firebase-admin': { getFirebaseAdminAuth: () => ({ createCustomToken: async (uid, claims) => { minted.push([uid, claims]); return 'custom-' + minted.length; } }) },
    '@/server/services/password-reset-limiter': memory, '@/shared/auth-config': { isFirebaseStaging: () => staging }, '@/shared/supabase-config': { getSupabaseConfig: () => ({ url: 'https://example.supabase.co', publishableKey: 'sb_publishable_test' }) },
  }, { fetch: exchange ?? (async () => ({ ok: true, json: async () => ({ idToken: 'id-token', expiresIn: '3600' }) })), console: { warn: (...a) => warnings.push(a) } });
  return { ...mod, clients, minted, warnings };
}

test('migration: one transaction, hashed keys only, closed to every client role, and the weekly clean-up gains one step', () => {
  const sql = read('supabase/migrations/20261231200000_rate_limits.sql'), code = sql.replace(/--.*$/gm, '');
  assert.match(code, /^\s*begin;/); assert.match(code, /commit;\s*$/); assert.ok(!sql.includes('\r')); assert.doesNotMatch(code, /\b(drop|cascade)\b/i);
  assert.match(code, /key bytea primary key check \(octet_length\(key\)=32\)/); assert.match(code, /revoke all on private\.rate_limit_buckets from public,anon,authenticated,service_role;/);
  for (const grant of code.match(/grant [^;]*;/g)) assert.match(grant, /to (edulabs_limiter|authenticator)$|to (edulabs_limiter|authenticator);/, grant);
  const body = f => { const s = read(f); return s.slice(s.indexOf('create or replace function private.worker_retention('), s.indexOf('-- create or replace drops a SET clause')); };
  const before = body('supabase/migrations/20261231150000_notification_cleanup.sql'), after = body('supabase/migrations/20261231200000_rate_limits.sql');
  const step = after.slice(after.indexOf(' -- 6. '), after.indexOf(' total:=case')); assert.ok(step.length > 100); assert.equal(after.replace(step, ''), before, 'the latest body, and only the new step');
  assert.match(code, /alter function private\.worker_retention\(boolean\) set lock_timeout = '3s';/);
});

test('the limiter in memory passes the shared cases', async () => {
  let t = 1_000_000; await limiterCases({ make: rules => memory.createLimiter(rules, () => t), advance: async ms => { t += ms; }, reset: requestPasswordReset, resetRules: memory.passwordResetRules });
});

test('keys: the database gets a SHA-256 and the rule\'s own numbers, never the address, email or id', async () => {
  const s = service(), calls = [];
  const lim = s.createDatabaseLimiter(memory.passwordResetRules, async (name, args) => { calls.push([name, args]); return 0; }, () => assert.fail('no fallback'));
  assert.deepEqual(plain(await lim.take('email', 'person@example.test')), { allowed: true }); await lim.release('email', 'person@example.test');
  const id = crypto.createHash('sha256').update('email\nperson@example.test').digest('hex');
  assert.deepEqual(plain(calls), [['rate_limit_take', { p_key: id, p_limit: 3, p_window_ms: 900000 }], ['rate_limit_release', { p_key: id }]]);
  assert.notEqual(s.bucketKey('a', 'bc'), s.bucketKey('ab', 'c'));
  const full = s.createDatabaseLimiter(memory.passwordResetRules, async () => 42, () => {}); assert.deepEqual(plain(await full.take('ip', 'x')), { allowed: false, retryAfterSeconds: 42 });
  await assert.rejects(lim.take('missing', 'k'), /Unknown limiter scope/);
});

test('fallback: no answer, a refusal or a strange answer counts that request in memory, with the same limit, and logs a number only', async () => {
  for (const answer of [async () => { throw Error('down'); }, async () => null, async () => -1, async () => 'x', async () => 1.5]) {
    const logged = []; const lim = service().createDatabaseLimiter({ a: { limit: 2, windowMs: 60_000 } }, answer, n => logged.push(n));
    assert.deepEqual([(await lim.take('a', 'k')).allowed, (await lim.take('a', 'k')).allowed, (await lim.take('a', 'k')).allowed], [true, true, false]); assert.deepEqual(logged, [1], 'one line, not three');
  }
  let t = 0; const logged = [], lim = service().createDatabaseLimiter({ a: { limit: 2, windowMs: 60_000 } }, async () => { throw Error('down'); }, n => logged.push(n), memory.createLimiter({ a: { limit: 2, windowMs: 60_000 } }, () => t), () => t);
  for (let i = 0; i < 5; i++) await lim.take('a', 'k'); t = 60_000; await lim.take('a', 'k'); assert.deepEqual(logged, [1, 5], 'once a minute, with what was missed');
});
test('fallback: one request only; a token goes back to where it was taken', async () => {
  let up = false; const calls = [];
  const lim = service().createDatabaseLimiter({ a: { limit: 1, windowMs: 60_000 } }, async name => { calls.push(name); if (!up) throw Error('down'); return 0; }, () => {});
  assert.equal((await lim.take('a', 'k')).allowed, true); assert.equal((await lim.take('a', 'k')).allowed, false); await lim.release('a', 'k'); assert.equal((await lim.take('a', 'k')).allowed, true, 'given back in memory');
  assert.ok(!calls.includes('rate_limit_release'));
  up = true; assert.equal((await lim.take('a', 'k')).allowed, true, 'the next request asks the database again'); await lim.release('a', 'k'); assert.equal(calls.at(-1), 'rate_limit_release');
});

test('production call: signs in as the limiter role only, keeps that token, one exchange at a time, and renews it before it ends', async () => {
  let t = 0, exchanges = 0; const s = service({ rpc: async () => ({ data: 0, error: null }), exchange: async (url, init) => { exchanges++; assert.match(url, /accounts:signInWithCustomToken/); assert.match(JSON.parse(init.body).token, /^custom-/); return { ok: true, json: async () => ({ idToken: 'id-' + exchanges, expiresIn: '3600' }) }; } });
  const call = s.databaseCall(s.limiterIdentity(() => t));
  await Promise.all([call('rate_limit_take', {}), call('rate_limit_take', {})]); await call('rate_limit_take', {}); assert.equal(exchanges, 1);
  assert.deepEqual(plain(s.minted), [['edulabs-rate-limiter', { role: 'edulabs_limiter' }]]); assert.deepEqual(s.clients.map(c => c.token), ['id-1', 'id-1', 'id-1']); assert.equal(s.clients[0].key, 'sb_publishable_test');
  t = 3_301_000; await call('rate_limit_take', {}); assert.equal(exchanges, 2); assert.equal(s.clients.at(-1).token, 'id-2');
});
test('production call: a database error, a refused sign-in and a hanging answer all reject, the last one in time', async () => {
  const refused = service({ rpc: async () => ({ data: null, error: { code: 'PGRST202' } }) }); await assert.rejects(refused.databaseCall()('rate_limit_take', {}));
  const noSignIn = service({ rpc: async () => assert.fail('not asked'), exchange: async () => ({ ok: false, json: async () => ({}) }) }); await assert.rejects(noSignIn.databaseCall()('rate_limit_take', {}));
  let aborted = false; const slow = service({ rpc: (n, a, signal) => new Promise(() => { signal.addEventListener('abort', () => { aborted = true; }); }) });
  const started = Date.now(); await assert.rejects(slow.databaseCall(slow.limiterIdentity(), 50)('rate_limit_take', {}), /timed out/); assert.ok(Date.now() - started < 1000); assert.equal(aborted, true);
});
test('sharedLimiter: the database on the Firebase platform (a line with a count and nothing else when it is lost), memory elsewhere', async () => {
  const s = service({ rpc: async () => ({ data: null, error: {} }) }); const lim = s.sharedLimiter({ a: { limit: 1, windowMs: 60_000 } });
  assert.equal((await lim.take('a', 'secret-key')).allowed, true); assert.deepEqual(plain(s.warnings), [['rate_limit_fallback', { requests: 1 }]]);
  const local = service({ staging: false, rpc: async () => assert.fail('not asked') }); assert.equal((await local.sharedLimiter({ a: { limit: 1, windowMs: 60_000 } }).take('a', 'k')).allowed, true); assert.equal(local.clients.length, 0);
});

test('numbers: the limits that existed are unchanged', () => {
  assert.deepEqual(plain(memory.passwordResetRules), { email: { limit: 3, windowMs: 900000 }, emailDay: { limit: 10, windowMs: 86400000 }, ip: { limit: 20, windowMs: 900000 }, shared: { limit: 200, windowMs: 900000 } });
  const route = read('server/http/firebase/route.ts');
  for (const rule of ["'session:ip': { limit: 120, windowMs: 60_000 }", "'session:uid': { limit: 30, windowMs: 60_000 }", "'provision:ip': { limit: 60, windowMs: 60_000 }", "'provision:uid': { limit: 15, windowMs: 60_000 }"]) assert.ok(route.includes(rule), rule);
});

const limited = scopes => ({ tooManyTries: 'Too many tries. Wait a little and try again.', personLimit: async (...a) => { scopes.push(a); return { allowed: false, retryAfterSeconds: 7 }; } });
const origin = 'https://lms.example.test', viewer = { id: 'person-1', backend: 'firebase' };
const post = (body, path = '/x') => new Request(origin + path, { method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: JSON.stringify(body) });
const common = scopes => ({ 'next/server': { NextResponse: Response }, '@/shared/auth-config': { isFirebaseStaging: () => true }, '@/server/http/firebase/route': { validFirebaseOrigin: () => true }, '@/server/services/application-auth': { getApplicationViewer: async () => viewer },
  '@/server/integrations/supabase': { getSupabaseServerClient: async () => assert.fail('the database is not asked') }, '@/server/services/rate-limit': limited(scopes) });
const tooMany = async (response, scopes, expected) => { assert.equal(response.status, 429); assert.equal(response.headers.get('retry-after'), '7'); assert.match((await response.json()).error, /Too many tries/); assert.deepEqual(plain(scopes), [expected]); };
const env = { process: { env: { LMS_DATA_BACKEND: 'supabase-staging' } } };

test('video pass: a person over the limit gets 429 and when to come back, before the database is asked', async () => {
  const scopes = [], deps = common(scopes);
  const pass = load('server/services/video-pass.ts', { ...deps, jose: {} });
  const { videoPassPOST } = load('server/http/video-pass.ts', { ...deps, '@/server/services/video-pass': pass, '@/server/http/bounded-body': { readBoundedText: r => r.text() }, '@/shared/contracts/lessons': { lessonId: require('zod').z.string().uuid() }, '@/shared/contracts/video-pass': { videoPassRequest: require('zod').z.object({ segmentId: require('zod').z.string().uuid() }) } }, env);
  const id = '00000000-0000-4000-8000-000000000001';
  await tooMany(await videoPassPOST(post({ segmentId: id }), { params: Promise.resolve({ courseId: id }) }), scopes, ['videoPass', 'person-1']);
});
test('accepting a teacher or a staff invitation: limited per person; a preview is not', async () => {
  const token = 'a'.repeat(43), scopes = [], deps = common(scopes);
  const portals = load('server/http/platform-admin-portals.ts', { ...deps, '@/shared/contracts/platform-provisioning': { acceptInvitationRequest: require('zod').z.object({ token: require('zod').z.string() }) }, '@/server/services/platform-admin': {}, '@/server/services/platform-provisioning': { acceptTeacherInvitation: () => assert.fail('not reached') } });
  await tooMany(await portals.acceptTeacherInvitationHTTP(post({ token })), scopes, ['accept', 'person-1']);
  const staffScopes = [], reached = [], staff = load('server/http/staff.ts', { ...common(staffScopes), '@/server/integrations/supabase': { getSupabaseServerClient: async () => ({}) }, '@/shared/staff': load('shared/staff.ts'), '@/server/http/platform-admin-portals': portals,
    '@/server/services/staff': { acceptStaffInvitation: async () => assert.fail('not reached'), previewStaffInvitation: async () => { reached.push('preview'); return {}; }, staffCommand() {} } });
  await tooMany(await staff.acceptStaffInvitationPOST(post({ token })), staffScopes, ['accept', 'person-1']);
  assert.equal((await staff.previewStaffInvitationPOST(post({ token }))).status, 200); assert.deepEqual(reached, ['preview']); assert.equal(staffScopes.length, 1);
});
test('join requests and accepting a student link are limited; reading a link is not', async () => {
  const contract = load('shared/contracts/student-administration.ts'), token = 'a'.repeat(43), requestId = '00000000-0000-4000-8000-000000000001';
  for (const [action, scope] of [['request', 'join'], ['accept', 'accept'], ['inspect', null]]) {
    const scopes = [], ran = [];
    const { studentAdministrationPOST } = load('server/http/student-administration.ts', { ...common(scopes), '@/shared/contracts/student-administration': contract, '@/server/services/student-administration': { studentAdministration: async a => { ran.push(a); return { ok: true }; } } }, env);
    const response = await studentAdministrationPOST(post({ action, data: { token }, requestId }));
    if (scope) { await tooMany(response, scopes, [scope, 'person-1']); assert.deepEqual(ran, []); } else { assert.equal(response.status, 200); assert.deepEqual(scopes, []); }
  }
});
