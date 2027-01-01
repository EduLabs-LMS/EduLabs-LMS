# Production migration plan

**To run a release, follow `PRODUCTION-RUNBOOK.md`** (2026-12-23). This file is its background. Where they differ, the runbook is newer.

How to bring a **new, empty** production Supabase project to the schema that dev has now. This is a plan. Nothing in it has been run,
and it gives no permission: each step marked **owner** needs the owner's yes at that moment.

Written from `claude/rls-speed-02` with 76 migration files. It holds names of settings, never values.

## In short

- All **76** migrations are applied on dev.
- **35 of them (42 to 76) exist only on unmerged branches.** `main` has 16 and `claude/teacher-v1` has 41. A production database built from
  either one today would be wrong for the current app.
- No branch has a migration that this branch lacks, and no file differs between branches.
- Nothing needs a data backfill on an empty database. The backfills in the files find no rows.
- Before the real run: merge the chain, decide the Firebase project (P1), and rehearse on a throwaway project.

**What I did not check.** I connected to no database. "Applied on dev" rests on the owner's reports: 76 rows in the migration history, one
per file, and suites and md5 checks that pass only on the applied versions. The names of the 76 rows were not read back for this plan.
The commands and the SQL below have not been run. The setting names come from the runbooks and fix tracks, not from a fresh read of the
`*.env.example` files.

## 1. The migrations, in order

Columns: **Dev** = applied on dev. **First branch** = where the file first appeared. **Merged** = which of `main` and `claude/teacher-v1`
have it; **no** means only the unmerged chain that ends in `claude/rls-speed-02`.

The SHA-256 of files 1 to 31 is in `scripts/baseline-migrations.json`, and of 32 to 76 in `scripts/migrations.sha256`. They are not copied
here, so there is one place to check.

