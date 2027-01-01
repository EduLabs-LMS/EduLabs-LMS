// Video playback passes (docs/ai/VIDEO-PASSES.md). Who may watch is decided in PostgreSQL and tested in supabase/tests/video-passes.sql
// (LMS_SQL_ONLY=video-passes npm run test:exam-sql); here: what the pass says, what refuses, and that the key stays on the server.
// The last tests give an LMS pass to the video repository's real gateway code; they are skipped when that repository is not beside this one.
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto');
const jose = require('jose');
const load = require('./lib/load-server-ts.cjs');
const read = f => fs.readFileSync(f, 'utf8');

const USER = '10000000-0000-4000-8000-000000000005', COURSE = '30000000-0000-4000-8000-000000000001', SEGMENT = '50000000-0000-4000-8000-000000000001';
const VIDEO = 'v-testvideo01', ISS = 'edulabs-lms-test', AUD = 'edulabs-video-gateway', ORIGIN = 'https://video.school.example';
const keys = () => {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  return { pub: { ...publicKey.export({ format: 'jwk' }), kid: 'k-test' }, priv: { ...privateKey.export({ format: 'jwk' }), kid: 'k-test' } };
};
const pair = keys();
const env = { VIDEO_GATEWAY_URL: ORIGIN, VIDEO_PASS_ISSUER: ISS, VIDEO_PASS_SIGNING_JWK: JSON.stringify(pair.priv) };

function service({ viewer = { id: USER, backend: 'firebase', displayName: 'Learner' }, data = { user_id: USER, name: 'Mona Adel', video_id: VIDEO }, error = null } = {}) {
  const calls = [];
  const mod = load('server/services/video-pass.ts', {
    '@/server/services/rate-limit': { personLimit: async () => ({ allowed: true }), tooManyTries: '' }, '@/server/services/application-auth': { getApplicationViewer: async () => viewer },
    '@/server/integrations/supabase': { getSupabaseServerClient: async () => ({ rpc: async (...a) => { calls.push(a); return { data: error ? null : data, error }; } }) },
  });
  return { ...mod, calls };
}
const withEnv = async (values, run) => {
  const before = Object.fromEntries(Object.keys(values).map(k => [k, process.env[k]]));
  Object.assign(process.env, values);
  try { return await run(); } finally { for (const [k, v] of Object.entries(before)) if (v === undefined) delete process.env[k]; else process.env[k] = v; }
};
const open = (grant, key = pair.pub, options = {}) => jose.jwtVerify(grant, crypto.createPublicKey({ key, format: 'jwk' }), { issuer: ISS, audience: AUD, typ: 'edulabs-playback+jwt', algorithms: ['EdDSA'], ...options });

test('a pass: playback only, for the signed-in profile and one video, five minutes, a new session id each time', async () => {
  const s = service();
  const [a, b] = await withEnv(env, async () => [await s.issueVideoPass(COURSE, SEGMENT), await s.issueVideoPass(COURSE, SEGMENT)]);
  assert.deepEqual(s.calls[0], ['video_pass_subject', { p_course: COURSE, p_segment: SEGMENT }], 'the database is asked on every call, and is not told who');
  assert.equal(s.calls.length, 2);
  assert.deepEqual([a.videoId, a.gatewayUrl], [VIDEO, ORIGIN]);
  const { payload, protectedHeader } = await open(a.grant);
  assert.deepEqual(protectedHeader, { alg: 'EdDSA', kid: 'k-test', typ: 'edulabs-playback+jwt' });
  assert.deepEqual(Object.keys(payload).sort(), ['aud', 'exp', 'iat', 'iss', 'name', 'nbf', 'scp', 'sid', 'sub', 'vid']);
  assert.deepEqual([payload.sub, payload.name, payload.vid, payload.scp], [USER, 'Mona Adel', VIDEO, ['play']]);
  assert.equal(payload.exp - payload.iat, 300); assert.equal(payload.exp, a.expiresAt); assert.equal(payload.nbf, payload.iat);
  assert.match(payload.sid, /^[0-9a-f]{32}$/);
  assert.notEqual(payload.sid, (await open(b.grant)).payload.sid);
  assert.ok(a.grant.length <= 2048);
  assert.doesNotMatch(JSON.stringify(a), new RegExp(pair.priv.d), 'the key is not in the answer');
});

