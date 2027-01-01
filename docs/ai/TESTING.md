# Testing instructions and evidence boundaries

## Application checks
npm test
npm run check:boundaries
npm run lint
npm run typecheck
npm run build

TypeScript must actually exit successfully. For a worktree containing generated local
fixture apps, use a reviewed ignored application-only tsconfig extending the root,
including app/frontend/server/shared/next-env, excluding node_modules/.local, with
strict:true, noEmit:true and incremental:false. Do not exclude production modules or
claim an out-of-memory run passed. Existing package typecheck remains unchanged.

Both optimized Firebase/Supabase and Clerk fallback builds are required. NEXT_PUBLIC_*
mode/config is build-time; credentials must be supplied through existing protected
runtime configuration, never bundled or copied into this handoff. This task's ignored
.local/settings-build.cjs reads existing root configuration without printing/copying it,
uses one build worker, an isolated output directory and application-only tsconfig.
Inspect it locally before reuse. It is not portable source or a secret distribution.
An auxiliary preinstalled web-push runtime was needed through child-process NODE_PATH;
this preparation installed nothing and did not change the lockfile.

## Disposable SQL only
npm run test:exam-sql:postgres
The harness reads a loopback PostgreSQL port from ignored .local/step03a/pg-port.txt.
With --postgres it builds the migrated, seeded database once into a template and runs
every rollback suite and every independent-session concurrency script in its own clone,
in parallel (see "The fast SQL runner" below). Run only against an owned local
disposable cluster. It does not use a Supabase URL. No hosted migration replay,
db push, history repair or real academic records. Keep the migration ledger intact.

## Browser tests
node scripts/student-access-browser.cjs
node scripts/settings-browser-components.cjs
node scripts/continue-learning-browser.cjs
node scripts/continue-learning-next.cjs --build
node scripts/continue-learning-next.cjs
node scripts/teacher-foundation-browser.cjs

Prerequisites: external Playwright/esbuild runtimes, Chromium and native-video test
media (FFmpeg for its generation). LMS_BROWSER_RUNTIME/LMS_ESBUILD_RUNTIME point to
node_modules containing those tools; LMS_CHROMIUM_EXECUTABLE identifies the browser.
LMS_COMPONENT_FONT_BUILD and LMS_LANGUAGE_FONT_BUILD identify the isolated Firebase
build with its static CSS/fonts. No .env files or credentials belong in archives.

### One runtime folder for every harness

Some harnesses load Playwright and esbuild from the same folder. Make one from the Playwright runtime and the repository's esbuild:

```sh
mkdir -p /tmp/lms-rt
ln -sfn "$LMS_BROWSER_RUNTIME/playwright" /tmp/lms-rt/playwright
ln -sfn "$PWD/node_modules/esbuild" /tmp/lms-rt/esbuild
export LMS_BROWSER_RUNTIME=/tmp/lms-rt LMS_ESBUILD_RUNTIME=/tmp/lms-rt
export EDULABS_BROWSER_TOOLS=/tmp/lms-rt   # milestone1-browser
```

A local `npm run build` must exist: these harnesses read the font files from `.next` (`LMS_COMPONENT_FONT_BUILD` and
`LMS_LANGUAGE_FONT_BUILD` point elsewhere). `public-website-browser` does not pass while `/t/*` is switched off (V1).
Assertions removed or changed with the retired screens: [BROWSER-TEST-CHANGES.md](BROWSER-TEST-CHANGES.md).

Continue Learning must pass multiple independent optimized Next server/browser runs:
Back cache, normal navigation, completion, late writes, out-of-order reads, failure/
retry, >1,000-row truncation, revoked access and rapid navigation. The fixture build
skips TS/lint for synthetic adapters; full application TS/lint/builds remain separate.
Standalone auth navigation uses a synthetic router transport; it does not prove the
real Firebase/Next integration. SQL tests prove local RLS, not hosted configuration.

Test failures referencing intentionally deleted UI were replaced with retirement
assertions; backend/service/contract/RLS coverage remains. See the review report for
exact counts, initial failures and remaining live-provider/cross-browser limits.

Platform admin (teacher provisioning): scripts/platform-admin.test.cjs (unit/contract/render, part of npm test), scripts/platform-admin-browser.cjs (Chromium, fictional HTTP, real brand fonts from .next after a build, a11y/contrast scans, screenshots; needs LMS_BROWSER_RUNTIME/LMS_ESBUILD_RUNTIME), supabase/tests/platform-admin-provisioning.sql and supabase/tests/teacher-invitation-delivery.sql (via exam-sql-local --postgres), scripts/teacher-invitation.test.cjs (deterministic link, Send/Copy token reuse, replacement invalidation, mailer outcomes, send ordering, preview/accept handlers, storage, copy; part of npm test; the Chromium harness also drives the teacher invitation page and the admin send/copy/delivery states). None of these is Firebase/Supabase/email end-to-end verification.

SQL runtime note: the default in-memory runtime (PGlite 0.5.8) is PostgreSQL 18 and reports ON DELETE RESTRICT as
23001, which the existing academic-programs-stages suite (written against PostgreSQL 17, 23503) rejects. This is
independent of any migration (it fails identically on the 31-file baseline). The authoritative run is
`npm run test:exam-sql:postgres` against a disposable PostgreSQL 17 on loopback. Release procedure and rollback:
docs/platform-admin-staging-release.md.

Demo spaces: scripts/demo-spaces.test.cjs (part of npm test) covers the service, the admin HTTP routes (non-administrators denied,
bounded strict body, no user/role/recipient injection), the pinned migration, locale parity, the Home label rule, and fails when
the latest demo seed version in the SQL, the service constant and docs/ai/DEMO_DATA.md disagree. A feature that stores teacher data
without extending the demo seed (see DEMO_DATA.md) must update those three places in the same change.

Teacher Settings and Groups & Classes: scripts/teacher-settings-groups.test.cjs (part of npm test: section array, exact-path
middleware run through the REAL middleware.ts, pure Groups model, endpoint/command allow-list, EN/AR parity, wording) and
scripts/teacher-settings-groups-browser.cjs (Chromium; every page and API request goes through the real middleware; fictional
/api/study-groups; filled and cleared demo states, errors with retry, EN/AR, 390/1440, light/dark, 44px targets, keyboard).
scripts/teacher-home-browser.cjs covers Home, the menu and the frame. The teacher browser harnesses compile their stylesheet from the current sources (`scripts/harness-css.cjs`: Tailwind compile of app/globals.css plus the CSS files app/layout.tsx imports); `.next` is only read for the font faces, so an old build can no longer make them fail (or pass) wrongly. `LMS_FRESH_CSS` is no longer used.
These use synthetic data and are not provider acceptance.


Demo clear: supabase/tests/demo-clear-robust.sql (rolled-back transaction; registered in scripts/exam-sql-local.cjs, so `npm run test:exam-sql:postgres` runs it on a disposable PostgreSQL only; it has NOT been run against any database yet).

## Students screen (`claude/students-screen`)

- `node --test scripts/teacher-students.test.cjs`: the model (status, merged paging, Group index, approve outcomes, the 43-character link secret against the real contract), the REAL middleware, the menu entry, source guards (the secret never logged, stored or navigated to; only the existing endpoints and actions; actions hidden without manage rights) and English/Arabic locales.
- `node scripts/teacher-students-browser.cjs` (needs the same environment as the other teacher browser harnesses: `source .local/pa-env.sh`, `LMS_FRESH_CSS`): desktop, phone, Arabic/RTL, dark theme, the real middleware, fictional student-administration and Groups services, every error state, approve then Group add (and its partial failure), Invite students and that the secret appears only in the create request and the final `/join/<token>` text.
- `supabase/tests/demo-students-screen.sql` runs in the local PostgreSQL suite (`npm run test:exam-sql:postgres`), rolled back.

## Students fixes (`claude/students-fixes`)

- `supabase/tests/group-summary-performance.sql` runs in the local PostgreSQL suite: the previous `group_view` is installed as `group_view_before` and compared with the new one for 35 person/group cases plus the independent counts.
- `node scripts/exam-sql-local.cjs --postgres --bench` also runs `group-summary-performance-benchmark.sql` (20,400 attendance rows in six extra spaces, EXPLAIN ANALYZE before and after). It is slow because the old function is slow; it is not part of `npm run test:exam-sql:postgres`.
- `node scripts/teacher-attendance-browser.cjs` (real middleware, synthetic data, fake clock for retries) covers: mark-the-rest never overwriting, the slow-save reload that used to show a stale state (and the fixed page that re-checks), automatic retry then Retry, the leave guard on links, menu, Back and reload, alphabetical order and search above 15 students, the Edit attendance focus, flat finished labels, phone, Arabic and dark. `teacher-home-browser.cjs` covers the live-class button order, the unsaved list across Groups and dark-mode contrast of the yellow buttons. Both need `LMS_FRESH_CSS` to contain a Tailwind build of `app/globals.css` **plus** `frontend/styles/appearance.css` (the dark-mode rules live there), otherwise a stale `.next` stylesheet makes the dark contrast check fail.
- `node scripts/exam-sql-local.cjs --postgres --bench` also times, inside the local PostgreSQL only, the two calls an attendance save makes (`group-attendance-save-benchmark.sql`: 28 marks, 1 mark, and the session `view`). It does not measure network, hosting or the connected Supabase project.
- `node scripts/teacher-students-browser.cjs` covers the Invite panel with draft courses and the `/join` failure text in English and Arabic.

## Course page and teaching space name (`claude/course-page-space-name`)

- `node --test scripts/teaching-space-name.test.cjs scripts/teacher-course-page.test.cjs`: the name contract, the migration's shape (LF, pinned as text, last, only the provisioning function and the two read models replaced, never `auth.uid()`), the owner-rename route, the course page helpers, loader, links and Arabic/English text.
- `supabase/tests/teaching-space-name.sql` (58 checks, rolled back, every identity a Firebase subject through `onboard_firebase_profile`) runs in the local PostgreSQL suite (`npm run test:exam-sql:postgres`) on a disposable server only; it has NOT been run against any provider database.
- `node scripts/teacher-course-page-browser.cjs` (same environment as the other teacher browser harnesses: `source .local/pa-env.sh`, `LMS_FRESH_CSS`): the real middleware, desktop, phone, Arabic/RTL, Publish and Unpublish with confirmation, a stale version (409), a refused change, a failed change, a lost reply, the grade read failing on its own, no edit rights, archived, missing and server error. Fictional services, synthetic data.

## Speed (`claude/speed`)

- Server timing: set `LMS_SERVER_TIMING=1` (staging only). API responses carry a `Server-Timing` header (phase names, durations, call counts; no ids or user data). Pages carry the same text in `<script type="application/json" id="lms-server-timing">`; read it with `JSON.parse(document.getElementById('lms-server-timing').textContent)`. Phases overlap when parallel, so they do not add up to `total`. Round-trip counts are exact and portable; milliseconds depend on the network.
- Local measurement: `node scripts/speed/measure.cjs --dist <build dir> --label X --memo on|off --google-ms 120 --supabase-ms 25 --runs 5 --out file.json` (production build with `EDULABS_DIST_DIR`).
- SQL: `scripts/exam-sql-local.cjs` runs `supabase/tests/listing-performance.sql` (equivalence); `--bench-listing` runs the benchmark. The migration is never applied from here.
- Browser: `scripts/loading-overlay-browser.cjs` (skeletons instead of the overlay, first-load overlay once, stale-while-revalidate per user and cleared on sign-out). Needs `LMS_ESBUILD_RUNTIME` and `LMS_BROWSER_RUNTIME`. Its navigation is a stand-in for Next; confirm skeleton timing on staging.
- Unit: `scripts/request-scope.test.cjs`, `scripts/swr-cache.test.cjs`, `scripts/listing-performance.test.cjs`.

## Design foundation (`claude/design-v2-foundation`)

