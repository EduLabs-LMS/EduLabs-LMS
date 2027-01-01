# Handoff state — not yet approved for Claude implementation

V1 definition and checklist: [V1.md](V1.md). Integration branch: claude/teacher-v1.

Branch: claude/admin-provisioning-v1. Base HEAD: d3451e52c13a64f28d865ace8c9bd32059b4e696
(the committed clean foundation; the former codex/teacher-ui-clean-foundation text at
fa67875 was stale). Teacher Provisioning V1 (platform admin) is in the working
tree, uncommitted, for owner review; its migration is unapplied. Do not pretend HEAD
contains these changes. No push/merge/deployment has occurred. Next milestone not started.

Read PROJECT_STATE, ARCHITECTURE, DECISIONS, TEACHER_UI_SPEC, TESTING and the preparation
review. RETIRED_TEACHER_UI.json lists every deleted teacher presentation path with its
baseline direct consumers. The review lists every neutral scaffold and modified file.

Codex owns foundation preparation and existing backend contracts. Claude begins only
after explicit owner handoff approval, with the first scoped teacher course-list task.
No implicit permission to change APIs, RLS, provider settings, migrations or release.

Outstanding release gates: independent review of removed/replaced source; pin a final
commit; approve teacher UI scope; rebuild screens incrementally; controlled real
Firebase/Supabase acceptance, email delivery and deployment validation separately.
Teacher management is intentionally unavailable until replaced. Student synthetic
acceptance is not real-provider acceptance; no customer data was used.

## Update 2026-10-29
Teacher Home, menu, Settings and Groups & Classes are built (see TEACHER_UI_SPEC.md, "Built so far") on branch
claude/teacher-settings-groups, after claude/demo-spaces. Owner approval is still needed for any push beyond that branch, merge, PR,
deploy, migration or provider change. Next candidates, each needing its own approval: Create/Edit Group, Take attendance and the
per-session screen, Reports (replacing its "Coming soon" item), Students, Homework and Exams screens. Do not resurrect retired
components; do not add legacy paths to the middleware allow-list.

## Update 2026-11-05: design foundation

Branch `claude/design-v2-foundation`, from `claude/teacher-v1`, pushed as a new branch, not merged or deployed. Classic and New looks behind a per-person switch, the new frame, Courses at `/teacher/courses`, Settings in the main shell, Home rebuilt. Decisions: DECISIONS.md, "Design foundation". Next step: the owner and co-founder compare the looks and choose; no screen beyond Home and the frame was rebuilt.

## Update 2026-11-05: owner feedback on the New look

Same branch, `claude/design-v2-foundation`, not merged or deployed. New now carries Classic's lime pill, edge and rounded shapes; the logo has no box; Homework, Exams and Reports show with a Soon tag; New has its motion; the logo plays on every fresh opening of the site and replaces the old landing splash; Home has a countdown. Decisions: DECISIONS.md, "Owner feedback on the New look". Next step: the owner judges it on staging.

## Update 2026-11-06: owner feedback after testing New

Same branch, `claude/design-v2-foundation`, not merged or deployed. Both looks stay permanently, so every screen has to work in both. New this round: the credits in the owner's order; a help line for teachers in the footer; a menu that changes in place; a logo at 3:1 or more everywhere; `Switch`, `ChoiceGroup` and `Select` in place of native controls; "Edit attendance" in the page header. Decisions: DECISIONS.md, "Owner feedback after testing New".

## Update 2026-11-06: every teacher screen on the component system

Same branch, `claude/design-v2-foundation`, not merged or deployed. Every teacher screen is rebuilt on the design components in both looks, one commit each. New is the default for a browser that has not chosen, and its tokens now need the teacher shell, so student pages keep Classic values. Next for the owner: check New on staging, including whether existing teachers should get New by default, since a cookie cannot tell them from new ones.

## Update 2026-11-06: follow-ups on `claude/design-followups`

Branched from `claude/teacher-v1` after it was fast-forwarded to the design branch (owner tested it on staging). Sign-in and sign-up are on the design components in both looks; `/teacher/website` is switched off until its feature exists; V1.md lists the eleven stale browser harnesses to repair. Not merged or deployed.

## Update 2026-11-06: the Content section is built on `claude/course-content`

