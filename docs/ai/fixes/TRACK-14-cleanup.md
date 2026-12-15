# Fix track 14: cleanup (A9-13, A1-08, A2a-12, A4-06, A5-11, A7-17, A3-12 and the leftovers of tracks C, E, F and G2)

Branch `claude/fix-14-cleanup` (from `claude/fix-13-demo-polish` at `bc7339a`, track I). This is audit track J, FIX_LIST group 14, the last one. Status: **fixed in branch, awaiting dev; the migration
is a draft, not applied anywhere except the local test database the SQL runner builds, not merged, no pull request**.

No earlier migration is edited: `git diff bc7339a HEAD --stat -- supabase/migrations` shows only the new file `20261226120000_cleanup.sql` (sha256
`961f979d0b6ef9668d6e6f953b5e562164cb1cb30cf325966e4d8d59ec1be3ac`). One transaction, LF, `-text` in `.gitattributes`, one line in `scripts/migrations.sha256`. A migration was needed
(drops, four replaced functions, one policy), so the file exists.

## What was deleted, in the PART-9 list order

How "dead" was proved: an import-graph walk from every `page`, `route`, `layout`, `loading`, `error` and the middleware over `app`, `frontend`, `server` and `shared` (its output is
the list below); then `tsc`, `eslint`, `check:boundaries`, `npm test` and the staging-layout run, all passing without the files; then `git grep` of every deleted path and module over
`app frontend server shared scripts infra` (no remaining import; the remaining mentions are in docs, in `docs/v2-transplant-provenance.json`, a historic record, and in synthetic path
strings of `check-boundaries.test.cjs`). Track B's website, domain and stage code was not touched (the graph walk lists it as unreachable because its routes answer 404 by the owner's
decision; it stays for when the feature returns).

| PART-9 item | Finding | What went | Proof it was dead |
| --- | --- | --- | --- |
| 1 | A9-13 | `app/api/upload/check-limit`, `server/http/upload` | middleware 503 in Firebase mode; only the dead UploadThing flow called it |
| 2 | A7-17 | `server/services/storage-cleanup.ts` (the 1.8 GB purge) | its only importers were items 1, 3 and 4 |
| 3 | A9-13 | `app/api/support`, `server/http/support` (Resend) | 503; Support is the database tickets (`supabase-support-view`); its one test that read the file is removed |
| 4 | A9-13, A2a-12 | `app/api/courses/**` (18 routes), `server/http/courses/**` | 503; the callers were the legacy Clerk pages |
| 5 | A9-13 | `app/api/uploadthing`, `server/http/uploadthing`, `server/integrations/uploadthing.ts`, `shared/contracts/uploads.ts`, `frontend/lib/uploadthing.ts`, `frontend/components/file-upload.tsx`, `homework-submission-form.tsx`, `homework-questions-list.tsx`, the `HOMEWORK_ASSIGNMENT` block of `lesson-tabs.tsx` | the student lesson page always passes `contentType: 'VIDEO_EXPLANATION'` (`server/services/student-lesson-page.ts`), so that block never rendered; `withUt` leaves `tailwind.config.js` and the stylesheet import leaves `app/globals.css` |
| 6 | A9-13, A1-08 | `app/api/admin/**`, `server/http/admin/**`, `app/api/user/*`, `server/http/user/*`, `app/api/progress/complete`, `server/http/progress`, Prisma `server/db.ts`, `server/queries/*` (9 files), `server/services/{user,teacher,course-statistics}.ts` | 503 (Clerk and Prisma only). `user.ts` held the two hard-coded admin e-mails and the e-mail re-linking; `teacher.ts` only called it |
| 6, 7 | A1-08 | The Clerk tails of `home`, `search`, `self-learning`, `group`, `courses/[id]` (page and layout), the chapter page, `support`, `admin/layout`, `teacher/layout`, `teacher-foundation-page` and the dashboard layout; `isTeacher` in the root layout; the legacy half of `personalization/route.ts` | each was `if (isFirebaseStaging()) return <live page>;` followed by Clerk/Prisma code; the live branch is now the only one |
| 8 | A2a-12 | `lms-staging.ts`, `repositories/lms.ts` | already deleted by track C. `server/integrations/lms-storage.ts` (the dead media storage adapter) goes now, with `scripts/lms.test.cjs`, which only tested it and `user.ts` |
| 9 | A6b-06, A6b-09 | exam runner and `/api/secure-exams` | already deleted by track C (the middleware keeps its 410) |
| 10 | A5-11 | `/api/homework` actions `offerings`, `save`, `lifecycle`, `copy-media`, `inbox`, `assignments`, and the `work` arms `grade`, `release`, `annotate`; the middleware allow-list entry; `homework-inbox-page.tsx` | no frontend caller (checked in `app frontend`); the teacher screens use `/api/teacher/homework/**`. Live actions kept: `list`, `get`, `revisions`, `history`, `work` (`start`, `retry`, `stop`, `save`, `submit`), `upload-intent`, `finish-upload`, `cleanup`, `media` |
| 11 | A9-13 | nothing | the website code is kept by the owner's decision (track B): `app/t/**`, `/api/teacher/website`, `/api/student-academics`, `server/http/{website-editor,student-academics}.ts`, `server/services/{public-website,domain-routing,domain-verification,website-image,website-editor,student-academics}.ts`, their contracts and `frontend/features/public-website`, `frontend/lib/{academics,website-editor}.ts`, `server/integrations/public-catalog.ts`. Their boundary and lint exceptions stay |
| 12 | A9-13 | 54 files that nothing imports (the old student shell: `navbar`, `sidebar` variants, `course-sidebar*`, `support-view`, `support-chat`, `new-ticket-modal`, `waitlist-overlay`, `support-modal`, ten `ui/*` primitives, `video-player`, `textbook-*`, `recommended-*`, `categories`, `shared/constants/*`, `shared/homework.ts`, `shared/image-url.ts`, `shared/contracts/support.ts`, `frontend/lib/v2-support-upload.ts`, `frontend/hooks/use-support-modal.ts`, ...) | not reachable from any entry, found by the walk. 137 files are deleted in all (83 of them baseline files, pinned as deleted) |