test('expiry and a wrong key: an old pass and a pass of another key do not verify', async () => {
  const s = service(), config = await s.passConfig(env);
  const old = await s.signPass(config, { userId: USER, name: null, videoId: VIDEO }, Math.floor(Date.now() / 1000) - 3600);
  await assert.rejects(open(old.grant), { code: 'ERR_JWT_EXPIRED' });
  const { grant } = await s.signPass(config, { userId: USER, name: null, videoId: VIDEO });
  await assert.rejects(open(grant, keys().pub), { code: 'ERR_JWS_SIGNATURE_VERIFICATION_FAILED' });
  assert.equal((await open(grant)).payload.name, undefined);
});

test('the watermark name is tidied, bounded and never an e-mail', () => {
  const { passName } = service();
  assert.equal(passName('  Mona \n  Adel\u202e '), 'Mona Adel');
  assert.equal([...passName('م'.repeat(200))].length, 64);
  for (const bad of ['mona@example.invalid', '', '   ', null, 7]) assert.equal(passName(bad), null);
});

test('refusals: signed out, not allowed, no video, database unready, an answer about someone else', async () => {
  const status = async (options, values = env) => withEnv(values, () => service(options).issueVideoPass(COURSE, SEGMENT).then(() => 200, e => e.status));
  assert.equal(await status({ viewer: null }), 401);
  assert.equal(await status({ viewer: { id: USER, backend: 'clerk' } }), 401);
  assert.equal(await status({ error: { code: '42501' } }), 403);
  assert.equal(await status({ error: { code: 'PGRST202' } }), 503);
  assert.equal(await status({ data: null }), 404);
  assert.equal(await status({ data: { user_id: COURSE, name: 'Other', video_id: VIDEO } }), 503);
});

test('missing or unusable settings give no pass', async () => {
  const { passConfig } = service();
  const bad = [{ VIDEO_GATEWAY_URL: '' }, { VIDEO_GATEWAY_URL: 'http://video.school.example' }, { VIDEO_PASS_ISSUER: '' }, { VIDEO_PASS_SIGNING_JWK: '' },
    { VIDEO_PASS_SIGNING_JWK: 'not json' }, { VIDEO_PASS_SIGNING_JWK: JSON.stringify({ ...pair.pub }) }, { VIDEO_PASS_SIGNING_JWK: JSON.stringify({ ...pair.priv, kid: undefined }) }];
  for (const change of bad) await assert.rejects(passConfig({ ...env, ...change }), { status: 503 }, JSON.stringify(Object.keys(change)));
  assert.equal((await passConfig(env)).audience, AUD);
});

test('the request: same origin, JSON, small, and only the part id; nobody can name the viewer', async () => {
  const issued = [];
  const { videoPassPOST } = load('server/http/video-pass.ts', {
    'next/server': { NextResponse: { json: (body, init) => ({ body, status: init.status, headers: init.headers }) } },
    '@/server/services/rate-limit': { personLimit: async () => ({ allowed: true }), tooManyTries: '' }, '@/server/http/firebase/route': { validFirebaseOrigin: r => r.headers.get('origin') === 'https://school.example' },
    '@/server/services/video-pass': { issueVideoPass: async (...a) => { issued.push(a); return { ok: true }; } },
    '@/shared/auth-config': { isFirebaseStaging: () => true },
  });
  const post = (body, headers = {}, course = COURSE) => videoPassPOST(new Request('https://school.example/api/x', { method: 'POST', body, headers: { 'Content-Type': 'application/json', origin: 'https://school.example', ...headers } }), { params: Promise.resolve({ courseId: course }) });
  await withEnv({ LMS_DATA_BACKEND: 'supabase-staging' }, async () => {
    const good = JSON.stringify({ segmentId: SEGMENT });
    assert.equal((await post(good, { origin: 'https://evil.example' })).status, 403);
    assert.equal((await post(good, { 'Content-Type': 'text/plain' })).status, 415);
    assert.equal((await post('x'.repeat(600))).status, 413);
    for (const body of ['{', '{}', JSON.stringify({ segmentId: SEGMENT, sub: USER }), JSON.stringify({ segmentId: SEGMENT, videoId: VIDEO }), JSON.stringify({ segmentId: 'x' })]) assert.equal((await post(body)).status, 400, body);
    assert.equal((await post(good, {}, 'x')).status, 400);
    assert.equal(issued.length, 0);
    const ok = await post(good);
    assert.equal(ok.status, 200); assert.match(ok.headers['Cache-Control'], /no-store/);
    assert.deepEqual(issued, [[COURSE, SEGMENT]]);
  });
});