| # | Migration | Dev | First branch | Merged | Needs before or after |
| --- | --- | --- | --- | --- | --- |
| 1 | `20261001230352_lms_schema` | yes | `main` | main, teacher-v1 | Creates schema `private` and copies existing sign-in users into `profiles` (none on a fresh project). |
| 2 | `20261001230357_lms_authorization` | yes | `main` | main, teacher-v1 | None. |
| 3 | `20261001230358_lms_integrity` | yes | `main` | main, teacher-v1 | None. |
| 4 | `20261001230606_lms_workflows` | yes | `main` | main, teacher-v1 | None. |
| 5 | `20261001230644_lms_storage` | yes | `main` | main, teacher-v1 | Creates buckets `lms-course-media` and `lms-submissions`. |
| 6 | `20261001230955_lms_verification_fixes` | yes | `main` | main, teacher-v1 | None. |
| 7 | `20261010100544_harden_storage_and_assessments` | yes | `main` | main, teacher-v1 | Changes bucket settings. |
| 8 | `20261010100545_external_identity_preparation` | yes | `main` | main, teacher-v1 | None. |
| 9 | `20261010100547_objective_assessment_grading` | yes | `main` | main, teacher-v1 | None. |
| 10 | `20261010101249_ready_media_references` | yes | `main` | main, teacher-v1 | None. |
| 11 | `20261010102724_bound_assessment_response_size` | yes | `main` | main, teacher-v1 | None. |
| 12 | `20261010123515_firebase_identity_resolution` | yes | `main` | main, teacher-v1 | **Before:** the Firebase project must be decided. The trusted issuers are fixed in this file (P1 below). |
| 13 | `20261010124048_private_firebase_provisioning` | yes | `main` | main, teacher-v1 | None. |
| 14 | `20261010144028_allow_organization_owner_cascade` | yes | `main` | main, teacher-v1 | None. |
| 15 | `20261010181016_teacher_course_creation` | yes | `main` | main, teacher-v1 | None. |
| 16 | `20261010181140_reuse_course_owner_trigger` | yes | `main` | main, teacher-v1 | None. |
| 17 | `20261011184623_restrict_organization_creation` | yes | `codex/v2-step02b-s-org-security` | teacher-v1 | None. |
| 18 | `20261012044748_secure_exam_attempts_and_results` | yes | `codex/step03a-secure-exam-attempts` | teacher-v1 | None. |
| 19 | `20261012053751_atomic_exam_authoring` | yes | `codex/step03a-secure-exam-attempts` | teacher-v1 | None. |
| 20 | `20261012063114_complete_exam_workflows` | yes | `codex/step03a-secure-exam-attempts` | teacher-v1 | None. |
| 21 | `20261013141230_complete_lesson_workflows` | yes | `codex/step04-complete-lessons` | teacher-v1 | Backfills lesson parts and progress (nothing to do when empty). |
| 22 | `20261013184915_complete_homework_workflows` | yes | `codex/step05-complete-homework` | teacher-v1 | Creates bucket `lms-homework`. |
| 23 | `20261014054726_complete_group_attendance_workflows` | yes | `codex/step06-complete-groups-attendance` | teacher-v1 | None. |
| 24 | `20261015185510_complete_notifications_support_workflows` | yes | `codex/step07-complete-notifications-support` | teacher-v1 | None. |
| 25 | `20261016053117_student_administration_workflows` | yes | `codex/step08-student-admin-launch-readiness` | teacher-v1 | None. |
| 26 | `20261018091735_lesson_covers` | yes | `codex/milestone2-lesson-covers-chapters` | teacher-v1 | Dev history has another version number (ledger). |
| 27 | `20261018092002_chapter_metadata` | yes | `codex/milestone2-lesson-covers-chapters` | teacher-v1 | Dev history has another version number (ledger). |
| 28 | `20261018100132_group_presentation_and_session_summary` | yes | `codex/milestone3-sessions-groups` | teacher-v1 | Dev history has another version number (ledger). |
| 29 | `20261018104040_account_profiles_private_avatars` | yes | `codex/milestone4-auth-account-ux` | teacher-v1 | Creates bucket `lms-avatars`. Dev history has another version number. **Last file without its own transaction.** |
| 30 | `20261018203119_academic_programs_stages` | yes | `codex/milestone5-academic-programs-stages` | teacher-v1 | Dev history has another version number (ledger). |
| 31 | `20261019004546_teacher_websites_public_catalogs` | yes | `codex/milestone6-teacher-websites-catalogs` | teacher-v1 | Creates bucket `lms-website-assets` and schema `website_public`. Switched off again by 20261216120000. |
| 32 | `20261024120000_platform_admin_teacher_provisioning` | yes | `claude/admin-provisioning-v1` | teacher-v1 | **After everything, and after the first sign-in:** `supabase/manual/bootstrap_platform_admin.sql`. Rollback script exists. |
| 33 | `20261025100000_teacher_invitation_delivery` | yes | `claude/teacher-invitation-delivery` | teacher-v1 | **Before the app sends invitations:** `INVITATION_LINK_KEY`, `BREVO_API_KEY`, `AUTH_EMAIL_FROM`. Rollback script exists. |
| 34 | `20261027120000_demo_spaces` | yes | `claude/demo-spaces` | teacher-v1 | Demo only. Adds no demo data by itself. |
| 35 | `20261029120000_demo_clear_robust` | yes | `claude/demo-clear-robust` | teacher-v1 | None. |
| 36 | `20261030120000_demo_students` | yes | `claude/demo-students` | teacher-v1 | None. |
| 37 | `20261031120000_demo_notifications` | yes | `claude/home-fixes` | teacher-v1 | None. |
| 38 | `20261104120000_demo_students_screen` | yes | `claude/students-screen` | teacher-v1 | None. |
| 39 | `20261105120000_group_summary_performance` | yes | `claude/students-fixes` | teacher-v1 | None. |
| 40 | `20261105130000_teaching_space_name` | yes | `claude/course-page-space-name` | teacher-v1 | None. |
| 41 | `20261106120000_listing_performance` | yes | `claude/speed` | teacher-v1 | None. |
| 42 | `20261106130000_course_content_tree` | yes | `claude/course-content` | **no** | Rewrites chapter type and number once (nothing to do when empty). |
| 43 | `20261109120000_homework_teacher_rules` | yes | `claude/homework-db` | **no** | None. |
| 44 | `20261110120000_lesson_publish` | yes | `claude/lesson-publish` | **no** | None. |
| 45 | `20261112120000_homework_move` | yes | `claude/homework-move` | **no** | None. |
| 46 | `20261113120000_homework_correct_demo` | yes | `claude/homework-correct` | **no** | None. |
| 47 | `20261114120000_exams` | yes | `claude/exams-db` | **no** | Creates bucket `lms-exams`. |
| 48 | `20261115120000_exams_drafts_and_demo_v7` | yes | `claude/exams-student` | **no** | None. |
| 49 | `20261116120000_demo_seed_8_and_notice_links` | yes | `claude/password-reset` | **no** | None. |
| 50 | `20261117120000_reports` | yes | `claude/reports` | **no** | None. |
| 51 | `20261118120000_reports_last_4_weeks` | yes | `claude/reports` | **no** | None. |
| 52 | `20261119120000_live_class` | yes | `claude/online-class` | **no** | **Before live classes:** a Jitsi server, `LIVE_CLASS_*` on the web server, `CSP_HEADER` on the Jitsi server. The buttons stay hidden until then. |
| 53 | `20261124120000_close_direct_table_access` | yes | `claude/fix-01-direct-access` | **no** | Closes direct table access. The app must come from the same commit or a later one. |
| 54 | `20261127130000_homework_marks_immediate` | yes | `claude/ui-batch-2` | **no** | Backfills released homework marks (nothing to do when empty). |
| 55 | `20261127140000_my_scope_content` | yes | `claude/fix-02a-my-scope` | **no** | None. |
| 56 | `20261128120000_my_scope_groups_work` | yes | `claude/fix-02b-my-scope` | **no** | None. |
| 57 | `20261128130000_reports_scope` | yes | `claude/fix-02c-reports` | **no** | None. |
| 58 | `20261128140000_full_time_rule` | yes | `claude/fix-03-full-time` | **no** | None. |
| 59 | `20261212120000_lesson_editor` | yes | `claude/lesson-editor-01` | **no** | None. |
| 60 | `20261213120000_helper` | yes | `claude/helper-01` | **no** | Demo refresh on databases that already have demo spaces. |
| 61 | `20261214120000_student_move` | yes | `claude/student-move-01` | **no** | None. |
| 62 | `20261215120000_report_reasons_div0` | yes | `claude/fix-report-reasons-div0` | **no** | None. |
| 63 | `20261216120000_website_off` | yes | `claude/fix-11-website-off` | **no** | Website functions revoked. The grants to restore are in the file header. |
| 64 | `20261217120000_legacy_exams_drop` | yes | `claude/fix-10-legacy-exams` | **no** | **Drops 10 tables and 77 functions.** On a database with data: count the legacy rows first. The app must not read them any more. |
| 65 | `20261218120000_run_locks` | yes | `claude/fix-05a-run-locks` | **no** | None. |
| 66 | `20261219120000_content_locks` | yes | `claude/fix-05b-content-locks` | **no** | None. |
| 67 | `20261220120000_time_limits_fanout` | yes | `claude/fix-06-time-limits-fanout` | **no** | **After:** the worker. Announcements to more than 200 people wait for it. Checkpoint: 70 functions with `lock_timeout`. |
| 68 | `20261221120000_enrollment_reports` | yes | `claude/fix-07-enrollment-reports` | **no** | Fills `private.enrollment_periods` from enrollments and audit rows (nothing to do when empty). |
| 69 | `20261222120000_worker_retention` | yes | `claude/fix-08a-worker` | **no** | **After:** worker and monitor on the server. Checkpoint: 74 functions with `lock_timeout`. |
| 70 | `20261223120000_support_push_email` | yes | `claude/fix-08b-support-push-email` | **no** | **With the app:** `PASSWORD_RESET_CLIENT_IP_HEADER=cf-connecting-ip` (the server half of the same track). Checkpoint: 76 functions with `lock_timeout`. |
| 71 | `20261224120000_single_fixes` | yes | `claude/fix-12-single-fixes` | **no** | Validates a check on `homework_responses`; a bad old row would stop it (impossible when empty). |
| 72 | `20261225120000_demo_polish` | yes | `claude/fix-13-demo-polish` | **no** | **After:** refresh existing demo spaces (`platform_demo_refresh`, seed 12). None exist on a fresh project. |
| 73 | `20261226120000_cleanup` | yes | `claude/fix-14-cleanup` | **no** | **After:** delete the empty bucket `lms-submissions` in the Storage screen. Drops four functions. |
| 74 | `20261227120000_my_scope_policies` | yes | `claude/rls-speed-01` | **no** | Suite `my-scope-policies.sql`. |
| 75 | `20261228120000_can_view_media_plan` | yes | `claude/rls-speed-02` | **no** | Suite `can-view-media-plan.sql`. |
| 76 | `20261229120000_visible_helpers_plan` | yes | `claude/rls-speed-02` | **no** | Suite `visible-helpers-plan.sql`. |
| 77 | `20261230120000_teacher_pages_speed` | draft, not applied anywhere | `claude/speed-pages-v1` | **no** | Suite `teacher-pages-speed.sql`. Speed only. The app falls back to the old calls until it is applied, so either order is safe. |
| 78 | `20261230130000_trusted_issuers` | draft, not applied anywhere | `claude/speed-pages-v1` | **no** | Suite `trusted-issuers.sql`. **Before anybody signs in on a new environment:** set its issuers (P1). Where it is applied on dev or staging nothing changes. |
| 79 | `20261231130000_rls_speed_academics_reports` | draft, not applied anywhere | `claude/rls-speed-03` | **no** | Suite `rls-speed-academics.sql`. Speed only, the same answers; no app change and no data change. |
| 80 | `20261231140000_staff_permissions` | draft, not applied anywhere | `claude/staff-permissions-v1` | **no** | Suite `staff-permissions.sql`, script `staff-permissions-landing.cjs`. No backfill: staff keep today's access. Demo seed version 13. |
| 81 | `20261231150000_notification_cleanup` | draft, not applied anywhere | `claude/notification-cleanup-v1` | **no** | Suite `notification-cleanup.sql`. After 69 and 73. Replaces `worker_retention` and adds a count-only preview. **The weekly clean-up then deletes unread notices after 365 days and read ones after 90**; count first (`NOTIFICATION-CLEANUP.md`). |
| 82 | `20261231160000_r2_only_storage` | draft, not applied anywhere | `claude/r2-storage-v2` | **no** | Suite `r2-only-uploads.sql`, script `r2-sql.cjs`. **After every file that redefines a function reading `storage.objects`** (it rewrites them), so after 80. |
| 83 | `20261231170000_video_passes` | draft, not applied anywhere | `claude/video-passes-v2` | **no** | Suite `video-passes.sql`. New objects only. |
| 84 | `20261231180000_plan_limits` | draft, not applied anywhere | `claude/plan-limits-v1` | **no** | Suite `plan-limits.sql`, script `plan-limits-concurrency.cjs`. No plan means no limit (`PLAN-LIMITS.md`). The app with this code adds `/api/teacher/plan`. |
| 85 | `20261231190000_support_helpers` | draft, not applied anywhere | `claude/support-helpers-ou5def` | **no** | Suite `support-helpers.sql`, script `support-helpers-sql.cjs`. New read-only functions only. **Before or after the app:** until it is applied the admin page says it is unavailable and the ticket switch is hidden. |
| 86 | `20261231200000_rate_limits` | draft, not applied anywhere | `claude/support-helpers-ou5def` | **no** | Suite `rate-limits.sql`, script `rate-limits-concurrency.cjs`. **After 81** (repeats its `worker_retention` with one more step). Creates the role `edulabs_limiter` and grants it to `authenticator`. Before or after the app: until it is applied the app counts in memory, as before. **After:** sign in once and check that the web log has no `rate_limit_fallback` line. |
| 87 | `20270101120000_lesson_videos` | draft, not applied anywhere | `claude/project-thread-2p5wew` | **no** | Suite `lesson-videos.sql`. **After 83 and 84.** Adds columns to `private.segment_videos` (existing links stay playable), five calls for the lesson editor, the list `private.retired_videos`, and one condition in `edit_learning_content` (it stops if that function is not the expected version). Before or after the app. |

