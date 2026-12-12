// EduLabs' Jitsi web build (infra/jitsi/web-build), the fast part: the patch step refuses an upstream it no longer fits, the stamp
// covers every patch, the pin is exact, the Compose fallback is upstream's image exactly, and jitsi.sh refuses a web image that is not
// the one built here from this folder. The real build + Chromium boot is the slow `npm run test:jitsi-web-build` (not in check).
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('fs'), os = require('os'), path = require('path');
const crypto = require('crypto'), { spawnSync } = require('child_process');
const wb = require('../infra/jitsi/web-build/build.cjs');
const read = f => fs.readFileSync(f, 'utf8');
const BUILD = 'infra/jitsi/web-build/build.cjs';
const posix = process.platform === 'win32' && 'needs a POSIX shell and git';
// The staging server runs the tests in a container built from the repository's files, with no git binary and no .git directory.
const hasGit = spawnSync('git', ['rev-parse', '--is-inside-work-tree'], { encoding: 'utf8' }).stdout?.trim() === 'true';
const NO_GIT = 'requires git (not in the staging test container)';

function gitRepo(dir, files) {
  const git = (...a) => { const r = spawnSync('git', ['-C', dir, ...a], { encoding: 'utf8' }); assert.equal(r.status, 0, r.stderr); return r.stdout; };
  fs.mkdirSync(dir, { recursive: true });
  git('init', '-q'); git('config', 'user.email', 'test@example.invalid'); git('config', 'user.name', 'test'); git('config', 'core.autocrlf', 'false');
  const commit = (fsMap, msg) => { for (const [f, t] of Object.entries(fsMap)) fs.writeFileSync(path.join(dir, f), t); git('add', '-A'); git('commit', '-q', '-m', msg); };
  commit(files, 'upstream');
  return { git, commit };
}

