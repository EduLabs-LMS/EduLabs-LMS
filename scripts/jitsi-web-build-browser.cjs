// EduLabs' Jitsi web build in Chromium (slow; NOT in `npm run check`; `npm run test:jitsi-web-build` builds first, then runs this).
// Serves what the web image would serve: upstream's installed files from the pinned checkout (debian/jitsi-meet-web.install), with the
// RELEASE TARBALL extracted over them exactly as the Dockerfile copies it; /config.js = a stub of the image's generated settings
// (system-config.js + settings-config.js, only what EduLabs builds on) + the repo's infra/jitsi/web/custom-config.js; /interface_config.js
// = upstream's + the repo's custom-interface_config.js; nginx's SSI includes and room rewrite; a closed XMPP endpoint (no server, no
// network: every non-loopback request is aborted). Synthetic, loopback only.
//
// "Booted" means, on a desktop and a phone viewport: no uncaught error or unhandled rejection on the page; lib-jitsi-meet loaded
// (JitsiMeetJS.version); the app mounted (APP.store with a features/base/app app, React content in #react); the room's pre-join or
// conference screen rendered; and the app's own merged config (redux features/base/config) has disableTileView true, single stream off
// and the class audio/video quality settings. The build stamp (patch 0001) is window.EDULABS_WEB_BUILD and <meta name="edulabs-web-build">
// and must equal edulabs/STAMP.sha256 of the tarball; an unpatched (--zero-patches) tarball must carry no stamp.
//
//   node scripts/jitsi-web-build-browser.cjs [release.tar.gz]     default: the newest .tar.gz in .local/jitsi-web-build/out
// Needs LMS_BROWSER_RUNTIME (Playwright) like scripts/live-class-browser.cjs; LMS_CHROMIUM_EXECUTABLE optional.
'use strict';
const fs = require('fs'), path = require('path'), http = require('http'), os = require('os'), assert = require('node:assert/strict'), { spawnSync } = require('child_process');
const { qualityProblems, EXPECTED, OPUS_MAX_AVERAGE_BITRATE } = require('./lib/jitsi-web-quality.cjs');
const browserRuntime = process.env.LMS_BROWSER_RUNTIME;
if (!browserRuntime) throw Error('Set LMS_BROWSER_RUNTIME to existing Playwright tooling (see scripts/live-class-browser.cjs)');
const { chromium } = require(path.join(browserRuntime, 'playwright'));
const REPO = path.resolve(__dirname, '..');
const CACHE = path.resolve(process.env.JITSI_WEB_BUILD_CACHE || path.join(REPO, '.local/jitsi-web-build'));
const SRC = path.join(CACHE, 'jitsi-meet'), OUT = path.join(CACHE, 'out');
const tgz = process.argv[2] ? path.resolve(process.argv[2])
  : fs.readdirSync(OUT).filter(f => f.endsWith('.tar.gz')).map(f => path.join(OUT, f)).sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs)[0];
if (!tgz || !fs.existsSync(tgz)) throw Error('No release tarball: run node infra/jitsi/web-build/build.cjs first');
const shots = path.join(CACHE, 'browser'); fs.mkdirSync(shots, { recursive: true });

// ---- /usr/share/jitsi-meet as the image has it: upstream's installed files, then the release over them (the Dockerfile's COPY).
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'edulabs-jitsi-web-'));
const www = path.join(root, 'jitsi-meet');
fs.mkdirSync(www);
for (const f of fs.readdirSync(SRC)) if (f.endsWith('.html') || ['pwa-worker.js', 'manifest.json'].includes(f)) fs.copyFileSync(path.join(SRC, f), path.join(www, f));
for (const d of ['libs', 'static', 'sounds', 'fonts', 'images', 'lang']) fs.cpSync(path.join(SRC, d), path.join(www, d), { recursive: true });
fs.mkdirSync(path.join(www, 'css')); fs.copyFileSync(path.join(SRC, 'css/all.css'), path.join(www, 'css/all.css'));
fs.copyFileSync(path.join(SRC, 'resources/robots.txt'), path.join(www, 'robots.txt'));
const x = spawnSync('tar', ['-xzf', tgz, '-C', root], { encoding: 'utf8' });
assert.equal(x.status, 0, x.stderr);
const stampHash = fs.readFileSync(path.join(root, 'edulabs/STAMP.sha256'), 'utf8').trim();
const patched = /^patch /m.test(fs.readFileSync(path.join(root, 'edulabs/STAMP'), 'utf8'));
for (const line of fs.readFileSync(path.join(root, 'edulabs/MANIFEST'), 'utf8').trim().split('\n')) {
  const [sha, size, f] = line.split(/ {2}/);
  const b = fs.readFileSync(path.join(www, f));
  assert.equal(b.length, Number(size), f); assert.equal(require('crypto').createHash('sha256').update(b).digest('hex'), sha, f);
}