**Files 42 to 76 are flagged: they exist only on unmerged branches.** They are one chain, so merging `claude/rls-speed-02` brings all of
them. `claude/teacher-v1` and `main` are both ancestors of it, so no migration conflict is expected. `integration/staging` is not an
ancestor; its 31 files are the same as files 1 to 31 here.

Other branches outside the chain, none with a migration: `claude/jitsi-patches-01` (its commits are already in the chain under other
hashes), `claude/readme-01` (README only), `claude/teacher-panel-redesign` (not integrated, on purpose), and older `codex/*`, `fix/*`,
`integration/*` and `rescued/*` branches.

## 2. Before the first migration

### P1. Decide the Firebase project (owner, blocks everything)

The database trusts sign-in tokens from fixed issuers written in migration 12: the current Firebase project, and the **dev** Supabase
project's own sign-in (FIX_LIST A0-11 and A1-03). The owner decided on 2026-11-16 that dev and staging get a separate Firebase project
before production.

- **Production keeps the current Firebase project** (what that decision implies): the 76 files work as they are. The new migration is then
  needed on dev and staging, when they move to their own project.
- **Production gets a different Firebase project:** one new migration is needed first. Without it nobody can sign in.
- Either way, the trusted Supabase issuer should go from production (A1-03). Until then, Supabase sign-up must be **off** there.