test('the patch step: every patch is checked first; the first that does not fit stops everything, named, with the rejected hunk, exit non-zero', { skip: posix || (!hasGit && NO_GIT) }, () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'jitsi-patches-'));
  try {
    const lines = n => Array.from({ length: n }, (_, i) => `line ${i + 1}`).join('\n') + '\n';
    const files = { 'app.js': lines(30), 'webpack.config.js': lines(10) };
    // The patches, made with git format-patch exactly as README.md says.
    const work = path.join(root, 'work'), { git, commit } = gitRepo(work, files);
    const base = git('rev-parse', 'HEAD').trim();
    commit({ 'app.js': files['app.js'].replace('line 20\n', 'line 20\nedulabs stamp\n') }, 'first');
    commit({ 'webpack.config.js': files['webpack.config.js'].replace('line 5\n', 'line 5 edulabs\n') }, 'second');
    const pdir = path.join(root, 'patches');
    git('format-patch', '-q', '--zero-commit', '--no-signature', '-o', pdir, base);
    const patches = fs.readdirSync(pdir).sort().map(f => path.join(pdir, f));
    assert.deepEqual(patches.map(p => path.basename(p)), ['0001-first.patch', '0002-second.patch']);
    const apply = repo => spawnSync(process.execPath, [BUILD, 'apply', repo, ...patches], { encoding: 'utf8' });

    // The pinned upstream: both apply, in order.
    const ok = path.join(root, 'ok'); gitRepo(ok, files);
    const r1 = apply(ok);
    assert.equal(r1.status, 0, r1.stderr);
    assert.match(r1.stdout, /check ok: 0001-first\.patch\ncheck ok: 0002-second\.patch\napplied: 0001-first\.patch\napplied: 0002-second\.patch/);
    assert.ok(read(path.join(ok, 'app.js')).includes('line 20\nedulabs stamp\nline 21'));

    // A new upstream where the SECOND patch's context changed: refused before anything is written, the patch named, its hunk shown.
    const moved = path.join(root, 'moved'); gitRepo(moved, { ...files, 'webpack.config.js': files['webpack.config.js'].replace('line 5\n', 'line five (upstream changed it)\n') });
    const r2 = apply(moved);
    assert.equal(r2.status, 3, r2.stdout + r2.stderr);
    assert.match(r2.stderr, /PATCH DOES NOT APPLY: 0002-second\.patch \(patch 2 of 2\); nothing was applied\./);
    assert.match(r2.stderr, /error: patch failed: webpack\.config\.js:\d+/);
    assert.match(r2.stderr, /--- the rejected hunk \(webpack\.config\.js:\d+\) ---\n@@ -\d+,\d+ \+\d+,\d+ @@[^\n]*\n(.*\n)*-line 5\n\+line 5 edulabs\n/);
    assert.match(r2.stderr, /Refresh this patch against the pinned source/);
    assert.equal(read(path.join(moved, 'app.js')), files['app.js'], 'the first patch, which fits, was NOT applied either');
    const status = spawnSync('git', ['-C', moved, 'status', '--porcelain'], { encoding: 'utf8' }).stdout;
    assert.equal(status, '', 'the tree is untouched');

    // A file the patch changes is gone upstream: the same refusal.
    const gone = path.join(root, 'gone'); gitRepo(gone, { 'webpack.config.js': files['webpack.config.js'] });
    const r3 = apply(gone);
    assert.equal(r3.status, 3); assert.match(r3.stderr, /PATCH DOES NOT APPLY: 0001-first\.patch \(patch 1 of 2\)/); assert.match(r3.stderr, /app\.js/);

    // A tree with local changes is never patched.
    fs.appendFileSync(path.join(ok, 'app.js'), 'local\n');
    const r4 = spawnSync(process.execPath, [BUILD, 'apply', ok], { encoding: 'utf8' });
    assert.notEqual(r4.status, 0); assert.match(r4.stderr, /has local changes; refusing to patch it/);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('the stamp lists every patch file (name and sha256), the patches are numbered git format-patch files, and jitsi.sh computes the same stamp', () => {
  const dir = 'infra/jitsi/web-build/patches';
  const all = fs.readdirSync(dir, { withFileTypes: true });
  assert.deepEqual(all.filter(e => !e.isDirectory()).map(e => e.name), [], 'only patches/jitsi-meet/ and patches/lib-jitsi-meet/');
  assert.deepEqual(all.map(e => e.name).filter(n => !['jitsi-meet', 'lib-jitsi-meet'].includes(n)), []);
  const files = all.flatMap(d => fs.readdirSync(path.join(dir, d.name)).map(f => `${d.name}/${f}`));
  const stamp = wb.stampText();
  for (const f of files) {
    assert.match(f, /^(jitsi-meet|lib-jitsi-meet)\/\d{4}-[a-z0-9][a-z0-9.-]*\.patch$/, f);
    const sha = crypto.createHash('sha256').update(fs.readFileSync(path.join(dir, f))).digest('hex');
    assert.ok(stamp.includes(`\npatch ${f} ${sha}\n`), `${f} is in the stamp`);
    const text = read(path.join(dir, f));
    assert.match(text, /^From 0{40} Mon Sep 17 00:00:00 2001\nFrom: .+\nDate: .+\nSubject: \[PATCH\] /, `${f} is a git format-patch file (--zero-commit)`);
    assert.doesNotMatch(text, /\r/, `${f}: LF only`);
  }
  assert.equal((stamp.match(/^patch /gm) || []).length, files.length);
  const numbers = files.filter(f => f.startsWith('jitsi-meet/')).map(f => Number(path.basename(f).slice(0, 4)));
  assert.deepEqual(numbers, numbers.map((_, i) => i + 1), 'jitsi-meet patches are numbered 0001, 0002, ... without gaps');
  assert.ok(files.includes('jitsi-meet/0001-feat-edulabs-build-stamp.patch'), 'patch 0001 is the build stamp');
  const p1 = read(path.join(dir, 'jitsi-meet/0001-feat-edulabs-build-stamp.patch'));
  assert.deepEqual([...p1.matchAll(/^diff --git a\/(\S+)/gm)].map(m => m[1]), ['custom.js', 'webpack.config.js'], '0001 touches only custom.js and the DefinePlugin');
  assert.match(read('.gitattributes'), /^infra\/jitsi\/web-build\/patches\/\*\* -text$/m, 'patch bytes never change on checkout');
  if (process.platform !== 'win32') {
    const sh = spawnSync('bash', ['infra/jitsi/jitsi.sh', 'web-stamp'], { encoding: 'utf8' });
    assert.equal(sh.status, 0, sh.stderr);
    assert.equal(sh.stdout.trim(), crypto.createHash('sha256').update(stamp).digest('hex'), 'jitsi.sh web-stamp = build.cjs');
  }
});

test('the pin: jitsi-meet and lib-jitsi-meet by tag AND full commit, the base image by digest, the same everywhere', () => {
  const pin = wb.readPin();
  assert.match(pin.JITSI_MEET_COMMIT, /^[0-9a-f]{40}$/); assert.match(pin.LIB_JITSI_MEET_COMMIT, /^[0-9a-f]{40}$/);
  assert.match(pin.BASE_IMAGE, /^ghcr\.io\/jitsi\/web@sha256:[0-9a-f]{64}$/);
  assert.equal(pin.JITSI_MEET_TAG, 'stable/jitsi-meet_11248'); assert.equal(pin.JITSI_MEET_COMMIT, 'f765042bf280cbd7dcd4a9bbdb63b09e9e4d3259');
  assert.equal(pin.BASE_IMAGE, 'ghcr.io/jitsi/web@sha256:f2b3f749deb9b9d6d5b96cba50dc67f9c23a218af4fa13c63a7f17812ce4e147');
  assert.ok(pin.LIB_JITSI_MEET_VERSION.endsWith('+' + pin.LIB_JITSI_MEET_COMMIT.slice(0, 8)), 'the lib release names its commit');
  // The web image tag matches the rest of the Compose project (docker-jitsi-meet and jitsi-meet move together).
  assert.equal(pin.BASE_IMAGE_TAG, read('infra/jitsi/jitsi.sh').match(/^PINNED=(\S+)$/m)[1]);
  assert.match(read('infra/jitsi/jitsi.env.example'), new RegExp(`^JITSI_IMAGE_VERSION=${pin.BASE_IMAGE_TAG}$`, 'm'));
  assert.ok(pin.JITSI_MEET_TAG.endsWith('_' + pin.BASE_IMAGE_TAG.split('-')[1]), 'jitsi-meet stable/jitsi-meet_N = the image stable-N-x');
  const docker = read('infra/jitsi/web-build/Dockerfile');
  assert.deepEqual(docker.match(/^FROM .*$/gm), [`FROM ${pin.BASE_IMAGE}`], 'FROM the pinned digest, and only that');
  assert.ok(docker.includes(`org.edulabs.jitsi-web.base="${pin.BASE_IMAGE}"`));
  assert.match(docker, /^LABEL org\.edulabs\.jitsi-web\.stamp="\$\{EDULABS_WEB_STAMP\}"/m);
  assert.doesNotMatch(docker, /^(ENTRYPOINT|CMD|VOLUME)\b/m, "upstream's entrypoint and volumes are inherited untouched");
  // The one step that runs is the ?v= rewrite (version-urls.sh, JITSI-PATCHES-FIX-2), as root; the image then runs as upstream's s6.
  assert.deepEqual(docker.match(/^(USER|RUN)\b.*$/gm), ["USER root", "RUN set -eu; stamp=$(cut -c1-12 /usr/share/edulabs/STAMP.sha256); \\", "USER s6"]);
  // A malformed pin is refused.
  const bad = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'pin-')), 'pin.env');
  fs.writeFileSync(bad, read('infra/jitsi/web-build/pin.env').replace(/^JITSI_MEET_COMMIT=.*$/m, 'JITSI_MEET_COMMIT=f765042'));
  assert.throws(() => wb.readPin(bad), /JITSI_MEET_COMMIT is missing or malformed/);
  // The build refuses a tag that no longer points at the pinned commit (and checks out the commit itself, not the tag).
  const src = read(BUILD);
  assert.ok(src.includes("if (tagged !== commit) throw new Error(`the tag ${tag} of ${url} is ${tagged}, not the pinned ${commit}; refusing`);"));
  assert.ok(src.includes("git(dir, ['checkout', '-q', '-f', '--detach', commit]);"));
  // Only jitsi's own release tarballs (with a sha512) and jitsi git commits may be installed from a URL.
  assert.deepEqual(wb.remoteDeps({ packages: { '': {}, 'node_modules/a': { resolved: 'https://registry.npmjs.org/a/-/a-1.tgz' },
    'node_modules/lib-jitsi-meet': { resolved: 'https://github.com/jitsi/lib-jitsi-meet/releases/download/v2205.0.0+7d14f385/lib-jitsi-meet.tgz', integrity: 'sha512-x' },
    'node_modules/s': { resolved: `git+ssh://git@github.com/jitsi/react-native-sound.git#${'b'.repeat(40)}` } } }).length, 2);
  assert.throws(() => wb.remoteDeps({ packages: { 'node_modules/x': { resolved: 'https://example.com/x.tgz', integrity: 'sha512-x' } } }), /only github\.com\/jitsi/);
  assert.throws(() => wb.remoteDeps({ packages: { 'node_modules/x': { resolved: 'https://github.com/jitsi/x/releases/download/1/x.tgz' } } }), /integrity none/);
});