- `node --test scripts/design-foundation.test.cjs` (part of `npm test`): WCAG AA of every text and fill pair in both looks and themes, the owner's New values, Classic values against today's sources, no black edge in New, every token defined in both looks, logical properties only, the switch cookie, the bridge's scoping, avatar hashing, locale strings, the REAL middleware for the new routes and lookalikes.
- `node scripts/design-foundation-browser.cjs`: the real frame, Home, switch and shared components, 16 groups. The test server writes `data-design` from the cookie with the real `designFromCookie`. It sweeps both looks, both themes, phone and desktop, English and Arabic: AA on rendered text, 44 px targets, no overflow, no black edge in New. Screenshots go to `.local/design-foundation-browser/screenshots`, named `<look>-<theme>-<desktop|phone>-<en|ar>-<home|settings|gallery>.png`.
- **Classic visual check:** run a harness on the commit before the foundation and keep its screenshots as the baseline, run the same harness with `LMS_CLASSIC_OLD_GEOMETRY=70` (the old phone header height; `scripts/harness-css.cjs` then puts the content where the old frame had it and leaves the footer out, which the old harnesses did not render), then `node scripts/classic-visual-compare.cjs <baseline> <current> <diffDir>`. It leaves the frame out and writes an image of what differs. Clock times in the data and buttons caught mid-transition show up as small differences; read the diff images before concluding anything. Baselines are not committed, so this is a manual check.
- The logo: `scripts/loading-overlay-browser.cjs` covers sign-in (plays to its end, never on navigation, reduced motion, the 5 second cap) and the fresh opening with the real head script (ten routes, once per tab, a new tab plays it, the user change does not restart it, reduced motion, storage blocked, the stylesheet cap).
- A real-server check of the first byte: `next dev` with `EDULABS_DIST_DIR` set to a folder under `.local` and placeholder public Firebase values, then `curl -H 'Cookie: edulabs_design=new' /sign-in`. `next dev` rewrites `tsconfig.json`: restore it afterwards. It proves the cookie reaches `<html>` on a public page only; signed-in pages were not requested.

## Owner feedback on the New look (`claude/design-v2-foundation`)

