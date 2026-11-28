#!/usr/bin/env node
// EduLabs' own build of Jitsi's web app: the pinned jitsi-meet source + the numbered patches in patches/, built with upstream's own
// production build (`make`: webpack + deploy), packed into ONE release tarball to overlay on /usr/share/jitsi-meet in the pinned web
// image (Dockerfile). Runs on a development PC (Node 24, npm, GNU make, git, GNU tar), never on the VPS. README.md explains everything.
//
//   node infra/jitsi/web-build/build.cjs                    fetch the pin, check + apply every patch, npm ci, make, pack the release
//   node infra/jitsi/web-build/build.cjs --zero-patches     the same with NO patches (the comparison with the upstream image)
//   node infra/jitsi/web-build/build.cjs --check-patches    fetch the pin and check every patch applies; builds nothing
//   node infra/jitsi/web-build/build.cjs stamp              print the stamp text of the current pin + patches
//   node infra/jitsi/web-build/build.cjs apply <repo> <patch>...   check, then apply, the patches in order to a git work tree
//
// Cache (never committed): $JITSI_WEB_BUILD_CACHE, default <repo>/.local/jitsi-web-build (in .gitignore).
'use strict';
const fs = require('fs'), path = require('path'), crypto = require('crypto'), { spawnSync } = require('child_process');

const HERE = __dirname;
const REPO = path.resolve(HERE, '../../..');
const CACHE = path.resolve(process.env.JITSI_WEB_BUILD_CACHE || path.join(REPO, '.local/jitsi-web-build'));
const STAMP_PREFIX = 'edulabs-web-build:';
const sha256 = data => crypto.createHash('sha256').update(data).digest('hex');

/** pin.env: KEY=value lines (no quotes, no shell), the same file jitsi.sh reads with grep. */
function readPin(file = path.join(HERE, 'pin.env')) {
  const pin = {};
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    const m = line.match(/^([A-Z0-9_]+)=(.*)$/);
    if (m) pin[m[1]] = m[2];
  }
  const need = { JITSI_MEET_GIT: /^https:\/\/github\.com\/jitsi\/jitsi-meet(\.git)?$/, JITSI_MEET_TAG: /^\S+$/, JITSI_MEET_COMMIT: /^[0-9a-f]{40}$/,
    LIB_JITSI_MEET_GIT: /^https:\/\/github\.com\/jitsi\/lib-jitsi-meet(\.git)?$/, LIB_JITSI_MEET_TAG: /^\S+$/, LIB_JITSI_MEET_VERSION: /^v\S+$/, LIB_JITSI_MEET_COMMIT: /^[0-9a-f]{40}$/,
    BASE_IMAGE: /^ghcr\.io\/jitsi\/web@sha256:[0-9a-f]{64}$/ };
  for (const [k, re] of Object.entries(need)) if (!re.test(pin[k] ?? '')) throw new Error(`pin.env: ${k} is missing or malformed (${pin[k] ?? 'unset'})`);
  return pin;
}

/** Every patch, in apply order: patches/jitsi-meet/*.patch and patches/lib-jitsi-meet/*.patch, each sorted by name (NNNN-...). */
function listPatches(dir = path.join(HERE, 'patches')) {
  const of = sub => { const d = path.join(dir, sub); return fs.existsSync(d) ? fs.readdirSync(d).filter(f => f.endsWith('.patch')).sort().map(f => `${sub}/${f}`) : []; };
  for (const sub of ['jitsi-meet', 'lib-jitsi-meet']) for (const p of of(sub)) if (!/^[a-z-]+\/\d{4}-[a-z0-9][a-z0-9.-]*\.patch$/.test(p)) throw new Error(`patch name must be NNNN-name.patch: ${p}`);
  return { 'jitsi-meet': of('jitsi-meet'), 'lib-jitsi-meet': of('lib-jitsi-meet') };
}

/**
 * The stamp: the pin and each patch's name and sha256, one per line (LF). Its sha256 is the stamp hash, which the built app carries
 * (patch 0001), the image carries as a label, and jitsi.sh computes from the repo's files the same way (`./jitsi.sh web-stamp`).
 */
