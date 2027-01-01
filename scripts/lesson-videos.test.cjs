// A teacher's protected video in a lesson part (docs/ai/LESSON-VIDEOS.md). Who may do what is decided in PostgreSQL and tested in
// supabase/tests/lesson-videos.sql; here: the order of the calls, what stays on the server, missing settings, the upload and the player's decisions.
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto');
const load = require('./lib/load-server-ts.cjs');
const read = f => fs.readFileSync(f, 'utf8');

const USER = '10000000-0000-4000-8000-000000000002', COURSE = '30000000-0000-4000-8000-000000000001', LESSON = '40000000-0000-4000-8000-000000000001', PART = '50000000-0000-4000-8000-000000000001';
const ORIGIN = 'https://video.school.example', STORE = 'https://account.r2.cloudflarestorage.com', TOKEN = 'lms-token-'.padEnd(40, 'x'), VIDEO = 'v-abcdefghjk', JOB = 'j-0123456789abcdef0123';
const platform = load('server/integrations/video-platform.ts');
const config = { origin: ORIGIN, token: TOKEN, uploadOrigin: STORE };
const quiet = async run => { const error = console.error; console.error = () => {}; try { return await run(); } finally { console.error = error; } };
const answer = (status, body) => ({ ok: status < 300, status, json: async () => body });
const opened = (url = STORE + '/originals/a?sig=1', more = {}) => ({ jobId: JOB, videoId: VIDEO, uploadToken: 'a'.repeat(64), partSize: 10, partUrls: [{ url, headers: {} }, { url, headers: {} }], ...more });

test('settings: without an https gateway and a long enough token there is no feature', () => {
  const env = { VIDEO_GATEWAY_URL: ORIGIN + '/', LMS_API_TOKEN: TOKEN };
  assert.deepEqual({ ...platform.platformConfig(env) }, { origin: ORIGIN, token: TOKEN, uploadOrigin: null });
  assert.equal(platform.platformConfig({ ...env, VIDEO_UPLOAD_ORIGIN: STORE }).uploadOrigin, STORE);
  for (const change of [{ LMS_API_TOKEN: '' }, { LMS_API_TOKEN: 'short' }, { LMS_API_TOKEN: undefined }, { VIDEO_GATEWAY_URL: '' }, { VIDEO_GATEWAY_URL: 'http://video.school.example' }]) assert.equal(platform.platformConfig({ ...env, ...change }), null);
});

test('opening an upload: the token goes to the platform only, and an address the page may not reach closes the upload', async () => {
  const sent = [];
  const make = body => platform.videoPlatform(config, async (url, init) => { sent.push([url, init]); return answer(201, body); });
  const file = { title: 'Part', filename: 'a.mp4', size: 15, replace: null };
  const upload = await make(opened()).open(file);
  assert.equal(sent[0][0], ORIGIN + '/admin/jobs'); assert.equal(sent[0][1].headers.Authorization, 'Bearer ' + TOKEN);
  assert.deepEqual(JSON.parse(sent[0][1].body), { title: 'Part', filename: 'a.mp4', size: 15 }, 'a new video: the platform makes the id');
  assert.doesNotMatch(JSON.stringify(upload), new RegExp(TOKEN)); assert.ok(!('uploadToken' in upload));
  await make(opened()).open({ ...file, replace: VIDEO }); assert.equal(JSON.parse(sent[1][1].body).videoId, VIDEO);
  await quiet(async () => {
    for (const bad of [opened('https://elsewhere.example/x'), opened('http://account.r2.cloudflarestorage.com/x'), opened(undefined, { partSize: 15 }), opened(undefined, { partUrls: [{ url: STORE, headers: { Authorization: 'Bearer ' + TOKEN } }, { url: STORE, headers: {} }] })]) {
      sent.length = 0;
      await assert.rejects(make(bad).open(file));
      assert.equal(sent.at(-1)[0], `${ORIGIN}/uploads/${JOB}/abort`);
    }
  });
});