test('the route is open in the middleware by its exact path only, and the content policy names the video host only when set', () => {
  const { default: middleware } = load('middleware.ts', {
    'next/server': { NextResponse: { next: () => 'allowed', redirect: () => 'redirect', json: (_, o) => o.status } },
    '@/shared/auth-config': { isFirebaseStaging: () => true },
    '@clerk/nextjs/server': { clerkMiddleware: () => () => 'legacy', createRouteMatcher: () => () => false },
  });
  const at = p => middleware({ url: 'http://localhost' + p, nextUrl: new URL('http://localhost' + p) });
  assert.equal(at(`/api/learning/${COURSE}/video-pass`), 'allowed');
  assert.equal(at(`/api/learning/${COURSE}/video-pass/x`), 503);
  // The CSP is middleware's (enforced), not the build's.
  const csp = values => {
    let policy;
    const answer = () => ({ headers: { set: (k, v) => { if (k === 'Content-Security-Policy') policy = v; } } });
    const { default: run } = load('middleware.ts', { 'next/server': { NextResponse: { next: answer, redirect: answer, json: answer } }, '@/shared/auth-config': { isFirebaseStaging: () => true } });
    const saved = process.env.VIDEO_GATEWAY_URL;
    try {
      delete process.env.VIDEO_GATEWAY_URL; Object.assign(process.env, values);
      run({ url: 'http://localhost/', nextUrl: new URL('http://localhost/') });
    } finally { if (saved === undefined) delete process.env.VIDEO_GATEWAY_URL; else process.env.VIDEO_GATEWAY_URL = saved; }
    return policy;
  };
  assert.match(csp({ VIDEO_GATEWAY_URL: ORIGIN + '/' }), new RegExp(`connect-src [^;]*${ORIGIN}`));
  assert.doesNotMatch(csp({}), /video\.school/);
});