The owner applied `20261106130000_course_content_tree.sql` on dev and smoke-tested it with a real Firebase teacher. The Content section is now on the course page, through one new route, `/api/teacher/courses/<id>/content`. The migration did not change. It has been tested with synthetic data in a browser and against the real functions on a disposable database, not yet on dev. **Next:** the owner tries it on dev, then decides on the merge. Pushed to `claude/course-content`; no merge, no PR.

## Earlier on 2026-11-06: course content, stopped for review on `claude/course-content`

The homework and content boards and the owner's decisions are committed. The backend audit found delete, move and a safe rename missing, so the work stopped at one draft migration and its tests, as the owner instructed: `20261106130000_course_content_tree.sql`, not applied anywhere. **Next:** the owner reviews it and applies it on dev. Then build the Content section: contract and service, reasons in English and Arabic, the screen, unit tests and a browser harness. The owner's four answers are in DECISIONS.md, "Course content tree", and the draft follows them. Pushed to `claude/course-content`; no merge, no PR, nothing applied.

## Update 2026-11-12: homework part 2 on `claude/homework-correct`

Correcting, the Home "Homework to correct" card, and the student side (lesson page with no parts, Try again, deadline, tries left,
plain refusals) are built on `claude/homework-correct` (from `claude/homework-move` at be1d486). One draft migration,
`20261113120000_homework_correct_demo.sql` (demo seed 6 only), is **not applied anywhere**. No merge, PR or deploy. The owner approved
the three pinned baseline edits for the student refusal reasons, the retry action and the Locked card link. Next: owner review of the
screens and the screenshots, then apply the migration on dev.

## Update 2026-11-13: exams part 1 (teacher screens) on `claude/exams-ui`