- `node --test scripts/design-feedback.test.cjs` (part of `npm test`): the countdown words in English and Arabic with every plural form and edge, the server clock with a device clock wrong by years, the real head script in a stand-in document, tokens, and that all motion CSS sits inside no-preference and starts with the New look.
- `scripts/design-feedback-checks.cjs` runs inside `node scripts/design-foundation-browser.cjs`, in both looks, light and dark, desktop and phone, English and Arabic where it matters: active pill and edge, no box around the logo, Soon items, each motion present in New and absent in Classic and with reduced motion, the countdown against a device clock wrong by hours and years (Playwright's clock also moves it minute by minute). Screenshots are named `new-<light|dark>-<desktop|phone>-<en|ar>-<home|home-next>.png`; `home` has a live class and `home-next` has a next session with its countdown. To work on one group, set `LMS_ONLY_STEPS` to a regular expression; a full run sets nothing.
- **The opening logo against a real Next server:** `scripts/first-open-real-server.cjs` proves what a harness that renders on the client cannot: the first byte, hydration with no warning, the logo animating and lifting with the app's scripts blocked, and JavaScript off. Start `next dev -p 3477` with `EDULABS_DIST_DIR` under `.local`, `NEXT_PUBLIC_AUTH_BACKEND=firebase-staging`, `LMS_DATA_BACKEND=supabase-staging` and placeholder `NEXT_PUBLIC_FIREBASE_*` values, then run it with `LMS_FIRST_OPEN_BASE=http://127.0.0.1:3477`. It requests public pages only and is not part of `npm test`. `next dev` rewrites `tsconfig.json`: restore it afterwards.
- The timings of motion are read from the browser's own animation objects. Whether the motion feels calm can only be judged by a person.

## Owner feedback after testing New (`claude/design-v2-foundation`)

- `node --test scripts/design-controls.test.cjs` (part of `npm test`): both looks stay, the credits and their AA on every background, the teacher's footer, the menu that changes in place, the logo at 3:1 on everything it sits on, switch and choice contrast, and a scan that finds no native checkbox, radio or select in the teacher area or the shared screens.
- `scripts/design-controls-checks.cjs` runs inside `node scripts/design-foundation-browser.cjs`: the logo's measured contrast, the footer, `Switch`, `ChoiceGroup`, `Select` (keyboard, roles, 44 px, RTL, disabled, inside a dialog), Notifications and the language page, in both looks, themes and languages.
- `scripts/teacher-attendance-browser.cjs` has the finished sheet in both looks, both themes, desktop and phone, English and Arabic. It sets the look on `<html>` after the page loads and renders without the frame.
- `scripts/first-open-real-server.cjs` also measures the logo's contrast on `/sign-in` against a real server, in both looks and themes.
- In a browser test, click a disabled control with `{ force: true }`: Playwright waits for an `aria-disabled` element to become enabled.

## Every teacher screen, every look (`claude/design-v2-foundation`)

- `scripts/screen-matrix.cjs` shoots each screen in Classic and New, light and dark, English and Arabic, desktop and phone, to `.local/design-screens/<screen>/<look>-<theme>-<lang>-<size>.png`, and fails on: text below WCAG AA or 12 px, a control edge below 3:1, a target below 44 px (inline links excepted), sideways scroll, or Arabic that is not right-to-left. Text on a gradient is measured against each stop; a picture background is listed as not measured, never passed.
- Run it with `LMS_MATRIX=1 LMS_ONLY_STEPS='^Screen matrix' node scripts/<harness>-browser.cjs`, for `teacher-home`, `teacher-attendance`, `teacher-students`, `teacher-settings-groups`, `teacher-course-page` and `design-foundation`. Each writes `audit-<label>.json` beside the pictures. A normal run skips it.
- It measures rendered states on synthetic data, not every state. Look at the pictures too: on sign-in it was looking, not a measure, that found the large tree's shadow.
- The course page harness has no teacher frame, so its pictures show the page without the sidebar.

## Course content tree (`claude/course-content`)

- `supabase/tests/course-content-tree.sql` (216 checks, rolled back, every identity a Firebase identity) runs in `npm run test:exam-sql:postgres`: who may write and read, cross-space denial, stale requests, moving with everything attached, every refused delete with its reason and counts, a published unstarted lesson, the chapter label on create, reorder, move and delete, every refusal on an archived course, the read, demo seed 4 and Clear. It has NOT been run against any provider database.
- `supabase/tests/course-content-rewrite-before.sql` and `-after.sql` run around this one migration during the replay (8 checks): old-style rows, with gaps, custom labels and an archived course, are rewritten once.
- `scripts/course-content-concurrency.cjs` runs in the same command when it uses PostgreSQL: 13 real two-tab races on separate connections, including the chapter numbers and archiving. Because `updated_at` is the transaction's time, staleness inside the single-transaction SQL suite is tested with an old stamp, and only this script proves it across transactions.
- `node --test scripts/course-content-migration.test.cjs` (part of `npm test`) checks the file's shape.
- The runtime is in the main checkout: `LMS_SQL_RUNTIME=/c/dev/EduLabs-LMS/.local/step03a/runtime/node_modules`. `bash .local/pg17.sh start` starts the disposable server.
- The full run is about 4 minutes since the fast runner (`claude/exams-db`, "test: fast SQL runner"); `listing-performance` (about 3 minutes alone) is its longest job. See "The fast SQL runner".
- `node --test scripts/course-content-screen.test.cjs` (part of `npm test`): numbering, reorder and move payloads, which function each action calls, database codes to replies to messages, refusal wording in both languages, the contract, the middleware pattern.
- `scripts/course-content-screen-sql.cjs` runs in the same SQL command, after the races: the screen's own payload builders, the route's contract and reply mapper against the real functions, under a Firebase identity, with the `updated_at` round trip. pg gives the code, message and detail directly; PostgREST is not run.
- `scripts/teacher-course-content-browser.cjs` (Chromium, real middleware, real contract and reply mapper, fictional server, synthetic data): desktop drag and keyboard moves, move to another chapter, inline add and rename, delete, Delete off with its reason, a refused delete, stale reload with the typed text kept, a lost reply, archived, assistant, the phone sheet, Arabic RTL, Classic and New. `LMS_MATRIX=1` adds the screen matrix. Needs a Firebase-mode `npm run build`, `source .local/pa-env.sh` and `LMS_FRESH_CSS=1`.
- The esbuild path in `.local/pa-env.sh` no longer exists on the owner's machine. These runs set `LMS_ESBUILD_RUNTIME` to another existing copy.
- A harness pressing Escape within milliseconds of opening a Radix menu or dialog can be ignored: the layer has not registered yet. No person is that fast. The harness waits briefly first.

## Sign-in (`claude/design-followups`)

- `scripts/sign-in-browser.cjs` runs the real `FirebaseForm` with a synthetic Firebase SDK on a loopback server: the wording and behaviour of sign-in, sign-up, the show-password control, Forgot password, a failed sign-in, the unverified-email panel, the photo chooser, the Sign in button's contrast in both looks and themes, and that the marker is what opts the page into New. `LMS_MATRIX=1` adds the screen matrix for four sign-in screens (sign-in, sign-up, failed sign-in, unverified) to `.local/design-screens/<screen>/`.
- `scripts/screen-matrix.cjs` no longer adds the teacher marker to a page that carries `data-auth-surface`, so the sign-in page is tested on its own marker. A visually hidden file input is measured through its 44 px label.
- `scripts/teacher-website-gate.test.cjs` runs the real middleware for `/teacher/website`.

## Homework rules (`claude/homework-db`)

- `supabase/tests/homework-rules.sql` (179 checks, rolled back, every identity a Firebase identity): create and rules, deadline
  edges (at, just after, late allowed for the first hand-in only), every tries mode, solutions visibility (also by storage
  path), assistants with and without each right, Delete images (keeps grades, refuses before the deadline and for legacy and
  exams, audited), the portal and the queue, cross-space denial (another teacher, a student of another course, anon), grants;
  reschedule (before and after the old deadline, who is recorded, no try or hand-in for them, a first hand-in for the
  others, solutions neither re-close nor open early, stale, past deadline, legacy, rights, audit, `missed_deadline` kept)
  and bulk release (all or nothing on a stale, unfinished or released item, 500 cap, duplicates, rights, audit, the
  queue's release list).
- `supabase/tests/homework-reads.sql` (12 checks): a few hundred synthetic tries in two spaces. Every page of every tab of
  `homework_portal` and `homework_queue` equals a naive query that authorizes every homework of the database one by one, for
  five callers (owner, assistant, editor, a teacher of two spaces, the other space's owner).
- `supabase/tests/demo-homework.sql` (38 checks): demo fill and clear at seed version 5, every homework row recorded, the reads
  on demo data, and Clear refusing (removing nothing) with a real person's try or a stored file.
- `scripts/homework-rules-concurrency.cjs` (11 races on separate connections): two graders, release against grade (both
  orders), two tabs asking for the next try, two tabs handing in the same try, a hand-in waiting past the deadline (refused,
  and flagged late when late is allowed), no try after a late hand-in, a bulk release against a grade (both orders),
  two bulk releases sharing a try, and a reschedule against a hand-in at the old deadline (both orders).
- `node --test scripts/homework-rules-migration.test.cjs` (part of `npm test`) checks the file's shape and the stable refusals.
- The old suites `homework`, `notifications-support`, `student-administration`, `course-content-tree` and the demo suites were
  changed only where the rules change them (DECISIONS.md lists each change).
- Run just these: `LMS_SQL_ONLY=homework,homework-rules,homework-reads,demo-homework node scripts/exam-sql-local.cjs --postgres`
  (the races run with every `--postgres` run).

## Lesson publish (`claude/lesson-publish`)

- `supabase/tests/lesson-publish.sql` (51 checks, rolled back, every identity a Firebase identity): the direct status grant is gone
  and the other grants stay; an empty lesson (no part, no content item, no cover, no homework) is published and unpublished by the
  space owner, the course instructor and a course editor; stale, no version, options, assistant, a teacher who does not teach the
  course, a student, another space's teacher (also naming their own course) and anonymous are refused, and an archived course is
  refused with its reason; the old `edit_lesson` publishes a lesson with no part; a lesson with only homework: a student sees the
  lesson and its homework only while it is published, hands in with a photo, is graded and released, then after unpublish sees
  nothing and cannot start, while every try, answer, correction, mark, file and audit row is kept exactly, and after publishing
  again sees their work; another space's student sees nothing; the notification of a lesson with no part has no link and no error,
  and links to the part once one is published.
- `scripts/lesson-publish-concurrency.cjs` (2 races on separate connections): publish against delete of the same lesson, both
  orders (the delete is stale, or the publish finds the lesson gone).
- `node --test scripts/lesson-publish.test.cjs` (part of `npm test`): the file's shape, that `edit_learning_content` lost exactly the
  one line, that `edit_course_structure` only gained the two actions, that only the status grant is revoked, that no app code
  writes a lesson status directly, and that the student models show a published lesson with no parts as Locked with no link and
  never throw (Continue Learning offers nothing for it).
- `course-content-tree.sql` changed in two assertions (DECISIONS.md lists both, with the reason).
- Run just these: `LMS_SQL_ONLY=lesson-publish,course-content-tree node scripts/exam-sql-local.cjs --postgres` (this also runs the
  races and screen-SQL scripts mapped to those suites).

## Homework screens, part 1 (`claude/homework-ui`)

- `node --test scripts/teacher-homework.test.cjs` (part of `npm test`, 23 tests): Cairo times (+02:00 winter, +03:00 summer, the
  spring gap has no time, the autumn fold takes the later instant, round trip), the Saturday to Friday week; the wizard's state
  (step issues, blank answers and the derived type, letters A to H and Arabic, the move lock rules, options and answers, photos off makes every essay text, tries 2 to 10 and one time sent as 1, the
  deadline with its offset, what a draft needs, read back unchanged); the contract (extra keys, a client-named user, string,
  fractional, negative and unsafe revisions refused; revisions kept exactly); every refusal code and reason mapped and read back by
  the screen; the five routes with a stubbed viewer and database client (signed out is 401 before any call, foreign origin, wrong
  content type, bad JSON, oversized bodies, repeated query keys, `new` only for save, the server pre-check refusing another space's
  teacher or an assistant before the write, the signed-in user only, versions round-tripped, a student refused); Delete images (the
  paths filtered to the homework, removal in chunks of 100 with the signed-in client, a failed removal reported as `retry`, nothing
  removed while open); the middleware's exact paths; the menu; static rules (no native checkbox or disabled attribute, only the
  homework and content routes); every `hw.*` text in both languages with the same holes and no ruled-out word.
- `scripts/teacher-homework-sql.cjs` (in `npm run test:exam-sql:postgres`, after the lesson-publish races): the real functions under
  Firebase identities through the contract and the reply mapper: a wizard draft saved and read back (Cairo wall time and revision
  round trip), a stale save; another space's teacher and an assistant without editing refused by the database; publish without a
  deadline refused with `no_deadline`; the page read's shape, counts, rights and a week that starts on Saturday in Cairo; Change
  deadline stale, past and saved; Delete images while open (`still_open`), by an assistant (denied) and after the deadline; a student
  is never staff on the teacher's routes.
- `scripts/teacher-homework-browser.cjs` (Chromium, synthetic loopback server checked against the real contract and the real
  middleware): the page, filter, row menus by tab, publish from the menu with the revision read, Change deadline with the Cairo
  offset and a past time caught on screen, Delete images, the phone list, empty/error/signed-out states, the wizard from nothing to
  published (autosave, the draft lesson note and Publish lesson, blank answers as letters and the derived type, photos off on Rules, tries capped at 10 with the reason, the
  deadline offset), a stale save keeping the typed text, and started homework. Then 112 pictures: every screen and dialog at 1360
  and 390, Classic and New, English and Arabic, each measured (no sideways scroll, 44 px targets, 12 px text, no native disabled
  or checkbox, no ruled-out word, nothing says Soon). `LMS_COPY_SHOTS=1` copies them to `docs/design/screenshots/homework-ui/`.
- `scripts/teacher-course-content-browser.cjs` gained Publish and Unpublish lesson (the confirm, cancel sends nothing, the exact
  version) and checks the phone sheet's reasons.
- Runs: `source .local/pa-env.sh` (esbuild may need its own folder: `LMS_ESBUILD_RUNTIME`), a Firebase-mode build for fonts; CSS
  is compiled fresh by `scripts/harness-css.cjs`.

## Homework move (`claude/homework-move`, migration `20261112120000_homework_move.sql`)

- `supabase/tests/homework-move.sql` (`LMS_SQL_ONLY=homework-move`, 96 checks, Firebase identities): a move to a course in another
  space refused (`other_space`) for a teacher who edits both, in both directions and by the trigger, and allowed within the space; a
  choice question's model answer picture opened with the solutions; a draft and a published
  homework moved to another lesson and to another course (the audit row before and after); refused after a student's draft and
  after a hand-in (`started`), for a later version (`versioned`), for a teacher who cannot edit the target and for another space's
  teacher; the trigger's own refusals; the relaxed choice rule (2 to 8 blank answers, at least one key to publish, no duplicate keys);
  the model answer picture before and after solutions open, by Storage path, through `homework_upload get` and `get_homework`, for a
  student of another course, an outsider, after the deadline and after a reschedule; the copy on clone; `homework_portal` counts
  against a naive query; grants and shapes.
- `scripts/homework-move-concurrency.cjs` (every `--postgres` run): a move first then a start (the start waits, then starts in the
  new lesson); a start first then a move (refused `started`, nothing moves); a move to another course first then a start (refused,
  no try left behind).
- `scripts/teacher-homework.test.cjs` adds the letters, the derived type, the lock rules, and route tests for a move (both courses
  checked before the write, `started` and `versioned` as plain refusals, another space's teacher denied).
- `scripts/teacher-homework-browser.cjs` adds the move step (unlocked, locked with the reason, another course clears the lesson and
  nothing saves until one is picked, a refused move keeps the typed text) and the row counts; `LMS_COPY_SHOTS=move` copies the
  `move-*` pictures to `docs/design/screenshots/homework-move/`.

## Homework correcting (`claude/homework-correct`, migration `20261113120000_homework_correct_demo.sql`)

- `supabase/tests/homework-correct.sql` (`LMS_SQL_ONLY=homework-correct`): demo v6 fill and clear (the lesson with no part, the
  homework's states, recorded rows, Clear refusing a real person's try), the queue's counts and `readyToRelease` against a naive
  query, a try as staff sees it (deleted photo, keys, Missed the deadline), another space's teacher and an assistant with correct
  and release off refused by the database, single grade/release/stale/marks above the points/reason required/withdrawn, bulk release
  (stale refuses all, releases five, the same notifications as a single release, audit rows, no push delivery, already released).
- `scripts/teacher-homework-correct.test.cjs`: every new route (signed out, wrong origin, another space's teacher and an assistant
  as the database answers them, bad and oversized bodies, every code and reason mapped, revisions round-tripped), the exact
  middleware paths, the correcting logic, the Home card mapping, the student lesson page decisions, Try again and the plain
  refusals in both languages.
- `scripts/homework-correct-browser.cjs` (`LMS_COPY_SHOTS=correct`): the correcting screen (one student, Save and next, a deleted photo,
  stale with Reload kept typing, release one, a released grade needing a reason, Release N grades refused on a change, the phone list and
  Reload reachable above the sticky bar), the Home card, and the student lesson page (Try again, the kept answer locked, a refusal in
  Arabic), with the real middleware and contract; 92 screenshots in `docs/design/screenshots/homework-correct/`. The student pictures
  keep the existing student styles and are checked for sideways scroll only.
- Seed version 6 changed totals in older suites (the version 5 assertions by title are unchanged): `demo-homework.sql` (5 homework,
  rows `5/15/35/15/5/72/214/213/71/23/23/1`, 691 recorded, 3 closed, 22 essays waiting, 695 and 800 cleared), `demo-students.sql`
  (6 lessons, 800 recorded, 801 with the teacher's Session; space F also drops the version 6 lesson to look like version 1),
  `demo-clear-robust.sql` (808 and 800), `course-content-tree.sql` (Magnetism has 3 lessons, 9 recorded chapters and lessons, 6 read),
  `demo-notifications.sql` and `demo-students-screen.sql` (seed version 6).
- `teacher-homework-browser.cjs`: Correct is now a link to the correcting screen (it was off with "Correcting comes in the next update").
  `teacher-home-browser.cjs` and `design-foundation-browser.cjs` give Home `homework: {state: 'unavailable'}` (what the loader sends
  outside Firebase), so the card stays hidden there and their pictures do not change.
- Known, not from this change: `design-foundation-browser.cjs` steps "Desktop frame, both looks" and "Homework, Exams and Reports" still
  expect four links and Homework as Soon (true before the Homework page); `student-academics-browser-components.cjs` (its
  `next/navigation` stub lacks `usePathname`) and `student-access-browser.cjs` (sign-in heading) fail on the base as well; the web-push
  unit test needs `node_modules/web-push`.

## Exams in the database (`claude/exams-db`, migration `20261114120000_exams.sql`)

- `supabase/tests/exams.sql` (`LMS_SQL_ONLY=exams`, prints 187; 8 more run inside savepoints that roll back): grants and RLS (no table grant, wrappers invoker, definers with an
  empty search path, `authenticated` only), authoring and publish checks, windows (same time, per Group, auto link of a Group added
  later, picked and custom, cancelled hold, freeze on a session move), start/save/submit, deadlines and the hand-in at the next
  action, fix mistakes and from zero, choice and number marking, grading and release (single, bulk all or nothing, reasons), paper
  marks and Absent, review gates, notices (one per release), uploads (claim, size, owner, reads), the portal, queue and paper sheet
  counts, scope (another space, assistants without rights, students), the legacy builder refused.
- `supabase/tests/exams-demo.sql` (`LMS_SQL_ONLY=exams-demo`, 11 checks): demo Clear removes teacher-added exams with their tries,
  results, photo rows and notices; refuses on a real person's try or paper mark and on a stored exam file; a plain Clear still
  removes the 800 recorded rows.
- `scripts/exams-concurrency.cjs` (in the `--postgres` admin block): 12 independent-session races (session move vs start both orders,
  Groups created after publishing linked at their own commit with no read, then their opened session moved vs a start both orders,
  two tabs starting, two tabs handing in, grade vs release both orders, bulk release vs grade, a start waiting past the window end,
  two paper sheets).
- Legacy tests changed because the builder is closed: `exam-authoring.sql` and `exam-completion.sql` build their fixtures through
  `pg_temp.legacy_save`, `pg_temp.legacy_save_v2`, `pg_temp.legacy_clone` (security definer wrappers of the same private definers)
  and assert the public builder refuses; `scripts/exam-concurrency.cjs` calls the private definers as the owner with claims;
  `scripts/exam-runner.test.cjs` now expects `save-definition` and `clone` to be refused. Migration-list pins (teacher foundation,
  course content, homework rules, listing performance, lesson publish, group summary, teaching space name, demo spaces) include
  the new migration.
- The web-push unit test needs `node_modules/web-push` installed (environmental).

Amendment (owner's answers on `9f1169c`): `exams.sql` runs the deferred link triggers with `set constraints
public.exam_link_new_group,public.exam_link_new_session immediate` (what a commit does) and back to deferred: a Group added after
publishing, a Group made by `group_command` with two weekly times, drafts unlinked, a Group created after the exam closed unlinked,
an opened session of a Group with no stored link moved or cancelled (frozen from the rule), a session moved before opening (follows).
The portal's per-Group `started` / `total` and `noGroup` are compared with a naive query for every open exam, plus `secondsLeft` on the
server clock and an assistant's read. The race script's auto hand-in count is 4 (s2, s3 and the two late-Group students).

## The fast SQL runner (`scripts/exam-sql-local.cjs --postgres`, branch `claude/exams-db`)

**Standing rule.** While working, run only the affected suites (`LMS_SQL_ONLY`). Run the full SQL run ONCE, at the very end, before
pushing. Never run it twice in a row for the same change. Don't include `listing-performance` unless listing reads changed.

- **Template cache.** The migrated, seeded database is built once into `edulabs_tmpl_<hash>`, named by a sha256 of
  `local-bootstrap.sql`, every migration (name and bytes), `seed.sql`, `course-content-rewrite-before.sql` / `-after.sql`, the runner
  itself and `--fresh-install`. The 8 preservation fingerprint passes and the course-content rewrite checks run only while it is built;
  their PASS lines are stored in the template's comment and printed on every later run. A changed input rebuilds it automatically,
  `--rebuild` forces it, older `edulabs_tmpl_*` templates are dropped. Building takes a few seconds.
- **Time zone (A0-12).** Every client of the runner connects with `options: '-c timezone=UTC'`, and the template build and every job assert
  `show timezone` = `UTC`, so the tests run in UTC like hosted Supabase whatever the local server is set to. Start a local server with
  `-c timezone=UTC` as well (the audit servers did). The full set passed in UTC with no test changed: none had relied on Cairo time.
- **Isolation.** Every SQL suite and every race or screen-SQL script runs in its own database made with
  `CREATE DATABASE ... TEMPLATE` (a child process per job), so nothing runs on another job's leftovers. Each suite is still checked to
  have rolled back (`assessment_attempts` unchanged). `domain-concurrency` needs the fixtures of `website-concurrency`, so the two run
  in one job, in that order (`RACE_AFTER`).
- **Parallel.** `LMS_SQL_JOBS` jobs at a time (default CPU cores − 1) within the server's connection limit (`max_connections` minus
  reserved; the local server has 40). A suite counts 2 connections; a race counts its measured peak (kept in ignored
  `.local/step03a/sql-timings.json` with each job's time, which also orders the queue longest first). Each job's time and the total
  are printed at the end.
- **Filtering.** `LMS_SQL_ONLY=a,b` runs those suites and the race / screen-SQL scripts mapped to them (`RACE_SUITES` in the runner, a
  trailing `*` is a prefix, e.g. every `homework*` suite takes `homework-concurrency`, `homework-rules-concurrency`,
  `homework-move-concurrency` and `teacher-homework-sql`). A script name can be given directly. An unknown name is an error.
  `LMS_SQL_RACES=0` skips races. No filter runs everything. `listing-performance` runs only in the full run or when named.
- Benchmarks (`--bench`, `--bench-only`, `--bench-attendance`, `--bench-listing`) and the in-memory PGlite runtime keep the old
  sequential single-database run. `--timers` and the legacy `exam-concurrency` / `exam-deadline` race scripts were removed from the runner in fix track 1 (the legacy exam functions are closed to every role; the script files stay until Track 10 deletes them). `course-run-concurrency` and the suite `direct-access-closed` were added; `scripts/direct-access.test.cjs` is the A9-11 guard (no direct table write in app code, empty allow-list).
- **Measured (2026-11-13, 20 cores).** Before: the last full run of the old runner took about 77 minutes (14:38–15:55; earlier ones
  45–55 min). After: 222 s for a full run that also rebuilt the template; the same 189 PASS lines (suites with their check counts,
  races, the 47 replayed migrations' preservation and rewrite checks), no difference. A filtered run (`exams,exams-demo,homework-correct`
  with their 5 scripts) takes 11 s. `listing-performance` takes 192 s alone in a fresh clone.
- **Why `listing-performance` was slow after other suites.** It compares the new listing functions with the old ones
  (`group_view_before`, `student_administration_before`), which authorize row by row. With fresh planner statistics of the small seeded
  tables, those calls get per-row plans that become about 4x slower once the suite adds its rows inside its transaction (3.3 s a call,
  about 130 calls). The old sequential run reached that state when autovacuum analyzed the tables that the earlier, rolled-back suites
  had churned (and bloated). Measured: 192 s in a clone of an un-analyzed template, 763 s in a clone of an analyzed one. So the
  template is deliberately not analyzed, and each clone starts with no statistics, as a fresh replay did.

## Teacher Exams screens (`claude/exams-ui`, migration `20261114120000_exams.sql` applied on dev; no new SQL)

- `scripts/teacher-exams.test.cjs` (in `npm test`): every route (signed out 401 before any database call, a foreign or missing origin
  403, bad, oversized, wrongly typed and repeated input 400/413/415 before the database), arguments exactly as the exam_* functions take
  them, revisions up to `Number.MAX_SAFE_INTEGER` round-tripped, the create pre-check (the run's course, edit rights), staff-only reads,
  42501 from another space's teacher or an assistant without the right, every code and reason of `examReply`, the upload flow (the
  stored bytes checked by type and size, the scoped token never returned, five-minute links), the one-line adapters and timed handlers,
  the exact middleware paths, the wizard, page, correcting and mark-sheet rules, the menu, and the words in both languages (same holes,
  Arabic, none of the ruled-out words, words for every reason and every key a screen uses).
- `scripts/exams-ui-browser.cjs` (`LMS_COPY_SHOTS=1`): the four screens in Chromium with the real middleware, contract and reply mapper;
  every teacher request is validated by the real schema; each screen shot four ways (phone/desktop, English/Arabic, Classic/New) and
  measured (no sideways scroll, 44 px targets, 12 px text, no native disabled or checkbox, no raw keys or ruled-out words); 61 pictures
  in `docs/design/screenshots/exams-ui/`. It also drives a Group's window change, a grade save and a mark typed in Arabic digits.
- Updated for Exams becoming a real page: `teacher-home.test.cjs` (six main links), `design-feedback-checks.cjs` (only Reports is Soon),
  `teacher-home-browser.cjs` and `design-foundation-browser.cjs` (six links; the latter's "Desktop frame" step was already stale at four).
  `teacher-homework.test.cjs`: the photos-switch pattern accepts CRLF (a Windows checkout failed it before this change).
- Shared with Homework, re-run: `teacher-homework-browser.cjs` and `homework-correct-browser.cjs` (the Questions step, the essay marker
  and the release dialog are now shared components).

## Student Exams, the Home card and demo v7 (`claude/exams-student`, migration `20261115120000_...` not applied)

- `supabase/tests/exams-student.sql` (`LMS_SQL_ONLY=exams-student`): seed v7 rows, the notice link, draft saves and the Publish refusal list,
  strict rules for a published exam, Clear counts and refill. Updated for seed 7 and its counts: `exams-demo`, `demo-clear-robust`,
  `demo-students`, `demo-students-screen`, `demo-homework`, `demo-notifications`, `course-content-tree`, `homework-correct`, `exams`.
- `scripts/exams-student.test.cjs` (in `npm test`): every student route (signed out, foreign origin, staging off, bad and oversized bodies,
  strict bodies, exactly one answer shape, the database's no for another course or a teacher, a staff view refused, every code and reason
  mapped), the arguments sent to the database, the clock, answered and unanswered, list sections, start and second try rules, the Home
  "Live now" mapping, the screens' static rules, locales in both languages, exact middleware paths.
- `scripts/exams-student-browser.cjs` (`LMS_COPY_SHOTS=1`, needs `source .local/pa-env.sh` and `LMS_ESBUILD_RUNTIME`): list, taking every kind of
  question, each answer saved, Arabic digits, a photo, confirm, lost connection, deadline, second try, results, review, paper; phone 390 and
  desktop 1360, Classic and New, English and Arabic (RTL). `teacher-home-browser.cjs` step `Home "Live now"` photographs the card.
  Pictures: `docs/design/screenshots/exams-student/`.

## Resource limits and the migration registry (tooling fix, owner's request)

- **Limits for the owner's PC.** `npm test` runs `scripts/run-tests.cjs`, which starts `node --test --test-concurrency=2` over the files listed in
  `test:files` in package.json; raise it with `LMS_TEST_JOBS=N`. The SQL runner's default is `min(4, CPU cores - 1)` jobs; raise it with
  `LMS_SQL_JOBS=N`. Run checks in the foreground, one at a time; never start a long run in the background (a background run can be killed when
  memory is short, which tells you nothing about the code). Stop the local PostgreSQL between steps that don't need it (`.local/pg17.sh stop`,
  start again with `.local/pg17.sh start`).
- **Migration registry.** `scripts/lib/migrations.cjs` lists and hashes migrations; `scripts/migrations-registry.test.cjs` is the one test of the
  set (names unique, sorted, each with its own timestamp; every migration pinned exactly once: the 31 baseline in
  `scripts/baseline-migrations.json`, every later one as one line in `scripts/migrations.sha256`; every pinned file byte-identical to its pin).
  **A new migration needs exactly one new line**: `node scripts/lib/migrations.cjs supabase/migrations/<file>.sql >> scripts/migrations.sha256`.
  A migration's own test file checks its own shape (transaction, functions, grants, `-text`) and must not assert where it sits in the list
  or what comes after it. A migration that was applied is never edited; a draft amended before it is applied needs its line updated.

## Password reset (`claude/password-reset`)

- `scripts/password-reset.test.cjs`: request route (same reply for known and unknown address, limits, bad bodies, no email/code/link in logs), limiter,
  page states, strength/rules, email render snapshots (`scripts/snapshots/password-reset-email/`, `UPDATE_SNAPSHOTS=1` regenerates; `-text` in .gitattributes).
- `scripts/password-reset-browser.cjs`: both real containers in Chromium with a synthetic Firebase SDK and a loopback endpoint; takes the 60 pictures in
  `docs/design/screenshots/password-reset/` (`LMS_COPY_SHOTS=1`). Needs `LMS_BROWSER_RUNTIME` and `LMS_CHROMIUM_EXECUTABLE`; esbuild is a devDependency (`LMS_ESBUILD_RUNTIME` only overrides it).
- SQL: `supabase/tests/demo-seed-8.sql` (fills under four server time zones).
- Not covered: a real inbox, a real Firebase link, Brevo click tracking, session revocation on a live provider.

## Reports (`claude/reports`)

- Last 4 weeks (`20261118120000`): in `supabase/tests/reports.sql` the month tests send the current month explicitly (no month now means the rolling window), fixtures hang on the later of the month start and the window start, and last-month fixtures sit early in last month so they are never inside the window on any day; a separate block (run off4) checks the window edges (a session and a homework exactly at the start are in, one second earlier is out), one missed session never flags and two do, Whole course and a month still work.
- `scripts/teacher-reports.test.cjs`: the contract, Cairo month choices, reason words, failure mapping, empty menu, locale parity and ruled-out words, the five routes and the middleware line.
- SQL suites `reports`, `reports-scale` and `reports-demo` (`LMS_SQL_ONLY=reports,reports-scale,reports-demo`); `reports-scale` is the listing-performance check for the large-space fixture and runs in the final full run.
- `scripts/teacher-reports-browser.cjs` (Chromium, the real middleware, the real components and stylesheet, synthetic data from `scripts/reports-fixture.cjs`): the five pages (Groups list, Group Report tab, Students Needs attention, Student marks, Course Results) in English and Arabic, light and dark, phone and desktop; no sideways scroll, 44px targets, 12px text, contrast; each section's error with Retry (`fail`, `fail-once`), empty states, and no layout shift while loading (`LMS_ONLY_STEPS` runs one step; `LMS_MATRIX=1` adds the screen matrix: both looks, both themes, both languages, both widths). Runtime: `LMS_BROWSER_RUNTIME=/c/Users/Sky-II-14600kf/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules`, `LMS_ESBUILD_RUNTIME=$PWD/node_modules`, `LMS_CHROMIUM_EXECUTABLE=$(ls -d ~/AppData/Local/ms-playwright/chromium-1243/chrome-win*/chrome.exe | head -1)`, after `npm run build`. Screenshots: `.local/teacher-reports-browser/screenshots`.
- The students, settings-groups and course-page harnesses serve the same fixture for the report routes.

## Live classes (`claude/online-class`, draft migration `20261119120000_live_class.sql`)

- SQL suite `live-class` (`supabase/tests/live-class.sql`, `LMS_SQL_ONLY=live-class`): who may open and start (the owner, the Group's assistant, an assistant of the run who is not on the Group, the Group's students, a student of another Group, another space, anon), the window edges (15 minutes before, 30 minutes after), cancelled and archived, waiting/ready/open, one room and one "Your class has started" per Session, the Group audit row, join rows, `live_class_joined` for staff only, attendance never written, notification links and currency, Own link Sessions unchanged, the demo v9 rows. The demo suites pin seed version 9 and 10 Sessions.
- `scripts/live-class.test.cjs` (in `npm test`): the shared rules, the provider settings, the token (HMAC checked, claims, no e-mail, 3-hour cap), the button sets against `infra/jitsi/jitsi.env.example` (no whiteboard for anyone), no Jitsi whiteboard in the infra files and `jitsi.sh check` refusing it, the meet host's nginx file (no access log, `Referrer-Policy: no-referrer` via `more_set_headers`) and the `jitsi.sh check`/`health` and runbook lines that require and test it, the token in `#jwt=` (no query string) for Open in a new tab and `test-token.sh`, the two web lines applied live on 2026-11-28 (`disableTileView`, `VIDEO_LAYOUT_FIT = "nocrop"`, exact text), no `tileview` in any button list and the students' exact eight buttons (no share screen, recording, whiteboard or moderator action), the large-video rule (`liveClassStage`) and the Chromium test of the browser hint, the IFrame API names the class page uses (only those of stable-11248-3), `./jitsi.sh health` run against stub `curl`/`docker`/`ss`/`openssl` (every line prints when checks fail, the summary, exit 1; skipped on Windows, it needs a POSIX shell), the Board's fixed 16:9 page, the Board page's gate (`live_class_joined`, 404 otherwise), its saved-board parser and that it sends nothing, the staff-only Board link, the pre-mark rule, the real middleware (exact paths, no-referrer, no-store), the handler gates, the provider seam (only two files mention Jitsi), the migration's shape and the locales.
- `scripts/live-class-browser.cjs` (Chromium; the real `LiveClassView` in the real teacher frame for staff and the real student shell for students, the real middleware, the real provider with a synthetic secret, a STUB `external_api.js` served for `https://meet.example.test`; nothing else leaves the machine): Start (the button and `?start=1`, the address cleaned, a reload does not start again), Join (moderator only for staff, staff-only buttons, students muted), waiting until the teacher starts (no meeting script loaded meanwhile), early, ended, cancelled, not allowed, not available, too many tries, a failed read with Retry, Leave and Join again (one new meeting from the new reply only), Open in a new tab (same room and token, `noopener noreferrer`, the meeting here closes, "Open it here instead"), "Open board" for staff only and no whiteboard button for anyone, the meeting script failing (Retry, Open in a new tab), the phone fit (the whole meeting between the sticky header and the bottom tabs), Arabic and dark; the large video (2026-11-28): a student is pinned to the teacher (already there, through other arrivals, a student speaking or sharing, an assistant's screen, the teacher leaving and rejoining, unpinned with no staff, never themselves) and staff are never pinned; the browser hint for staff on Firefox only (desktop English, phone Arabic; students never); the camera-blocked line for staff and students (phone and desktop, English and Arabic; brought on screen on a phone); the weak-upload line for staff after ~20 s of a poor figure (gone with the camera off; a student's page never reads the figure); 44 px targets and no sideways scroll on each. The stub's `window.__meet` plays the meeting (arrivals with roles only in `getRoomsInfo`, as in the real API). `LMS_MATRIX=1` adds the screen matrix: staff screens in Classic and New, students' screens in Classic only (the student shell has one look; `screen-matrix.cjs` takes a per-screen `looks`), light and dark, English and Arabic, phone and desktop: 104 pictures in `.local/design-screens/class-*`. Same runtime variables as the other harnesses, after `npm run build`.
- `scripts/live-class-board-browser.cjs` (Chromium; the real `Board` with the real language and theme providers, the real middleware; the page's server check is played by the fictional server from a harness cookie): students and unknown classes get 404; mouse drawing, Undo/Redo by button and key; pen pressure (wider when pressed harder); palm rejection (a touch while the pen is down, after a pen was used, or while it hovers draws nothing; a finger draws on a device with no pen, one finger at a time); eraser, colours and widths; pages, Clear page (asks), a reload keeps every page; Save picture (a 1600 x 900 PNG whatever the window, white behind the drawing and in erased places); resizing and rotating (narrow, short, phone portrait and landscape, back: the whole 16:9 page on screen and lines near all four edges still there, scaled); New board (asks, deletes storage); storage blocked (says so); Arabic and dark on a phone (the drawing area stays white); 44 px targets and no scroll; the Board sends no request. Pen and touch are synthetic Pointer Events, not a real tablet. `LMS_MATRIX=1` adds 24 pictures in `.local/design-screens/board-*` (both looks, themes, languages, widths). Same runtime variables, after `npm run build`.
- The Start/Join buttons and "Joined online" sit in screens whose harnesses are listed above; they are hidden there because those harnesses do not configure `LIVE_CLASS_*` (their logic is in `scripts/live-class.test.cjs` and the SQL suite).
- `scripts/teacher-attendance-browser.cjs` serves `GET /api/teacher/reports/groups` from `scripts/reports-fixture.cjs` (the Groups list's report line since `claude/reports`) and allows exactly that route in its "no other API" check.
- Listing-performance is not part of this track's final SQL run (no listing reads changed; owner, 2026-11-14): the run passes every other suite and script by name in `LMS_SQL_ONLY`.

- `scripts/ui-quick-fixes.test.cjs` (part of npm test): the five owner items of `claude/ui-quick-fixes` at unit level. `scripts/ui-quick-fixes-browser.cjs` (Chromium; `LMS_BROWSER_RUNTIME`, `LMS_CHROMIUM_EXECUTABLE`, a Firebase-mode build for fonts) takes the before/after pictures: teacher screens in the real frame against a fictional API, student pages from the real server components of `website-pages.tsx` rendered with a synthetic scope (no browser scripts, so live sections show their loading state). Its stylesheet takes only the fonts from the build. `LMS_SHOTS_AS=before` in a checkout of the base commit takes the "before" set; `LMS_ONLY_STEPS` runs one step.

## "My scope" (fix track 2a, `claude/fix-02a-my-scope`)

- `supabase/tests/my-scope.sql` (32 checks, `LMS_SQL_ONLY=my-scope`, about 60 s: it also runs the old per-row rules it compares with): structure and grants;
  39 callers x 8 tables, the new policies' rows equal the old expressions'; each my_* set equals its old helper on every row; anonymous refused; 312
  progress saves equal the old function's answers; no caller cache (a suspension or revocation in the same transaction takes effect at the next statement,
  forged settings change nothing); the hashed-SubPlan plan.
- `scripts/my-scope-proof.cjs` (on demand, not in the runner; needs the runner's template): the large fixtures, old rules (`supabase/tests/my-scope-before.sql`
  on a clone) vs new, the old server code (git `059d394`) vs the new through a PostgREST-shaped client, timings with an 8 s statement limit, EXPLAIN, the
  A2a-01 case, caller isolation on one connection. Steps: `MY_SCOPE_ONLY=apply,isolation,rows`, then `MY_SCOPE_REUSE=1 MY_SCOPE_KEEP=1` with `server`
  (`MY_SCOPE_PART=1/3` .. `3/3`), `explain`, `timings` (it writes progress, so after `server`), `too-large`. Each fits the 10-minute foreground limit.

## "My scope" for Groups, homework, exams and enrollments (fix track 2b, `claude/fix-02b-my-scope`)

- `supabase/tests/my-scope-2b.sql` (28 checks, `LMS_SQL_ONLY=my-scope-2b`, about 145 s: it runs the old functions too): structure and grants; the old
  helpers verbatim and the four big reads rebuilt by undoing the migration's edits (each checked by md5 against its old definition), under `*_before`
  names; 43 callers x 21 set/helper/policy comparisons; 6,192 reads as JSON (group_view, get_homework, homework_students, homework_portal, exam_portal,
  exam_student_list), each in a rolled-back subtransaction with a digest of what it wrote; no cache; the plans. Its fixture section is 2a's (copied) plus
  the `fixture-2b` part. The suite holds the migration's edits (`ms_edits`) and the old definitions' md5s (`ms_old_md5`) inline, and
  `supabase/tests/my-scope-2b-before.sql` holds the old definitions; if the migration's edited functions change, update all three together.
- `scripts/my-scope-2b-proof.cjs` (on demand): old vs new databases on the large fixtures; see its header and fixes/TRACK-02b-my-scope.md for the
  steps (`MY_SCOPE_ONLY`, `MY_SCOPE_LEVELS`, `MY_SCOPE_PART` for `rows`, `MY_SCOPE_REUSE`, `MY_SCOPE_KEEP`). Every step fits the 10-minute limit; run
  `rows` in four parts.

## Reports read only what they show (fix track 2c, `claude/fix-02c-reports`)

- `supabase/tests/reports-scope.sql` (12 checks, `LMS_SQL_ONLY=reports-scope`, about 200 s: it runs the old report functions too): the ten replaced
  functions side by side as `*_before` (verbatim from `20261117120000`); the fact functions unscoped, by Group, by student and active only against
  the old rows for every run and range; every report read as JSON for 18 callers, the Groups list in pages of 25 joined back. Its school builder
  (`-- school-begin` to `-- school-end`) is shared with the proof. `supabase/tests/reports-scope-before.sql` is the old functions for the proof;
  if the report functions change again, regenerate both from the migration text.
- `scripts/reports-scope-proof.cjs` (on demand): old vs new databases on Part 8's sizes (1 / 20 / 50 teachers, 10 Groups × 200 students, the same
  with 3 years). Steps `REPORTS_ONLY=build,apply,equiv,time`; run `equiv` one school at a time (`REPORTS_SCHOOLS`), the big ones in parts
  (`REPORTS_PART=1/4` …) so each step fits the 10-minute limit.
- `scripts/teacher-reports-browser.cjs` has a 60-Group step: 25 Groups per numbers read, the next pages as the list scrolls.

## The full-time rule and Protect answers (fix track 3, `claude/fix-03-full-time`)

- `supabase/tests/full-time-rule.sql` (33 checks, `LMS_SQL_ONLY=full-time-rule`): every private view keeps `security_invoker=true`; grants and definer settings of what `20261128140000` adds and
  replaces, the `protect_answers` column (every demo-fill exam reads back ON), save / clone / paper refusal, the two constants, the three-argument
  `homework_is_late`, the over gate on synthetic rows.
- `scripts/full-time-rule-concurrency.cjs` (two sessions, about 17 s; mapped to `exams`, `exams-student`, `homework-rules`, `full-time-rule`): the
  owner's proofs a to g (writing past the close, Protect OFF, kept answers, archive/unpublish refusals, starts after the close, the homework grace
  and solutions, the photo caps). It waits for a real 3 to 4 second window close; longer times are set on its synthetic rows.
- `scripts/full-time-rule-proof.cjs` (on demand): old (`supabase/tests/full-time-rule-before.sql`) vs new databases with the hosted limits. Steps
  `FTR_ONLY=build,apply,equiv,a6a10,a6a01,time`, `FTR_KEEP=1` keeps the databases; run `build,apply` first, then each step (each under 10
  minutes). If the migration's functions change, regenerate the before file from a database migrated through `20261128130000`.
- `scripts/homework-rules-concurrency.cjs` steps 5 and 6 wait past the end of the 30-minute grace (the rule changed in track 3).

## Lesson editor (`claude/lesson-editor-01`, draft migration `20261212120000_lesson_editor.sql`)

- `supabase/tests/lesson-editor.sql` (43 checks, rolled back, every identity a Firebase identity), registered as `lesson-editor`: exactly
  three foreign keys reference a part; refused for an assistant, a space teacher who does not teach the course, another school's teacher (also
  naming their own course), a student and anonymous; a stale or missing version, options, a part of another course or one already gone; an
  archived course (with its reason, before a stale version); each blocker with its reasons and counts (`student_progress`; `homework`, a draft
  counting; `student_work` and `homework` with the homework counted once across two versions; two blockers together) and nothing changed by a
  refusal; a course editor deletes an empty part and the instructor a published part with a video and a file (the files go with it); the
  uploads are left for `archive_unused_lesson_upload`, which refuses while they are referenced or for anyone but the uploader and archives
  them after; and `create_segment`, `edit_segment` (the part publishing rule), `attach_resource`, `remove_resource`, `reorder_segments`,
  `edit_lesson`, an unknown action and an assistant's create all behave as before.
- Run: `LMS_SQL_ONLY=lesson-editor,lesson-publish,lessons,course-content-tree node scripts/exam-sql-local.cjs --postgres`, then once, at the
  end, the full `node scripts/exam-sql-local.cjs --postgres`. The template replays every migration, this one included, so a passing run also
  proves it applies on top of `20261128140000_full_time_rule.sql`.
- `node --test scripts/lesson-editor.test.cjs` (part of `npm test`): the migration's shape and registry line, that removing the
  `delete_segment` block gives back the `20261110120000` function exactly, every foreign key handled; the page route and API through the REAL
  `middleware.ts` (exactly those paths, no referrer, no caching); the editor's requests (only the listed actions, each builder's payload
  against the real contract and route filter, Publish / Unpublish through the Content route); video link reasons; file limits; the read and
  the read-only states through the real service on a fake client; the reply mapping; every string in English and Arabic; the Content section's
  link and menu item; the editor outside the Settings sub-navigation.
- The migration registry gained one line (`scripts/migrations.sha256`) and `.gitattributes` one `-text` line. No other test lists migrations
  any more (see "Resource limits and the migration registry").
- `scripts/teacher-lesson-editor-browser.cjs` (Chromium, run by hand; `source .local/pa-env.sh`, a Firebase-mode build for the fonts): the real
  editor, Content section and student part view behind the real middleware, a fictional loopback server answering with the database's codes,
  the real contract, route filter and reply mapper, the real `uploadLessonFile` with the real byte check, and the real `studentLessonPage` and
  `LessonTabs` for the student. It adds parts, refuses bad links with their reasons, sets a YouTube and a Vimeo link, uploads an MP4, a PDF and
  covers, publishes parts (an empty one is refused at the part) and the lesson, reorders, deletes an empty part, sees the refusal for a part a
  student started, checks the cleanup of every upload a change leaves unused, a stale save with Reload and the typing kept, a failed upload and
  a wrong file, the read-only and archived states, the lesson list opening the first published part, and the student part page showing the
  video, the notes and the file. Desktop and phone, English and Arabic, Classic and New. Screenshots: `docs/design/screenshots/lesson-editor/`.

## Student join page (`claude/join-page-01`, no migration)

- `node --test scripts/join-page.test.cjs` (part of `npm test`; static and pure, no git needed): both pages render the rebuilt component and
  the retired file is gone (nothing imports it); the join page's server checks; the `administer` actions and arguments, one `requestId` per
  attempt, the busy guard, Refresh status, Home and My requests, 25 a page; `join.link_failed` for 400, 403 and 404 and a plain sentence with
  Retry otherwise; every `join.*` / `access.*` string in both languages with the same placeholders, and no English written into the component;
  the `/join/<token>` middleware rule unchanged, run through the real `middleware.ts`; the status and alert roles and the focus.
- `scripts/student-administration.test.cjs` and `scripts/teacher-students.test.cjs` assert what they did before; only the module path the
  first mocks and the file the second reads changed.
- `scripts/student-access-browser.cjs` (Chromium, run by hand; `source .local/pa-env.sh`, and a build for the font faces in `.next`): repaired.
  Its fixture has a `LoadingProvider` (inside the auth provider, as in the app), its CSS comes from `scripts/harness-css.cjs`, esbuild from the
  repository's `node_modules`, and its wording checks match the new sentences exactly. Playwright's fake clock (used to skip the 61 s resend
  wait) belongs to the whole browser context and stops the loading overlay's timers, so after that step the run goes on in a fresh context with
  the same cookies and storage. 14 steps: sign-in and sign-up keep the link, a request sent once and then pending, already enrolled, approved
  but not open, a rejection and its reason, Retry after an outage, a late reply for another link, the link failure, an invite accepted once
  (focus on the result, Home link), My requests paging, desktop and phone × English and Arabic × light and dark with no overflow and 44 px
  targets, sign-out and sign-in again. Screenshots: `docs/design/screenshots/join-page/`.
- The no-git check, as staging runs it: `git archive HEAD | tar -x -C <tmp>`, link `node_modules`, put a `bin` folder of symlinks to
  `/usr/bin` without `git` first on `PATH` (or as the whole `PATH`), and run `npm run check` there: 0 failures, and only the git tests skip,
  each with its reason.


## The Helper (`claude/helper-01`, draft migration `20261213120000_helper.sql`)

- `supabase/tests/helper.sql` (51 checks, rolled back, every identity a Firebase identity), registered as `helper`: the table, its
  constraints and RLS policy; grants (select only for `authenticated`, nothing for `anon`, no direct insert/update/delete); the function
  ACLs and settings; `anon` refused; a teacher writes and reads only their own row, a null outcome deletes it, bad values are refused
  (23514/23502); another person's row is invisible; demo Fill resets the owner's `first_run` row only, Clear leaves it, version 10.
  The seed-version pins in the demo suites moved 9 → 10.
- Run: `LMS_SQL_ONLY=helper node scripts/exam-sql-local.cjs --postgres` while working (plus the demo suites when the seed changes), then
  once, at the end, the full run.
- `node --test scripts/helper.test.cjs` (part of `npm test`; static and pure, no git needed): the migration's registry line, LF, one
  transaction, the table, policy and grants; `demo_fill_core` and `platform_demo_status` equal the `20261119120000` bodies once the one
  added statement is removed and 10 set back to 9; the version agrees in SQL, `latestDemoSeedVersion` and DEMO_DATA.md; every tour has 2
  to 5 steps and every target exists as a `data-tour` in `frontend/` or `app/`; every Helper string in English and Arabic with the same
  placeholders, Arabic text in Arabic, no forbidden term, `helper.soon` gone, no unused string; `tourFor` maps each page address;
  `PageHeader`, the phone header, Take attendance and Settings render the "?" only through `HelpButton` (a tour with something on screen);
  the provider only in the teacher frame; the dialog, Escape-as-Skip, Tab trap, inert page and focus return; the animation values,
  transform and opacity only, and the reduced-motion rule; the first-run read, the write route and its input, the middleware line, and
  the account button.
- `scripts/teacher-attendance.test.cjs`: the "?" pin now expects the visible button (it pinned the hidden stub).
- `scripts/teacher-helper-browser.cjs` (Chromium, run by hand; `source .local/pa-env.sh`, a Firebase-mode build for the fonts; CSS from
  `scripts/harness-css.cjs`): the real teacher frame, Home, a Group page, Take attendance and Settings > My account behind the real
  middleware, synthetic loopback data. The first run on Home (welcome, every step, Done stores `done`, focus to the heading), the "?" tours
  on a Group page and Take attendance (store nothing, focus back to the "?"), Skip, Escape and Not now, in English and Arabic × light and
  dark × phone and desktop × Classic and New; then the Tab trap and the green dim, a failed write (no error, not again in the tab, a new
  tab asks again), the account button in both languages on phone and desktop with its two errors, reduced motion (fades only) and normal
  motion (glide and rise), and no "?" on a page without a tour. Each step checks the words, Step N of M, the spotlight on the target, the
  target on screen, focus in the box, the page inert, Arabic button order, 48 px buttons, and that the box never covers the target (a
  target taller than the screen keeps its top in view). 73 steps. Screenshots: `docs/design/screenshots/helper/`.

## Moving a student (`claude/student-move-01`, migration `20261214120000_student_move.sql`, applied on dev)

- `supabase/tests/group-move.sql` (82 checks, rolled back, every identity a Firebase identity), registered as `group-move` before
  `live-class`: the read's privileges and settings; what it lists (the run's other Groups the caller manages, counts, the next Session,
  canMove and its reason) and whom it refuses; every refusal of a move (SQLSTATE and message); the move (both versions, both history rows,
  the reason); a repeated move; past attendance, upcoming Sessions, a Session in progress, Take attendance, the live class, a per-Group exam
  window and a try in progress, homework, reports, notices and capacity after a move; demo seed 11 Fill and Clear; the exam warning's
  data; a moved-out student leaves the old Group's Needs attention list and the Groups list's count, keeps its history (owner, 2026-12-13).
- `reports.sql`: its moved student C now leaves the Saturday group's Needs attention (2, not 3). `reports-scope.sql`: the two reference
  copies (`report_group_before`, `report_groups_before`) get the same one condition, so the comparison still checks only the scope change.
- The demo suites' seed-version pins moved 10 → 11; Clear removes one more recorded row (the moved student's new membership); the
  demo Groups' past Sessions list 13 and 15 students.