test('the platform\'s states in the LMS\'s words', () => {
  const version = { hlsPrefix: 'videos/x/', durationSec: 61.2, keyId: 'ab'.repeat(16) };
  const at = (job, video = {}) => platform.readVideo({ state: 'processing', currentVersion: null, versions: {}, ...video, job: { jobId: JOB, lastError: null, ...job } });
  for (const state of ['queued', 'encoding', 'publishing']) assert.deepEqual({ ...at({ state }) }, { jobId: JOB, state: 'processing', failure: null, playable: false, keyId: null, seconds: null });
  const live = { state: 'ready', currentVersion: 'v1', versions: { v1: version } };
  assert.deepEqual({ ...at({ state: 'ready' }, live) }, { jobId: JOB, state: 'ready', failure: null, playable: true, keyId: version.keyId, seconds: 62 });
  assert.equal(at({ state: 'ready' }).state, 'processing', 'ready only when it plays');
  const replaced = at({ state: 'encoding' }, live); assert.equal(replaced.state, 'processing'); assert.equal(replaced.playable, true, 'the old video plays meanwhile');
  assert.equal(at({ state: 'failed', lastError: 'upload aborted' }).failure, 'cancelled');
  assert.equal(at({ state: 'failed', lastError: 'the file is not the size that was declared' }).failure, 'file');
  assert.equal(at({ state: 'failed', lastError: 'ffmpeg /var/x exited 1' }).failure, 'encoding');
  for (const nothing of [null, {}, { job: null }, { job: { jobId: JOB, state: 'new-word' } }]) assert.equal(platform.readVideo(nothing), null);
});

// ---- the service, with the database and the platform replaced
function service({ enabled = true, begin = { title: 'Part', video: null }, beginError = null, linkError = null, removeError = null, lesson = LESSON, rows = [], news = null, open = async () => ({ jobId: JOB, videoId: VIDEO, partSize: 10, parts: [] }), finish = async () => {} } = {}) {
  const log = [];
  const rpc = async (name, args) => { log.push(name); return name === 'lesson_video_begin' ? { data: beginError ? null : begin, error: beginError } : name === 'lesson_video_remove' ? { data: begin.video, error: removeError } : { data: rows, error: null }; };
  const client = { rpc, from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { lesson_id: lesson }, error: null }) }) }) }) };
  const mod = load('server/services/lesson-videos.ts', {
    '@/server/integrations/supabase': { getSupabaseServerClient: async () => client },
    '@/server/services/rate-limit': { personLimit: async () => ({ allowed: true }) },
    '@/server/services/video-pass': { passConfig: async () => { if (!enabled) throw Error('not set up'); } },
    '@/server/services/lesson-video-sync': { recordLessonVideo: async (name, claim) => { log.push([name, claim]); return { data: {}, error: linkError }; }, syncLessonVideo: async row => { log.push('sync'); return news; } },
    '@/server/integrations/video-platform': { platformConfig: () => enabled ? config : null, platformStatus: platform.platformStatus, videoPlatform: () => ({ open: async input => { log.push(['open', input]); return open(input); }, close: async id => { log.push(['close', id]); }, finish: async id => { log.push(['finish', id]); return finish(); } }) },
  });
  const go = request => mod.changeLessonVideo(USER, COURSE, LESSON, { partId: PART, ...request });
  return { ...mod, go, log, called: name => log.filter(l => l === name || l[0] === name) };
}
const start = { action: 'start', filename: 'lecture.mp4', size: 15 };
const row = (state, more = {}) => ({ segmentId: PART, videoId: VIDEO, jobId: JOB, state, playable: false, failure: null, filename: 'lecture.mp4', updatedAt: '2027-01-01T00:00:00Z', ...more });
const refused = status => async () => { throw Object.assign(Error('x'), { platformStatus: status }); };