// Compose interpolation: ${VAR:-default} with nested defaults (the Compose spec), enough to evaluate the web image line.
function interpolate(text, env) {
  let out = '', i = 0;
  while (i < text.length) {
    if (text.startsWith('${', i)) {
      let depth = 0, j = i;
      for (; j < text.length; j++) { if (text.startsWith('${', j)) { depth++; j++; } else if (text[j] === '}' && --depth === 0) break; }
      const body = text.slice(i + 2, j), m = body.match(/^([A-Z0-9_]+)(?::-([\s\S]*))?$/);
      assert.ok(m, body);
      out += env[m[1]] ? env[m[1]] : m[2] !== undefined ? interpolate(m[2], env) : '';
      i = j + 1;
    } else out += text[i++];
  }
  return out;
}

test("Compose: JITSI_WEB_IMAGE unset = upstream's web image exactly; set = EduLabs' local image", () => {
  const compose = read('infra/jitsi/compose.override.yml');
  const web = compose.slice(compose.indexOf('\n  web:\n'), compose.indexOf('\n  prosody:\n'));
  const images = web.split('\n').filter(l => /^\s+image:/.test(l));
  assert.deepEqual(images, ['    image: ${JITSI_WEB_IMAGE:-${JITSI_IMAGE_REPO:-ghcr.io/jitsi}/web:${JITSI_IMAGE_VERSION:-stable-11248-3}}']);
  const expr = images[0].replace(/^\s+image: /, '');
  // Upstream's own line (docker-jitsi-meet stable-11248-3 docker-compose.yml) is the fallback, character for character.
  assert.ok(expr.includes(':-${JITSI_IMAGE_REPO:-ghcr.io/jitsi}/web:${JITSI_IMAGE_VERSION:-stable-11248-3}}'));
  assert.equal(interpolate(expr, {}), 'ghcr.io/jitsi/web:stable-11248-3');
  assert.equal(interpolate(expr, { JITSI_IMAGE_VERSION: 'stable-11248-3' }), 'ghcr.io/jitsi/web:stable-11248-3', 'the VPS today');
  assert.equal(interpolate(expr, { JITSI_WEB_IMAGE: '', JITSI_IMAGE_VERSION: 'stable-11248-3' }), 'ghcr.io/jitsi/web:stable-11248-3', 'set but empty = unset');
  assert.equal(interpolate(expr, { JITSI_WEB_IMAGE: 'localhost/edulabs-jitsi-web:401539655f3a', JITSI_IMAGE_VERSION: 'stable-11248-3' }), 'localhost/edulabs-jitsi-web:401539655f3a');
  const other = compose.slice(compose.indexOf('\n  prosody:\n'));
  assert.doesNotMatch(other, /JITSI_WEB_IMAGE/, 'only the web service can change');
  const env = read('infra/jitsi/jitsi.env.example');
  assert.match(env, /^#JITSI_WEB_IMAGE=localhost\/edulabs-jitsi-web:[0-9a-f]{12}$/m, 'unset (commented) in the example');
  assert.doesNotMatch(env, /^JITSI_WEB_IMAGE=/m);
});

// jitsi.sh's own web_image_ok (extracted from the script, run with a stub docker): the refusals of ./jitsi.sh check / up.
test('jitsi.sh check refuses a web image that is not built here, has another name, or carries another stamp; unset is upstream', { skip: posix }, () => {
  const sh = read('infra/jitsi/jitsi.sh');
  const fn = name => { const m = sh.match(new RegExp(`^${name}\\(\\) \\{.*\\}$`, 'm')) || sh.match(new RegExp(`^${name}\\(\\) \\{\\n[\\s\\S]*?^\\}$`, 'm')); assert.ok(m, name); return m[0]; };
  assert.match(sh, /^  check\) preflight; web_image_ok; /m); assert.match(sh, /^  up\) preflight; web_image_ok; /m);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jitsi-web-image-')), bin = path.join(dir, 'bin');
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, 'docker'), `#!/bin/sh
# image inspect [--format F] IMG: present only if IMG is $HAVE; the label is $LABEL
# run --rm --entrypoint grep IMG -Eq PATTERN index.html: the image's page has the stamped ?v= only when $URLS is 1
if [ "$1" = run ]; then [ "$5" = "$HAVE" ] && [ "$URLS" = 1 ] && case "$7" in *"-$(printf %s "$LABEL" | cut -c1-12)"*) true ;; *) false ;; esac; exit $?; fi
img=""; for a in "$@"; do img=$a; done
[ "$1 $2" = "image inspect" ] || exit 9
[ "$img" = "$HAVE" ] || { echo "Error: No such image: $img" >&2; exit 1; }
case " $* " in *" --format "*) printf '%s\\n' "$LABEL" ;; *) echo '[{}]' ;; esac
`, { mode: 0o755 });
  const script = path.join(dir, 'f.sh');
  fs.writeFileSync(script, ['set -euo pipefail', `HERE=${JSON.stringify(path.resolve('infra/jitsi'))}`, `ENV_FILE=${JSON.stringify(path.join(dir, 'jitsi.env'))}`,
    fn('die'), fn('envget'), fn('web_stamp_text'), fn('web_stamp'), fn('web_image_ok'), 'web_image_ok'].join('\n'));
  const stamp = crypto.createHash('sha256').update(wb.stampText()).digest('hex'), name = `localhost/edulabs-jitsi-web:${stamp.slice(0, 12)}`;
  const run = (envText, have = '', label = '', urls = '1') => { fs.writeFileSync(path.join(dir, 'jitsi.env'), envText);
    return spawnSync('bash', [script], { encoding: 'utf8', env: { ...process.env, PATH: bin + path.delimiter + process.env.PATH, HAVE: have, LABEL: label, URLS: urls } }); };
  try {
    const up = run('JITSI_IMAGE_VERSION=stable-11248-3\n');
    assert.equal(up.status, 0, up.stderr); assert.equal(up.stdout, 'web image: upstream (JITSI_WEB_IMAGE unset)\n');
    assert.equal(run('JITSI_WEB_IMAGE=\n').status, 0, 'empty = unset');
    const good = run(`JITSI_WEB_IMAGE=${name}\n`, name, stamp);
    assert.equal(good.status, 0, good.stderr); assert.equal(good.stdout, `web image: ${name} (EduLabs web build ${stamp})\n`);
    // The right stamp, but the image's page still loads the app under upstream's ?v= (built by the Dockerfile before version-urls.sh):
    // browsers would keep their year-cached copy, so check refuses it.
    const oldUrls = run(`JITSI_WEB_IMAGE=${name}\n`, name, stamp, '0');
    assert.equal(oldUrls.status, 1); assert.match(oldUrls.stderr, new RegExp(`index\\.html does not load app\\.bundle\\.min\\.js\\?v=<n>-${stamp.slice(0, 12)} .*rebuild it`));
    const missing = run(`JITSI_WEB_IMAGE=${name}\n`);
    assert.equal(missing.status, 1); assert.match(missing.stderr, new RegExp(`^jitsi\\.sh: ${name} is not built on this host \\(web-build/README\\.md; it is never pulled\\)\\. Unset JITSI_WEB_IMAGE to serve upstream\\n$`));
    const stale = run(`JITSI_WEB_IMAGE=${name}\n`, name, 'b'.repeat(64));
    assert.equal(stale.status, 1); assert.match(stale.stderr, new RegExp(`carries the web build stamp '${'b'.repeat(64)}', not this folder's ${stamp}`));
    const unlabelled = run(`JITSI_WEB_IMAGE=${name}\n`, name, '');
    assert.equal(unlabelled.status, 1); assert.match(unlabelled.stderr, /carries the web build stamp 'none'/);
    for (const other of ['edulabs/jitsi-web:' + stamp.slice(0, 12), 'ghcr.io/jitsi/web:stable-11248-3', 'localhost/edulabs-jitsi-web:000000000000']) {
      const r = run(`JITSI_WEB_IMAGE=${other}\n`, other, stamp);
      assert.equal(r.status, 1, other); assert.match(r.stderr, new RegExp(`this folder's web build is ${name}`), other);
    }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  // The image users check and pull use the same setting; pull never asks a registry for the local image.
  assert.ok(sh.includes('if [ "$svc" = web ] && [ -n "$(envget JITSI_WEB_IMAGE || true)" ]; then img=$(envget JITSI_WEB_IMAGE); fi'));
  assert.ok(sh.includes('compose pull $(compose config --services | grep -vx web)'));
  // Nothing in this track loosened the meet host: the token, Referrer-Policy and query-log checks are all still in health.
  for (const line of ["'^frame-ancestors(", 'referrer-policy: no-referrer', 'a query string WAS logged', '[ "$(envget ENABLE_GUESTS)" = "0" ] && [ "$(envget AUTH_TYPE)" = "jwt" ] || die "token auth must be on and guests off"'])
    assert.ok(sh.includes(line), line);
});