- Run: `LMS_SQL_ONLY=group-move,groups-attendance,helper,live-class,reports,reports-scope,reports-demo,demo-students,demo-homework node scripts/exam-sql-local.cjs --postgres`
  while working, then once, at the end, the full run.
- `node --test scripts/student-move.test.cjs` (part of `npm test`; static, no git): the migration's registry line, LF, one transaction,
  only the read and the two demo functions change (`group_command` untouched), the read's privileges; `demo_fill_core` and
  `platform_demo_status` equal the `20261213120000` bodies once the move block is removed and 11 set back to 10; the groups route and
  service on a fake database: the `move-targets` view, the move, the repeated move's "already moved" answer, each refusal's status and
  reason; every reason's words in English and Arabic with the same placeholders.
- Base: this branch is rebased onto `9cbced3` (`claude/fix-report-reasons-div0`, which sits on `315da50`): one line `e63af0a` -> `315da50`
  -> `9cbced3` -> track M. `20261215120000_report_reasons_div0.sql` is the base's, so `reports` and the reports parts of `group-move`
  no longer fail on the in-memory runner (PGlite 0.5.8, PostgreSQL 18). Both migrations are applied on dev; neither file changed in the rebase.
- Counts after the rebase: `npm run check` 981 tests, 981 pass, 0 fail, 0 skipped, lint 0 errors and 3 warnings; the staging-layout run
  (`git archive HEAD`, no `.git`, no git on PATH) has 0 failures.