// ---- the generated /config.js: the parts of the image's system-config.js + settings-config.js (stable-11248-3, with the VPS's
// settings: no AUDIO_QUALITY_OPUS_BITRATE, no VIDEOQUALITY_BITRATE_*) that custom-config.js builds on, then custom-config.js itself.
const port0 = 0;
const baseConfig = host => `// Jitsi Meet configuration.
var config = {};
config.hosts = {};
config.hosts.domain = 'meet.jitsi';
config.hosts.muc = 'muc.meet.jitsi';
config.bosh = 'http://${host}/http-bind';
config.websocket = 'ws://${host}/xmpp-websocket';
config.bridgeChannel = { preferSctp: true };
config.audioQuality = {
    enableAdvancedAudioSettings: false,
    stereo: false
};
config.enableOpusRed = false;
config.videoQuality = {};
config.videoQuality.av1 = {};
config.videoQuality.av1.maxBitratesVideo = {};
config.videoQuality.h264 = {};
config.videoQuality.h264.maxBitratesVideo = {};
config.videoQuality.vp8 = {};
config.videoQuality.vp8.maxBitratesVideo = {};
config.videoQuality.vp9 = {};
config.videoQuality.vp9.maxBitratesVideo = {};
config.prejoinConfig = { enabled: true };
config.toolbarButtons = [ 'microphone','camera','chat','raisehand','participants-pane','fullscreen','settings','hangup' ];
`;
const customConfig = fs.readFileSync(path.join(REPO, 'infra/jitsi/web/custom-config.js'), 'utf8');
const interfaceConfig = fs.readFileSync(path.join(SRC, 'interface_config.js'), 'utf8') + fs.readFileSync(path.join(REPO, 'infra/jitsi/web/custom-interface_config.js'), 'utf8');

