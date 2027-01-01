// Audit track A (claude/fix-04-09-auth-headers): A9-02, A9-03, A9-04, A9-05, A9-06, A9-07 and A9-08 (docs/ai/audit/PART-9-server-routes.md).
// Fast and static where possible: the real route modules run in a sandbox with stubbed Firebase Admin and Supabase; no git, no network.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), vm = require('node:vm'), cp = require('node:child_process');
const ts = require('typescript');

const read = f => fs.readFileSync(f, 'utf8');
function load(file, deps, env = {}, extra = {}) {
  const module = { exports: {} };
  const source = ts.transpileModule(read(file), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText;
  vm.runInNewContext(source, { module, exports: module.exports, process: { env }, Date, Map, Buffer, URL, Headers, Request, console, ...extra,
    require(name) { if (name === 'server-only') return {}; if (name === '@/server/busy') return { busyFetch: () => undefined, withBusyAnswer: h => h, noteBusy() {} }; if (name === '@/server/request-scope') return require('./request-scope-double.cjs'); assert.ok(name in deps, 'unexpected import ' + name); return deps[name]; } });
  return module.exports;
}
// The real limiter (server/services/password-reset-limiter.ts), as the routes use it.
const limiterModule = env => load('server/services/password-reset-limiter.ts', { 'node:crypto': require('node:crypto'), 'node:net': require('node:net') }, env);
const next = { NextResponse: { json: (data, options = {}) => ({ data: JSON.parse(JSON.stringify(data)), status: options.status || 200, headers: options.headers || {}, cookies: { set() {} } }) } };

// ------------------------------------------------------------------ A9-03: provision and session
function firebaseRoute({ verified = true, addressHeader } = {}) {
  const env = { NODE_ENV: 'production', APP_ORIGIN: 'https://portal.example', ...(addressHeader ? { PASSWORD_RESET_CLIENT_IP_HEADER: addressHeader } : {}) };
  const provisioned = [], onboarded = [];
  const route = load('server/http/firebase/route.ts', {
    'next/server': next, '@/shared/auth-config': { isFirebaseStaging: () => true },
    '@/shared/supabase-config': { getSupabaseConfig: () => ({ url: 'https://example.supabase.co', publishableKey: 'sb_publishable_test' }) },
    '@/shared/contracts/database.types': {},
    '@/server/services/firebase-auth': { firebaseCookie: '__Host-lms-firebase-id', getFirebaseSession: async () => null,
      // The token's text is its uid here, so each test can use as many people as it needs.
      verifyFirebaseToken: async token => ({ uid: token, email_verified: verified, role: 'authenticated', exp: Date.now() / 1000 + 600 }),
      provisionFirebaseClaim: async uid => { provisioned.push(uid); return true; } },
    '@/server/integrations/firebase-admin': { getFirebaseAdminAuth: () => ({}) },
    '@/server/services/password-reset-limiter': limiterModule(env), '@/server/services/rate-limit': { sharedLimiter: limiterModule(env).createLimiter },
    '@supabase/supabase-js': { createClient: () => ({ rpc: async name => { onboarded.push(name); return { data: 'profile-uuid', error: null }; } }) },
  }, env);
  const call = (action, uid = 'teacher-1', address = '203.0.113.7') => route.POST(new Request('https://portal.example/api/auth/firebase/' + action, {
    method: 'POST', headers: { origin: 'https://portal.example', 'content-type': 'application/json', 'x-real-ip': address }, body: JSON.stringify({ idToken: uid }) }));
  return { call, provisioned, onboarded };
}

test('A9-03: provision refuses an unverified e-mail with the same 403 and text as session, and accepts a verified one', async () => {
  const unverified = firebaseRoute({ verified: false });
  const p = await unverified.call('provision'), s = await unverified.call('session');
  assert.equal(p.status, 403); assert.equal(s.status, 403);
  assert.equal(p.data.error, 'Verify your email and refresh your sign-in first.'); assert.deepEqual(p.data, s.data, 'the same refusal');
  assert.deepEqual(unverified.provisioned, [], 'Firebase Admin is not called for an unverified e-mail');
  const verified = firebaseRoute();
  const ok = await verified.call('provision');
  assert.equal(ok.status, 200); assert.deepEqual(ok.data, { refreshRequired: true }); assert.deepEqual(verified.provisioned, ['teacher-1']);
  const src = read('server/http/firebase/route.ts');
  assert.match(src, /if \(action === 'provision'\) \{\n\s*\/\/[^\n]*\n\s*if \(!identity\.email_verified\) return unverified\(\);/, 'checked before the Admin call');
});

test('A9-03: per uid, past the limit both actions answer 429 with Retry-After; another person is not affected', async () => {
  for (const [action, limit] of [['provision', 15], ['session', 30]]) {
    const r = firebaseRoute();
    for (let i = 0; i < limit; i++) assert.equal((await r.call(action, 'busy-uid', '203.0.113.' + (i % 200))).status, 200, `${action} call ${i + 1}`);
    const over = await r.call(action, 'busy-uid', '198.51.100.1');
    assert.equal(over.status, 429, action); assert.equal(over.data.error, 'Too many sign-in attempts. Wait a minute and try again.');
    assert.ok(Number(over.headers['Retry-After']) >= 1 && Number(over.headers['Retry-After']) <= 60, 'Retry-After in seconds'); assert.equal(over.headers['Cache-Control'], 'no-store');
    assert.equal((await r.call(action, 'fresh-uid', '198.51.100.1')).status, 200, 'a fresh uid is not affected');
  }
});

test('A9-03: per client address (only from the header the operator trusts), checked before the token; another address is not affected', async () => {
  for (const [action, limit] of [['provision', 60], ['session', 120]]) {
    const r = firebaseRoute({ addressHeader: 'x-real-ip' });
    for (let i = 0; i < limit; i++) assert.equal((await r.call(action, 'person-' + i, '203.0.113.9')).status, 200);
    const over = await r.call(action, 'someone-new', '203.0.113.9');
    assert.equal(over.status, 429, action); assert.ok(Number(over.headers['Retry-After']) >= 1);
    assert.equal((await r.call(action, 'someone-new', '203.0.113.10')).status, 200, 'a fresh address is not affected');
  }
  // With no trusted header named, no address bucket is used at all (one shared bucket could lock everyone out); the uid limit still applies.
  const open = firebaseRoute();
  for (let i = 0; i < 130; i++) assert.equal((await open.call('session', 'p' + i, '203.0.113.9')).status, 200);
  const src = read('server/http/firebase/route.ts');
  assert.match(src, /counted in the database/); assert.match(src, /sharedLimiter\(signInRules\)/); // L-5 closed A9-10: scripts/rate-limit.test.cjs
  assert.doesNotMatch(src.slice(src.indexOf("if (action === 'logout')"), src.indexOf("return clearCookie(NextResponse.json({ ok: true }))")), /signInLimits/, 'logout is never limited');
});

// ------------------------------------------------------------------ A9-08: token checks
test('A9-08: a token with iat 61 s ahead is refused, 30 s ahead is accepted; the dead uid/sub comparison is gone; auth_time left to the database', async () => {
  const project = 'synthetic-project';
  let claims;
  const service = load('server/services/firebase-auth.ts', { 'next/headers': {}, '@/shared/auth-config': { isFirebaseStaging: () => true },
    '@/server/integrations/firebase-admin': { getFirebaseAdminAuth: () => ({ verifyIdToken: async () => claims }) } }, { NEXT_PUBLIC_FIREBASE_PROJECT_ID: project });
  const token = iatAhead => ({ uid: 'u', sub: 'u', aud: project, iss: 'https://securetoken.google.com/' + project, iat: Date.now() / 1000 + iatAhead, exp: Date.now() / 1000 + 3600 });
  claims = token(61); await assert.rejects(service.verifyFirebaseToken('t'), /Invalid token identity/);
  claims = token(30); assert.equal((await service.verifyFirebaseToken('t')).uid, 'u');
  claims = token(-300); assert.equal((await service.verifyFirebaseToken('t')).uid, 'u');
  claims = { ...token(0), iat: undefined }; await assert.rejects(service.verifyFirebaseToken('t'), /Invalid token identity/, 'no iat: refused');
  const src = read('server/services/firebase-auth.ts');
  assert.doesNotMatch(src, /decoded\.uid !== decoded\.sub/);
  assert.match(src, /auth_time is left to the database/);
  assert.match(src, /verifyIdToken\(token, true\)/, 'the revocation check is kept');
});

// ------------------------------------------------------------------ A9-04 and A9-06: lessons.ts
const courseId = '00000000-0000-4000-8000-000000000010', partId = '00000000-0000-4000-8000-000000000020';
function lessonsRoute(service) {
  const logs = [];
  const zod = require('zod');
  const lessonsContract = load('shared/contracts/lessons.ts', { zod });
  const { lessonsPOST } = load('server/http/lessons.ts', {
    'next/server': next, zod, '@/shared/auth-config': { isFirebaseStaging: () => true },
    '@/server/http/firebase/route': { validFirebaseOrigin: () => true },
    '@/server/services/lessons': { learningService: async () => service, lessonFailure: (message, status = 400) => Object.assign(new Error(message), { status }) },
    '@/shared/contracts/lessons': lessonsContract,
  }, { LMS_DATA_BACKEND: 'supabase-staging' }, { console: { ...console, warn: (...a) => logs.push(a) } });
  const call = (action, body, headers = {}) => lessonsPOST(new Request(`https://portal.example/api/learning/${courseId}/${action}`, { method: 'POST',
    headers: { origin: 'https://portal.example', 'content-type': 'application/json', ...headers }, body }), { params: Promise.resolve({ courseId, action }) });
  return { call, logs };
}
const lessonFailure = (message, status = 400) => Object.assign(new Error(message), { status });

test('A9-04: a Zod error, bad JSON and a bad URI-encoded file name answer the fixed 400 with no field names; the detail is logged without the body', async () => {
  const r = lessonsRoute({ cleanup: async () => ({ ok: true }), upload: async () => ({ id: 'x' }), edit: async () => 'x' });
  const zodError = await r.call('cleanup', JSON.stringify({ id: 'not-a-uuid', secretField: 'private text' }));
  const badJson = await r.call('cleanup', '{"id":');
  const badUri = await r.call('upload', 'png-bytes', { 'content-type': 'image/png', 'x-file-name': '%E0%A4%A' });
  for (const reply of [zodError, badJson, badUri]) {
    assert.equal(reply.status, 400); assert.deepEqual(reply.data, { error: 'Check the entered details.' });
    assert.doesNotMatch(JSON.stringify(reply.data), /secretField|not-a-uuid|"id"|received|expected|invalid_/i);
  }
  assert.equal(r.logs.length, 3);
  assert.deepEqual(r.logs.map(l => l[1].kind), ['ZodError', 'SyntaxError', 'URIError']);
  assert.doesNotMatch(JSON.stringify(r.logs), /private text|not-a-uuid|png-bytes/, 'never the request body');
});

test('A9-04: a lessonFailure and a service error that carries a status reach the teacher unchanged; an unknown error is the generic 503', async () => {
  const messages = [['Lesson unavailable or access expired', 403], ['This lesson changed. Refresh and try again.', 409], ['Request too large', 413]];
  for (const [message, status] of messages) {
    const r = lessonsRoute({ cleanup: async () => { throw lessonFailure(message, status); } });
    const reply = await r.call('cleanup', JSON.stringify({ id: partId }));
    assert.equal(reply.status, status); assert.deepEqual(reply.data, { error: message }); assert.equal(r.logs.length, 0);
  }
  const r = lessonsRoute({ cleanup: async () => { throw new Error('connection reset by peer at 10.0.0.3'); } });
  const reply = await r.call('cleanup', JSON.stringify({ id: partId }));
  assert.equal(reply.status, 503); assert.deepEqual(reply.data, { error: 'Lessons is unavailable. Retry or contact your teacher.' });
});

test('A9-04: the other handler that let a Zod or JSON message through (homework) answers the same fixed 400', () => {
  for (const file of ['server/http/homework.ts']) { // server/http/exam-runner.ts went with the legacy exam system (Track 10)
    const src = read(file), catchAt = src.lastIndexOf('}catch(');
    const block = src.slice(catchAt);
    assert.match(block, /instanceof z\.ZodError\|\|\w+ instanceof SyntaxError\|\|\w+ instanceof URIError\)\{console\.warn\('\w+: rejected input',\{kind:\w+\.name,issues:/, file);
    assert.match(block, /return NextResponse\.json\(\{error:'Check the entered details\.'\},\{status:400/, file);
    assert.doesNotMatch(block, /e instanceof z\.ZodError\|\|e instanceof SyntaxError\?400/, file + ': the raw message is no longer the 400 reply');
  }
});

test('A9-06: the fourth concurrent upload gets 503 with Retry-After; a slot frees after an error', async () => {
  const pending = [];
  const r = lessonsRoute({ upload: () => new Promise((resolve, reject) => pending.push({ resolve, reject })) });
  const upload = () => r.call('upload', 'png-bytes', { 'content-type': 'image/png', 'x-file-name': 'photo.png' });
  const running = [upload(), upload(), upload()];
  for (let i = 0; i < 20 && pending.length < 3; i++) await new Promise(res => setImmediate(res));
  assert.equal(pending.length, 3, 'three uploads are running');
  const fourth = await upload();
  assert.equal(fourth.status, 503); assert.deepEqual(fourth.data, { error: 'Uploads are busy right now. Try again in a moment.' }); assert.equal(fourth.headers['Retry-After'], '10');
  pending[0].reject(new Error('sharp failed'));
  assert.equal((await running[0]).status, 503, 'the failed one');
  const fifth = upload();
  for (let i = 0; i < 20 && pending.length < 4; i++) await new Promise(res => setImmediate(res));
  assert.equal(pending.length, 4, 'the freed slot is used');
  for (const p of pending.slice(1)) p.resolve({ id: 'ok' });
  assert.deepEqual((await Promise.all([running[1], running[2], fifth])).map(x => x.status), [200, 200, 200]);
  const src = read('server/http/lessons.ts');
  assert.match(src, /const UPLOAD_SLOTS=3;/); assert.match(src, /\}finally\{if\(slot\)uploadsRunning--;\}/);
  assert.match(src, /const limit=action==='upload'\?50_000_000:600000;/, 'the 50 MB limit is unchanged');
});

// ------------------------------------------------------------------ A9-05: response headers
const { getPathMatch } = require('next/dist/shared/lib/router/utils/path-match');
const { modifyRouteRegex } = require('next/dist/lib/redirect-status');
// Matched exactly as Next matches a header source (next/dist/server/lib/router-utils/filesystem.js buildCustomRoute).
const matcher = source => getPathMatch(source, { strict: true, removeUnnamedParams: true, regexModifier: r => modifyRouteRegex(r) });
function headersFor(rules, pathname) {
  const out = {};
  for (const rule of rules) if (matcher(rule.source)(pathname)) for (const h of rule.headers) if (!(h.key in out)) out[h.key] = h.value;
  return out;
}
// next.config.js reads the build environment when headers() runs, so the rules are computed while env is set.
async function loadConfig(env) {
  const file = path.resolve('next.config.js');
  const saved = { ...process.env };
  for (const k of ['LIVE_CLASS_PROVIDER', 'LIVE_CLASS_URL', 'NEXT_PUBLIC_SUPABASE_URL', 'NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN']) delete process.env[k];
  Object.assign(process.env, env);
  try { delete require.cache[file]; const config = require(file); return { poweredByHeader: config.poweredByHeader, rules: await config.headers() }; }
  finally { for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k]; Object.assign(process.env, saved); }
}

// The CSP comes from middleware.ts when a request is served (not from the build), so it is read by running the real middleware.
function middlewareCsp(env, pathname = '/') {
  const res = () => { const headers = new Map(); return { headers: { set: (k, v) => headers.set(k, v), get: k => headers.get(k) } }; };
  class NextResponse { constructor() { return res(); } static next() { return res(); } static redirect() { return res(); } static json() { return res(); } }
  const middleware = load('middleware.ts', {
    'next/server': { NextResponse },
    '@clerk/nextjs/server': { clerkMiddleware: () => () => assert.fail('the legacy handler must not run in Firebase mode'), createRouteMatcher: () => () => false },
    '@/shared/auth-config': { isFirebaseStaging: () => true }, '@/shared/website-routes': load('shared/website-routes.ts', {}),
  }, env);
  return middleware.default({ nextUrl: new URL('https://portal.example' + pathname), url: 'https://portal.example' + pathname }, {}).headers.get('Content-Security-Policy');
}

test('A9-05: every app page and route gets HSTS, X-Frame-Options, nosniff and Permissions-Policy, and an ENFORCED CSP from middleware; poweredByHeader is off', async () => {
  const env = { NODE_ENV: 'production', NEXT_PUBLIC_SUPABASE_URL: 'https://abcdefgh.supabase.co', NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN: 'synthetic.firebaseapp.com' };
  const { poweredByHeader, rules } = await loadConfig(env);
  assert.equal(poweredByHeader, false);
  for (const pathname of ['/', '/sign-in', '/teacher/groups/00000000-0000-4000-8000-000000000001/attendance/00000000-0000-4000-8000-000000000002', '/api/auth/firebase/session']) {
    const h = headersFor(rules, pathname);
    assert.equal(h['Strict-Transport-Security'], 'max-age=15552000', pathname); assert.doesNotMatch(h['Strict-Transport-Security'], /includeSubDomains|preload/);
    assert.equal(h['X-Frame-Options'], 'SAMEORIGIN', pathname);
    assert.equal(h['X-Content-Type-Options'], 'nosniff', pathname);
    assert.ok(h['Permissions-Policy'], pathname);
    assert.equal(h['Content-Security-Policy-Report-Only'], undefined, pathname); assert.equal(h['Content-Security-Policy'], undefined, 'not fixed at build time');
    assert.ok(middlewareCsp(env, pathname), pathname + ' is enforced');
    assert.equal(h['Cache-Control'], undefined, 'the app pages\' caching is left to the routes and middleware');
    assert.equal(h['Referrer-Policy'], undefined, 'Referrer-Policy is left to middleware');
  }
  const csp = middlewareCsp(env);
  assert.doesNotMatch(csp, /unsafe-eval/, 'production never allows eval');
  assert.match(middlewareCsp({ ...env, NODE_ENV: 'development' }), /script-src [^;]*'unsafe-eval'/, 'next dev needs it');
  const directive = name => csp.split('; ').find(d => d.startsWith(name + ' '));
  assert.equal(directive('frame-ancestors'), "frame-ancestors 'self'");
  assert.match(directive('connect-src'), /https:\/\/abcdefgh\.supabase\.co/); assert.match(directive('connect-src'), /https:\/\/identitytoolkit\.googleapis\.com/); assert.match(directive('connect-src'), /https:\/\/securetoken\.googleapis\.com/);
  assert.match(directive('script-src'), /https:\/\/apis\.google\.com/);
  assert.match(directive('frame-src'), /https:\/\/synthetic\.firebaseapp\.com/);
  for (const embed of ['https://www.youtube-nocookie.com', 'https://www.youtube.com', 'https://player.vimeo.com', 'https://drive.google.com']) assert.ok(directive('frame-src').includes(embed), embed);
  assert.match(directive('img-src'), /https:\/\/abcdefgh\.supabase\.co/); assert.match(directive('img-src'), /https:\/\/\*\.googleusercontent\.com/);
  assert.match(directive('media-src'), /https:\/\/abcdefgh\.supabase\.co/);
  assert.equal(directive('object-src'), "object-src 'none'");
  assert.doesNotMatch(csp, /report-uri|report-to/, 'no report endpoint');
  // The embeds the CSP names are exactly the ones the code produces.
  const embeds = new Set([...(read('shared/contracts/lessons.ts') + read('shared/video-embed.ts')).matchAll(/`(https:\/\/[a-z.-]+)\//g)].map(m => m[1]));
  for (const e of embeds) assert.ok(directive('frame-src').includes(e), 'frame-src lists ' + e);
});

test('R2 storage: the enforced policy names the R2 origin for pictures and requests only while R2 is on', () => {
  const env = { NODE_ENV: 'production', R2_ENDPOINT: 'https://account.r2.example.test' };
  for (const mode of ['dual', 'r2']) for (const name of ['img-src', 'connect-src']) assert.ok(middlewareCsp({ ...env, R2_STORAGE_MODE: mode }).split('; ').find(d => d.startsWith(name + ' ')).includes(env.R2_ENDPOINT), mode + ' ' + name);
  for (const off of [env, { ...env, R2_STORAGE_MODE: 'off' }]) assert.doesNotMatch(middlewareCsp(off), /r2\.example/);
});

test('A9-05: camera, microphone, display-capture, fullscreen and autoplay are left alone; the Jitsi host is named where the CSP needs it', async () => {
  const jitsiEnv = { LIVE_CLASS_PROVIDER: 'jitsi', LIVE_CLASS_URL: 'https://meet.example.test' };
  const { rules } = await loadConfig(jitsiEnv);
  const h = headersFor(rules, '/live/00000000-0000-4000-8000-000000000001');
  const pp = h['Permissions-Policy'];
  for (const kept of ['camera', 'microphone', 'display-capture', 'fullscreen', 'autoplay']) assert.doesNotMatch(pp, new RegExp('(^|[ ,])' + kept + '='), kept + ' is not restricted');
  for (const off of ['geolocation', 'payment', 'usb', 'serial', 'bluetooth']) assert.match(pp, new RegExp('(^|[ ,])' + off + '=\\(\\)'), off + ' is off');
  const csp = middlewareCsp(jitsiEnv, '/class/00000000-0000-4000-8000-000000000001');
  for (const name of ['frame-src', 'script-src', 'connect-src']) assert.ok(csp.split('; ').find(d => d.startsWith(name + ' ')).includes('https://meet.example.test'), name + ' names the Jitsi host');
  // The class page's iframe asks for exactly what the policy leaves alone.
  assert.match(read('server/services/live-class-provider.ts') + read('frontend/features/live-class/class-view.tsx'), /camera|microphone/);
  // A malformed or missing Jitsi address names nothing (the same rule as liveClassConfig).
  for (const env of [{ LIVE_CLASS_PROVIDER: 'jitsi', LIVE_CLASS_URL: 'http://meet.example.test' }, { LIVE_CLASS_PROVIDER: 'jitsi', LIVE_CLASS_URL: 'https://10.0.0.1' }, { LIVE_CLASS_URL: 'https://meet.example.test' }]) {
    const csp2 = middlewareCsp(env);
    assert.doesNotMatch(csp2, /meet\.example\.test|10\.0\.0\.1/, JSON.stringify(env));
  }
});

test('A9-05: /email-assets keeps its cache header; the public website pages keep their own stricter CSP and X-Frame-Options: DENY', async () => {
  const { rules } = await loadConfig({});
  assert.match(headersFor(rules, '/email-assets/edulabs-logo.png')['Cache-Control'], /^public, max-age=86400/);
  // Next keeps a header the config already set and drops the route's own value for that name (send-response.js: only append when not present).
  // Through Node's resolution: staging's validation copy has node_modules one folder up (/app/node_modules), not in the current folder.
  const send = read(path.join(path.dirname(require.resolve('next/package.json')), 'dist/server/send-response.js'));
  assert.match(send, /const isHeaderPresent = typeof res\.getHeader\(name\) !== 'undefined';/);
  assert.match(send, /if \(headersWithMultipleValuesAllowed\.includes\(name\.toLowerCase\(\)\) \|\| !isHeaderPresent\)/);
  // So neither the config nor middleware sends X-Frame-Options or a Content-Security-Policy under /t/: the page's own DENY and strict CSP are the only ones.
  for (const pathname of ['/t', '/t/synthetic-site', '/t/synthetic-site/courses/00000000-0000-4000-8000-000000000001']) {
    const h = headersFor(rules, pathname);
    assert.equal(h['X-Frame-Options'], undefined, pathname); assert.equal(h['Content-Security-Policy'], undefined, pathname);
    assert.equal(h['Content-Security-Policy-Report-Only'], undefined, pathname); assert.equal(middlewareCsp({}, pathname), undefined, 'middleware leaves the public pages their own policy');
    assert.equal(h['Strict-Transport-Security'], 'max-age=15552000');
  }
  const render = read('app/t/_render.tsx');
  assert.match(render, /'X-Frame-Options':'DENY'/); assert.match(render, /frame-ancestors 'none'/);
  // A path that merely starts with t is an app path and gets the app's value.
  assert.equal(headersFor(rules, '/teacher')['X-Frame-Options'], 'SAMEORIGIN');
});

// ------------------------------------------------------------------ A9-07 and A9-02: the sample env files and the build guard
test('A9-07: .env.example holds no real Firebase value and no server secret; the worker example names both secrets', () => {
  const env = read('.env.example');
  assert.doesNotMatch(env, /AIza[0-9A-Za-z_-]{10,}/, 'no Firebase web key');
  assert.doesNotMatch(env, /diagonproduction|\b\d{9,}\b|G-[A-Z0-9]{6,}/, 'no real project id, sender id or measurement id');
  for (const key of ['NEXT_PUBLIC_FIREBASE_API_KEY', 'NEXT_PUBLIC_FIREBASE_PROJECT_ID', 'NEXT_PUBLIC_FIREBASE_APP_ID']) assert.match(env, new RegExp('^' + key + '=YOUR_', 'm'), key + ' is a placeholder');
  assert.doesNotMatch(env, /^\s*#?\s*(SUPABASE_SERVICE_ROLE_KEY|PUSH_VAPID_PRIVATE_KEY)=/m, 'no service-role or VAPID private key in the web app sample');
  assert.match(env, /The web app must NEVER have the Supabase service-role key or the VAPID private key/);
  const worker = read('infra/worker.env.example');
  assert.match(worker, /SUPABASE_SERVICE_ROLE_KEY=/); assert.match(worker, /PUSH_VAPID_PRIVATE_KEY=/);
});

test('A9-02: the sample defaults to Firebase and Supabase; build-config refuses a non-Firebase production build and passes the Firebase one', () => {
  const env = read('.env.example');
  assert.match(env, /^NEXT_PUBLIC_AUTH_BACKEND=firebase-staging$/m); assert.match(env, /^LMS_DATA_BACKEND=supabase-staging$/m);
  assert.doesNotMatch(env, /^NEXT_PUBLIC_AUTH_BACKEND=clerk$|^LMS_DATA_BACKEND=legacy$/m);
  const script = path.resolve('infra/build-config.cjs');
  const publicConfig = { NEXT_PUBLIC_FIREBASE_API_KEY: 'public-test', NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN: 'synthetic.firebaseapp.com', NEXT_PUBLIC_FIREBASE_PROJECT_ID: 'synthetic',
    NEXT_PUBLIC_FIREBASE_APP_ID: 'public-app', NEXT_PUBLIC_SUPABASE_URL: 'https://synthetic.supabase.co', NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_synthetic' };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'build-config-'));
  try {
    // A clean environment: only what is listed (plus PATH for the node binary's own needs).
    const run = extra => cp.spawnSync(process.execPath, [script], { cwd: dir, env: { PATH: process.env.PATH, ...publicConfig, ...extra }, encoding: 'utf8' });
    for (const backend of [undefined, 'clerk', 'firebase', '']) {
      const r = run(backend === undefined ? {} : { NEXT_PUBLIC_AUTH_BACKEND: backend });
      assert.notEqual(r.status, 0, String(backend)); assert.match(r.stderr, /Refusing the production build: NEXT_PUBLIC_AUTH_BACKEND must be firebase-staging/);
      assert.equal(fs.existsSync(path.join(dir, 'deployment-public.json')), false, 'nothing is written');
    }
    const ok = run({ NEXT_PUBLIC_AUTH_BACKEND: 'firebase-staging' });
    assert.equal(ok.status, 0, ok.stderr); assert.equal(JSON.parse(read(path.join(dir, 'deployment-public.json'))).NEXT_PUBLIC_FIREBASE_PROJECT_ID, 'synthetic');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('no test reads node_modules by a path relative to the current folder (staging runs npm test with node_modules one folder up)', () => {
  const calls = /\b(?:fs\.readFileSync|fs\.existsSync|readFileSync|existsSync|read)\(\s*(['"`])node_modules\//;
  const offenders = fs.readdirSync('scripts').filter(f => f.endsWith('.test.cjs'))
    .flatMap(f => read(path.join('scripts', f)).split('\n').map((line, i) => [f + ':' + (i + 1), line]).filter(([, line]) => calls.test(line)).map(([where]) => where));
  assert.deepEqual(offenders, [], 'use require.resolve for a file inside a package');
  const nm = 'node' + '_modules/'; // built here so this line is not an offender itself
  assert.ok(calls.test(`read('${nm}x')`) && calls.test(`fs.existsSync("${nm}x")`) && calls.test(`fs.readFileSync(\`${nm}x\`)`) && !calls.test(`{ '${nm}next': { version: '1' } }`), 'the guard matches a call, not a lockfile key');
});