function stampText(pin = readPin(), patches = listPatches(), patchDir = path.join(HERE, 'patches')) {
  const lines = ['edulabs-jitsi-web-build 1',
    `jitsi-meet ${pin.JITSI_MEET_GIT} ${pin.JITSI_MEET_TAG} ${pin.JITSI_MEET_COMMIT}`,
    `lib-jitsi-meet ${pin.LIB_JITSI_MEET_GIT} ${pin.LIB_JITSI_MEET_VERSION} ${pin.LIB_JITSI_MEET_COMMIT}`,
    `base-image ${pin.BASE_IMAGE}`];
  for (const p of [...patches['jitsi-meet'], ...patches['lib-jitsi-meet']].sort()) lines.push(`patch ${p} ${sha256(fs.readFileSync(path.join(patchDir, p)))}`);
  return lines.join('\n') + '\n';
}

function run(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, { encoding: 'utf8', stdio: opts.capture ? 'pipe' : 'inherit', maxBuffer: 1 << 28, ...opts });
  if (r.error) throw r.error;
  if (r.status !== 0 && !opts.allowFail) throw new Error(`${cmd} ${args.join(' ')} failed (exit ${r.status})${opts.capture ? '\n' + (r.stderr || '') : ''}`);
  return r;
}
const git = (cwd, args, opts = {}) => run('git', ['-C', cwd, ...args], { capture: true, ...opts });

/** The hunk of `patchFile` for `file` that starts at old line `line` (git apply names it in "patch failed: <file>:<line>"). */
function rejectedHunk(patchFile, file, line) {
  const text = fs.readFileSync(patchFile, 'utf8');
  const parts = text.split(/^(?=diff --git )/m).filter(p => p.startsWith('diff --git '));
  const part = parts.find(p => p.includes(`\n+++ b/${file}\n`) || p.includes(`\n--- a/${file}\n`));
  if (!part) return '';
  const hunks = part.split(/^(?=@@ )/m).slice(1);
  const hunk = hunks.find(h => new RegExp(`^@@ -${line}(,\\d+)? `).test(h)) ?? hunks[0];
  return hunk ? hunk.split(/\n(?=-- \n|diff --git )/)[0].trimEnd() : '';
}

/**
 * Check EVERY patch (in order, each on top of the ones before it, nothing written), then apply them all. The first patch that does not
 * apply stops everything: its name, git's reason and the rejected hunk are thrown, and the tree is left untouched.
 */
function checkAndApply(repo, patchFiles, log = console.log) {
  if (git(repo, ['status', '--porcelain', '--untracked-files=no']).stdout.trim()) throw new Error(`${repo} has local changes; refusing to patch it`);
  for (let i = 0; i < patchFiles.length; i++) {
    const r = git(repo, ['apply', '--check', '-v', ...patchFiles.slice(0, i + 1)], { allowFail: true });
    if (r.status !== 0) {
      const name = path.basename(patchFiles[i]);
      const reason = (r.stderr || '').split('\n').filter(l => /^error:|^\s/.test(l) && !/^Checking patch/.test(l)).join('\n').trim();
      const at = (r.stderr || '').match(/patch failed: (.+):(\d+)/);
      const hunk = at ? rejectedHunk(patchFiles[i], at[1], at[2]) : '';
      const err = new Error(`PATCH DOES NOT APPLY: ${name} (patch ${i + 1} of ${patchFiles.length}); nothing was applied.\n${reason}${hunk ? `\n--- the rejected hunk (${at[1]}:${at[2]}) ---\n${hunk}` : ''}\nRefresh this patch against the pinned source (infra/jitsi/web-build/README.md, "A patch no longer applies").`);
      err.patch = name; err.exitCode = 3;
      throw err;
    }
    log(`check ok: ${path.basename(patchFiles[i])}`);
  }
  if (patchFiles.length) git(repo, ['apply', '--whitespace=nowarn', ...patchFiles]);
  for (const p of patchFiles) log(`applied: ${path.basename(p)}`);
}

