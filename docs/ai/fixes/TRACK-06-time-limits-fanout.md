# Fix track 6: time limits and notification fan-out (A0-06, A6a-12, A7-01, A7-02, A7-11, A7-18)

Branch `claude/fix-06-time-limits-fanout` (from `claude/fix-05b-content-locks` at `501f413`, part D2). Status: **fixed in branch, awaiting dev; the migration is a draft, not applied
anywhere except the local test database the SQL runner builds, not merged**. Findings: **A0-06** and **A6a-12** (a lock time limit, one "busy, try again" answer, a bound on the
worker) and **A7-01**, **A7-02**, **A7-11**, **A7-18** (the notification fan-out), FIX_LIST group 6.

Decisions applied as recorded: A0-06 (2026-11-16) approved as written; A6a-12 (2026-11-17) "same as A0-06"; A7-02 (owner, 2026-11-18, option a): a lesson is announced once only, also when it
is unpublished and published again, a class time change is announced for the newest time only, push deliveries are created only after the session has been stable for 2 minutes; A7-18 is
covered by A7-02. **Push stays OFF** (`NOTIFICATION_WORKER_PUSH` is not touched anywhere, no `infra/` file changed).

## What the migration does: `20261220120000_time_limits_fanout.sql` (DRAFT)

One transaction, LF, `-text` in `.gitattributes`, one new line in `scripts/migrations.sha256`. No earlier migration is edited: `git diff 501f413 HEAD --stat -- supabase/migrations` shows only
the new file. In order:

1. **Schema** (private only): the table `private.notification_fanout_jobs` (row level security on, no policy, every privilege revoked from `public`, `anon`, `authenticated`, no foreign key);
   the columns `push_due_at` and `push_released_at` on `private.notification_events`; two partial indexes (`notification_events_push_due_idx`, `notification_events_once_idx`).
2. **Six new private functions**, executable by nobody but the owner role (the worker reaches them through `notification_worker`): `notification_fanout_limit()` (the one named constant, **200**),
   `notification_fanout_large(kind, source)`, `notification_announced(key, type, resource)`, `notification_fanout_enqueue(...)`, `notification_fanout_drain(batches, seconds)`,
   `notification_release_pushes(limit)`.
3. **Five replaced functions**, each starting from the latest definition (below): `notification_business_event`, `emit_notification`, `emit_group_joining_notice`, `emit_class_started`, `notification_worker`.
4. **70 `alter function ... set lock_timeout = '3s'`** (full signatures, a SET clause and not a body rewrite), after every `create or replace` (a `create or replace` drops a function's SET clause, so
   the alters must come last, and **any later migration that replaces one of these functions must set it again**; `supabase/tests/time-limits-fanout.sql` fails if one is lost).

## Part 1: the time limit (A0-06, A6a-12)

**The list.** Every function in `public` or `private` whose body locks a shared row (`for update`, `for no key update`, `for share`, `for key share`, `lock table`, advisory locks), found by a scan of the
template database after the apply (67 functions), plus the five notification functions that write notices (`notification_business_event`, `emit_notification`, `emit_session_notice`,
`emit_class_started`, `revoke_session_notices`), minus the three track B closed (below), plus the three new job functions: **70**. All of it is the `private` function; the `public` wrappers are
security invoker one-liners and the private function does the waiting, so a `lock_timeout` on the wrapper would add nothing. `academic_command` stays on the list (it is the teacher academics path, not one of the closed three).
The list, with `proconfig` after the apply, is the last table of this file.

**Left out, "with the stage feature":** `set_student_stage_preference`, `website_command`, `review_website_resource` (track B closed them to every client role; no caller today). Their `proconfig` stays `{search_path=""}`;
the suite pins that. When the stage or website feature is switched on again they join the list in the same change.

**What a function-level setting does and does not do** (tested on the local database): `set lock_timeout` on a function bounds every lock wait inside it. A function-level `statement_timeout` does **not** bound the running
top-level statement, so no database-side statement bound is possible without a role setting. The platform keeps its 8 s on `authenticated` and `authenticator`; the 3 s is the earlier, specific one for lock waits.

**The service-role worker.** `service_role` has no platform limit. It is bounded in two places: every function it calls is on the list (`notification_worker` and the drain have `lock_timeout 3s`), and the worker
script now gives every call an `AbortSignal.timeout(15000)` through a custom `fetch` (`scripts/notification-dispatch.cjs`: `boundedFetch`, `callLimitMs`), combined with any signal the caller passes. The drain also has its own budget
(10 batches or 5 seconds a call). No `alter role` is used. **Question for the owner's chat:** `alter role service_role set statement_timeout = '30s'` (and `idle_in_transaction_session_timeout` on dev) would also bound a
connection that stops answering inside a statement; it is not done here because it is a role setting outside the repository.

