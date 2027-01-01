# Demo data (seed registry)

A platform administrator can mark a provisioned teaching space as a **demo space** and fill it with clearly labelled
synthetic data, then clear exactly that data again. Migration: `supabase/migrations/20261027120000_demo_spaces.sql`.
Admin UI: the "Demo space" checkbox when creating a teacher and the Demo section of a teacher portal page. The teacher sees
a "Demo space" label on Home only while the database confirms it.

How it works, in short:

- `private.demo_spaces` is the registry. A space is demo only while it has a row there. A space with enrolled **real** students
  can never be a demo space, and demo data is never added to one. "Real" means an enrollment that is not recorded in
  `private.demo_seed_rows`: the demo students below are recorded, so they never count (`private.space_has_real_students`).
- Every row the fill creates is recorded in `private.demo_seed_rows` (table name and row id). Clear starts from the recorded
  courses and Groups and removes them **and everything a teacher added inside them**: Sessions, weekly times, members and staff
  of those Groups, other Groups and offerings under the recorded courses, chapters, lessons and lesson blocks, stage assignments,
  and the notifications, audit and attendance rows that hang off them. It never matches by name or content and never touches a
  course, offering or Group that does not belong to a recorded course/Group of that one space. (Migration
  `20261029120000_demo_clear_robust.sql` replaced `private.demo_clear_core`; migration 34 is unchanged. Before it, a Session added by
  a teacher was not recorded and its foreign key made the whole Clear fail.)
- Clear refuses (and removes nothing) when the space has any enrollment that is not a recorded demo enrollment, and when the
  space holds content Clear does not remove:
  homework from real people (a try by anyone who is not a recorded demo student), homework files (a stored object under a
  homework of the space: SQL never deletes a storage object), exams, media, lesson segments, website courses, and what a real
  person did with student access (see "Clear and the Students screen"). The message names what it found. From seed version 5
  Clear removes the homework of the space's courses and offerings (the seeded ones and the ones the teacher added) instead of
  refusing any homework; see "Demo homework".
  `removedRows` counts every removed content row, added ones included (lesson blocks and staff rows removed by cascade are not
  counted); the audit row also holds `removedSupportRows` and `removedByTable`.
- The seed version is one integer for the whole seed. The current value is stored when a space is filled, so the admin page
  can tell when a space holds older sample data.

## Seed table

One row per (teacher feature, seed module, seed version). A module that gains data in a later version adds a new row; the
highest version in this table is the **latest seed version**.

