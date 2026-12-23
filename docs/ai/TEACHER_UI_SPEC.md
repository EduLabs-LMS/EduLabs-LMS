# Teacher UI rebuild contract

## Current boundary
The legacy teacher screens are removed. Neutral teacher routes keep authentication,
resource checks and build integrity while the replacement is designed. There are no
fake metrics, save buttons or fabricated success states. Do not present this scaffold
as a functioning teacher pilot. Student pages retain the approved pre-redesign V2 UI.

## Built so far (owner-approved designs, Firebase staging only; other modes keep the neutral scaffold)
- **Logo** (teacher sidebar, the phone header and the logo at the top of the phone menu): mark + "EduLabs" wordmark in the brand font (`font-display`, Caprasimo) + "Learning Platform" line, built once in `frontend/components/brand-logo.tsx`. For active staff the whole logo is ONE link to Home (`teacherHomeHref`, the same href as the Home menu item) with an aria-label ("EduLabs, learning platform. Go to Home"), a 44px+ target and a visible focus ring; it plays the existing loading screen like any link. Students get the same markup without a link.
- **Home (`claude/design-v2-foundation`, replaces the older Home text below where they differ):** greeting with date and "N sessions today"; summary tiles for active Groups and students (no attendance tile: no read exists); the Happening now card with progress ring, time, place and student count, Take attendance and Open group (Attendance taken and Edit when finished), or the next session with a countdown line when nothing is live; Needs attention (unsaved attendance, waiting join requests with Review); Coming up (date tiles, a countdown line, each row opens its Group); Updates with See all. Same order stacked on a phone.
- **Home** (`/home` for staff): next Session (buttons: Open this Group, and Take attendance once it has started; no "All sessions" button), important updates, coming up. **No Homework card yet**: "Homework to correct" was always "not available yet" and is removed until the Homework screen exists; it returns on Home with the Homework build (see V1.md). **Home no longer shows courses** (no "Your courses" block, no "Create a course" header button): courses live in Settings > Courses, which is unchanged. First visit still shows one optional "create your first course" step. Attendance on Home, with no new section: once the next Session has started and is not cancelled its card label becomes "HAPPENING NOW" and a light outlined "Take attendance" button sits below "Open this Group" (phone) or beside it (desktop). Finished Sessions whose attendance is not finalized (the same rule as the Group card's "attendance not saved" line: the latest finished Session of each Group, read from the existing per-Group `sessions` view for up to 10 Groups) appear at the top of Coming up: date, Group, "attendance not saved" and a yellow "Finish" button, at most 3; with none, Home looks as before. Tour targets: `next-session`, `take-attendance`, `unsaved-attendance`. There was no tour; the owner has now decided on one (below, "Helper (decided, not built)"), which runs automatically on the first sign-in starting here.
- **Frame and menu (`claude/design-v2-foundation`, replaces the six-item menu, the phone drawer and the profile footer below; see DECISIONS.md, "Design foundation"):** `frontend/features/teacher-frame/`. Desktop: sidebar flush to the edge, 240 px, logo, Home, Groups, Students, Courses; at the bottom Notifications with the unread count, Settings, and a profile row opening Settings, Help and Sign out. Homework, Exams and Reports are shown with a "Soon" tag, not links, until they are built (DECISIONS.md, "Owner feedback on the New look"). Phone: 56 px header with logo and bell, bottom tabs Home, Groups, Students, More (Courses, Homework, Exams, Reports with their Soon tags, Settings, Help, Sign out), no tabs on Attendance, one line of footer. Courses list: `/teacher/courses`. Settings is inside the main shell with its own tabs in the content area. Two looks: Classic and New, chosen in Settings > Language and appearance.
- **Menu** (sidebar and phone drawer, active staff only), exactly six items from the one array `teacherNav` in
  `shared/teacher-home.ts`: Home, Students, Groups & Classes, Homework, Exams, Reports. Courses and Settings are not menu items.
  **Coming soon rule:** an item whose screen does not exist yet has `href: null` and renders as a disabled item
  (`aria-disabled="true"`, not a link, with a "Coming soon" pill), never as a link to an unavailable page. Reports is the only one today.
  Legacy paths such as `/teacher/analytics` are not allowed through the Firebase-staging middleware.
- **Profile footer** (bottom of the menu): photo, name, e-mail from the existing account profile, and a cog link
  (`aria-label` "Settings") to `/teacher/settings`. Support stays as its own small entry above it; sign-out lives in My account.
- **Course page** (`/teacher/settings/courses/<course id>`, inside the Settings frame; Courses stays active in the sidebar and the phone back arrow goes to the list): title, education system and grade (read from the existing classification endpoint, with its own error and retry), the short description when there is one, Draft or Published, and Publish / Unpublish. Publishing asks first ("Publish \"<title>\"? Students you invite will be able to see it.") and sends the version the page read to the existing `PATCH /api/teacher/courses/<id>`; a change made elsewhere gets "changed somewhere else, reload" with a Reload button and nothing is overwritten; a lost reply says it could not confirm and offers Reload. The database decides who may publish (owner or admin of the space, or course staff owner, instructor or editor); the page only hides the button for others. There is no minimum-content rule in the database, so none is shown. The space is named under the title only when the teacher has more than one. Below it, the Content section (see "Course content tree").
- **Settings** (`/teacher/settings`, own frame outside the main teacher layout): sections My account, Courses, Language and
  appearance, Notifications, all from the one array `teacherSettingsSections` (`shared/teacher-settings.ts`). Desktop: a "Settings"
  sidebar with "Back to EduLabs", content max 880px, the root redirects to the first section. Phone: a list; each section is a page
  with a back arrow. Courses is the course list moved here (`/teacher/courses` redirects; course editors stay). Language/appearance
  reuse the student components unchanged. Notifications links to the existing `/notifications` preferences screen. A new section is one
  array entry plus a page, and its exact path must be added to `middleware.ts` (a test keeps the two in step).
- **Groups & Classes** (`/teacher/groups`, `/teacher/groups/<id>`): a list of the teacher's Groups (Active/Archived with counts, search;
  each card shows course, At a centre/Online, next Session, weekly times, students and, only when the last finished Session has no saved
  attendance, a yellow "not saved" line) and one Group with Sessions (upcoming, earlier, "See older sessions"), Students and Details tabs
  and a side panel on desktop. Everything is read through the existing `POST /api/study-groups`; the database decides what is visible.
  Buttons that exist: **Add a Session** (one-off, Cairo date and time), **Cancel session** (upcoming only, asks first),
  **Archive Group** (course instructor only, asks first). **Create a Group** (`/teacher/groups/new`, from the list header and the empty
  state): name, course, at a centre or online, location or join link, one or more weekly times, optional capacity; opens the new Group.
  **Edit Group** (Details tab, instructor of an active Group): same fields, sends the version it read; a change elsewhere says so and offers Reload.
  Removing a weekly time warns that its upcoming Sessions are cancelled; unchanged times are not sent. A changed place moves upcoming weekly Sessions.
  **Students tab**: add from students who already have access to the course (search, 25 a page, several in a row), remove asks first and keeps
  attendance and course access. Only staff of an active Group see these. Moving a student: built on `claude/move-student-v1` (see "Moving a student" below). Restore of a cancelled Session: built on `claude/restore-session-01` (the row menu of a cancelled Session that has not started offers **Restore Session**, asks first).
  Giving a student access still comes from enrollment and access links. Teacher words only: Course, Chapter, Lesson, Group, Session, Students.
