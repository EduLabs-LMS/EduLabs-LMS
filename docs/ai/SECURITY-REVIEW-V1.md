# V1 security review of the whole branch chain

Branch `claude/security-v1`, cut from `claude/speed-pages-v1` (`9225e9e`, 2026-12-19). Scope: everything the chain adds over `main`. Read-only except for the
fixes listed below. **Nothing ran against any hosted database, Supabase project, Firebase console, Cloudflare or VPS.** Database evidence comes from a disposable
local PostgreSQL 17 built from the 78 migrations (the catalog read through a throwaway clone), and from the code and the existing test suites. Nothing was pushed or applied.

The earlier backend audit (`docs/ai/audit/`, `docs/ai/fixes/`, `FIX_LIST.md`) was **not redone**: its fixed items were taken as fixed and only spot-checked where this review
touched the same code. This review is about what that audit did not look at: the catalog as a whole, the dependency tree, headers, and the server routes as a set.

## Result in one table

| Severity | Found | Fixed here | Left (listed) |
| --- | --- | --- | --- |
| Critical | 0 | 0 | 0 |
| High | 1 | 1 (H-1) | 0 |
| Medium | 5 | 1 (M-1) | 4 (M-2 to M-5; M-4 and M-5 are operator steps) |
| Low | 5 | 3 (L-1; L-3 and the form half of L-4, on `claude/cleanup-v1`) | 2 (L-2, L-5), plus the Quill advisory in L-4, which stays |

No critical or high finding was found in the application code or the database. The one High is a dependency (the Next.js version we pin). Authorization is where the
architecture says it is: every server call carries the caller's own token, no service-role key is anywhere under `server/`, `app/`, `frontend/` or `shared/`, and
PostgreSQL decides.

## What was checked, and what came out clean