test('start: the database is asked first, then the platform, then the link is recorded from the platform\'s ids', async () => {
  const s = service(), r = await s.go(start);
  assert.equal(r.status, 200); assert.equal(r.body.upload.uploadId, JOB);
  assert.deepEqual(s.log.map(l => Array.isArray(l) ? l[0] : l), ['lesson_video_begin', 'open', 'lesson_video_link', 'lesson_videos']);
  assert.deepEqual({ ...s.called('lesson_video_link')[0][1] }, { kind: 'link', segment: PART, video: VIDEO, job: JOB, filename: 'lecture.mp4' });
});

test('start refused: nothing reaches the platform when the database, the file or the settings say no', async () => {
  const kind = async (options, request = start) => { const s = service(options), r = await s.go(request); assert.equal(s.called('open').length, 0); return [r.status, r.body.kind]; };
  assert.deepEqual(await kind({ beginError: { code: '42501', message: 'Content editing denied' } }), [403, 'denied']);
  assert.deepEqual(await kind({ beginError: { code: 'PT409', details: '{"reasons":["archived"]}' } }), [409, 'archived']);
  assert.deepEqual(await kind({ beginError: { code: 'PT409', details: '{"reason":"plan_limit","metric":"video_seconds"}' } }), [409, 'plan']);
  assert.deepEqual(await kind({ lesson: COURSE }), [409, 'changed'], 'a part of another lesson');
  assert.deepEqual(await kind({ begin: { title: 'Part', video: row('processing') } }), [409, 'busy']);
  assert.deepEqual(await kind({}, { ...start, filename: 'lecture.exe' }), [415, 'type']);
  assert.deepEqual(await kind({}, { ...start, size: 5 * 1024 ** 3 }), [413, 'size']);
  assert.deepEqual(await kind({ enabled: false }), [404, 'off']);
  const off = service({ enabled: false }); assert.deepEqual(JSON.parse(JSON.stringify(await off.readLessonVideos(COURSE, LESSON))), { status: 200, body: { enabled: false, videos: [] } }); assert.equal(off.log.length, 0);
});

test('start: an upload that cannot be linked is closed; a replacement keeps the video id; an operator\'s video gets a new one', async () => {
  const lost = service({ linkError: { code: 'PT409' } });
  assert.equal((await lost.go(start)).body.kind, 'changed'); assert.deepEqual([...lost.called('close')[0]], ['close', JOB]);
  const again = service({ begin: { title: 'Part', video: row('uploading') } }); await again.go(start);
  assert.equal(again.called('close').length, 1, 'the one left open is closed first'); assert.equal(again.called('open')[0][1].replace, VIDEO);
  const operator = service({ begin: { title: 'Part', video: row('ready', { jobId: null, playable: true }) }, open: async input => input.replace ? refused(404)() : { jobId: JOB, videoId: VIDEO, partSize: 10, parts: [] } });
  assert.equal((await operator.go(start)).status, 200); assert.deepEqual(operator.called('open').map(o => o[1].replace), [VIDEO, null]);
  assert.equal((await service({ open: refused(409) }).go(start)).body.kind, 'busy');
  assert.equal((await service({ open: refused(0) }).go(start)).body.kind, 'failed');
});