**One answer for 55P03.** `shared/database-busy.ts` (the English and Arabic words, `Retry-After: 3`, the body `{kind: 'busy', error, retryAfterSeconds}`, the exact-code check) and `server/busy.ts`:
`busyFetch` is the `fetch` of every Supabase client the server builds (the two in `server/integrations/supabase.ts`, the `firebaseUserClient`, and the three upload-completion clients in
`server/services/{account,homework,teacher-exams}.ts`); when PostgREST answers a JSON error whose code is exactly `55P03` it marks the request. `withBusyAnswer` wraps a route handler: if the request was marked and the
handler's own answer is an error (or it threw), the answer becomes **503 + `Retry-After: 3` + the words in the language of the `edulabs_lms_language` cookie (Arabic or English)**. 401 and 403 are never replaced (authorization answers stay
exactly what they were). The marker lives in an `AsyncLocalStorage` scope of one handler call, so it cannot cross requests (a test runs two at once). Nothing from the database error (code aside) reaches the body.
`withServerTiming` now includes `withBusyAnswer`, so **every route in `server/http/timed.ts` has it**; the routes that were not timed before (account and avatar, the Firebase session routes, student homework, learning, learning overview,
lesson opened and resources, the platform admin portals and demo, teacher invitations, teacher space, walkthrough) were added to `timed.ts` and their `app/` files re-pointed (one-line adapters, same exports). The old Prisma routes
(`/api/courses/*`, `/api/admin/*`, ...) never reach a Supabase function and are not wrapped; `scripts/time-limits.test.cjs` walks every `app/**/route.ts` and fails if one that can reach a Supabase client is not wrapped.
The academics service keeps its own 55P03 sentence in its unit tests, but the wrapper's answer is what a browser gets.

**UI:** none changed. The screens already show `error` of a failed answer; the new English and Arabic sentences are in `shared/database-busy.ts`. Partner: a screen that wants a "try again" button can read `kind === 'busy'` and `retryAfterSeconds`.

### Proof (`scripts/time-limits-concurrency.cjs`, in `RACES`; run with `LMS_LIMITS_MEASURE=1` to print and assert nothing)

Connection A holds a row lock for 4.5 s; connection B calls the real function as an authenticated user with the platform's 8 s limit set in its session. The "before" is the same script on `501f413`.

| Proof | Before (parent) | After |
| --- | --- | --- |
| A0-06.1 Groups: Group row `FOR UPDATE`, then `group_command(edit)` | waited 4,534 ms, still waiting when A let go | refused after 3,008 ms, `55P03` |
| A0-06.2 Enrollment: course-run row, then a join request (`student_administration`) | 4,529 ms | refused after 3,008 ms, `55P03` |
| A0-06.3 Homework: assignment row, then `homework_work start` | 4,533 ms | refused after 3,003 ms, `55P03` |
| A6a-12.1 Exams: exam row, then `exam_work start` | 4,546 ms | refused after 3,004 ms, `55P03` |
| A0-06.4 Lessons: lesson row `FOR NO KEY UPDATE`, then `edit_learning_content edit_lesson` | 4,516 ms | refused after 3,003 ms, `55P03` |
| A0-06.5 Worker: delivery row, then the service-role `notification_worker check` | 4,517 ms | refused after 3,003 ms, `55P03` |
| A0-06.6 control: the row is held for 1 s only | 1,022 ms | 1,031 ms, not refused |

Each proof also retries after A commits and succeeds. The HTTP half is `scripts/time-limits.test.cjs` (mock handlers: a `55P03` becomes 503 + `Retry-After` + the English or Arabic words; a 409 for another code, a 401, a 403, a success
after a recovered timeout, and a request outside a handler are untouched; two concurrent requests do not share a marker; every route is wrapped; the worker's call is abandoned after its limit, a caller's own abort still works).

## Part 2: notification fan-out (A7-01, A7-11, A7-02, A7-18)

**One constant.** `private.notification_fanout_limit()` returns **200**: the inline limit and the batch size (the number is written once; a test pins that).

**A7-01, one notice per student per course publish.** `notification_business_event` on `courses` writes **one event** (`course-publish:<course id>`, type `lesson_published`, the resource is the first published lesson,
so a notice opens that lesson and no schema or screen type changes) and one notice per student, not one per lesson.

**A7-11, the fan-out leaves the teacher's transaction above 200.** A fan-out to 200 recipients or fewer is written inline, exactly as before. Above 200, the trigger (or `emit_group_joining_notice` for a Group edit,
`emit_class_started` for a class start) writes **one job row** (`on conflict (event_key) do nothing`) and returns; `notification_fanout_large` counts at most 201 rows, so the check does not grow with the class.
`notification_fanout_drain` fills the notices in batches of 200: it locks the next pending job (`for update skip locked`), checks that the announcement is still the current one (the course still published, the lesson
published, the Group not edited again, the session still the newest revision and not cancelled, the class still open) and marks it `skipped` if not, writes the next 200 recipients after the last one with the same
`emit_*` functions the inline path uses, and marks the job `done` when a batch has fewer than 200. **Draining twice is safe**: the notice key makes a second write of a recipient a no-op, and a test puts a finished job back and replays it. The worker's loop calls
it: `notification_worker` (`claim` and `sweep`) calls the drain and the push release first, so the worker script's call sequence is unchanged.

