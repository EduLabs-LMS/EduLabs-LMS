# Fix track 12: other single fixes (A0-09, A0-12, A0-14, A1-06, A1-07, A2a-06, A2a-10, A4-05, A5-05, A5-06, A5-07, A6a-07, A6a-08, A6a-09, A8-09)

Branch `claude/fix-12-single-fixes` (from `claude/fix-08b-support-push-email` at `d66310e`, track G2). This is audit track H, FIX_LIST group 12. Status: **fixed in branch, awaiting dev; the migration is a draft, not applied anywhere
except the local test database the SQL runner builds, not merged, no pull request**. Decisions are the ones recorded in the FIX_LIST rows; where a row left a choice, it is named below and in `DECISIONS.md`.

No earlier migration is edited: `git diff d66310e HEAD --stat -- supabase/migrations` shows only the new file. One transaction, LF, `-text` in `.gitattributes`, one new line in `scripts/migrations.sha256`.

## Marked, not fixed

| Row | Mark |
| --- | --- |
| A0-13 | fixed in `claude/fix-10-legacy-exams` |
| A3-12 | goes to track J |
| A8-13, A8-14, A9-09, A9-10, A9-12 | stay `open`, each with "recommended: won't fix: <reason>" in the FIX_LIST |

## What changed, finding by finding