## Website, custom domains and the stage selector are off (`claude/fix-11-website-off`, migration `20261216120000_website_off.sql`, applied on dev)

- A2b-10: `/t/...`, `/api/teacher/website` and `/api/student-academics` answer 404 in every mode (middleware and the route files);
  the migration revokes ten functions and `USAGE` on `website_public` from the client roles. Details and the restore list:
  `docs/ai/fixes/TRACK-11-website-off.md`.
- `node --test scripts/website-off.test.cjs` (15 tests, in `npm test`). `supabase/tests/website-off.sql` (33 checks), registered before `group-move`;
  passes on both runners.
- **The suites that exercise the website, domain and stage-preference BODIES as `anon` or `authenticated` start with the migration header's restore
  list** (`teacher-websites`, `website-domains`, `academic-programs-stages`, `platform-admin-provisioning`: inside their transaction;
  `website-concurrency`, `domain-concurrency`, `academic-programs-concurrency`: in their throwaway clone). A new suite that calls one of the ten
  functions as a client role must do the same; `website-off` proves the closed state.
- Run: `LMS_SQL_ONLY=website-off,teacher-websites,website-domains,academic-programs-stages,platform-admin-provisioning` (the races follow their suites).

## Reports never divide by zero (`claude/fix-report-reasons-div0`, migration `20261215120000_report_reasons_div0.sql`, applied on dev)