> **Jobs above 200 wait for the worker.** The notification worker is not running on staging yet (A7-05). Until it does, a course publish, Group edit or class start for **more than 200** people writes the job and the
> notices appear only when a worker runs. At 200 or fewer nothing changes. This is a deliberate trade for V1 and is the reason A7-05 (run and watch the worker) matters; on dev the owner's chat can run one
> sweep by hand (see the checks below). The teacher's call no longer grows above 200: 8 to 12 ms at 3,000.

**A7-02, announced once; session pushes debounced.**
- The lesson key no longer holds `updated_at`: `lesson:<id>`. `private.notification_announced(key, type, resource)` is the "announced once" rule: true when an event with that key exists, or a job with that key is waiting,
  or any event of that type already exists for that resource (so an announcement made **before** this migration counts too, through `notification_events_once_idx`). A lesson unpublished and published again announces nothing.
- A class time change: **one notice per update, the older ones revoked** (as today); the bell shows the newest time only. (The alternative, replacing one notice, was not chosen: it would have changed what a student
  already read; row growth is A7-09.) The job of a large Group is kept only for the newest revision.
- **Push deliveries of a session are created only after the session has been stable for 2 minutes**, and only for the newest revision: `emit_notification` sets `push_due_at = now + 2 minutes` for `session_details` (and does
  not insert the delivery); `private.notification_release_pushes` (called by `notification_worker`) creates the deliveries of an event whose time has come, was not revoked and whose notice is still current, for recipients
  who have push on and an active subscription, and sets `push_released_at`. A recipient added after the release gets a delivery at once. `session_starting` and `class_started` stay immediate. With push OFF nothing is sent either way.

**A7-18, one "account approved" per enrollment.** The key is `enrollment:<id>`, guarded by `notification_announced`: the first approval only; a reactivation announces nothing.

### Proof (`scripts/fanout-proof.cjs`, in `RACES`; `LMS_FANOUT_MEASURE=1` prints and asserts nothing; `LMS_FANOUT_SMALL=1` is a quick run of 30/210/450 for development). Synthetic data only; one run each.

| Proof | Before (parent) | After |
| --- | --- | --- |
| A7-01.1 course publish, 62 lessons x 300 students | teacher 560 ms; 18,600 notices, 62 events | teacher 19 ms; 0 notices at commit, 1 job; the drain: 300 notices (300 students), 1 event, 23 ms in 1 call |
| A7-01.2 the same x 3,000 students | teacher 5,716 ms; 186,000 notices | teacher 8 ms; the drain: 3,000 notices in 2 calls, 113 ms |
| A7-11.1 Group edit, 30 members | 54 ms, 30 notices | 40 ms, 30 notices (inline) |
| A7-11.2 Group edit, 300 members | 147 ms | teacher 23 ms; the drain: 300 notices, 68 ms |
| A7-11.3 Group edit, 3,000 members | 5,357 ms (holding the run lock) | teacher 12 ms; the drain: 3,000 notices in 2 calls, 1,532 ms (worker side, no teacher lock held) |
| A7-11.4 class start, 3,000 members | 1,961 ms, 3,000 notices at commit | teacher 6 ms; the drain: 3,000 notices in 2 calls, 1,895 ms |
| A7-02.1 lesson published, unpublished and published 3 times, 2 students | 8 notices (4 each) | 2 notices (1 each) |
| A7-02.2 10 reschedules, 300 members, push on | 3,300 notices (300 current), **3,300 push deliveries queued at once** | 300 current notices, **0 deliveries queued at once** |
| A7-02.3 the same, after 2 minutes stable and one worker sweep | (n/a) | **300 deliveries**, all for the newest revision, 300 students; the newest event was due 120 s after it was written |
| A7-18.1 enrollment approved, suspended, reactivated | 2 "account approved" notices | 1 |

The teacher's transaction time stops growing above 200 (6 to 23 ms from 300 to 3,000 members and students, against 147 to 5,716 ms before). SQL behaviour with small data is `supabase/tests/time-limits-fanout.sql`
(30 checks): the 70 `proconfig`, the md5 of the eleven new or replaced functions, the closed grants, inline at 3 students and a job at 212, two drain batches, draining again and a replayed job add nothing,
a lesson and a course are announced once, an enrollment is approved once.

## Existing tests changed, and why