That migration is drafted: `20261230130000_trusted_issuers` (file 78, on `claude/speed-pages-v1`, not applied). The issuers are rows of `private.trusted_issuers`, seeded with exactly what
migration 12 trusted, so all databases keep the same files. Never edit migration 12. After the chain is applied on a new environment, and before anybody signs in, the operator runs SQL as the
database owner (the table has no Data API access):

```sql
insert into private.trusted_issuers(issuer,provider,audience,require_verified_email,note)
 values ('https://securetoken.google.com/<firebase-project-id>','firebase','<firebase-project-id>',true,'<environment>');
update private.trusted_issuers set active=false where issuer='https://securetoken.google.com/diagonproduction';  -- only if this environment must not trust it
update private.trusted_issuers set active=false where provider='supabase';  -- production: Supabase sign-in makes no accounts and trusts no token (A1-03)
```

The guard refuses a change that leaves no active Firebase issuer. With the Supabase row off, a new Supabase account gets a profile but no identity, and no Supabase token is trusted.

### P2. The other things to have ready

| # | What | Who |
| --- | --- | --- |
| 1 | The chain is approved and merged, and one release commit is chosen. Database **and** app come from that commit. | owner |
| 2 | The security review of the whole branch is done. A finding that needs a migration is cheaper to fix now. | owner + Claude |
| 3 | A new Supabase project on **PostgreSQL 17**, like dev. A backup plan that fits real customers (daily backups or point-in-time recovery) is chosen. | owner |
| 4 | Project settings: Firebase added as third-party sign-in; Supabase's own sign-up **off**; only the schemas dev exposes are exposed in the Data API, never `private`. | owner |
| 5 | Role timeouts equal to dev: `authenticated` 8 s, `anon` 3 s, `authenticator` 8 s with `lock_timeout` 8 s. | owner |
| 6 | Firebase console: production domain authorised; the A9-01 checks done and written down (email enumeration protection, key restrictions, App Check, quota, sign-up control). | owner |
| 7 | The production address, its DNS, and whether the review password in front of staging is removed for production. | owner |

