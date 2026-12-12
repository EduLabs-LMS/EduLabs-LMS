# EduLabs' Jitsi web build

EduLabs' changes to Jitsi's web app are **patch files on a pinned upstream**, built into **one release tarball** on a development PC and
laid over the pinned web image on the VPS (`Dockerfile`). A Jitsi update can never silently drop a patch:
- a patch that no longer applies stops the build (named, with the rejected hunk);
- a patched app that does not boot fails the slow browser test;
- an image whose stamp is not this folder's is refused by `./jitsi.sh check`;
- a browser that opened a class before gets a new build at once (below, "Browsers get a new build at once").

The owner's decision is in `docs/ai/DECISIONS.md`, "Jitsi web build and class quality". VPS steps are in
`docs/ai/ONLINE_CLASS_RUNBOOK.md`, section 17.

| File | What |
| --- | --- |
| `pin.env` | jitsi-meet git URL, tag **and** full commit; lib-jitsi-meet's tag, release and commit (as jitsi-meet's `package.json` pins it); the base image **by digest**. |
| `patches/jitsi-meet/NNNN-*.patch` | `git format-patch` files against the pinned jitsi-meet, applied in name order. |
| `patches/lib-jitsi-meet/NNNN-*.patch` | the same against the pinned lib-jitsi-meet (none yet; see below). |
| `build.cjs` | fetch, check, apply, `npm ci`, upstream's `make all`, pack the release with a manifest and a stamp. |
| `Dockerfile`, `.dockerignore` | `FROM` the pinned digest, `ADD` the release over `/usr/share/`, run `version-urls.sh` when the release has a patch, labels with the stamp. |
| `version-urls.sh` | puts the stamp into the `?v=` of the app's own pages (see below). |

## The pin and the stamp

The base image `ghcr.io/jitsi/web:stable-11248-3` contains the Debian package jitsi-meet-web **1.0.9442-1**. Upstream's Jenkins tags every
jitsi-meet-web build with its number in the jitsi-meet repository. The tag `9442` peels to the same commit, `f765042b…`, as
`stable/jitsi-meet_11248` (also `jitsi-meet_11248/11249/11250`). The zero-patch build confirmed it: `libs/app.bundle.min.js`,
`libs/lib-jitsi-meet.min.js` and `libs/external_api.min.js` are byte-identical to the image's files.

The **stamp** is a text: a format line, the jitsi-meet, lib-jitsi-meet and base-image pins, then `patch <dir>/<file> <sha256>` for every
patch. Its sha256 is the **stamp hash**, which three places carry:
- the built app (patch 0001: `window.EDULABS_WEB_BUILD` and `<meta name="edulabs-web-build">`, both `edulabs-web-build:<hash>`, set through
  webpack's DefinePlugin from `EDULABS_WEB_BUILD`);
- the release (`edulabs/STAMP`, `edulabs/STAMP.sha256`);
- the image label `org.edulabs.jitsi-web.stamp`.

`node build.cjs stamp` prints the text, and `../jitsi.sh web-stamp` computes the same hash from this folder.

## Browsers get a new build at once

The image's nginx (`meet.conf`) caches every `/libs/` and `/css/` URL that has `?v=` for a year, and upstream's pages load the app as
`libs/lib-jitsi-meet.min.js?v=9442`, `libs/app.bundle.min.js?v=9442` and `css/all.css?v=9442` (`?v=139` in `static/*.html`). Without a
change of version, a browser that opened a class before would keep upstream's (or an older EduLabs) app for a year. So when the release
lists a patch, the Dockerfile runs `version-urls.sh`, which turns every such `?v=<n>` in the image's `.html` files into
`?v=<n>-<first 12 of the stamp hash>`: each patch set gets its own URLs, and one-year caching stays right for each of them. A zero-patch
image keeps upstream's pages byte for byte. `./jitsi.sh check` refuses a patched image whose `index.html` lacks the stamped version (one
built by the older Dockerfile), and `./jitsi.sh health` fails when `/` does not load the bundle under the expected version.