test('finish and cancel: only the part\'s own newest upload', async () => {
  const finish = { action: 'finish', uploadId: JOB, parts: [{ partNumber: 1, etag: 'e' }] };
  const other = service({ begin: { title: 'Part', video: row('uploading', { jobId: 'j-ffffffffffffffffffff' }) } });
  for (const request of [finish, { action: 'cancel', uploadId: JOB }]) assert.equal((await other.go(request)).body.kind, 'changed');
  assert.equal(other.called('finish').length + other.called('close').length, 0);
  const begin = { title: 'Part', video: row('uploading') };
  const good = service({ begin, news: { state: 'processing', playable: false } }); assert.equal((await good.go(finish)).status, 200); assert.equal(good.called('finish').length, 1); assert.equal(good.called('sync').length, 1);
  assert.equal((await service({ begin, finish: refused(409), news: { state: 'processing' } }).go(finish)).status, 200, 'the answer to the first finish was lost');
  assert.equal((await service({ begin, finish: refused(415), news: { state: 'failed', failure: 'file' } }).go(finish)).body.kind, 'file');
  assert.equal((await service({ begin, finish: refused(0) }).go(finish)).body.kind, 'failed');
  const stop = service({ begin }); await stop.go({ action: 'cancel', uploadId: JOB }); assert.equal(stop.called('close').length, 1); assert.equal(stop.called('lesson_video_remove').length, 1, 'a first upload leaves nothing');
  const keep = service({ begin: { title: 'Part', video: row('uploading', { playable: true }) } }); await keep.go({ action: 'cancel', uploadId: JOB }); assert.equal(keep.called('lesson_video_remove').length, 0, 'the video that was being replaced stays');
  assert.equal((await service({ begin: { title: 'Part', video: row('ready') }, removeError: { code: '23514' } }).go({ action: 'remove' })).body.kind, 'needs_content');
});

test('reading: an unfinished video is asked about, and the browser never sees the platform\'s ids', async () => {
  const s = service({ rows: [row('processing')], news: { state: 'ready', playable: true, failure: null } }), r = await s.readLessonVideos(COURSE, LESSON);
  assert.deepEqual(JSON.parse(JSON.stringify(r.body)), { enabled: true, videos: [{ partId: PART, state: 'ready', playable: true, failure: null, filename: 'lecture.mp4', updatedAt: '2027-01-01T00:00:00Z' }] });
});

test('the status is recorded once per change, in a token made for it, and never for another upload', async () => {
  const run = async (video, rowNow) => {
    const claims = [];
    const sync = load('server/services/lesson-video-sync.ts', {
      '@supabase/supabase-js': { createClient: () => ({ rpc: async name => { claims.push(name); return { data: true, error: null }; } }) }, '@/server/busy': { busyFetch: () => fetch },
      '@/server/integrations/firebase-admin': { getFirebaseAdminAuth: () => ({ createCustomToken: async (uid, claim) => { claims.push(claim); return 'custom'; } }) },
      '@/server/services/firebase-auth': { getFirebaseSession: async () => ({ identity: { uid: 'student', email_verified: true } }) }, '@/shared/supabase-config': { getSupabaseConfig: () => ({}) },
      '@/server/integrations/video-platform': { platformConfig: () => config, videoPlatform: () => ({ video: async () => { claims.asked = (claims.asked ?? 0) + 1; return video; } }) },
    });
    const real = globalThis.fetch; globalThis.fetch = async () => answer(200, { idToken: 'id' });
    try { const row = { videoId: VIDEO, jobId: JOB, playable: false, ...rowNow }; const out = await sync.syncLessonVideo(row); await sync.syncLessonVideo(row); return { out, claims }; } finally { globalThis.fetch = real; }
  };
  const news = { jobId: JOB, state: 'ready', playable: true, keyId: null, failure: null, seconds: 60 };
  const changed = await run(news, { state: 'processing' });
  assert.equal(changed.out.state, 'ready'); assert.equal(changed.claims.asked, 1, 'asked once for two readers'); assert.equal(changed.claims[1], 'lesson_video_progress');
  assert.deepEqual(JSON.parse(JSON.stringify(changed.claims[0])), { role: 'authenticated', lesson_video: { kind: 'progress', video: VIDEO, job: JOB, state: 'ready', playable: true, key: null, failure: null, seconds: 60 } });
  assert.equal((await run({ ...news, state: 'processing', playable: false }, { state: 'processing' })).claims.length, 0, 'no change, nothing written');
  const other = await run({ ...news, jobId: 'j-ffffffffffffffffffff' }, { state: 'processing' }); assert.equal(other.out, null); assert.equal(other.claims.length, 0);
  assert.equal((await run(news, { state: 'ready' })).claims.asked, undefined, 'a finished video is not asked about');
});