### Rehearse first (owner)

Run section 3 once on a **throwaway** Supabase project, then delete it. The local test runner replays all the files on a stand-in for
Supabase, so only a hosted project shows a difference in Storage, in sign-in tables or in default permissions. New Supabase projects may
also give different default permissions than dev got; step 6 shows that.

## 3. Step by step

Stop at the first step that does not verify. Do not repair by hand.

### Step 1. Prove the files

On a clean checkout of the release commit, on Linux:

```bash
git status --short                                   # must print nothing
git rev-parse HEAD                                   # must be the release commit
ls supabase/migrations/*.sql | wc -l                 # 76, or more if P1 or the review added files
node --test scripts/migrations-registry.test.cjs     # every file equals its recorded SHA-256
```

### Step 2. Prove the target is the new, empty project

Check the project in the Supabase screen and in the connection itself. This must return `0`:

```sql
select count(*) from pg_class c join pg_namespace n on n.oid = c.relnamespace
where n.nspname in ('public', 'private') and c.relkind in ('r', 'v', 'p');
```

Create the history table if the new project does not have it:

```sql
create schema if not exists supabase_migrations;
create table if not exists supabase_migrations.schema_migrations (version text primary key, statements text[], name text);
```

### Step 3. Apply the files, in order, once each

Do **not** run `supabase db reset`, and never load `supabase/seed.sql`: it holds development identities. `supabase db push` is not planned
either: it was never tested with these files, and it is forbidden on dev.

Files 1 to 29 have no transaction of their own, so each must be run inside one (`psql -1`). Files 30 to 76 bring their own `begin` and
`commit`, so they must be run without `-1`. The loop handles both, records each file under its own version number, skips what is recorded,
and stops after `LAST`.

```bash
set -euo pipefail
export PGSERVICE=edulabs-production      # in a protected service file; no password on the command line
LAST=20261019004546                      # the checkpoint to stop at (step 4)
for f in supabase/migrations/*.sql; do
  b=$(basename "$f" .sql); ver=${b%%_*}; name=${b#*_}
  if [[ "$ver" > "$LAST" ]]; then break; fi
  done_=$(psql -XAt -v ON_ERROR_STOP=1 -c "select count(*) from supabase_migrations.schema_migrations where version='$ver'")
  if [ "$done_" = 1 ]; then continue; fi
  rec="insert into supabase_migrations.schema_migrations(version,name) values('$ver','$name')"
  if grep -qiE '^begin *;' "$f"; then
    psql -X -v ON_ERROR_STOP=1 -f "$f"
    psql -X -v ON_ERROR_STOP=1 -c "$rec"
  else
    psql -X -v ON_ERROR_STOP=1 -1 -f "$f" -c "$rec"
  fi
  echo "applied $b"
done
```

A failed file leaves nothing behind. One gap: if a file from 30 on succeeds and the connection drops before its history row is written, the
next run tries it again. Check whether its objects exist, then add only the row.

### Step 4. Check at each stop

Set `LAST` to each version in turn, run the loop, then check.