test('the build never runs on the VPS and never commits upstream: cache and output ignored, the release layout and its manifest', () => {
  const ignore = read('.gitignore');
  assert.match(ignore, /^\/\.local\/$/m, 'the default cache (.local/jitsi-web-build: checkout, node_modules, out/) is ignored');
  assert.match(ignore, /^\/infra\/jitsi\/web-build\/\*\.tar\.gz$/m);
  // Only this part needs git (the tracked files); without it (the staging test container) the rest still runs.
  const tracked = hasGit ? spawnSync('git', ['ls-files', 'infra/jitsi/web-build'], { encoding: 'utf8' }).stdout.split('\n').filter(Boolean) : [];
  if (hasGit) assert.ok(tracked.length > 0, 'git lists the folder');
  for (const f of tracked) assert.match(f, /^infra\/jitsi\/web-build\/(README\.md|build\.cjs|pin\.env|Dockerfile|\.dockerignore|version-urls\.sh|patches\/(jitsi-meet|lib-jitsi-meet)\/\d{4}-[^/]+\.patch)$/, f);
  assert.deepEqual(read('infra/jitsi/web-build/.dockerignore').split('\n').filter(l => l && !l.startsWith('#')), ['*', '!Dockerfile', '!version-urls.sh', '!edulabs-jitsi-web-*.tar.gz']);
  const src = read(BUILD);
  assert.ok(src.includes("tar --sort=name --owner=0 --group=0 --numeric-owner --mtime=@${when} -cf - jitsi-meet edulabs | gzip -9n"), 'root-owned, sorted, fixed time');
  assert.ok(src.includes('find . -type d -exec chmod 0755 {} + && find . -type f -exec chmod 0644 {} +'), 'readable by s6, writable only by root');
  assert.equal(wb.installedPath('static/x.html'), 'static/x.html'); assert.equal(wb.installedPath('resources/robots.txt'), 'robots.txt');
  assert.equal(wb.installedPath('react/features/x.ts'), null); assert.throws(() => wb.installedPath('interface_config.js'), /custom-interface_config/);
  // The slow test is its own script, never part of check.
  const pkg = JSON.parse(read('package.json'));
  assert.match(pkg.scripts['test:jitsi-web-build'], /build\.cjs && node scripts\/jitsi-web-build-browser\.cjs$/);
  assert.doesNotMatch(pkg.scripts.check, /jitsi-web-build/); assert.doesNotMatch(pkg.scripts['test:files'], /jitsi-web-build-browser/);
});

