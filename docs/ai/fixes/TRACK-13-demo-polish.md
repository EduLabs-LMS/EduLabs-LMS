# Fix track 13: demo polish (A8-10, A8-11, A8-12)

Branch `claude/fix-13-demo-polish` (from `claude/fix-12-single-fixes` at `1e2d047`, track H). This is audit track I, FIX_LIST group 13. Status: **fixed in branch, awaiting dev; the
migration is a draft, not applied anywhere except the local test database the SQL runner builds, not merged, no pull request**.

No earlier migration is edited: `git diff 1e2d047 HEAD --stat -- supabase/migrations` shows only the new file `20261225120000_demo_polish.sql` (sha256 `e1f521814088ecf6acf7f65ffc51915c1dfc956bff2fc351255a97f8260648d7`).
One transaction, LF, `-text` in `.gitattributes`, one line in `scripts/migrations.sha256`. This is demo seed **version 12** (DECISIONS.md, the demo-seed versioning rule).

## What changed, finding by finding

| Finding | Change |
| --- | --- |
| A8-10 | The five notices of versions 3 to 11 (all in the real owner's bell, three with a Group id as target) are replaced by **three notices for Demo Student 1**, keys `demo:<org id>:notification:1` to `:3`: `lesson_published` (the first published demo lesson), `exam_released` (Student 1's released result of "Magnetism: unit test (released)") and `homework_released` (Student 1's released correction of "Magnetic field of a wire"). Each resource is a real demo row, so the link opens for that student. **Dropped:** `support_reply` (a demo space has no support ticket, and tickets are not in the seed's table list) and `account_approved` (it never has a link). The owner's bell is empty after a Fill, nobody else gets a demo notice, nothing is queued for push. `notification_opens` keeps listing `demo:` notices ("always listed", track G1) and is untouched. Clear removes them by the key prefix, as before. |
| A8-11 | **Option taken: text only.** `demo_homework_try` no longer creates a photo row (its `p_photo` argument stays in the signature and does nothing). A shared image would need a storage object under every demo assignment's own path on every environment (a storage step the seed cannot do), so the safer choice is no photo. The 22 ready rows are gone. **One row stays**: Demo Student 1's photo of "Magnetism review" as a `deleted` upload with its answer link (a deleted photo has no file, so nothing is missing there, and the correcting screen still shows the "deleted to free space" state). Seed rows: 997 before, 953 after (44 fewer: 22 uploads and 22 links). |
| A8-12 | `platform_demo_status` adds `filledDaysAgo` (whole days since the Fill, never negative, `null` while not filled). New `private.platform_demo_refresh(uuid)` (security definer, `search_path=''`, platform administrators only, `42501` for anyone else) = `demo_clear_core` then `demo_fill_core` in one function, so one transaction; wrapped by `public.platform_demo_refresh(uuid)` (security invoker); EXECUTE for `authenticated` only. The guards are Clear's and Fill's own: not a demo space `PT409`, a real enrolled student blocks it (A8-14 stays: the refusal names "enrolled students"), the teacher must have accepted; any refusal rolls both halves back (proved with a trigger that breaks the Fill after the Clear half ran). It answers with the Fill counts plus `removedRows`. Clear and Fill each write their usual audit row (`demo.clear`, `demo.fill`); no new audit action. The "Refresh a space that has nothing filled" case simply fills it. |
| Student 14 | Track M's move is untouched: `demo_fill_core` is the 20261214120000 body with only the notices block, the photo-row statement and the version changed. |

### UI (smallest change, for the partner to restyle)

Admin demo section (`frontend/features/platform-admin/demo-section.tsx`): next to the fill time, "N day(s) ago"; one **Refresh demo data** button between Fill and Clear (enabled when filled and the teacher has accepted) with a confirmation like Clear's. Route verb `refresh` in
`server/http/platform-admin-demo.ts`, `refresh()` in `server/services/platform-demo.ts`, the contract `DemoAction` and `DemoStatus.filledDaysAgo`, `platform_demo_refresh` in `database.types.ts`. Strings in English and Arabic: `pa.demo.refresh`, `pa.demo.refresh_confirm`, `pa.demo.refresh_yes`, `pa.demo.refreshed`, `pa.demo.filled_days_ago`.