| Stop after | Must be true |
| --- | --- |
| `20261019004546` (#31) | 31 history rows. Five buckets exist, none public: `lms-course-media`, `lms-submissions`, `lms-homework`, `lms-avatars`, `lms-website-assets`. |
| `20261106120000` (#41) | 41 rows. This is `claude/teacher-v1`. `private.platform_admins` is empty. |
| `20261216120000` (#63) | 63 rows. A sixth bucket, `lms-exams`, exists. `anon` has no `USAGE` on schema `website_public`. |
| `20261217120000` (#64) | 64 rows. The ten legacy exam tables are gone; 59 functions named `exam_*` remain in `public` and `private`. |
| `20261220120000` (#67) | 70 functions have `lock_timeout`. |
| `20261222120000` (#69) | 74 functions have `lock_timeout`; `private.worker_state` has 2 rows. |
| `20261223120000` (#70) | 76 functions have `lock_timeout`. |
| `20261229120000` (#76) | 76 rows. The md5 values of step 5 match. |

```sql
select count(*) from supabase_migrations.schema_migrations;
select count(*) from pg_proc where proconfig::text ~ 'lock_timeout';
select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
where n.nspname in ('public', 'private') and p.proname like 'exam\_%';
```

### Step 5. Check the functions by md5

The tests compute a function's fingerprint this way. Run it on production; every row must equal the value here.

```sql
select n.nspname || '.' || p.proname as function, md5(replace(pg_get_functiondef(p.oid), chr(13), '')) as md5
from pg_proc p join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'private' and p.proname in ('can_view_media', 'can_upload_media', 'exam_upload_visible', 'homework_upload_visible',
  'can_view_lesson', 'exam_window_freeze', 'check_lms_integrity', 'group_command', 'worker_retention', 'notification_worker',
  'notification_business_event', 'support_command')
order by 1;
```

| Function in `private` | md5 after #76 |
| --- | --- |
| `can_upload_media` | `cbe144ac5b1207d5d646a3f8130158f7` |
| `can_view_lesson` | `2112d175b9dd254d316af2ac14ce3656` |
| `can_view_media` | `1b91b348d3aec0ef6c89314701b571dc` |
| `check_lms_integrity` | `22d2ca59829502f41a0e867364a82e6f` |
| `exam_upload_visible` | `c217c1b26dad3d183a76a704172aa827` |
| `exam_window_freeze` | `e084389249d872ef0628d3b9f580c201` |
| `group_command` | `c24e94c34c648788ffbda7ce7f9add78` |
| `homework_upload_visible` | `19391c7791f46e46c4b7e851b06985ef` |
| `notification_business_event` | `341eed6edc6ca04d29794d22a4ac2702` |
| `notification_worker` | `372d2ad72475166f66e19c9c6c25256f` |
| `support_command` | `aa81de76f59b35de2dbbacb00c71d9f1` |
| `worker_retention` | `25662bbdea520faa3d7e373e794c9c8f` |

All 59 `exam_*` values are in `supabase/tests/legacy-exams-dropped.sql`. If P1 or the review adds a migration, take the new values from dev.

### Step 6. Compare everything with dev

The md5 list covers 12 functions. This read-only query covers the rest: functions, tables, columns, constraints, indexes, triggers,
policies, views, permissions, default permissions and buckets. Run it on dev and on production in the same tool, export both as CSV, and
`diff` them.

```sql
with ns as (select oid, nspname from pg_namespace where nspname in ('public', 'private', 'website_public')),
rel as (select c.*, ns.nspname from pg_class c join ns on ns.oid = c.relnamespace),
parts(kind, name, body) as (
  select 'function', ns.nspname || '.' || p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')',
         pg_get_functiondef(p.oid) || coalesce((select string_agg(a::text, ',' order by a::text) from unnest(p.proacl) a), 'default')
    from pg_proc p join ns on ns.oid = p.pronamespace where p.prokind in ('f', 'p')
  union all
  select 'relation', nspname || '.' || relname, relkind::text || relrowsecurity::text || relforcerowsecurity::text
         || coalesce((select string_agg(a::text, ',' order by a::text) from unnest(relacl) a), 'default')
    from rel where relkind in ('r', 'p', 'v', 'm', 'S')
  union all
  select 'column', rel.nspname || '.' || rel.relname || '.' || t.attname,
         format_type(t.atttypid, t.atttypmod) || t.attnotnull::text || t.attidentity::text || t.attgenerated::text
         || coalesce(pg_get_expr(d.adbin, d.adrelid), '') || coalesce(t.attacl::text, '')
    from rel join pg_attribute t on t.attrelid = rel.oid and t.attnum > 0 and not t.attisdropped
    left join pg_attrdef d on d.adrelid = t.attrelid and d.adnum = t.attnum where rel.relkind in ('r', 'p', 'v')
  union all
  select 'constraint', rel.nspname || '.' || rel.relname || '.' || k.conname, pg_get_constraintdef(k.oid) || k.convalidated::text
    from pg_constraint k join rel on rel.oid = k.conrelid
  union all
  select 'index', rel.nspname || '.' || rel.relname, pg_get_indexdef(rel.oid) from rel where rel.relkind = 'i'
  union all
  select 'view', rel.nspname || '.' || rel.relname, pg_get_viewdef(rel.oid) from rel where rel.relkind = 'v'
  union all
  select 'trigger', g.tgrelid::regclass::text || '.' || g.tgname, pg_get_triggerdef(g.oid) || g.tgenabled::text
    from pg_trigger g join pg_proc p on p.oid = g.tgfoid join ns on ns.oid = p.pronamespace where not g.tgisinternal
  union all
  select 'policy', schemaname || '.' || tablename || '.' || policyname,
         permissive || cmd || roles::text || coalesce(qual, '') || '/' || coalesce(with_check, '')
    from pg_policies where schemaname in ('public', 'private', 'website_public', 'storage')
  union all
  select 'schema', nspname, coalesce(nspacl::text, 'default')
    from pg_namespace where nspname in ('public', 'private', 'website_public')
  union all
  select 'default permissions', coalesce(n.nspname, 'all') || '.' || d.defaclrole::regrole::text || '.' || d.defaclobjtype::text,
         d.defaclacl::text
    from pg_default_acl d left join pg_namespace n on n.oid = d.defaclnamespace where n.nspname = 'public' or n.nspname is null
  union all
  select 'bucket', id, public::text || coalesce(file_size_limit::text, '') || coalesce(allowed_mime_types::text, '') from storage.buckets
)
select kind, name, md5(replace(body, chr(13), '')) as md5 from parts order by 1, 2;
```

Expected difference: only `lms-submissions`, if one side has deleted it already. Anything else is explained before going on. **A
difference in permissions is a stop.**

### Step 7. Run the suites, while the database has no real people

Run `authorization.sql`, `direct-access-closed.sql`, `hardening.sql`, `firebase-identity.sql`, `legacy-exams-dropped.sql`,
`website-off.sql` and `cleanup.sql` from `supabase/tests/` on the **rehearsal** project first. Each ends in `rollback`. Some may expect the
local test data: note which ones pass on an empty project, and run only those on production.

Never run `my-scope-before.sql` or `my-scope-2b-before.sql` (they **commit**), the other `*-before.sql` files,
`course-content-rewrite-after.sql`, `homework-marks-after.sql`, the benchmarks, or `local-bootstrap.sql`. Once real people use production,
run no suite there.

### Step 8. After the database (owner)

| # | Do | Check |
| --- | --- | --- |
| 1 | Delete the empty bucket `lms-submissions` in the Storage screen. | Five buckets are left: `lms-course-media`, `lms-homework`, `lms-avatars`, `lms-website-assets`, `lms-exams`. |
| 2 | Take a backup and write down its time. | It shows in the Supabase screen. |
| 3 | Deploy the app from the release commit, with the settings in section 4. | `infra/deploy.sh` prints `deploy check ok` twice. |
| 4 | Sign in once as the first administrator, then run `supabase/manual/bootstrap_platform_admin.sql` with that Firebase UID. | One row in `private.platform_admins`. |
| 5 | Start the worker and the monitor, with push **off** and Storage in `report` mode. | The worker is `healthy`; a test alert reaches a person. |
| 6 | Add the production address to `CSP_HEADER` on the Jitsi server (`ONLINE_CLASS_RUNBOOK.md`, step 16). | A teacher and a student meet in a class, with camera and microphone. |
| 7 | Create one teaching space by invitation and walk through it: invite, join, lesson, homework, exam, attendance, password reset. | Every step works with a real inbox. |
| 8 | Optional: mark one space as a demo and fill it. A new Fill is already seed 12, so no refresh is needed. | The admin screen shows version 12. |

## 4. Settings

Names only. Build values are public and are fixed into the image, so **production needs its own image**.

| Where | Names | Note |
| --- | --- | --- |
| Web, at build | `NEXT_PUBLIC_FIREBASE_API_KEY`, `NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN`, `NEXT_PUBLIC_FIREBASE_PROJECT_ID`, `NEXT_PUBLIC_FIREBASE_APP_ID`, `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` | `LIVE_CLASS_PROVIDER` and `LIVE_CLASS_URL` are not needed at build time: the page policy reads them when the app runs. |
| Web, fixed in the image | `NEXT_PUBLIC_AUTH_BACKEND=firebase-staging`, `LMS_DATA_BACKEND=supabase-staging` | These are mode names, not addresses. The code accepts no others, so production uses them too. Renaming them is a code change. |
| Web, at run time | `APP_ORIGIN`, `GOOGLE_APPLICATION_CREDENTIALS`, `INVITATION_LINK_KEY`, `BREVO_API_KEY`, `AUTH_EMAIL_FROM` | A new `INVITATION_LINK_KEY` for production, kept safe: if it changes, open invitation links stop working. |
| Web, at run time | `PASSWORD_RESET_CLIENT_IP_HEADER=cf-connecting-ip` | Only right behind Cloudflare. Without it everybody shares one limit, and the deploy check fails. |
| Web, at run time | `LIVE_CLASS_PROVIDER`, `LIVE_CLASS_URL`, `LIVE_CLASS_APP_ID`, `LIVE_CLASS_SECRET` | Without them the class buttons are hidden. |
| Jitsi server | `CSP_HEADER` | The list of EduLabs addresses that may show a meeting. The runbook sets staging only. |
| Worker | `NOTIFICATION_WORKER_ENABLED`, `NOTIFICATION_WORKER_PROJECT_ID`, `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY_FILE`, `NOTIFICATION_WORKER_PUSH=false`, `WORKER_STORAGE_MODE=report` | The service-role key goes to the worker only, as a file, never to the web app. |
| Monitor | `EDULABS_WORKER_EXPECTED=true`, then the three `MATRIX_*` names ([MATRIX-ALERTS.md](MATRIX-ALERTS.md)), or `BREVO_API_KEY`, `ALERT_EMAIL_FROM`, `ALERT_EMAIL_TO` and/or `ALERT_WEBHOOK_URL` | Where alerts go is still an open question for the owner. |

## 5. If something goes wrong

**Until the first real person signs in, there is one rollback: delete the project and start again.** It is empty, so nothing is lost, and
it is safer than undoing files. A file that fails undoes itself.

**After that, going back means a fix forward or a restore.** Take a backup before every later migration. A restore loses what people did
since the backup, and it does not bring back Storage files.

| Risky step | What can go wrong | Way back |
| --- | --- | --- |
| #12 `20261010123515` trusted issuers | Nobody can sign in, or the wrong project is trusted | Empty: start again after P1. Live: a new migration; keep the app closed meanwhile. |
| #32 `20261024120000` administrators | The wrong person is made administrator | `supabase/manual/revoke_platform_admin.sql`. For the structure: start again. `rollback_platform_admin_provisioning.sql` was written for a database that stops at #32 or #33, not for one with later files. |
| #33 `20261025100000` invitations | The delivery structure must go | The same: `rollback_teacher_invitation_delivery.sql` fits only a database that stops at #33. |
| #42 `20261106130000` chapter numbers | Rewrites existing rows | Empty: nothing to undo. On data: restore. |
| #53 `20261124120000` direct access | An older app writes to tables directly and is refused | Deploy the app from the release commit. Do not give the permissions back. |
| #54 `20261127130000` homework marks | Releases old marks at once | Empty: nothing to undo. On data: restore; a released mark may already have been seen. |
| #63 `20261216120000` website off | A website page is needed | The exact grants are in the file header. Fix the deferred findings first. |
| #64 `20261217120000` legacy exams dropped | Data is gone for good | Empty: nothing to lose. On data: restore only. It uses no `CASCADE`, so an unexpected dependent stops it. |
| #68 `20261221120000` enrollment periods | Wrong periods change the reports | Empty: nothing to undo. On data: a correcting migration. |
| #73 `20261226120000` cleanup | Four functions are missing for an old app | Deploy the app from the release commit, or bring them back in a new migration. |
| #74 to #76 speed | A read is refused or slow | A new migration with the earlier body, from the file that last defined it. |
| Deleting `lms-submissions` | The wrong bucket is deleted | Files are not in the database backup. Check that it is empty and read the name twice. |
| Worker Storage mode `apply` | Deletes files | No way back. Stay on `report` until the counts are reviewed. |
| App deployment | The new app fails | Go back to the previous image **of the same schema**, never to one older than this release. The first release has none: keep the site closed and fix forward. |

## 6. After production is live

- A new migration goes to dev first, then production, with its SHA-256 checked both times. The same file, never an edited copy.
- An applied migration is never edited. A fix is a new file.
- Keep production's history versions equal to the file names. Dev has five that differ
  (`docs/development-db-migration-ledger.md`); production starts clean.
- Add the production project to whatever approves deployments, with its own list of files and hashes.