| Teacher feature | Seed module | Seed version | What it creates |
| --- | --- | --- | --- |
| Courses, Chapters, Lessons | `courses` | 1 | 2 Courses (1 published, 1 draft), 3 Chapters, 5 Lessons (published and draft), 1 offering |
| Groups and Sessions | `groups` | 1 | 2 Groups (one at a centre, one online) with the teacher as staff, 5 upcoming Sessions (1 cancelled) |
| Students | `students` | 2 | 28 fake students, 14 per Group: a profile ("Demo Student 1" to "Demo Student 28"), an active enrollment (source `demo`) and an open Group membership each |
| Attendance | `attendance` | 2 | 4 past Sessions, 2 per Group: one finalized (about a quarter of the students absent, every student marked) and one still a draft (8 of 14 marked, 6 not yet). Their attendance rows are removed with the Session |
| Home Updates and Notifications | `notifications` | 3 | 5 notifications for the space's teacher, one per event type that can reach a teacher (see below). From version 12 they go to a demo student instead (see "Demo polish") |
| Course content tree | `courses` | 4 | The same 3 Chapters and 5 Lessons, now the tree on the board: in the published course 3, 2 and 0 lessons, named as on the board. The draft course has no chapters. |
| Homework | `homework` | 5 | 4 questions-only homework in the published Physics course, for its whole offering: a draft, an open one, and two closed ones, with 58 tries by the demo students (waiting, corrected, released, late, a second try with a kept answer) and 20 photo rows with no stored file (see "Demo homework") |
| Correcting, lesson page | `courses`, `homework` | 6 | A third Magnetism lesson, "Magnetism review", published with no part, and its homework (closed yesterday, late allowed): 14 tries for correcting (7 waiting, 2 of them late, 4 corrected and not released, 3 released), 3 photos, one deleted to free space (see "Correcting and a lesson with no parts") |
| Exams | `exams` | 7 | Five exams in the Physics course (migration `20261115120000_exams_drafts_and_demo_v7.sql`): an online one OPEN NOW for Demo Group 1 (window an hour before to three hours after the fill; students 1-3 handed in, 4-5 working, the rest not started; Group 2 follows its next session); a closed one with essays waiting and some corrected-not-released; a released one with answer review open; an upcoming one in each Group's next session; a paper one out of 50 (marks entered, one Absent, some missing) |
| Times in Cairo | `groups`, `homework` | 8 | Nothing new is created. The seed's Cairo wall times are right whatever time zone the database session is on (migration `20261116120000_demo_seed_8_and_notice_links.sql`): Group 1's Sessions at 18:00, Group 2's at 20:00 and every homework deadline at 20:00. On the hosted database (UTC) Group 2's Sessions had landed at midnight, Group 1's at 22:00. |
| Live classes | `live_class` | 9 | Demo Group 2 (online, no link) is an EduLabs class (migration `20261119120000_live_class.sql`). Its draft earlier Session was held as one: started by the teacher, opened by students 17 to 26. A one-off Group 2 Session, "Demo live class", starts 5 minutes after the fill and lasts an hour, not started (see "Demo live classes") |
| Helper (first-run walkthrough) | `helper` | 10 | Nothing is created. Fill deletes the first-run walkthrough row (`public.user_walkthroughs`) of every active owner of the space, so its teacher sees the walkthrough on the next sign-in (migration `20261213120000_helper.sql`, see "The Helper and demo spaces") |
| Moving a student between Groups | `student_move` | 11 | Demo Student 14 moved from Demo Group 1 to Demo Group 2 fourteen days before the Fill, with a reason: the Group 1 membership ends, a Group 2 membership starts (recorded), both Groups' history shows it (migration `20261214120000_student_move.sql`, see "Demo student move") |
| Demo polish | `demo_polish` | 12 | No new rows. The five owner notices become three notices for Demo Student 1 that open (a lesson, a released result, a released correction); the 22 file-less photo rows are gone (text-only answers, one deleted photo row stays); the status shows "filled N days ago" and Refresh clears and fills in one step (migration `20261225120000_demo_polish.sql`, see "Demo polish") |
| Staff and their permissions | `staff` | 13 | Three staff members who cannot sign in ("Demo Co-teacher", "Demo Helper" assigned to the Physics course, "Demo Admin" without "manage staff"), each with a permission record, and one pending invitation for `demo.assistant@example.invalid` whose link nobody holds (migration `20261231140000_staff_permissions.sql`, draft) |
| Plan and limits | `demo_plan` | 13 | No seed rows and no new seed version: a trigger gives a filled demo space the plan `demo` (50 students, 5 GB, 20 hours of video, 40 live class hours a month, the last not refused), and Clear takes it and the counted class time away. A plan the owner assigned is left alone. Spaces already filled get it when the draft migration `20261231180000_plan_limits.sql` is applied |

Tables the seed may write (the `table_name` check of `private.demo_seed_rows`): `organization_memberships` and `staff_invitations` (from seed version 13), `courses`, `course_modules`, `lessons`,
`course_offerings`, `study_groups`, `group_staff`, `group_sessions`, and from seed version 2 (migration
`20261030120000_demo_students.sql`) `profiles`, `enrollments`, `group_memberships`, and from seed version 5 (draft migration
`20261109120000_homework_teacher_rules.sql`) `homework_assignments`, `homework_questions`, `homework_options`, `homework_keys`,
`homework_solutions`, `homework_submissions`, `homework_responses`, `homework_marks`, `homework_corrections`, `homework_uploads`,
`homework_submission_files`. (`homework_carried`, the kept answers of a try, has a two-column key; it is removed with its tries.) From seed version 9
(migration `20261119120000_live_class.sql`): `live_class_rooms` and `live_class_joins` (both private; they also go with their Session).