Also removed: `createOrganizationPOST` and the repository's `organization` call (the route `/api/teacher/organizations` is `managedOrganizationPOST`; the old handler was never wired), `organizationInput`;
`roster` and `enrollmentCount` of the website repository (A3-12, no caller); `legacy` Clerk personalization tests; nine packages with no import left: `resend`, `uploadthing`, `@uploadthing/react`,
`@livekit/components-react`, `@livekit/components-styles`, `livekit-client`, `livekit-server-sdk`, `@mux/mux-node`, `@clerk/backend` (`package.json` and `package-lock.json` only; `node_modules` is untouched here).

### Part 9 route matrix: what changed

Every route still answers as before. The routes below are gone; they answered **503 (legacy workflow, Firebase mode)** or **410 / 404** before, and still answer the same fixed 503 now because the middleware answers every unlisted `/api/` path:
`/api/admin/{groups,students,students/[id],submissions,users,waitlist}`, `/api/courses` and its 17 sub-routes (`[courseId]`, `attachments`, `attachments/[id]`, `chapters`, `chapters/[id]`, `.../homework-submissions`, `.../notes`, `.../notes/[id]`, `.../progress`,
`.../publish`, `.../unpublish`, `chapters/reorder`, `feedbacks`, `publish`, `unpublish`, `dashboard`, `recommend`), `/api/progress/complete`, `/api/support`, `/api/upload/check-limit`, `/api/uploadthing`, `/api/user/status`, `/api/user/sync`.
The one change of an answer: the six old `/api/homework/<id>/<action>` actions (and `work` grade, release, annotate) used to be handled; they now fall to the same 503 and, if they reached the route, to its 404. No screen called them. `app/api` has 98 `route.ts` files before and 68 after. No page was removed.

## What the migration does

