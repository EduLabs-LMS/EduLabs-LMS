// Live classes (the EduLabs class on self-hosted Jitsi): the shared rules, the provider seam (configuration, the signed token, the meeting
// options), the pre-mark rule of Take attendance, the REAL middleware, the HTTP handler gates, the migration's shape and the locales.
// No network, no database: docs/ai/TESTING.md lists the SQL suite (supabase/tests/live-class.sql) and the browser harness.
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('fs'), vm = require('vm'), ts = require('typescript'), crypto = require('crypto');
const os = require('os'), path = require('path'), { spawnSync } = require('child_process');
const { manifest, hashes } = require('./lib/migrations.cjs');
const read = f => fs.readFileSync(f, 'utf8');
function load(file, deps = {}) {
 const m = { exports: {} };
 vm.runInNewContext(ts.transpileModule(read(file), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, jsx: ts.JsxEmit.ReactJSX } }).outputText,
  { module: m, exports: m.exports, URL, Buffer, console, Date, require: n => n === 'zod' ? require(n) : n in deps ? deps[n] : (() => { throw Error('Unexpected import ' + n); })() });
 return m.exports;
}
const live = load('shared/live-class.ts');
const provider = load('server/services/live-class-provider.ts', { 'server-only': {}, 'node:crypto': crypto });
const attendance = load('shared/teacher-attendance.ts');
const SECRET = 'x'.repeat(64);
const ENV = { LIVE_CLASS_PROVIDER: 'jitsi', LIVE_CLASS_URL: 'https://meet.edulabs-eg.com', LIVE_CLASS_APP_ID: 'edulabs', LIVE_CLASS_SECRET: SECRET };
const MIGRATION = 'supabase/migrations/20261119120000_live_class.sql';

test('shared rules: an online Session with no link is the EduLabs class; the window is 15 minutes before to 30 minutes after', () => {
 assert.equal(live.isLiveClass({ mode: 'online', join_url: '' }), true);
 assert.equal(live.isLiveClass({ mode: 'online', join_url: 'https://meet.example.com/x' }), false, 'Own link');
 assert.equal(live.isLiveClass({ mode: 'center', join_url: '' }), false);
 const s = { starts_at: '2026-11-20T18:00:00Z', ends_at: '2026-11-20T19:00:00Z' }, at = t => Date.parse(t);
 assert.equal(live.liveClassOpenAt(s, at('2026-11-20T17:44:59Z')), false);
 assert.equal(live.liveClassOpenAt(s, at('2026-11-20T17:45:00Z')), true);
 assert.equal(live.liveClassOpenAt(s, at('2026-11-20T19:29:59Z')), true);
 assert.equal(live.liveClassOpenAt(s, at('2026-11-20T19:30:00Z')), false);
 assert.equal(live.liveClassOpenAt({ ...s, cancelled: true }, at('2026-11-20T18:10:00Z')), false);
 assert.equal(live.liveClassAhead(s, at('2026-11-19T10:00:00Z')), true, 'a student may open the page a day early: it waits');
 assert.equal(live.liveClassAhead(s, at('2026-11-20T19:30:00Z')), false);
 assert.equal(live.classHref('abc'), '/class/abc');
 assert.equal(live.classHref('abc', true), '/class/abc?start=1');
 // The same numbers as the migration.
 const sql = read(MIGRATION);
 assert.match(sql, /opens:=s\.starts_at-interval '15 minutes'; closes:=s\.ends_at\+interval '30 minutes';/);
 assert.equal(live.LIVE_CLASS_OPENS_BEFORE_MIN, 15); assert.equal(live.LIVE_CLASS_CLOSES_AFTER_MIN, 30);
});

test('shared rules: the database reply is checked before anything is signed; refusals are answered in the app\'s words', () => {
 const base = { state: 'waiting', sessionId: 's', groupId: 'g', title: 'T', groupName: 'G', startsAt: 'a', endsAt: 'b', opensAt: 'c', closesAt: 'd', serverNow: 'e', staff: false };
 assert.equal(live.parseOpenRow(base).state, 'waiting');
 assert.equal(live.parseOpenRow({ ...base, state: 'joined' }), null, 'an unknown state');
 assert.equal(live.parseOpenRow({ ...base, staff: 'no' }), null);
 assert.equal(live.parseOpenRow({ ...base, state: 'open' }), null, 'open without a room');
 assert.equal(live.parseOpenRow({ ...base, state: 'open', room: 'short', moderator: false, displayName: 'A' }), null, 'a room that is not 64 hex');
 const open = live.parseOpenRow({ ...base, state: 'open', room: 'a'.repeat(64), moderator: true, displayName: 'A', startedNow: true, extra: 'dropped' });
 assert.equal(open.room, 'a'.repeat(64)); assert.equal(open.moderator, true); assert.equal(open.extra, undefined);
 assert.deepEqual(JSON.parse(JSON.stringify(live.liveClassFailure({ code: '42501' }))), { status: 403, body: { kind: 'denied' } });
 assert.deepEqual(JSON.parse(JSON.stringify(live.liveClassFailure({ code: '23514' }))), { status: 400, body: { kind: 'invalid' } });
 assert.deepEqual(JSON.parse(JSON.stringify(live.liveClassFailure({ code: 'XX000' }))), { status: 503, body: { kind: 'failed' } });
});

test('provider: OFF unless every setting is present and well formed', () => {
 assert.notEqual(provider.liveClassConfig(ENV), null);
 assert.equal(provider.liveClassConfigured({}), false, 'nothing set: off');
 for (const [k, v] of [['LIVE_CLASS_PROVIDER', 'livekit'], ['LIVE_CLASS_SECRET', 'short'], ['LIVE_CLASS_SECRET', undefined], ['LIVE_CLASS_APP_ID', ''], ['LIVE_CLASS_APP_ID', 'bad id'],
  ['LIVE_CLASS_URL', 'http://meet.edulabs-eg.com'], ['LIVE_CLASS_URL', 'https://meet.edulabs-eg.com/room'], ['LIVE_CLASS_URL', 'https://user:pw@meet.edulabs-eg.com'], ['LIVE_CLASS_URL', 'https://meet.edulabs-eg.com:8443'],
  ['LIVE_CLASS_URL', 'https://meet.edulabs-eg.com/?x=1'], ['LIVE_CLASS_URL', 'https://51.195.252.97'], ['LIVE_CLASS_URL', 'not a url']])
  assert.equal(provider.liveClassConfig({ ...ENV, [k]: v }), null, `${k}=${v}`);
});