// ---- nginx (meet.conf): SSI includes in .html, /config.js and /interface_config.js, rooms rewritten to index.html, the BOSH/websocket
// locations closed (no XMPP server here).
const types = { '.html': 'text/html', '.js': 'application/javascript', '.css': 'text/css', '.json': 'application/json', '.wasm': 'application/wasm', '.svg': 'image/svg+xml', '.png': 'image/png', '.mp3': 'audio/mpeg', '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf' };
let host = '';
const ssi = (html, depth = 0) => html
  .replace(/<!--#\s*include virtual="([^"]+)"\s*-->/g, (_, v) => {
    if (depth > 3) return '';
    if (v === '/config.js') return baseConfig(host) + customConfig;
    if (v === '/interface_config.js') return interfaceConfig;
    const f = path.join(www, v.replace(/^\//, ''));
    return fs.existsSync(f) ? ssi(fs.readFileSync(f, 'utf8'), depth + 1) : '';
  })
  .replace(/<!--#\s*echo var="[^"]*" default="([^"]*)"\s*-->/g, '$1');
const server = http.createServer((req, res) => {
  const p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  const send = (status, body, type) => { res.writeHead(status, { 'content-type': type || 'text/plain', 'cache-control': 'no-store' }); res.end(body); };
  if (p === '/config.js') return send(200, baseConfig(host) + customConfig, types['.js']);
  if (p === '/interface_config.js') return send(200, interfaceConfig, types['.js']);
  if (p.startsWith('/http-bind') || p.startsWith('/xmpp-websocket')) return send(503, 'no XMPP server in this test');
  let f = path.join(www, p);
  if (!f.startsWith(www)) return send(403, 'no');
  if (/^\/[^/?&:'"]+$/.test(p) && !fs.existsSync(f)) f = path.join(www, 'index.html'); // the room rewrite
  if (p === '/') f = path.join(www, 'index.html');
  if (!fs.existsSync(f) || fs.statSync(f).isDirectory()) return send(404, 'not found');
  const ext = path.extname(f);
  if (ext === '.html') return send(200, ssi(fs.readFileSync(f, 'utf8')), types[ext]);
  send(200, fs.readFileSync(f), types[ext] || 'application/octet-stream');
});

(async () => {
  await new Promise(r => server.listen(port0, '127.0.0.1', r));
  host = `127.0.0.1:${server.address().port}`;
  const browser = await chromium.launch({ headless: true, executablePath: process.env.LMS_CHROMIUM_EXECUTABLE || undefined,
    args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] });
  const results = [];
  try {
    for (const [name, opts] of [['desktop', { viewport: { width: 1366, height: 800 } }],
      ['phone', { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2,
        userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36' }]]) {
      const context = await browser.newContext({ ...opts, permissions: ['camera', 'microphone'] });
      const page = await context.newPage();
      const uncaught = [], outside = [];
      page.on('pageerror', e => uncaught.push(String(e && e.stack || e)));
      await page.route('**/*', route => {
        const u = new URL(route.request().url());
        if (u.host === host || u.protocol === 'data:' || u.protocol === 'blob:') return route.continue();
        outside.push(u.origin + u.pathname); return route.abort();
      });
      await page.goto(`http://${host}/edulabsbuildtest`, { waitUntil: 'load' });
      await page.waitForFunction(() => window.APP?.store && document.querySelector('#react')?.children.length > 0, null, { timeout: 60000 });
      await page.waitForSelector('.premeeting-screen, #videospace, #largeVideoContainer', { timeout: 60000 });
      await page.waitForTimeout(3000); // late errors (lazy chunks, workers)
      const got = await page.evaluate(() => {
        const s = window.APP.store.getState(), c = s['features/base/config'];
        return { app: !!s['features/base/app']?.app, lib: window.JitsiMeetJS?.version || null, stamp: window.EDULABS_WEB_BUILD ?? null,
          meta: document.querySelector('meta[name="edulabs-web-build"]')?.content ?? null,
          raw: { disableTileView: window.config.disableTileView, disableSimulcast: window.config.disableSimulcast },
          config: { disableTileView: c.disableTileView, disableSimulcast: c.disableSimulcast, enableOpusRed: c.enableOpusRed,
            audioQuality: c.audioQuality, videoQuality: c.videoQuality } };
      });
      await page.screenshot({ path: path.join(shots, `${name}.png`) });
      const prefix = 'edulabs-web-build:' + stampHash;
      assert.deepEqual(uncaught, [], `${name}: uncaught errors`);
      assert.ok(got.app, `${name}: the app mounted`); assert.ok(got.lib, `${name}: lib-jitsi-meet loaded`);
      assert.equal(got.raw.disableTileView, true); assert.equal(got.config.disableTileView, true, `${name}: the app's config has disableTileView`);
      assert.notEqual(got.raw.disableSimulcast, true); assert.notEqual(got.config.disableSimulcast, true, `${name}: single stream off`);
      assert.deepEqual(qualityProblems(got.config), [], `${name}: class audio/video quality in the app's config`);
      assert.equal(got.config.audioQuality.opusMaxAverageBitrate, OPUS_MAX_AVERAGE_BITRATE); assert.equal(got.config.audioQuality.stereo, false);
      for (const c of Object.keys(EXPECTED)) assert.deepEqual(got.config.videoQuality[c].maxBitratesVideo, EXPECTED[c], `${name}: ${c}`);
      if (patched) { assert.equal(got.stamp, prefix, `${name}: window.EDULABS_WEB_BUILD`); assert.equal(got.meta, prefix, `${name}: <meta name="edulabs-web-build">`); }
      else { assert.equal(got.stamp, null, `${name}: an unpatched build has no stamp`); assert.equal(got.meta, null); }
      results.push(`${name}: booted (lib-jitsi-meet ${got.lib}); stamp ${got.stamp ?? 'none (upstream)'}; disableTileView true; disableSimulcast ${got.config.disableSimulcast}; enableOpusRed ${got.config.enableOpusRed}; opus ${got.config.audioQuality.opusMaxAverageBitrate}; high vp8/vp9/av1 ${['vp8', 'vp9', 'av1'].map(c => got.config.videoQuality[c].maxBitratesVideo.high).join('/')}${outside.length ? `; blocked ${new Set(outside).size} outside request(s)` : ''}`);
      await context.close();
    }
  } finally { await browser.close(); server.close(); fs.rmSync(root, { recursive: true, force: true }); }
  console.log(`jitsi web build in Chromium: ${path.basename(tgz)} (stamp ${patched ? stampHash : 'none'})\n${results.join('\n')}\nscreenshots: ${shots}\nOK`);
})().catch(e => { console.error(e); server.close(); fs.rmSync(root, { recursive: true, force: true }); process.exit(1); });