| Part | Change | Started from | Why |
| --- | --- | --- | --- |
| 1 | `private.group_command(uuid,text,integer,jsonb)`: the first `stream_label`/`stream_icon` update is removed (it sat inside the add/remove/transfer branch where `p_action` can never be create or edit, so it never ran); the one after the branches stays | `20261220120000_time_limits_fanout.sql` (E) | A4-06. `lock_timeout=3s` is in the header, so it stays |
| 2 | `private.can_view_media(uuid)`: the `offering_id` (student submission) branch is removed | `20261018091735_lesson_covers.sql` | track C's leftover. No function writes `media_assets.offering_id` and no row has it; the column stays |
| 3 | `private.check_lms_integrity()`: the `media_assets` / `offering_id` branch is removed | `20261217120000_legacy_exams_drop.sql` (C) | same |
| 4 | `private.worker_retention(boolean)`: step 5 deletes `private.student_admin_commands` rows (A3-12) and `private.student_admin_refusals` rows (A3-09, track F) older than a day, 1000 at a time, inside the 8 s budget | `20261222120000_worker_retention.sql` (G1) | not added to the four counts, so the worker's answer keeps its shape. `lock_timeout=3s` stays. It runs with the weekly retention, so a row lives at most about 8 days; both limits read the last hour only |
| 5 | policy `lms_trusted_identity` on `storage.objects` recreated for `lms-course-media` only | `20261010123515_firebase_identity_resolution.sql` | track C's leftover |
| 6 | drop `public`/`private.homework_inbox(uuid,uuid,text,integer)` and `public`/`private.create_organization(text,text)` | | A5-11 and A1-08: no caller; wrapper first, no CASCADE, no `if exists` |

Not in the migration, on purpose: the A2a-12 grants (the dead repository wrote `lesson_progress` and course-media `media_assets`, but `20261124120000` already removed every write grant from `authenticated`, `anon`
and `service_role`; the suite proves it), the `lms-submissions` bucket (SQL cannot delete a bucket), the column `media_assets.offering_id`.

### Functions changed (md5 is `md5(replace(pg_get_functiondef(p.oid),chr(13),''))`, local PostgreSQL 17)

| Function | md5 before (parent) | md5 after |
| --- | --- | --- |
| `private.group_command(uuid,text,integer,jsonb)` | `c8a4e1f272c48c0f196019240d5b99d3` | `c24e94c34c648788ffbda7ce7f9add78` |
| `private.can_view_media(uuid)` | `999586a77acd9db4bfea4a2b22544ab3` | `208dab0fa9572cf572d54ce3124e0f27` |
| `private.check_lms_integrity()` | `8c901da1027475e82a2694b98d9fa159` | `22d2ca59829502f41a0e867364a82e6f` |
| `private.worker_retention(boolean)` | `cece9c5877dc4f93f04c7d30d4617cd3` | `25662bbdea520faa3d7e373e794c9c8f` |
| `public.homework_inbox`, `private.homework_inbox`, `public.create_organization`, `private.create_organization` | present | dropped |

`lock_timeout='3s'` is set again on the two replaced functions that had it (`group_command`, `worker_retention`; set in the function header). **76 functions still carry it** (checked in the migrated local database).
Only `worker-retention.sql` pinned one of these md5s (`cece9c58...`); it is updated in the same commit. `legacy-exams-dropped`, `lock-set-run`, `lock-set-content`, `time-limits-fanout`, `support-push-email`, `single-fixes` and `demo-polish` pin other functions or none of these and pass unchanged.

## Proof

`supabase/tests/cleanup.sql` (23 checks, registered first in `SUITES` because several tests pin that `live-class` is last and that `demo-polish,live-class` end the list; rolls back; synthetic data; passes on PostgreSQL 17 and PGlite 18). "Before" is the same file run on the parent's migrations in observe mode.