test('provider: the token is HS256 with the app id, the meeting host, the room, a short life, and only a name and the moderator flag', () => {
 const c = provider.liveClassConfig(ENV), now = Date.parse('2026-11-20T18:00:00Z');
 const verify = token => {
  const [h, b, s] = token.split('.');
  assert.equal(crypto.createHmac('sha256', SECRET).update(h + '.' + b).digest('base64url'), s, 'signed with the shared secret');
  assert.deepEqual(JSON.parse(Buffer.from(h, 'base64url')), { alg: 'HS256', typ: 'JWT' });
  return JSON.parse(Buffer.from(b, 'base64url'));
 };
 const room = 'f'.repeat(64);
 const short = verify(provider.classToken(c, { room, name: 'Mona Ali', moderator: false, closesAt: now + 45 * 60000, now }));
 assert.deepEqual(short, { aud: 'edulabs', iss: 'edulabs', sub: 'meet.edulabs-eg.com', room, nbf: now / 1000 - 30, exp: now / 1000 + 45 * 60, context: { user: { name: 'Mona Ali', moderator: false } } });
 const long = verify(provider.classToken(c, { room, name: 'T', moderator: true, closesAt: now + 20 * 3600000, now }));
 assert.equal(long.exp, now / 1000 + 3 * 3600, 'never more than 3 hours ahead');
 assert.equal(long.context.user.moderator, true);
 assert.doesNotMatch(JSON.stringify(long), /@|email|id"/, 'no e-mail and no account id');
 assert.doesNotMatch(provider.classToken(c, { room, name: 'T', moderator: false, closesAt: now, now }), /x{64}/, 'the secret is never in the token');
});

test('provider: staff get screen sharing and recording buttons and start talking; students start muted with the camera off; nobody gets the whiteboard', () => {
 const c = provider.liveClassConfig(ENV), now = Date.now();
 const staff = provider.classJoin(c, { room: 'a'.repeat(64), name: 'T', moderator: true, title: 'Physics', closesAt: now + 3600000, now });
 const student = provider.classJoin(c, { room: 'a'.repeat(64), name: 'S', moderator: false, title: 'Physics', closesAt: now + 3600000, now });
 assert.equal(student.scriptUrl, 'https://meet.edulabs-eg.com/external_api.js');
 assert.equal(student.domain, 'meet.edulabs-eg.com');
 for (const b of ['desktop', 'recording']) {
  assert.ok(staff.options.configOverwrite.toolbarButtons.includes(b), 'staff: ' + b);
  assert.ok(!student.options.configOverwrite.toolbarButtons.includes(b), 'student: ' + b);
 }
 // Owner, 2026-11-14: students must never open or draw on any board, and Jitsi's whiteboard cannot be view-only, so nobody has it.
 for (const j of [staff, student]) assert.ok(!j.options.configOverwrite.toolbarButtons.includes('whiteboard'), 'no whiteboard');
 assert.ok(![...provider.STAFF_BUTTONS, ...provider.STUDENT_BUTTONS].includes('whiteboard'));
 assert.doesNotMatch(staff.openUrl, /whiteboard/);
 assert.equal(student.options.configOverwrite.startWithAudioMuted, true); assert.equal(student.options.configOverwrite.startWithVideoMuted, true);
 assert.equal(staff.options.configOverwrite.startWithAudioMuted, false);
 assert.equal(student.options.configOverwrite.disableDeepLinking, true, 'phones stay in the browser');
 assert.equal(student.options.roomName, 'a'.repeat(64));
 // "Open in a new tab": the same meeting, the same token, the same settings, as Jitsi reads them from an address.
 for (const [join, moderator] of [[staff, true], [student, false]]) {
  const u = new URL(join.openUrl);
  assert.equal(u.origin + u.pathname, 'https://meet.edulabs-eg.com/' + 'a'.repeat(64));
  // The token is in the #fragment (never sent to a server, a log or a referrer), the way jitsi-meet 11248 reads it first; no query string.
  assert.equal(u.search, '', 'no query string');
  assert.doesNotMatch(join.openUrl.split('#')[0], /jwt|token|eyJ/);
  const hash = Object.fromEntries(u.hash.slice(1).split('&').map(p => { const i = p.indexOf('='); return [p.slice(0, i), JSON.parse(decodeURIComponent(p.slice(i + 1)))]; }));
  assert.equal(hash.jwt, join.options.jwt, 'the token of this visit');
  assert.match(u.hash, /^#jwt=%22eyJ/, 'first, as a JSON string (jitsi-meet parses hash values as JSON)');
  assert.equal(hash['config.disableDeepLinking'], true); assert.equal(hash['config.prejoinConfig.enabled'], false);
  assert.equal(hash['config.startWithAudioMuted'], !moderator); assert.equal(hash['config.readOnlyName'], true);
  assert.equal(JSON.stringify(hash['config.toolbarButtons']), JSON.stringify(join.options.configOverwrite.toolbarButtons));
  assert.equal(hash['config.subject'], 'Physics'); assert.equal(hash['interfaceConfig.MOBILE_APP_PROMO'], false);
  assert.doesNotMatch(join.openUrl, /x{64}/, 'never the secret');
 }
 // Only EduLabs may frame the meeting page: a LIST of exact origins, staging for now (owner, 2026-11-14); jitsi.sh refuses any other shape.
 const env = read('infra/jitsi/jitsi.env.example');
 assert.match(env, /^CSP_HEADER=frame-ancestors https:\/\/staging\.edulabs-eg\.com$/m);
 assert.doesNotMatch(env, /CHANGE_ME/);
 assert.ok(read('infra/jitsi/jitsi.sh').includes(`csp_re='^frame-ancestors( https://[a-z0-9]([a-z0-9-]*[a-z0-9])?(\\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+)+$'`));
 assert.match(read('docs/ai/ONLINE_CLASS_RUNBOOK.md'), /## 16\. Allow another EduLabs origin/);
 // The students' buttons are the server's TOOLBAR_BUTTONS (infra/jitsi/jitsi.env.example).
 assert.match(read('infra/jitsi/jitsi.env.example'), new RegExp('^TOOLBAR_BUTTONS=' + [...provider.STUDENT_BUTTONS].join(',') + '$', 'm'));
});

test('buttons (owner, 2026-11-28): no tile view anywhere; students get exactly their eight, never share screen, recording, whiteboard or a moderator action', () => {
 const c = provider.liveClassConfig(ENV), now = Date.now();
 const student = provider.classJoin(c, { room: 'a'.repeat(64), name: 'S', moderator: false, title: 'T', closesAt: now + 3600000, now });
 const staff = provider.classJoin(c, { room: 'a'.repeat(64), name: 'T', moderator: true, title: 'T', closesAt: now + 3600000, now });
 assert.equal(JSON.stringify([...provider.STUDENT_BUTTONS]), JSON.stringify(['microphone', 'camera', 'chat', 'raisehand', 'participants-pane', 'fullscreen', 'settings', 'hangup']));
 assert.equal(JSON.stringify([...provider.STAFF_BUTTONS]), JSON.stringify([...provider.STUDENT_BUTTONS, 'desktop', 'recording']));
 assert.equal(JSON.stringify(student.options.configOverwrite.toolbarButtons), JSON.stringify([...provider.STUDENT_BUTTONS]));
 // Jitsi's names for screen sharing, recording, the whiteboard and the moderator-only actions (stable-11248-3 toolbar).
 for (const b of ['desktop', 'recording', 'livestreaming', 'whiteboard', 'sharedvideo', 'etherpad', 'security', 'mute-everyone', 'mute-video-everyone', 'invite', 'embedmeeting', 'tileview'])
  assert.ok(!student.options.configOverwrite.toolbarButtons.includes(b), 'student: ' + b);
 for (const list of [provider.STUDENT_BUTTONS, provider.STAFF_BUTTONS, staff.options.configOverwrite.toolbarButtons, student.options.configOverwrite.toolbarButtons]) assert.ok(!list.includes('tileview'));
 const env = read('infra/jitsi/jitsi.env.example');
 assert.doesNotMatch(env.match(/^TOOLBAR_BUTTONS=.*$/m)[0], /tileview|desktop|recording|whiteboard/);
 assert.doesNotMatch(staff.openUrl + student.openUrl, /tileview/);
 const code = t => t.split('\n').filter(l => !/^\s*(#|\/\/)/.test(l)).join('\n');
 for (const f of ['server/services/live-class-provider.ts', 'infra/jitsi/test-token.sh', 'infra/jitsi/jitsi.env.example', 'frontend/features/live-class/class-view.tsx']) assert.doesNotMatch(code(read(f)), /tileview/, f);
 assert.doesNotMatch(read('docs/ai/ONLINE_CLASS_RUNBOOK.md'), /TOOLBAR_BUTTONS=[^\n`]*tileview/);
});

test('the web settings applied live on the VPS on 2026-11-28 are in Git, exactly: no tile view, never crop the picture, class audio/video quality', () => {
 const cfg = read('infra/jitsi/web/custom-config.js'), ui = read('infra/jitsi/web/custom-interface_config.js');
 assert.ok(cfg.endsWith('// Classes: one large video (the speaker, normally the teacher), never tile view: with 3+ people its small tiles request 180p.\nconfig.disableTileView = true;\n'
   + '// Classes, audio: send each voice packet twice (Opus RED, where the browser supports it), so a lossy connection does not sound robotic; clearer mono voice.\n'
   + 'config.enableOpusRed = true;\nconfig.audioQuality.opusMaxAverageBitrate = 48000;\n'
   + '// Classes, video: more bitrate for the 720p layer so a moving camera stays sharp (upstream defaults: VP8 1.5, VP9 1.2, AV1 1.0 Mbit/s). Lower layers unchanged, so weak connections still get a smaller picture.\n'
   + 'config.videoQuality.vp8.maxBitratesVideo = { low: 200000, standard: 500000, high: 2500000, fullHd: 3000000, ultraHd: 6000000, ssHigh: 2500000, none: 0 };\n'
   + 'config.videoQuality.vp9.maxBitratesVideo = { low: 100000, standard: 300000, high: 2000000, fullHd: 2500000, ultraHd: 5000000, ssHigh: 2500000, none: 0 };\n'
   + 'config.videoQuality.av1.maxBitratesVideo = { low: 100000, standard: 300000, high: 1800000, fullHd: 2000000, ultraHd: 4000000, ssHigh: 2500000, none: 0 };\n'));
 // The server file (sha256 581ce322...) differs only in the reworded channelLastN comment, which is not deployed yet.
 const cameras = '// Cameras may be on (students too, owner 2026-11-28): each person receives at most four videos, so a phone never downloads thirty.\n';
 assert.equal(cfg.split(cameras).length, 2);
 const server = cfg.replace(cameras, '// Cameras are off in these classes: receive at most four videos, so a phone never downloads fifteen.\n');
 assert.equal(crypto.createHash('sha256').update(server).digest('hex'), '581ce322388122b61cf1bd7646589698560f1c1ee2b73ec8721e6269e050f17b', 'otherwise byte-identical to the server file');
 // Single stream was tried and reverted (weak links got no video at all): never set it to true in any web config file.
 for (const f of fs.readdirSync('infra/jitsi/web').filter(f => f.endsWith('.js')))
   assert.doesNotMatch(read(`infra/jitsi/web/${f}`), /disableSimulcast\s*[:=]\s*true/, f);
 // Evaluated on top of upstream's defaults (which the generated config.js sets first): only 'high' raised, every other tier upstream's.
 const q = require('./lib/jitsi-web-quality.cjs'), config = { audioQuality: { stereo: false, enableAdvancedAudioSettings: false },
   videoQuality: Object.fromEntries(Object.entries(q.UPSTREAM).map(([c, t]) => [c, { maxBitratesVideo: { ...t } }])) };
 vm.runInNewContext(cfg, { config });
 assert.deepEqual(q.qualityProblems(config), []);
 for (const c of ['vp8', 'vp9', 'av1']) for (const t of Object.keys(q.UPSTREAM[c])) if (t !== 'high') assert.equal(config.videoQuality[c].maxBitratesVideo[t], q.UPSTREAM[c][t], `${c}.${t}`);
 assert.deepEqual([config.videoQuality.vp8.maxBitratesVideo.high, config.videoQuality.vp9.maxBitratesVideo.high, config.videoQuality.av1.maxBitratesVideo.high], [2500000, 2000000, 1800000]);
 assert.equal(config.audioQuality.stereo, false, 'mono: upstream stereo:false kept');
 assert.deepEqual(q.qualityProblems({ ...config, disableSimulcast: true }).length, 1);
 assert.ok(ui.endsWith('// Classes: never crop the teacher or the shared board to fill a tall phone screen; show the whole picture.\ninterfaceConfig.VIDEO_LAYOUT_FIT = "nocrop";\n'));
 assert.equal((cfg.match(/disableTileView/g) || []).length, 1); assert.equal((ui.match(/VIDEO_LAYOUT_FIT/g) || []).length, 1);
 assert.match(cfg, /^config\.whiteboard = \{ enabled: false \};$/m, 'the whiteboard stays off');
 for (const t of [cfg, ui]) assert.doesNotMatch(t, /\r/);
});

test('the large video for students: a sharing staff member, else the first staff member to arrive, never themselves; the browser hint\'s test', () => {
 const stage = (order, moderators, sharing = [], me = 'me') => JSON.parse(JSON.stringify(live.liveClassStage({ me, order, moderators: new Set(moderators), sharing })));
 assert.deepEqual(stage(['me', 's1', 't1'], ['t1']), { id: 't1', screen: false });
 assert.deepEqual(stage(['t1', 'a1'], ['t1', 'a1']), { id: 't1', screen: false }, 'the first to arrive');
 assert.deepEqual(stage(['t1', 'a1'], ['t1', 'a1'], ['a1']), { id: 'a1', screen: true }, 'the one sharing');
 assert.deepEqual(stage(['t1', 'a1'], ['t1', 'a1'], ['a1', 't1']), { id: 't1', screen: true }, 'the latest sharer');
 assert.deepEqual(stage(['t1', 's1'], ['t1'], ['s1']), { id: 't1', screen: false }, 'a student sharing is never put on the large video');
 assert.equal(stage(['me', 's1'], []), null, 'no staff: nobody pinned');
 assert.equal(stage(['me'], ['me'], ['me']), null, 'never the viewer');
 assert.equal(live.chromiumBrowser({ userAgentData: { brands: [{ brand: 'Chromium' }, { brand: 'Google Chrome' }] } }), true);
 assert.equal(live.chromiumBrowser({ userAgentData: { brands: [{ brand: 'Chromium' }, { brand: 'Microsoft Edge' }] } }), true);
 assert.equal(live.chromiumBrowser({ userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:140.0) Gecko/20100101 Firefox/140.0' }), false);
 assert.equal(live.chromiumBrowser({ userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15' }), false);
 assert.equal(live.chromiumBrowser({ userAgent: 'Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/130.0 Mobile/15E148 Safari/604.1' }), false, 'Chrome on iPad is WebKit');
 assert.equal(live.chromiumBrowser({ userAgent: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36' }), true);
 assert.equal(live.WEAK_UPLOAD_MS, 20000); assert.equal(live.WEAK_UPLOAD_QUALITY, 30);
 // The class page uses only IFrame API names that exist in stable-11248-3 (jitsi-meet stable/jitsi-meet_11248, modules/API/external/external_api.js).
 const view = read('frontend/features/live-class/class-view.tsx');
 const events = [...view.matchAll(/addListener\('([A-Za-z]+)'/g)].map(m => m[1]).sort();
 assert.deepEqual([...new Set(events)], ['cameraError', 'contentSharingParticipantsChanged', 'micError', 'participantJoined', 'participantLeft', 'participantRoleChanged', 'readyToClose', 'videoConferenceJoined', 'videoMuteStatusChanged']);
 assert.deepEqual([...new Set([...view.matchAll(/executeCommand\('([A-Za-z]+)'/g)].map(m => m[1]))], ['pinParticipant']);
 assert.ok(view.includes('stops.push(staffView ? watchUpload(api, weak => { if (!gone) setWeakUpload(weak); }) : followStaff(api));'), 'staff are never pinned to anyone; students never read upload figures');
 assert.match(view, /\{stage !== 'failed' && staffView && !chromium && <p [^>]*data-browser-hint>/, 'the browser hint is for staff only');
 assert.match(view, /\{stage !== 'failed' && staffView && weakUpload && <p [^>]*data-weak-upload>/);
 assert.doesNotMatch(view.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, ''), /console\.|openUrl\)/, 'nothing logs the meeting address');
});

// ./jitsi.sh health against stub commands (curl, docker, ss, openssl, timeout, sleep): every check prints its line, the summary counts
// failures, the exit code is 1 when any check failed. Needs a POSIX shell (skipped on Windows).
test('jitsi.sh health: one line per check, a failed check never stops the next, the summary and the exit code', { skip: process.platform === 'win32' && 'needs a POSIX shell' }, () => {
 const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jitsi-health-')), bin = path.join(dir, 'bin');
 fs.mkdirSync(bin);
 const stub = (name, body) => fs.writeFileSync(path.join(bin, name), '#!/bin/sh\n' + body + '\n', { mode: 0o755 });
 const has = name => `case ",$FAIL," in *",${name},"*) true ;; *) false ;; esac`;
 stub('sleep', 'exit 0');
 stub('timeout', 'shift; exec "$@"');
 stub('curl', `url=""; head=0; out=""; prev=""; for a in "$@"; do case "$a" in http*) url=$a ;; -D) head=1 ;; esac; [ "$prev" = -o ] && out=$a; prev=$a; done
case "$url" in
 *8000/healthroom*) exit 0 ;;
 *8000/libs/app.bundle.min.js) if ${has('web')}; then printf 000; exit 56; fi
         { printf 'var a=1;'; [ -n "$SERVED_STAMP" ] && printf 'window.EDULABS_WEB_BUILD="edulabs-web-build:%s";' "$SERVED_STAMP"; printf 'var b=2;'; } > "$out"; printf 200 ;;
 *8000/) if ${has('web')}; then printf 000; exit 56; fi
         if [ $head = 1 ]; then printf 'HTTP/1.1 200 OK\r\nReferrer-Policy: no-referrer\r\n\r\n'; else [ -n "$out" ] && printf '<script src="libs/app.bundle.min.js?v=%s"></script>' "\${SERVED_VER:-9442}" > "$out"; printf 200; fi ;;
 *8000*) if ${has('web')}; then printf 000; exit 56; fi
         if [ $head = 1 ]; then printf 'HTTP/1.1 200 OK\r\nReferrer-Policy: no-referrer\r\n\r\n'; else printf 200; fi ;;
 *8090*) if ${has('bridge')}; then printf 000; exit 7; fi; printf 200 ;;
 *) printf 000; exit 7 ;;