test('the request: same origin, signed in, a strict body', async () => {
  const calls = [];
  const http = viewer => load('server/http/lesson-videos.ts', {
    'next/server': { NextResponse: { json: (body, init) => ({ body, ...init }) } }, '@/server/http/firebase/route': { validFirebaseOrigin: r => r.headers.get('origin') === 'https://school.example' },
    '@/server/services/application-auth': { getApplicationViewer: async () => viewer }, '@/shared/auth-config': { isFirebaseStaging: () => true },
    '@/server/services/lesson-videos': { videoRefusal: kind => ({ status: { denied: 403, invalid: 400, signin: 401 }[kind], body: { kind } }), changeLessonVideo: async (...a) => { calls.push(a); return { status: 200, body: {} }; }, readLessonVideos: async () => ({ status: 200, body: {} }) },
  });
  const post = (body, { viewer = { id: USER, backend: 'firebase' }, origin = 'https://school.example' } = {}) => http(viewer).lessonVideosPOST(new Request('https://school.example/x', { method: 'POST', body: JSON.stringify(body), headers: { 'Content-Type': 'application/json', origin } }), { params: Promise.resolve({ courseId: COURSE, lessonId: LESSON }) });
  const before = process.env.LMS_DATA_BACKEND; process.env.LMS_DATA_BACKEND = 'supabase-staging';
  try {
    const good = { partId: PART, ...start };
    assert.equal((await post(good, { origin: 'https://evil.example' })).status, 403); assert.equal((await post(good, { viewer: null })).status, 401);
    for (const bad of [{ ...good, videoId: VIDEO }, { ...good, partId: 'x' }, { action: 'link', partId: PART, videoId: VIDEO }, { action: 'finish', partId: PART, uploadId: '../admin', parts: [{ partNumber: 1, etag: 'e' }] }]) assert.equal((await post(bad)).status, 400);
    assert.equal(calls.length, 0);
    const r = await post(good); assert.equal(r.status, 200); assert.match(r.headers['Cache-Control'], /no-store/); assert.equal(calls[0][0], USER);
  } finally { if (before === undefined) delete process.env.LMS_DATA_BACKEND; else process.env.LMS_DATA_BACKEND = before; }
});

test('a pass for a video that is not ready: 409 with the reason; the first student after it is ready gets one', async () => {
  const pair = crypto.generateKeyPairSync('ed25519').privateKey.export({ format: 'jwk' });
  const env = { VIDEO_GATEWAY_URL: ORIGIN, VIDEO_PASS_ISSUER: 'test', VIDEO_PASS_SIGNING_JWK: JSON.stringify({ ...pair, kid: 'k' }) };
  const pass = async (data, news = null) => {
    const mod = load('server/services/video-pass.ts', {
      '@/server/services/rate-limit': { personLimit: async () => ({ allowed: true }), tooManyTries: '' }, '@/server/services/application-auth': { getApplicationViewer: async () => ({ id: USER, backend: 'firebase' }) },
      '@/server/integrations/supabase': { getSupabaseServerClient: async () => ({ rpc: async () => ({ data: { user_id: USER, name: 'Mona', video_id: VIDEO, ...data }, error: null }) }) }, '@/server/services/lesson-video-sync': { syncLessonVideo: async () => news },
    });
    const saved = { ...process.env }; Object.assign(process.env, env);
    try { return await mod.issueVideoPass(COURSE, PART).catch(e => ({ status: e.status, code: e.code })); } finally { for (const k of Object.keys(env)) if (k in saved) process.env[k] = saved[k]; else delete process.env[k]; }
  };
  const waiting = { playable: false, job_id: JOB, job_state: 'processing', key_id: null };
  assert.deepEqual({ ...await pass(waiting) }, { status: 409, code: 'processing' });
  assert.deepEqual({ ...await pass({ ...waiting, job_state: 'failed' }) }, { status: 409, code: 'failed' });
  const first = await pass(waiting, { state: 'ready', playable: true, keyId: 'ab'.repeat(16) }); assert.ok(first.grant); assert.equal(first.keyId, 'ab'.repeat(16));
  assert.ok((await pass({})).grant, 'an operator\'s video, and a database without the new migration'); assert.equal((await pass({ playable: true, key_id: 'cd'.repeat(16) })).keyId, 'cd'.repeat(16));
});