The teacher Exams screens are built on `claude/exams-ui` (from 438388c) on top of migration `20261114120000_exams.sql`, which the owner
applied on dev. No new migration, no merge, PR or deploy. Built: the Exams page (`/teacher/exams`: Live now, To correct, course filter,
Open/Closed/Drafts/Archived, row menu), the wizard (`/teacher/exams/new`, `/teacher/exams/<id>`: online Details, Questions with
Choice/Number/Essay, When with each Group's window, Rules, Review; paper Details and Review), correcting (`/teacher/exams/<id>/correct`)
and the paper mark sheet (`/teacher/exams/<id>/marks`). Exams is a real menu item; only Reports is Soon. **Part 2** (not started): the
student side, the Home "Live now" card and demo seed v7. Next: owner review of the screens and `docs/design/screenshots/exams-ui/`.

## Update 2026-11-14: exams part 2 (student side, Home card, demo v7) on `claude/exams-student`

Built on `claude/exams-student` (from `claude/exams-ui` at efc4af9). One new migration, `20261115120000_exams_drafts_and_demo_v7.sql`
(**not applied anywhere**; `20261114120000_exams.sql` is untouched). It (1) lets a draft keep unfinished questions (a choice with no right
answer, a number with no value) and makes Publish refuse them, naming the question numbers; (2) adds the exam's `rule` and `courseTitle`
to the student view; (3) links release notices to `/exams/<id>`; (4) fills demo seed v7 (five Physics exams). The client now always sends
every question on autosave (the leave-them-out logic is gone). Student screens: `/exams` (list) and `/exams/<id>` (overview, taking,
hand-in, second try, answer review) with routes under `/api/exams`; the teacher Home has a "Live now" card from `exam_portal`.
Next: owner review of the screens (`docs/design/screenshots/exams-student/`), then the owner decides on applying the migration.

Password reset (`claude/password-reset`, 2026-11-14): V1 part 3 is built (own forgot/reset pages, designed en/ar email via Brevo, per-email and per-IP limits, no enumeration)
with demo seed 8 (migration `20261116120000`, not applied). Open questions for the owner are at the end of `docs/ai/PASSWORD_RESET_AUDIT.md`. Next: owner review of
`docs/design/screenshots/password-reset/`, a real-inbox test, and the decision to apply the migration.

Live online classes (`claude/online-class`, 2026-11-14): Part A (Jitsi server files, runbook, audit) and Part B (draft migration `20261119120000_live_class.sql`, not applied; class page, Start/Join, "Joined online", `class_started` notification, demo seed 9) are built. Next: the owner gives `APP_ORIGIN` (runbook step 0), runs the runbook on the VPS, reviews the screens, and decides on applying the migration and setting `LIVE_CLASS_*`.

## Update 2026-12-19: the move screen on `claude/move-student-v1`

Branched from `claude/rls-speed-02` (`cd66a6a`). The teacher's "Move to another Group" dialog is built on the Group page's Students tab (row menu), on the backend of `claude/student-move-01`
(`move-targets` read and `transfer`, both already applied on dev). No migration, no seed change, nothing applied. Owner rules of 2026-12-13 are all in it (no notice, only managed Groups, exam warning,
Needs attention is the backend's). Tests: `scripts/move-student-screen.test.cjs` and `scripts/teacher-move-student-browser.cjs` (TESTING.md, "The move screen"). Not merged, no PR. Next: the owner tries it
on dev (a real move between two real Groups, an Arabic teacher on a phone), then decides on the merge.

## Update 2026-12-19: the speed of the teacher pages and the issuer migration on `claude/speed-pages-v1`

Branched from `claude/move-student-v1` (`5fdceef`). Two drafts, **not applied anywhere** (no push, no database, no provider): `20261230120000_teacher_pages_speed.sql` (sha256 `525ec4656ab80b5e1068368f0f331647e91548cbf11e0d1f67318c24a96c4a29`) and
`20261230130000_trusted_issuers.sql` (sha256 `c6d6b1008253594923f5955de03874985f8ea0a85c236c9a1fbbed558843d3f4`); both are in `scripts/migrations.sha256`. What was slow and what changed is in TESTING.md ("Teacher pages speed and trusted issuers").
App and database can be deployed in either order. After the speed migration is applied on dev, measure Home, a Group and attendance there with real timings (nothing was measured on a hosted database).
For the issuer migration, `docs/ai/PRODUCTION-MIGRATIONS.md` P1 says what to set per environment before anybody signs in. Left: the demo label (one read per space, up to 10) and the `upcoming` read
(it still reads every Group) were not changed; the attendance save path itself (`group_command`) was not slow in the local measurement and was left alone.

## Update 2026-12-19: the V1 security review on `claude/security-v1`

Branched from `claude/speed-pages-v1` (`9225e9e`). Report: `docs/ai/SECURITY-REVIEW-V1.md` (0 critical, 1 high, 5 medium, 5 low). No migration. Fixed: Next 15.5.27 to 15.5.31 and the transitive advisories (lockfile),
and two request-body reads that were not bounded (`server/http/bounded-body.ts`). Open for the owner: the "For MT" list (enforce the CSP, zod 3 to 4, the Firebase console read-back, set each environment's issuers with
migration `20261230130000`). Not pushed, not merged. Tests: `scripts/security-review.test.cjs` (TESTING.md, "V1 security review").

## Update 2026-12-23: the CSP is enforced on `claude/csp-enforce-v1`

Not pushed or deployed. Before trusting it on staging, open the browser console and go through: Google and email sign-in, a file upload, a lesson video (YouTube and uploaded), a homework PDF, and Start class / Join. A "Refused to ... Content Security Policy" line names the origin to add in `middleware.ts`.

## Update 2027-01-01: notification clean-up and plan limits merged on `claude/week-integration`

Branched from `claude/post-v1-integration` (02b5133). It merges `claude/notification-cleanup-v1` (d951508), then
`claude/plan-limits-v1` (719abcb). Local only: not pushed, not merged elsewhere, not deployed, no database changed.

Migrations not applied on dev, in this order (rows 77 to 84 of [PRODUCTION-MIGRATIONS.md](PRODUCTION-MIGRATIONS.md)):
`20261230120000_teacher_pages_speed`, `20261230130000_trusted_issuers`, `20261231130000_rls_speed_academics_reports`,
`20261231140000_staff_permissions`, `20261231150000_notification_cleanup`, `20261231160000_r2_only_storage`,
`20261231170000_video_passes`, `20261231180000_plan_limits`. Their SHA-256 values are in `scripts/migrations.sha256`.
"Not applied" is what the repository records; no database was asked.

Merge choices: the R2 and video drafts keep their integration names; `worker_retention`'s md5 pins in `cleanup.sql` and
`worker-retention.sql` are the clean-up's body, `group_command`'s is the integration one. Checked on the merged tree:
`npm run check`, the full local SQL run on PostgreSQL 17, `scripts/r2-sql.cjs` and a placeholder production build. No browser
harness and no Arabic/RTL or design check was run.

## Update 2027-01-01: support helpers on `claude/support-helpers-ou5def`

On top of `claude/week-integration` (`c0f41dd`). The platform admin portal has a Support helpers page (list, add by email, remove) and the ticket switch in the notification settings shows only to people
who can answer tickets. One draft, **not applied anywhere**: `20261231190000_support_helpers.sql` (sha256 `b8547a5ef17e43d9a29eb314f11c3edaf497d944ed710c2d9ea503077d9ba897`). Not merged, no PR. Next: apply it on dev, run the two new steps of
`scripts/platform-admin-browser.cjs` in a browser, and add one real helper on staging. One open question is in DECISIONS.md, "Support helpers".

## Update 2027-01-01: rate limits in the database on `claude/support-helpers-ou5def`

On top of the support helpers, same branch. Sign-in, password reset, video passes, accepting invitations and join requests are counted in the database. One draft, **not applied anywhere**: `20261231200000_rate_limits.sql` (sha256
`44351ff9b7839d25dcefe708bc8172d8b4ebc172715f9f6cd192a6281d76adbf`). Not merged, no PR. Next: apply it on dev, deploy to staging, and make the check in TESTING.md, "Rate limits in the database" (the limiter's own sign-in could not be tried here).

## Update 2027-01-01: protected videos in lessons on `claude/project-thread-2p5wew`

Branched from `claude/ui-integration-8ow57a` (`98470b3`). [LESSON-VIDEOS.md](LESSON-VIDEOS.md) says what it does, its settings and what is left. One draft, **not applied anywhere**:
`20270101120000_lesson_videos.sql` (sha256 `d4fa69b7bfffc2a932243160a68b4ce366802eab1472a66ecaa1482b9096c44a`). Not merged, no PR. Next: `npm run check`, the SQL suites and a build; add `shaka-player` 5.3.9; apply on dev; set the staging
settings; upload one real video and watch it as a student.

## Hard-coded English and placeholder text left after UI batch 2 (2026-11-27)

Fix track 3 (`claude/fix-03-full-time`) adds English only where the screen shows its own words from the reason: the database messages "Students
are still writing" (`students_writing`) and "Too many photos; remove some first" (`too_many_uploads`), and the homework route's text for the
latter (`studentReasonText`). The screens show `ex.fail.students_writing`, `se.fail.too_many_uploads`, `homework.err.too_many_uploads` and
`homework.grace_until` in English and Arabic.

Fixed on `claude/ui-batch-2`: the student Group page, the Home carousel and badge, the attendance tiles, chapter labels, the "Course
image" alt, the footer's "soon" items, every message of the student homework result. Still in English or placeholder (a scan of
`frontend/features`, `frontend/components` and `app/(dashboard)`; page titles passed to `TeacherFoundationPage`, which only renders off
the new platform, are left out):

- Student homework (the solving page is redesigned after V1): `homework-file-review.tsx` (PDF pages, positioned notes),
  `homework-history.tsx` ("Correction history", its pager), `homework-media.tsx` (video and picture errors, alt text),
  `homework-question.tsx` ("Take a photo"), `homework-submission-form.tsx` (older file homework), the "Platform Questions" chip text.
- Student pages: `self-learning/academic-selection.tsx` (the stage picker, about 15 lines), `student-learning.tsx` (the discovery
  empty line), `continue-learning.tsx` ("Learning unavailable"), `secure-player.tsx` and `secure-lesson-page.tsx` (video errors,
  "Return to your lessons"), `exams-view.tsx` and `website-exams.tsx` (load errors), `exam-runner.tsx` ("Exam changed in another tab"),
  `notifications-view.tsx` (four push messages), `groups/group-roster-view.tsx` ("Study Group Cohort", homework status words),
  `unavailable/page.tsx` ("This feature is awaiting integration").
- Shared and older components: `support-modal.tsx` and `support/*` (placeholders, labels), `waitlist-overlay.tsx`,
  `modals/confirm-modal.tsx` and `add-note-modal.tsx`, `file-upload.tsx` ("Uploads are awaiting a Supabase Storage integration."),
  `textbook-header.tsx`, the Firebase sign-in messages in `providers/firebase-auth-provider.tsx`, sign-out messages in
  `dashboard-form.tsx` and `teacher-settings/account-section.tsx`, `home/page.tsx` ("Questions? Contact:").
- Teacher pages: nothing user-visible found besides the above shared pieces (the matches are message keys and `https://`).
