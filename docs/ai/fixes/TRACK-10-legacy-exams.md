# Fix track 10: the legacy exam system is removed (A6b-07, A6b-08, A6b-09; A6b-06 code)

Branch `claude/fix-10-legacy-exams` (from `claude/fix-11-website-off` at `7c69c9e`). Status: **fixed in branch, awaiting dev; the migration is a draft,
not applied anywhere except the local test database the SQL runner builds, not merged**. Findings: **A6b-07**, **A6b-08**, **A6b-09** (FIX_LIST group 10;
the code half of A6b-02 and A6b-06 was done in tracks 1 and 4/9, the stop-gap A6b-03 to A6b-05 in track 1). The owner decided on 2026-11-16 that the legacy
exam system is retired and the new exams (`private.exams`, `exam_*` functions) are the only ones used; the dev counts of 2026-11-17 were all 0.

The order of the decision (A0-13) is followed: code first (this branch's first commit), then the drop migration (second), then tests, seed and docs.

## What the migration does: `20261217120000_legacy_exams_drop.sql` (DRAFT)

One transaction, LF, `-text` in `.gitattributes`, one new line in `scripts/migrations.sha256`. Statements, in this order, and nothing else:

1. `create or replace` of eight functions and one view that the legacy system shared with the rest of the product, each starting from its latest
   definition, with only the legacy branch removed (diffs below).
2. `drop table` of the ten legacy tables, children first, one statement per level, **no `CASCADE`**.
3. `drop function` of the 77 legacy functions with full signatures, **no `if exists`**, the 27 public wrappers before the 50 private definers.
4. `notify pgrst,'reload schema';`

No grant, revoke, policy, trigger, constraint, data or storage statement. If anything outside the list still depends on a dropped object, the
migration fails and rolls back (the dry apply on the local database did not fail; no `CASCADE` was needed).

### Dropped tables (10)

`public.assessment_responses`, `private.assessment_question_outcomes`, `private.exam_grade_changes`, `private.assessment_answer_keys`,
`public.assessment_attempts` and `private.assessment_participations` (one statement: they point at each other), `public.assessment_options`,
`public.assessment_questions`, `public.offering_assessments`, `public.assessments`.

`private.exam_grade_changes` and its trigger function `immutable_grade_change` are legacy (A6b-08); Part 6a listed them as new-exam objects by mistake.
The new exams keep their own history in `private.exam_*` tables, which are untouched.

### Dropped functions (77)

```
public.clone_assessment(uuid,text)
public.clone_exam_schedule(uuid)
public.decide_exam_retry(uuid,text,bigint)
public.finalize_assessment_grade(uuid)
public.get_assessment_answer_keys(uuid)
public.get_assessment_results(uuid)
public.get_exam_attempt_content(uuid)
public.get_exam_definition(uuid)
public.get_exam_definition_v2(uuid)
public.get_exam_grade_changes(uuid)
public.get_exam_grading_detail(uuid)
public.get_exam_review(uuid)
public.get_exam_submission_page(uuid,uuid,integer)
public.get_exam_summaries(uuid[])
public.grade_assessment_response(uuid,numeric,text)
public.grade_exam_paper(uuid,bigint,jsonb,text,text,uuid)
public.release_exam_result(uuid,uuid,bigint)
public.release_exam_review(uuid,uuid,bigint)
public.save_assessment_response(uuid,uuid,jsonb,uuid)
public.save_exam_answers(uuid,bigint,jsonb)
public.save_exam_definition(uuid,uuid,timestamp with time zone,jsonb)
public.save_exam_definition_v2(uuid,uuid,timestamp with time zone,jsonb)
public.save_exam_response(uuid,uuid,jsonb,uuid,bigint)
public.set_assessment_answer_key(uuid,jsonb)
public.start_assessment_attempt(uuid)
public.submit_assessment_attempt(uuid)
public.sync_exam_participation(uuid)
private.private.assessment_response_uses_media(uuid)
private.private.auto_grade_attempt(uuid)
private.private.auto_grade_attempt_v17(uuid)
private.private.can_grade_assessment(uuid)
private.private.can_view_assessment(uuid)
private.private.clone_assessment(uuid,text)
private.private.clone_exam_schedule(uuid)
private.private.decide_exam_retry(uuid,text,bigint)
private.private.exam_enrolled(uuid)
private.private.exam_integrity()
private.private.exam_state(uuid,uuid)
private.private.finalize_assessment_grade(uuid)
private.private.finalize_assessment_grade_v17(uuid)
private.private.finish_exam_attempt(uuid)
private.private.get_assessment_answer_keys(uuid)
private.private.get_assessment_results(uuid)
private.private.get_exam_attempt_content(uuid)
private.private.get_exam_definition(uuid)
private.private.get_exam_definition_v2(uuid)
private.private.get_exam_grade_changes(uuid)
private.private.get_exam_grading_detail(uuid)
private.private.get_exam_review(uuid)
private.private.get_exam_submission_page(uuid,uuid,integer)
private.private.get_exam_summaries(uuid[])
private.private.grade_assessment_response(uuid,numeric,text)
private.private.grade_assessment_response_v17(uuid,numeric,text)
private.private.grade_exam_paper(uuid,bigint,jsonb,text,text,uuid)
private.private.grade_on_submission()
private.private.immutable_grade_change()
private.private.lock_exam(uuid,uuid)
private.private.preserve_assessment_history()
private.private.reconcile_exam(uuid)
private.private.refresh_exam_grade(uuid)
private.private.release_exam_result(uuid,uuid,bigint)
private.private.release_exam_review(uuid,uuid,bigint)
private.private.require_completed_response_file()
private.private.save_assessment_response(uuid,uuid,jsonb,uuid)
private.private.save_assessment_response_v17(uuid,uuid,jsonb,uuid)
private.private.save_exam_answers(uuid,bigint,jsonb)
private.private.save_exam_definition(uuid,uuid,timestamp with time zone,jsonb)
private.private.save_exam_definition_v2(uuid,uuid,timestamp with time zone,jsonb)
private.private.save_exam_response(uuid,uuid,jsonb,uuid,bigint)
private.private.set_assessment_answer_key(uuid,jsonb)
private.private.start_assessment_attempt(uuid)
private.private.start_assessment_attempt_v17(uuid)
private.private.submit_assessment_attempt(uuid)
private.private.submit_assessment_attempt_v17(uuid)
private.private.sync_exam_participation(uuid)
private.private.valid_objective_key(uuid)
private.private.validate_exam_settings()
```

Part 6b counted 76. The local database has 77: Part 6b did not list `private.grade_on_submission()` or `private.exam_enrolled(uuid)`, and
`private.assessment_response_uses_media(uuid)` was added by track 1 after the report. Every one of the 77 is referenced by no remaining function, view,
policy or trigger (checked on the migrated local database, and by `supabase/tests/legacy-exams-dropped.sql`).

The new exam system keeps its `exam_*` functions: **59** in `public` and `private` after the apply (62 before; the three that go are `exam_state`,
`exam_integrity` and `exam_enrolled`, which read the legacy tables). The brief said 57; the count above is what the database holds. None of the
59 changes: the md5 of `pg_get_functiondef` for each is pinned in the SQL suite and is the same before and after.

### Shared pieces edited (start migration, legacy branch removed)

| Piece | Started from | md5 before (at `7c69c9e`) | md5 after the apply |
| --- | --- | --- | --- |
| `private.archive_unused_lesson_upload(uuid)` | `20261018091735` | `809715c572fc440e4cde06228c85bd72` | `c4214f13c4c1859f1f4e3d65d03671c5` |
| `private.can_remove_lesson_upload(text,text)` | `20261018091735` | `5f14f33b02defc723a886e187c96d321` | `a1520a06680f0518586932e24e8abb7e` |
| `private.can_upload_media(text,text)` | `20261013141230` | `0edc88138f2aa6f607b3711280857e5d` | `91419828e5ab461f23395eea49c7b7ee` |
| `private.check_lms_integrity()` | `20261001230955` | `186c2e346e88bda7d6844b0245bab04e` | `8c901da1027475e82a2694b98d9fa159` |
| `private.complete_media_upload(uuid)` | `20261013141230` | `036184d7be34a6fee33b70cbe46a1c13` | `61f0ea84c00e309b045814b09de849b7` |
| `private.demo_clear_core(uuid,uuid)` | `20261114120000` | `841b5393cae1890a325a5f4396c38577` | `88e82de824386b50a5f3a34af9eca92f` |
| `private.notification_business_event()` | `20261119120000` | `6fc0413ad50c7d66413caa84d20253e5` | `cbffe0ca2a0fd570b937a0be5436f0b4` |
| `private.notification_link(uuid,uuid)` | `20261119120000` | `ab74223ba9c7eefb1346c90210814bdb` | `7fa2951a7fcba14999ae30f0379a8a03` |
| `view private.expired_media_uploads` | `20261124120000` | `f2c246bf0083892168e04b1c98c99978` | `82cab1f99a704bc14693d5f92ed11b96` |

(`pg_get_functiondef` md5; for the view, `pg_get_viewdef`.) Starting migrations: `check_lms_integrity` 20261001230955_lms_verification_fixes;
`can_upload_media` and `complete_media_upload` 20261013141230_complete_lesson_workflows; `can_remove_lesson_upload` and
`archive_unused_lesson_upload` 20261018091735_lesson_covers; `notification_business_event` and `notification_link` 20261119120000_live_class;
`demo_clear_core` 20261114120000_exams; view `expired_media_uploads` 20261124120000_close_direct_table_access.

**`archive_unused_lesson_upload`**

```diff
<  if exists(select 1 from public.lessons l where l.cover_asset_id=m.id) or exists(select 1 from public.lesson_blocks b where b.media_asset_id=m.id) or exists(select 1 from public.
>  if exists(select 1 from public.lessons l where l.cover_asset_id=m.id) or exists(select 1 from public.lesson_blocks b where b.media_asset_id=m.id)
< 
```

**`can_remove_lesson_upload`**

```diff
<  and not exists(select 1 from public.assessment_responses r where r.media_asset_id=m.id)
< 
```

**`can_upload_media`**

```diff
<  or exists(select 1 from private.lesson_upload_scopes u where u.asset_id=m.id and private.can_edit_course(u.course_id))))
<  or (m.bucket='lms-submissions' and private.is_enrolled(m.offering_id))))
>  or exists(select 1 from private.lesson_upload_scopes u where u.asset_id=m.id and private.can_edit_course(u.course_id))))))
< 
```

**`check_lms_integrity`**

```diff
<  elsif tg_table_name='offering_assessments' then
<    select o.course_id into course from public.course_offerings o where o.id=(row_data->>'offering_id')::uuid;
<    select a.course_id into other_course from public.assessments a where a.id=(row_data->>'assessment_id')::uuid;
<    if course is distinct from other_course then raise exception 'Assessment and offering belong to different courses' using errcode='23514'; end if;
<  elsif tg_table_name='assessment_responses' then
<    select oa.assessment_id, oa.offering_id into course, org from public.assessment_attempts a join public.offering_assessments oa on oa.id=a.offering_assessment_id where a.id=(ro
<    select q.assessment_id into other_course from public.assessment_questions q where q.id=(row_data->>'question_id')::uuid;
<    if course is distinct from other_course then raise exception 'Question is outside the attempt assessment' using errcode='23514'; end if;
<    if (row_data->>'media_asset_id')::uuid is not null and not exists(select 1 from public.media_assets m join public.assessment_attempts a on a.id=(row_data->>'attempt_id')::uuid
<      raise exception 'Response file must belong to this student and offering' using errcode='23514';
<    end if;
<    if (row_data->>'awarded_points')::numeric>(select q.points from public.assessment_questions q where q.id=(row_data->>'question_id')::uuid) then raise exception 'Awarded points
< 
```

**`complete_media_upload`**

```diff
<  or not ((m.bucket='lms-course-media' and (private.has_org_role(m.organization_id,array['owner','admin','teacher']) or scoped))
<  or (m.bucket='lms-submissions' and private.is_enrolled(m.offering_id))) then raise exception 'Upload completion not permitted' using errcode='42501'; end if;
>  or not ((m.bucket='lms-course-media' and (private.has_org_role(m.organization_id,array['owner','admin','teacher']) or scoped))) then raise exception 'Upload completion not permi
< 
```

**`demo_clear_core`**

```diff
<  if exists(select 1 from public.assessments where course_id=any(courses_)) or exists(select 1 from public.offering_assessments where offering_id=any(offerings_)) then blockers_ :
< 
```

**`notification_business_event`**

```diff
<  elsif tg_table_name='assessment_participations' then
<   if new.released_at is null or (tg_op='UPDATE' and old.released_at is not distinct from new.released_at) then return new;end if;
<   select c.organization_id into org from public.offering_assessments a join public.course_offerings o on o.id=a.offering_id join public.courses c on c.id=o.course_id where a.id=n
<   kind:='exam_released';resource:=new.schedule_id;recipients:=array[new.user_id];key:='exam:'||new.id||':'||new.released_at;
< 
```

**`notification_link`**

```diff
<   if exists(select 1 from private.assessment_participations p where p.schedule_id=e.resource_id and p.user_id=p_user and p.released_at is not null)  then return '/exams/'||e.reso
< 
```


- `expired_media_uploads` (view, still `security_invoker`) lost the `assessment_response_uses_media` condition.
- `demo_clear_core` no longer treats legacy exams as a blocker. It still refuses a space that is not a demo space (PT409).

### Where the brief and the repository disagreed (the safer reading was taken)

- **Policy edits are not in this migration.** Track 1 (`20261124120000_close_direct_table_access.sql`, not group 3) already dropped `media_assets_insert` and limited
  `lms_objects_insert` / `lms_objects_select` to `lms-course-media`. The brief said group 3 (`20261128140000`) replaced `expired_media_uploads`; it was track 1 as well.
  `lms_trusted_identity` still names the bucket `lms-submissions` and is left alone. `can_download_media` and `can_view_media` still have an
  `offering_id` branch; it is harmless and untouched.
- **`lms-submissions` bucket.** Empty (0 objects on dev, 2026-11-17) and left alone. **Group 14 note:** delete the bucket in Storage when cleanup runs
  (a storage object delete is not SQL; do it in the dashboard or with the Storage API, not in a migration). Until then nothing can write to it:
  `can_upload_media` and `complete_media_upload` no longer name it, and no insert policy allows it.
- **`database.types.ts` was hand-edited** (the six tables and 27 functions removed) because the Supabase CLI and Docker are not available here. The owner
  can regenerate it; the result should be identical apart from ordering.

## Code removed

- `app/api/secure-exams/[examId]/[action]/route.ts`
- `frontend/features/exams/exam-result.tsx`
- `frontend/features/exams/exam-runner.tsx`
- `frontend/features/exams/exams-list.tsx`
- `frontend/features/exams/exams-retry.tsx`
- `frontend/features/exams/exams-view.tsx`
- `scripts/exam-concurrency.cjs`
- `scripts/exam-deadline.cjs`
- `scripts/exam-runner.test.cjs`
- `scripts/exam-security.test.cjs`
- `server/http/exam-runner.ts`
- `server/http/retired-route.ts`
- `server/repositories/exam-security.ts`
- `server/repositories/exams.ts`
- `server/repositories/lms.ts`
- `server/services/exam-authoring.ts`
- `server/services/exam-grading.ts`
- `server/services/exam-runner.ts`
- `server/services/exam-security.ts`
- `server/services/lms-staging.ts`
- `shared/contracts/exam-authoring.ts`
- `shared/contracts/exam-listing.ts`
- `shared/contracts/exam-security.ts`
- `shared/contracts/exams.ts`
- `shared/contracts/lms.ts`
- `shared/exams.ts`
- `supabase/tests/exam-attempts-results.sql`
- `supabase/tests/exam-authoring.sql`
- `supabase/tests/exam-completion.sql`

Edited code: the two `/exams` route pages (they imported the deleted legacy frontend; only the Firebase staging branch is left), `server/integrations/lms-storage.ts`
(a local interface for course media only, because `shared/contracts/lms.ts` is gone), `frontend/locales/en.ts` and `ar.ts` (78 legacy keys each),
`package.json` (`test:files`), `supabase/seed.sql` (the legacy quiz), `scripts/exam-sql-local.cjs` (counts `private.exam_attempts`; three suites out, the new one in),
`scripts/lms-storage-maintenance.cjs`, `scripts/lms-load-test.cjs`, `scripts/firebase-tenant-http.cjs`, `scripts/website-acceptance.cjs`, `scripts/continue-learning-next.cjs`.
`middleware.ts` is untouched: `/api/secure-exams` still answers 410 (the one allowed grep hit).

## Tests: every deleted or changed assertion and why

Unit tests (`scripts/`):

- `lms.test.cjs`: 7 tests deleted (LMS staging fails closed; Clerk login alone cannot authorize; pagination rejects unbounded; repository excludes keys; repository has no direct progress write; repository has no direct media registration; grade port validates result payload). They tested `repositories/lms.ts` and `lms-staging.ts`, now deleted. The storage-overwrite and email-sync tests stay.
- `exams-foundation.test.cjs`: 8 tests deleted (listing state; time-limit formatting; repository read-only; rows hidden by RLS; empty result; exams and quizzes listed; truncated questions; read-only views) and the fake client they shared. They tested `repositories/exams.ts`, the listing contract and `exams-list.tsx`. The middleware-allowlist and redirect tests stay.
- `milestone1.test.cjs`: 1 test deleted (Firebase exam retry refreshes the route; `exams-retry.tsx` is deleted).
- `homework.test.cjs`: 1 test deleted (blank-field support does not weaken Exams validation; it loaded the deleted `exam-authoring.ts`).
- `auth-headers.test.cjs`: the A9-04 test covers only `server/http/homework.ts` (the `exam-runner.ts` entry is removed).
- `direct-access.test.cjs`: the "legacy secure exam route answers 410" test now asserts the route, `retired-route.ts` and `exam-runner.ts` stay deleted and the middleware 410 rule stays (stronger on the 410, no longer loads the route). The legacy-table list check stays.
- `homework-rules-migration.test.cjs`: one pin on the legacy `demo_clear_core` blocker line removed (that line is gone).
- Whole files deleted: `exam-runner.test.cjs`, `exam-security.test.cjs` (legacy runner and security), `exam-concurrency.cjs`, `exam-deadline.cjs` (legacy races; already out of the runner since track 1).
- `teacher-foundation.test.cjs`: a `track10` pin block (SHA-256 of the new content of 11 changed baseline files) and a list of 19 deleted baseline files that must stay deleted; those files leave the older maps; the "database.types.ts has 0 deleted lines" rule is replaced by the hash pin of that file. Nothing else is weakened.
- `scripts/legacy-exams-dropped.test.cjs` (new, 9 tests, static, no git): see Proof.

SQL suites (`supabase/tests/`):

- Deleted: `exam-attempts-results.sql`, `exam-authoring.sql`, `exam-completion.sql` (only legacy objects), and the legacy parts of `concurrency.md`.
- `authorization.sql`: deleted the legacy-only assertions (responses, options and wildcard closed; the block of legacy RPCs closed: start, save, submit, results, grader, attempt insert, attempt update; the four freeze checks and clone closed; legacy grading keys closed for the instructor; grade finalization closed; direct grade fields; suspended-staff grading keys). Replaced three with equivalents on the new tables: `private.exam_attempts` closed to clients, `private.exam_options` and `private.exam_keys` closed to students and to everyone else. The `lms-submissions` upload checks stay.
- `hardening.sql`: deleted "submission limit", "automatic grader not callable" and the legacy RPC/table block (8 assertions). The upload lifecycle fixtures moved from an `lms-submissions` student upload to an `lms-course-media` teacher upload (same checks: oversize, MIME, expiry, completion, owner), because the student bucket path no longer exists.
- `firebase-identity.sql`: "cannot read answer keys" now reads `private.exam_keys`; "cannot start sibling offering exam" deleted (legacy start).
- `teacher-websites.sql`: the anonymous-select checks use `private.exam_attempts`; the three legacy tables left the loop.
- `student-administration.sql`: the exam-history fixture is a `private.exams` row plus a submitted `private.exam_attempts` row instead of legacy participations.
- `demo-clear-robust.sql`, `demo-students.sql`: the legacy "teacher added a quiz" blocker became a lesson part (`lesson_segments`) blocker; same refusal asserted.
- `exams.sql`: section 11 (legacy builder closed, 4 denied checks) deleted; the suite keeps 183 checks.
- `direct-access-closed.sql`: the two legacy privilege checks, section 11 (9 legacy 42501 checks) and the helper-privilege check for `assessment_response_uses_media` deleted. The storage and view checks stay.
- `lessons.sql`, `notifications-support.sql`: a label and a comment only.

## Proof

- `supabase/tests/legacy-exams-dropped.sql` (30 checks, registered before `group-move`, rolls back): the ten tables are gone; the 77 functions are gone; no legacy name in any function body, view, policy or check constraint; the 59 `exam_*` md5s are unchanged; each shared piece still works for its other branches (unknown timezone refused, course-media upload and completion, `lms-submissions` upload refused for a student, archive and removal checks, `expired_media_uploads` queued vs pending, a lesson block protects its media, enrollment activation emits `account_approved`, an `exam_released` notice links nowhere, `demo_clear_core` refuses a non-demo space).
- `scripts/legacy-exams-dropped.test.cjs` (9 tests, in `npm test`): the migration's shape, order and exact lists, every dropped object created by an earlier migration, the shared pieces, the deleted files, no legacy word in code, locales or seed (but the middleware 410 rule), `database.types.ts`.
- Final grep: `assessment_`, `offering_assessments`, `secure-exams`, `lms-submissions`, `get_exam_summaries` appear only in old migrations, docs, historical JSON, tests that assert the removal, and the middleware 410 rule.

## What the owner's chat must check on dev

**Before the apply** (read-only):

1. Row counts: `select count(*)` of each of the ten tables is 0 (they were 0 on 2026-11-17; if not 0, stop: the drop destroys data and the finding A6b-07 says to count first).
2. `select count(*) from storage.objects where bucket_id='lms-submissions'` is 0.
3. The 77 functions above exist (`to_regprocedure` of each); the list should match, apart from any that dev lacks. The migration has no `if exists`, so a missing one fails the apply and rolls it back: say so before applying.
4. No dependent outside the list: `pg_depend` on the ten tables shows only the legacy objects (the local database showed none); no view, trigger, policy or foreign key from a non-legacy object.
5. The md5 of `pg_get_functiondef` of the eight shared functions equals the "md5 before" column (dev may differ if it was edited by hand: then stop).
6. The md5 of the 59 `exam_*` functions: record them (the SQL suite pins `lea_exam_md5`).

**After the apply:** the ten tables and 77 functions are gone (`to_regclass` / `to_regprocedure` are null); the eight functions' md5 equal the "after" column and the view's `pg_get_viewdef` md5 equals its after value; the 59 `exam_*` md5 are the same as recorded before; `lms-submissions` still exists with 0 objects; the app: `/exams` (student) and the teacher Exams screens work, `/api/secure-exams/anything` answers 410, a student can open an exam, save and submit (the new exams), Home and Notifications open, a lesson cover upload and a lesson video upload complete.

## Not done / left for later

- Applying the migration anywhere, merging, deploying (owner).
- Deleting the empty `lms-submissions` bucket (group 14).
- Regenerating `database.types.ts` with the CLI (hand-edited here).
- Dead locale keys that were already dead before this track (for example `exams.edit`) are left.
- **Done in track J (`claude/fix-14-cleanup`):** `lms_trusted_identity` no longer names `lms-submissions`; the `offering_id` branches of `can_view_media` and `check_lms_integrity` are removed (`can_download_media` had none); `server/integrations/lms-storage.ts` is deleted. The empty bucket is still the owner's Storage step. `database.types.ts` is still hand-edited.