Known limit: webpack's lazy chunks (`libs/chunks/<id>.min.js`) are loaded by the bundle without `?v=`; nginx sends them without a cache
lifetime, so browsers revalidate them, but their `Last-Modified` is the pinned commit's time for every build. Today no patch changes a
chunk (0001 changes `custom.js`, which is in the main bundle). A patch that changes a chunk (the re-skin may) must also version the chunk
URLs (webpack `chunkFilename`) in the same change.

## Build (development PC: Node ≥ 24, npm ≥ 11, git, GNU make and tar; no Docker)

```bash
node infra/jitsi/web-build/build.cjs                  # or: npm run test:jitsi-web-build  (build, then the Chromium test)
node infra/jitsi/web-build/build.cjs --check-patches  # only: does every patch still apply to the pin?
node infra/jitsi/web-build/build.cjs --zero-patches   # the same build without patches (the comparison with the upstream image)
```

1. Fetch exactly the pinned tag into the cache: `.local/jitsi-web-build/` (gitignored; `JITSI_WEB_BUILD_CACHE` moves it). The build refuses
   if the tag no longer points at the pinned commit, and builds the commit, not the tag.
2. `git apply --check` every patch in order, each on top of the previous ones, before anything is written. The first that fails stops the
   build (exit 3): its name, git's reason and the rejected hunk are printed, and the tree is untouched.
3. Apply them all, `npm ci`, and upstream's own production build, `make all` (webpack + deploy into `libs/`).
   - Upstream installs some packages from `github.com/jitsi` release tarballs and git commits, which npm 12 refuses by default. The build
     allows them only after checking that every such lockfile entry is a jitsi release tarball with a sha512 or a jitsi git URL at a full
     commit.
4. Check the stamp is in `libs/app.bundle.min.js` (absent in a zero-patch build), then pack
   `.local/jitsi-web-build/out/edulabs-jitsi-web-<hash12>.tar.gz` plus `.sha256`. The tarball is sorted, root:root, files 0644, folders
   0755, and dated at the pinned commit's time.

**What the release contains**, overlaid on the image's `/usr/share/jitsi-meet` (the package's install list:
`debian/jitsi-meet-web.install`):

- `jitsi-meet/libs/`: everything upstream's build deploys there (app, external_api, alwaysontop, documentpip and close3 bundles; the
  workers; 199 `chunks/`; source maps; lib-jitsi-meet; the olm, rnnoise, tflite and tfjs wasm; models; mediapipe; excalidraw fonts).
- `jitsi-meet/css/all.css`: **only when a patch changes `css/`**. A local `all.css` is not byte-identical to the packaged one even
  unpatched, so otherwise the image keeps its own.
- Any other installed file a patch changes (`*.html`, `static/`, `sounds/`, `fonts/`, `images/`, `lang/`, `pwa-worker.js`,
  `manifest.json`, `resources/robots.txt` → `robots.txt`). A patch to `interface_config.js` is refused: the image moves that file to
  `/defaults`, so use `../web/custom-interface_config.js`. Patch 0001 changes only compiled sources.
- `edulabs/STAMP`, `edulabs/STAMP.sha256` and `edulabs/MANIFEST` (`<sha256>  <size>  <path>` for every file under `jitsi-meet/`). These
  land in `/usr/share/edulabs/` in the image.

## Test

- Fast, in `npm run check`: `scripts/jitsi-web-build.test.cjs`.
  - A throwaway git repo proves a changed upstream stops the patch step, names the patch and exits non-zero.
  - The stamp lists every patch.
  - The pin is exact.
  - The Compose fallback is upstream's image.
  - `jitsi.sh` refuses a wrong image, including a patched one whose pages lack the stamped `?v=`.
  - `version-urls.sh` versions every app and style URL in every page, leaves other pages alone, runs twice harmlessly, and refuses a bad
    stamp or an upstream `index.html` that no longer loads the app with `?v=<number>`.
  - The refusals are checked under every POSIX shell found (`sh`, `dash`, `bash`), because the build container's `sh` is `dash`.