- `supabase/tests/lock-set-run.sql` (2 lines) and `supabase/tests/lock-set-content.sql` (the `pg_temp.md5` helper and its 5 pins, 5 new pins, 2 lines): they asserted `proconfig = {search_path=""}` and "no lock_timeout is added here (group 6)". They now assert
  `{search_path="",lock_timeout=3s}` on the ten (D1) and the five plus four exam functions (D2); `exam_materialize` locks nothing and keeps `{search_path=""}`. The D2 body pins now strip the one ` SET lock_timeout` line that
  `pg_get_functiondef` prints, so they still pin exactly the body D2 shipped, and a second pin per function covers the whole definition. Stricter, not weaker.
- `supabase/tests/legacy-exams-dropped.sql`: 12 of the 59 pinned `exam_*` md5 lines changed (the SET clause is part of `pg_get_functiondef`): `exam_finish`, `exam_lifecycle`, `exam_link_group`, `exam_mark_try`, `exam_paper_mark`, `exam_release_many`, `exam_save`, `exam_settle`, `exam_set_window`, `exam_storage`, `exam_upload`, `exam_work`.
- `supabase/tests/student-administration.sql`, `live-class.sql`, `group-notifications.sql`, `notifications-support.sql`: their `proconfig = {search_path=""}` assertions now expect `lock_timeout=3s` on the functions of their list that lock (the other functions are still exactly `{search_path=""}`).
- `supabase/tests/group-notifications.sql`: **the one assertion that asserted the old duplicate behaviour.** "reschedule queues opted-in recipient only" expected a pending delivery right after the reschedule. It now asserts no delivery at once,
  that the notice is due for push after 2 minutes, moves the clock (`push_due_at` into the past), lets the worker sweep, and then asserts the same one delivery for the same recipient; the cancellation assertions that follow are unchanged.
- `scripts/group-notification-concurrency.cjs`: the same two lines (move the clock, sweep) before it takes the delivery it claims; every other case is unchanged.
- `scripts/content-locks.test.cjs`: no longer pins its migration as the last in the registry (the same change D2 made to `run-locks.test.cjs`); the five earlier pins stay.
- `package.json`: `scripts/time-limits.test.cjs` added to `test:files`. `group-move`, `live-class` (apart from the proconfig line), `notifications-support` (apart from the proconfig line), the lesson, homework, exam and every other lock race pass unchanged.

## What the owner's chat does outside the repository

Nothing is applied by this branch. On dev, **before** the apply (the parent state): run `scripts/time-limits-concurrency.cjs`'s measurements by hand if wanted (hold a row lock in one session for 5 s, call the function in another: it waits
the full time); `select count(*) from pg_proc where proconfig::text ~ 'lock_timeout'` should be 0 in `public` and `private`, and `select to_regclass('private.notification_fanout_jobs')` null.
**Apply** `20261220120000_time_limits_fanout.sql` (a draft; review it first). **After** the apply:
1. `select count(*) from pg_proc p where p.proconfig::text ~ 'lock_timeout'` is **70**, and every one has `proconfig = {search_path="",lock_timeout=3s}` (the last table of this file; the expression is
   `md5(replace(pg_get_functiondef(p.oid),chr(13),''))`, the md5 column compares).
2. The same hold-and-call proof: the second session gets `55P03` after about 3 s, and the route says "The system is busy. Please try again in a few seconds." (503, `Retry-After: 3`; Arabic with the Arabic language cookie).
3. Publish a course on dev with a few students: one notice per student. Unpublish and publish a lesson twice: no new notice.
4. For a fan-out above 200 on dev (not before the worker runs): `select status, batches from private.notification_fanout_jobs` shows `pending`; run one worker sweep (`node scripts/notification-dispatch.cjs --once --in-app-only`, with the worker's own
   environment) and the job becomes `done`. **Push stays off**: do not set `NOTIFICATION_WORKER_PUSH`.
5. Not in this branch, for the owner's chat to decide: `alter role service_role set statement_timeout`, and `idle_in_transaction_session_timeout` on dev (see "The service-role worker").

## Questions for the owner

1. Should `service_role` get a role-level `statement_timeout` (and dev an `idle_in_transaction_session_timeout`)? Not done: outside the repository, and the worker is bounded in code.
2. A job above 200 waits for the worker (A7-05). Is that acceptable until the worker runs on staging, or should the inline limit stay higher until then? (The constant is one number in one function.)
3. A decision I made and recorded: a changed class time is one notice per update with the older revoked ("as today"), not one replaced notice.

## The 70 functions: where each started, md5 before and after, `proconfig` after

"md5 before" is the definition at `501f413`. For the 62 functions whose body is unchanged it is the definition without the one ` SET lock_timeout TO '3s'` line (the only difference); for the five replaced
functions it is the parent's definition rebuilt from the parent's body; the three new job functions have no "before". The three new functions that are not on the lock list (they lock nothing) are pinned in `supabase/tests/time-limits-fanout.sql`: `private.notification_fanout_limit()` `fa4a3889248a06a13f3146862482d217`, `private.notification_fanout_large(text,uuid)` `1ecf414856be6a9c61c719e8b9e537d1`, `private.notification_announced(text,text,uuid)` `ecbe1f0bce626e8218126591cebbd19b` (their `proconfig` is `{search_path=""}`).