/** A clean checkout of exactly the pinned commit (the tag must still point at it). */
function checkout(dir, url, tag, commit) {
  if (!fs.existsSync(path.join(dir, '.git'))) { fs.mkdirSync(dir, { recursive: true }); git(dir, ['init', '-q']); git(dir, ['remote', 'add', 'origin', url]); }
  if (git(dir, ['cat-file', '-e', `${commit}^{commit}`], { allowFail: true }).status !== 0 || git(dir, ['rev-parse', '-q', '--verify', `refs/tags/${tag}`], { allowFail: true }).status !== 0)
    git(dir, ['fetch', '-q', '--depth', '1', 'origin', `+refs/tags/${tag}:refs/tags/${tag}`]);
  const tagged = git(dir, ['rev-parse', `refs/tags/${tag}^{commit}`]).stdout.trim();
  if (tagged !== commit) throw new Error(`the tag ${tag} of ${url} is ${tagged}, not the pinned ${commit}; refusing`);
  git(dir, ['checkout', '-q', '-f', '--detach', commit]);
  git(dir, ['clean', '-q', '-ffdx', '-e', 'node_modules']);
  const head = git(dir, ['rev-parse', 'HEAD']).stdout.trim();
  if (head !== commit) throw new Error(`${dir} is at ${head}, not the pinned ${commit}; refusing`);
}

/**
 * Upstream installs packages from release tarballs on github.com/jitsi (lib-jitsi-meet, strophe.js, ...) and from jitsi git repositories
 * pinned to a commit, which npm 12 refuses by default. Every such entry in the lockfile must be an https://github.com/jitsi/ release
 * tarball with a sha512 integrity (npm ci verifies it) or a github.com/jitsi git URL with a full commit; anything else stops the build.
 * Only then are --allow-remote=all / --allow-git=all passed.
 */