- PostgreSQL 18 (the in-memory runner, PGlite 0.5.8) plans a SQL function's body with its argument values as constants, so
  `private.report_reasons` folded `round(100.0*ex_score/ex_max)` before its `where ex_max>0`: every student with no marked exam raised
  "division by zero", and `reports` failed on that runner. PostgreSQL 17 (`--postgres`, 17.10 locally) was not affected.
- `supabase/tests/report-reasons-div0.sql` (8 checks), registered before `live-class`: ex_max 0 by constants and per row, the low-exam
  percentage as before, the function's settings and privileges. Before the migration it fails on PostgreSQL 18 ("division by zero") and on
  PostgreSQL 17 (the divisor check). `node --test scripts/report-reasons-div0.test.cjs` (in `npm test`): the body equals the
  `20261118120000` body except the divisor; the latest `report_reasons` divides by no bare column.
- Run: `LMS_SQL_ONLY=report-reasons-div0,reports,reports-demo,reports-scope` on both runners (with and without `--postgres`).

## The legacy exam system is removed (`claude/fix-10-legacy-exams`, migration draft `20261217120000_legacy_exams_drop.sql`)

- Proof of the removal: `supabase/tests/legacy-exams-dropped.sql` (30 checks, registered before `group-move`; rolls back) and
  `node --test scripts/legacy-exams-dropped.test.cjs` (9 tests, static, no git, in `npm test`). Details and every changed or deleted assertion:
  `docs/ai/fixes/TRACK-10-legacy-exams.md`.
- The runner counts `private.exam_attempts` (it counted `public.assessment_attempts`). The suites `exam-attempts-results`, `exam-authoring` and
  `exam-completion`, and the unit tests `exam-runner.test.cjs` and `exam-security.test.cjs`, and the scripts `exam-concurrency.cjs` and `exam-deadline.cjs`
  are deleted; the new exams are tested by `exams*`, `exam-*` races listed in `RACES`, and `scripts/exams-concurrency.cjs`.
- Run: `LMS_SQL_ONLY=legacy-exams-dropped,authorization,hardening,direct-access-closed,exams,lessons,notifications-support,student-administration,teacher-websites,firebase-identity,demo-clear-robust,demo-students`.
- `shared/contracts/database.types.ts` was edited by hand (CLI unavailable); `teacher-foundation.test.cjs` pins it by hash in `track10`.