| Finding | Check | Before (parent) | After |
| --- | --- | --- | --- |
| A4-06 | `stream_label=case` in `group_command` | 2, and the first is inside the transfer branch | 1, after "Unknown operation" |
| A4-06 | settings | `search_path` + `lock_timeout=3s` | same |
| track C | `can_view_media` names `offering_id` | yes | no (the four lesson paths and the uploader stay) |
| track C | `check_lms_integrity` has the `media_assets` submission branch | yes | no (lesson media check stays) |
| track C | `lms_trusted_identity` names `lms-submissions` | yes; policies and function bodies naming the bucket: 1 | no; 0 |
| A5-11 | `homework_inbox` (public and private) | 2 | 0 |
| A1-08 | `create_organization` (public and private) | 2 | 0 |
| A2a-12 | write grants on `lesson_progress` and `media_assets` for client roles | 0 | 0 (nothing to revoke) |
| A3-12 | `student_admin_commands`: rows of 2 days, 23 hours, 2 hours | all 3 | the 2 newer ones |
| A3-09 | `student_admin_refusals`: rows of 3 days, 25 hours, 30 minutes | all 3 | the 30-minute one |
| A3-12 | the retention's answer | four counts | the same four counts |

## Existing tests changed, and why

| Test | Change | Why |
| --- | --- | --- |
| `scripts/backend.test.cjs`, `scripts/lms.test.cjs` | deleted (and out of `test:files`) | every test in them loaded a deleted file (the dashboard query and route, `lms-storage.ts`, `user.ts`) |
| `scripts/communications.test.cjs` | the "legacy email destinations" test removed | it read the deleted `server/http/support/route.ts` |
| `scripts/dependency-security.test.cjs` | two tests removed (the progress route, the UploadThing router); `/api/uploadthing` no longer listed as a public route | the files are gone; the middleware test for Clerk mode stays |
| `scripts/settings.test.cjs` | seven tests of the legacy Clerk personalization record removed | the Prisma-backed legacy branch is gone; the Firebase settings tests all stay |
| `scripts/groups.test.cjs` | "Firebase admin group endpoint refuses Clerk" removed | the route is deleted |
| `scripts/homework.test.cjs` | the admin layout test now checks the plain pass-through | the layout no longer reads an identity |
| `scripts/teacher-foundation.test.cjs` | "legacy route guard" removed; the page helper drops two unused mocks; track 14 pins (83 deleted baseline files, 20 edited); the track 7 loop skips track 14 files | the files are gone or changed |
| `scripts/design-feedback.test.cjs` | the "no `lightShadowOnly`" check no longer lists the deleted `components/logo.tsx` | the file is gone |
| `scripts/time-limits.test.cjs` | the route sanity count `> 90` is `> 60` | 98 routes became 68 |
| `scripts/teacher-homework-correct.test.cjs` | the `work` enum pattern is `start, retry, stop, save, submit` | grade, release and annotate arms are gone from `/api/homework` |
| `scripts/website.test.cjs` | `roster` and its paging assertion removed | the repository's unused read is gone |
| `scripts/teacher-lesson-editor-browser.cjs` | two module stubs removed | the modules are gone (the harness is not run here) |
| `supabase/tests/{account-profiles,group-presentation-summary,groups-attendance,lessons,notifications-support,settings,student-administration,teacher-websites,website-domains}.sql` | "`authenticated` cannot execute `create_organization`" is "`create_organization` does not exist" | a dropped function is the strongest form of closed |
| `supabase/tests/authorization.sql` | the three calls of `create_organization` expect 42883 (does not exist), not 42501 | same |
| `supabase/tests/organization-provisioning.sql` | the grant checks and denied calls on `create_organization` become "no longer exists" and "is gone" (42883 or 42501); every other check stays | same |
| `supabase/tests/homework.sql` | four checks of `homework_inbox` removed | the function is dropped; the history, revisions and work checks around them stay |
| `supabase/tests/worker-retention.sql` | the pinned md5 of `worker_retention` | A3-12 step 5 |
| `scripts/exam-sql-local.cjs` | `cleanup` registered first in `SUITES` | new suite |

## Kept on purpose, and left for later