esac`);
 stub('docker', `case " $* " in
 *" exec -T jicofo curl "*) if ${has('focus404')}; then printf 404; exit 22; elif ${has('focus')}; then echo 'service "jicofo" is not running' >&2; exit 1; fi; printf 200 ;;
 *" logs "*) exit 0 ;;
esac`);
 stub('ss', `if ${has('turn')}; then exit 0; fi; echo 'UNCONN 0 0 192.0.2.10:3478 0.0.0.0:* users:(("turnserver",pid=1,fd=1))'`);
 stub('openssl', `case "$1" in s_client) cat >/dev/null; if ${has('turns')}; then exit 1; fi; echo CERT ;; x509) read l || exit 1; [ "$l" = CERT ] || exit 1; echo 'subject=CN=turn.example.test'; echo 'notAfter=Feb  1 00:00:00 2027 GMT' ;; esac`);
 const env = path.join(dir, 'jitsi.env');
 fs.writeFileSync(env, 'PUBLIC_IP=192.0.2.10\nTURN_HOST=turn.example.test\n');
 const run = (fail, served = '', ver = '') => spawnSync('bash', ['infra/jitsi/jitsi.sh', 'health'], { encoding: 'utf8', env: { ...process.env, PATH: bin + path.delimiter + process.env.PATH, JITSI_ENV_FILE: env, JITSI_UPSTREAM_DIR: dir, FAIL: fail, SERVED_STAMP: served, SERVED_VER: ver } });
 const names = ['web ', 'web      Referrer-Policy on / ', 'web      Referrer-Policy on /libs/edulabs-missing.js ', 'web      query strings', 'web      build served ', 'bridge ', 'focus ', 'turn ', 'turns '];
 const stamp = spawnSync('bash', ['infra/jitsi/jitsi.sh', 'web-stamp'], { encoding: 'utf8' }).stdout.trim();
 assert.match(stamp, /^[0-9a-f]{64}$/);
 try {
  const ok = run('');
  assert.equal(ok.status, 0, ok.stdout + ok.stderr);
  const lines = ok.stdout.trim().split('\n');
  assert.equal(lines.length, 10, ok.stdout);
  for (const n of names) assert.ok(lines.some(l => l.startsWith(n)), n + '\n' + ok.stdout);
  assert.match(ok.stdout, /^focus    jicofo 127\.0\.0\.1:8888\/about\/health \(inside its container\) -> 200$/m);
  assert.match(ok.stdout, /^turns    tls 192\.0\.2\.10:443 \(turn\.example\.test\) -> subject=CN=turn\.example\.test notAfter=Feb  1 00:00:00 2027 GMT$/m);
  assert.equal(lines.at(-1), 'health: OK, 9 of 9 checks passed');
  // Which web build is served, read from /libs/app.bundle.min.js: JITSI_WEB_IMAGE unset = upstream (no stamp) ...
  assert.match(ok.stdout, /^web      build served -> upstream \(no EduLabs stamp\) \(\?v=9442\)$/m);
  // Upstream must load the bundle under its own bare version; a stamped one with JITSI_WEB_IMAGE unset is a failed line.
  const strayVer = run('', '', '9442-' + stamp.slice(0, 12));
  assert.equal(strayVer.status, 1);
  assert.match(strayVer.stdout, new RegExp(`^web      build served -> upstream \\(no EduLabs stamp\\), but / loads app\\.bundle\\.min\\.js\\?v=9442-${stamp.slice(0, 12)} \\(page 200; expected \\[0-9\\]\\+\\)$`, 'm'));
  const strayStamp = run('', stamp);
  assert.equal(strayStamp.status, 1);
  assert.match(strayStamp.stdout, new RegExp(`^web      build served -> EduLabs ${stamp}, expected upstream \\(JITSI_WEB_IMAGE unset\\)$`, 'm'));
  assert.equal(strayStamp.stdout.trim().split('\n').at(-1), 'health: FAILED 1 of 9 checks: web-build');
  // ... set = EduLabs with this folder's stamp; an upstream or other EduLabs bundle served instead is a failed line.
  fs.writeFileSync(env, `PUBLIC_IP=192.0.2.10\nTURN_HOST=turn.example.test\nJITSI_WEB_IMAGE=localhost/edulabs-jitsi-web:${stamp.slice(0, 12)}\n`);
  const ours = run('', stamp, '9442-' + stamp.slice(0, 12));
  assert.equal(ours.status, 0, ours.stdout);
  assert.match(ours.stdout, new RegExp(`^web      build served -> EduLabs ${stamp} \\(\\?v=9442-${stamp.slice(0, 12)}\\)$`, 'm'));
  // Our bundle, but the page still loads it under upstream's version (an image from the older Dockerfile): browsers that cached
  // ?v=9442 for a year would keep the old app, so the line fails.
  const oldUrls = run('', stamp);
  assert.equal(oldUrls.status, 1, oldUrls.stdout);
  assert.match(oldUrls.stdout, new RegExp(`^web      build served -> EduLabs ${stamp}, but / loads app\\.bundle\\.min\\.js\\?v=9442 \\(page 200; expected \\[0-9\\]\\+-${stamp.slice(0, 12)}\\)$`, 'm'));
  assert.equal(oldUrls.stdout.trim().split('\n').at(-1), 'health: FAILED 1 of 9 checks: web-build');
  assert.equal(ours.stdout.trim().split('\n').at(-1), 'health: OK, 9 of 9 checks passed');
  const notOurs = run('');
  assert.equal(notOurs.status, 1);
  assert.match(notOurs.stdout, new RegExp(`^web      build served -> upstream \\(no EduLabs stamp\\), expected EduLabs ${stamp}$`, 'm'));
  const older = run('', 'a'.repeat(64));
  assert.match(older.stdout, new RegExp(`^web      build served -> EduLabs ${'a'.repeat(64)}, expected EduLabs ${stamp}$`, 'm'));
  assert.equal(older.stdout.trim().split('\n').at(-1), 'health: FAILED 1 of 9 checks: web-build');
  fs.writeFileSync(env, 'PUBLIC_IP=192.0.2.10\nTURN_HOST=turn.example.test\n');
  // The VPS on 2026-11-28: jicofo answers 404 (its health check off). Every line still prints, TURN included; exit 1.
  const focus = run('focus404');
  assert.equal(focus.status, 1);
  assert.equal(focus.stdout.trim().split('\n').length, 10, focus.stdout);
  assert.match(focus.stdout, /^focus .* -> 404 \(its health check is off: set JICOFO_ENABLE_HEALTH_CHECKS=1 in .*, then \.\/jitsi\.sh up\)$/m);
  assert.match(focus.stdout, /^turn     udp 192\.0\.2\.10:3478 -> listening$/m); assert.match(focus.stdout, /^turns    tls .* -> subject=/m);
  assert.equal(focus.stdout.trim().split('\n').at(-1), 'health: FAILED 1 of 9 checks: focus');
  // A refused or reset connection (curl exits 7 or 56) is a failed line, never the end of the script.
  const many = run('web,bridge,focus,turn,turns');
  assert.equal(many.status, 1);
  assert.equal(many.stdout.trim().split('\n').length, 10, many.stdout);
  assert.match(many.stdout, /^web      http:\/\/127\.0\.0\.1:8000\/ -> 000 \(expected 200\)$/m);
  assert.match(many.stdout, /^focus .* -> 000 \(expected 200\)$/m);
  assert.match(many.stdout, /^turns    tls 192\.0\.2\.10:443 \(turn\.example\.test\) -> NOT answering$/m);
  assert.match(many.stdout, /^web      build served \(\/libs\/app\.bundle\.min\.js\) -> 000 \(expected 200\)$/m);
  assert.equal(many.stdout.trim().split('\n').at(-1), 'health: FAILED 8 of 9 checks: web referrer(/) referrer(/libs/edulabs-missing.js) web-build bridge focus turn turns');
 } finally { fs.rmSync(dir, { recursive: true, force: true }); }
 // Nothing reachable from outside the host was widened: jicofo's REST is not switched to 0.0.0.0, the ports stay loopback.
 const envText = read('infra/jitsi/jitsi.env.example'), compose = read('infra/jitsi/compose.override.yml');
 assert.match(envText, /^JICOFO_ENABLE_HEALTH_CHECKS=1$/m);
 assert.doesNotMatch(envText, /^JICOFO_ENABLE_REST=/m);
 assert.doesNotMatch(compose.split('\n').filter(l => !/^\s*#/.test(l)).join('\n'), /ports:/, 'the override publishes nothing');
});

test('no Jitsi whiteboard: not started, switched off in the web config, refused by jitsi.sh check (owner, 2026-11-14)', () => {
 const sh = read('infra/jitsi/jitsi.sh'), compose = read('infra/jitsi/compose.override.yml'), env = read('infra/jitsi/jitsi.env.example');
 const code = t => t.split('\n').filter(l => !/^\s*#/.test(l)).join('\n');
 assert.doesNotMatch(code(sh), /whiteboard\.yml/, 'the upstream whiteboard Compose file is never loaded');
 assert.match(sh, /-f "\$UPSTREAM\/docker-compose\.yml" -f "\$HERE\/compose\.override\.yml" "\$@"/);
 assert.doesNotMatch(code(compose), /whiteboard|excalidraw/i, 'no whiteboard service');
 assert.doesNotMatch(code(env), /^WHITEBOARD_|whiteboard/im, 'no whiteboard setting or button');
 assert.match(read('infra/jitsi/web/custom-config.js'), /^config\.whiteboard = \{ enabled: false \};$/m);
 assert.match(sh, /! grep -qE '\^WHITEBOARD_' "\$ENV_FILE" \|\| die/);
 assert.match(sh, /! grep -E '\^TOOLBAR_BUTTONS=' "\$ENV_FILE" \| grep -q whiteboard \|\| die/);
 assert.match(sh, /! compose config --services \| grep -qx whiteboard \|\| die/);
 assert.match(sh, /grep -q '\^config\.whiteboard = \{ enabled: false \};' "\$cfg\/web\/custom-config\.js" \|\| die/);
 assert.doesNotMatch(read('infra/jitsi/test-token.sh'), /"whiteboard"/);
});

test('the meet host: no access log, Referrer-Policy on every response, through the mounted nginx-custom file that jitsi.sh check requires', () => {
 const conf = read('infra/jitsi/web/nginx-custom/edulabs.conf');
 const lines = conf.split('\n').map(l => l.trim()).filter(l => l && !l.startsWith('#'));
 assert.deepEqual(lines, ['access_log off;', 'error_log /dev/stderr crit;', 'more_set_headers "Referrer-Policy: no-referrer";']);
 const sh = read('infra/jitsi/jitsi.sh');
 assert.ok(sh.includes('cmp -s "$HERE/web/nginx-custom/edulabs.conf" "$cfg/web/nginx-custom/edulabs.conf" || die'), 'the installed file is exactly the Git copy');
 assert.ok(sh.includes(`[ "$(find "$cfg/web/nginx-custom" -maxdepth 1 -name '*.conf' | wc -l)" = 1 ] || die`));
 assert.ok(sh.includes('[ ! -e "$cfg/web/nginx/custom-meet.conf" ] || die'));
 assert.ok(sh.includes(`grep -qx 'include /run/web/config/nginx-custom/\\*.conf;' "$UPSTREAM/web/rootfs/defaults/meet.conf" || die`), 'the pinned release still includes it');
 assert.ok(sh.includes(`! grep -q 'access_log' "$UPSTREAM/web/rootfs/defaults/meet.conf" "$UPSTREAM/web/rootfs/defaults/default" || die`));
 // health: the header on a page and on a 404 inside a location with its own add_header; a token-like query never reaches the log.
 assert.ok(sh.includes("for p in / /libs/edulabs-missing.js; do"));
 assert.ok(sh.includes("| tr -d '\\r' | grep -qix 'referrer-policy: no-referrer'"));
 assert.ok(sh.includes('curl -s -o /dev/null "http://127.0.0.1:8000/healthroom?jwt=$probe&token=$probe"'));
 assert.ok(sh.includes('if compose logs --since 2m web 2>&1 | grep -q "$probe"; then result fail "web      a query string WAS logged" query-log;'));
 const book = read('docs/ai/ONLINE_CLASS_RUNBOOK.md');
 assert.ok(book.includes('install -m 0644 /opt/jitsi/edulabs/web/nginx-custom/edulabs.conf    $CFG/web/nginx-custom/edulabs.conf'));
 assert.ok(book.includes('curl -s -o /dev/null "https://$MEET_HOST/smoketest?jwt=TEST&token=TEST"; sleep 3\n./jitsi.sh logs web --since 5m | grep -c TEST'));
 assert.match(book, /curl -sI "https:\/\/\$MEET_HOST\/" \| grep -i referrer-policy/);
 // The smoke-test address carries the token in the fragment as well.
 const token = read('infra/jitsi/test-token.sh');
 assert.ok(token.includes('/{room}#jwt=" + urllib.parse.quote(json.dumps(f"{head}.{body}.{sig}")) + extra)'));
 assert.doesNotMatch(token, /\?jwt=/);
});

test('the Board: staff only (the database decides), its own frame-less page, kept in this browser; the class page links it for staff only', () => {
 const page = read('app/(board)/class/[sessionId]/board/page.tsx');
 assert.match(page, /if \(!uuid\.test\(sessionId\) \|\| !isFirebaseStaging\(\) \|\| !liveClassConfigured\(\)\) notFound\(\);/);
 assert.match(page, /if \(!viewer \|\| viewer\.backend !== 'firebase'\) redirect\('\/sign-in'\);/);
 assert.match(page, /const r = await readLiveClassJoined\(sessionId\);\s*allowed = r\.status === 200 && \(r\.body as \{ liveClass\?: unknown \}\)\.liveClass === true;/, 'the Group\'s staff only (private.live_class_joined)');
 assert.match(page, /if \(!allowed\) notFound\(\);\s*return <Board sessionId=\{sessionId\} \/>;/);
 assert.ok(!fs.existsSync('app/(board)/layout.tsx'), 'no frame or navigation');
 assert.ok(!fs.existsSync('app/(dashboard)/(routes)/class/[sessionId]/board'), 'not inside the dashboard frame');
 const board = read('frontend/features/live-class/board.tsx');
 const code = board.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
 assert.doesNotMatch(code, /fetch\(|XMLHttpRequest|WebSocket|sendBeacon|EventSource/, 'nothing is sent anywhere');
 assert.match(code, /if \(e\.pointerType === 'touch' && \(penSeen \|\| penDown\)\) return;/, 'palm rejection');
 assert.match(code, /getCoalescedEvents/);
 // Resizing scales the page, never cuts it: the canvas is the largest 16:9 that fits, drawing and input are in page units.
 assert.match(code, /const scale = Math\.max\(0\.01, Math\.min\(r\.width \/ PAGE_W, r\.height \/ PAGE_H\)\);/);
 assert.match(code, /setTransform\(c\.width \/ PAGE_W, 0, 0, c\.height \/ PAGE_H, 0, 0\)/);
 assert.match(code, /const x = \(e\.clientX - r\.left\) \* PAGE_W \/ r\.width, y = \(e\.clientY - r\.top\) \* PAGE_H \/ r\.height;/);
 const view = read('frontend/features/live-class/class-view.tsx');
 assert.match(view, /\{reply\?\.staff && !left && \(reply\.state === 'ready' \|\| reply\.state === 'open'\) && <p [^>]*data-board-hint>/);
 assert.match(view, /<a href=\{`\/class\/\$\{sessionId\}\/board`\} target="_blank" rel="noopener noreferrer" data-open-board/);
 const B = load('frontend/features/live-class/board.tsx', { react: {}, 'lucide-react': {}, '@/frontend/components/language-provider': {}, '@/frontend/components/design/button': {}, '@/frontend/components/design/dialog': {}, '@/frontend/components/design/icon': {}, '@/shared/utils': {}, 'react/jsx-runtime': {} });
 assert.equal(B.boardStorageKey('s1'), 'edulabs-board:s1');
 assert.equal(JSON.stringify(B.BOARD_COLORS.map(c => c.value)), JSON.stringify(['#111111', '#1d4ed8', '#dc2626', '#15803d', '#ea580c', '#7c3aed']));
 assert.equal(JSON.stringify(B.BOARD_WIDTHS.map(w => w.value)), '[3,6,12]');
 assert.equal(B.PAGE_W / B.PAGE_H, 16 / 9, 'a fixed 16:9 page');
 const stroke = { tool: 'pen', color: '#1d4ed8', width: 4, points: [1, 2, 0.5, 3, 4, 0.7] };
 const good = JSON.stringify({ v: 2, page: 1, pages: [[stroke], [{ ...stroke, tool: 'eraser' }]] });
 assert.equal(JSON.stringify(B.parseSavedBoard(good)), good);
 assert.equal(B.parseSavedBoard(JSON.stringify({ v: 2, page: 9, pages: [[]] })).page, 0, 'a page out of range opens the first');
 for (const bad of [null, '', '{', '[]', JSON.stringify({ v: 1, page: 0, pages: [[stroke]] }), JSON.stringify({ v: 2, page: 0, pages: [] }),
  JSON.stringify({ v: 2, page: 0, pages: [[{ ...stroke, color: 'url(x)' }]] }), JSON.stringify({ v: 2, page: 0, pages: [[{ ...stroke, tool: 'laser' }]] }),
  JSON.stringify({ v: 2, page: 0, pages: [[{ ...stroke, points: [1, 2] }]] }), JSON.stringify({ v: 2, page: 0, pages: [[{ ...stroke, width: 1e9 }]] }),
  JSON.stringify({ v: 2, page: 0, pages: Array.from({ length: B.MAX_PAGES + 1 }, () => []) })]) assert.equal(B.parseSavedBoard(bad), null, String(bad).slice(0, 60));
});

test('Take attendance: joined students still not marked become Present; a mark (or a tap made meanwhile) is never changed', () => {
 const joined = new Set(['a', 'b', 'c', 'gone']);
 const saved = { a: 'not_marked', b: 'absent', c: 'not_marked', d: 'not_marked' };
 const now = { a: 'not_marked', b: 'absent', c: 'absent', d: 'not_marked' };
 assert.deepEqual(JSON.parse(JSON.stringify(attendance.joinedToMark(joined, saved, now))), { a: 'attended', b: 'absent', c: 'absent', d: 'not_marked' });
 assert.equal(attendance.joinedToMark(new Set(['b']), saved, now), null, 'nothing to change: nothing is saved');
 assert.equal(attendance.joinedToMark(new Set(), saved, now), null);
 const view = read('frontend/features/teacher-attendance/attendance-view.tsx');
 assert.match(view, /if \(next\) mark\(next\);/, 'the existing save queue does it, as the teacher');
 assert.match(view, /premarked\.current \|\| !s \|\| s\.cancelled \|\| s\.attendance_state === 'finalized' \|\| Date\.parse\(s\.starts_at\) > Date\.now\(\)/, 'once per visit, never on a finished, cancelled or future sheet');
 assert.doesNotMatch(view, /groupCall\('finalize'[^)]*joined/, 'never finishes the sheet');
});

test('middleware: the two API paths, /class/<uuid> and its /board pass, the pages with no-referrer and no-store; lookalikes do not', () => {
 class NextResponse { constructor(kind, status) { this.kind = kind; this.status = status; this.headers = new Map(); } static next() { return new NextResponse('next', 200); } static json(_, o) { return new NextResponse('json', o.status); } static redirect(u) { return new NextResponse('redirect:' + u.pathname, 307); } }
 const middleware = load('middleware.ts', {
  '@/shared/public-website': load('shared/public-website.ts', { zod: require('zod') }), '@/shared/website-routes': load('shared/website-routes.ts'),
  '@clerk/nextjs/server': { clerkMiddleware: () => () => assert.fail('the legacy handler must not run in Firebase staging'), createRouteMatcher: () => () => false },
  '@/shared/auth-config': { isFirebaseStaging: () => true }, 'next/server': { NextResponse },
 }).default;
 const run = path => middleware({ nextUrl: new URL('https://platform.example' + path), url: 'https://platform.example' + path }, {});
 const id = 'a0000000-0000-4000-8000-00000000000b';
 assert.equal(run('/api/live-class/open').kind, 'next');
 assert.equal(run('/api/live-class/joined').kind, 'next');
 for (const path of ['/class/' + id, `/class/${id}/board`]) {
  const page = run(path);
  assert.equal(page.kind, 'next', path); assert.equal(page.headers.get('Referrer-Policy'), 'no-referrer'); assert.equal(page.headers.get('Cache-Control'), 'private, no-store');
 }
 for (const p of ['/class', '/class/', '/class/not-a-uuid', `/class/${id}/`, `/class/${id}/x`, `/class/${id.toUpperCase()}`, `/class/${id}/board/`, `/class/${id}/boards`, `/class/${id}/board/x`, '/class/board', `/class/${id.toUpperCase()}/board`]) assert.equal(run(p).kind, 'redirect:/unavailable', p);
 for (const p of ['/api/live-class', '/api/live-class/start', '/api/live-class/open/x', '/api/livekit']) assert.equal(run(p).status, 503, p);
});

test('HTTP: both handlers answer 404 when live classes are off, check origin, size and sign-in, and never cache or pass on a referrer', () => {
 const http = read('server/http/live-class.ts');
 assert.match(http, /if \(!isFirebaseStaging\(\) \|\| !liveClassConfigured\(\)\) return reply\(\{ kind: 'off' \}, 404\);[\s\S]*if \(!validFirebaseOrigin\(request\)\) return reply\(\{ kind: 'denied' \}, 403\);[\s\S]*readBody\(request, liveClassOpenBody, 512\)/);
 assert.match(http, /sameOriginRead\(request\)/);
 assert.match(http, /'Cache-Control': 'private, no-store', 'Referrer-Policy': 'no-referrer'/);
 assert.match(http, /limits\(\)\.take\('open', viewer\.id\)/);
 const service = read('server/services/live-class.ts');
 assert.match(service, /getSupabaseServerClient\(\)/);
 const code = s => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
 assert.doesNotMatch(code(service), /service.?role|SUPABASE_SERVICE|admin/i, 'runs as the signed-in person');
 assert.match(service, /if \(row\.state === 'open' && room && displayName\)/, 'a token only for an open class');
 assert.equal(read('app/api/live-class/open/route.ts').trim(), "export { timedLiveClassOpenPOST as POST } from '@/server/http/timed';");
 assert.equal(read('app/api/live-class/joined/route.ts').trim(), "export { timedLiveClassJoinedGET as GET } from '@/server/http/timed';");
 const page = read('app/(dashboard)/(routes)/class/[sessionId]/page.tsx');
 assert.match(page, /if \(!uuid\.test\(sessionId\) \|\| !isFirebaseStaging\(\) \|\| !liveClassConfigured\(\)\) notFound\(\);/);
 assert.match(read('app/layout.tsx'), /data-live-class=\{firebase && liveClassConfigured\(\) \? 'on' : undefined\}/, 'the buttons follow one server-rendered flag');
});

test('the provider seam: only the provider knows Jitsi (the class page knows only the IFrame API name); no secret ever reaches the browser', () => {
 const files = [];
 const walk = d => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = d + '/' + e.name; if (e.isDirectory()) walk(p); else if (/\.(ts|tsx)$/.test(e.name)) files.push(p); } };
 for (const d of ['app', 'frontend', 'server', 'shared']) walk(d);
 const jitsi = files.filter(f => /jitsi/i.test(read(f))).sort();
 assert.deepEqual(jitsi, ['frontend/features/live-class/class-view.tsx', 'server/services/live-class-provider.ts']);
 assert.doesNotMatch(read('frontend/features/live-class/class-view.tsx'), /jitsi\.|meet\.|LIVE_CLASS_|secret/i);
 for (const f of files.filter(f => f.startsWith('frontend/') || f.startsWith('shared/'))) assert.doesNotMatch(read(f), /LIVE_CLASS_SECRET/, f);
});

test('migration: registered, private tables with RLS, definer functions behind invoker wrappers, current_app_user_id, the new type in both checks', () => {
 const sql = read(MIGRATION);
 assert.equal(manifest()['20261119120000_live_class.sql'], hashes('20261119120000_live_class.sql').lf, 'one manifest line with the LF hash');
 assert.match(read('.gitattributes'), /^supabase\/migrations\/20261119120000_live_class\.sql -text$/m);
 assert.doesNotMatch(sql, /\r/);
 assert.match(sql, /alter table private\.live_class_rooms enable row level security;\nalter table private\.live_class_joins enable row level security;\nrevoke all on private\.live_class_rooms,private\.live_class_joins from public,anon,authenticated;/);
 for (const f of ['live_class_open', 'live_class_joined']) {
  assert.match(sql, new RegExp(`create function private\\.${f}\\([^)]*\\) returns jsonb language plpgsql (stable )?security definer set search_path=''`));
  assert.match(sql, new RegExp(`create function public\\.${f}\\([^)]*\\) returns jsonb language sql (stable )?security invoker set search_path=''`));
  assert.match(sql, new RegExp(`revoke all on function public\\.${f}\\([^)]*\\) from public,anon;\\ngrant execute on function public\\.${f}\\([^)]*\\) to authenticated;`));
 }
 assert.match(sql, /revoke all on function private\.emit_class_started\(uuid\) from public,anon,authenticated;/);
 assert.doesNotMatch(sql.replace(/--.*$/gm, ''), /auth\.uid\(\)/);
 assert.equal((sql.match(/'support_reply','class_started'\)\);/g) || []).length, 2, 'both event_type checks');
 for (const f of ['live_class_open', 'live_class_joined', 'emit_class_started']) {
  const body = sql.slice(sql.indexOf(`create function private.${f}(`)).split('end $$;')[0];
  assert.ok(body.length > 200, f);
  assert.doesNotMatch(body, /session_attendance/, f + ' never writes (or reads) attendance');
 }
 assert.doesNotMatch(sql, /function (private|public)\.group_(command|view)\(/, 'the Groups functions are unchanged');
 assert.doesNotMatch(sql, /drop table|drop column|drop function/i);
 assert.match(sql, /'latestSeedVersion',9\)/); assert.match(sql, /update private\.demo_spaces set seed_version=9/);
 assert.match(read('scripts/exam-sql-local.cjs'), /'live-class'\]/, 'the SQL suite is registered');
});

test('locales: every new key is in English and Arabic, and the notification type has its label', () => {
 const en = read('frontend/locales/en.ts'), ar = read('frontend/locales/ar.ts');
 const keys = [...en.matchAll(/^ {2}"((?:lc|board)\.[a-z_.]+|notifications\.eventClassStarted)":/gm)].map(m => m[1]);
 assert.ok(keys.length >= 60);
 for (const k of read('frontend/features/live-class/board.tsx').matchAll(/'(board\.[a-z_.]+)'/g)) assert.ok(keys.includes(k[1]), k[1]);
 for (const k of keys) assert.match(ar, new RegExp(`^  "${k.replace(/\./g, '\\.')}": "[^"]*[\\u0600-\\u06FF][^"]*",$`, 'm'), k);
 const c = load('shared/contracts/communications.ts');
 assert.ok(c.notificationEvents.includes('class_started'));
 assert.equal(c.eventLabels.class_started, 'Your class has started');
 assert.match(en, /"notifications\.eventClassStarted": "Your class has started",/);
});