function remoteDeps(lock) {
  const out = [];
  for (const [name, p] of Object.entries(lock.packages || {})) {
    if (!p.resolved || p.resolved.startsWith('https://registry.npmjs.org/')) continue;
    // A git dependency on a jitsi repository, pinned to a full commit (React Native packages upstream's lockfile installs too).
    if (/^git\+ssh:\/\/git@github\.com\/jitsi\/[A-Za-z0-9._-]+\.git#[0-9a-f]{40}$/.test(p.resolved)) { out.push(`${name} ${p.resolved}`); continue; }
    if (!/^https:\/\/github\.com\/jitsi\/[A-Za-z0-9._-]+\/releases\/download\/[^\s?#]+\.tgz$/.test(p.resolved) || !/^sha512-/.test(p.integrity || ''))
      throw new Error(`the lockfile installs ${name} from ${p.resolved} (integrity ${p.integrity || 'none'}); only github.com/jitsi release tarballs with a sha512, or github.com/jitsi git commits, are allowed`);
    out.push(`${name} ${p.resolved}`);
  }
  return out;
}

/** npm ci, skipped when node_modules was installed from the same lockfile with the same Node (a marker in node_modules). */
function npmCi(dir, extra = '') {
  const lockText = fs.readFileSync(path.join(dir, 'package-lock.json'));
  const key = sha256(lockText + process.version + extra);
  const marker = path.join(dir, 'node_modules/.edulabs-npm-ci');
  if (fs.existsSync(marker) && fs.readFileSync(marker, 'utf8') === key) { console.log(`npm ci: up to date in ${dir}`); return; }
  const remote = remoteDeps(JSON.parse(lockText));
  for (const r of remote) console.log(`npm ci: allowed URL dependency ${r}`);
  const git = remote.some(r => / git\+ssh:/.test(r)), url = remote.some(r => !/ git\+ssh:/.test(r));
  run('npm', ['ci', '--no-audit', '--no-fund', ...(url ? ['--allow-remote=all'] : []), ...(git ? ['--allow-git=all'] : [])], { cwd: dir });
  fs.writeFileSync(marker, key);
}

/** Which files of the source tree the Debian package installs where (debian/jitsi-meet-web.install), for files a patch changes. */
function installedPath(file) {
  if (/^[^/]+\.html$/.test(file) || /^(static|sounds|fonts|images|lang)\//.test(file) || ['pwa-worker.js', 'manifest.json'].includes(file)) return file;
  if (file === 'resources/robots.txt') return 'robots.txt';
  if (file === 'interface_config.js') throw new Error('a patch changes interface_config.js, which the image moves to /defaults; not supported: use web/custom-interface_config.js');
  return null; // sources compiled into libs/ or css/all.css, or files the image does not use
}

function walk(dir, base = dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, base, out); else out.push(path.relative(base, p).split(path.sep).join('/'));
  }
  return out;
}

function build({ zeroPatches = false, checkOnly = false } = {}) {
  const pin = readPin();
  const patches = zeroPatches ? { 'jitsi-meet': [], 'lib-jitsi-meet': [] } : listPatches();
  const stamp = stampText(pin, patches), hash = sha256(stamp);
  console.log(`stamp ${hash}\n${stamp}`);
  fs.mkdirSync(CACHE, { recursive: true });
  const src = path.join(CACHE, 'jitsi-meet'), lib = path.join(CACHE, 'lib-jitsi-meet');
  checkout(src, pin.JITSI_MEET_GIT, pin.JITSI_MEET_TAG, pin.JITSI_MEET_COMMIT);
  const pkg = JSON.parse(fs.readFileSync(path.join(src, 'package.json'), 'utf8'));
  if (!String(pkg.dependencies?.['lib-jitsi-meet']).includes(`/download/${pin.LIB_JITSI_MEET_VERSION}/`))
    throw new Error(`jitsi-meet pins lib-jitsi-meet ${pkg.dependencies?.['lib-jitsi-meet']}, not ${pin.LIB_JITSI_MEET_VERSION} (pin.env)`);
  const P = rel => path.join(HERE, 'patches', rel);
  checkAndApply(src, patches['jitsi-meet'].map(P));
  if (patches['lib-jitsi-meet'].length) {
    checkout(lib, pin.LIB_JITSI_MEET_GIT, pin.LIB_JITSI_MEET_TAG, pin.LIB_JITSI_MEET_COMMIT);
    checkAndApply(lib, patches['lib-jitsi-meet'].map(P));
  }
  if (checkOnly) { console.log('OK: every patch applies to the pinned source'); return null; }

  npmCi(src);
  if (patches['lib-jitsi-meet'].length) {
    // The patched lib-jitsi-meet, built with its own `npm run build`, replaces the release tarball's dist/ in jitsi-meet's node_modules;
    // jitsi-meet's webpack and `make deploy` (libs/lib-jitsi-meet.*) then take it from there.
    npmCi(lib); run('npm', ['run', 'build'], { cwd: lib });
    const dist = path.join(src, 'node_modules/lib-jitsi-meet/dist');
    fs.rmSync(dist, { recursive: true, force: true }); fs.cpSync(path.join(lib, 'dist'), dist, { recursive: true });
    fs.rmSync(path.join(src, 'node_modules/.edulabs-npm-ci'), { force: true }); // the next build reinstalls the original first
  }
  run('make', ['all'], { cwd: src, env: { ...process.env, EDULABS_WEB_BUILD: STAMP_PREFIX + hash } });

  // What the release overlays: libs/ (webpack bundles, chunks, maps, lib-jitsi-meet, wasm, models: byte-identical to the image's for
  // an unpatched build), css/all.css ONLY when a patch changes the styles (css/; a local all.css differs from the packaged one even
  // unpatched, so otherwise the image keeps its own), plus any installed file a patch changed (none in 0001).
  const bundle = fs.readFileSync(path.join(src, 'libs/app.bundle.min.js'), 'utf8');
  const found = [...new Set(bundle.match(/edulabs-web-build:[0-9a-f]{64}/g) || [])];
  if (patches['jitsi-meet'].length && (found.length !== 1 || found[0] !== STAMP_PREFIX + hash))
    throw new Error(`the built app.bundle.min.js carries ${JSON.stringify(found)}, not ${STAMP_PREFIX + hash}: patch 0001 (the build stamp) is missing or broken`);
  if (!patches['jitsi-meet'].length && found.length) throw new Error('an unpatched build carries an EduLabs stamp');
  const out = path.join(CACHE, 'out'), rel = path.join(out, 'release');
  fs.rmSync(rel, { recursive: true, force: true });
  const app = path.join(rel, 'jitsi-meet'), meta = path.join(rel, 'edulabs');
  fs.mkdirSync(app, { recursive: true }); fs.mkdirSync(meta, { recursive: true });
  fs.cpSync(path.join(src, 'libs'), path.join(app, 'libs'), { recursive: true });
  const changed = git(src, ['diff', '--name-only', pin.JITSI_MEET_COMMIT]).stdout.split('\n').filter(Boolean);
  const css = changed.some(f => f.startsWith('css/'));
  if (css) { fs.mkdirSync(path.join(app, 'css')); fs.copyFileSync(path.join(src, 'css/all.css'), path.join(app, 'css/all.css')); }
  for (const f of changed) { const to = installedPath(f); if (to) { fs.mkdirSync(path.dirname(path.join(app, to)), { recursive: true }); fs.copyFileSync(path.join(src, f), path.join(app, to)); } }
  const files = walk(app);
  const manifest = files.map(f => { const b = fs.readFileSync(path.join(app, f)); return `${sha256(b)}  ${b.length}  ${f}`; }).join('\n') + '\n';
  fs.writeFileSync(path.join(meta, 'STAMP'), stamp);
  fs.writeFileSync(path.join(meta, 'STAMP.sha256'), hash + '\n');
  fs.writeFileSync(path.join(meta, 'MANIFEST'), manifest);
  // One reproducible tarball: sorted, root-owned, files 0644 / folders 0755, a fixed time (the pinned commit's), gzip without a name.
  const when = git(src, ['log', '-1', '--format=%ct', pin.JITSI_MEET_COMMIT]).stdout.trim();
  const name = `edulabs-jitsi-web-${zeroPatches ? 'zero-patches' : hash.slice(0, 12)}.tar.gz`, tgz = path.join(out, name);
  run('sh', ['-c', `find . -type d -exec chmod 0755 {} + && find . -type f -exec chmod 0644 {} + && tar --sort=name --owner=0 --group=0 --numeric-owner --mtime=@${when} -cf - jitsi-meet edulabs | gzip -9n > "$1"`, 'sh', tgz], { cwd: rel });
  const tsha = sha256(fs.readFileSync(tgz));
  fs.writeFileSync(tgz + '.sha256', `${tsha}  ${name}\n`);
  console.log(`\nrelease: ${tgz}\nsha256:  ${tsha}\nstamp:   ${hash}\nfiles:   ${files.length} (jitsi-meet/: libs/${css ? ', css/all.css' : ''}${changed.map(installedPath).filter(Boolean).map(f => ', ' + f).join('')}); edulabs/STAMP, STAMP.sha256, MANIFEST`);
  return { tgz, tsha, hash, files };
}

module.exports = { readPin, listPatches, stampText, checkAndApply, rejectedHunk, installedPath, remoteDeps, STAMP_PREFIX, sha256 };

if (require.main === module) {
  const args = process.argv.slice(2);
  try {
    if (args[0] === 'stamp') process.stdout.write(stampText());
    else if (args[0] === 'apply') {
      if (args.length < 2) throw new Error('usage: build.cjs apply <repo> <patch>...');
      checkAndApply(path.resolve(args[1]), args.slice(2).map(p => path.resolve(p)));
    } else build({ zeroPatches: args.includes('--zero-patches'), checkOnly: args.includes('--check-patches') });
  } catch (e) {
    console.error(`\nbuild.cjs: ${e.message}`);
    process.exit(e.exitCode || 1);
  }
}
