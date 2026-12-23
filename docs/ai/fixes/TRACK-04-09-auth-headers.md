# Fix track 4 (code half) and 9: auth routes tidy, response headers, sample settings, build guard

Branch `claude/fix-04-09-auth-headers` (from `claude/helper-01` at `f19edc7`). Status: **done in the branch**. Nothing was applied to any
hosted project, merged or deployed. **No migration**: every change is server code, `next.config.js`, the sample settings files and one build
script.

Findings: **A9-03**, **A9-04**, **A9-06**, **A9-08** (group 9), and the code half of group 4: **A9-02** (the build guard and the sample
defaults), **A9-05**, **A9-07**. The audit's write-up: `docs/ai/audit/PART-9-server-routes.md`. **A9-01** (the Firebase console settings and App
Check) stays open: the console check is on the owner's review list (owner, 2026-12-13), and nothing here needs a console change.

Commits: `55fb28f` (A9-03, A9-08), `d9d10e9` (A9-04, A9-06), `7c77d4d` (A9-05), `beaa8b2` (A9-02, A9-07), `ac4fa6b` (tests).

## What changed

### A9-03: `provision` and `session` (`server/http/firebase/route.ts`)

- `provision` refuses an unverified e-mail with the same check and the same 403 text as `session` ("Verify your email and refresh your sign-in
  first."), before any Firebase Admin call. The role is not checked there: provisioning is what gives an account its role.
- Both are limited with the existing `createLimiter` (in memory, per server process, like the password-reset and live-class limiters; A9-10
  accepts that):

  | Bucket | Limit |
  | --- | --- |
  | `session`, per client address | 120 a minute |
  | `session`, per verified uid | 30 a minute |
  | `provision`, per client address | 60 a minute |
  | `provision`, per verified uid | 15 a minute |

  The address is checked before the token (so a loop does not cost a Firebase verification), the uid after. The address comes only from the
  header the operator names in `PASSWORD_RESET_CLIENT_IP_HEADER` (the same rule as the password reset); with none named, no address bucket
  is used at all, because one shared bucket could lock every teacher out. Over a limit: 429, "Too many sign-in attempts. Wait a minute and
  try again.", `Retry-After` in seconds, `Cache-Control: no-store`. `logout` is not limited. A person signing in, refreshing, or being
  provisioned makes a handful of calls an hour.

### A9-08: token checks (`server/services/firebase-auth.ts`)

- The dead `decoded.uid !== decoded.sub` comparison is deleted (the Admin SDK sets `uid` from `sub`).
- A token whose `iat` is more than 60 s ahead of the server's clock is refused (a token with no `iat` too; Firebase always sets it).
- `auth_time` is left to the database, which already refuses a token signed in before the person's last logout; a comment says so.
- `verifyIdToken(token, true)` (the revocation check) and every other identity check are unchanged; the foundation test pins the function as
  the baseline with exactly this change.

### A9-04: raw validation text

- `server/http/lessons.ts`: a Zod failure, bad JSON (`SyntaxError`) or a bad URI-encoded file name (`URIError`) answers 400 "Check the entered
  details." (the sentence the other routes use). The server logs the error kind and, for Zod, each issue's field path and code; never the
  request body or the issue's message (which can echo the input). `lessonFailure(...)` messages and service errors that carry a `status` reach
  the teacher exactly as before.
- **The same pattern elsewhere** (`server/http/*` searched for a raw `e.message` reaching the browser on a Zod or JSON error):
  - `server/http/homework.ts`: a Zod or JSON failure returned `e.message` as the 400 text. Fixed the same way.
  - `server/http/exam-runner.ts`: the same. Fixed the same way.
  - The others (`account`, `groups`, `communications`, `group-course-run`, `student-administration`, `academics`, `student-academics`,
    `website-editor`, `platform-admin-portals`, `personalization`, `learning-overview`, `teacher-*`, `course-content`, `lesson-editor`,
    `live-class`, `lesson-opened`, `exams-student`) already answer a fixed sentence for 400, or pass through only errors that carry a status.
    The legacy routes (`server/http/admin/*`, `courses/*`, `progress/*`, `upload/*`, `user/*`) are refused by middleware before their handler
    runs in Firebase mode, and are on the cleanup list (A9-13).

### A9-06: lesson upload memory (`server/http/lessons.ts`)

At most 3 `upload` actions run at once in a process. A fourth, while three run, gets 503 "Uploads are busy right now. Try again in a moment."
with `Retry-After: 10`. The slot is taken before the body is read and freed in `finally`, whatever happens. No streaming; the 50 MB limit is
unchanged.

### A9-05: response headers (`next.config.js`)

In `next.config.js`, not Caddy: staging builds from the Dockerfile behind a Cloudflare Tunnel and has no Caddy. For every page and route:

- `poweredByHeader: false` (no `x-powered-by`).
- `Strict-Transport-Security: max-age=15552000` (no `includeSubDomains`, no `preload`).
- `X-Frame-Options: SAMEORIGIN`, and `frame-ancestors 'self'` in the CSP.
- `X-Content-Type-Options: nosniff`.
- `Permissions-Policy: geolocation=(), payment=(), usb=(), serial=(), bluetooth=(), hid=(), midi=(), browsing-topics=()`. **camera,
  microphone, display-capture, fullscreen and autoplay are not named**: the live class's Jitsi iframe needs them.
- `Content-Security-Policy-Report-Only` (nothing is enforced; no report endpoint), built from what the code loads:

  | Directive | Sources | From |
  | --- | --- | --- |
  | `script-src` | `'self' 'unsafe-inline'`, `https://apis.google.com`, the Jitsi origin | Next's inline bootstrap; Firebase Auth's sign-in helper; `external_api.js` |
  | `style-src` | `'self' 'unsafe-inline'` | inline styles |
  | `img-src` | `'self' data: blob:`, the Supabase URL, `https://*.googleusercontent.com`, `https://images.unsplash.com` | Storage images; `providerPhoto`; the student home picture |
  | `media-src` | `'self' blob:`, the Supabase URL, `https:` | `lessonPlayback` accepts any https MP4/WebM |
  | `connect-src` | `'self'`, the Supabase URL, the Identity Toolkit, Secure Token and `www.googleapis.com` APIs, `https://apis.google.com`, the Jitsi origin | signed uploads; Firebase Auth |
  | `frame-src` | `'self'`, the Firebase auth domain, YouTube (and no-cookie), Vimeo, Google Drive, the Jitsi origin | Firebase's auth iframe; `lessonPlayback` and `shared/video-embed.ts`; the class |
  | `worker-src` | `'self' blob:` | the PDF worker, the push service worker |
  | others | `default-src 'self'`, `font-src 'self' data:`, `object-src 'none'`, `base-uri 'self'`, `form-action 'self'`, `frame-ancestors 'self'` | |

- **Build-time values.** Next evaluates `headers()` when it builds, so the Supabase URL and auth domain come from the build's
  `NEXT_PUBLIC_*` settings (the Dockerfile passes them), and the Jitsi origin from `LIVE_CLASS_PROVIDER` and `LIVE_CLASS_URL` **if they are set
  for the build** (the same rule as `liveClassConfig`). The Dockerfile does not pass them today, so the staging CSP names no Jitsi host until
  the owner's chat adds `LIVE_CLASS_PROVIDER` and `LIVE_CLASS_URL` as build arguments (they are not secrets). Because the CSP is report-only,
  that only adds console reports on the class page; nothing breaks.
- **Kept:** the `/email-assets` cache header; middleware's `Referrer-Policy` and `Cache-Control` rules.
- **The public website pages (`/t/...`).** Next keeps a header that the config set and drops a route's own value for the same name
  (`next/dist/server/send-response.js`). So the config sends no `X-Frame-Options` under `/t/` and never an enforced
  `Content-Security-Policy`: the page's own `X-Frame-Options: DENY` and strict CSP are the only ones, and the app's report-only CSP is a
  different header, so both apply. Shown in `scripts/auth-headers.test.cjs` and on the build below.

**Superseded 2026-12-23:** the CSP is now enforced and sent by `middleware.ts` (DECISIONS.md, "CSP enforced"). The source list above still holds.

### A9-07 and A9-02: sample settings and the build guard

- `.env.example`: placeholders (`YOUR_FIREBASE_...`) instead of a real project's Firebase settings; defaults `NEXT_PUBLIC_AUTH_BACKEND=
  firebase-staging` and `LMS_DATA_BACKEND=supabase-staging`; `SUPABASE_SERVICE_ROLE_KEY` and `PUSH_VAPID_PRIVATE_KEY` removed from the web app's
  section, with a line saying the web app must never have them.
- `infra/worker.env.example` names both (commented: in the container they come from the mounted files; the plain names are read only when the
  dispatcher runs by hand).
- **`infra/build-config.cjs` changed** (the server keeps a byte-identical copy: **the owner's chat must copy the new file to the server**). It
  refuses, with exit 1 and "Refusing the production build: NEXT_PUBLIC_AUTH_BACKEND must be firebase-staging (it is …)", any build whose
  `NEXT_PUBLIC_AUTH_BACKEND` is not `firebase-staging`. Only the production build runs it; local development and the tests are untouched.
- Unchanged: `Dockerfile`, `compose.yaml`, `infra/Caddyfile`.

**The CSP and the build (fix 1, 2026-12-13).** Next writes `headers()` into the build, so the CSP sees only the environment variables present
at build time. Staging's build gets `NEXT_PUBLIC_*` only; `LIVE_CLASS_URL` is set only when the app runs, so the Jitsi origin is missing from
staging's report-only CSP and the browser console reports the Jitsi script and frame. That is harmless while the CSP is report-only.

## Proofs

### `scripts/auth-headers.test.cjs` (13 checks, in `npm test`; static where possible, no git, no network)

The real route modules run in a sandbox with Firebase Admin and Supabase stubbed, and the real limiter.

- `provision` with an unverified token: 403 with session's text, no Admin call; verified: 200 and the claim provisioned.
- Per uid: the 16th `provision` and 31st `session` in a minute get 429 with `Retry-After`; a fresh uid is not affected. Per address (trusted
  header named): the 61st `provision` and the 121st `session`; a fresh address is not affected. No trusted header: no address bucket.
- `iat` 61 s ahead refused, 30 s ahead accepted, no `iat` refused; the dead comparison is gone.
- `lessons.ts`: a Zod error, bad JSON and a bad URI-encoded file name each answer the fixed 400 with no field names; the log has the kind and
  paths, never the body. A `lessonFailure` (403, 409, 413) passes unchanged; an unknown error is the generic 503. `homework.ts` and
  `exam-runner.ts` have the same rule.
- The fourth concurrent upload gets 503 with `Retry-After`; after one fails, its slot is used by the next; the 50 MB limit is unchanged.
- `next.config.js`, matched with Next's own header matcher: every header for `/`, `/sign-in`, a deep attendance path and an API route;
  report-only; `Permissions-Policy` leaves the five live-class features alone; the Jitsi origin in `frame-src`, `script-src` and `connect-src`
  when configured, none when malformed; `/email-assets` keeps its cache header; `/t/` gets no `X-Frame-Options` and no enforced CSP, and Next's
  precedence rule is read from `send-response.js`.
- `.env.example` has no `AIza` key, no real project id and no secret; the worker example has both names.
- `infra/build-config.cjs` run as a child process with a clean environment: exit 1 for unset, `clerk`, `firebase` and empty; exit 0 for
  `firebase-staging`.

### Other tests changed (fixtures or pins only)

- `scripts/firebase-auth.test.cjs`: the limiter stub; the synthetic token has an `iat`; the "UID spoofing" case became the future-`iat` case
  (the comparison it tested could never be true).
- `scripts/settings.test.cjs`: the limiter stub.
- `scripts/password-reset.test.cjs`: the cache header is still on `/email-assets` only (it pinned exactly one header rule).
- `scripts/deployment.test.cjs`: its build-config fixture names the Firebase build, so it still tests the key checks rather than the guard.
- `scripts/teacher-foundation.test.cjs`: a `track0409` table pins the seven changed baseline files by SHA-256; the token check is the baseline
  with only the A9-08 change.

### Results

- `npm run check`: 965 tests, 965 pass, 0 fail; boundaries, typecheck; lint 0 errors (3 old warnings).
- The no-git run (`git archive` of `5521953` to a temporary folder, no `.git`, `node_modules` linked, `npm test` with a PATH without git):
  965 tests, 962 pass, 0 fail, 3 skipped (each needs git and says so: the Jitsi patch step, the foundation byte check, the settings baseline).
- **The production build:** `EDULABS_STANDALONE=1 NEXT_PUBLIC_AUTH_BACKEND=firebase-staging LMS_DATA_BACKEND=supabase-staging npm run build`
  with synthetic public settings (`https://syntheticref.supabase.co`, `synthetic-project.firebaseapp.com`) and `LIVE_CLASS_PROVIDER=jitsi`,
  `LIVE_CLASS_URL=https://meet.example.test`: succeeded. The standalone server on loopback (`127.0.0.1:3917`), response headers:

`GET /sign-in` (200):

```
HTTP/1.1 200 OK
Strict-Transport-Security: max-age=15552000
X-Content-Type-Options: nosniff
Permissions-Policy: geolocation=(), payment=(), usb=(), serial=(), bluetooth=(), hid=(), midi=(), browsing-topics=()
Content-Security-Policy-Report-Only: default-src 'self'; script-src 'self' 'unsafe-inline' https://apis.google.com https://meet.example.test; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https://syntheticref.supabase.co https://*.googleusercontent.com https://images.unsplash.com; media-src 'self' blob: https://syntheticref.supabase.co https:; font-src 'self' data:; connect-src 'self' https://syntheticref.supabase.co https://identitytoolkit.googleapis.com https://securetoken.googleapis.com https://www.googleapis.com https://apis.google.com https://meet.example.test; frame-src 'self' https://synthetic-project.firebaseapp.com https://www.youtube-nocookie.com https://www.youtube.com https://player.vimeo.com https://drive.google.com https://meet.example.test; worker-src 'self' blob:; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'self'
X-Frame-Options: SAMEORIGIN
Vary: rsc, next-router-state-tree, next-router-prefetch, next-router-segment-prefetch, Accept-Encoding
Cache-Control: private, no-cache, no-store, max-age=0, must-revalidate
Content-Type: text/html; charset=utf-8
```

`POST /api/auth/firebase/session` with no Origin (403 from the origin check):

```
HTTP/1.1 403 Forbidden
Strict-Transport-Security: max-age=15552000
X-Content-Type-Options: nosniff
Permissions-Policy: geolocation=(), payment=(), usb=(), serial=(), bluetooth=(), hid=(), midi=(), browsing-topics=()
Content-Security-Policy-Report-Only: (as above)
X-Frame-Options: SAMEORIGIN
content-type: application/json
```

`GET /t/synthetic-site` (503: no database on loopback; the page's own headers survive):

```
HTTP/1.1 503 Service Unavailable
Strict-Transport-Security: max-age=15552000
X-Content-Type-Options: nosniff
Permissions-Policy: geolocation=(), payment=(), usb=(), serial=(), bluetooth=(), hid=(), midi=(), browsing-topics=()
Content-Security-Policy-Report-Only: (as above)
cache-control: no-store, max-age=0
content-security-policy: default-src 'none'; style-src 'self'; font-src 'self'; base-uri 'none'; frame-ancestors 'none'
referrer-policy: no-referrer
x-frame-options: DENY
x-robots-tag: noindex, nofollow
```

`GET /email-assets/edulabs-logo.png` (200, with `public/` copied in as the Dockerfile does): `Cache-Control: public, max-age=86400,
stale-while-revalidate=604800`. No response carried `x-powered-by`.

## What the owner's chat must check on staging

1. **Copy `infra/build-config.cjs`** to the server's copy (it changed; the guard is its first lines), then rebuild. Optionally add
   `LIVE_CLASS_PROVIDER` and `LIVE_CLASS_URL` as build arguments so the CSP names the Jitsi host (report-only; nothing breaks without it).
2. **Headers on a page response:** `curl -sI https://<staging>/sign-in` shows `Strict-Transport-Security: max-age=15552000`,
   `X-Frame-Options: SAMEORIGIN`, `X-Content-Type-Options: nosniff`, the `Permissions-Policy` above, `Content-Security-Policy-Report-Only`, and
   no `x-powered-by`. (Cloudflare may add or change headers; record what it shows.)
3. **429 after the limit:** with a signed-in test teacher, more than 30 `session` calls in a minute (for example a script re-posting the same
   ID token) get 429 with `Retry-After`; a normal sign-in right after the minute works. If `PASSWORD_RESET_CLIENT_IP_HEADER` is set on
   staging, the per-address limit applies too.
4. **403 for an unverified `provision`:** a fresh e-mail account that has not clicked its verification link gets 403 "Verify your email and
   refresh your sign-in first." from `/api/auth/firebase/provision`; after verifying, sign-in works as before.
5. **The live class still gets camera and microphone:** start a class as a teacher and join as a student; camera, microphone and screen
   sharing work inside the class, and the browser console shows no blocked-permission error (report-only CSP messages are expected and harmless).

## Later

- **Before the CSP is ever enforced,** the Jitsi origin must reach the build (a build argument, or a fixed host); otherwise the enforced CSP
  blocks the live class.
- **Fix 1 (2026-12-13):** staging's test run failed one check because `scripts/auth-headers.test.cjs` read
  `node_modules/next/dist/server/send-response.js` by a path relative to the current folder; staging runs `npm test` in
  `/app/validation-src` with the packages in `/app/node_modules`. The test now uses `require.resolve`, and a guard in the same file refuses
  any `scripts/*.test.cjs` that passes a `node_modules/` path to `fs.readFileSync`, `fs.existsSync` or a `read(...)` helper.