## Functions changed

Each `create or replace` starts from the latest definition (`git grep` over all migrations). md5 is `md5(replace(pg_get_functiondef(p.oid),chr(13),''))`, local PostgreSQL 17.

| Function | Starting migration | md5 before (parent) | md5 after |
| --- | --- | --- | --- |
| `private.demo_homework_try(uuid,uuid,uuid[],uuid,integer,timestamptz,boolean,text,integer,boolean)` | `20261109120000_homework_teacher_rules` | `8677164c2a236886fa9dd15d32f73f55` | `a947eea2f44ae9d737065f49d6dcdca4` |
| `private.demo_fill_core(uuid,uuid)` | `20261214120000_student_move` | `33f780263be9866ec2012d30d89fd5a2` | `9318fe54eeeee4909cb4243a6aa69530` |
| `private.platform_demo_status(uuid)` | `20261214120000_student_move` | `d54093c75663f3bc60a4b73054b449c9` | `93162efa3e28059fbfc99febfae886b6` |
| `private.platform_demo_refresh(uuid)` (new) | | (absent) | `6bcccef4ed5768e7d9e2683e5cf0a628` |
| `public.platform_demo_refresh(uuid)` (new) | | (absent) | `a9560e4970af192662de46977cb52901` |

Unchanged and checked: `private.demo_clear_core` (`d323df24d3f9a1414ffa0fba94bc0a4b`, from `20261217120000`; it already removes events by key prefix, results and submissions, and demo students' notifications), `public.platform_demo_status` (`e2446aa5c4e70d638ebf40d64ddc8e5e`).
`lock_timeout = '3s'` is set again on `demo_fill_core` (the only replaced function that had it; `demo_homework_try` and `platform_demo_status` never had it; the new functions do not get it, so the list stays at **76 functions** and `time-limits-fanout.sql` passes unchanged).
No existing suite pins these md5s (checked in `legacy-exams-dropped`, `lock-set-run`, `lock-set-content`, `time-limits-fanout`, `worker-retention`, `support-push-email`, `single-fixes`).

## Proof

`supabase/tests/demo-polish.sql` (registered in `SUITES` after `single-fixes`, before `live-class`; rolls back; synthetic data; passes on local PostgreSQL 17 and on PGlite 18). "Before" is the parent's migrations (the probe run on `1e2d047`).

| Finding | Check | Before (parent) | After |
| --- | --- | --- | --- |
| A8-10 | notices of a filled space in the real owner's bell | 5 (3 with a Group id as resource; links NULL) | 0 |
| A8-10 | demo notices and who gets them | 5 events, all for the owner | 3 events, all for Demo Student 1; lesson = a published demo lesson, result = the recipient's own released result, correction = the recipient's own released correction; none points at a Group or the space; no real user (teacher, other teacher, student, admin) receives one; no delivery queued; `notification_opens` true for all |
| A8-10 | Clear and Refresh | Clear removed them | Clear removes them (0 `demo:` events left); Refresh rebuilds 3, not 6; space B untouched |
| A8-11 | ready photo rows with no stored file | 22 (storage objects: 0) | 0; one `deleted` row with its link; 72 tries unchanged; storage objects 0 |
| A8-11 | seed rows / `removedRows` of a plain Clear | 997 / 1569 | 953 / 1525 |
| A8-12 | status after a Fill 3 days 5 hours ago | no age (`filled`, `filledAt` only) | `filledDaysAgo` 3; 0 for a fresh or future time; `null` while empty |
| A8-12 | Refresh | two clicks (Clear, Fill), not one transaction | `platform_demo_refresh`: 28 new demo students, fill time moved on, one Clear row and one Fill row audited, answer = Fill counts plus `removedRows`; the space's teacher, a student and anon: refused (`42501` / no EXECUTE) |
| A8-12 | refusals | | not a demo space `PT409`; unknown space `PT409`; a real enrolled student `PT409` naming "enrolled students" and nothing removed; a Fill that breaks after the Clear half ran (test trigger, `55000`): everything rolled back, the demo is as it was |
| settings | `demo_fill_core` keeps `lock_timeout=3s`; `platform_demo_refresh` security definer with empty `search_path`; public wrapper security invoker; seed functions closed to `authenticated` | | all true |

## Existing tests changed, and why

| Test | Change | Why |
| --- | --- | --- |
| `demo-clear-robust`, `demo-students`, `demo-notifications`, `demo-students-screen`, `course-content-tree`, `demo-homework`, `homework-correct`, `exams-demo`, `exams-student`, `demo-seed-8`, `reports-demo`, `helper`, `live-class`, `group-move` | expected seed version 11 -> 12 (fill answer, `seed_version`, audit row, `latestSeedVersion`) | demo-seed versioning rule |
| `demo-clear-robust`, `demo-students`, `exams-demo`, `exams-student`, `helper`, `live-class`, `homework-correct`, `demo-homework` | row counts: recorded rows 997 -> 953, `removedRows` 1525 for a plain Clear (1569 before; 1577, 1570 in the variants), homework rows 691 -> 647 (audit 695 -> 651), the homework-correct recording check 133 -> 129 | 22 photo uploads and their 22 links are not created (A8-11) |
| `demo-homework` | the three photo expectations (`20 kept/20 photos` -> `0 photos`; "23 photos are 1 to 2 MB rows" -> one deleted row; the Closed list's `imageBytes` true -> false; "bytes of its photos" -> 0 bytes; Delete images deletes 0 files) | text-only answers (A8-11) |
| `homework-correct` | "two photos and one deleted" -> "0 photos / 1 deleted"; student 2's photo -> no file | text-only answers; student 1's deleted photo stays |
| `demo-notifications` | rewritten for the new notices: 3 for a demo student, none for the teacher or another teacher, Clear and Fill again | A8-10 (a decision of this track's prompt: demo notices go to demo students) |
| `course-content-tree` | the lesson notice is key `:1` (was `:2`) | A8-10 |
| `scripts/student-move.test.cjs`, `helper.test.cjs`, `homework-rules-migration.test.cjs` | `latestDemoSeedVersion = 12` (they pin "the latest") | versioning rule |
| `scripts/demo-spaces.test.cjs` | status carries `filledDaysAgo`; Refresh in the service and HTTP tests | A8-12 |
| `scripts/single-fixes.test.cjs` | `'single-fixes','demo-polish','live-class'` order | the new suite is registered before `live-class` |

## Decisions taken (not recorded before; the safer option)

- **A8-10:** the demo notices go to a demo student, so the real teacher's bell is empty; `support_reply` and `account_approved` are dropped; three kept. They duplicate the notices the real events already give demo students (for example 20 `exam_released`, 29 `homework_released`); they are kept because the prompt asks for notices that open, and Clear removes them with the others.
- **A8-11:** text only (no shared image).
- **A8-12:** Refresh needs an accepted teacher in the screen (Fill's rule) and is allowed in the database on an empty demo space (then it is a Fill). A confirmation precedes it, like Clear.

## What the owner's chat checks on dev

Before the apply: the admin demo section of a demo space shows no age, no Refresh button; a filled space has 22 ready photo rows and the teacher's bell holds five demo notices.
After the apply: `select md5(replace(pg_get_functiondef(p.oid),chr(13),'')) ...` for the five functions above equals the table; `proconfig` of `private.demo_fill_core(uuid,uuid)` still has `lock_timeout=3s` (76 functions in all); `platform_demo_status` of a demo space reports `latestSeedVersion` 12 and, if filled, `filledDaysAgo`. **An already filled demo space is not upgraded in place**: use Refresh (or Clear then Fill) to get version 12; the status says "outdated" until then. Do it only on a demo space the owner means, never on a real one: Refresh deletes the teacher's own work inside the demo.
Nothing outside the repo is needed: no VPS, env or Storage change (that is why the photos are text only).

## Test counts

- `npm run check`: 1030 tests, 0 failures (the new `scripts/demo-polish.test.cjs` has 6); typecheck and lint pass (3 lint warnings, 0 errors).
- Full SQL run, once, on local PostgreSQL 17 (`--postgres`), `listing-performance` left out (no listing read changed): **64 suites and 30 races, all passed** (`demo-polish` included). `demo-polish` also passes alone on PGlite 18.
- Staging-layout run with no git (`stg-I`): `npm test` 1030 tests, 1027 pass, 0 fail (3 skipped), typecheck, lint and `check:boundaries` pass.