## The content tree (seed version 4)

- Draft migration `20261106130000_course_content_tree.sql` (not applied anywhere) replaces `demo_fill_core` and `platform_demo_status`. `demo_clear_core` is not replaced: it starts from the recorded courses, so chapters and lessons the teacher added, renamed, moved or deleted need nothing new (`supabase/tests/course-content-tree.sql` proves it). No table or allowed-table list changes.
- The published course has Electric current (Ohm's law, Resistors in series and parallel, Kirchhoff's laws), Magnetism (Magnetic field of a wire, Force on a wire) and Electromagnetic induction (empty). The first lesson of a chapter is published and the others are drafts. The draft course has no chapters, so the empty Content section can be tried.
- Chapters are Chapter 1, 2 and 3: the type and number come from the database trigger, like a chapter a teacher adds. A chapter the teacher adds, moves or deletes keeps the numbers right, and Clear works on an archived demo course.
- Up to seed version 4 demo data held no homework, so every lesson said "No homework". From seed version 5 three lessons of
  the published course have homework (two on Ohm's law, one each on Kirchhoff's laws and Magnetic field of a wire), so the
  board's homework pills and the delete blockers can be tried. Resistors in series and parallel, and Force on a wire, have none.
- A space filled at an earlier seed version is not upgraded in place. To get the tree: Clear, then Fill again.

## Demo homework (seed version 5, draft migration `20261109120000_homework_teacher_rules.sql`, not applied anywhere)

All four are questions-only homework (`workflow` `questions`) in the published Physics course, for its one offering (the whole
course; the lesson is where it shows). Each has three questions: a question with blank answers A to D (B is right), a choice
question, and an essay (6 points, text and one photo). Deadlines are 20:00 Cairo time.

| Homework | Lesson | State | Rules | Tries |
| --- | --- | --- | --- | --- |
| Kirchhoff's laws practice | Kirchhoff's laws | Draft, deadline in 7 days | From zero, 3 tries, solutions after the deadline | none |
| Ohm's law: practice set | Ohm's law | Open, deadline in 4 days | Late allowed, fix mistakes, 2 tries, solutions after the deadline | students 1 to 10: 1 to 5 waiting, 6 to 8 corrected (not released), 9 released and on try 2 (a draft that kept the right textbook answer), 10 corrected and try 2 waiting |
| Ohm's law: textbook page 34 | Ohm's law | Closed 3 days ago | Late allowed, one time, solutions after hand-in | students 1 to 26 (25 and 26 late), 27 and 28 missing: 1 to 9 waiting, 10 to 21 corrected, 22 to 26 released |
| Magnetic field of a wire | Magnetic field of a wire | Closed 10 days ago | From zero, 2 tries, solutions after the deadline | students 1 to 20, all released, each with a typed answer (no photo row from version 12) |

- **Photos (seed version 12): none.** Versions 5 to 11 added 22 ready `homework_uploads` rows whose path pointed at no stored object. Version 12 makes every demo answer
  text only; only student 1's photo of "Magnetism review" stays, as a `deleted` row (a deleted photo has no file). The closed homework's bytes read 0.
  This was chosen over bundling sample images: demo data then never writes to Storage, and Clear stays SQL only.
- Released tries notify their demo student through the existing `homework_released` trigger; Clear removes those
  notifications with the demo students.
- Clear removes every homework of the space's courses and offerings, the ones the teacher added included, in foreign-key
  order, and counts them in `removedByTable.homework`. It refuses, removing nothing, while a try by a real person or a stored
  file under one of those homework exists ("homework from real people", "homework files"). A homework a teacher added with
  photos uploaded is therefore removed only after Delete images and the server's file removal.
- A space filled at an earlier seed version is not upgraded in place. To get the homework: Clear, then Fill again.