## The lock set of the course-run row and the Group rows, part D1 (`claude/fix-05a-run-locks`, migration draft `20261218120000_run_locks.sql`)

- Proof: `supabase/tests/lock-set-run.sql` (52 checks, registered after `group-move`, before `live-class`; rolls back; pins each function's ordered lock statements and
  the eleven grants, then behaviour), the race `scripts/run-locks-concurrency.cjs` (24 two-connection proofs with measured waits; in `RACES`; mapped by `RACE_SUITES` to
  `lock-set-run`, `groups-attendance`, `student-administration`, `group-move`, `live-class`) and `node --test scripts/run-locks.test.cjs` (9 static tests, no git, in `npm test`).
  `LMS_LOCKS_MEASURE=1` makes the race print the waits and assert nothing (this is how the "before" numbers were taken on the previous migrations).
- Existing tests changed, each because a wait was deliberately removed: `exams-concurrency` (a session move no longer waits for an exam start), `group-concurrency` and
  `group-notification-concurrency` (a Group read locks the Group only when a schedule is due, so the test makes one due; the suspension test holds the run with `staff`, as a one-off no
  longer takes the run), `legacy-exams-dropped` (two `exam_*` md5 pins). `group-move` is not edited. Details: `docs/ai/fixes/TRACK-05-locks.md`.
- Run: `LMS_SQL_ONLY=lock-set-run,groups-attendance,group-course-run,group-notifications,student-administration,group-move,live-class,homework,homework-rules,homework-move,exams,exams-student,full-time-rule,legacy-exams-dropped,exams-concurrency,group-concurrency,group-notification-concurrency`.

## The lock set of the course row and the content rows, part D2 (`claude/fix-05b-content-locks`, migration draft `20261219120000_content_locks.sql`)