// ---- the browser
test('upload: a failed part is sent again, a second run sends only what is missing, and cancel stops everything', async () => {
  const { createVideoUpload, UploadStopped } = load('frontend/lib/video-upload.ts');
  const ticket = { uploadId: JOB, partSize: 10, parts: [1, 2, 3].map(n => ({ url: 'u' + n, headers: {} })) }, file = new Blob(['x'.repeat(25)]);
  const make = send => { const seen = [], percents = []; return { seen, percents, upload: createVideoUpload(file, ticket, p => percents.push(p), async (url, h, body, bytes, signal) => { seen.push([url, body.size]); return send(url, seen.filter(s => s[0] === url).length, signal); }, async () => {}) }; };
  const shaky = make(async (url, n) => { if (url === 'u2' && n < 3) throw Object.assign(Error(), { status: 0 }); return 'e' + url; });
  assert.deepEqual(JSON.parse(JSON.stringify(await shaky.upload.run())), [1, 2, 3].map(n => ({ partNumber: n, etag: 'eu' + n })));
  assert.deepEqual(shaky.seen.filter(s => s[0] === 'u3'), [['u3', 5]], 'the last part is the rest'); assert.equal(shaky.percents.at(-1), 100); assert.ok(shaky.percents.slice(0, -1).every(p => p < 100));
  let down = true;
  const broken = make(async url => { if (url === 'u3' && down) throw Object.assign(Error('down'), { status: 503 }); return 'e' + url; });
  await assert.rejects(broken.upload.run(), { status: 503 }); down = false; broken.seen.length = 0;
  await broken.upload.run(); assert.deepEqual(broken.seen, [['u3', 5]]);
  const refusedPart = make(async () => { throw Object.assign(Error(), { status: 403 }); }); await assert.rejects(refusedPart.upload.run(), { status: 403 }); assert.ok(refusedPart.seen.length <= 3, 'a refusal is not repeated');
  const stopped = make((url, n, signal) => new Promise((_, no) => signal.addEventListener('abort', () => no(new UploadStopped())))); const run = stopped.upload.run(); stopped.upload.cancel();
  await assert.rejects(run, e => e instanceof UploadStopped); await assert.rejects(stopped.upload.run(), e => e instanceof UploadStopped);
});

const playbackLib = load('frontend/lib/protected-playback.ts');
function player({ start, library = true, keyId = null, load: loading = async () => {} } = {}) {
  const timers = [], log = [], made = { config: null, error: null, retried: 0 };
  class Player { static isBrowserSupported() { return true; } async attach() {} configure(c) { made.config = c; } addEventListener(_, f) { made.error = detail => f({ detail }); } getNetworkingEngine() { return { registerRequestFilter: f => { const r = {}; f(0, r); made.credentials = r.allowCrossSiteCredentials; } }; } async load(src) { made.src = src; await loading(); } retryStreaming() { made.retried++; return true; } async destroy() { made.destroyed = true; } }
  const session = { videoId: VIDEO, sessionId: 's', expiresAt: 0, lifetimeSeconds: 300, gatewayUrl: ORIGIN, keyId, viewer: { code: 'c' } };
  const video = { addEventListener() {}, removeEventListener() {}, pause() { log.push('pause'); }, canPlayType: () => '', removeAttribute() {}, load() {}, currentTime: 42 };
  const kid = Buffer.from('ab'.repeat(16), 'hex').toString('base64url'), k = Buffer.from('cd'.repeat(16), 'hex').toString('base64url');
  const playback = playbackLib.createProtectedPlayback(video, {
    start: start ?? (async () => session), library: async () => library ? { polyfill: { installAll() {} }, Player } : null,
    fetch: async (url, init) => { made.licence = [url, init.credentials]; return answer(200, { keys: [{ kid, k }] }); },
    setTimeout: (run, ms) => { timers.push({ run, ms }); return timers.length; }, clearTimeout: () => {},
  }, { onSession: () => log.push('session'), onReady: () => log.push('ready'), onProblem: p => log.push(p) });
  return { playback, timers, log, made, session };
}
const settle = () => new Promise(done => setTimeout(done, 5));