## Correcting and a lesson with no parts (seed version 6, draft migration `20261113120000_homework_correct_demo.sql`, not applied anywhere)

- The migration replaces `demo_fill_core` and `platform_demo_status` only (the v5 fill verbatim, then the v6 module). No table, grant
  or allowed-table list changes, and `demo_clear_core` is not replaced: the lesson is a recorded `courses`/`lessons` row and the
  homework rows are recorded like v5's, so Clear removes them and still refuses real people's work.
- "Magnetism review" is the third lesson of Magnetism (position 2), published, with no part, video, content item or cover
  (DECISIONS.md, "A lesson is never tethered to one of its components"). The student Locked card links to its lesson page.
- "Magnetism review homework": a blank-answer question, a choice question and an essay, closed yesterday at 20:00 Cairo time,
  late allowed, one time, solutions after hand-in. Students 1 to 14 handed in, 15 to 28 are missing:

| Students | State |
| --- | --- |
| 1 to 5 | Waiting (1, 2 and 4 with a photo; student 1's photo deleted to free space) |
| 6 to 9 | Corrected, not released: "Release 4 grades" |
| 10 to 12 | Released (each notified once through the existing trigger) |
| 13 and 14 | Handed in after the deadline, waiting: "Missed the deadline" |

- The fill now answers `{seedVersion: 6, courses: 2, lessons: 6, groups: 2, sessions: 9, students: 28, homework: 5}`.
- A space filled at an earlier seed version is not upgraded in place. To get it: Clear, then Fill again.

## Demo exams (seed version 7, migration `20261115120000_exams_drafts_and_demo_v7.sql`)

Every row is recorded in `private.demo_seed_rows` where it has a row id (exams, questions, options, keys, tries, results); windows, stored paper, answers and marks have composite keys and go with their exam. No photo or stored file is seeded, so Clear never meets "exam files". `demo_clear_core` (20261114120000) already removes the exams of the space and still refuses a try or result of a real person and any stored exam file.

Students 1-14 are in Demo Group 1, 15-28 in Demo Group 2. Online exams have four questions (choice, several choices, a number, an essay with text and a photo allowed), 12 points, 30 minutes.

1. Electric current: quiz (open now): Group 1's window runs from an hour before the fill to three hours after it; students 1-3 handed in, 4 and 5 are working, 6-14 not started. Group 2 follows its next session. Fix mistakes.
2. Electric current: mid-term (closed): windows closed 3 and 2 days ago. Students 1-12 and 15-26 handed in; essays wait, except every third student whose result is corrected and not released.
3. Magnetism: unit test (released): windows closed 9 days ago; students 1-20 handed in, corrected and released, so answer review is open.
4. Electromagnetic induction: quiz (upcoming): each Group's window is its next session.
5. Electricity: paper exam: out of 50; students 1-9 and 15-22 have a mark (1-4 released), student 10 is Absent, the others are missing.

The same migration also lets a DRAFT exam keep unfinished questions (see DECISIONS.md); this is not seed data.


## Cairo times (seed version 8, migration `20261116120000_demo_seed_8_and_notice_links.sql`)

- **The mistake:** `demo_fill_core` kept its day (`v_day`) in a `timestamptz` that held a Cairo WALL time. Every `... at time zone 'Africa/Cairo'` after it then converted an instant instead of reading a wall time, so the result depended on the session time zone. A local server on Cairo time hid it; the hosted database (UTC) moved every time by two hours: Group 1's 18:00 became 22:00, Group 2's 20:00 became 00:00 the next day, and the homework deadlines moved with them.
- **The fix:** `v_day` is a plain `timestamp`. Nothing else in the fill changed, so the counts are the same as version 7 (1567 recorded rows).
- A space filled at an earlier seed version is not upgraded in place. To get the right times: Clear, then Fill again.
- The same migration changes one notice link (not seed data): see DECISIONS.md.

## Demo live classes (seed version 9, migration `20261119120000_live_class.sql`)

- Demo Group 2 is online with no link, so its Sessions are EduLabs classes (DECISIONS.md, "Live classes"). Group 1 is at a centre and has none.
- **A class that was held:** Group 2's draft earlier Session has a room started by the teacher at its start time, a join row for the teacher, and join rows for students 17 to 26 (the 3rd to 12th students of the Group), a minute apart. On Take attendance they show "Joined online". The joined students still not marked (23 to 26) are saved as Present the first time the teacher opens the sheet; 18 and 22 joined but stay Absent, because a mark is never changed. 27 and 28 neither joined nor are marked.
- **A class to start:** a one-off Group 2 Session, "Demo live class", 5 minutes after the fill, one hour long. Nobody has started it, so the teacher sees Start class on the Group page and on Home, and a student who opens it waits for the teacher.
- Only works end to end when the meeting server is configured (LIVE_CLASS_* on the web server); otherwise the buttons are hidden and the data is just there.
- Counts: one more Session (10 recorded Sessions, 1568 recorded rows that Clear reports). The room and join rows are recorded too, but Clear removes them with their Session (ON DELETE CASCADE), so Clear's removed-row count does not include them.

## The Helper and demo spaces (seed version 10, draft migration `20261213120000_helper.sql`, not applied anywhere)

- The Helper stores one thing: whether a person finished or skipped the first-run walkthrough (`public.user_walkthroughs`, one row per
  person). It is not demo data: the row belongs to the teacher, not to the space, and it is never recorded in `private.demo_seed_rows`.
  The `table_name` allowed list does not change.
- **Fill** (seed version 10) creates nothing new. Before it stores the version, it deletes the `first_run` row of every active owner of the
  space. Reason: a demo space shows EduLabs to a new teacher, so its teacher should get the walkthrough again on the next sign-in after a
  Fill. Other members of the space and other people keep their rows.
- **Clear** is not replaced. It never removes or restores a walkthrough row: the row is the person's own, and removing it would show the
  walkthrough to someone who already saw it, for a reason that has nothing to do with them.
- `demo_fill_core` is the seed 9 body (`20261119120000`) with that one statement, and stores, reports and audits version 10;
  `platform_demo_status` reports 10 as the latest. The counts are the same as version 9.
- A space filled at an earlier seed version is not upgraded in place. To reset the walkthrough with the demo: Clear, then Fill again.

## Demo student move (seed version 11, draft migration `20261214120000_student_move.sql`, not applied anywhere)

- **Fill** (seed version 11) records one move the way a real one is recorded (`group_command`'s `transfer`): Demo Student 14 left Demo
  Group 1 fourteen days before the Fill and joined Demo Group 2 at the same moment, with the reason "Moved to the online Group for the
  evening timetable". The Group 1 membership ends (it stays, as history); the new Group 2 membership is recorded in `private.demo_seed_rows`
  (module `student_move`); both Groups' version goes up; Group 1's history has a `transfer` row and Group 2's a `transfer_in` row.
- The dated history agrees with the move: the student's two marks on Group 1's past Sessions (one finalized, one draft) are on Group 2's
  instead, and their Magnetism unit test try counts for Group 2 (both Groups' windows were the same hours). Student 14 is the one Group 1
  student with no other try after that day. Group 1 now has 13 students and Group 2 has 15; the totals are unchanged (28 students).
  Group 1's report keeps Demo Student 14 in its history but never in its Needs attention list (moved out; owner, 2026-12-13).
- **Clear** is not replaced. It removes every membership and history row of the demo Groups, so it removes the move too.
- `demo_fill_core` is the seed 10 body (`20261213120000`) with that one block before the version is stored, and stores, reports and audits
  version 11; `platform_demo_status` reports 11 as the latest. Fill reports the same counts as version 10.

## Demo staff (seed version 13, draft migration `20261231140000_staff_permissions.sql`, not applied anywhere)

- **Fill** adds three profiles with no sign-in, their memberships (teacher, assistant, admin) and their records in `private.staff_permissions`,
  one `course_staff` row (the helper, Physics course) and one row in `private.staff_invitations`. Only a random hash is stored for the
  invitation, so no link to it exists. `demo_seed_rows` records the three memberships (`organization_memberships`) and the invitation
  (`staff_invitations`), module `staff`: 4 recorded rows.
- **Clear** removes the recorded invitation and the recorded members' profiles (their memberships, records and staff rows go with them).
  A person the teacher really invited is not recorded and stays.

## Demo notifications (seed version 3)

- Migration `20261031120000_demo_notifications.sql` (draft, not applied anywhere) replaces `demo_fill_core` and `platform_demo_status` only.
  `demo_clear_core` is unchanged: it already removes every notification event whose key starts with `demo:<org id>:`, with its
  notifications and deliveries. No table or allowed-table list changes, because notifications are removed by that key prefix, not
  recorded in `demo_seed_rows`.
- Five notifications, all for the space's teacher, keyed `demo:<org id>:notification:1` to `:5`: `account_approved` (newest),
  `lesson_published` (points at the first demo lesson), `support_reply` (first demo Group), `exam_released` and
  `homework_released` (second demo Group) Four are unread (Home's "Important updates" lists unread ones); the oldest is read.
- They are inserted directly, never through `private.emit_notification`, so no push delivery is ever queued for them.
- Not seeded: `session_details` and `session_starting` (Online session details, Your online session starts soon). They are only
  "current" for a student who is a member of the Group, never for staff, so a teacher could never see them. There is no event type for a
  cancelled Session, a schedule change or a teaching-space update; adding one needs a notification-system change (a new event type).
- None of the five has a link for a teacher, so the Notifications page shows "resource currently unavailable" under them. That is the
  existing page behaviour for an event without a link.
- A space filled at seed version 1 or 2 is not upgraded in place. To get the notifications: Clear, then Fill again.

## Demo students (seed version 2)

- A demo student is a `public.profiles` row with a plain name ("Demo Student N"), no phone, no avatar and **no sign-in**:
  no authentication account, no linked identity (`private.external_identities`), no organization membership. No token can
  resolve to one, and no real account can ever match one. The `profiles` table has no foreign key to an authentication
  account (dropped by migration `20261010123515`), so none is needed.
- They exist only so Take attendance and the later Students, Homework and Reports screens can be tried without real people.
  The admin portal has no platform-wide user counts or lists, so they appear in none.
- Clear removes the demo students, their enrollments and Group memberships, their attendance rows and their fake profiles
  (plus notifications created for them). It still refuses, naming "enrolled students", when any enrollment that is not a
  recorded demo enrollment exists in the space.
- A space filled at seed version 1 is not upgraded in place. To get the students: Clear, then Fill again.

## Rule: demo data stays current

Any new teacher-facing feature that stores data **must extend the demo seed in the same change**:

1. Add a seed module for it in a new migration (a new `demo_fill_core` that creates the sample rows and records every one
   with `private.demo_track`, and a matching `demo_clear_core` step for anything triggers create, and for any table a teacher can add rows to under the seeded Groups or courses)
   -- a new clear migration replaces the function, it never edits an applied one.
2. Bump the seed version (`'latestSeedVersion'` in `platform_demo_status`, the version stored by the fill) and
   `latestDemoSeedVersion` in `shared/contracts/platform-demo.ts`.
3. Add the new tables to the `table_name` allowed list of `private.demo_seed_rows` in that same migration.
4. Add a row to the table above.

`scripts/demo-spaces.test.cjs` fails when the latest seed version in the SQL, the service constant and this table disagree,
or when the SQL tracks a module or table this document does not list.

## Not in demo data

Real students, homework by real people, stored homework files, exams, results, payments, e-mail and any customer record. The only enrollments in demo data are
the fake demo students above. Demo data is synthetic and is never copied from a real space.

## Clear and the Students screen (draft migration `20261104120000_demo_students_screen.sql`, not applied anywhere)

- A teacher who tries Invite students, Approve or Suspend in a demo space leaves join links, join requests and student-administration audit rows
  behind. Before this migration Clear refused any space that had one, so the Students screen made Clear impossible.
- The migration replaces `private.demo_clear_core` only (same signature and grants, no new objects, seed version stays 3). Clear now:
  - removes, found only through the space's recorded course runs: the join links, the join requests of demo students and the
    `private.student_admin_audit` rows of the space (links, revoke, suspend, reactivate of demo students). Each count goes into the platform
    audit row (`removedByTable.student_access_links`, `.enrollment_requests`, `.student_admin_audit`; the audit rows count as support rows);
  - still refuses, naming it, and removes nothing, when a REAL person is involved: `join requests or invitations from real people` (a request
    from, or an invitation for or claimed by, someone who is not a recorded demo student) and `student administration records of real people`
    (an audit row about someone who is not a recorded demo student). Real enrolled students are still refused first as `enrolled students`;
  - leaves `private.student_admin_commands` (the idempotency record of the teacher's commands) alone.
- The three tables are not append-only: no trigger, rule or grant makes them so (checked in the migrations). Removing the audit rows is
  therefore possible, and the platform audit row is the trace that it happened. Audit immutability is not weakened because there is none to weaken;
  if the owner wants it later, that is a separate decision.
- Tested by `supabase/tests/demo-students-screen.sql` (rolled back, 19 checks) and `scripts/demo-spaces.test.cjs`.

Model answer pictures (`homework_keys.model_image_id`, migration `20261112120000`) are not seeded: demo data never writes Storage,
so a picture row would point at no file. The demo homework keeps `model_image_id` null. The owner confirmed this (2026-11-12): no
model answer pictures in the demo.

## Demo polish (seed version 12, migration `20261225120000_demo_polish.sql`, audit track I)

- **Notices (A8-10).** Versions 3 to 11 inserted five notices into the real teacher's bell, three of them aimed at a Group id that no link can open. Version 12
  inserts three notices for Demo Student 1 (keys `demo:<org id>:notification:1` to `:3`): `lesson_published` (the first published demo lesson), `exam_released` (the
  student's released result of "Magnetism: unit test (released)") and `homework_released` (the released correction of "Magnetic field of a wire"). Each points at a real
  demo row, so its link opens for that student (nobody signs in as a demo student; the seed only keeps the data honest). `support_reply` is dropped (a demo space has no
  ticket) and so is `account_approved` (it never opens anything). The teacher's bell is empty after a Fill. The notices are inserted directly, so no push is queued;
  `notification_opens` still lists `demo:` notices as before. Clear removes them by key prefix, as before.
- **Photos (A8-11).** Text only. A shared image would need a storage object under every demo assignment's own path on every environment, a step the seed cannot do.
- **Age (A8-12).** `platform_demo_status` adds `filledDaysAgo` (whole days since the Fill, `null` when not filled); the admin screen shows it next to the fill time.
  `platform_demo_refresh` (platform administrators only; `public` wrapper for `authenticated`) runs Clear and Fill in one transaction, so a refusal (not a demo space,
  `PT409`; a real enrolled student, A8-14; the teacher has not accepted) changes nothing. The admin screen has a Refresh button with a confirmation.

## Moving a student: no new seed (screen on `claude/move-student-v1`)

The teacher's move screen stores nothing of its own. A move is `group_command`'s `transfer`, whose rows (the new membership, the closed one, the history rows in both Groups) belong to the demo Groups,
and Clear removes every membership and history row of the demo Groups. So the demo-data rule (a new seed module for a feature that stores data) has nothing to add: seed 11 (module `student_move`) already
shows a recorded move, and a move a teacher makes in a demo space is removed by Clear like any other change to those Groups. No migration, no seed bump.

## Restoring a cancelled Session: no new seed (`claude/restore-session-01`)

The screen stores nothing of its own: Restore is `group_command`'s `session` / `restore`, which changes an existing Session row. The demo Groups already hold one cancelled upcoming
Session (seed 1), so there is something to restore, and Clear removes it with its Group as before.