| Function | Started from | md5 before (at `501f413`) | md5 after (expected) | `proconfig` after |
| --- | --- | --- | --- | --- |
| `private.abandon_media_upload(uuid)` | `20261010100544_harden_storage_and_assessments.sql` | `674bbde7154baa9db085e17c1f9ef8a3` | `1df70d58f83d49220b56c92ff456d907` | `{search_path="",lock_timeout=3s}` |
| `private.academic_command(text,uuid,uuid,bigint,jsonb)` | `20261219120000_content_locks.sql` | `63b8810b9acb959b98502f05fb05eaff` | `83a8403892549f83b8a6ef9c79b6fa74` | `{search_path="",lock_timeout=3s}` |
| `private.accept_teacher_invitation(text)` | `20261024120000_platform_admin_teacher_provisioning.sql` | `12ccb05f4662cbde2c6c6ead603878b3` | `e904d55295490e673785e7fedb7f2ecb` | `{search_path="",lock_timeout=3s}` |
| `private.account_profile(text,bigint,jsonb)` | `20261018104040_account_profiles_private_avatars.sql` | `47136f7ad79a40c2d8232e0826b45dbc` | `b7598129ab15a5cae9781943707c9a8d` | `{search_path="",lock_timeout=3s}` |
| `private.archive_unused_lesson_upload(uuid)` | `20261217120000_legacy_exams_drop.sql` | `c4214f13c4c1859f1f4e3d65d03671c5` | `36b55f630b8e5522a6bbcdbb0400b7d4` | `{search_path="",lock_timeout=3s}` |
| `private.check_lesson_cover()` | `20261018091735_lesson_covers.sql` | `77e16ef62910a0d98340f1dbd76975cc` | `6f2bb56d81ab06bef559c3add9983bfa` | `{search_path="",lock_timeout=3s}` |
| `private.check_segment_media()` | `20261013141230_complete_lesson_workflows.sql` | `9abcfb4050cce73dfe6193cfca8644f8` | `cdeee293ed5b3f95b8a4d958b20a55fa` | `{search_path="",lock_timeout=3s}` |
| `private.close_chapter_gaps(uuid)` | `20261219120000_content_locks.sql` | `5e38f13d673c8169dbad96b12b90b1bb` | `43e824deb1bc08263b65445e1bb36be1` | `{search_path="",lock_timeout=3s}` |
| `private.complete_media_upload(uuid)` | `20261217120000_legacy_exams_drop.sql` | `61f0ea84c00e309b045814b09de849b7` | `97e4bea8097af31590f45cba8ef18ec3` | `{search_path="",lock_timeout=3s}` |
| `private.course_run(uuid)` | `20261124120000_close_direct_table_access.sql` | `c29ce53048931284866988bf79b120c4` | `2f7d8588057967f528546b7f1d6716ef` | `{search_path="",lock_timeout=3s}` |
| `private.course_update(uuid,timestamp with time zone,jsonb)` | `20261124120000_close_direct_table_access.sql` | `2ecdb0b1d918c822fc7a53cfec4205f4` | `6e7c4f8e13caa94f3f4190833aef2b33` | `{search_path="",lock_timeout=3s}` |
| `private.demo_clear_core(uuid,uuid)` | `20261217120000_legacy_exams_drop.sql` | `88e82de824386b50a5f3a34af9eca92f` | `d323df24d3f9a1414ffa0fba94bc0a4b` | `{search_path="",lock_timeout=3s}` |
| `private.demo_fill_core(uuid,uuid)` | `20261214120000_student_move.sql` | `629558a3aba9f737e19da42fd3710697` | `33f780263be9866ec2012d30d89fd5a2` | `{search_path="",lock_timeout=3s}` |
| `private.edit_course_structure(uuid,text,uuid,uuid,timestamp with time zone,jsonb)` | `20261219120000_content_locks.sql` | `fae573fed623915359d67286d7c35450` | `ff4ec7ab896a5af6e4de35e6d3cb7c44` | `{search_path="",lock_timeout=3s}` |
| `private.edit_learning_content(uuid,text,uuid,uuid,timestamp with time zone,jsonb)` | `20261219120000_content_locks.sql` | `59b8cb52bf7245f45f2f7323e3ef3911` | `538e49f8a5ef82fe04528a3b1234ab81` | `{search_path="",lock_timeout=3s}` |
| `private.emit_class_started(uuid)` | `20261119120000_live_class.sql` | `bac6655f41a4580438d59b1e98650e80` | `dd051a551016e98466cd363a22cba51d` | `{search_path="",lock_timeout=3s}` |
| `private.emit_group_joining_notice(uuid,uuid)` | `20261015185510_complete_notifications_support_workflows.sql` | `d3a4018853f474ecb0c6a4b215728c61` | `02737f61610e65e872bc584c459dab69` | `{search_path="",lock_timeout=3s}` |
| `private.emit_notification(text,text,uuid,uuid,uuid[])` | `20261015185510_complete_notifications_support_workflows.sql` | `978e22fea3baa931ae5928e88a5bc1a7` | `7281c13d8ab81c247885135970503c03` | `{search_path="",lock_timeout=3s}` |
| `private.emit_session_notice(text,text,uuid,uuid,uuid[])` | `20261119120000_live_class.sql` | `91715f8b500b8ed747036815f8ebc31e` | `7132a4a593ca1283b43c2ba43af615fa` | `{search_path="",lock_timeout=3s}` |
| `private.enforce_capacity()` | `20261218120000_run_locks.sql` | `971035b299e666791dba8fbfddd033dd` | `b2425eeffe5d4a9f7131da9f6a49ff3b` | `{search_path="",lock_timeout=3s}` |
| `private.exam_finish(uuid,boolean)` | `20261114120000_exams.sql` | `9c296bae6b1667f900265e9fad02ce61` | `d7a907f4ec2f20498de0235a37c92be3` | `{search_path="",lock_timeout=3s}` |
| `private.exam_lifecycle(uuid,text,bigint,jsonb)` | `20261128140000_full_time_rule.sql` | `8fa93f4efc91794aef33957a61a6e537` | `f2ff63af2752b2b08249224b0ed8b7e3` | `{search_path="",lock_timeout=3s}` |
| `private.exam_link_group()` | `20261114120000_exams.sql` | `1edabb74ba1d059b99ed38a76156adc9` | `9bd32e4749b16421bd6d71b4e2dc68ad` | `{search_path="",lock_timeout=3s}` |
| `private.exam_mark_try(uuid)` | `20261114120000_exams.sql` | `580bd635f3694e2e4ab37f5af81d2581` | `ed6e3153ba5786ba85acd44b340a5120` | `{search_path="",lock_timeout=3s}` |
| `private.exam_paper_mark(uuid,jsonb)` | `20261114120000_exams.sql` | `8476fb5b37c1ea14237321fb9d2a4fa5` | `c10eba858926a77d82647e8045dd27f3` | `{search_path="",lock_timeout=3s}` |
| `private.exam_release_many(uuid,jsonb)` | `20261114120000_exams.sql` | `95abe4749ad6d609fdf925aa39ee9901` | `53611edcf8ed9d6a9cedf2065f805505` | `{search_path="",lock_timeout=3s}` |
| `private.exam_save(uuid,uuid,bigint,jsonb)` | `20261128140000_full_time_rule.sql` | `971f69aea1ce5ccd547cd9ba0295a509` | `d874e34d6b1f43ec923de62fabdba49a` | `{search_path="",lock_timeout=3s}` |
| `private.exam_set_window(uuid,uuid,bigint,jsonb)` | `20261114120000_exams.sql` | `555be8e04c9f98e79bff6a59e2c3d9af` | `7f270eae62f7e0ee774792993cb7f661` | `{search_path="",lock_timeout=3s}` |
| `private.exam_settle(uuid,uuid)` | `20261128140000_full_time_rule.sql` | `f4869c3c7867c128d62797728064aa1e` | `2d75a83eae907232cae97229aec5285f` | `{search_path="",lock_timeout=3s}` |
| `private.exam_storage(text,text,text)` | `20261114120000_exams.sql` | `e9c4027b56331a5f58a842c277598cc3` | `3e4965d22e04d4fdc68fe3751d3b8b18` | `{search_path="",lock_timeout=3s}` |
| `private.exam_upload(uuid,text,uuid,jsonb)` | `20261128140000_full_time_rule.sql` | `184822b0c6f765cb6f7d35f042d71400` | `7d9fbfc2eb24c91ac1828666a248191f` | `{search_path="",lock_timeout=3s}` |
| `private.exam_work(uuid,text,bigint,jsonb)` | `20261218120000_run_locks.sql` | `197ee9861eef37cea1bdaf1cb0539dd3` | `4ce4a089943b742f8a2223181c094bf7` | `{search_path="",lock_timeout=3s}` |
| `private.group_command(uuid,text,integer,jsonb)` | `20261218120000_run_locks.sql` | `75a843bd8c55b31eabb011a8422c5a02` | `c8a4e1f272c48c0f196019240d5b99d3` | `{search_path="",lock_timeout=3s}` |
| `private.group_enrollment_interval()` | `20261218120000_run_locks.sql` | `187a0129e69c15145094f3b0fcf851d3` | `58459c78d3edc17ab516fd396fa4b066` | `{search_path="",lock_timeout=3s}` |
| `private.homework_asset(uuid,uuid,text,uuid)` | `20261013184915_complete_homework_workflows.sql` | `d2c9783c8c8d357ea54794c3c3e3d11b` | `3d9c7a0353971e7de6c576c59ad8781a` | `{search_path="",lock_timeout=3s}` |
| `private.homework_delete_images(uuid)` | `20261109120000_homework_teacher_rules.sql` | `21939b032411e4fa431659da61defff8` | `8a596cb4d9d2638753f9167d1ef39377` | `{search_path="",lock_timeout=3s}` |
| `private.homework_lifecycle(uuid,text,bigint,jsonb)` | `20261112120000_homework_move.sql` | `35210af7a7d6cd11c4fe39a52e62f9c9` | `28dcbd69b79e958617673a67bd4a9c16` | `{search_path="",lock_timeout=3s}` |
| `private.homework_release_many(uuid,jsonb)` | `20261109120000_homework_teacher_rules.sql` | `0a6a4703407600997effe0c3fda82fa7` | `6b43e03876d4cb6f9ff328c5703857f0` | `{search_path="",lock_timeout=3s}` |
| `private.homework_storage(text,text,text)` | `20261109120000_homework_teacher_rules.sql` | `092cd606d6277535da36c7bbc3d85bb2` | `a18681534f736f2b98058e6059960478` | `{search_path="",lock_timeout=3s}` |
| `private.homework_upload(uuid,text,uuid,uuid,jsonb)` | `20261128140000_full_time_rule.sql` | `f7e456b67c85d0d6ccc4ffac752ee78a` | `fb69632a74dd1186d17e9d162cf73796` | `{search_path="",lock_timeout=3s}` |
| `private.homework_work(uuid,text,uuid,bigint,jsonb)` | `20261218120000_run_locks.sql` | `ffeb3ab6d34241948a278bd1d1f42590` | `949f6206fcbcd4716cbcda8d009a6135` | `{search_path="",lock_timeout=3s}` |
| `private.lesson_opened(uuid,uuid)` | `20261127130000_homework_marks_immediate.sql` | `9c2b383584529bd5ca522adf37c53447` | `f60797149ff22262f88317142841c6cf` | `{search_path="",lock_timeout=3s}` |
| `private.live_class_open(uuid,boolean)` | `20261218120000_run_locks.sql` | `0fac58cf6e8a7ecc939e36872b30bc6c` | `19d6a0194c23223327285dc13cbd26dc` | `{search_path="",lock_timeout=3s}` |
| `private.materialize_group(uuid)` | `20261218120000_run_locks.sql` | `7ceb60369dbaad6d3d3b006336d6f175` | `0cb485fdaf7ea4f882a74eea78ce07b1` | `{search_path="",lock_timeout=3s}` |
| `private.notification_business_event()` | `20261127130000_homework_marks_immediate.sql`, as `20261217120000_legacy_exams_drop.sql` left it (the live definition) | `af6c615d5a4f42a2ce583a5db6bb7046` | `341eed6edc6ca04d29794d22a4ac2702` | `{search_path="",lock_timeout=3s}` |
| `private.notification_command(text,jsonb)` | `20261015185510_complete_notifications_support_workflows.sql` | `8bd0a50744e046b9ed979641e0988274` | `e473000c39eb703ef1c994d320eae543` | `{search_path="",lock_timeout=3s}` |
| `private.notification_fanout_drain(integer,numeric)` | (new in this migration) | `-` | `67ff757abc356e4f5101df2fbf8ae873` | `{search_path="",lock_timeout=3s}` |
| `private.notification_fanout_enqueue(text,text,text,uuid,uuid,text,uuid,uuid,bigint)` | (new in this migration) | `-` | `3eb48d121cc84ac2d92deabe2300fc68` | `{search_path="",lock_timeout=3s}` |
| `private.notification_release_pushes(integer)` | (new in this migration) | `-` | `afb337edc641ef3695b4336d9ac2560a` | `{search_path="",lock_timeout=3s}` |
| `private.notification_worker(text,jsonb)` | `20261119120000_live_class.sql` | `ad24a3aab571abf3a5b0d3c416d5d001` | `77b117040b625955d3f011197418bea0` | `{search_path="",lock_timeout=3s}` |
| `private.onboard_firebase_profile()` | `20261010123515_firebase_identity_resolution.sql` (moved to `private` by `20261010124048`) | `1fbee5c5892d6dcca8b537d070099f52` | `e4ac9a159ad4e381343dad69b2159730` | `{search_path="",lock_timeout=3s}` |
| `private.platform_provision_teacher(jsonb,text)` | `20261105130000_teaching_space_name.sql` | `6cea6463887476b989add5d0cc356d57` | `49a051b7fd35adb4bbedf3499568ddc0` | `{search_path="",lock_timeout=3s}` |
| `private.platform_record_invitation_delivery(uuid,text,text,text)` | `20261025100000_teacher_invitation_delivery.sql` | `88b6cfff95386d5916477eda1f46587b` | `84304a82538841faba9920655f37cb81` | `{search_path="",lock_timeout=3s}` |
| `private.platform_reissue_teacher_invitation(uuid,text,integer,text)` | `20261024120000_platform_admin_teacher_provisioning.sql` | `25957e61899028d322aa0a6c781dea1d` | `5264bd35c583bf405eed5c16186d7874` | `{search_path="",lock_timeout=3s}` |
| `private.platform_rename_teaching_space(uuid,text)` | `20261105130000_teaching_space_name.sql` | `fc6c8774f9c42a92daafeefc655e2e20` | `bf9579fd7303e1c06622a2f7a7ef3a94` | `{search_path="",lock_timeout=3s}` |
| `private.platform_revoke_teacher_invitation(uuid)` | `20261024120000_platform_admin_teacher_provisioning.sql` | `ca8b69d456b83e9c12e17a46c20a33e4` | `62522189882d933b5ff713c728f5267a` | `{search_path="",lock_timeout=3s}` |
| `private.platform_set_demo_space(uuid,boolean)` | `20261030120000_demo_students.sql` | `7ec1dfc197fcf93ee1fdb0000ed30095` | `cc21fefba0152e6b0a69df0b65d59d50` | `{search_path="",lock_timeout=3s}` |
| `private.platform_store_invitation_salt(uuid,text)` | `20261025100000_teacher_invitation_delivery.sql` | `6247830a33d5931e2517bba82af454f3` | `861079d22e10789e92c96f331e6a728b` | `{search_path="",lock_timeout=3s}` |
| `private.protect_last_owner()` | `20261010144028_allow_organization_owner_cascade.sql` | `6cdb72895788fd6193f4d8a8b527f2da` | `ec41c384d54c9b6992a32afef930d351` | `{search_path="",lock_timeout=3s}` |
| `private.refuse_archived_structure()` | `20261106130000_course_content_tree.sql` | `82e90a7aae3f01276353c4bc78fe6ca9` | `ff3208e6dca1290f11ca4ad4b632a18d` | `{search_path="",lock_timeout=3s}` |
| `private.register_lesson_upload(uuid,text,text)` | `20261013141230_complete_lesson_workflows.sql` | `12106bba7fe3c33ce866b26f6322aa97` | `2c39db7ffc4877ce915c256ce0138fcc` | `{search_path="",lock_timeout=3s}` |
| `private.rename_my_teaching_space(uuid,text)` | `20261105130000_teaching_space_name.sql` | `5750b47fc02072e7e77474579f08c0c8` | `730dd891510ffdc3b0c8f9323b695a62` | `{search_path="",lock_timeout=3s}` |
| `private.require_ready_lesson_media()` | `20261124120000_close_direct_table_access.sql` | `9ece31c0a261a2496585589d0b6f48ff` | `eadb0689d44ac44d37a73ad8a8f2ac41` | `{search_path="",lock_timeout=3s}` |
| `private.revoke_session_notices(uuid,uuid)` | `20261015185510_complete_notifications_support_workflows.sql` | `be1f29fe366ede8eb5d942e5f84f7dd1` | `724033777b952862ef9d99e6ad97153d` | `{search_path="",lock_timeout=3s}` |
| `private.save_homework(uuid,uuid,uuid,uuid,bigint,jsonb,boolean)` | `20261218120000_run_locks.sql` | `4fb289e6dab8dcaa49a60f918d38401c` | `055c52831b6ce9374fc9bdb82c6b88ed` | `{search_path="",lock_timeout=3s}` |
| `private.save_segment_progress(uuid,uuid,integer,boolean,bigint)` | `20261219120000_content_locks.sql` | `7383fff2696cd03879003b555da1c0cc` | `48777c7f569ab5583dc1009a911623e4` | `{search_path="",lock_timeout=3s}` |
| `private.set_homework_assistant(uuid,uuid,boolean,boolean,timestamp with time zone)` | `20261109120000_homework_teacher_rules.sql` | `1aa9c80dfb6e0ff20e295f715fc339e5` | `161d00add3bf5e87c523eadfc16c6d71` | `{search_path="",lock_timeout=3s}` |
| `private.snapshot_group_roster(uuid)` | `20261218120000_run_locks.sql` | `72e7dc24ae192256373f9466b990ea7a` | `844ee3c68607897fea3325b4df9d21ab` | `{search_path="",lock_timeout=3s}` |
| `private.student_administration(text,uuid,uuid,bigint,uuid,jsonb)` | `20261218120000_run_locks.sql` | `ed86ae1f6aae166a05b503a49e8c5a7f` | `919b64d00a0d22e26ef91b030a8bf676` | `{search_path="",lock_timeout=3s}` |
| `private.support_command(text,uuid,integer,uuid,jsonb)` | `20261015185510_complete_notifications_support_workflows.sql` | `d82e739ebee12375728ee4669c20ccec` | `402731e5a4c15f39d4d96015d81f0b78` | `{search_path="",lock_timeout=3s}` |