test('the signing key is read on the server only', () => {
  const walk = d => fs.readdirSync(d, { withFileTypes: true }).flatMap(e => e.isDirectory() ? walk(path.join(d, e.name)) : /\.(ts|tsx|js)$/.test(e.name) ? [path.join(d, e.name)] : []);
  const users = ['app', 'frontend', 'server', 'shared'].flatMap(walk).filter(f => /VIDEO_PASS_SIGNING_JWK|services\/video-pass'/.test(read(f))).map(f => f.replaceAll(path.sep, '/')).sort();
  assert.deepEqual(users, ['app/(dashboard)/_components/secure-lesson-page.tsx', 'server/http/video-pass.ts', 'server/services/lesson-videos.ts', 'server/services/video-pass.ts'], 'the page and the uploads only ask whether passes work');
  assert.match(read('server/services/video-pass.ts'), /^import 'server-only';/);
  assert.doesNotMatch(read('.env.example') + read('next.config.js'), /NEXT_PUBLIC_VIDEO/);
  assert.doesNotMatch(read('next.config.js'), /VIDEO_PASS/);
});

test('migration: a draft, LF, pinned, one transaction, and only the operator links videos', () => {
  const NAME = '20261231170000_video_passes.sql', sql = read(`supabase/migrations/${NAME}`);
  assert.ok(!sql.includes('\r')); assert.match(read('.gitattributes'), /20261231170000_video_passes\.sql -text/);
  assert.match(sql, /^-- DRAFT/); assert.match(sql, /\nbegin;\n/); assert.match(sql, /\ncommit;\n$/);
  assert.ok(read('scripts/migrations.sha256').split('\n').includes(`${crypto.createHash('sha256').update(sql).digest('hex')}  ${NAME}`));
  assert.match(sql, /private\.can_view_segment\(p_segment\) is not true/, 'the same rule as the lesson itself');
  assert.match(sql, /grant execute on function public\.set_segment_video\(uuid,text\) to service_role;/);
  assert.doesNotMatch(sql, /grant execute on function (public|private)\.set_segment_video[^;]*(authenticated|anon)/);
});

test('the browser start: pass from the LMS, a device proof, then the gateway, one start at a time until the first succeeds', async () => {
  const { createVideoSession } = load('frontend/lib/video-session.ts');
  const sent = [];
  const answers = [];
  const fetcher = async (url, init) => { sent.push([url, init]); const [status, body] = answers.shift(); return { ok: status < 300, status, json: async () => body }; };
  const start = createVideoSession(fetcher, async videoId => ({ proof: videoId }));
  const pass = [200, { videoId: VIDEO, grant: 'g', expiresAt: 1, gatewayUrl: ORIGIN }];
  answers.push(pass, [403, { error: { code: 'device_limit', message: 'Device limit reached' } }]);
  await assert.rejects(start(COURSE, SEGMENT), { status: 403, code: 'device_limit' });
  answers.push(pass, [200, { videoId: VIDEO, viewer: { code: 'c' } }]);
  assert.equal((await start(COURSE, SEGMENT)).gatewayUrl, ORIGIN);
  assert.equal(sent[1][0], `${ORIGIN}/session`);
  assert.equal(sent[1][1].credentials, 'include');
  assert.deepEqual(JSON.parse(sent[1][1].body), { videoId: VIDEO, grant: 'g', device: { proof: VIDEO } });
});

// ---- Across the two repositories -----------------------------------------------------------------------------------------------
const videoRepo = [process.env.VIDEO_REPO, path.resolve('../EduLabs-Video-Infrastructure'), path.resolve('../../../../EduLabs-Video-Infrastructure')]
  .find(dir => dir && fs.existsSync(path.join(dir, 'src/devices.ts')) && fs.existsSync(path.join(dir, 'node_modules/jose')));

/** The video repository's real Worker code, run in Node: its Durable Object classes over in-memory storage, no R2 content. */
function gateway() {
  const esbuild = require('esbuild');
  const code = esbuild.buildSync({
    entryPoints: [path.join(videoRepo, 'src/index.ts')], bundle: true, format: 'cjs', platform: 'node', write: false, logLevel: 'silent',
    alias: { 'cloudflare:workers': './cloudflare-workers-stub' }, external: ['./cloudflare-workers-stub'],
  }).outputFiles[0].text;
  const mod = { exports: {} };
  new Function('module', 'exports', 'require', code)(mod, mod.exports, name => name === './cloudflare-workers-stub' ? { DurableObject: class { constructor(ctx) { this.ctx = ctx; } } } : require(name));
  const stores = new Map();
  const namespace = (Class, label) => {
    const objects = new Map();
    return { getByName(name) {
      if (!objects.has(name)) {
        const data = new Map(); stores.set(`${label}:${name}`, data);
        objects.set(name, new Class({ storage: { get: async k => structuredClone(data.get(k)), put: async (k, v) => { data.set(k, structuredClone(v)); }, setAlarm: async () => {}, deleteAll: async () => data.clear() } }, {}));
      }
      return objects.get(name);
    } };
  };
  const env = {
    PLAYBACK_JWKS: JSON.stringify({ keys: [pair.pub] }), PLAYBACK_ISSUER: ISS, PLAYBACK_AUDIENCE: AUD, ALLOWED_ORIGINS: 'https://school.example', DEVICE_LIMIT: '2',
    STREAMS: namespace(mod.exports.StreamObject, 'stream'), DEVICES: namespace(mod.exports.DeviceObject, 'device'), TRACE: namespace(mod.exports.TraceObject, 'trace'),
    VIDEO_BUCKET: { get: async () => null, head: async () => null },
  };
  const post = async body => {
    const log = console.log; console.log = () => {}; // the gateway's request log
    const response = await mod.exports.handleRequest(new Request('https://video.school.example/session', { method: 'POST', body: JSON.stringify(body), headers: { 'Content-Type': 'application/json', Origin: 'https://school.example' } }), env, { waitUntil: () => {}, passThroughOnException: () => {} }).finally(() => { console.log = log; });
    return { status: response.status, body: await response.json(), headers: response.headers };
  };
  return { post, stores, idle: () => { for (const [name, data] of stores) if (name.startsWith('stream:')) data.clear(); } };
}
const browser = () => {
  const { createDeviceProver } = load('frontend/lib/video-device.ts');
  let kept;
  return createDeviceProver({ load: async () => kept, keep: async p => (kept ??= p) });
};

test('video gateway: an LMS pass with this browser\'s device proof starts playback and is traced to the student', { skip: !videoRepo && 'video repository not found (set VIDEO_REPO)' }, async () => {
  const g = gateway(), s = service();
  const pass = await withEnv(env, () => s.issueVideoPass(COURSE, SEGMENT));
  const device = await browser()(VIDEO);
  const started = await g.post({ videoId: pass.videoId, grant: pass.grant, device });
  assert.equal(started.status, 200, JSON.stringify(started.body));
  assert.equal(started.body.viewer.userId, USER); assert.equal(started.body.viewer.name, 'Mona Adel'); assert.equal(started.body.expiresAt, pass.expiresAt);
  assert.match(started.headers.get('set-cookie'), new RegExp(`__Host-pb-${VIDEO}=`));
  assert.equal(started.headers.get('access-control-allow-origin'), 'https://school.example');
  const [entry] = g.stores.get(`trace:${USER}`).get('log');
  const { payload } = await open(pass.grant);
  assert.deepEqual([entry.userId, entry.name, entry.videoId, entry.sids], [USER, 'Mona Adel', VIDEO, [payload.sid]]);
  assert.match(entry.device, /^[0-9a-f]{32}$/);
});

test('video gateway: refuses a wrong key, an expired pass, another video and a start without a device; two devices, then changes run out', { skip: !videoRepo && 'video repository not found (set VIDEO_REPO)' }, async () => {
  const g = gateway(), s = service(), config = await s.passConfig(env), prove = browser();
  const subject = { userId: USER, name: 'Mona Adel', videoId: VIDEO };
  const code = async (grant, device, videoId = VIDEO) => { const r = await g.post({ videoId, grant, device }); return r.status === 200 ? 'ok' : r.body.error.code; };
  const fresh = async () => (await s.signPass(config, subject)).grant;
  const forged = await s.signPass(await s.passConfig({ ...env, VIDEO_PASS_SIGNING_JWK: JSON.stringify(keys().priv) }), subject);
  assert.equal(await code(forged.grant, await prove(VIDEO)), 'token_invalid');
  assert.equal(await code((await s.signPass(config, subject, Math.floor(Date.now() / 1000) - 3600)).grant, await prove(VIDEO)), 'token_expired');
  assert.equal(await code(await fresh(), await prove('v-othervideo1'), 'v-othervideo1'), 'wrong_video');
  assert.equal(await code(await fresh(), undefined), 'device_required');
  assert.equal(await code(await fresh(), await browser()('v-othervideo1')), 'device_required', 'a proof made for another video');
  const laptop = prove, phone = browser();
  assert.equal(await code(await fresh(), await laptop(VIDEO)), 'ok');
  assert.equal(await code(await fresh(), await phone(VIDEO)), 'stream_in_use', 'one live stream at a time');
  g.idle(); assert.equal(await code(await fresh(), await phone(VIDEO)), 'ok');
  for (const expected of ['ok', 'ok', 'device_limit']) { g.idle(); assert.equal(await code(await fresh(), await browser()(VIDEO)), expected); }
});