- Fast, in `scripts/live-class.test.cjs`: the class quality settings, and the health line.
- Slow, run by hand: `npm run test:jitsi-web-build` (`LMS_BROWSER_RUNTIME` as for `scripts/live-class-browser.cjs`). It serves the
  release the way the image would (upstream's installed files, the tarball over them, the repo's custom config on a stub of the generated
  `config.js`, nginx's SSI includes and room rewrite, no XMPP, no outside network). Chromium must then boot it on a desktop and a phone
  viewport: no uncaught error; lib-jitsi-meet loaded; the app mounted with the pre-join or conference screen; the app's own merged config
  has `disableTileView`, no single stream and the class audio/video settings; and the stamp equals the release's. The server caches
  versioned `/libs/` and `/css/` for a year like nginx, and the pages are versioned as the Dockerfile does it. A returning browser (one
  context, cache kept) is then shown build A and, on its second visit, build B: with upstream's `?v=` it keeps A (the problem, as a
  control); with the stamped `?v=` it runs B at once.

## Add a patch

```bash
cd .local/jitsi-web-build/jitsi-meet               # the pinned checkout (after one build); it has every patch applied
git worktree add ../edit HEAD && cd ../edit        # or commit the applied patches here first
# ... change files, commit with a conventional message, e.g. "feat(edulabs): ..." ...
git format-patch --zero-commit --no-signature --no-stat -o <repo>/infra/jitsi/web-build/patches/jitsi-meet \
  --start-number <next number> <the pinned commit or your previous patch>..HEAD
```

Keep each patch small and in files upstream rarely changes (`custom.js`, `custom.css` and new files are the safest). Patches are bytes
in the stamp: `.gitattributes` marks them `-text`, and you never edit one by hand without refreshing it the same way.

**lib-jitsi-meet patches:** put them in `patches/lib-jitsi-meet/`. The build then also checks out `LIB_JITSI_MEET_COMMIT` (the exact source
of the release jitsi-meet pins: `v2205.0.0+7d14f385` = tag `jitsi-meet_11248` = `7d14f385…`), checks and applies them, runs its
`npm ci` and `npm run build`, and replaces `node_modules/lib-jitsi-meet/dist` in jitsi-meet before `make`. The tarball's
`libs/lib-jitsi-meet.min.js` is then the patched one.

## A patch no longer applies

The build printed the patch's name and the rejected hunk. In a clean checkout of the new pin, apply the earlier patches, then apply this
one with `git am -3 <patch>` (or `git apply --reject` and fix the `.rej` by hand). Make the change again against the new code, commit,
and regenerate this one file with `git format-patch` under the **same number and name**. Build again. Never delete a failing patch to
get a green build without the owner's decision.

## Moving to a new upstream tag

The docker-jitsi-meet tag and the jitsi-meet tag **move together**, in one reviewed change (runbook section 13).

1. Find the new pair: docker-jitsi-meet `stable-N-x` ships jitsi-meet-web `1.0.B-1`. Upstream's Jenkins tag `B` and
   `stable/jitsi-meet_N` must peel to the same commit:
   `git ls-remote https://github.com/jitsi/jitsi-meet "refs/tags/B^{}" "refs/tags/stable/jitsi-meet_N^{}"`.
2. Update `pin.env` (jitsi-meet tag + commit + package; lib-jitsi-meet release/tag/commit from the new `package.json`; `BASE_IMAGE` digest
   and tag). Also update `PINNED` in `../jitsi.sh`, `JITSI_IMAGE_VERSION` in `../jitsi.env.example`, the `image:` fallback in
   `../compose.override.yml`, and the `FROM` and base label in `Dockerfile`.
3. `node build.cjs --zero-patches` and compare with the new image: `libs/app.bundle.min.js`, `libs/lib-jitsi-meet.min.js` and
   `libs/external_api.min.js` byte-identical. Then `node build.cjs`, refreshing any patch it names.
4. `npm run test:jitsi-web-build` and `npm run check`.
5. On the VPS (runbook section 13, then section 17): the new upstream tag, the new tarball, `docker build`, `JITSI_WEB_IMAGE` set to the new
   `localhost/edulabs-jitsi-web:<hash12>`, `./jitsi.sh check`, `up`, `health`.

## Roll back

Delete or comment out `JITSI_WEB_IMAGE` in `/etc/edulabs/jitsi.env`, then `./jitsi.sh check && ./jitsi.sh up && ./jitsi.sh health`. The
web container is upstream's pinned image again, exactly as before this folder existed. To go back to an earlier EduLabs build instead,
use that build's repo commit: its folder computes its own stamp, and `check` accepts only the matching image.