- **Students** (`/teacher/students`, `/teacher/students/<student id>?course=<run id>`, branch `claude/students-screen`, awaiting owner approval). Rows, not boxed
  cards: name, course, Group(s) and a status pill (Active, Suspended, Expired, Completed, Cancelled, Invited). Search by name, filter by course and status
  ("Waiting" points at Join requests), 25 at a time across courses in name order with "Load more students". **Join requests** appear at the top only while someone
  waits: Approve (optionally "Approve into a Group": that course's active Groups or "No Group yet"; if the Group step fails: "Approved, but not added to the Group.
  Add them from the Group page." and nothing is retried or undone) or Reject (asks for a short reason). Teachers who only support a course see no buttons.
  **Student page**: status, course, Groups, attendance (date, Group, Present/Absent) and Suspend/Reactivate with confirmation; no grades or homework.
  **Invite students** (button here and in an empty Group's Students tab): only published courses can be chosen (a draft is shown disabled with "Publish this course before inviting students" and an "Open course" link to that course's page; the client also refuses to ask for a link to a draft): pick a course and how long (default 7 days), Create link, the link is shown once
  with Copy and Share (the phone's share sheet; no WhatsApp address, because that would put the secret in a URL), active links below with Revoke.
  Every section has its own error with Retry; 48px targets; English and Arabic (RTL); dark theme. Tour targets: `invite-students`, `student-filters`,
  `student-rows`, `join-requests`, `invite-panel`, `create-link`, `student-access`, `student-groups`, `student-attendance`.

- **Attendance trust (branch `claude/attendance-trust`, supersedes the details above where they differ):** the title is the class title and date (no "Session N"; Latin text is isolated inside Arabic with `bdi dir=auto`). "All present" is now **"Mark the rest present"** (Arabic "تسجيل الباقين حاضرين") and changes only students still not marked; an existing mark is never overwritten. Students are in Arabic-aware alphabetical order (the same collation as the Group's Students tab, ties by id); above 15 students a search box appears (name only, accents and case ignored). A tap sends the marks at once as ONE keepalive request (the reply's Session version replaces the second `view` call); the line says Saving, Saved, "Couldn't save. Trying again…" or "Couldn't save. Retry"; failures retry by themselves (1, 2, 4, 8, 15 s, five times) before asking for Retry. While a save is pending the browser warns before reload or closing, and an in-app question (Stay / Leave anyway) guards links, the menu, the logo and Back. After a reload that interrupted a save the page shows the server's state, says "Checking your last change…", and re-reads until the save lands, then notes that the page shows what is saved now. "Edit attendance" scrolls the reason field into view and focuses it; finished results are flat labels (no border, shadow, fill or button shape). The "?" Helper button is hidden everywhere until the Helper is built (the `data-tour` targets stay). Home: a finished class with unsaved attendance says **Take attendance** (no "Finish"); up to 3 of the newest unsaved classes across all Groups are listed (a Group can show more than one); during a live class **Take attendance is the primary dark button, first**, and Open this Group the secondary one, on phone and desktop. Dark mode keeps the yellow buttons at WCAG AA (dark text).
- **Take attendance** (`/teacher/groups/<groupId>/attendance/<sessionId>`, branch `claude/attendance-simple`, awaiting owner approval; replaces the first build). Calm and flat, no boxed cards and no status bar. Header bar: back, "?" (starts this page's Helper tour). Title "Session N · <session title>" (just the Session name when N cannot be counted), date/time/place line, ONE counts line ("11 present · 2 absent · 1 not marked") with an "All present" text link beside it, then plain rows with thin dividers: student name left, Present and Absent pills right (the chosen one filled green or red; pressing it again takes it back to not marked). One fixed bottom button "Finish attendance" with a small "Saved as you tap" line. There is no Save draft: **every tap saves by itself** through the existing `attendance` command, one call after another (a queue), each with the Session version read after the previous save; the line says Saving, Saved or "Couldn't save." with Retry; marks stay on screen until saved and nothing is dropped; Finish is disabled while a save is pending or failed. Finish asks first and warns about unmarked students (instructor only). **Finished view = the same screen, read-only:** the same rows in the same positions showing only the result (green Present, red Absent, "Not marked" in plain text), counts line "Finished · 12 present · 2 absent", and an outlined "Edit attendance" button with "Editing asks for a short reason" (the existing reopen, reason of 3+ characters, instructor only). Reopened behaves as a draft. Opened from Home (Take attendance, Finish), from the Group card's "not saved" line, and by tapping a started, not cancelled Session row on the Group page. Everything uses the existing `POST /api/study-groups` commands `view`, `attendance`, `finalize` and `reopen`; no new endpoint, migration or permission. 48 px targets. Tour targets: `help`, `status-bar` (counts line), `mark-all` (All present), `student-rows`, `save-actions` (bottom button). Reading a Session's list makes the database take the dated list of students (existing behaviour of `view`). Demo data: from demo seed version 2 a demo space has 14 fake students per Group and four past Sessions (a finalized and a draft one per Group); Clear removes them.

## Helper
Built on `claude/helper-01`, awaiting owner approval. Code: `frontend/features/teacher-helper/` (`helper.tsx` the engine, `steps.ts`
the step registry, `help-button.tsx` the "?", `walkthrough-again.tsx` the account button).

- **The tour:** the page is dimmed in a soft dark green, the explained part stays bright in a rounded cut-out with a thin green
  outline, the page scrolls smoothly to it, and a box beside it shows "Step N of M", a title, one or two plain lines, progress dots,
  Skip, Back and Next (Done on the last step). Nothing advances by itself. On a desktop the box sits below the target, else above
  it, aligned to its start edge; when neither fits, at the edge of the screen that covers less of it. On phone the box sits at the
  bottom of the screen (the top when the target cannot leave the bottom) and never covers the target; a target taller than the screen
  keeps its top in view. In Arabic the layout mirrors and Back/Next swap sides. All buttons are 48 px.
- **Accessibility:** a dialog labelled by the step title and described by its text, with focus inside; Tab stays in the box; Escape
  is Skip; the page behind is inert; the step text is announced (`aria-live`); when the tour ends focus returns to the "?" (after the
  first run, to the page heading).
- **The "?":** a quiet outlined "?" (48 px, labelled "Help"), top right of the title row on desktop (in
  `PageHeader`; Take attendance and Settings, which have no `PageHeader`, put it in their title row) and in the phone header bar beside
  the bell. Only one is rendered at a time, and only on a page that has a tour with at least one target on screen. It starts that page's
  tour; a "?" tour stores nothing. Pages with a tour (steps): Home 5, Groups 3, New Group 5, a Group 5, Take attendance 5, Courses 2, a
  Course 5, the lesson editor 3, Students 5, a student 4, Invite students 2, Homework 3, Exams 3, Settings: My account 3, Language and
  look 4, Notifications 2. The Homework and Exams wizards and correcting screens, the Notifications page and Support have no tour, so no
  "?". A step whose target is not on screen (an empty list, a hidden button) is skipped; Step N of M counts only the steps shown.
- **The first-run walkthrough:** on Home, for staff only, when the database holds no outcome for the teacher. A welcome card ("Welcome
  to EduLabs": "Show me around" / "Not now"), then the menu, the numbers, the next Session, Updates and the "?". Done stores `done`;
  Skip, Escape, "Not now" and leaving the page store `skipped`. The flag is read on the server with Home's data (no second loading
  state). If the write fails nothing is shown and it is not offered again in that browser tab (sessionStorage); the next tab asks the
  database again.
- **The stored flag:** table `user_walkthroughs` (one row per user and walkthrough; only `first_run` exists), read by its owner only,
  written only through `walkthrough_set` (`POST /api/teacher/walkthrough`, Firebase staging only). Draft migration
  `20261213120000_helper.sql`, not applied. Demo seed 10: Fill resets the space owner's first-run walkthrough.
- **Settings > My account: "Show the walkthrough again"** (a card with one line and a secondary button): clears the outcome, then opens
  Home, where the walkthrough starts. Errors are plain, in both languages ("Couldn't start the walkthrough. Try again.", and on 401
  "Your session has ended. Sign in again, then try again.").
- **Every new screen marks its tour targets and registers its steps.** A target is a real element with `data-tour="<name>"`; a tour is
  2 to 5 steps in `steps.ts` (`tours` and `tourFor(pathname)`), with `helper.step.<name>.title/.body` in `en.ts` and `ar.ts` in teacher
  words only. `scripts/helper.test.cjs` fails when a step's target is missing from the source, a string is missing or differs in its
  placeholders, or a forbidden term appears.

### Helper animation (owner decision): soft, never harsh
- The dim fades in over about 250 ms, in a soft dark green (not black).
- The spotlight glides between targets over about 350 ms, ease-out, with a rounded cut-out and a thin green outline.
- The page scrolls smoothly to the target before the step box appears.
- The step box fades in with an 8 px slide up over about 200 ms. On a step change the text cross-fades and the box does not jump.
  Progress dots fill softly. The first-run welcome card fades in.
- Never: confetti, bounce, sparkle, looping or pulsing animation, a sudden brightness change, or auto-advancing a step.
- `prefers-reduced-motion`: plain fades only, no movement.
- RTL mirrors the slide directions.
- Animate with transform and opacity only.

## Calm phone rule (owner decision)
Phone screens follow the calm style of the phone One Group design: list rows instead of boxed cards, one main action, generous
spacing, and touch targets of 48 px or more. This applies to every teacher screen built from now on.

## Screens to rebuild incrementally, after owner approval
1. Teacher course list/dashboard and navigation.
2. Course/module/lesson/part authoring, ordering, media, draft/publication and preview.
3. Program/stage management and course classification within the same organization.
4. Student requests/invitations/enrollment administration.
5. Groups, schedules, rosters and attendance/corrections.
6. Homework authoring/correction/PDF annotations and exam authoring/grading/release.
7. Teacher website/catalog/domain administration, using existing contracts.

Reuse existing APIs and server services; do not invent endpoints, numbers or provider
capabilities. Read the relevant shared/contracts, service and SQL tests before a view.
Unknown/failed data is not an empty result. Surface 401/403, stale-write 409, validation
and retryable failure states. Respect supplied versions and capacity; bulk operations
are not atomic unless the backend explicitly guarantees it.

## Permission rules
Owners/admins manage taxonomy under existing rules. Teachers/assistants only have
existing contextual course/offering permissions; broadening them needs separate backend
approval. Keep last-owner protection and trusted/manual tenant provisioning. Staff
badges/navigation are never grants. Do not restore self-service organization creation.

## Shared behavior preserved
Student course access, direct lesson routes, playback/resources, progress/resume,
exam attempts/results/retry, homework submission/history, groups/join links/own attendance,
Notifications/push, account editing/Settings, English/Arabic/RTL and appearance stay.
Shared support flows and their technical-operator controls remain a separate feature.
The hidden student stage selector must remain hidden, with no hidden requests.

## First proposed Claude assignment
After explicit handoff approval: implement only the teacher course-list/navigation
screen using existing authorized data, with empty/error/loading and mobile states.
Preserve neutral editor routes until separately assigned. Do not import the friend's
redesign, revive deleted screens, expand permissions or begin Jitsi/email work.

## Update 2026-11-06: the component system

### Moving a student (Group page, Students tab; backend on `claude/student-move-01`, screen built on `claude/move-student-v1`, awaiting owner approval)

What the screen offers, on top of the backend (migration `20261214120000_student_move.sql`, applied on dev). Code: `frontend/features/teacher-groups/move-student.tsx`, opened from `StudentRow` in `group-view.tsx`; no new endpoint, migration or permission:

- **Row action** "Move to another Group" on each student of an active Group, for staff who manage the Group. It opens a dialog. The row's ⋯ menu now has two items, Move to another Group and (last, destructive) Remove, so its accessible name is "Actions for {name}" (it was "Remove {name}"). Nobody else sees it: a viewer who is not staff, or an archived Group, has no menu.
- **Target list** (view section `move-targets` with the student's `userId`): the other Groups of the same course run that the teacher
  manages, active ones first, by name. Each shows its name, where it meets (online, or the centre and room), the next Session's day and time
  in Cairo (or "No upcoming Session"), and how full it is ("12 of 20", or "12 students" with no limit). A full or archived Group is shown
  disabled with its reason ("Full", "Archived"). Groups the teacher does not manage are not listed (the same rule as the Groups list);
  when none is left the dialog says so. If the student has lost access, the dialog says so before anything is tried.
- **Exam warning** (the read's `exams` and each row's `examOpen`): when an exam window is open now in this Group, or the student has a
  try in progress, the dialog names the exam and says what happens: a try in progress keeps its own deadline; a student who has not started
  takes the new Group's window. A target whose window is open now is marked. The warning never blocks the move.
- **Reason** (optional, up to 1000 characters), kept in both Groups' history like the reason of an add or a remove.
- **Confirm** sends the move with the version the list gave. A double tap, or a second teacher moving the same student to the same Group,
  answers "already moved" (`{moved:true, already:true}`), shown as success ("{name} is already in that Group.").
- **Refusal sentences** (each database refusal has its own words, English and Arabic): the target Group cannot be used by this teacher,
  the target is archived or in another course run, the target is full, the student's Groups changed meanwhile (reload), the student has no
  access any more.
- **What moves and what stays** (say it in the dialog in one or two lines): past attendance stays with the old Group's Sessions and in the
  student's history; upcoming Sessions, Take attendance, the live class and each exam's per-Group window follow the new Group from now on;
  an exam try already in progress keeps its own deadline; homework is per course and does not change; reports keep the old Group's history
  and count the student in the new Group from now on. No notice is sent to the student, except the joining details a Group with its own
  meeting link sends to anyone who joins it (as for an add).

**Owner decisions (2026-12-13), for the partner:**

1. **No move notice for now.** The student is not told about the move (apart from the joining details above). Don't add a notice.
2. **Needs attention:** a student moved out of a Group stays in that Group's history (the Report tab's summary and its Everyone list for
   the month) but leaves its Needs attention list and the Groups list's Needs attention count. Done in the backend (`report_group`,
   `report_groups`); the screens need no change.
3. **Only Groups the teacher manages are listed** as targets. Don't show the others, not even disabled.
4. **The move dialog warns when an exam window is open,** as described under "Exam warning" above.

**How it is built (`claude/move-student-v1`):**

- The dialog reads the list when it opens (`POST /api/study-groups`, `view`, section `move-targets`, the student's `userId`) and sends the move as `transfer` with
  the version **that read** gave (not the page's, which another teacher may have changed since). It draws exactly the rows the database listed, in its order; a row that
  cannot take the student (`canMove: false`) shows its reason as a pill (Full, Archived), is `aria-disabled` and cannot be chosen. One radio group, one tab stop; the arrow
  keys visit only the Groups that can take the student. Move is off until a Group is chosen. A Group's pill "Exam open now" marks a target whose exam window is open.
- **Exam warning:** a yellow note above the list names each exam from the read's `exams` and what happens to this student (a try in progress keeps its own deadline; a student
  who has not started follows the new Group's window). It is never a condition of Move.
- **A student who lost access:** the dialog says so first (`move_failed.no_access`) and offers no Group. **No other Group managed:** says so, no Move button.
- **After Move:** the dialog closes, the list is read again (with the version the move returned) and a status line says "{name} moved to {Group}." (or "{name} is already in that
  Group." when the database says `already`: shown as success). The keyboard focus goes to that line once the row has left the list.
- **Refusals:** each has its own sentence (`tg.students.move_failed.*`); the dialog stays open with what was typed. After "full", "archived or another run" and "not allowed to
  use that Group" the list is read again, so that Group now says why it cannot be chosen. A 409 and a lost reply offer Reload and are never retried by themselves. The client now
  reads a refusal's `reason` on a 403 as well as a 400 (the move's "not allowed" answer is a 403 with a reason; before, it would have shown the general "no access").
- **Looks:** in a dialog taller than the screen, Move and Cancel stay at the bottom edge (`.d-dialog-footer--sticky`, new in `design-components.css`) and a refusal is scrolled
  into view above them. A student's or Group's name inside a sentence is wrapped in Unicode isolates, so a Latin name in an Arabic sentence keeps its order.
- **Strings:** `tg.move.*`, `tg.students.move`, `tg.students.menu_named` and the earlier `tg.students.move_failed.*` / `tg.students.moved_already`, English and Arabic.
  Tour: the row menu keeps its `data-tour="remove-student"` target (no step uses it yet); the dialog adds no tour step.
- **Not done on purpose (owner, 2026-12-13):** no notice to the student; the others' Groups are never listed, not even disabled.

Every teacher screen is built on `frontend/components/design` in both looks. Targets are 44 px and the minimum text is 12 px; where this file says 48 px or 16 px, this replaces it. Invite students is its own page at `/teacher/students/invite`, reached from the Students header and an empty Group's Students tab. See "Every teacher screen on the component system" in DECISIONS.md.

## Course content tree (built on `claude/course-content`)

Boards `Main` and `Content-Phone`. On `/teacher/settings/courses/<id>`, a Content section replaces the "Lessons" note: chapters and lessons in order, Chapter N from the stored number and lessons N.1, N.2 from their order, never their position (positions may have gaps), collapsible; add a chapter; add a lesson inline (Add, Cancel; "Add the first lesson" in an empty chapter); rename; delete with a confirmation, and a refusal in plain words; drag on desktop plus Move up, Move down and Move to another chapter in each row's menu; a bottom sheet with the same actions and no drag on a phone; each lesson shows its homework or "No homework"; a small Draft pill; a change made elsewhere says so and offers Reload. A lesson may move to any chapter of its course. A refused delete says what is inside, from the counts (the wording, in English and Arabic, is in DECISIONS.md). On an archived course (`archived: true` from the read) the content shows read-only, with a short line saying why. The chapter label comes from the stored type and number, so it matches the student's. Lesson content is not in scope. Not built until draft migration `20261106130000` is reviewed and applied on dev (DECISIONS.md, "Course content tree").

How it is built: `frontend/features/teacher-course/content-section.tsx`, on the design components in both looks. Reading and writing go through one route, `/api/teacher/courses/<id>/content`. A reorder shows at once and goes back on any failure, so the screen never keeps an order the server refused. Create, rename, delete and move to another chapter wait for the server. One write at a time; each reply carries a fresh read, so the next write has the current versions. A refusal, a stale write or a failure is said at the row or form where it happened, and what was typed stays. Dragging moves nothing on screen (the row dims and a line shows where it lands), so reduced motion and Arabic need no special case. The arrow keys on the handle do the same as dragging. Focus stays on the row that changed; after a delete it goes to the neighbouring row. The Delete in the menu is off, but still reachable by keyboard, with the reason under it whenever the read has `deleteBlockers`. Assistants (`canEdit: false`, not archived) see the same list with no edit controls and a line saying so. The phone starts with only the first chapter open.

## Homework and course content (decided, not built)

Boards: `docs/design/homework-content/`. Build with the design components in both looks, not by copying board markup. The rules are in DECISIONS.md, "Homework and course content"; this is the screen shape.

- **File system:** Course > Chapter > Lesson. Homework belongs to exactly one Lesson. Exams belong to the course (later).
- **Homework tab (portal):** stats (essays to correct, corrected, handed in, on time), a To correct list, Open / Closed / Drafts, and "New homework".
- **New homework:** a 4-step wizard like the platform admin's provision form: Details, Questions, Rules, Solutions, then Review. One question on screen at a time. Question types: Multiple choice (auto-graded, including "textbook" questions with letters only) and Essay (text box, plus one photo per question, max 5 MB, if the per-homework switch allows photos). Every homework has a deadline.
- **Correcting:** one student at a time with Save and next. Student photos are shown, never edited or drawn on; the annotation feature is not used in the UI.
- **Assistants:** correct and release are per-assistant permissions, on by default; the switches come with the assistants screen.
- **Not in scope for now:** the student side, which must keep working.

## Homework screens, part 1 (built on `claude/homework-ui`, awaiting owner approval)

Routes: `/teacher/homework` (the page), `/teacher/homework/new` (`?course=<id>` preselects a course the teacher may edit) and
`/teacher/homework/<id>` (the wizard on one homework). Exact paths in `middleware.ts`, no referrer, private no-store. Both looks,
English and Arabic, phone first. Screenshots: `docs/design/screenshots/homework-ui/` (list in its README).

- **Menu:** Homework is a real item after Courses on the desktop menu and in the phone More sheet; it no longer says Soon.
- **Page:** this week's numbers (essays to correct, corrected, handed in, on time %), the week Saturday to Friday in Cairo as the
  database gives it; To correct (essays only) where Correct is shown but off (`aria-disabled`, "Correcting comes in the next
  update"); Open / Closed / Drafts with counts and paging (25 a page, Previous/Next only when there is somewhere to go); a course
  filter when there is more than one course; "+ New homework" only for a teacher who can edit a course. On a phone the numbers are
  2 by 2 and "All homework" opens the list. Empty, loading, error (Try again) and signed-out states.
- **Row menu:** Edit; Change deadline (questions homework, not drafts); Publish or Unpublish; Delete images (Closed tab, managers of
  that run; shows the image space; off with "No images" when there are none). Each action reads the homework first for its
  revision (the page read has none) and sends it unchanged.
- **Change deadline:** a Cairo date and time, which must be in the future (checked on screen and again by the database), and "Allow
  after the deadline". The note: "Students who already saw the solutions keep them and get no more tries." It changes the date for
  everyone without a new version.
- **Delete images:** confirms that grades and notes are kept; sends only `{ confirm: true }`.
- **Wizard:** Details (title, course, lesson grouped by chapter; a draft lesson is allowed with "Students see it when this lesson is
  published" and Publish lesson for an editor; optional instructions), Questions (Choice / Essay, marks stepper, add, remove,
  reorder from the question menu (an off item says why inside it: "Move up (already first)"), a choice starts with four blank
  answers A to D (A to H, 2 to 8; Arabic أ to ح), texts optional; blank answers show as a row of letters, any text as a list; the
  teacher taps every right answer and the type follows (one: "Choose the right answer", more: "Choose every right answer"), a
  picture per question through the existing upload flow once the draft exists, model answer text and picture for an essay, an explanation and picture for a choice),
  Rules ("How students answer": the photo answers switch for the whole homework, a one-line note when off; Cairo deadline, late allowed, One time / Fix mistakes / From zero with 2 to 10 tries), Solutions (when they open with the plain
  rule, solution text, an optional video or PDF), Review (a summary with Edit links, then Publish, which needs a deadline, or Save
  as draft). A draft saves itself a moment after typing ("Draft saved"); a save that finds it changed keeps what was typed and offers
  Reload. A saved homework is offered only the courses of its own teaching space. Course and lesson stay editable until a student starts or for a later version (then `aria-disabled` with "A student has
  started this homework, so it stays in this lesson."); another course clears the lesson and nothing saves until one is picked; a
  move refused because a student started meanwhile keeps what was typed and offers Reload. Rows show "N questions · M marks". Homework that students started says that saving makes a new version and points to
  Change deadline for a new date. Every off control is `aria-disabled` with its reason; no native checkbox; 44 px targets.
- **Content section:** Publish lesson (a draft lesson, at once) and Unpublish lesson (asks first: "Students won't see this lesson or
  its homework until you publish it again. Their answers and grades are kept."). On the phone sheet Move up, Move down and Move to
  another chapter are off with their reason ("Already the first lesson", "Already the last lesson", "No other chapter").
- **Not in part 1:** correcting, the Home card, the student side, Preview as student, the assistants' switches.

## Homework screens, part 2 (built on `claude/homework-correct`, awaiting owner approval)

Boards `Correct-Desktop` and `Correct-Phone` in `docs/design/homework-content/`; Home board in `docs/design/teacher-ui-v2/`.

- **Correcting** (`/teacher/homework/<id>/correct`, opened by Correct on the Homework page and by the Home card; `?try=<id>` opens one
  student). Tabs To correct / Done / Missing from `homework_queue` with the try number and Late. One student at a time: the choice
  summary (right or wrong per question with the letters A to H, Arabic letters in Arabic), each essay's text and photo exactly as
  sent (nothing drawn on it; a deleted photo says "Image deleted to free space"), a mark stepper 0 to the question's points and a note
  per essay, one overall note, Save and Save and next student. Kept answers say so and are not editable. A released grade changes
  only with a reason of three letters or more, and saving takes it back until it is released again. A change made elsewhere keeps
  what the teacher typed and offers Reload. Release grade per student; "Release N grades" sends the queue's list exactly, all or
  nothing, and explains a refusal plainly. Buttons follow `canGrade` / `canRelease` from `get_homework` (aria-disabled with the
  reason); the database decides. Photos open through the existing signed-media route (five-minute links).
- **Routes** (same pattern as the other teacher Homework routes: sign-in, origin, body cap, strict zod, no client user id, exact
  middleware paths): `GET /api/teacher/homework/<id>/queue?tab=&page=`, `GET|POST /api/teacher/homework/<id>/tries/<submissionId>`
  (grade or release), `POST /api/teacher/homework/<id>/release-many`.
- **Home card "Homework to correct"**: up to five homework with essays waiting (title, course, count), each one tap to its
  correcting screen, plus All homework. Hidden when nothing waits; a failed read shows the section error.
- **Student side** (plain existing styles): the lesson page by lesson id; the homework shows its deadline (Cairo), tries left,
  "Missed the deadline" on a late hand-in, "Try again" (the database's retry), kept answers locked, and "Your tries ended when the
  deadline changed". Refusals are said plainly in English and Arabic ("The deadline has passed", "No tries left", changed, already
  handed in, unavailable).

## Homework page change (owner, 2026-11-27, built on `claude/ui-batch-2`, awaiting owner approval)

- **Rows:** every homework, Open and Closed, adds "X of Y handed in · Z late · average M / T" ("no marks yet" when nothing is marked; the average covers released marks, so self-marked homework counts at once). Closed is newest first. "To correct" lists essays only; self-marking homework never appears there.
- **Students list** (`/teacher/homework/<id>/students`, opened by the row's "X / Y Students" button; exact path in `middleware.ts`, no referrer, private no-store): read only, by Group (then name), each student handed in / late / not handed in, the hand-in time (Cairo), tries used and the mark; a summary line and a note that correcting is on Correct. Route `GET /api/teacher/homework/<id>/students?page=` (100 a page; `public.homework_students`, support staff of the run).
- **Wizard, Solutions step:** no "Right after they hand in / After the deadline" choice; the rule line says when the answers open (one try: after the hand-in; tries: after the last try, at the deadline or when the student chooses to see them).
- Screenshots: `docs/design/screenshots/ui-batch-2/`.

## Reports, spread into existing pages (built on `claude/reports`, awaiting owner approval)

No Reports menu item or page. Existing design components, both looks, light and dark, English and Arabic (RTL), phone first; each section has its own error with Retry and a skeleton that keeps the layout.

- **Groups list:** each card adds "Attendance 91% · Homework 84% · Exams 72%" for the last 4 weeks and a "N need attention" pill when N > 0; a Group with nothing says "No numbers yet". One read for the whole list.
- **Group page:** tabs Sessions · Students · Report · Details (tour `group-report-tab`). Report: range picker (Last 4 weeks by default, then the months, then Whole course; Cairo time), three numbers each with a count under it, "Needs attention · N" (plain-word reason pills, worst first), "Everyone else · N". Rows open the Student page.
- **Students list:** a "Needs attention · N" chip beside the course and status filters (tour `needs-attention-filter`): all Groups and No Group, last 4 weeks, worst first, each row with its Group and reasons, 25 a page.
- **Student page:** keeps status, Groups and Suspend/Reactivate; adds (tour `student-marks`) the month picker, three numbers, the month's sessions as P/A boxes with the day number under each (letters, not colour alone), a Homework list (mark / Missing / Open / Waiting for marks) and an Exams list (score/max, online or paper, Absent).
- **Course page:** a Content / Results switch (tour `course-results-switch`). Results: one card per chapter with a bar and % per Group, "N exams · M homework", a "Weakest" flag, and "No marks yet" for empty chapters.

## Live classes (built on `claude/online-class`, awaiting owner approval)

Only when the meeting server is configured; otherwise nothing below shows and Own link works as before. An EduLabs class is an online Session with no link.

- **Group page, Sessions:** inside the class window (15 minutes before to 30 minutes after) the Session row shows **Start class** (primary) and Take attendance becomes secondary.
- **Home, next session card:** Start class is the primary button while the window is open.
- **Create/Edit Group:** under the online link field: "Leave the link empty to hold the class in EduLabs: no Zoom or Meet needed."
- **Class page `/class/<session>`:** back link to the Group, the title, Group and times; states: opens at (early), Start class with a recording note (staff, not started), the meeting on the page (open), waiting for the teacher (students; asks again by itself), ended, cancelled, not allowed, not available. Leaving shows Join again. Under the meeting: "Sound or camera not working here? Open in a new tab" (the same class in a new tab; the page then says it is open in another tab, with "Open it here instead"). If the meeting cannot load: the error with Try again and Open in a new tab. On a phone the meeting fills the screen between the header and the bottom tabs. Staff (not started, and during the class) also see "Draw for the class: open the board, then share that tab with Share screen." with **Open board** (a new tab). Students never see it. There is no Jitsi whiteboard for anyone (owner, 2026-11-14).
- **Board `/class/<session>/board` (staff only; 404 for anyone else):** the whole tab, no frame. A toolbar (wraps on narrow screens; 44 px targets; both looks, light and dark) over a white drawing area that stays white in dark mode: Pen, Eraser; six colours (black, blue, red, green, orange, purple); three widths; Undo, Redo (also Ctrl+Z / Ctrl+Y), Clear page (asks first); Previous, "Page n of N", Next, New page; Save picture (PNG of the page on white); New board (asks first, deletes every page from this browser). Pen, mouse and touch; pen pressure; a resting hand does not draw once a pen is used. A line at the bottom: students see it only when the tab is shared, and it is kept in this browser only; a notice when the browser cannot keep it.
- **Take attendance:** a "Joined online" tag next to students who opened the class; joined students still not marked are saved as Present once per visit (never a mark changed, never Finish).
- **Students:** "Join class" on the Group card and the Home next-class card inside the window; the "Your class has started" and "starts soon" notifications open the class page.

## UI quick fixes (built on `claude/ui-quick-fixes`, awaiting owner approval)

- **Every teacher page:** on wide screens the content column is centred beside the menu, 1040 px wide at most; the phone is unchanged.
- **Course page:** a Course settings card (Course name, Description, Save changes) for whoever may edit the course, before Visibility. Visibility has Publish or Unpublish and Archive (course owner, instructor, space owner or admin), Restore on an archived course (space owner or admin; it comes back as a draft). Archive and Restore ask first. Tour target: `course-settings`.
- **Group page, Add a student:** a refused Add is said on that student's row, with the database's reason.
Pictures: `docs/design/screenshots/ui-quick-fixes/` (README there).

## Lesson editor (built on `claude/lesson-editor-01`)

Route `/teacher/settings/courses/<course>/lessons/<lesson>` (exact path in `middleware.ts`, no referrer, private no-store; nothing beside or
under it). It belongs to Courses: the Courses menu item stays active and the Settings sub-navigation is not shown, as for the Course page.
Built plainly on the design components in both looks, English and Arabic, phone first. No new visual language. Screenshots:
`docs/design/screenshots/lesson-editor/`.

- **Opening it:** the lesson title in the Content section is a link to it, and every lesson row's menu (and phone sheet) starts with "Edit
  lesson". Assistants can open it too (the title link), read-only.
- **Header:** "Back to the course", the lesson title, its Draft / Published pill and "Lesson N.M".
- **About this lesson:** Title and Description (Save sends `edit_lesson` with the status read, unchanged); Cover image (Upload / Replace /
  Remove, "A PNG, JPEG or WebP picture, up to 5 MB."); Who can see it ("Draft: students cannot see this lesson yet. It can be published
  without any parts." / "Published: …") with Publish lesson, or Unpublish lesson, which asks first with the Content section's words. Publish and
  Unpublish go through the Content route (`publish_lesson` / `unpublish_lesson`). A lesson with old content items says how many and that
  students see them as before; they are not editable here.
- **Parts:** "N parts · Students go through the published parts in this order." (or "No parts yet. A lesson works without parts too."),
  Add part (inline title, Add / Cancel, Escape cancels; the new part opens with its title field focused). Each part is a row: Part N, its
  title, a Draft or Published pill, and a toggle that opens it. Open, a part has:
  - Part title and Notes (plain text, "Students read it under the video."), Save part.
  - Video: a "YouTube or Vimeo link" field with Use link (a refused link says why under the field: not a web link, not https, not YouTube
    or Vimeo, too long), or Upload MP4 ("An MP4 file, up to 50 MB."). A link shows its embedded player, an upload plays through the signed
    media address. Remove video.
  - Files: each by name (opens in a new tab through the resource route), a remove (×) button, and Add a file ("A PDF up to 20 MB, or a
    picture (PNG, JPEG or WebP) up to 5 MB.").
  - Publish part / Unpublish part; a part with nothing in it is refused at the part: "Add a video, notes or a file before publishing this
    part." Move up / Move down (off at the ends, `aria-disabled`, still reachable). Delete part asks first ("Its video, notes and files are
    removed. This cannot be undone."); a refusal says why at the part ("Students have started this part, so it cannot be deleted. You can
    unpublish it instead.", "Students have handed in homework on this part.", "This part has N homework.").
- **Behaviour, as the Content section:** one write at a time; each reply carries a fresh read. A stale write says "This changed somewhere
  else." with Reload and keeps what was typed. A refusal or failure is said where it happened. Uploads go straight to private Storage
  (`uploadLessonFile`), show "Uploading…" on the button, and a failed one says "The upload did not finish, so nothing was added. Try again."
  and is cleaned up; nothing is left stuck. An upload a change leaves unused (a removed video or file, a replaced or removed cover, a deleted
  part's media) goes to the existing cleanup at once. Focus stays on the control that acted; after a delete it goes to the next part.
- **Read only:** course staff with `canEdit: false` see the same page with "You can see this content, but you cannot change it."; an
  archived course says "This course is archived, so its content cannot be changed."; no edit control is shown. Anyone else gets the
  unavailable page (404).
- **Not in it (V1):** content items, part thumbnails, rich text, drag-and-drop, bulk upload, transcoding, larger videos, moving a part to
  another lesson, duplicating, templates.

## Student join page (built on `claude/join-page-01`)

The page a student lands on from a teacher's "Invite students" link (`/join/<token>`), and My requests (`/access`). One component,
`frontend/features/student-access/student-access.tsx`, replaces the retired `StudentAccess`; built plainly on the design components, no new
visual language. Screenshots: `docs/design/screenshots/join-page/`.

- **Join page:** one centred card in the sign-in page's look (`data-auth-surface`, `d-card d-auth`, the brand column with "Your teacher sent
  you this link. Joining adds the course to your Home."), both looks, light and dark. "Join a course", then the teaching space and the course,
  and one action: Accept invitation (an invite) or Request access (a request link), with a line saying what it does. Under it: Refresh
  status, Home and My requests.
- **States:** "Checking your link…" with a skeleton; accepted: "You're in. Open Home to start learning." with a Home button; request sent:
  "Request sent. Your teacher will review it."; "You already have access."; approved but not open: "Your request was approved, but you
  can't open this course right now. Ask your teacher."; not approved: "Your teacher did not approve this request." (no reason is shown to a student, A3-11) with an
  "Ask again" button that sends the same link again; the request goes back to waiting (A3-03); a link that cannot be used: `join.link_failed` (never which reason); any other failure: a plain sentence with Retry. After an
  answer the result line stays through the re-read that follows it (before, it vanished at once) and the state line does not repeat it.
- **Kept exactly:** the page's server checks (Firebase staging only, the 43-character token, signed out goes to `/sign-in?next=/join/<token>`);
  `administer` with `inspect`, then `accept` or `request` with one `requestId` per attempt (a double tap is one request); the busy state; the
  middleware rule (no referrer, no cache).
- **My requests:** the same component without a token, inside the student shell, on a plain card (not the sign-in surface, so the shell keeps
  its look): "Ask your teacher for an access link…", the profile ID ("Your teacher may ask for it."), each request with its space, course run,
  a status pill (Waiting for your teacher, Approved, Turned down) and no reason (A3-11), and Previous requests / More requests, 25 at a time.
- **Words and access:** every string under `join.*` / `access.*` in English and Arabic; the page mirrors right to left. `role="status"` for
  loading and results, `role="alert"` for failures; the focus goes to the action once the link is read, then to the result line (or the
  failure); keyboard only works; 44 px targets on a phone.