test('player: plays with the session\'s cookie and, when encrypted, the key; renews before the session ends', async () => {
  const p = player({ keyId: 'ab'.repeat(16) }); await settle();
  assert.deepEqual(p.log, ['session', 'ready']); assert.equal(p.made.src, `${ORIGIN}/v/${VIDEO}/hls/master.m3u8`); assert.equal(p.made.credentials, true);
  assert.deepEqual(JSON.parse(JSON.stringify(p.made.config.drm.clearKeys)), { ['ab'.repeat(16)]: 'cd'.repeat(16) }); assert.deepEqual([...p.made.licence], [`${ORIGIN}/v/${VIDEO}/license`, 'include']);
  assert.ok(p.timers[0].ms < 300_000 && p.timers[0].ms > 60_000); p.timers[0].run(); await settle(); assert.equal(p.log.filter(l => l === 'session').length, 2); assert.equal(p.timers.length, 2, 'and plans the next one');
  await p.playback.destroy(); assert.ok(p.made.destroyed);
});

test('player: access that ends stops the video at the next renewal; a lost connection does not', async () => {
  let next = null; const base = player().session;
  const p = player({ start: async () => { if (next) throw next; return base; } }); await settle();
  next = Object.assign(Error(), { status: 0 }); p.timers.at(-1).run(); await settle(); assert.ok(!p.log.includes('pause')); assert.equal(p.timers.length, 2, 'tried again');
  next = Object.assign(Error(), { status: 403 }); p.timers.at(-1).run(); await settle(); assert.deepEqual(p.log.slice(-2), ['pause', 'denied']);
});

test('player: errors while playing, refusals at the start, and a browser or server without the player', async () => {
  const { streamAction, startProblem } = playbackLib, http = status => ({ code: 1001, severity: 2, data: ['url', status] });
  assert.deepEqual([401, 429, 423, 503, 404].map(s => streamAction(http(s))), ['renew', 'wait', 'elsewhere', 'retry', 'stop']); assert.equal(streamAction({ code: 1002 }), 'retry'); assert.equal(streamAction({ code: 3016, severity: 1 }), 'ignore');
  assert.deepEqual([[409, 'processing'], [409, 'failed'], [423], [403, 'device_limit'], [403, 'device_required'], [403], [503], [undefined, 'storage']].map(([status, code]) => startProblem({ status, code })), ['processing', 'failed', 'elsewhere', 'devices', 'clock', 'denied', 'problem', 'storage']);
  const p = player(); await settle(); p.made.error(http(429)); p.timers.at(-1).run(); assert.equal(p.made.retried, 1, 'waits, then goes on'); p.made.error(http(423)); assert.equal(p.log.at(-1), 'elsewhere');
  const none = player({ library: false }); await settle(); assert.equal(none.log.at(-1), 'unsupported');
  const waiting = player({ start: async () => { throw Object.assign(Error(), { status: 409, code: 'processing' }); } }); await settle(); assert.deepEqual(waiting.log, ['pause', 'processing']);
});