- **A3-12, kept (needs an owner decision):** the `accept` and `enroll` arms and personal invite links (`kind invite`), the enrollment statuses `invited`, `completed`, `cancelled`, and the run's capacity and date columns. They have no screen, but they sit inside `student_administration`, whose body track F, the lock list and the listing reads pin; removing them means replacing that function and its roster filter. DECISIONS.md already says no personal invitations in V1. Recommendation: remove them in the first migration after V1 that touches `student_administration` anyway.
- **Clerk SDK shells:** `middleware.ts` (`clerkMiddleware`), `app/layout.tsx` (`ClerkProvider`), the two sign-in pages and the Clerk viewer branch of `application-auth.ts` stay. They hold no Prisma and no admin e-mail, and `@clerk/nextjs` is still a dependency (70 harness and test files, `infra/build-config.cjs`, the Dockerfile mention it). The Clerk mode cannot work any more (the account sync and Prisma are gone); dropping `@clerk/nextjs` and `prisma` is a packaging step for the owner. `docs/ai/TESTING.md` no longer asks for a Clerk fallback build.
- **Left unused, not deleted:** `legacyPersonalizationWrite` in `shared/contracts/settings.ts`; the UploadThing bridge rule in `scripts/check-boundaries.cjs` and its test (synthetic paths); `prisma/` and `@prisma/client` (the migration scripts `legacy-migration.cjs`, `seed.js` use them); `app/lms-staging` (a redirect); `docs/v2-transplant-provenance.json` (a historic record); five locale keys that only the removed lesson block used (`common.textbook_homework_submission`, `common.homework_solution_walkthrough`, `common.solution_video_is_locked`, `common.upload_a_clear_photo_or`, `common.your_homework_is_submitted_the`) and the dead keys track C listed: the locale files are pinned and a key removal belongs with the partner's next language pass. `README.md` still names UploadThing in its environment list.
- **The legacy homework workflow and FILE_UPLOAD (A5-11):** decide after V1, as the row says.
- **`shared/contracts/database.types.ts`:** `database.types.generated.ts` was not in the owner's handoff folder, so the hand-edited file is kept; this track only removed `homework_inbox` and `create_organization` from it.

## For the partner (UI)

- **Staff-only `support_ticket` in a student's notification settings (track G2):** the list is built in the browser from the constant `notificationEvents` (`frontend/features/notifications/notifications-view.tsx`, line 85), not from a server answer, so the server cannot hide it. The fix is one line on the screen: filter `support_ticket` out of the student's list (`notificationEvents.filter(e => e !== 'support_ticket')`); the teacher list (`teacher-notifications.tsx`) keeps it. No restyling. Not done here by the rule "list it for the partner".
- Nothing else on a screen changed in this track (the removed lesson block never rendered).

## What the owner's chat does and checks

Outside the repo: (1) after the apply, delete the empty bucket `lms-submissions` in Storage (dashboard, Storage, delete bucket). It holds no object; the policy no longer names it, so nothing depends on it. (2) The next image build runs `npm ci` from the new lock file; the nine removed packages leave the image. No env var, VPS, Dockerfile or compose change is needed. (3) `listing-performance` is back in the full run and passes (the E-era `lock_timeout` assertion was fixed in `1e2d047`).

Before the apply: `select count(*) from pg_proc where proname in ('homework_inbox','create_organization')` is 4; `select count(*) from private.student_admin_commands where created_at < now() - interval '1 day'` is the backlog (629 rows were counted in Part 3).
After the apply: that count is 0; the four md5s above match; `select proconfig from pg_proc where oid = 'private.group_command(uuid,text,integer,jsonb)'::regprocedure` still holds `lock_timeout=3s` (and 76 functions in all); `select qual from pg_policies where policyname = 'lms_trusted_identity'` names only `lms-course-media`. After the next retention pass (it runs weekly): the two tables hold nothing older than a day.

## Test counts

- `npm run check`: 1012 tests, 0 failures (1030 before: 18 removed with the deleted code, listed above); typecheck and lint pass (2 lint warnings, 0 errors); boundaries pass.
- Staging-layout run with no git (`stg-J`): `npm test` 1012 tests, 1009 pass, 0 fail (3 skipped), typecheck, lint and `check:boundaries` pass.
- Full SQL run, once, on local PostgreSQL 17 (`--postgres`), with `listing-performance` included (the owner's chat asked for it back in the full run; it passes, 29 checks): **66 suites and 30 races, all passed** (`cleanup` included; 64 suites and 30 races at track I, plus `cleanup` and `listing-performance`). `cleanup`, `organization-provisioning` and `worker-retention` also pass alone on PGlite 18.