Database, from the live catalog of all 78 migrations (queries in this review's working notes; each is a one-line `pg_catalog` query):

- **SECURITY DEFINER functions** (every one in `public` and `private`): 0 without a `search_path`, 0 with a non-empty `search_path`, 0 owned by a role other than `postgres`, 0 in `public` (the `public` ones are invoker wrappers).
- **Who can execute what:** 0 functions executable by `anon` or by `PUBLIC`. 14 are executable by `service_role` only (the worker, and the website functions that V1 keeps off). 143 are executable by signed-in users; the 24 `private` definers among them that never name `current_app_user_id()` all gate through a helper (`can_view_*`, `can_edit_course`, `can_support_offering`, `my_supported_offerings`); read one by one.
- **Tables:** 0 without row level security in `public` or `private`. 0 grants to `anon`. 0 INSERT, UPDATE, DELETE or TRUNCATE grants to `authenticated`. 0 SELECT grants on any `private` table. 0 policies with `using (true)`. 0 policies for `anon` or `public`. 0 uses of `auth.uid()` anywhere (functions and policies). 14 restrictive `trusted_identity` policies back up the helpers.
- **Dynamic SQL in a definer reachable by signed-in users:** one function, `private.edit_learning_content`; every `format()` takes its identifiers from an internal mapping through `%I`, and the call is gated by `can_edit_course` first.
- **Storage:** 6 buckets, all private, each with a size limit and an allow-list of types (no SVG, no HTML). 14 object policies; each binds the path to the caller through `current_app_user_id()` (directly or inside `account_avatar_access`, `exam_storage`, `homework_storage`, `can_upload_media`, `can_view_media`); the course-media insert also requires `owner_id` to equal the token's `sub`.
- **Cross-space isolation, measured:** as an owner, an assistant and a second-space owner (each a member of one space only), a count of rows in every table that has an `organization_id` and belongs to another space: 0 in all 14.
- **Invitation acceptance** (`private.accept_teacher_invitation`): signed in, verified email, active Firebase identity, email equal to the invited one, token compared by its hash, row locked, status and expiry checked, audited.

Server and app:

- **Every API route** (65 route files): each is a one-line adapter to a handler; every state-changing handler checks the origin (`validFirebaseOrigin` or `sameOriginRead`) and a signed-in viewer; the platform-admin routes go through `adminAccess` (origin, then `getPlatformAdminAccess`, then no query string). The legacy exam runner answers 410, the website and stage selector 404, anything else outside the allow-list in `middleware.ts` 503.
- **Session:** `__Host-` HttpOnly, `Secure`, `SameSite=Strict` cookie holding a real ID token (not a session cookie); verified with the Admin SDK with the revocation check on every request, then project, issuer, subject, expiry and a 60 s `iat` skew (`server/services/firebase-auth.ts:13`); the database re-checks `email_verified` and `auth_time` against the person's last logout. Logout revokes in the database first, then in Firebase.
- **Body handling:** every JSON route reads through a size-bounded reader and a strict Zod schema, except the two in L-1 (fixed).
- **Redirects:** the post-sign-in target is an allow-list of exactly `/access` and `/join/<43 chars>` (`shared/contracts/student-administration.ts:19`); the media routes redirect only to a URL the database signed.
- **HTML sinks:** four `dangerouslySetInnerHTML`, all inline bootstrap scripts built from constants or from `JSON.stringify` with `<` escaped.
- **Server actions:** none (`'use server'` appears nowhere).
- **Password reset, sign-in limits, live class:** the reset link is built from `APP_ORIGIN`, never a request header (`shared/password-reset.ts`); the client address is taken only from the one header the operator names, and `deploy-check.sh` refuses a deploy without `cf-connecting-ip`; the live-class token is HS256 with a secret of at least 64 characters, expires with the class (3 hours at most), carries a name and a moderator flag and no id.
- **Worker** (`scripts/notification-dispatch.cjs`): refuses to start without an explicit project id and a matching `https://<id>.supabase.co` URL, never logs the key, bounds every call; the containers run as 10001:10001 with a pinned base image digest; Caddy removes `Server`, sets `no-referrer`, drops `Authorization` upstream, writes no access log.
- **Secrets:** no secret-shaped string in any tracked file (two matches are test fixtures: a fake `sb_secret_do-not-bake` in `scripts/deployment.test.cjs:5` and a fictional key in my own `scripts/speed/measure.cjs:23`); none added anywhere in `main..HEAD` history; the six tracked sample env files hold placeholders only; only `NEXT_PUBLIC_` names are read in `frontend/` and `shared/`, and the Docker build refuses a server credential in a public variable.

## Findings

### High

**H-1. Next.js 15.5.27 has critical and high advisories. FIXED on this branch.**
`package.json:58` pinned `next`, `@next/env` and `eslint-config-next` at 15.5.27. `npm audit --omit=dev` listed, for `next` alone: GHSA-2464-fhr4-w9xw (critical: unauthenticated remote code execution in the image optimizer when SVG files are used), GHSA-p3m5-59mp-jv5r (high: Server Actions denial of service), GHSA-pc58-hwjq-p385 (response injection and disclosure in self-hosted apps that forward fetched responses; this app is self-hosted), GHSA-f3mh-rxg3-f5g2 (an internal header exposes HttpOnly cookies on edge-runtime routes; `middleware.ts` runs on the edge runtime and the session cookie is HttpOnly), GHSA-7qx7-33qx-rqx2. Abuse: `/_next/image` is outside the middleware matcher, so it is reachable without signing in; the others are reachable by any client of the self-hosted server. Whether the SVG route is exploitable with `dangerouslyAllowSVG` unset was **not** tested; the version is patched regardless.
Fix (commit `a172a78`): the three packages to 15.5.31 (exact pins, `--ignore-scripts`). `npm run check`, a production build and a boot of the production server against the fictional services pass. `scripts/security-review.test.cjs` fails if any of the three goes below 15.5.31.

### Medium

**M-1. Transitive critical and high advisories. FIXED on this branch (lockfile only).**
`cross-spawn` (Windows-only command injection), `websocket-driver` (client library of the Firebase packages; denial of service), `follow-redirects`, `decode-uri-component`, `re2js` and about ten moderate ones. None is reachable on a Linux server in a way I could find, which is why this is Medium and not High. `npm audit fix` changed `package-lock.json` only; `npm audit --omit=dev` went from 17 findings (3 critical, 4 high) to 3 (M-2 and two low). Same commit as H-1.

**M-2. `zod` 3.22.4 carries a high advisory with no fix inside version 3. OPEN.**
`package.json:75`. GHSA-mrhx-c7xc-m3w5: memory exhaustion while validating oversized constrained collections; fixed only from 4.6.6 (a major upgrade; the 3.x line has no patch). Abuse: a caller who can post JSON to a route that validates an array can make the validation allocate far more than the body is worth. Mitigation already in place: every route bounds the body (512 bytes to 32 KB for most; 600 KB for the teacher's exam and homework saves and correcting, 2.2 MB for paper marks, which only a signed-in teacher can post: `EXAM_LIMITS` in `server/http/teacher-exams.ts:17`), so the multiplier is bounded and the largest bodies are teacher-only. Not fixed because a major upgrade of the validation library touches every contract in `shared/contracts/` and is a product-risk decision. See "For MT".

**M-3. The Content-Security-Policy is report-only and allows inline scripts. OPEN.**
`next.config.js:56` sends `Content-Security-Policy-Report-Only`; `script-src` includes `'unsafe-inline'` (`next.config.js:32`) and `media-src` includes any `https:` (`:35`). Nothing is enforced, so an XSS bug (none found) would not be stopped by the browser. This was a deliberate first step (A9-05: "report-only first") and the policy lists every origin the code loads. Fix: watch the console reports on staging, then enforce; replace `'unsafe-inline'` with a per-request nonce (Next supports it through middleware) and narrow `media-src` to the Supabase origin and the video hosts. Needs a decision on when; see "For MT".

**M-4. Until migration `20261230130000` is applied and set per environment, every database trusts the dev Supabase sign-in and the production Firebase project. OPEN (migration drafted, operator step).**
`supabase/migrations/20261010123515_firebase_identity_resolution.sql:7,16,25,34,35,65,88` holds both issuers as literals (A0-11, A1-03). Abuse: anyone who can obtain a token from the dev Supabase project's own sign-in (if sign-up there is on) gets a working LMS profile in any database that has migration 12; a Firebase token from the production project is accepted on dev and staging. The drafted migration (`supabase/migrations/20261230130000_trusted_issuers.sql:61`) moves both into `private.trusted_issuers`, seeded with exactly the old values so nothing changes where it is applied; `docs/ai/PRODUCTION-MIGRATIONS.md` P1 has the statements for a new environment. The migration does nothing for an environment until the operator sets its rows.

**M-5. Firebase console settings are unverified from the repository. OPEN (operator).**
A9-01 asked for a read-back of: email enumeration protection, one account per email address (without it, someone can register a victim's address with a password before the victim signs in with Google, and the password stays valid after the accounts merge), App Check on Authentication, the web API key's referrer and API restrictions, quota, and sign-up control. None can be seen from code. See "For MT".

### Low

**L-1. Two handlers read the whole request body before checking its size. FIXED on this branch.**
`server/http/group-course-run.ts:19` and `server/http/lesson-opened.ts:21` called `request.text()` and measured afterwards. A signed-in caller with the right `Origin` could post a body as large as the proxy allows (64 MB through Caddy, more through the tunnel) and make the server hold it. Fix: `server/http/bounded-body.ts` (`readBoundedText`: refuses a declared length over the limit unread, and cuts a chunked body off at the limit, counting bytes); both handlers use it with their old limits (1024 and 512 bytes) and old answers. `scripts/security-review.test.cjs` tests the reader and also fails if any file under `server/` or `app/` reads a body with `request.json()`, `.text()`, `.formData()`, `.arrayBuffer()` or `.blob()`.

**L-2. Header gaps. OPEN.** `Strict-Transport-Security` is `max-age=15552000` without `includeSubDomains` or `preload` (`next.config.js:53`); there is no global `Referrer-Policy` in `next.config.js` (per-route and Caddy set `no-referrer` where the page carries a secret, which is the case for every page that matters). Both are product choices (subdomains, preload list), so not changed.

**L-3. The image optimizer's allow-list names retired providers. FIXED on `claude/cleanup-v1`.** `next.config.js` allowed `utfs.io` and `img.clerk.com`; both belong to the removed Clerk/UploadThing stack and nothing loads an image from them (checked by grep over code, SQL and JSON). Both are removed. `images.unsplash.com` stays: `frontend/features/dashboard/student-home.tsx` still uses an Unsplash hero picture and the page's CSP `img-src` names it.

**L-4. A dead student feedback form still ships the Quill editor. FORM FIXED on `claude/cleanup-v1`; the Quill package stays.** `frontend/features/courses/feedback/feedback-form.tsx` and `feedback-item.tsx` are deleted, and `frontend/features/courses/course-detail.tsx` no longer renders them or calls `GET /api/courses/:id/feedbacks` (no route for it exists, so on the older Clerk build that call could only fail). `react-quill-new` (`package.json:69`; GHSA-v3m3-f69x-jf25, low: XSS through Quill's HTML export) is **not** removable: `Preview` (`frontend/components/preview.tsx`) still renders stored rich text on the student course page and in `lesson-tabs.tsx`, with the semantic HTML export switched off. `frontend/components/editor.tsx` is now used by no screen, only by tests and the appearance browser script.

**L-5. Rate limits are in one process's memory. OPEN (accepted as A9-10).** `server/services/password-reset-limiter.ts` (`createLimiter`). They reset on restart and are not shared by two containers. The per-address sign-in and reset buckets exist only when the operator names a trusted address header (`:58`); without it only the per-uid and per-email buckets apply, so no one can lock everybody out, but one address is not limited. Fine for one container; move to the database before scaling out.

## Verified by the new tests

`scripts/security-review.test.cjs` (5 tests, in `npm test`): the bounded reader (small body, declared large, chunked, byte counting, exact limit); the two handlers use it; no unbounded body read anywhere under `server/` or `app/`; Next and its two companions at 15.5.31 or later in `package.json` and `package-lock.json`; no key-shaped string in the six sample env files.

## For MT

1. **When to enforce the CSP (M-3).** Recommended: run report-only through the first real classes on staging, read the browser console reports, then enforce with a nonce instead of `'unsafe-inline'`. Until then a stored-XSS bug would not be stopped by the browser.
2. **zod 3 to 4 (M-2).** A major upgrade across all contracts, with its own test pass. Recommended: after V1 launch, unless a route is found where an attacker can post a large array under the current limits.
3. **Firebase console read-back (M-5),** before production: email enumeration protection on; "one account per email address" selected (stops the register-the-victim's-address-first takeover); App Check enforced; the web API key restricted to your site and the two Identity APIs; sign-up and password-mail quotas lowered; Blaze plan if quotas matter. Write what you see into `docs/ai/` so it is on record.
4. **Apply `20261230130000` on dev and set each environment's issuers (M-4).** Production: switch the dev Supabase issuer and the old Firebase project off and keep sign-up on the Supabase project off (SQL in `PRODUCTION-MIGRATIONS.md` P1). This still needs you to choose the production Firebase project.
5. **HSTS `includeSubDomains` / `preload` (L-2).** Only if every subdomain will be HTTPS for good; preload is hard to undo.
6. **Clean-up of the legacy student UI (L-3, L-4): done for the feedback form and the two retired image hosts.** Left on purpose, because each touches a file the baseline guard (`scripts/teacher-foundation.test.cjs`) pins by hash, so it needs its own pin update: the unused `Feedback` interface in `shared/contracts/courses.ts`, and the unused strings `common.feedbacks` and `common.feedback_is_awaiting_integration_the` in `frontend/locales/en.ts` and `ar.ts`. Other candidates, not touched: `frontend/components/editor.tsx` (no screen uses it; `scripts/dependency-security.test.cjs` and `scripts/appearance-browser.cjs` do); the two feedback entries in `docs/v2-transplant-provenance.json` (a historical record); `isUploadHost` in `shared/support.ts`, which still accepts `utfs.io` and UploadThing hosts for support attachments; and the rest of the Clerk-era code (`middleware.ts`, `app/layout.tsx`, the sign-in pages, `@clerk/nextjs`), which is a larger job. `next.config.js` still uses the deprecated `images.domains` form instead of `remotePatterns`.
7. **One container or more (L-5).** If the app is ever scaled to two containers, the rate limits need to move to the database first.

## Not covered

No live database, Firebase console, Cloudflare, VPS, mail provider or Jitsi server was inspected. No dynamic testing against a running stack (no fuzzing of the HTTP routes, no browser-based XSS probing). Tenant isolation beyond the 14-table probe rests on the existing SQL suites (`supabase/tests/`, 215 suites passing on the speed branch); a differently shaped data set could find what the seed does not. The legacy Clerk code path is built but unreachable when the build is in Firebase mode (the build refuses any other mode, `scripts/auth-headers.test.cjs`); it was not reviewed line by line.