test('the viewer\'s name stays inside the picture, never on the black bars', () => {
  const { tagPlace, pictureIn, viewerText, nextNinth } = load('frontend/lib/viewer-tag.ts');
  assert.equal(viewerText({ name: 'Mona', userId: 'u1', code: 'c' }), 'Mona · u1'); assert.equal(viewerText({ code: 'c' }), 'c');
  const box = { width: 400, height: 800 }, video = { width: 1920, height: 1080 }, tag = { width: 120, height: 20 }, picture = pictureIn(box, video);
  assert.equal(Math.round(picture.height), 225);
  for (let n = 0; n < 9; n++) for (const r of [0, 0.5, 0.999]) { const at = tagPlace(box, video, tag, n, r, r); assert.ok(at.left >= 0 && at.left + 120 <= 400 && at.top >= picture.top && at.top + 20 <= picture.top + picture.height + 1e-6); }
  for (let n = 0; n < 9; n++) for (const r of [0, 0.5, 0.999]) assert.notEqual(nextNinth(n, r), n);
});

// ---- what must stay true of the files
test('the platform\'s token is read in one server file, and the page may reach the upload address only when it is set', () => {
  const walk = d => fs.readdirSync(d, { withFileTypes: true }).flatMap(e => e.isDirectory() ? walk(path.join(d, e.name)) : /\.(ts|tsx|js)$/.test(e.name) ? [path.join(d, e.name)] : []);
  assert.deepEqual(['app', 'frontend', 'server', 'shared'].flatMap(walk).filter(f => /env\.LMS_API_TOKEN/.test(read(f))).map(f => f.replaceAll(path.sep, '/')), ['server/integrations/video-platform.ts']);
  assert.match(read('server/integrations/video-platform.ts'), /^import 'server-only';/);
  const csp = values => {
    let policy; const reply = () => ({ headers: { set: (k, v) => { if (k === 'Content-Security-Policy') policy = v; } } });
    const names = ['VIDEO_GATEWAY_URL', 'VIDEO_UPLOAD_ORIGIN'], saved = names.map(n => process.env[n]);
    try { names.forEach(n => delete process.env[n]); Object.assign(process.env, values); load('middleware.ts', { 'next/server': { NextResponse: { next: reply, redirect: reply, json: reply } }, '@/shared/auth-config': { isFirebaseStaging: () => true } }).default({ url: 'http://localhost/', nextUrl: new URL('http://localhost/') }); }
    finally { names.forEach((n, i) => { if (saved[i] === undefined) delete process.env[n]; else process.env[n] = saved[i]; }); }
    return policy;
  };
  assert.match(csp({ VIDEO_GATEWAY_URL: ORIGIN, VIDEO_UPLOAD_ORIGIN: STORE }), new RegExp(`connect-src [^;]*${STORE}`));
  assert.doesNotMatch(csp({ VIDEO_UPLOAD_ORIGIN: STORE }), /r2\.cloudflarestorage/, 'not without the video platform');
});

test('migration: a draft in one transaction, pinned, and the writes that carry the platform\'s word need the server\'s claim', () => {
  const NAME = '20270101120000_lesson_videos.sql', sql = read(`supabase/migrations/${NAME}`);
  assert.ok(!sql.includes('\r')); assert.match(read('.gitattributes'), /20270101120000_lesson_videos\.sql -text/);
  assert.match(sql, /^-- DRAFT/); assert.match(sql, /\nbegin;\n/); assert.match(sql, /\ncommit;\n$/);
  assert.ok(read('scripts/migrations.sha256').split('\n').includes(`${crypto.createHash('sha256').update(sql).digest('hex')}  ${NAME}`));
  for (const name of ['link', 'progress']) assert.match(sql, new RegExp(`create function private\\.lesson_video_${name}[^$]*\\$\\$\\ndeclare proof jsonb := private\\.lesson_video_proof\\('${name}'\\)`));
});