| Finding | Change |
| --- | --- |
| A0-12 | The SQL runner opens every session with `options: '-c timezone=UTC'` and asserts `show timezone` = UTC for the template build and for every job (the server itself stays in Cairo time; nothing on the owner's server is touched). **No test needed changing**: the full set (62 suites and 29 races at that time) passed in UTC unchanged, so no test only passed in Cairo time. `docs/ai/TESTING.md` says so. |
| A0-14 | `private.is_enrolled` reads `clock_timestamp()` in both comparisons, like every other enrollment check. A long transaction no longer sees an enrollment that has ended. |
| A1-06 | `private.protect_last_owner` counts only owners whose profile is `active`. A space whose only other owner is suspended can no longer lose the owner who can sign in. |
| A1-07 | `private.platform_provision_teacher` refuses (23505, `An expired invitation already exists for this email. Reissue it instead.`) while the same email has a `pending` invitation that has expired. A revoked one does not block. The server maps it to the reason `expired_exists` (409), and the admin screen has words in English and Arabic. |
| A2a-06 | `private.edit_learning_content` refuses an archived course at the top, for every action (`PT409 Course archived`, `{"reasons":["archived"]}`), as a plain read with no lock; `delete_segment` and the structure actions still check again under their own locks. |
| A2a-10 | `edit_module_details` takes `title`, `summary` and `description` only; `group_type` or `chapter_number` are refused (23514 `Invalid chapter details`) instead of being accepted and discarded. The contract (`shared/contracts/lessons.ts`) no longer asks for them and refuses them. |
| A4-05 | New `private.group_slot_time(date, time, text)`: a weekly slot whose local time does not exist (the hour skipped when summer time starts, 2027-04-30 from 00:00 to 01:00) is created at the first local minute that exists (01:00). A time that happens twice (2027-10-28 23:30) is unchanged. `materialize_group` uses it. |
| A5-05 | `private.homework_work` refuses a save whose payload is null or lacks the `answers` or `fileIds` list, at the top (23514 `Invalid answer snapshot`), before anything is deleted. |
| A5-06 | **Option taken: the table limit is raised from 30,000 to 80,000 bytes** (`homework_responses_response_check`, added `NOT VALID` then validated), the 20,000-character limit is unchanged for every language, and the function refuses what could not be stored (for example 20,000 four-byte characters) with the existing `Invalid question answer` (23514). Why: "the same length as English" is 20,000 Arabic letters = 40,000 bytes, which does not fit in 30,000 bytes; counting bytes in the function instead would have kept Arabic at about 15,000 characters. |
| A5-07 | `private.homework_enrolled` and `private.caller_visible_homework` (the student branch) hide a version from a student who has no submission on it when a later version of the same family is published. A new start on an old version is refused (`42501 Active enrollment required`, which the route already answers as "unavailable"). A student with work on the old version keeps reading, saving, handing in and retrying it. Teachers see every version, as before. |
| A0-09 | A detail-only `exam_save` (only `kind`, `title`, `description`, `chapterIds`, `coversAllChapters`, `heldOn`) locks the exam `FOR NO KEY UPDATE`; any other save keeps `FOR UPDATE`. A student's answer **save** in `exam_work` takes the exam `FOR KEY SHARE`. A start, retry and hand-in keep `FOR SHARE`: `exam_settle`'s release check skips an exam a start holds `FOR SHARE`. |
| A6a-07 | `exam_lifecycle` `reschedule` refuses a starting day before today (Cairo) for a per-Group exam: 23514 `The new day has passed` (words: `time_passed`). **`exam_save` has no such check today** (the row says "as `exam_save` does"; it does not), so it was not added there: a published exam's times move with Reschedule. |
| A6a-08 | `exam_save` checks the lengths before its first write: title 200, notes 8,000, a question 10,000, an option 500, a model answer 10,000 characters. Each answers 23514 with a plain message and a detail naming the field, for example `The title is too long` and `{"reason":"too_long","field":"title","max":200}`. The web route answers `{kind:'invalid', reason:'too_long'}`; the words are `ex.fail.too_long`. `exam_check` could not be the place: it runs after the write, on rows the tables have already accepted. |
| A6a-09 | A late save or hand-in in `exam_work` is settled first and then **returned**, not raised: `{"refused":true,"reason":"deadline_passed","message":"Time is up","attemptId":...}`. The try is already handed in at its deadline by the refused call itself, so the auto-submit stays (a raise rolled it back). A try the student handed in themselves is still refused as stale. The route turns the answer into the same 409 `refused deadline_passed` as before; the screen needs no change. |
| A8-09 | The report definitions are written as a short teacher help (`docs/ai/REPORTS_HELP.md`) with English and Arabic strings `rp.help.*` (below). The partner decides where it shows. |

## Functions changed

All in `20261224120000_single_fixes.sql`, each from its latest definition. `md5` is `md5(replace(pg_get_functiondef(oid), chr(13), ''))`, with the `lock_timeout` setting (a `create or replace` drops it; it is set again with `alter function`).

| Function | Starting migration | md5 before (parent) | md5 after |
| --- | --- | --- | --- |
| `private.is_enrolled(uuid)` | `20261001230357_lms_authorization` | `29610d423db678749772379716badcb5` | `1fcbc7610e05fde4d6f9c38625d77f28` |
| `private.protect_last_owner()` | `20261010144028_allow_organization_owner_cascade` | `ec41c384d54c9b6992a32afef930d351` | `1df7b266b906c3943542f29a92386742` |
| `private.platform_provision_teacher(jsonb,text)` | `20261105130000_teaching_space_name` | `49a051b7fd35adb4bbedf3499568ddc0` | `fc1273510c5e90d833c9979ac9ffe1b9` |
| `private.edit_learning_content(uuid,text,uuid,uuid,timestamptz,jsonb)` | `20261219120000_content_locks` | `538e49f8a5ef82fe04528a3b1234ab81` | `24fa9217a78e6c9f1e2158d60ed7e8ea` |
| `private.materialize_group(uuid)` | `20261014054726_complete_group_attendance_workflows` | `0cb485fdaf7ea4f882a74eea78ce07b1` | `db5c2c8aa53d6d535ce38c52e8f41791` |
| `private.group_slot_time(date,time,text)` (new, `stable`, closed to every role) | | (absent) | `5579803c81e1eb2aa71ffd8760a8353e` |
| `private.homework_work(uuid,text,uuid,bigint,jsonb)` | `20261218120000_run_locks` | `949f6206fcbcd4716cbcda8d009a6135` | `c91784fdccf08e18bcfcd2cb80555519` |
| `private.homework_enrolled(uuid)` | `20261128120000_my_scope_groups_work` | `c8626ed1a26a8326374ae5b92986c650` | `6ba7b9e23567e12f89cb2db678017f43` |
| `private.caller_visible_homework()` | `20261128120000_my_scope_groups_work` | `434f66d31c2a929d59977b1607247136` | `86fc6175e31ae5dc8e29a0b580894944` |
| `private.exam_save(uuid,uuid,bigint,jsonb)` | `20261128140000_full_time_rule` | `d874e34d6b1f43ec923de62fabdba49a` | `44463f9917d98924d66f35fb79fee960` |
| `private.exam_work(uuid,text,bigint,jsonb)` | `20261218120000_run_locks` | `4ce4a089943b742f8a2223181c094bf7` | `66428b74b52f94a4ba28fd7b90dafe71` |
| `private.exam_lifecycle(uuid,text,bigint,jsonb)` | `20261128140000_full_time_rule` | `f2ff63af2752b2b08249224b0ed8b7e3` | `3030fd9cb8927d3562c1a46b9883185c` |

`lock_timeout = '3s'` is set again on the eight that had it (`protect_last_owner`, `platform_provision_teacher`, `edit_learning_content`, `materialize_group`, `homework_work`, `exam_save`, `exam_work`, `exam_lifecycle`). The other three
and the new helper never had it. **76 functions still carry it** (`time-limits-fanout.sql` passes unchanged). Also in the migration: `homework_responses_response_check` is dropped and added again (80,000 bytes, `NOT VALID` then `VALIDATE`); no table or grant otherwise changes.

## Proof

Taken with `supabase/tests/single-fixes.sql` (93 checks, one labelled line each, registered in `SUITES` before `live-class`) and the race `scripts/single-fixes-proof.cjs` (in `RACES`, mapped in `RACE_SUITES`). The "before" column is taken on the parent's migrations
(the migration file did not yet exist) with `LMS_SF_OBSERVE=1 LMS_SQL_ONLY=single-fixes-proof`, which runs the suite with every difference recorded instead of stopping; the "after" is the normal run. Local PostgreSQL 17, UTC, synthetic data.
Before: 49 of 93 checks agree with the new behaviour (the controls, which assert that what was right stays right) and **44 differ**; after: 93 of 93.

| Finding | Check | Before (parent `d66310e`) | After |
| --- | --- | --- | --- |
| A0-09 | a student's answer save while a rename of the exam is held 700 ms (3 tries) | waited 717, 715, 714 ms | waited 5, 10, 12 ms |
| A0-09 | six renames while 8 students save without a pause | a rename waited median 1,050 ms, longest 2,222 ms (5,059 saves, 0 refused; it grows with the number of saves) | median 14 ms, longest 21 ms (729 saves, 0 refused) |
| A0-09 | lock list | `exam_save`: `update`; `exam_work`: `share`, `key share`, ... | `no key update | update`; `key share | share | key share | update | share | update | update | update` |
| A0-12 | `show timezone` in the runner | Africa/Cairo (server default) | UTC, asserted per session |
| A0-14 | the same transaction 0.6 s after an enrollment ended | still enrolled (`now()`) | not enrolled |
| A1-06 | the only owner who can sign in (the other owner is suspended) leaves, or becomes admin | allowed (the space is left with a suspended owner) | `ERR 23514 Organization requires an active owner`, both |
| A1-07 | the same email again, the first invitation expired | a second space is made (2 spaces) | `ERR 23505 An expired invitation already exists for this email. Reissue it instead.`; still 1 space; Reissue works; a live invitation keeps its old refusal; after a revoke a new provisioning is allowed |
| A2a-06 | `edit_lesson`, `edit_segment`, `edit_block` on an archived course | saved | `ERR PT409 Course archived`, nothing changed; a caller who may not edit still gets `42501` first; a published course edits as before |
| A2a-10 | `edit_module_details` with `group_type` and `chapter_number` | accepted and discarded | `ERR 23514 Invalid chapter details`; title, summary and description alone are accepted |
| A4-05 | slot 2027-04-30 00:00, 00:30 | (`group_slot_time` absent) the old rule skipped the slot | created at 01:00 = `2027-04-29 22:00:00+00`; 01:00 and 01:30 kept; 2027-10-28 23:30 kept once at `21:30:00+00`; an ordinary day unchanged |
| A5-05 | `save` with null, `{}`, no `fileIds`, no `answers` | accepted; the draft's 3 answers were deleted (0 left) | `ERR 23514 Invalid answer snapshot`, all four; the draft keeps its 3 answers |
| A5-06 | 20,000 Arabic letters (40,000 bytes) | `ERR 23514 new row for relation "homework_responses" violates check constraint` | stored; 20,001 Arabic or 20,000 four-byte characters: `ERR 23514 Invalid question answer`; table limit 80,000 bytes |
| A5-07 | a student with no work, two versions published | sees versions `1,2`; can start version 1 | sees `2`; start on version 1: `ERR 42501 Active enrollment required`; a student with work on version 1 sees `1,2`, saves and hands in; with no newer published version version 1 is open again |
| A6a-07 | reschedule a per-Group exam to 2020-01-01 or to yesterday (Cairo) | accepted | `ERR 23514 The new day has passed`; today and a coming day are accepted |
| A6a-08 | title 201, notes 8,001, question 10,001, option 501, model answer 10,001 characters; and a rename to 201 | `ERR 23514 new row for relation ... violates check constraint ... Failing row contains (...)` (the row's content) | `ERR 23514 The title is too long` (and the notes, `Question 2`, the option of question 1, the model answer of question 1) with `{"reason":"too_long","field":...,"max":...}`; 200 and 8,000 are stored |
| A6a-09 | a save after the deadline | `ERR PT409 This try was handed in`; the hand-in rolled back (the try stayed in progress until the next read) | `{"refused":true,"reason":"deadline_passed","message":"Time is up"}`; the try is already `submitted`, auto, at its deadline; a hand-in after the deadline gets the same answer; a student's own hand-in then a save: still `PT409 {"reason": "stale"}` |

## Existing tests changed, and why

| File | Change | Why |
| --- | --- | --- |
| `supabase/tests/course-content-tree.sql` | the lesson-description edit of an archived course now asserts the refusal `PT409` and that nothing was saved (was: "not structure, still saves"); the two `edit_module_details` calls lose `group_type` and `chapter_number` | A2a-06 reverses that behaviour on purpose; A2a-10 removes the fields |
| `supabase/tests/chapter-metadata.sql` | the one `edit_module_details` request loses the two fields; the summary-size request loses them (so it tests the summary and not the field refusal); one new check refuses them | A2a-10 |
| `scripts/milestone2-concurrency.cjs` | the request loses the two fields | A2a-10 |
| `supabase/tests/exams.sql` | the late save asserts the returned refusal (`refused`, `deadline_passed`, `Time is up`) instead of `denied PT409`; the next line says the try was already handed in by that save | A6a-09 |
| `supabase/tests/my-scope-2b.sql` | the old copy `homework_enrolled_before` carries the A5-07 rule | the suite proves the 2B rewrite changed no answer; A5-07 changes one on purpose, so the old copy has it too |
| `supabase/tests/lock-set-content.sql` | the `edit_learning_content` md5 pins; "delete_segment locks the course before it reads the archived status" now looks for the archived read after the lock, and a new check says the refusal at the top takes no lock | the function changed; the top refusal is a second 'Course archived' |
| `supabase/tests/lock-set-run.sql` | the `exam_work` lock list | A0-09 |
| `supabase/tests/legacy-exams-dropped.sql` | the md5 pins of `exam_save`, `exam_work`, `exam_lifecycle` | the functions changed |
| `scripts/teacher-foundation.test.cjs` | a `track12` block pins four baseline files by SHA-256 (`frontend/locales/ar.ts`, `en.ts`, `shared/contracts/lessons.ts`, `supabase/tests/chapter-metadata.sql`); every earlier pin or pair for them yields to it, as every track's block does | the files changed; nothing is weakened |
| `scripts/content-locks.test.cjs`, `run-locks.test.cjs`, `time-limits.test.cjs`, `support-push-email.test.cjs` | the runner-order regular expressions accept `'single-fixes'` before `'live-class'` and `'single-fixes-proof'` after `'support-proof'` | the new registrations |
| `scripts/platform-admin.test.cjs`, `scripts/teacher-exams.test.cjs`, `scripts/exams-student.test.cjs` | new cases only (the reason `expired_exists`, `too_long` and `time_passed`, the late-save refusal) | A1-07, A6a-07 to A6a-09 |

Pins that moved: the md5 pins of `exam_save`, `exam_work`, `exam_lifecycle` (`legacy-exams-dropped.sql`), of `edit_learning_content` (`lock-set-content.sql`, two pins), the `exam_work` lock list (`lock-set-run.sql`), the `track12` pins above. `time-limits-fanout.sql` (76 functions), `worker-retention.sql`,
`support-push-email.sql`, `full-time-rule`, `groups-attendance` and `my-scope-2b`'s md5 pins did not move.

**`listing-performance` fails on the parent and on this branch** for a reason unrelated to this track: its check `student_administration keeps its language, SECURITY DEFINER and empty search_path` expects `proconfig` to be only `search_path`, and track E's `lock_timeout` (migration `20261220120000`) made it `search_path` and `lock_timeout`.
It stays out of the full run (the brief excludes it unless a listing read changed; `caller_visible_homework` did change, and it is covered by `my-scope-2b`, `homework`, `homework-reads` and `homework-rules`, which pass).

## Test counts

- SQL, full set once at the end (`listing-performance` excluded): **63 suites and 30 races, all passed** (205 s wall clock).
- `npm run check`: **1,023 node tests, 0 failures**, `check:boundaries` clean, typecheck clean, lint 0 errors (3 `<img>` warnings that were already there).
- Staging-layout run with no git (extracted `git archive HEAD`, `PATH` without git): `npm test` 1,023 tests, **0 failures** (1,020 pass, 3 skipped because they need git history), `npm run typecheck`, `npm run lint` (0 errors) and `npm run check:boundaries` clean.

## UI strings added (for the partner to restyle)

| Key | English | Arabic |
| --- | --- | --- |
| `pa.err.expired_exists` | An invitation for this email expired without being accepted, and its teaching space is still there. Open that space and use "Replace invitation" instead of creating a second one. | انتهت صلاحية دعوة لهذا البريد دون أن تُقبل، ولا تزال مساحة التدريس الخاصة بها موجودة. افتح تلك المساحة واستخدم «استبدال الدعوة» بدلًا من إنشاء مساحة ثانية. |
| `ex.fail.too_long` | Something you typed is too long for the exam: the name (200 characters), the notes (8,000), a question or a model answer (10,000) or an option (500). Shorten it and save again. | نص كتبته أطول من المسموح في الاختبار: الاسم (200 حرف) أو الملاحظات (8,000) أو السؤال أو الإجابة النموذجية (10,000) أو الخيار (500). اختصره ثم احفظ من جديد. |
| `rp.help.title` ... `rp.help.moved` (8 keys) | the report definitions, in `docs/ai/REPORTS_HELP.md` | the same, in Arabic; no screen uses them yet |

`ex.fail.time_passed` (existing) now also answers the A6a-07 refusal. The late-save refusal uses the existing `deadline_passed` words. The route does not yet send the field name of `too_long` to the screen (the database answers it in the detail); the screen says which kinds of text have limits.

## What the owner's chat checks on dev (after it applies the draft; nothing here was applied)

1. Apply `20261224120000_single_fixes.sql` on dev and run `select count(*) from pg_proc p where p.pronamespace='private'::regnamespace and p.proconfig @> array['lock_timeout=3s']` : **76**.
2. **A5-06:** the migration validates a new check on `homework_responses` (a brief scan of the table). Save an Arabic essay of about 18,000 letters as a test student: it is stored.
3. **A6a-09:** with a test exam and a 1-minute limit, save an answer after the minute is up: the screen shows the "time is up" refusal and the try is already handed in (open the exam again: no second hand-in, same score).
4. **A5-07:** publish a corrected version of a test homework: a student who has not started sees only the new one; a student with a draft on the old one still opens it.
5. **A1-07:** try to provision the same email as an expired invitation: the admin screen shows the "Replace invitation" words, in English and in Arabic.
6. **A0-09:** while one teacher renames a live exam, a student's answer saves stay fast (watch the Server-Timing of the work route).
7. **A2a-06 / A2a-10:** edit a lesson of an archived test course: it says the course is archived; rename a chapter: it works without a type or number.
8. A4-05 has no dev check (the day is 2027-04-30, and the Group time zone is Cairo only); the helper is proved directly.
9. Outside the repo: nothing else. No environment setting, no Storage change, no VPS change.