// JITSI-PATCHES-FIX-2 (2026-12-12): the image's nginx caches every /libs/ and /css/ URL with ?v= for a year, and the pages load the app
// under upstream's ?v=, so a browser that opened a class before would never fetch a patched build. version-urls.sh (run by the
// Dockerfile only when the release carries a patch) puts the stamp into those versions.
test('version-urls.sh: every page loads the app and its styles under a version that carries the stamp; zero patches keep upstream', { skip: posix }, () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'jitsi-urls-')), app = path.join(root, 'jitsi-meet');
  const sh = path.resolve('infra/jitsi/web-build/version-urls.sh');
  // The versioned lines of the pinned image's own pages (stable-11248-3: index.html ?v=9442, static/*.html ?v=139), plus pages that
  // must not change: title.html's images (not built by us) and a page with no versioned URL.
  const index = ['<link rel="stylesheet" href="css/all.css?v=9442">', '        var criticalFiles = [', '            "lib-jitsi-meet.min.js",',
    '            "app.bundle.min.js",', '            "all.css?v=9442"', '        ];', '    <script src="libs/lib-jitsi-meet.min.js?v=9442"></script>',
    '    <script src="libs/app.bundle.min.js?v=9442"></script>', ''].join('\n');
  const prejoin = '<script src="libs/lib-jitsi-meet.min.js?v=139"></script>\n<script src="libs/app.bundle.min.js?v=139"></script>\n';
  const title = '<link rel="icon" href="images/favicon.svg?v=1">\n', close = '<p>closed</p>\n';
  const write = () => { fs.rmSync(app, { recursive: true, force: true }); fs.mkdirSync(path.join(app, 'static'), { recursive: true });
    fs.writeFileSync(path.join(app, 'index.html'), index); fs.writeFileSync(path.join(app, 'static/prejoin.html'), prejoin);
    fs.writeFileSync(path.join(app, 'title.html'), title); fs.writeFileSync(path.join(app, 'static/close.html'), close); };
  const run = (stamp, dir = app, shell = 'sh') => spawnSync(shell, [sh, dir, stamp], { encoding: 'utf8' });
  // The refusals must exit 1 under every POSIX shell: the build container's sh is dash, where a failed ${N:?} exits 2 (bash: 1). Every
  // shell found runs them; dash and bash are run when they are on PATH, and their absence never skips the test.
  const shells = ['sh', ...['dash', 'bash'].filter(s => spawnSync('sh', ['-c', 'command -v "$1"', 'sh', s]).status === 0)];
  try {
    write();
    const a = run('401539655f3a');
    assert.equal(a.status, 0, a.stderr);
    assert.equal(a.stdout, 'versioned: index.html\nversioned: static/prejoin.html\n');
    const idx = read(path.join(app, 'index.html'));
    assert.equal(idx, index.replaceAll('?v=9442"', '?v=9442-401539655f3a"'), 'all four index.html versions, criticalFiles included, nothing else');
    assert.equal(read(path.join(app, 'static/prejoin.html')), prejoin.replaceAll('?v=139"', '?v=139-401539655f3a"'));
    assert.equal(read(path.join(app, 'title.html')), title, 'images are not ours: untouched'); assert.equal(read(path.join(app, 'static/close.html')), close);
    // Twice changes nothing; another patch set gets other URLs (from upstream's pages, as every image build starts from them).
    const again = run('401539655f3a');
    assert.equal(again.status, 0, again.stderr); assert.equal(again.stdout, ''); assert.equal(read(path.join(app, 'index.html')), idx);
    write();
    assert.equal(run('0123456789ab').status, 0);
    assert.match(read(path.join(app, 'index.html')), /app\.bundle\.min\.js\?v=9442-0123456789ab"/);
    assert.notEqual(read(path.join(app, 'index.html')), idx, 'a new stamp is a new URL');
    // Refusals, under every shell: a bad or missing stamp, a missing or empty root, and an upstream index.html that no longer loads the
    // app with ?v=<number>.
    for (const shell of shells) {
      write();
      for (const bad of ['', 'XYZ', '401539655f3', '401539655f3ab']) assert.equal(run(bad, app, shell).status, 1, `${shell}: stamp '${bad}'`);
      assert.equal(spawnSync(shell, [sh, app], { encoding: 'utf8' }).status, 1, `${shell}: no stamp`);
      for (const args of [[], ['']]) { const r = spawnSync(shell, [sh, ...args], { encoding: 'utf8' }); assert.equal(r.status, 1, `${shell}: root ${JSON.stringify(args)}`); assert.match(r.stderr, /^usage: version-urls\.sh <app root> <stamp12>$/m, `${shell}: usage`); }
      assert.equal(read(path.join(app, 'index.html')), index, `${shell}: a refused run writes nothing`);
      fs.writeFileSync(path.join(app, 'index.html'), '<script src="libs/app.bundle.min.js"></script>\n');
      const changed = run('401539655f3a', app, shell);
      assert.equal(changed.status, 1, `${shell}: upstream changed`); assert.match(changed.stderr, /loads none of .* upstream changed it/, shell);
    }
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
  // The Dockerfile runs it only when the release lists a patch, with the stamp from the release, as root, then runs as upstream's user.
  const docker = read('infra/jitsi/web-build/Dockerfile');
  assert.match(docker, /^COPY version-urls\.sh \/usr\/local\/sbin\/edulabs-version-urls$/m);
  assert.match(docker, /stamp=\$\(cut -c1-12 \/usr\/share\/edulabs\/STAMP\.sha256\)/);
  assert.match(docker, /if grep -q '\^patch ' \/usr\/share\/edulabs\/STAMP; then sh \/usr\/local\/sbin\/edulabs-version-urls \/usr\/share\/jitsi-meet "\$stamp";/);
  assert.ok(docker.indexOf('ADD ${RELEASE}') < docker.indexOf('RUN '), 'after the release is in place');
  assert.deepEqual(docker.match(/^USER .*$/gm), ['USER root', 'USER s6'], 'the image runs as s6 (upstream) again');
});