- Proof: `supabase/tests/lock-set-content.sql` (51 checks, registered after `lock-set-run`, before `live-class`; rolls back; pins each function's ordered lock statements, its md5 and its grants, then behaviour), the race
  `scripts/content-locks-concurrency.cjs` (33 two-connection proofs with measured waits; in `RACES`; mapped by `RACE_SUITES` to `lock-set-content`, `lessons`, `lesson-covers`, `chapter-metadata`, `course-content-tree`, `lesson-publish`,
  `lesson-editor`, `my-scope`, `academic-programs-stages`, `student-administration`) and `node --test scripts/content-locks.test.cjs` (8 static tests, no git, in `npm test`). `LMS_LOCKS_MEASURE=1` prints the waits and asserts nothing
  (how the "before" numbers were taken on the parent migrations).
- Existing tests changed: `lesson-concurrency` (an unpublish no longer waits for a student's progress save, A2a-08) and D1's `run-locks.test.cjs` (it no longer pins its migration as the last one). The lesson editor and lesson publish suites,
  `group-move` and every other lesson or course-content race pass unchanged.
- Run: `LMS_SQL_ONLY=lock-set-content,lessons,lesson-covers,chapter-metadata,course-content-tree,lesson-publish,lesson-editor,my-scope,academic-programs-stages,student-administration,group-move,lock-set-run`.

## Time limits and notification fan-out (`claude/fix-06-time-limits-fanout`, migration draft `20261220120000_time_limits_fanout.sql`)

- Proof: `supabase/tests/time-limits-fanout.sql` (30 checks, registered after `lock-set-content`, before `live-class`; rolls back; pins the `proconfig` of the 70 functions, the md5 of the eleven new or replaced functions, the closed
  grants, then behaviour with small synthetic data: inline at 3 students, a job at 212, two drain batches, a replayed job, a lesson and a course announced once, an enrollment approved once); the races `scripts/time-limits-concurrency.cjs` (a row
  lock held 4.5 s; each of Groups, enrollment, homework, exams, lessons and the worker is refused with `55P03` after about 3 s; `LMS_LIMITS_MEASURE=1` prints and asserts nothing) and `scripts/fanout-proof.cjs` (62 lessons x 300 and 3,000
  students, Group edit at 30/300/3,000, class start at 3,000, lesson x3, 10 reschedules, suspend and reactivate; `LMS_FANOUT_MEASURE=1` prints only, `LMS_FANOUT_SMALL=1` is a quick 30/210/450 run) are in `RACES` and mapped in `RACE_SUITES`; and
  `node --test scripts/time-limits.test.cjs` (16 static and mock tests, no git, in `npm test`: the migration, the 503 + `Retry-After` + English or Arabic answer, every route wrapped, the worker's bound).
- Existing tests changed (each listed in `docs/ai/fixes/TRACK-06-time-limits-fanout.md`): `lock-set-run.sql`, `lock-set-content.sql`, `legacy-exams-dropped.sql` (12 md5 lines), `student-administration.sql`, `live-class.sql`, `group-notifications.sql`
  (the reschedule delivery now appears after 2 minutes), `notifications-support.sql`, `group-notification-concurrency`, `content-locks.test.cjs`. A migration that replaces any of the 70 functions must set `lock_timeout` again and update these pins.
- Run: `LMS_SQL_ONLY=time-limits-fanout,lock-set-run,lock-set-content,legacy-exams-dropped,group-notifications,notifications-support,live-class,group-move,student-administration`, then the races by name.

## Enrollment and report rules (`claude/fix-07-enrollment-reports`, migration draft `20261221120000_enrollment_reports.sql`)

- Proof: `supabase/tests/enrollment-reports.sql` (80 checks, registered before `live-class`; rolls back; passes on PGlite and on `--postgres`; synthetic data only: the periods trigger, suspend then reactivate keeps the student page's homework
  and exams, the former Group (returned, full, archived, none), removed and suspended students, open homework, Missed N by Group for a student who moved, the link rules, ask again, the reason hidden, the `student` read and a keyset walk,
  refusals counted until `PT429`); the race `scripts/enrollment-reports-concurrency.cjs` (a refused assistant is not blocked behind a held run lock; a second teacher still queues; reactivation against a Group edit in both orders, no deadlock;
  `LMS_ENROLL_MEASURE=1` prints and asserts nothing) is in `RACES` and mapped in `RACE_SUITES` to `enrollment-reports,student-administration,group-move,lock-set-run`.
- Existing tests changed (each listed in `docs/ai/fixes/TRACK-07-enrollment-reports.md`): `student-administration.sql`, `demo-students-screen.sql`, `lock-set-run.sql` (one pin moved), `reports.sql`, `reports-scope.sql`, four race scripts,
  and the node tests that pin the contract, the runner lists, `READS` and the Track 06 hash pin (now `track07`).
- A test that builds enrollments with triggers off (`reports-scope.sql`) must insert the `private.enrollment_periods` rows itself.
- Run: `LMS_SQL_ONLY=enrollment-reports,student-administration,lock-set-run,reports,reports-scope,group-move,demo-students-screen,time-limits-fanout`, then the races by name.

## The worker, the poll and retention (`claude/fix-08a-worker`, migration draft `20261222120000_worker_retention.sql`)

- Proof: `supabase/tests/worker-retention.sql` (95 checks, registered before `live-class`; rolls back; synthetic data only: the pins, a notice that opens nothing, the `count` action, the closed flag, a 200 claim and `release`, retention, the Storage list, the stats); the races
  `scripts/notification-bell-proof.cjs` (the Part 7 poll timing at 292 and 1,168 rows and on page 6; `LMS_BELL_MEASURE=1` prints and asserts nothing, which is how the "before" numbers were taken) and `scripts/worker-retention-concurrency.cjs` (two workers claim 200 and 200 with no job twice, two
  workers start retention, a student's row held while retention runs, 12,000 old notices in bounded calls), both in `RACES` and mapped in `RACE_SUITES`; and `node --test scripts/worker.test.cjs` (25 tests, in `npm test`: the loop and its 200 and 20, the 401 and 403 rule, retention and Storage from the loop,
  the status file, the watchdog, and `infra/monitor.sh` and `infra/alert.sh` with stand-in `docker` and `curl`; the shell tests skip where bash is missing and use no git).
- Existing tests changed (each listed in `docs/ai/fixes/TRACK-08a-worker-retention.md`): `time-limits-fanout.sql` (74 functions carry `lock_timeout`, the new worker md5), the suite-order regular expressions of `content-locks.test.cjs`, `run-locks.test.cjs` and `time-limits.test.cjs`, and the `track08a` pins of `teacher-foundation.test.cjs`.
- A migration that replaces `notification_command` or `notification_worker` must set `lock_timeout` again and move the md5 pins of `worker-retention.sql` and `time-limits-fanout.sql`. Run `LMS_SQL_ONLY=worker-retention,time-limits-fanout,notifications-support,group-notifications,live-class,demo-notifications`, then the races by name.

## Support, push ownership, e-mail and the password-reset limit (`claude/fix-08b-support-push-email`, migration draft `20261223120000_support_push_email.sql`)

- Proof: `supabase/tests/support-push-email.sql` (65 checks, registered before `live-class`; rolls back; synthetic data only; passes on PostgreSQL 17 and PGlite 18); the race `scripts/support-proof.cjs` (the endpoint take-over, the staff notices, the audit rows, and the assignee timing at 20,007 profiles; `LMS_SUP_MEASURE=1` prints and
  asserts nothing, which is how the "before" numbers were taken; `LMS_SUP_SMALL=1` uses 2,000 profiles), in `RACES` and mapped in `RACE_SUITES`; `node --test scripts/support-push-email.test.cjs` (the migration shape, contract, registrations, env example, limiter),
  `scripts/deploy-check.test.cjs` (the deploy check with a stand-in `docker`; shell tests skip where bash is missing, no git), and the new cases in `scripts/password-reset.test.cjs` and `scripts/teacher-invitation.test.cjs`.
- Existing tests changed (each listed in `docs/ai/fixes/TRACK-08b-support-push-email.md`): `notifications-support.sql` (takeover allowed, mutation audit count), `time-limits-fanout.sql` (76 functions), `worker-retention.sql` (three md5 pins), the 429 cases of the two mailer tests, the event count of `communications.test.cjs`,
  the suite-order regular expressions, and the `track08b` pins of `teacher-foundation.test.cjs`.
- A migration that replaces `support_command`, `notification_command`, `notification_link`, `notification_opens` or `platform_record_invitation_delivery` must set `lock_timeout` again (where listed) and move the md5 pins of `support-push-email.sql` and `worker-retention.sql`.
  Run `LMS_SQL_ONLY=support-push-email,notifications-support,worker-retention,time-limits-fanout,teacher-invitation-delivery,live-class,group-notifications`, then `support-proof` by name.

## Other single fixes (`claude/fix-12-single-fixes`, migration draft `20261224120000_single_fixes.sql`)

- Proof: `supabase/tests/single-fixes.sql` (93 checks, one labelled line per finding in a temp table, registered last in `SUITES`; rolls back; synthetic data only), the race `scripts/single-fixes-proof.cjs` (A0-09: a student's answer save behind a held rename, and eight students saving while the teacher renames; it prints
  `PROOF ...` lines and asserts the fixed behaviour only when the fix is in place), in `RACES` and mapped in `RACE_SUITES`; `node --test scripts/single-fixes.test.cjs` (the runner is UTC, the migration shape).
- **The "before" column** is taken on the parent's migrations with `LMS_SF_OBSERVE=1 LMS_SQL_ONLY=single-fixes-proof node scripts/exam-sql-local.cjs --postgres`: the race then runs the suite with every difference recorded (`OBSERVE label | got | want | ok or DIFFERENT`) and stops nothing.
- Existing tests changed (each listed in `docs/ai/fixes/TRACK-12-single-fixes.md`): `course-content-tree.sql` (an archived course's lesson edit is now refused), `chapter-metadata.sql`, `milestone2-concurrency.cjs` (no chapter type or number in the request), `exams.sql` (the late save is returned), `my-scope-2b.sql` (the old copy of
  `homework_enrolled` carries the A5-07 rule), the md5 and lock pins of `legacy-exams-dropped.sql`, `lock-set-run.sql` and `lock-set-content.sql`, and the `track12` pins of `teacher-foundation.test.cjs`.
- A migration that replaces `exam_save`, `exam_work`, `exam_lifecycle` or `edit_learning_content` must move those pins and set `lock_timeout` again. `listing-performance` already failed on the parent (its check that `student_administration` has only `search_path` in `proconfig`, since track E) and stays out of the full run.
  Run `LMS_SQL_ONLY=single-fixes,exams,exams-student,homework,homework-rules,lessons,groups-attendance,lock-set-run,lock-set-content,legacy-exams-dropped,time-limits-fanout,my-scope-2b,course-content-tree,chapter-metadata`, then `single-fixes-proof` by name.

## Demo polish (`claude/fix-13-demo-polish`, migration draft `20261225120000_demo_polish.sql`)

- Proof: `supabase/tests/demo-polish.sql` (registered in `SUITES` after `single-fixes`, before `live-class`; rolls back; synthetic data; passes on PostgreSQL 17 and PGlite 18) and `node --test scripts/demo-polish.test.cjs` (migration shape, registrations, the Refresh words in en and ar).
- Seed version 12 moved many demo expectations (versions, 44 fewer recorded rows, text-only photos, the notices); each is listed in `docs/ai/fixes/TRACK-13-demo-polish.md`. A change to the demo seed runs `LMS_SQL_ONLY=demo-polish,demo-clear-robust,demo-students,demo-notifications,demo-students-screen,course-content-tree,demo-homework,homework-correct,homework-rules,exams-demo,exams-student,demo-seed-8,reports-demo,helper,live-class,group-move`.


## Cleanup (`claude/fix-14-cleanup`, migration draft `20261226120000_cleanup.sql`)

- Proof: `supabase/tests/cleanup.sql` (23 checks; registered FIRST in `SUITES`, because tests pin that `live-class` is last and that `'single-fixes','demo-polish','live-class'` end the list; passes on PostgreSQL 17 and PGlite 18) and `scripts/teacher-foundation.test.cjs` (the `track14` pin: 83 baseline files stay deleted, 20 edited files keep their hash).
- Deleting code: run `npm run check` (1012 tests) and the staging-layout run; the import walk is described in `docs/ai/fixes/TRACK-14-cleanup.md`. A baseline file that a later track deletes or edits needs an entry in `track14` (a `null` hash means "stays deleted").
- "Both optimized Firebase/Supabase and Clerk fallback builds are required" (see "Application checks" above) no longer applies: Prisma, the account sync and the Clerk pages are gone, so only the Firebase/Supabase build is a build to verify.
- The full SQL run now includes `listing-performance` again (66 suites and 30 races passed on the last full run).

## The move screen (`claude/move-student-v1`, no migration)

- `node --test scripts/move-student-screen.test.cjs` (part of `npm test`; static): what the dialog reads and sends against the existing contract (the read's section and `userId`, the move's payload with the
  read's version, a reason only when typed, at most 1000 characters), the four owner rules, a Group that cannot take the student cannot be chosen, "already moved" as success, each refusal's sentence, the 403
  reason, who is offered the move, and every string in English and Arabic with the same placeholders and in teacher words.
- `scripts/teacher-move-student-browser.cjs` (Chromium, the real middleware, the real components and stylesheet, a fictional `/api/study-groups` with synthetic data; 10 steps): the two menu items; the dialog
  with only the Groups the database listed, Full and Archived shown with their reason, Move waiting for a choice, the version of the dialog's read and the trimmed reason in what is sent; Cancel and Escape
  send nothing and give the focus back; the keyboard (one tab stop, arrows skip a Group that cannot take the student, Space chooses, Enter in the reason sends nothing); the exam warning; nothing to move
  to, no access any more, a failed read with Try again, a 403 with no retry, a 409; each refusal's sentence, the list read again after "full" and "archived", Reload, a lost reply that is not sent again,
  "already moved" as success; who is offered the move; phone sheet in English and Arabic (inside the screen, Move and Cancel visible without scrolling, 44 px targets, 12 px text, no sideways scroll,
  mirrored); dark in both looks; with `LMS_MATRIX=1` every look, theme, language and width with contrast, target and overflow measurements. Same runtime as the other harnesses
  (`LMS_BROWSER_RUNTIME`, `LMS_ESBUILD_RUNTIME`, `LMS_CHROMIUM_EXECUTABLE`, a Firebase-mode build for the fonts); `LMS_ONLY_STEPS` runs matching steps.
- Changed elsewhere: `scripts/teacher-settings-groups.test.cjs` (the screens now call `transfer`, so the pinned command list gains it and its "is not called" line goes) and
  `scripts/teacher-settings-groups-browser.cjs` (the row menu's name is "Actions for {name}"); `scripts/teacher-foundation.test.cjs` pins the two locale files again (layer `moveStudent`).
- No SQL changed, so no SQL suite is affected; the database side stays `supabase/tests/group-move.sql`.


## Teacher pages speed and trusted issuers (`claude/speed-pages-v1`, drafts `20261230120000_teacher_pages_speed.sql` and `20261230130000_trusted_issuers.sql`, not applied)

Measure first. The tools are local and use nothing real:

- `node scripts/speed/measure.cjs` (a production build against `scripts/speed/fake-supabase.cjs`, 25 ms per call, 120 ms for the token check) counts the calls each page and API request makes.
  The fake answers `my_scope`, `current_viewer` and `group_recent_sessions`; `SPEED_FAKE_NO_NEW_FUNCTIONS=1` makes it answer the last two as a database without the migration would (404, PGRST202).
- `node scripts/speed/sql-pages.cjs [--groups K] [--runs M] [--compare before.json]` clones the migrated template database on the disposable local PostgreSQL and times each page's database calls
  (`supabase/tests/teacher-pages-benchmark.sql`: 60 decoy spaces, a teacher with two spaces, rolled back) with the number of functions each call ran (`pg_stat_xact_user_functions`; counts are exact, times
  are database time only).
- Measured: every request asked who is signed in with two calls in a row (`current_profile_id`, then a `profiles` read); Home read the first sessions of up to 10 Groups with one call each; the metrics
  call of Home ran `can_support_offering` once per run of the teacher (109 functions and 9.0 ms for 2 runs, 529 and 38.0 ms for 32 runs); the attendance roster was read one page after another.
  The SQL of the pages themselves is small (Home's 19 calls take about 55 ms together, none over 9 ms).
- Fixed (same rows, same access rules): `current_viewer()` (one call); `group_recent_sessions(uuid[])` (one call for up to 10 Groups, a refusal for any Group refuses the call, as the single calls would);
  offerings and metrics ask `my_supported_offerings()` once (13 functions and 3.3 ms whatever the number of runs); the roster is read four pages at a time after the first. Against the fictional services:
  Home 22 to 16 upstream calls (307 to 279 ms), a page 7 to 6 (233 to 198 ms), an API call 3 to 2 (217 to 192 ms). Without the migration the app behaves exactly as before: a missing function
  (PGRST202, 42883) falls back to the old calls and is remembered for 60 seconds so the miss is not paid on every request; a refusal is never remembered or retried.
- `supabase/tests/teacher-pages-speed.sql` (31 checks): the new calls against the old behaviour person by person with a Supabase and a Firebase sign-in, 128 session-read cases, the previous
  `student_administration` rebuilt from the new one by putting its two lines back. `scripts/teacher-pages-speed.test.cjs` (15 tests): the migration's shape and that all else in `student_administration`
  is byte-identical to `20261221120000`, the lookup and read fallbacks, the Home and attendance source guards. `scripts/teacher-attendance-browser.cjs` has a step for the long list (130 students, 150 ms per call:
  about 700 ms against at least 900 ms one page after another). `scripts/teacher-foundation.test.cjs` pins `server/services/groups.ts` and `database.types.ts` again (layer `pagesSpeed`).
- Trusted issuers: `supabase/tests/trusted-issuers.sql` (51 checks): the seeded table equals what migration 12 trusted; `is_trusted_identity_token()` gives migration 12's answer for 360 combinations of claims;
  a new Firebase project is trusted, onboards and revokes; a switched-off project stops at once and comes back when switched on; with the Supabase issuer off a new Supabase account gets a profile
  but no identity and an existing one is nobody; the guard keeps one active Firebase issuer; no API role can read or change the table; no function holds an issuer literal. `scripts/trusted-issuers.test.cjs`
  (7 tests) pins the file's shape. Cost: 8 microseconds more per `current_app_user_id()` call (59 against 51) because the trust check now reads a one-row-per-issuer table.

## V1 security review (`claude/security-v1`, no migration)

- `docs/ai/SECURITY-REVIEW-V1.md` lists what was checked and the findings. The database checks are one-line `pg_catalog` queries on a throwaway clone of the template database (definers without an empty
  `search_path`, anything executable by `anon` or `PUBLIC`, tables without row level security, direct write grants, `using (true)` policies, `auth.uid()`, storage policies), plus a probe that counts the rows of every table
  with an `organization_id` that a member of one space can see in another (0 in 14 tables for three people). Re-run them before a release; a new migration can break any of them.
- `npm audit --omit=dev` must show no critical or high finding except the one in `SECURITY-REVIEW-V1.md` (zod, M-2).
- `scripts/security-review.test.cjs` (5 tests): the bounded body reader and its two users, no unbounded body read under `server/` or `app/`, Next 15.5.31 or later, no key-shaped string in the sample env files.

## Matrix alerts (`claude/matrix-alerts-v1`)

`scripts/matrix-alerts.test.cjs` (part of `npm test`; needs bash and curl): `infra/alert.sh` and `infra/monitor.sh` run with the real `curl` against a mock
homeserver on 127.0.0.1, with stand-in `docker` and `df`. No real server or token.

## Staff permissions

`LMS_SQL_ONLY=staff-permissions` runs `supabase/tests/staff-permissions.sql` (each switch allowed and refused, presets, scope, owner/admin rules, invitations)
and `scripts/staff-permissions-landing.cjs`, which builds a database from the migrations before `20261231140000`, records what every person can do and read,
applies that one file and requires the record to be identical. Server side: `scripts/staff-permissions.test.cjs`.

## Support helpers (`claude/support-helpers-ou5def`)

- `LMS_SQL_ONLY=support-helpers` runs `supabase/tests/support-helpers.sql` (61 checks: who is refused, the look-up by issuer and subject, a helper in and out of the ticket assignees, the ticket switch for
  twelve kinds of people) and `scripts/support-helpers-sql.cjs`, which drives the real route, gate, service and contract against those functions with a stand-in for Firebase's account look-up.
- `scripts/support-helpers.test.cjs` (11 tests, in `npm test`): the contract, the service, the route's gates, the page's states and the notification settings.
- `scripts/platform-admin-browser.cjs` has two new steps ("Support helpers: ..."). They were written on a machine with no browser and **have not run in Chromium yet**: run
  `PA_ONLY="Support helpers|middleware|uncaught" node scripts/platform-admin-browser.cjs` after a build. The same clicks passed there against the real component in jsdom.
- Not checked: a real Firebase account look-up (`getUserByEmail`, `getUsers`) on staging.
- `npm test` needs Node 24, as the image has: on Node 22 about 50 tests are reported as cancelled ("the event loop has already resolved"), on any commit.

## Rate limits in the database (`claude/support-helpers-ou5def`)

- `LMS_SQL_ONLY=rate-limits` runs `supabase/tests/rate-limits.sql` (who may call it, what it stores, counting, the weekly clean-up) and `scripts/rate-limits-concurrency.cjs`: two sessions and one token left, 200 tries
  from 8 sessions at a limit of 50 get exactly 50, a one-second window in real time, a new limiter keeps the count, and the cost.
- **Cost of one take** (its own transaction with `fsync` on, 100,000 buckets in the table, local PostgreSQL 16 in a cloud container, 2027-01-01): a new key 0.69 ms, the same key 0.80 ms (medians; 95% under
  1.5 ms). The script fails at 5 ms. In the app each take is also one HTTP round trip to Supabase, which was not measured.
- `scripts/lib/limiter-cases.cjs` holds the limiter's assertions (the same as in `password-reset.test.cjs`); `scripts/rate-limit.test.cjs` runs them on the limiter in memory and the concurrency script on the database one.
- `scripts/rate-limit.test.cjs` (12 tests, in `npm test`): the keys, the fallback, the limiter's own sign-in, and a 429 with `Retry-After` from the routes that gained a limit.
- Not checked: the real sign-in as `edulabs_limiter` through Firebase and the hosted Supabase. On staging, after the migration, sign in and ask for a password reset: `select count(*) from private.rate_limit_buckets` grows, and
  the web log has no `rate_limit_fallback` line.
