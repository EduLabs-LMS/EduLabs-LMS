# Decisions and deferred work

- Owner chose the pre-redesign student/core base fa67875, not post-merge d96c40e.
- Owner approved removing legacy teacher-facing presentation from this branch.
- Backend/API/security/schema/contracts and student functionality are preserved.
- Reliability logic is ported separately; no friend-design ancestry is imported.
- Firebase identity + Supabase/PostgreSQL/RLS is the NEW LMS. Clerk fallback remains
  buildable for student/legacy routes. Old teacher UI compatibility is intentionally
  retired here; do not claim full teacher-UI backward compatibility.
- Organizations are managed/provisioned by trusted EduLabs staff, not end-user signup.
- One teacher organization can have multiple programs/stages in one dashboard.
- Enrollment is offering-specific; publication alone does not grant access.
- No changes to the established enrollment-end policy, role grants or RLS.
- Jitsi backend tokens/privacy/attendance and DRM are deferred.
- PR #19 remains separate. Do not merge, retarget, cherry-pick or import it. Later
  email work must be reviewed and ported on its own without friend UI ancestry.
- Assistant permission expansion, roster email
  disclosure and a real waitlist add-on switch require product/backend decisions.
- Existing teacher API operations remain callable only under existing authorization;
  retiring forms does not disable the backend or change data.
- No migrations, connected fixtures, provider writes, staging or production deployment
  were authorized by this preparation. Local disposable PostgreSQL is test-only.
- Platform administration is a dedicated private registry (private.platform_admins) keyed to
  the verified Firebase identity; it is not a role, membership or claim. Initial admin is
  granted only by a trusted operator SQL procedure; there is no UI/API to grant it.
- Teacher provisioning is invitation-only. Educational structure stays tenant-owned (no global
  catalog): Education System = academic_programs (+ optional examination_board), Grade Level =
  academic_stages, Subject = new academic_subjects, Course.subject_id. Creating a portal does
  not grant ownership; a verified-email-bound, single-use, hash-only invitation does.
- Demo spaces: a platform administrator may mark a provisioned teaching space as a demo and fill/clear tagged synthetic data
  (migration 20261027120000, not applied anywhere by this change). Any new teacher-facing feature that stores data must extend
  the demo seed in the same change: new seed module, bump the seed version, add its tables to the demo_seed_rows allowed list in
  a new migration, and update docs/ai/DEMO_DATA.md. scripts/demo-spaces.test.cjs enforces that the SQL, the service constant and
  the document agree.

- Helper (owner decision): the teacher Helper is a spotlight tour (dimmed page, bright target, small box with Back/Next/Skip, Escape
  closes; bottom box on phone; mirrored in Arabic). It runs automatically on a new teacher's first sign-in, starting on Home, and
  every teacher page has a quiet "?" button in its header that starts that page's tour. Settings > My account gets "Show the
  walkthrough again". Tour steps are written per page after the final screens exist, in English and Arabic, and each points at a real
  element (new screens mark their tour targets). Open, not decided: where the "seen" flag is stored; preferred per teacher in the
  database, which needs a migration and owner approval before any migration is written or applied. Stored Helper data must extend the
  demo seed or be excluded with a reason. Details: V1.md and TEACHER_UI_SPEC.md.
- Helper animation (owner decision): soft, never harsh. Dim fades in over ~250 ms in a soft dark green (not black); the spotlight glides
  between targets over ~350 ms ease-out with a rounded cut-out and a thin green outline; the page scrolls smoothly to the target before
  the step box appears; the box fades in with an 8 px slide up over ~200 ms and on a step change the text cross-fades without the box
  jumping; progress dots fill softly; the first-run welcome card fades in. No confetti, bounce, sparkle, looping or pulsing animation,
  no sudden brightness change, never auto-advance. prefers-reduced-motion: plain fades only, no movement. RTL mirrors slide
  directions. Transform and opacity only. Details: TEACHER_UI_SPEC.md.
- Calm phone rule (owner decision): phone screens follow the calm style of the phone One Group design: list rows instead of boxed
  cards, one main action, generous spacing, 48 px+ touch targets. Details: TEACHER_UI_SPEC.md.
- Take attendance is flat and saves every tap (owner decision): no Save draft, no status bar, no boxed cards; one fixed Finish attendance button; the finished view is the same screen read-only with Edit attendance (reason of 3+ characters). Saves run as a queue through the existing `attendance` command.
- Home shows no courses (owner decision): no "Your courses" block and no "Create a course" header button; courses live in Settings > Courses. The first-visit card for a teacher with no course stays. The Next session card gets Take attendance once the session has started, and finished Sessions with unsaved attendance (max 3) lead Coming up with a yellow Finish button. The Mobile-Home-Today board is not approved and not built. **Courses moved (2026-11-05):** the list is now `/teacher/courses`, a main menu item; `/teacher/settings/courses` redirects to it.
- Loading (owner decision, `claude/speed`, replaces the earlier "overlay for every slow navigation" rules): the EduLabs logo overlay plays only on the first load after sign-in, under one second (shown at once, at least 250 ms, capped at 400 ms, then a 200 ms finish and fade). The sign-in code calls `beginFirstLoad()`; a `sessionStorage` mark (`edulabs-first-load`, no user data) lets a Google-redirect page load count and is cleared once played and on sign-out. In-app navigation never shows the overlay: the app frame (sidebar, header) stays and the content area shows a skeleton of the real layout from the route's own `loading.tsx` (every teacher route has one). `usePageLoadingSignal`, `RouteLoadingSignal` and link-click detection are removed; the blocking overlay for saves and uploads (`startLoading`, 120 ms delay, 650 ms finish) is unchanged. **Replaced in part (2026-11-05):** "under one second" gave way to owner decision (c) below: the logo plays to its full end.
- Stale-while-revalidate (`frontend/lib/swr-cache.ts`, `use-swr.ts`): memory only (never storage), scoped to the signed-in Firebase uid, emptied on sign-out or user change (mounted screens are told), never decides access (every shown copy is read again; 401/403/404 drop it and show the refusal), failures are never stored, answers read for a previous owner are never stored, copies expire after 10 minutes, and changes (`groupCall`/`groupSave`/`adminCall` non-reads) drop the affected copies. The attendance sheet never uses it. Server side nothing is cached across requests: the Firebase token check (revocation included) runs once per request, memoised per request and credential (`server/request-scope.ts`).
- The teacher logo is one link to Home and uses the brand font (owner decision): mark, wordmark and the Learning Platform line are a single link with an aria-label, a 44px+ target and a focus ring; the wordmark is no longer hard-coded Times New Roman (student shell: same font, no link). The Next session card has no All sessions button and Home has no Homework card until the Homework build (it returns then). Demo seed version 3 adds five notifications for the teacher (draft migration 20261031120000, not applied).
- Create a Group picks the course's current run out of sight, and a course with none gets one (owner instruction, which settles the teacher self-service part of the earlier open item for this one case). Current means active and not ended; with several, the latest start, then the lowest id, so it is always the same one. `POST /api/study-groups/course-run` (new route with the same gates, because the Groups endpoint files are pinned to the baseline) calls `public.course_run(course)` (fix track 1; it replaced the direct insert, which was revoked): one run per course under a course lock. Space owners and admins and course owners and instructors may; others get 403 (`supabase/tests/group-course-run.sql`, including Firebase sign-in). The app sets the id and does not read the row back in that statement, because the read rule cannot see a row its own statement is adding. Date, capacity and enrollment settings of a run still have no teacher screen.
- Students are added to a Group only from people who already have access to the course, through the existing `add` and `remove` on `group_command`. A student in another Group of the course is refused and the message says so; moving them waits for transfer. Removing ends the membership and keeps history and course access. No second enrollment path.
- The owner accepted that a teacher's first Group quietly creates the course's active run (the `course-run` route from `claude/groups-create-edit`). That settles the earlier open item for this case; run dates, capacity and enrollment settings still have no teacher screen.
- Student entry model (owner decision): one join link per course, and the teacher approves each request. Approval is the teacher's payment gate. A space-wide link where the student picks education system, grade and course is deferred until after V1. A personal invitation for one named student is not offered: the existing flow needs that student's profile id, and no existing read lets a teacher look up a person outside their own courses without exposing other people's data.
- Students screen reads are derived, not new: the list merges the per-course roster pages, the Group column comes from the Groups overview plus each shown course's Group members, and the student page finds the row by scanning roster pages of the course given in `?course=`. A dedicated read would be cheaper at scale and is a later optimisation; no migration was needed.
- No personal invitation (`kind invite`) in V1: it needs the student's profile id, and there is no existing way to look a person up without exposing others' data. Join links are `kind request` only. Enrolling a student directly (`enroll`) is not used: approval is the one way in.
- Share on an invite link uses only the browser's native share sheet. A WhatsApp address (`wa.me/?text=...`) would put the secret in a URL the app navigates to, so it is not offered. The link secret is made with `crypto.getRandomValues`, shown once and kept nowhere (not in storage, logs or addresses); the middleware sends `Referrer-Policy: no-referrer` and `Cache-Control: private, no-store` for the Students pages.
- Inviting to a course that has no run yet creates the run through the `course-run` route, which extends the owner's decision that a first Group quietly creates the active run to a first join link. Flagged for owner confirmation.
- Demo Clear removes what the teacher's own use of the Students screen leaves in a demo space (join links, demo students' requests, audit rows) and refuses, naming it, when a real person created or is the subject of any of it. These tables are not append-only; the platform audit row records the removed counts (draft migration `20261104120000`, not applied).
- Invite links are for published courses only (found on staging: a link to a draft course made the student's page fail). The teacher screen offers only published courses and refuses a draft before calling the API. The database does NOT refuse `link` for an unpublished course (`student_administration('link')` checks only that the caller manages the offering); only `inspect`, `request` and `accept` refuse. Not changed in this task; recorded for the owner.
- The student `/join` failure text is one human sentence that does not say which reason applied ("This link isn't working. It may have expired or been turned off, or the course isn't open yet. Ask your teacher for a new link."), English and Arabic, for the refusals 400, 403 and 404. Outages and rate limits keep their own message.
- `private.group_view` section `summary` was O(all attendance rows in the database) and called `can_manage_group` per row three times; staging cancelled it every time the student Home loaded. Draft migration `20261105120000` resolves the managed groups once and reads only the caller's own rows and the rows of those groups' sessions, and limits the homework count to offerings the caller is enrolled in. Same signature, grants and results (proved by `supabase/tests/group-summary-performance.sql`). Timings: EXPLAIN (ANALYZE) on a local PostgreSQL 17 with 20,400+ attendance rows in six extra spaces: student 246,056 ms before, 4.2 ms after; teacher 231,080 ms before, 32.6 ms after; the answers were equal (`group-summary-performance-benchmark.sql`). The 8.7 s measured on the dev database had only 112 rows; the cost grows with the number of attendance rows in the whole database.
- New SQL must resolve the caller with `private.current_app_user_id()`, never `auth.uid()`. `auth.uid()` casts the token subject to uuid; a Firebase subject is not a UUID, so it raises 22P02 for every Firebase user (found in review of the draft `20261105120000` migration before it was applied; fixed there). Tests for SQL that depends on the caller must also run under a Firebase-style identity (`supabase/tests/group-summary-performance.sql` and `group-course-run.sql` do).
- A teaching space has a real name, chosen where it is created (platform admin form, required, same text rules as other names) and renamed by the platform admin or by its owner only. Every dev space was "Pending teacher portal". `organizations_update` also lets an admin write, so the owner-only rename is a database function (`rename_my_teaching_space`, active owner of an active space, else 403), reached through the new `PATCH /api/teacher/space`; `POST /api/teacher/organizations` is a closed stub and was not reused. Draft migration `20261105130000`, not applied. Names are not unique. A teacher never sees the word "organization"; the create-course space picker is hidden with one space.
- The course page is `/teacher/settings/courses/<id>` and reuses `PATCH /api/teacher/courses/<id>` (a call to `public.course_update` since fix track 1) and `GET /api/teacher/academics?kind=classification`; no new endpoint. Publish/Unpublish asks first and sends the `updated_at` it read. `course_update` enforces who may change the status (course owner or instructor, space owner or admin) and has no minimum-content rule, so the page adds none. Chapters and lessons are not part of V1 yet.

## Owner decisions from two external UX reviews (2026-11-05)

Only the attendance-trust items are implemented on `claude/attendance-trust`; the rest are recorded here and in V1.md as checklist items.

- **Logo overlay (owner decision):** the EduLabs logo overlay shows only on the first load after sign-in, for under one second. In-app navigation keeps the app frame and shows skeletons instead. Real page and data speed must be fixed too (a separate next track); a skeleton is not a cure for a slow page. This replaces the earlier "the logo-grow loading screen is the only page transition" decision. **Replaced in part (2026-11-05):** see owner decision (c) under "Design foundation": it plays to its full end instead of under one second. **Widened again (owner feedback on the New look, below):** every fresh opening of the site as well.
- **Navigation (owner decision):** Courses becomes a main menu item; a header bell opens notifications; Settings lives inside the main shell; the phone gets bottom tabs Home / Groups / Students / More. This replaces the earlier "Home shows no courses; courses live in Settings > Courses" and "Courses and Settings are not menu items" decisions. Not built yet. **Built on `claude/design-v2-foundation`** (see "Design foundation").
- **Deferred until after V1 (owner decision):** parents' phone numbers, WhatsApp messages to parents, and fee tracking.
- **Home after attendance (`claude/speed` fixes):** on Home's live-class card, a FINALIZED attendance sheet shows "Attendance taken" (تم تسجيل الحضور) with an "Edit attendance" link instead of "Take attendance"; a draft (even with marks) or a reopened sheet keeps "Take attendance" and continues. A finished class leaves the "attendance not saved" rows as soon as it is finalized. After attendance is saved, finished or reopened the attendance screen calls `router.refresh()` (finish/reopen at once, saves grouped) so no cached or prefetched Home, Groups or Group page shows the old state; the stale-while-revalidate copies of Groups are dropped by the same actions.
- **First-load overlay survives the sign-in remount (`claude/speed` fixes):** the app tree is keyed on the signed-in user (`FirebaseBridge`), so signing in mounts everything again, `LoadingProvider` included, in the middle of the sign-in handler. The first-load mark is therefore announced on `window` (`edulabs:first-load`) and whichever provider is mounted starts the overlay; do not rely on a callback captured from an earlier provider.
- **Live class buttons (owner decision):** during a live class, "Take attendance" is the primary (dark) button on Home and "Open this Group" is the secondary one. This replaces the earlier order.
- **Attendance trust (owner decision, built on `claude/attendance-trust`):** "Mark the rest present" changes only students still not marked and never overwrites a mark. Saving is visible (Saving / Saved / Couldn't save, Retry), retries by itself with backoff, and every way of leaving the page while a save is pending is guarded. A page load always shows what the server holds. Students are listed alphabetically (Arabic-aware) like the Group's Students tab.

## Design foundation, Classic and New (owner decisions, 2026-11-05, branch `claude/design-v2-foundation`)

- **(a) Two looks.** "Classic" (today's original EduLabs style) and "New" (the approved Teacher UI v2 boards in `docs/design/teacher-ui-v2/`) coexist behind a per-person switch. **Changed (owner decision, below):** both looks stay permanently and the switch is a lasting personal preference, not a comparison.
- **(b) The switch changes only the visual layer.** The structure changes (the frame, Courses in the menu, Settings in the main shell, the rebuilt Home) apply to both looks. A browser test compares tags, data attributes and words between the looks.
- **(c) First load.** On the first load after sign-in the EduLabs logo animation plays to its full end, then the page shows. This replaces "under one second". It never plays on in-app navigation. Reduced motion shows the still logo for a moment. A page that takes more than 5 seconds after the animation does not hold the logo: the frame and a skeleton take over. **Widened (owner feedback, below):** the logo now also plays on every fresh opening of the site, on any route. After sign-in it stays as written here.
- **How the switch works:** Settings > Language and appearance > Design. A plain cookie `edulabs_design` holds only the word `classic` or `new`, per browser, with no user data. It stays after sign-out, and it is not a security setting: nothing about access reads it. The root layout reads it on the server and writes `data-design` on `<html>`, so there is no flash. Anything other than those two words is Classic, which is also the default.
- **Tokens:** `frontend/styles/design-tokens.css`, two sets chosen by `data-design`, each with light and dark. The Classic set is the snapshot of today's values, with each token's source named beside it. Fonts are declared on `body` because next/font declares its variables there.
- **Existing screens are bridged, not rebuilt.** Only Home and the frame use the new components. In New, the other teacher screens get the look from `frontend/styles/design-bridge.css`. Every rule there starts with `html[data-design="new"]:has([data-teacher-shell])`, so it can never reach a student page or the Classic look. Rebuilding those screens is later work and needs owner approval per screen.
- **Students are untouched.** Only staff get `TeacherFrame`, so a student keeps the student frame in either look. A staff member who can open a teacher page but has no staff organization in the navigation read sees the student frame there (an edge case, kept as it was).
- **Home tile "attendance this month" is left out.** No existing read gives a monthly figure, and the owner's rule is to leave a tile out rather than invent a number. It needs a new read, and owner approval, to come back.
- **The progress ring reads `groupService().view(group, session)`,** only for a session that has already started. That read runs `private.snapshot_group_roster`, the same idempotent snapshot the attendance page takes when it opens, so opening Home during a live class can create the roster snapshot slightly earlier than opening attendance would. No marks are written. If the read fails or is refused, the ring is left out and the rest of Home stays.
- **"N sessions today" is left out when uncertain:** it shows only when the list of upcoming sessions is complete for today.
- **Course page URL is unchanged:** `/teacher/settings/courses/<id>`, with its existing allowlist entry. It belongs to Courses in the menu and has no Settings sub-navigation.
- **Both looks stay,** so nothing is planned for removal (owner decision, below). A bridged screen leaves `design-bridge.css` when it is rebuilt with the design components.

## Owner feedback on the New look (owner decisions, 2026-11-05, branch `claude/design-v2-foundation`)

The owner tested New on staging. These replace the matching parts of "Design foundation" above.

- **New is an evolution of Classic, not a different product.** New takes Classic's personality and keeps its own calm surfaces, thin borders, icons, status pills and layouts.
  - Carried from Classic: the lime-filled rounded active pill; the offset edge down and to the right on the active item and the primary button, in deep green `#2B6416` where Classic has black; lime primary buttons that press onto that edge; the phone tab's lime pill; Classic's exact radii (controls 16, fields 12, cards 24, hero 24, menu items 16, badges 12); the Caprasimo wordmark at Classic's 24 px.
  - Not carried: black outlines and hard black shadows on cards and controls (the owner keeps New's thin borders and calm surfaces); Classic's hover lift (the owner asked that hover lightens); the black primary button on Home (lime, as the owner asked); an offset edge on secondary buttons and cards (only the active item and the primary keep it, so they stand out, and secondary buttons keep a 2 px neutral bottom edge); black underlined links, Classic's slate text and larger menu text (New's calm type and colours stay); the black shadow of the tree in the frame (New has no hard black shadow, and `public/edulabs-logo.svg` has none).
- **The logo has no box, anywhere.** The boards' green square was a placeholder. The sidebar and phone header use the real tree mark and wordmark at their natural shape, with nothing behind them. **Sign-in:** the green panel behind the logo is gone in both looks, and the tree is its own lime with its usual black offset. The opening logo and sign-in keep that offset because they are shared with Classic and drawn the same in both looks.
- **Homework, Exams and Reports are visible with a "Soon" tag (Arabic "قريبًا"), in both looks.** This replaces "hidden until built". They are in the desktop sidebar and the phone's More sheet: `aria-disabled`, not links, not focusable, tooltip "Coming soon". Each becomes a real link when it is built (move it from `teacherNavSoon` to `teacherNav`, `shared/teacher-home.ts`). V1 still requires none to be left (V1.md).
- **Motion, New only.** Classic is unchanged, and reduced motion turns all of it off. 120 to 250 ms, ease-out, on transform and opacity: button hover and press, the sliding menu pill and tab underline, cards and rows rising with a 30 ms stagger on a page's first render only (`main[data-enter]` exists for that moment, so a data refresh cannot animate), the ring and numbers on first show, dialogs and phone sheets, skeleton shimmer, a short toast. Exceptions, each because the owner asked for the effect itself: the pressed button's edge shrinks (box-shadow), the ring draws (stroke-dasharray), the numbers count up (text), and the shimmer repeats for as long as a skeleton shows, the only thing that loops.
  - Numbers count up behind the opening logo and on in-app navigation. After a same-tab reload they do not: the server has already painted them, and counting from zero would show them twice.
  - The toast is an addition to the screen's own confirmation and is hidden from screen readers. It fires for renaming a space, a new invite link, answering a join request, finishing attendance and publishing or unpublishing a course. Screens that navigate away with no message of their own (creating a Group) get none, and neither does "Approved, but not added", which still asks for something.
- **The EduLabs logo plays on every fresh opening of the site, on any route:** the first full page load in a browser tab. Not on in-app navigation and not on a reload in the same tab. Still after sign-in, as before.
  - A small constant script in the root layout's `<head>` decides before anything paints and sets `data-first-open`. `sessionStorage` holds `edulabs-opened = 1` and no personal data. The logo is in the server's markup, shown only by that attribute, outside the part of the tree keyed on the user, so restoring a session cannot restart it.
  - It cannot block: the stylesheet lifts it after about 6 seconds even if the app's JavaScript never arrives (1.5 seconds with reduced motion, which shows the still logo). With storage blocked or JavaScript off it is skipped, never repeated.
  - **This replaces the older landing splash** (`intro-splash.tsx`, on `/` only, replayed on every reload, with the "Empowering Modern Education" tagline and tap to skip): two opening animations would run over each other. The tagline and tap to skip went with it.
  - **Not covered: a teacher's public website (`/t/<slug>`).** It is its own document with a strict `default-src 'none'` policy and no script, and it carries the teacher's own branding. Adding the logo would mean weakening that policy, so it was left alone. Opening EduLabs after it in the same tab still counts as a fresh opening.
  - A duplicated tab, and a tab opened by a link from an EduLabs tab that keeps its opener, inherit session storage from the browser, so they do not play it.
- **Countdown on Home's Coming up rows and on the next-session hero when nothing is live, in both looks:** "in 2 d 5 h", "in 3 h 20 min", "in 25 min", "starting now"; Arabic "بعد يومين و5 ساعات" with real plural forms. Minutes round up, so it reaches "starting now" exactly at the start. It updates once a minute with tabular figures. It reads the server's time: the page's `now` plus what has passed on the device, so a wrong device clock changes nothing. The words are in `shared/home-countdown.ts`, not the locale files, because Arabic's dual forms hold no number and the locale tests require the same placeholders in both languages.

## Owner feedback after testing New (owner decisions, 2026-11-06, branch `claude/design-v2-foundation`)

- **Both looks stay permanently.** The Classic / New switch in Settings > Language and appearance is a lasting personal preference, not a temporary test. Nothing is deleted. **Every screen must work in both looks from now on,** in light and dark, and a new screen is not done until it does.
- **Footer credits:** "Made by: Mohamed Tamer Mohamed & Mohamed Ahmed Yehia", in that order. The second name is a little greyer (`--d-credit-2`, New's meta colour; Classic has no lighter meta, so it gets the same grey), both AA. The names are one left-to-right run, so the order holds in Arabic. The footer is shared, so students see the same credits.
- **Footer text for teachers:** "Need help? Contact EduLabs support", linking to `/support`, which the middleware already allows. `Footer` takes `audience="teacher"` from the teacher frame only; students keep their text. The two Soon items stay as they are. A phone has no such line: it has the one-line credits, and Help is in More.
- **The menu changes in place.** The new active pill fades and scales in very slightly (120 ms, from 0.97) where it is and the old one fades out; nothing travels. Reduced motion and Classic change at once.
  - In New with motion on, the pill is a `::before` layer, because an element's own background cannot fade out on its own with transform and opacity. Everywhere else it stays on the item itself.
  - **The phone's bottom tabs changed the same way,** because they are the same idea. The owner named the sidebar; this is our reading of "no travelling indicator".
  - **The Settings tab underline still slides.** The owner asked for that separately and did not retract it. To be judged on staging.
- **The logo stands out at 3:1 or more on what is behind it, everywhere it appears,** in both looks and themes: deep green `#2B6416` on light, light green `#7ED957` on dark. One mark from the same paths, its colour from `--d-logo-tree`; only the colour changed. This reaches every place the mark is drawn, **student shell included**, because it is one component and the owner asked for every place. The black offset on the opening logo and sign-in stays. It cannot be seen on a dark background, which is fine: it is decoration.
- **No native checkboxes, radios or selects in the teacher area or the shared settings, notifications and support screens.** `frontend/components/design/controls.tsx` has `Switch` (role="switch"), `ChoiceGroup` and `SegmentedControl` (role="radio", arrow keys, one tab stop) and `Select` (the ARIA select-only combobox, on the Radix Popover we already have, so no new dependency).
  - Disabled is `aria-disabled` and not the attribute: a switch that turns busy during a save keeps the keyboard's place, and a person can reach a disabled one and hear why it is off.
  - Notifications: per-event In-app and Push are switches named with the event ("Your exam results are available: In-app"). "Enable" and "Disable browser push" are one switch with its status line. It starts from what the browser has (`getRegistration` and `getSubscription`, which ask for no permission). The `push`, `preference` and `action` handlers are unchanged, byte for byte: `scripts/settings.test.cjs` guards them.
  - **Students see these controls too.** Notifications and the language and appearance forms are one screen each for students and teachers, and the owner named the shared screens. Only the two forms in `frontend/features/personalization` changed for this, and only their controls; the guard in `scripts/teacher-settings-groups.test.cjs` now allows exactly those two files.
  - **The owner named checkboxes, radios and selects. Left alone:** the browser's own date and time pickers (`type="date"` and `type="time"` on the Group form and the session form) and file pickers. They are styled fields with a native popup, and a custom date and time picker is a project of its own. Outside the scope: the student homework and exam questions, the student's academic selection, the public teacher site's filter, the platform admin screens and the teacher invitation page, which uses the platform admin's design system.
- **The finished attendance sheet.** Desktop: "Edit attendance" is a secondary action in the page header, with "Editing asks for a short reason" beside it and as its tooltip; there is no bar at the bottom. Phone: a floating bar with one full-width button and safe-area padding. In both looks, because the switch changes only the visual layer. From 768 px up counts as desktop, where the sidebar appears. The reason form still opens at the end of the list.
  - The white band came from the New bridge: its `.bg-white` rule is stronger than `lg:bg-transparent`, so the unfinished sheet had the band on a desktop too. That is fixed as well. The unfinished sheet otherwise stays as it was: below 1024 px it keeps its fixed bar.

## Every teacher screen on the component system (2026-11-06, branch `claude/design-v2-foundation`)

This section replaces older lines where they disagree: "Only Home and the frame use the new components", "Classic is the default", 48 px targets, 16 px minimum text and "no boxed cards".

- **Every teacher screen uses `frontend/components/design` and the `--d-*` tokens, in both looks:** Groups, Group page, Attendance, Students, Invite, Student page, Courses, course page, Create and Edit Group, every Settings section, Notifications. The old button and card constants in `teacher-home/parts.tsx` are gone. `design-bridge.css` stays for anything still inside the shell that has not moved.
- **Default look: New (owner decision).** A browser with no valid cookie gets New; a chosen Classic stays Classic. **A cookie cannot tell a new teacher from an existing one who never chose,** so existing teachers without the cookie also get New.
- **New belongs to the teacher app.** The New token blocks need `[data-teacher-shell]` on the page, as the bridge already did, so a student's or a signed-out page keeps the Classic values even with the new default. This relies on the frame being in the server's HTML, which the layout does.
- **Shared screens:** Language, Appearance and Notifications read `useTeacherSurface()`, set by the teacher frame. Inside it they draw with the design components; elsewhere they draw exactly as before. It changes the drawing, never what anyone may do. Notifications keeps its handlers in `notifications-view.tsx`.
- **Targets are 44 px, minimum text 12 px, per the boards.** The older 48 px and 16 px rules are replaced.
- **Field edges have their own token, `--d-field-edge`,** at 3:1 against the page (WCAG 1.4.11). The boards' lighter `--d-field-line` measured 1.6 to 2.7:1 in New, so it stays only on buttons and the attention card. This is a deliberate departure from the boards' value.
- **The attendance sheet is one card, per the board,** replacing "no boxed cards" for that screen.
- **A course title is the only name shown for a run.** It comes from `offerings` of `/api/student-administration`. Two runs of one course therefore read the same.
- **Attendance figures on lists are derived from the history read:** up to 20 pages per Group, a dash beyond that, on failure, or with nothing marked. There is no per-session marked count in the sessions read, so "8 of 14 marked" and "Continue" are not shown. There is no "Low attendance" pill, because no rule defines one.
- **Invite students is its own page,** `/teacher/students/invite`, an exact middleware entry. The link token follows the same rules as before: shown once, never logged or stored, never in an address. The old `?invite=` address redirects.
- **Reschedule uses the existing `session` command;** the client refuses a past time and the database refuses a started or saved session.
- **Finish and Reopen, Suspend and Reactivate, Publish and Unpublish keep their inline question** rather than a dialog: trust behaviour stays as it was. Removing a student from a Group sits behind the row's menu and asks in a dialog.
- **The logo's black offset shadow is drawn in the light theme only on the opening logo and the sign-in page.** Other logos are unchanged.

## Sign-in on the components; the teacher website switched off (2026-11-06, branch `claude/design-followups`)

- **The sign-in and sign-up form uses the design components in both looks** (`Field`, `Button`, the `d-auth` card classes). Behaviour, messages and the wording of every control are unchanged; `scripts/sign-in-browser.cjs` and `scripts/firebase-auth.test.cjs` keep them.
- **The sign-in page is opted into the look by its own marker, `data-auth-surface`.** The token blocks in `design-tokens.css` now apply to a teacher page *or* a page carrying that marker. The marker is on the form only, so every other signed-out page and every student page still reads Classic values. The sign-in page is shared by students and teachers and cannot tell them apart before sign-in, so **a browser whose look is New (the default) sees the sign-in page in New even when it belongs to a student**; after sign-in a student's pages are Classic again. The bridge (`design-bridge.css`) stays teacher-only.
- **The sign-in action is ink on lime in every set** (`--d-accent` with `--d-on-accent`), also in Classic, where the shared primary is black. Measured 11.97:1 in Classic and 8.16:1 in New, light and dark.
- **The copy on the sign-in page is English only, as before.** The page mirrors in Arabic (right-to-left) but its strings and error messages are not translated; translating them is a separate task because the messages are part of the auth behaviour.
- **`/teacher/website` is not reachable by teachers until the website feature exists.** Its page file is deleted, its allowlist entry is out of `middleware.ts` and out of `shared/website-routes.ts` (an unlisted page goes to `/unavailable`). `scripts/teacher-website-gate.test.cjs` runs the real middleware to keep it so, and `scripts/teacher-foundation.test.cjs` pins that this is the only change to the baseline route list. `/api/teacher/website` (authorized in the database, no screen calls it) and the public `/t/<slug>` pages are unchanged.

## Homework and course content (owner decisions, 2026-11-06, branch `claude/course-content`)

The approved look is in `docs/design/homework-content/` (12 boards and `canvas.json`). Build with the existing design components, in both looks; do not copy board markup. These are decisions only: Homework is not built by recording them.

- **File system (from the 2026-10-24 handoff):** teachers see Course > Chapter > Lesson. Homework belongs to exactly one Lesson. Exams belong to the course (later).
- **Homework is a list of questions:** Multiple choice (auto-graded; answer texts are optional, so a question from the book is letters only; see "Homework move" below) and Essay (a text box, plus ONE photo per question, max 5 MB, if the teacher allows photos; a per-homework switch).
- **Every homework has a deadline.** "Allow after the deadline": a student who has not handed in can still hand in; it is stored and shown as "Missed the deadline". It covers a first hand-in only.
- **Solutions open** right after the student hands in, OR after the deadline (per homework). After the deadline, solutions show only to students who handed in. With tries on, solutions open after the student's last try or at the deadline, whichever comes first. Unused tries end at the deadline.
- **Tries:** one time / try again, fix mistakes (right answers stay, only wrong ones reopen) / try again, from zero; with a number of tries. The latest try counts; every try stays in history.
- **Locking and versions:** once a student finishes, that submission is locked. Once any student has started, editing the homework makes a new version (existing behaviour).
- **Student photos are never edited or drawn on** (the annotation feature is not used in the UI). Students can review their answers and photos after the homework closes, until the teacher deletes the images to free storage.
- **Assistants can correct AND release;** both become per-assistant permissions, on by default (no assistants screen yet; the switches come with it). Server-enforced.
- **The whole course gets the homework** (no per-Group homework in V1).
- **The Homework tab is a portal:** stats (essays to correct, corrected, handed in, on time), a To correct list, Open / Closed / Drafts, and "New homework". New homework is a 4-step wizard like the platform admin's provision form (Details, Questions, Rules, Solutions, then Review), one question on screen at a time. Correcting shows one student at a time with Save and next.
- **The student side is not in scope for now;** it must keep working.

## Course content screen: one route (2026-11-06, branch `claude/course-content`)

The Content section reads and writes through one new route, `/api/teacher/courses/<id>/content`, which dispatches to `edit_course_structure` and the existing `edit_learning_content`. It does not use the existing `/api/learning/<id>/edit` route for `create_lesson` and the reorders, because that route drops the database's detail: an archived course could not be told from a stale version. The route runs the same origin, sign-in and `editableTeacherCourse` checks as the Course page; the database authorizes again. Reads call only `course_structure`, which decides by itself, so assistants can read. Middleware allows exactly this path and nothing beside it.

A 42501 whose message is "Module unavailable", "Lesson unavailable" or "Content unavailable" means the row is gone since the teacher read it, so the screen says it changed elsewhere and offers Reload. "Course unavailable" and any other 42501 are refusals.

## Course content tree: audit and draft migration (2026-11-06, branch `claude/course-content`)

Audit of the Firebase/Supabase path for chapters (`course_modules`) and lessons. The legacy Clerk routes `app/api/courses/[courseId]/chapters/*` were not used. Draft migration `20261106130000_course_content_tree.sql`, **not applied anywhere**, then updated in place with the owner's four answers below. The Content section on the Course page is **not built**: the owner reviews and applies the migration on dev first.

- **Existing and kept:** `edit_learning_content` (through `POST /api/learning/<course>/edit`, Firebase only, exact origin) for `create_lesson`, `reorder_modules` and `reorder_lessons`. It locks the course root, checks `can_edit_course` and each row's `updated_at`, and works under a Firebase identity. Its text is not changed; the new triggers on the two tables apply to what it writes.
- **Missing or unsafe, now in the draft as `edit_course_structure`:**
  - `delete_lesson` and `delete_chapter`. The RPC had no delete. A direct delete under RLS has no lock and no version check, and a chapter delete would also remove a lesson added a moment ago in another tab, so a chapter delete must list every lesson the teacher was shown.
  - `move_lesson`. `lessons.module_id` was immutable.
  - `rename_lesson` and `rename_chapter`. `edit_lesson` also writes the status and description and refuses a published lesson with no published part; the old demo seed made exactly those lessons. `edit_module` wipes the description unless it is sent.
  - `create_chapter`. `create_module` stored type `Module` and number 1, so a student would read "Module 1" on every chapter. Both now get the right label from the trigger below.
- **New read, `course_structure`:** chapters and lessons in order, with homework counts (a homework counts once, by its newest version) and each lesson's delete blockers. Course staff who cannot edit may read it and get `canEdit: false`. It is needed because the board shows Delete off with its reason before a click, and a course editor may have no right to read the student work behind that reason. It gives facts and counts, no student or homework content.
- **An old rule changes:** "parent links never move" no longer holds for a lesson inside its course. A new trigger refuses leaving the course, even for the database owner, and there is still no client column grant on `module_id`. The lesson id, homework, progress and parts are untouched, and a move sends no notification.
- **Refused deletes:** SQLSTATE 23503 with the detail `{"reasons":[...],"lessonIds":[...],"contentBlocks":n,"covers":n,"parts":n,"homework":n}`, so the screen words the reason in English and Arabic. Reasons: `student_work`, `homework`, `student_progress`, `parts`, `content`, `in_use` (any other restrict reference). Nothing is hidden and nothing can be forced.
- **Draft state:** lessons have draft/published; chapters have none. The screen will show only a small Draft pill. **A lesson added here stays a draft, and students cannot see it, until the lesson editor exists:** publishing needs a published part, and parts have no screen. (Superseded 2026-11-10: a lesson needs no part to be published; see "A lesson is never tethered to one of its components".)

**The owner's answers (2026-11-06).** They replace the open questions that were here.

1. **A lesson may move between chapters of its course.** It may never leave the course: the trigger stays. Homework, progress, parts and every other reference stay attached to the lesson, unchanged, and it is refused for the same reasons in its new chapter.
2. **A lesson with blocks or a cover still refuses delete, and the refusal says in plain words what is inside.** The database gives the numbers in the refusal and in `course_structure` (`contentBlocks`, `hasCover`, `parts`, `homework`), before any click. The words arrive with the screen. For the screen, with the count in the plural each language needs (`chapter` replaces `lesson` for a chapter refusal):

   | Inside | English | Arabic |
   |---|---|---|
   | 1 item | This lesson has 1 content item. | في هذا الدرس عنصر محتوى واحد. |
   | 2 items | This lesson has 2 content items. | في هذا الدرس عنصرا محتوى. |
   | 3 to 10 items | This lesson has 3 content items. | في هذا الدرس 3 عناصر محتوى. |
   | 11 or more items | This lesson has 11 content items. | في هذا الدرس 11 عنصرًا. |
   | A cover | This lesson has a cover. | في هذا الدرس صورة غلاف. |
   | 2 items and a cover | This lesson has 2 content items and a cover. | في هذا الدرس عنصرا محتوى وصورة غلاف. |

   The owner's copy change (2026-11-06): teachers read "content item", never "content block". The Arabic count forms are the owner's: عنصر محتوى واحد / عنصرا محتوى / 3 عناصر محتوى (3 to 10) / 11 عنصرًا (11 and up), and صورة غلاف stays. These forms are nominative, so the sentence is "في هذا الدرس …", not "يحتوي هذا الدرس على …", which would need another case. Inside the database the field is still `contentBlocks`; it is not shown to anyone.

3. **Chapters are type Chapter, and the stored number always equals the position** (1, 2, 3…), so students and teachers read the same "Chapter N". This replaces the 2B rule that a number is chosen freely and stays independent of the order.
   - A trigger sets the type and number on every write to `course_modules`, so it covers the new function, the old `edit_learning_content` and the demo fill. Two table checks and `not null` say the same.
   - `edit_module` and `edit_module_details` still accept a type and a number and now ignore them. `edit_module_details` still saves the title, summary and description. The tests that asserted a custom number or type were changed for this reason.
   - Deleting a chapter closes the gap in the same transaction. Moving or deleting a lesson changes no chapter.
   - The old 1 to 99 limit is gone; the 500-chapter limit stays.
   - Existing rows are rewritten once in the migration, including archived courses.
   - **What a teacher will notice:** deleting or reordering a chapter changes the version of the chapters whose number changed, so another tab editing one of those is told to reload. That is right, because the number it shows is out of date. The screen must take the new versions from a fresh read after these writes.
4. **A published lesson no student has started may be deleted,** after the screen's confirmation. Nothing in the database looks at a lesson's status. Its old notification simply stops linking anywhere.
5. **On an archived course every structure change is refused in the database:** create, rename, reorder, move and delete of a chapter or lesson.
   - A trigger on both tables refuses it, on every path and for every caller, the database owner too: PT409 (HTTP 409), detail `{"reasons":["archived"]}`. A tab that has not heard about it reloads and shows the read-only page.
   - `course_structure` returns `archived: true` and `canEdit: false`, and still all the content.
   - Deleting the whole course still works.
   - **Not structure, so not refused by this rule:** a lesson's description and draft or published state, parts, blocks and covers. The screen shows them read-only there; the database does not refuse them.

**Our call, beyond the four answers:** the client grants `insert` and `delete` on `course_modules`, `update(position)` on `course_modules` and `delete` on `lessons` are revoked. Otherwise a crafted request could leave a gap in the numbers or delete a lesson the function refuses. The app has never used them. The other direct grants stay.

## Homework rules in the database: audit and draft migration (2026-11-09, branch `claude/homework-db`)

Database only: no teacher screen, no route, no server change. The draft migration `20261109120000_homework_teacher_rules.sql`
is **not applied anywhere**. The audit is `docs/ai/HOMEWORK_DB_AUDIT.md`. It applies the owner's rules in "Homework and course
content" above to the existing homework backend and keeps every existing contract.

- **Existing homework becomes `legacy`** (the default of the new `workflow` column; nothing is back-filled, no row is
  rewritten). Legacy homework keeps today's behaviour exactly: no deadline, no limit on tries, the teacher's resubmit request,
  solutions after the student's own hand-in, up to 4 files per essay, annotations. Inventing a deadline for old homework would
  lock students out; changing when solutions open would expose or hide answers students already had.
- **New homework is `questions`:** `save_homework(null, ...)` creates `PLATFORM_QUESTIONS` homework; FILE_UPLOAD is refused for
  it and stays in the database for legacy rows. The rules travel in a `rules` object (`deadline`, `lateAllowed`, `tries`,
  `maxTries`, `solutionsOpen`, `photosAllowed`); a partial object changes only what it names. A legacy row refuses `rules`.
- **Deadline:** a draft may have none; publishing needs one ("Set a deadline before publishing"). A deadline in the past is
  accepted (the screen warns). It must carry an explicit offset or `Z`: the screen converts Cairo time, the database never
  guesses a zone. A hand-in exactly at the deadline is on time. Late hand-in covers the first hand-in only and stores
  `missed_deadline`.
- **Refusals the screens show:** `Deadline passed` and `No tries left`, both PT409 with the detail
  `{"reason":"deadline_passed"|"no_tries_left"}`; `Homework is still open` (PT409, `still_open`) for Delete images; `File too
  large` (PT413) above 5 MB; `Photo answers are off for this homework`, `A right answer from your last try cannot change` and
  `Student images are never edited` (23514).
- **Tries** are a new action `retry` (two tabs asking at once get the same try). One time = 1 try; fix mistakes and from zero
  take 2 to 10 (fix mistakes defaults to 2). Fix mistakes keeps a choice answer that matches the key, and an essay only when it
  has full marks in a released correction; kept answers cannot change and their marks are copied at hand-in. A finished try is
  locked (as before). The resubmit request is refused for questions homework and kept for legacy.
- **Solutions:** "after hand-in" opens them after the student's own hand-in, and with tries only after the last try or at the
  deadline, whichever is first. "After the deadline" opens them at the deadline, only for students who handed in (a late
  student sees them right after handing in). Tries never open them early in that mode. The same rule guards solution files in
  Storage.
- **Assistant rights:** `private.homework_assistant_permissions` (per assistant per course); `can_correct` and `can_release`
  are on when there is no row. Only an owner, admin or course instructor sets them (`set_homework_assistant`, stale check
  PT409), and only for offering staff who are not instructors. No screen yet.
- **Delete images** (`homework_delete_images`): managers only (owner, admin, course or offering instructor), after the deadline
  only, never legacy homework (it has no deadline), never exams (it takes a homework id). It marks the ready photos of handed-in
  tries `deleted`, keeps every mark, score and correction, writes an `images_deleted` audit row and returns `deletedFiles`,
  `bytesFreed` and the paths. **SQL never deletes a stored file:** the server removes the objects at the returned paths (not
  built). Draft photos are left alone. `homework_storage_usage` gives the space owner the bytes and files per space and per
  homework.
- **Teacher reads, one call per view:** `homework_portal(course or null, tab, page)` (week stats, To correct, Open / Closed /
  Drafts with bytes for closed homework, 25 per page) and `homework_queue(homework, tab, page)` (To correct / Done / Missing,
  50 per page, with try number and late flag). The scope comes from the caller's memberships, never from authorizing each
  homework of the database. A course editor who is not support staff sees the homework but no student numbers (null). A
  version is listed when it is the newest of its family or has handed-in work.
- **The week** runs Saturday 00:00 to Friday, Cairo time. "On time" is over first tries handed in this week; "handed in this
  week" counts every try.
- **Demo seed version 5** adds homework (`docs/ai/DEMO_DATA.md`, "Demo homework"). Photos are upload rows with no stored file.
  Clear now removes demo homework and homework a teacher added, and refuses while a real person's try or a stored file is there.
- **Old assertions changed, each because the rules changed:** three SQL suites and the old race script created homework with
  `save_homework(null, ...)` as FILE_UPLOAD or without a deadline (now a legacy row, or a deadline); `homework.sql` asserted
  that an assistant cannot release (the right is now turned off first); the demo suites expected seed version 4, no homework,
  and the old row counts. Each baseline change is pinned in `scripts/teacher-foundation.test.cjs`.

**Questions for the owner** (answered below, "The owner's answers to the nine homework questions"):
1. May a teacher extend the deadline after students have started? Today the definition freezes once work exists (a new
   version), and the deadline is part of it.
2. Bulk release (all corrected tries at once)? Not built; release is per try.
3. Is a Saturday-to-Friday week right for the stats?
4. Should a course editor who is not support staff see the student numbers on the board? Today: no.
5. Should assistants be able to Delete images? Today: managers only.
6. The existing homework route (strict schema) cannot send `rules`, so it can create a draft but not publish new homework. The
   new teacher route is a later track.
7. Freeing the bytes needs a server step that deletes the objects at the returned paths.
8. The server maps every PT409 to "Homework changed. Reload before saving." and drops the database message. Showing "Deadline
   passed" and "No tries left" needs that mapping extended (a baseline file the teacher-foundation test protects).
9. The student screen has no "try again" button, and the server's action list has no `retry`.

### The owner's answers to the nine homework questions (2026-11-09)

The draft migration `20261109120000_homework_teacher_rules.sql` was amended in place (still **not applied anywhere**).

1. **Change the deadline after students started: yes.** A new lifecycle action `reschedule`
   (`homework_lifecycle(id, 'reschedule', revision, {"deadline": ..., "lateAllowed": ...})`) changes only the deadline and/or
   late hand-in of new (`questions`) homework, with no new version, even after work started. Changing questions, marks, tries,
   solutions or photos still freezes and clones. It needs the authoring right, the revision the screen read (stale: PT409),
   a deadline with an explicit offset or `Z`, and takes the same homework lock as authoring. Legacy homework is refused
   (23514). It is audited (`rescheduled`, before and after). A stored `missed_deadline` is history and is never recomputed.
   - **The invariant** (a student who could already see the solutions never gets another try or hand-in) is stored in
     `private.homework_solutions_seen` (homework, student, when, the deadline then). Under the homework lock and before the
     deadline moves, the reschedule records every student with a hand-in whose solutions are open under the current rules.
     A recorded student keeps the solutions (their visibility, Storage included, is "the rules say open, or recorded"), and
     is refused `No tries left` (PT409, `no_tries_left`) in start, retry, save, submit and the photo upload intent;
     `get_homework` gives them `triesLeft` 0, `canStart`/`canRetry` false and `triesEnded` true.
   - **Solutions never open early because of a reschedule:** the new deadline must be in the future (23514), so moving it
     never makes it passed. Students who are not recorded follow the rules with the new deadline: a student with no hand-in
     may start or hand in the first time on time. Records only accumulate; Clear removes them with the demo homework.
   - `homework_portal` and `homework_queue` read the deadline column, so they use the new deadline.
2. **Bulk release: yes.** `homework_release_many(homework, [{submissionId, revision}])`: 1 to 500 items, no duplicates, one
   homework, all or nothing. Every item needs the release right and passes the checks of a single release (a handed-in try of
   this homework, the correction finished) and must not be released yet; re-releasing an edited correction stays single, with
   its reason. Released as `approved`. Any stale revision (PT409, `stale`) or failed check (23514 `unfinished` /
   `already_released`, 42501 for another homework's try) refuses the whole call. Tries and then corrections are locked in
   submission id order, the order single grade and release use, so it cannot deadlock or half-apply. One `release` audit row
   per try (reason `bulk release`). Returns `{released, items: [{submissionId, revision}]}`. `homework_queue` gains
   `readyToRelease` (count) and `releasable` (at most 500 `{submissionId, revision}`, by id) for "Release 12 grades".
3. **The Saturday-to-Friday week (Cairo):** yes, as built.
4. **Course editors who are not support staff:** keep null student numbers, as built.
5. **Delete images:** stays managers only, as built.
6. **The old route cannot publish new homework:** fine; the screens track adds the new teacher route.
7. **The server step that removes the files at the returned paths:** yes, in the screens track.
8. **Student error mapping for "Deadline passed" / "No tries left":** yes, in the screens track.
9. **Student "Try again":** yes, in the screens track: a plain button plus the `retry` action on the existing student
   homework screen, no redesign.

No old assertion changed in this amendment. `homework-rules.sql` now also checks the new private table's RLS and grants and
the new helper's revoke; the shape test lists `homework_release_many`; `database.types.ts` gains two additive lines.

## A lesson is never tethered to one of its components (owner's rule, 2026-11-10, branch `claude/lesson-publish`)

The owner, in their words: **"A lesson should never be tethered to one of its components."** Some teachers don't want videos, some
don't want homework, some don't want exams. A lesson can be published with no parts, no videos, no content items, no cover and no
homework. Draft migration `20261110120000_lesson_publish.sql`, **not applied anywhere**. Database only; no screen or route changed.

- **Audit.** The rule lived in one place: `edit_learning_content`, action `edit_lesson` ("Publish a part first", 23514), first in
  `20261013141230` and copied into `20261018091735` and `20261018092002`. No trigger, table check or policy asked for a part. The
  part-level rule (a part needs a video, notes, a resource or a content item before it is published) stays.
- **Removed:** that one line. `edit_learning_content` is otherwise byte-for-byte the `20261018092002` version, and `edit_lesson`
  still writes the title, description and status (the scripts test both facts).
- **New actions** `publish_lesson` and `unpublish_lesson` in `edit_course_structure`: `can_edit_course`, the course-root lock, the
  `updated_at` the teacher read (stale: PT409), an archived course refused (PT409, `{"reasons":["archived"]}`), no options, no new
  version and no copy. Asking for the state a lesson is already in writes nothing. `course_structure` already returns the status.
- **Unpublish keeps everything:** tries, answers, corrections, marks, files and audit rows stay exactly as they were; students stop
  seeing the lesson and its homework (homework visibility already requires a published lesson) until it is published again, when
  they see their work as before. Student work never blocks an unpublish.
- **The direct grant `update(status)` on `lessons` is revoked** (owner's answer 2), so a client publishes or unpublishes only
  through the functions. Nothing relied on it: no app code updates `lessons` directly (a script test scans `app`, `server`,
  `frontend` and `shared`), the demo functions and every other writer are security definer functions, and the SQL suites that set a
  status directly do it as the database owner. `title`, `position`, `description` and `estimated_duration_seconds` keep their
  grants.
- **Notifications:** publishing a lesson with no part still sends "lesson published"; its link is empty (no error) until a part is
  published, and then the same notification links to that part. No second notification is sent.
- **Demo seed:** unchanged (owner's answer 3). The demo gets a published lesson with homework and no parts in the screens track,
  once the student lesson page exists.
- **Old assertions changed, both because of the owner's rule:** `course-content-tree.sql` asserted that `edit_lesson` refuses a
  published lesson with no part (it now keeps it published), and used `publish_lesson` as its example of an unknown action (now
  `archive_lesson`). Six script tests that list the migrations after theirs gained the new file, as every migration before it did.
- This replaces "publishing needs a published part" in "Course content tree" above (the "Draft state" point).

**The owner's answers (2026-11-10).** 1: build the database change now; the student lesson page addressed by the lesson id comes in
the next run, the Homework screens track, as a plain page in the existing student styles. 2: revoke the direct status grant.
3: no demo seed change in this run.

**What the student lesson page needs (for the Homework screens track).** No new database read is needed:
- **Today:** every student lesson page is addressed by a part (`/courses/<course>/chapters/<partId>?offering=<offering>`,
  `SecureLessonPage`). A published lesson with no parts shows as a **Locked** card with no link (`v2Chapters`: `href: null`,
  `status: 'Locked'`, `partsCount: 0`; `lesson-card.tsx` and `student-home.tsx` show Locked when there are no parts), Continue
  Learning and previous/next skip it, and its homework is unreachable because `HomeworkAssignments` is rendered only on a part page.
- **Reads it can use as they are:** `learningService(courseId).offering(offeringId)` (active, unexpired enrollment in an active
  offering of a published course); `tree()` (lessons, parts, content items, all through RLS: `can_view_lesson` = staff, or a
  published lesson of a course the student may view); the lesson's cover through `lessonThumbnails`; the homework list through
  the existing `POST /api/homework/new/list` with `segmentId: null`, which returns every homework of the lesson the student may
  see (RLS `homework_visible`, which needs a published homework, an active offering, a published course and a published lesson);
  `get_homework` and `homework_work` for opening and handing in, unchanged.
- **Visibility to keep:** a draft lesson, a draft course, an inactive offering or an ended enrollment shows "unavailable", as the
  part page does. Unpublishing hides the lesson and its homework, never the student's stored work.
- **Links to change:** the Locked card (and the Home lesson list) should link to the new page when the lesson has no published
  part, and Continue Learning keeps linking to parts. A lesson that has parts keeps today's part page.

## Teacher Homework screens, part 1 (2026-11-10, branch `claude/homework-ui`)

- **Routes.** `GET /api/teacher/homework` (homework_portal), `GET /api/teacher/homework/<id>` (get_homework, staff only), `POST
  /api/teacher/homework/<id|new>/save` (save_homework), `POST .../<id>/lifecycle` (publish, unpublish, clone, reschedule) and `POST
  .../<id>/delete-images`. Each checks Firebase staging, the origin (reads: Sec-Fetch-Site same-origin, and an Origin when sent),
  JSON content type, a streamed body cap (600 000 bytes for save, 4 096 otherwise) and a strict zod schema; the user is always the
  signed-in one; revisions are whole numbers passed through unchanged; deadlines are ISO 8601 with an offset. Writes run a server
  pre-check (`editableTeacherCourse`) and then the database function, which authorizes again. Refusals: 42501 and PGRST116 are 403;
  23514, 22P02 and 23505 are 400 with a named reason when the message has one; 23503 is 409 `in_use`; PT409 is 409 with its detail
  reason (`still_open`, `deadline_passed`, `no_tries_left`), `started` for "Work has started", otherwise `changed`; PT413 is 413.
  The old `/api/homework/*` routes stay for the upload flow and the student side.
- **Delete images, how the files go.** `homework_delete_images` (managers of that homework, after its deadline) marks the student
  photos `deleted` in `private.homework_uploads` and returns their paths; grades, marks, notes and answers are untouched. The server
  then removes the objects from the `lms-homework` bucket through the Storage API with the same signed-in (RLS-bound) client, in
  chunks of 100, which the storage policy allows only for a `deleted` submission photo and a manager of that homework. Only paths
  under `<homework id>/` without `..` are sent. SQL never deletes an object. If the removal fails or is cut short, the reply says
  `storage: 'retry'`, the rows stay `deleted` (students and teachers already see the photos as deleted), and
  `private.expired_homework_uploads` keeps listing them; `node scripts/lms-storage-maintenance.cjs` (operator-only, dry run by
  default, `--apply` to act) now also removes `deleted` homework files that are still in Storage. There is no automatic retry in
  the app: one would need a queue or a scheduled job, which is a new migration or a provider change.
- **Course runs.** Homework belongs to a run (offering). The wizard's Course list shows each course once, or "course · run" when a
  course has several runs; course and lesson are fixed after the first save (save_homework refuses a change).
- **Row actions read first.** The page read has no revision, so Publish, Unpublish, Change deadline and Edit read the homework and
  send the revision they got.
- **Started homework.** Saving makes a new version through the existing clone; a new date for everyone is Change deadline, which
  makes no version. On the clone, question and option ids are taken from the copy by position.
- **Pending owner questions.** An in-app retry for image removal (needs a migration); whether to show Preview as student; whether
  rows should show question count and marks (the page read does not return them).

## Homework move, answer letters and model answer pictures (2026-11-12, branch `claude/homework-move`)

Draft migration `20261112120000_homework_move.sql`, **not applied anywhere** (one migration for all of it).

- **A homework moves until a student starts.** `save_homework` may change a homework's lesson and/or course (offering) only when no
  submission of any status exists AND it is the only row of its family. Otherwise PT409 with `{"reason":"started"}` or
  `{"reason":"versioned"}`. The caller must edit both courses (`can_edit_course` on the target, `homework_staff` author on the
  source); the route checks both too, before the write. Both offerings are locked FOR SHARE in id order, then the homework FOR UPDATE,
  so a student's start (homework FOR SHARE) and a move are serialised. The integrity trigger allows course/offering/lesson to change
  only under the same two conditions and still checks that the lesson belongs to the course. Each move writes a `moved` audit row
  with course, offering and lesson before and after.
- **What else is keyed by course (checked):** `homework_assistant_permissions` is per course and is read through the homework's
  current course, so a moved homework follows the new course's assistant rules; the `homework_assignments_course_status` index
  follows the row; Storage paths are keyed by homework id, not course; notifications exist only for `homework_released`, which needs
  submissions (so never for a movable homework); demo Clear selects homework by the space's current courses and the seed ledger by
  space, so a moved homework is cleared by whichever space now holds it; course structure counts, the group summary and lesson delete
  blockers are computed live. Nothing needed rewriting.
- **A move stays inside one teaching space** (owner's answer, 2026-11-12): a course in another space (organization) is refused with
  PT409 `{"reason":"other_space"}` even when the caller edits both: by `save_homework`, by the integrity trigger for every writer,
  and by the save route before the write. The wizard offers a saved homework only the courses of its own space.
- **Choice questions:** no textbook switch. A choice starts with four blank answers A to D; question text and answer texts are
  optional; 2 to 8 answers. The teacher taps every right answer: one is `single_choice`, more than one `multiple_choice` (derived;
  no type control). Students are told "Choose the right answer" or "Choose every right answer". The database's textbook rule is
  dropped; 2 to 8 options, no duplicate keys and at least one right answer to publish stay.
- **Letters** run A to H (never numbers); Arabic: أ ب ج د هـ و ز ح, on the teacher's screen and on the student's (owner's answer).
- **Model answer picture:** one per question in `private.homework_keys.model_image_id` (an image, uploaded through the existing flow
  with purpose `solution`, the question-picture limit). Students see it only when the solutions open for them
  (`homework_unlocked`, so also after `solutions_seen`), in `get_homework`, `homework_upload get` and Storage
  (`homework_upload_visible`). It is copied on clone. Offered on every question (owner's answer): beside an essay's model answer and beside a choice
  question's explanation.
- **"Photo answers for essays"** moved to the Rules step under "How students answer"; off switches photo essays to text, with a
  one-line note.
- **Off menu items** show their reason inside the item, small and muted: "Move up (already first)", `aria-disabled` kept, on the
  question menu and the Content section (desktop menu and phone sheet).
- **Rows** on the Homework page show "N questions · M marks" from `homework_portal` (`questionCount`, `totalMarks`, computed for the
  listed rows only).
- **Demo data:** not extended for model pictures (owner confirmed): demo data never writes Storage, so a model picture row would point
  at no file.

Old assertions changed: `homework-rules.sql` ("a textbook question has exactly the letters A to D" became "a question with three
blank answers saves", and the following revisions moved up by one); `teacher-homework.test.cjs` (the textbook and one-or-several
tests became the tap-to-mark, derived-type, letters and lock tests; a contract case with three blank answers became nine answers
and one answer; letter(5) is F, not 6); `teacher-homework-sql.cjs` (no `setTextbook`); `teacher-course-content-browser.cjs` (the
desktop Move up is `aria-disabled` with its reason inside, not Radix `data-disabled`; the sheet reads "Move down (already last)");
the migration-order tests (the new file is the newest).

## Correcting homework, the Home card and the student lesson page (2026-11-12, branch `claude/homework-correct`)

Draft migration `20261113120000_homework_correct_demo.sql`, **not applied anywhere**: demo seed version 6 only (DEMO_DATA.md).

- **No new database read.** `homework_queue` (lists, counts, `readyToRelease`, `releasable` with revisions), `get_homework` with one
  submission (keys for staff, the try, `canGrade`, `canRelease`) and `homework_portal` (the Home card) are enough. Writes are the
  existing `homework_work` grade/release and `homework_release_many`.
- **How a release notifies (audited).** Neither route sends anything. The row trigger `notification_homework` on
  `private.homework_corrections` (`private.notification_business_event`) emits `homework_released` to the student when
  `released_at` is set, keyed `homework:<submission>:<released_at>`. A single release and "Release N grades" both set `released_at`
  on each try, so both notify identically: one notice per released try, never a push delivery from SQL. A grade withdrawn and
  released again notifies again (new `released_at`). `supabase/tests/homework-correct.sql` proves it. Nothing needed changing.
- **A released grade changes only with a reason** (three characters or more), which the database writes to the audit; saving
  withdraws the release until it is released again. The screen says so before saving.
- **Stale is not a failure.** PT409 on a save keeps what the teacher typed; Reload reads the new revision and keeps the typing.
- **Bulk release is all or nothing**, the queue's list sent unchanged: `{"reason":"stale"}` (changed elsewhere), `already_released`,
  `unfinished` and a denial are explained and nothing is released.
- **Student refusals carry their reason.** The owner approved extending the protected baseline for this: `homeworkChecked` keeps the
  reason the database names (`deadline_passed`, `no_tries_left`) or the message it raises (`stale`, `submitted`, `unavailable`),
  the work route returns it with the English text and accepts `retry`, and the screen says it in the student's language. The
  three baseline edits are pinned pair by pair in `scripts/teacher-foundation.test.cjs`.
- **The lesson page** (`/courses/<course>/lessons/<lesson>?offering=<group>`) runs the part page's checks (signed in, published course,
  active group, active unexpired enrollment, published lesson in the student's own tree). With a published part it opens that part
  (the one Continue Learning would); without one it shows the lesson and its homework. Continue Learning still links parts only.

## Exams in the database (2026-11-13, branch `claude/exams-db`)

Draft migration `20261114120000_exams.sql`, **not applied anywhere**. Database only: no screen, no route except closing the legacy
builder, no demo seed. Plan and details: `EXAMS_DB_AUDIT.md` (section f). The owner's answers:

1. Number questions exist for exams only; homework gets them later.
2. The legacy builder's save and clone are closed in the database (execute revoked on `save_exam_definition`,
   `save_exam_definition_v2`, `clone_exam_schedule`) and on `/api/secure-exams` (`save-definition`, `clone` removed from the route,
   the middleware and the browser allow-list). The legacy runner still reads.
3. A Group whose linked session is cancelled holds answer review and auto-release until the teacher picks a new session; teacher
   reads flag it (`held`).
4. A Group created after publishing is linked automatically by the same rule, source `auto`.
5. A started try keeps its deadline; a Group's window that opened keeps its times (stored when its session moves).
6. One shared correct/release pair per assistant per course (homework's rights table).
7. Paper: optional "held on" date; marks in 0.5 steps from 0 to the maximum; Absent is separate from 0.
8. Fix mistakes keeps the first try's order; essays reopen with the first answer, editable.
9. Auto-release and notices are written at the next action after the last close (since fix track 3: after the exam is over, item 10).
10. Manual release per student once their own window has closed; answer review waits for the last window. **Amended (owner, 2026-11-17 and
    2026-11-28; fix track 3):** a try started before the close keeps its full time, so "the last window" became "the exam is over": the last
    window close has passed and no try is in progress. Manual release also waits until no one in the student's Group is still writing, and the
    review follows Protect answers ("Full-time rule and Protect answers" below). The deadline at start is start + limit (no limit: the close),
    no longer `least(close, start + limit)`, and the wizard no longer caps the limit at the shortest window.
11. Answer review only for students with a handed-in try.
12. Authoring (save, publish, windows) uses course edit rights (`can_edit_course`).
13. Demo Clear removes teacher-added exams in demo spaces and refuses, removing nothing, while a real person's exam work or a
    stored exam file is there.

Also decided while building: a released online mark changes only with a reason and stays released (homework withdraws the release);
paper results can be released any time after publishing; the release notice has no link until the student screen exists; exam
pictures are shared by the versions of one exam family.

### Amendment (owner's answers on `9f1169c`, 2026-11-13; same draft migration, amended in place, not applied)

1. Window freezing never depends on a later read. A Group created in a run with published, unclosed per-Group exams is linked when
   it is created (same rule, source `auto`), by a trigger at the commit that created it (so the Group command's sessions exist); a
   Group whose first session comes later is linked at that session's commit. When a session's times change or it is cancelled after
   it opened, every exam window linked to it keeps the times it had before the change (including a link not stored yet, which is
   stored frozen). Windows not yet opened keep following the session.
2. The teacher list (`exam_portal`) carries live counts per Group for open exams: started / total and the time left in the window on
   the server clock, plus the students in no Group. Same scope rule, no per-row authorization.
3. Archived exams stay visible to their students for released results (confirmed).

## Exams part 2: drafts, the student side, the Home card (2026-11-14, branch `claude/exams-student`)

Draft migration `20261115120000_exams_drafts_and_demo_v7.sql`, **not applied anywhere**.

1. **A draft never loses a question.** `exam_save` on a draft keeps unfinished questions (a choice with 0 to 8 options or no right answer,
   a number with no value). Invalid indexes, a repeated right answer and options on a number are still refused. A published exam keeps the
   strict rules. `exam_check` (Publish) lists the unfinished questions (1-based positions) and raises 23514 with
   `{"reason":"unfinished_questions","questions":[...]}`. The browser always sends every question; nothing is left out on autosave.
2. **The student screens decide nothing.** `/api/exams*` call `exam_student_list`, `exam_get`, `exam_work`, `exam_upload` as the signed-in
   student (no user id sent, no service role). A staff view of `exam_get` is refused on the student route (404). The order of a try's
   questions and choices is the stored one and is never reordered on the client. The clock is the server's: the countdown is read from the
   try's deadline with an offset from the server time, and at zero the server's auto-submit wins (the screen reads it back, it never
   submits for the student). A lost connection keeps the answer on screen, retries the save every few seconds and holds a hand-in back
   until everything is saved.
3. **Second try** is offered only inside the student's own window, by the exam's rule (`fix_mistakes` keeps right choices, `from_zero`),
   once. **Answer review** (right answers, model answers, the marker's note) appears only when the database says review is open.
4. **Release notices** for `exam_released` now link to `/exams/<exam id>` for new exam results (`notification_link`).
5. **Home "Live now"** reads `exam_portal` (open tab) as the Exams page does: one row per Group whose window is open with that Group's
   started / total and the time left; hidden when nothing is open; no new per-row authorization.
6. **Demo seed v7** adds five Physics exams (open now, closed with essays waiting, corrected-not-released, upcoming per Group, paper with
   marks and one Absent) tracked in `demo_seed_rows`; Clear still removes teacher-added work only through the existing refusal rules.

## Password reset (2026-11-14, branch `claude/password-reset`; migration `20261116120000` not applied)

1. **Own pages, not Firebase's.** `/forgot-password` asks for an email; `/reset-password?oobCode=...` verifies the code (`verifyPasswordResetCode`), shows the
   email, takes the new password twice (12+ characters, strength hint) and calls `confirmPasswordReset`. Expired, used, invalid, disabled and offline
   states each have their own screen; expired/used/invalid offer "Send a new link". The code is removed from the address bar after use.
2. **No enumeration.** The route answers 202 with the same body before any account lookup; the lookup, link and email run after the reply
   (`after()`), so timing does not tell either. Bad body is 400, a limit 429, an unconfigured mailer 503, each the same for every address.
3. **Link minted on the server** with `generatePasswordResetLink`; only its `oobCode` is kept and the email links to our own page. Only accounts with the
   password provider that are not disabled are sent a link (a Google-only account would otherwise gain a password and link by email).
4. **Rate limits (owner's question 2).** In-memory fixed windows per process, hashed keys, bounded: email 3 per 15 minutes, IP 20, shared bucket 200 when
   no trusted IP header is configured (`PASSWORD_RESET_CLIENT_IP_HEADER`, last entry). No new table or provider. On several instances the limit is per
   instance; moving it to the database is a follow-up if the owner wants it.
5. **Email** through the existing Brevo setup (`BREVO_API_KEY`, `AUTH_EMAIL_FROM`, tag `edulabs-password-reset`): table layout, inline styles, VML button for
   Outlook, a dark-mode query, a phone query, the link also as text, a text part, English, Arabic (RTL) or both when no language is known. The logo is
   `public/email/edulabs-mark.png`. Nothing logs an address, code or link: only a fixed event name.
6. **Other sessions.** A password change makes Firebase invalidate refresh tokens, and the app verifies every session cookie with the revocation check, so other
   devices are asked to sign in again. No server-side revocation call was added; not verified against a live provider.
7. **Demo seed 8** (same migration): Group 2 sessions no longer land at 12:00 AM Cairo (a `timestamptz` variable held a Cairo wall time), and a
   `homework_released` notice for a lesson with no published part links to the student lesson page by lesson id.

### Amendment after the owner's real reset test (2026-11-14, same branch, no migration)

8. **Logo at one public path.** The email logo is `/email-assets/edulabs-logo.png` (2x PNG, 80x94 shown at 40x47, alt "EduLabs"), absolute URL from
   `canonicalAppOrigin()`. The path has an extension, so `middleware.ts` (matcher) never runs for it: no sign-in. Cache-Control is public, one day.
   Nothing else lives under `/email-assets` (a test pins the directory). Staging sits behind Cloudflare Access, so the owner must add a bypass for exactly
   that path; otherwise Gmail's image proxy cannot fetch it.
9. **Language markup.** Each language part is wrapped in `lang`/`dir`; `<html lang>` is the main language (English when both are sent).
10. **Google-only accounts** now get a short designed email ("You sign in to EduLabs with Google. Use Continue with Google on the sign-in page; there's no
    password to reset.", a button to `/sign-in`, en/ar/both) instead of nothing. No link or secret is in it. The requester's reply is unchanged (the same 202,
    sent before any lookup), so there is still no enumeration. Disabled Google accounts and other providers (Apple) still get nothing.
11. **esbuild** is a pinned devDependency (0.28.2); the 14 harnesses that took `LMS_ESBUILD_RUNTIME` fall back to `./node_modules`.

## Reports, spread into existing pages (2026-11-14, branch `claude/reports`; draft migration `20261117120000`, not applied)

1. **There is no Reports page and no menu item.** Numbers sit where the teacher already looks: Groups list, Group page, Students list, Student page, Course page. `teacherNavSoon` is empty: no "Soon" item is left in the menu.
2. **Read-only database.** Five private security-definer functions (`search_path ''`, caller from `private.current_app_user_id()`) with public invoker wrappers granted to `authenticated`. Owners, instructors and a run's assistants read Group, student and attention reports; a course editor may also read course Results. One query per screen. Details: `docs/ai/REPORTS_AUDIT.md`.
3. **Time zone and range.** Every day and month is Africa/Cairo, and the picker says so. The default range everywhere is **Last 4 weeks** (owner decision, `20261118120000`): the last 28 Cairo days, rolling (today and the 27 days before it, to the start of tomorrow). The Groups list and the Students "Needs attention" filter always use it (labelled "Last 4 weeks"); the pickers on the Group Report tab, the Student page and Course Results offer Last 4 weeks (default), then the months (current first), then Whole course. Why: on the 1st of a month the "this month" views were empty and flagged everyone after one session.
4. **Counting rules.** Attendance = present of sessions with saved attendance. Homework = handed in of given (missing counts against; "Waiting for marks" is not counted). Exams = marks of maximum for marked exams; absent shows as Absent. The Group of a homework or exam is the student's Group at its deadline or exam time; no Group counts under "No Group".
5. **Needs attention (fixed for V1).** Missed 2 or more sessions in the range (replaces "attendance under 75%": most Groups meet once a week, so one missed session never flags), or 2+ homework missing, or exams under 50%, or absent from an exam. The reason still reads "Missed N sessions". Reasons are plain words, worst first. Teacher-editable thresholds come after V1.
6. **Rules added on review (same draft migration):** `not_marked` attendance is neither present nor absent (left out of both counts). Homework is "given" only when students can see it: the same rule as `private.homework_enrolled` (homework published, its lesson published, its segment published if any, the course published). Open homework (not handed in, deadline ahead or none) is not counted in the percentage or in "missing" and shows as "Open"; "given" means handed in or deadline passed. A student in no Group can take a per-Group online exam (between the earliest opening and the last closing), so a no-show counts as Absent after the last close; a per-Group result with no final attempt, or whose attempt names a Group with no window, stays in the numbers.
6b. **No Pace line.** Homework belongs to the course run, not a Group, so a Pace line showed the same value for every Group. It returns as "Pace per Group" with the deferred item below.
7. **Plan & usage lives in Settings, after V1.**
8. **Deferred (after V1):** the teacher marks which lesson a session covered (own decisions first), and with it "Pace per Group"; teacher-editable thresholds; per-question statistics.

## Live classes on self-hosted Jitsi (2026-11-14, branch `claude/online-class`; draft migration `20261119120000_live_class.sql`, not applied)

1. **Which Sessions are an EduLabs class.** No new column and no Group setting: an **online Session with no link** is an EduLabs class; an online Session with a link is "Own link" and works as before. This is the owner's rule (existing online Groups with a link stay Own link, those without become EduLabs class, a new online Group is an EduLabs class unless the teacher pastes a link) with nothing to migrate: a Session already copies its Group's link, so `group_command` and `group_view` are unchanged. Create/Edit Group says so under the link field.
2. **Off unless configured.** `server/services/live-class-provider.ts` is the only file that knows Jitsi. It needs `LIVE_CLASS_PROVIDER=jitsi`, an https `LIVE_CLASS_URL` (a host name, no path or port), `LIVE_CLASS_APP_ID` and a `LIVE_CLASS_SECRET` of 64+ characters, server side only. With any missing or malformed: the routes answer 404, `/class/<id>` is not found, `<html data-live-class>` is not rendered, and every Start/Join button stays hidden. Own link works the same either way.
3. **The window and who.** The database decides (`private.live_class_open`): the Group's staff (`can_manage_group`: owner, instructor, the Group's assistants) and its current students (`can_view_group`) only, from 15 minutes before the start to 30 minutes after the end, never for a cancelled Session or an archived Group. Anyone else gets "Session unavailable" with no hint the Session exists. A student gets no room until staff pressed **Start class**; the page waits and asks again every 10 seconds.
4. **Start class.** The first start creates a random 64-hex room for that Session, sends "Your class has started" once to the Group's students (new type `class_started`, its own In-app and Push switches), and writes `live_class_start` to the Group audit. Later starts and every open only return the room.
5. **The token.** HS256 signed on the server with the shared secret: `aud` and `iss` = the app id, `sub` = the meeting host, `room` = that Session's room, `nbf` = now - 30 s, `exp` = the class's closing time but at most 3 hours ahead, `context.user` = `{ name, moderator }`. No e-mail, no account id. `moderator` only for staff. The browser gets the token inside the meeting options only for state "open"; replies are `no-store` with no referrer.
6. **Buttons.** Students: microphone, camera, chat, raise hand, participants, tile view, full screen, settings, hang up (the server's `TOOLBAR_BUTTONS`); they start muted with the camera off. (Tile view removed 2026-11-28: "The EduLabs class works well" below.) Staff add screen sharing and recording. **No whiteboard for anyone** (item 14). What Jitsi enforces and what is display only: `docs/ai/ONLINE_CLASS_AUDIT.md`, section 7.
7. **Attendance (owner's answer 3).** Opening a class records a join row (who, first and last time, how often) and **never writes attendance**. The teacher's own Take attendance screen shows "Joined online" and, once per visit on a sheet that has started and is not finished or cancelled, saves the joined students who are still "not marked" as Present through the existing save queue, as the teacher. A mark (or a tap made meanwhile) is never changed; the sheet is never finished by it. A join row means "a token was issued", not proof the student stayed connected.
8. **Notices.** EduLabs class Sessions now also get the existing "starts soon" reminder and the per-Session notices (added, moved, cancelled, restored); both link to `/class/<session>`. The Group-level "joining details" notice still needs a link (nothing to join before the class starts), so EduLabs Groups do not get it. Reminders are sent even when the server is not configured; the link then says live classes are not available.
9. **Demo data** is seed version 9 (module `live_class`, DEMO_DATA.md): the rule "extend the demo seed in the same change" holds.
10. **`/api/livekit` and `/channel` are removed** (owner's answer 5, commit `972bbdb`).
11. **Who may show the meeting (owner, 2026-11-14).** The meeting page answers `Content-Security-Policy: frame-ancestors` with a LIST of exact EduLabs origins (`CSP_HEADER` in `infra/jitsi/jitsi.env.example`): `https://staging.edulabs-eg.com` now; production is appended later with runbook step 16. `./jitsi.sh check` refuses any other shape (no wildcard, path, port or `http`).
12. **Open in a new tab.** Under the meeting (and with Retry when the meeting script fails), the class page offers the same meeting as a plain address built by the provider: `https://<meet host>/<room>#jwt=<this visit's token>&config.…` with the same settings (the token in the fragment, never sent to a server; item 15). Opening it closes the meeting on the page (nobody is in the class twice) and offers "Open it here instead" (a fresh open). The token in that address is the same short-lived one (at most 3 hours, one room); it is visible in that tab's address and history.
13. **Phone.** The meeting fills the screen between the sticky header and the teacher frame's bottom tabs, and the page scrolls it into place when it appears, so the meeting's own controls are never under the tabs. "Join again" and "Open it here instead" wait for the fresh reply: the meeting is never re-created from the previous one first.
14. **No Jitsi whiteboard; the EduLabs Board (owner, 2026-11-14: "students must NEVER open or draw on any board").** Jitsi's whiteboard backend checks no token and Jitsi has no view-only whiteboard, so it is not run, switched off in the web config, and refused by `./jitsi.sh check`. Teachers draw on `/class/<session>/board`, an EduLabs page that answers 404 to anyone but the Group's staff (`private.live_class_joined`), keeps drawings only in that browser, and is shared into the class with Share screen like a PDF. The class page links it for staff only. Screen sharing stays hidden for students; recording stays as built (everyone notified). Details: ONLINE_CLASS_AUDIT.md, section 10. The Board keeps a fixed 16:9 page (1600 x 900 units) shown as large as the window allows, with bands around it: resizing or rotating scales the drawing and never cuts it off, and a saved picture is always 1600 x 900.
15. **The meet host keeps no token (owner, 2026-11-14).** Jitsi's web container sends `Referrer-Policy: no-referrer` on every response and keeps no access log, through `infra/jitsi/web/nginx-custom/edulabs.conf` (mounted config, survives image updates; `./jitsi.sh check` refuses anything else, `./jitsi.sh health` and runbook step 9 test it live). "Open in a new tab" carries the token in `#jwt=`, which the pinned jitsi-meet reads first. Details: ONLINE_CLASS_AUDIT.md, section 11.

## Direct table access closed (fix track 1, branch `claude/fix-01-direct-access`; migration `20261124120000`, not applied)

1. **The browser role writes nothing directly.** `authenticated` and `anon` have no INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES or TRIGGER on `courses`, `course_modules`, `course_staff`, `lessons`, `lesson_blocks`, `lesson_progress`, `media_assets`, `organization_memberships`, `organizations`, `profiles`, `enrollments`, `course_offerings`, `offering_staff`. Every write is a private security-definer function behind a public invoker wrapper. The code guard is `scripts/direct-access.test.cjs` (empty allow-list: an entry needs the owner's approval, a reason and a removal date).
2. **Course save is `public.course_update`.** Editors change text; only a course owner or instructor, or a space owner or admin, changes the status; leaving `archived` needs the space owner or admin (A2a-05, moved into this track).
3. **A run is made by `public.course_run`** under a course lock (A3-06). Date, capacity and enrollment settings of a run still have no teacher screen.
4. **Display names** are 1 to 128 characters with no control or bidirectional characters, checked by a trigger and the shared `plainName` rule (A1-04).
5. **Staff add/remove has no function yet** (A1-02 stays parked until the staff screen). Only the revoke is done, so nothing writes memberships from the browser.
6. **Eleven unused group/homework tables are unreadable** to the browser (A4-02, A5-01); the app reads them through functions.
7. **Legacy exams are locked, not deleted.** The 6 legacy tables and 24 legacy functions are revoked from every client role including `service_role`; `/api/secure-exams/*` answers 410. The exam list gate is a staff check that reads no exam table, and the Home has no Assessments section. Deleting the code and tables is Track 10.
8. **The lesson media check is in the database.** A block can only point to a ready asset the caller may use; `lms-submissions` takes no uploads.

Full list of grants, safety checks and proofs: `docs/ai/fixes/TRACK-01-direct-access.md`.

## UI quick fixes (owner's five items, 2026-11-27, branch `claude/ui-quick-fixes`; no database change)

1. **Lesson card Locked:** "Locked" means only that the card has no link (the student has no Group giving access). A published lesson with no parts says "Open lesson" and opens its lesson page (`/courses/<course>/lessons/<lesson>?offering=<group>`), on Home and the self-learning page. The rule is `getLessonCardStatus` in `frontend/features/courses/lesson-card.tsx`; `shared/v2-learning-model.ts` (a protected baseline file) still names such a lesson Locked and is not changed. The status pill is now translated (it was English in Arabic too).
2. **Student course page:** no rating (the "4/5 ★ (0 đánh giá)" was hard-coded), no "Feedback is awaiting integration" line and no Feedbacks section in Firebase staging (the older Clerk build keeps its own). "Your Groups & Offerings" became **Your Groups**: each of the student's own Groups for that course (Home and the self-learning page: all courses) with its course and next session in Cairo time, in the student's language, linking to `/group`; no Group or a failed read shows nothing. It uses the existing `group_view` reads (overview, then sessions for at most three Groups), streamed after the page. Continue Studying links to the part Continue Learning would open, and is hidden when nothing is started. The page is one centred `max-w-6xl` column, so the top lines up with the lessons. A plain-text description keeps its line breaks; an older rich-text one still renders as before.
3. **Wide screens:** the teacher content column is centred beside the menu with one width for every teacher page (`--d-content-max`, 1040 px, the same as `.d-page`); narrower forms start at its edge. Below that width (phone, tablet) nothing changes.
4. **Add a student refused:** the message is on the row whose Add was pressed (`role="alert"`, the button's `aria-describedby`). The database's own reason is named: already in another Group of this course, the Group is full, or no longer has access. This needed the groups service and route (protected baseline files) to pass on which of `group_command`'s three fixed refusals applied, as `reason` beside the unchanged 400 text; pinned pair by pair in `scripts/teacher-foundation.test.cjs`. Only a known key is sent or accepted.
5. **Course settings** on the teacher course page: name and description (only the changed fields, with the version read), and Publish / Unpublish / Archive / Restore through the existing `PATCH /api/teacher/courses/<id>` (`public.course_update`). Editors change text; the status buttons show only for the course owner or instructor or the space owner or admin; Restore (as a draft) only for the space owner or admin. Archive and Restore ask first. A change made elsewhere (PT409) says so with Reload and keeps what was typed; a refused status change names who may do it. An archived course shows no text form.

## Homework marks, answers and lesson completion (owner, 2026-11-27, branch `claude/ui-batch-2`; draft migration `20261127130000_homework_marks_immediate.sql`, not applied)

These rules **replace** the earlier homework release rules for marks and solutions (the owner's answers of 2026-11-09 on release, "solutions after the deadline", and A5-08 of 2026-11-17). Exams do not change.

- **A. Marks.** A self-marked question's mark shows right after the hand-in (on time or late); there is no release step for it. An essay's mark shows only after the teacher corrects and releases it. Mixed homework: the self-marked part shows at once, each essay says "Waiting for your teacher", and the total appears after the essay release.
  - *Release model chosen:* a try with every mark filled at hand-in (no essay) is stored corrected and **released at hand-in** (`released_at` = the hand-in time, `released_by` null = "released by the rule"). Every existing reader of `released_at` follows without a change: the student view, the teacher queue (it is Done, never To correct), Release N grades, Try again's kept answers, and the reports (`private.report_homework` counts it at once). The "marks released" notification fires only for a teacher release (`released_by` not null), so a self-marked hand-in sends none; the essay notice is kept. A mixed try stays unreleased until the essay release; the student view carries `correction.selfMarked` (score, max, per-question points of the self-marked questions) meanwhile. Already handed-in self-marked tries that were corrected but never released (the "Faraday homework 1" case) are released by the migration at their hand-in time, with an audit row.
- **B. Solutions** open once the student can no longer improve: right after the hand-in for one-try homework; with tries, when all tries are used, at the deadline, or when the student chooses "I'm done, show me the answers" (it asks first, and it ends the remaining tries: `homework_work` action `stop`, recorded in `homework_solutions_seen` with reason `stopped`; the student's own latest handed-in try at the given revision, else PT409; another student or space 42501). "After the deadline" is removed from the wizard; existing rows became `after_hand_in` (the column stays) and the table refuses `after_deadline` for every writer. Note: a late hand-in has no further try (late covers the first hand-in only), so a late student sees the answers right after handing in.
- **C. Lesson completion** has one rule everywhere (lesson card, "X / Y completed", Home progress; Continue Learning never offers a complete lesson): every published part completed AND every published homework of the lesson handed in (late counts; any version of a homework counts). A homework-only lesson is complete once handed in; a lesson with neither parts nor homework is complete once opened (`public.lesson_opened`, a definer function that writes the student's own `lesson_progress` row; the direct-access guard of Track 1 stays). `public.lesson_completion` reads it for the caller's own runs; a failed read leaves the parts-only status.
- **D. Teacher Homework page.** Every homework, open and closed, says "X of Y handed in · Z late · average" (the average covers released marks only, so self-marked marks count at once). A homework's handed-in count opens a read-only list of its students by Group: handed in / late / not handed in, mark, tries used (`public.homework_students`, support staff of the run). Self-marking homework never appears under "To correct". Closed is newest first.
- Migration SHA-256 (registry, `scripts/migrations.sha256`): `1d10ceaed3db7d1098c42f039c1bdda618b55992c6bdfd8bc475cb72eb75392f`.

## How reads are authorized: "my scope" (fix track 2a, branch `claude/fix-02a-my-scope`; draft migration `20261127140000_my_scope_content.sql`, not applied)

1. **A read policy checks a set, once per statement.** The eight read policies of `courses`, `organizations`, `profiles`, `course_modules`, `lessons`, `lesson_blocks`, `lesson_segments` and `lesson_resources` are `… in (select private.my_…())`: a security-definer set-returning function with no argument, which PostgreSQL runs once per statement (hashed SubPlan). The per-row helpers (`can_view_course`, `can_view_lesson`, `can_view_segment`, `can_view_profile`) cost seconds on a large course or platform and stay only for use inside functions. A new read policy follows the set pattern.
2. **Same meaning by construction, proven.** Each set is the old helper's rule written out from the rows that point at the caller (memberships, course staff, run staff, enrollments). The existing helpers are unchanged. `supabase/tests/my-scope.sql` (39 callers) and `scripts/my-scope-proof.cjs` (47 callers on 205 spaces) found 0 differences in rows, in the old and new server outputs and in progress-save answers.
3. **The caller is not cached.** A transaction-local cache would keep a profile suspended or a token revoked earlier in the same transaction; PostgreSQL has no per-statement key. Each my_* function resolves the caller once instead.
4. **The page context** reads the caller's spaces and courses through `public.my_scope()` (the first 101 of each by id, as the old unfiltered reads returned), then the runs by course id.
5. **The student lesson page reads one lesson.** `learningService.outline()` (ids, titles, positions, status) plus `lesson()` (the opened lesson's parts, items and one part's attachments); `tree()` is gone. No other lesson's size can make a lesson unavailable; a read past 20,000 rows says "too large", never "unpublished or expired".
6. **The progress save** checks "lesson published, or staff of the course" instead of `can_view_segment` (the same answers; the staff check runs only for a draft lesson).

Full list, numbers and the dev checklist: `docs/ai/fixes/TRACK-02a-my-scope.md`.

## "My scope" for Groups, homework, exams and enrollments (fix track 2b, branch `claude/fix-02b-my-scope`; draft migration `20261128120000_my_scope_groups_work.sql`, not applied)

1. **Same rule as 2a, wider.** The read policies of `enrollments`, `enrollment_requests`, `course_offerings`, `offering_staff` and `homework_assignments` check a once-per-statement set (or the caller's own row). `group_view`'s list sections, `homework_portal` and `exam_portal` take the caller's Groups, courses and runs as one set instead of a helper per Group, course or run. New sets are `private.caller_*`; 2a's `my_*` names stay a closed list.
2. **Single-object helpers look the caller up once.** `can_manage_group`, `can_view_group`, `homework_staff` and `homework_enrolled` answer exactly as before (same signature, volatility, grants), through `caller_offering_rights` / `caller_course_edit`, instead of nesting `can_manage_offering` → `has_org_role` → `is_active_user`.
3. **The student exam list settles only what needs it.** It calls `exam_settle` only for an exam meeting one of `exam_settle`'s own three conditions (an overdue try of the student, an auto release due, a Group window to link); for every other exam `exam_settle` did nothing. `exam_settle` and every exam rule are unchanged (owner: exams stay as they are).
4. **Proof: 0 differences.** `supabase/tests/my-scope-2b.sql` runs the old functions beside the new (the big reads rebuilt and checked by md5) for 43 callers; `scripts/my-scope-2b-proof.cjs` compares old and new databases on the large fixtures (up to 211 Groups, 2,000 students in a space, 201 courses and 401 runs for one teacher and one assistant). No cache (2a's decision).
5. **Known trade-off:** a space owner's direct lesson homework list computes the owner's whole visible-homework set (9 → 20 ms with 201 courses); a student's list went 29 → 10 ms.

Full list, numbers and the dev checklist: `docs/ai/fixes/TRACK-02b-my-scope.md`.

## Reports read only what they show (fix track 2c, branch `claude/fix-02c-reports`; draft migration `20261128130000_reports_scope.sql`, not applied)

1. **The fact functions take a scope** (Groups, one student, active students only) and return exactly the old rows that match it; the old
   signatures stay and call the new ones with no scope (one rule). `report_group`, `report_groups`, `report_student` and `report_attention` pass
   theirs; `report_course` reads homework and exams only. The per-run checks of the list reads use `my_supported_offerings()`.
2. **The Groups list asks 25 Groups per numbers read** (`GROUPS_PER_READ`, the list's page size): the first page at once, the next as their cards
   come near the screen. The route and the database still accept 1 to 100.
3. **"Whole course" is not capped.** Course Results, Whole course, of a 2,000-student run with 3 years of history still takes about 1.7 s locally
   (5.2 s before): it is the whole run by definition. Limiting it is an open product question for the owner.
4. Needs attention does not stop after 25: its `total` needs every active student's numbers.

Full list, numbers and the dev checklist: `docs/ai/fixes/TRACK-02c-reports.md`.

## Full-time rule and Protect answers (owner, 2026-11-17 and 2026-11-28; fix track 3, branch `claude/fix-03-full-time`; draft migration `20261128140000_full_time_rule.sql`, not applied)

1. **A start before the deadline or close gets the full time.** An exam try started before the student's window closes runs for its whole time
   limit, even past the close (deadline = start + limit; no limit: the close). A homework try started (created) at or before the deadline gets a
   30-minute grace: it may be saved and handed in until deadline + 30 minutes and counts on time (`private.homework_grace()`). No homework time
   limit is added. A start or a retry after the deadline or close stays refused.
2. **An exam is "over"** when the last window close has passed **and** no try is in progress (`private.exam_over_at`). Answer review,
   auto-release and its notices, the queue's "ready to release" and the closed tabs wait for it. A manual release of one student needs their own
   window closed, no try of theirs in progress, and no one in their Group still writing. A released result takes no new try.
3. **Archive, delete and unpublish are refused while the exam is not over** (a window open, or a try in progress), with the reason
   `students_writing` and the message "Students are still writing" (en, ar). The new exams have no delete action, so only archive and unpublish
   are guarded.
4. **"Protect answers from sharing"** is a per-exam setting, default ON, copied on clone, shown as a switch with a hint in the wizard.
   - ON: the review (right answers, model answers, the marker's note) opens only when the exam is over.
   - OFF: the review opens right after the student's own hand-in, but never while that student has another try in progress.
5. **Homework gets no Protect setting.** Solutions open at the deadline even while a classmate is in their grace. The only guard: never while
   the caller's own try is a draft that can still be handed in. (A6a-15's homework half is superseded.)
6. **The fix-mistakes try 2 keeps showing the kept answers** whatever the setting (overrides the A6a-13 wording).

Also decided while building: windows stay locked once opened (out of scope here); at most 40 ready photos nothing references (plus pending ones)
per student per homework and per exam (`private.upload_cap()`), the 41st refused with `too_many_uploads`; files older than a day that nothing
references are listed for cleanup (`expired_homework_uploads`, new `expired_exam_uploads`), nothing is deleted yet.

Full list, proofs, numbers and the dev checklist: `docs/ai/fixes/TRACK-03-full-time.md`.

## The EduLabs class works well (owner, 2026-11-28; live class track 1, branch `claude/fix-live-class-01`; no database change)

The owner's decisions after the first real class on staging (teacher on a PC, students on Android phones; numbers in ONLINE_CLASS_RUNBOOK.md, step 12):

1. **Students may turn their cameras on** ("it's a big thing for all teachers"). They still arrive with the camera and microphone off. Earlier
   decisions stand: students never get moderator, no Jitsi whiteboard for anyone, no lobby.
2. **First make the class work well; the EduLabs look (re-skin) comes later.** Jitsi is not restyled in this track. The later re-skin track is
   noted in the runbook (now section 17, "EduLabs' own web build"): pinned upstream + patch files + an own image, with browser tests that fail when a patch no
   longer applies. Nothing of it is built now.
3. **For students, the large video is the teacher (or what the teacher shares)**, not whoever spoke last and not themselves. Built in the class
   page with the pinned IFrame API (no Jitsi change): a student's page keeps a moderator (the Group's staff, from the token) pinned: a staff
   member sharing a screen first (their screen; the latest sharer if several), else the first staff member to arrive. The meeting cannot tell
   who pressed Start class, so "first to arrive" stands in for it. Re-chosen when staff arrive, leave, or start or stop sharing; with no staff
   in the class, nobody is pinned. Staff are never pinned. Tile view is off on the server (`config.disableTileView`, applied live and now in
   Git) and its button is gone from every list; the picture is never cropped to fill a phone (`VIDEO_LAYOUT_FIT = "nocrop"`).
4. **Planned limits on the current VPS until a load test proves otherwise:** about **30 students per class with student cameras on**, about
   **50 with only the teacher's camera**, **at most 2 classes at the same time**. Documented (runbook step 12), **not enforced in code** in this
   track. (Jitsi's own `MAX_PARTICIPANTS=40` in `jitsi.env` still refuses a 41st person; raising it is a separate change.)

Also built in this track (display only; nothing changes who may join, when, or as what):

- **Teacher browser hint:** staff on a browser that is not Chromium-based (Firefox, Safari, Chrome on iPad) see one line under the meeting:
  "For the sharpest video when you teach, use Chrome or Edge." Firefox and Safari send the camera as simulcast (three thin copies); Chromium
  sends one layered stream. Detection: `navigator.userAgentData` brands (Chromium), else "Chrome/" in the user agent. Never blocks anyone.
- **Camera blocked:** when the meeting reports the camera or microphone could not be opened (`gum.permission_denied`, or `gum.general`, which
  is how a busy device arrives), staff and students get one line on how to allow it for the site, with "Open in a new tab". The pinned release
  reports this only for the devices opened at join (the microphone always, the teacher's camera); a camera a student switches on later and the
  browser refuses is not reported by the IFrame API.
- **Weak upload (staff, camera on):** the meeting's own send-quality figure (`getConnectionStats().connectionQuality`, which with the camera on
  compares what the browser uploads with what a sharp picture needs) below 30 for about 20 seconds shows "Your internet upload is weak; ..."
  until it recovers or the camera is turned off. Students' pages never read it.
- **`./jitsi.sh health`:** every check prints one line, a failure never stops the next, a summary line, exit 1 if any failed. The focus is asked
  from inside its container (jicofo's REST listens on 127.0.0.1 there), and jicofo's health check is switched on with
  `JICOFO_ENABLE_HEALTH_CHECKS=1` (without it `/about/health` answers 404). Nothing reachable from outside the host was widened.

The IFrame API names used and where they were read: ONLINE_CLASS_AUDIT.md, section 12.

## Jitsi web build and class quality (owner, 2026-11-28; live class track 2, branch `claude/jitsi-patches-01`; no database change)

1. **Class quality: keep simulcast/SVC, give the 720p layer more bits, protect the voice** (source: the owner's chat, amendment 1 to the
   track 2 prompt; it replaces the single-stream decision of the same day). The owner asked for "the best stream quality and audio quality
   possible" and left the technical choice to the owner's chat. Single stream (`config.disableSimulcast`) was tried in a real class and
   reverted on the server: on a weak link the bridge had no smaller copy to send, so students got no video at all. It is **not used**, and
   a fast test fails if any `infra/jitsi/web/*.js` sets it to true. Instead (`infra/jitsi/web/custom-config.js`, byte-identical to the server
   file except the reworded `channelLastN` comment):
   - Opus RED: `enableOpusRed`, each voice packet sent twice where the browser supports audio/red.
   - Mono voice at 48 kbit/s (`audioQuality.opusMaxAverageBitrate`).
   - The "high" (720p) bitrate cap raised to VP8 2.5, VP9 2.0 and AV1 1.8 Mbit/s. Every other tier stays lib-jitsi-meet's default, so a
     weak connection gets a smaller picture, never none.

   The cost: a student watching the teacher's 720p downloads up to ~2 Mbit/s (~0.9 GB per hour on mobile data) when the connection allows
   it. The teacher's browser hint stays ("use Chrome or Edge"): Chromium sends one layered VP9/AV1 stream, Firefox three VP8 copies out of
   the same upload.
2. **EduLabs keeps its own Jitsi web changes as patch files on a pinned upstream, built into its own web image**
   (`infra/jitsi/web-build/`). A Jitsi update must never silently drop them:
   - a patch that no longer applies stops the build, naming the patch and printing the rejected hunk;
   - a patched app that does not boot fails the slow browser test (`npm run test:jitsi-web-build`);
   - an image whose stamp is not the repo's is refused by `./jitsi.sh check`.

   The tool is built now. The re-skin is not: patch 0001 only stamps the build (`window.EDULABS_WEB_BUILD`,
   `<meta name="edulabs-web-build">`). The pin (jitsi-meet `stable/jitsi-meet_11248` = f765042b, the commit of the base image's
   jitsi-meet-web 1.0.9442-1; lib-jitsi-meet 7d14f385; base image by digest) moves together with the docker-jitsi-meet tag. The build runs
   on a development PC, never on the VPS. The VPS only builds the thin image. `JITSI_WEB_IMAGE` unset = upstream's web image exactly; that
   is also the rollback.

## Lesson editor (owner, 2026-12-12; branch `claude/lesson-editor-01`; draft migration `20261212120000_lesson_editor.sql`, applied on dev by the owner's chat after review)

**The owner's decisions (2026-12-12), as given for this track:**
- V1 means every promised feature working; don't over-polish one area. Jitsi tuning and the re-skin come after V1. The editor is built
  plainly on the existing design components: no new visual language, no animations beyond the components' own, nothing beyond the listed
  features.
- A lesson publishes with no parts, videos, files, cover or homework (the 2026-11-10 rule, "A lesson is never tethered to one of its
  components"). Kept: the editor publishes an empty lesson.
- The owner does not run SQL or paste anything into Supabase. A migration of this track is reviewed and applied on dev by the owner's chat;
  this track makes it correct and proves it locally only.
- Teachers call them "parts"; the database keeps `lesson_segments`.

**Deleting a part.** The database had no way to do it (`edit_learning_content` creates, edits, reorders, attaches and removes files; the
client has no delete grant). The draft migration adds one action, `delete_segment`, to `edit_learning_content`, in one block before every
other action; the rest of the function is the `20261110120000` version byte for byte (`scripts/lesson-editor.test.cjs` removes the block
and compares). It follows `delete_lesson`: `can_edit_course` and the course-root lock (already at the top of the function), the
`updated_at` the teacher read (stale or missing: PT409), an archived course refused (PT409, `{"reasons":["archived"]}`), no options.
Every foreign key to `lesson_segments` was looked up (three): `lesson_resources` is deleted with the part in the same transaction;
`lesson_segment_progress` (reason `student_progress`) and `homework_assignments` (reason `homework`, and `student_work` when any submission
exists on it) refuse with SQLSTATE 23503 and `{"reasons":[...],"segmentIds":[...],"homework":n}` (a homework counted once across its
versions). Nothing is hidden and nothing can be forced. Positions keep their gap; the next reorder renumbers from 0.

**Unused uploads (audit).** `edit_segment` (a video replaced or removed) and `remove_resource` already left orphans: the reference goes,
but the `media_assets` row stays `ready` and its Storage object stays. Nothing archived them: `archive_unused_lesson_upload` was called only
after a failed upload, and `scripts/lms-storage-maintenance.cjs` sweeps only expired pending uploads and archived assets. The editor now
sends every upload a change leaves unused (a removed video or file, a replaced or removed cover, a deleted part's video and files) to the
existing cleanup at once (`POST /api/learning/<course>/cleanup`: `archive_unused_lesson_upload`, which re-checks every reference under a
lock, then the Storage object is removed). That function allows only the person who uploaded the file, so an upload made by another teacher
stays `ready` and unreferenced; a later sweep for ready, unreferenced lesson media would be a separate, owner-approved task.

**Our calls.**
- **One route for the editor,** `/api/teacher/courses/<course>/lessons/<lesson>` (GET read, POST one change then a fresh read), for the same
  reason as the Content route: `POST /api/learning/<course>/edit` drops the database's detail (an archived course, a stale version and the
  delete refusal's reasons would all read "unavailable"). It accepts only the editor's actions (`edit_lesson`, `set_lesson_cover`,
  `create_segment`, `edit_segment`, `reorder_segments`, `attach_resource`, `remove_resource` through the existing `learningEdit` contract, and
  `delete_segment` through its own strict shape in `shared/lesson-editor.ts`, because `shared/contracts/lessons.ts` is a pinned backend file and
  stays unchanged, so the old learning edit route cannot delete a part), each aimed at this lesson (a part named must be one of its parts), after the same `editableTeacherCourse` check; the database authorizes again.
  Its exact path is in `middleware.ts` beside the page's. Publishing a lesson stays on the Content route.
- **The read** is `course_structure` (who may see the course, `canEdit`, `archived`, the lesson's label) and then the lesson, its parts and
  their files under row-level security, so an assistant reads it and anyone else gets 404.
- **Video links in the editor are YouTube or Vimeo only** (`lessonPlayback` kind `embed`); an MP4 is uploaded. The server contract still
  accepts what it accepted before.
- **The Content section's note** said videos and files "come with the lesson editor"; it now says "Open a lesson to add its parts, videos
  and files." (both languages).

## Helper seen flag in the database (owner, 2026-12-13; branch `claude/helper-01`; draft migration `20261213120000_helper.sql`, not applied)

**The owner's decision (2026-12-13):** store the Helper's "seen" flag per user in the database, with a migration that has RLS, and extend the
demo seed and DEMO_DATA.md. This closes the open question in V1.md and TEACHER_UI_SPEC.md ("where the seen flag is stored"). It holds across
devices and browsers, which a browser-only flag could not.

- **What is stored:** `public.user_walkthroughs (user_id, walkthrough, outcome, updated_at)`, primary key `(user_id, walkthrough)`, `user_id`
  references `profiles` and goes with it. `walkthrough` is only `first_run`; `outcome` is `done` or `skipped`. No row means not seen yet.
  Per-page "?" tours store nothing: they are always available.
- **Who reads and writes it (the 20261124 rule):** RLS on, one select policy for `authenticated` on the caller's own row
  (`private.current_app_user_id()`), select granted to `authenticated` only, insert/update/delete/truncate revoked, nothing for `anon`.
  The only write is `private.walkthrough_set(p_walkthrough, p_outcome)` (security definer, `search_path=''`, owner postgres; no caller:
  42501; a null outcome deletes the row, otherwise upsert) behind `public.walkthrough_set` (security invoker), EXECUTE to `authenticated`
  only. The caller comes from the token, never from the request.
- **The app:** Home's server read asks for the caller's `first_run` row with the rest of Home's data; a failed read never shows the
  walkthrough. `POST /api/teacher/walkthrough` (Firebase staging only; same-origin, signed in, body `{outcome: 'done'|'skipped'|null}`
  and nothing else) calls `walkthrough_set`. A failed write is not shown to the teacher; sessionStorage stops the walkthrough coming back
  in that tab.
- **Demo data:** seed version 10, module `helper`, creates nothing. Fill deletes the space's active owners' `first_run` rows, so the teacher
  of a demo space sees the walkthrough again; Clear does not touch walkthrough rows (they are the person's, not the space's) and nothing is
  added to `demo_seed_rows`. See DEMO_DATA.md.
- **Applying it:** the owner's chat reviews the draft and applies it on dev through the Supabase connector, and adds it to the staging
  deploy tool's list. Until then the Home read fails closed (no walkthrough) and the account button reports that it could not start it.

## The legacy exam system is removed (fix track 10, 2026-12-14; branch `claude/fix-10-legacy-exams`, migration draft `20261217120000_legacy_exams_drop.sql`)

- **Decision (owner, 2026-11-16, order fixed 2026-11-17):** the new exams (`private.exams`, the `exam_*` functions) are the only exam system. The legacy one
  (`assessments`, `offering_assessments`, questions, options, attempts, responses, the private keys, participations, outcomes and `exam_grade_changes`) is
  deleted: code first, then one migration that drops ten tables and 77 functions without `CASCADE`, then tests, seed and docs.
- **No data is migrated.** The dev counts were all 0 on 2026-11-17; the owner's chat counts again before the apply. A legacy exam can never be
  rebuilt from the repository except from old migrations.
- **`/api/secure-exams` stays a 410** in `middleware.ts` (the route file is gone). The empty `lms-submissions` bucket stays until the cleanup group;
  nothing can write to it.
- **Shared functions** that had a legacy branch (media upload and completion, the lesson media guards, the integrity trigger, the notification event and
  link, `demo_clear_core`, `expired_media_uploads`) keep every other branch; the diff of each is in `docs/ai/fixes/TRACK-10-legacy-exams.md`.
- The older step documents that describe the legacy exams (`EXAMS_DB_AUDIT.md`, `database-architecture.md`, the Part 6b report) are historical.

## Weaker row locks for the course run and the Group rows (fix track 5, part D1, 2026-12-14; branch `claude/fix-05a-run-locks`, migration draft `20261218120000_run_locks.sql`)

- **Decision (audit, FIX_LIST group 5):** the run row is no longer locked `FOR UPDATE` by attendance, join requests, the capacity and enrollment triggers or `save_homework`.
  Attendance, finalize, reopen, session, one-off, edit and archive take no run lock; add, remove, transfer, staff and unarchive take it `FOR NO KEY UPDATE`; a join request takes it
  `FOR KEY SHARE`. The strengths only work as a set (A0-04 + A3-02), so they ship together.
- **Group and session rows in `group_command` are `FOR NO KEY UPDATE`**, so a student's foreign-key check (an exam attempt, a join) does not wait behind a teacher's edit; the enrollment
  trigger takes the memberships the same way, which keeps the no-run-lock attendance from forming a deadlock cycle with it (proven).
- **Only locks changed.** No answer, error text, grant or table changed; the one new message is a `WARNING` when an exam is published in a run with more than 100 active Groups. A refusal there would change behaviour
  and is the owner's decision. The course and space rows (a lesson save, `FOR UPDATE` until part D2), `lock_timeout` (A0-06, A6a-12) and the 3.4 s first check of a new Group are not changed here.
- **The student stage pick** (A0-03, A0-08, A2b-06) is deferred with the website/stage feature: Track B made `set_student_stage_preference` unreachable from every client role (owner's chat note, 2026-12-14).
- **Applying it:** the owner's chat reviews the draft, applies it on dev, and checks the md5 of the eleven functions against `docs/ai/fixes/TRACK-05-locks.md`.

## Weaker row locks for the course row and the content rows (fix track 5, part D2, 2026-12-14; branch `claude/fix-05b-content-locks`, migration draft `20261219120000_content_locks.sql`)

- **Decision (audit, FIX_LIST group 5):** a block, part or lesson save no longer locks the whole course row `FOR UPDATE`. A save that changes no title locks only its own row `FOR NO KEY UPDATE`; a create or reorder locks its parent (the course
  for chapters, the chapter for lessons, the lesson for parts); `edit_course_structure` and its `close_chapter_gaps` take the course `FOR NO KEY UPDATE`. A join request, a new run and a stage pick (`FOR KEY SHARE` / `FOR SHARE`) no longer wait for a lesson save.
- **One order: course, chapter, lesson, part or block.** The archive trigger takes the course `FOR SHARE` on every lesson or chapter insert and title change; a save takes it itself, first, in those cases (the other order deadlocks, proven in plain SQL).
- **`edit_learning_content` checks the caller before it locks anything** (A2a-07); a progress save holds the part `FOR KEY SHARE` (A2a-08); `course.assign` locks the course only, which removes the deadlock with `student_administration` (A2b-01).
- **Left out:** A5-10 was done in part D1; A6a-12 (`lock_timeout` on the exam functions) stays with group 6 (A0-06), as the finding says "same as A0-06"; the student stage pick is deferred with the website/stage feature.
- **Applying it:** the owner's chat reviews the draft, applies it on dev, and checks the md5 of the five functions against `docs/ai/fixes/TRACK-05-locks.md` (Part D2).

## Time limits and notification fan-out (fix track 6, 2026-12-14; branch `claude/fix-06-time-limits-fanout`, migration draft `20261220120000_time_limits_fanout.sql`)

- **Decision (audit, FIX_LIST group 6):** every function that locks a shared row gives up after 3 seconds (`alter function ... set lock_timeout = '3s'`, 70 functions, a SET clause and not a body rewrite). It must be set again by any later
  migration that replaces one of them (`create or replace` drops it); `supabase/tests/time-limits-fanout.sql` pins the list. `set_student_stage_preference`, `website_command` and `review_website_resource` stay out, with the stage feature.
  A function-level `statement_timeout` does not bound the running statement, so the service-role worker is bounded in its own code (`AbortSignal.timeout`, 15 s a call), not by a role setting.
- **One answer for a lock timeout (SQLSTATE 55P03):** 503, `Retry-After: 3`, one English and one Arabic sentence (`shared/database-busy.ts`), through `withBusyAnswer` and a marker set by the Supabase clients' `fetch` (`server/busy.ts`). It is part of
  `withServerTiming`, so every route in `server/http/timed.ts` has it; a refusal (401, 403) is never replaced. A new route that reaches a Supabase client must go through `timed.ts` (a test fails otherwise).
- **Fan-out (owner, 2026-11-18, option a):** a course publish is one notice per student, not per lesson; a lesson is announced once (key `lesson:<id>`, also across unpublish and publish, and across the migration), an enrollment is approved once
  (`enrollment:<id>`); a class time change is one notice per update with the older revoked, and push deliveries of a session are created after 2 minutes stable (newest revision only). Push stays OFF.
- **The limit is 200, in one function (`notification_fanout_limit`).** A fan-out of 200 or fewer stays inline, in the teacher's transaction, as before. Above 200 the teacher's transaction writes one job row and the worker's drain writes the notices
  in batches of 200 (`on conflict do nothing`, safe twice). **A job above 200 waits for the worker (A7-05: it is not running on staging yet).** A reader of this file who runs a big class on staging before then will see no notice until a worker sweeps.
- **Applying it:** the owner's chat reviews the draft, applies it on dev, and runs the checks at the end of `docs/ai/fixes/TRACK-06-time-limits-fanout.md`. Open owner questions are listed there (a role-level `statement_timeout` for `service_role`, the 200 and the worker).

## Enrollment and report rules (fix track 7, 2026-12-14; branch `claude/fix-07-enrollment-reports`, migration draft `20261221120000_enrollment_reports.sql`)

- **Decision (audit, FIX_LIST group 7; A3-03, A3-04, A3-11 on 2026-11-16, A8-03, A8-05 on 2026-11-23):** a student's enrollment date is the first one and never moves (`enrolled_at` is not rewritten on reactivation). What counts for a student in the
  reports is read from `private.enrollment_periods` (a private table kept by a trigger: a period opens when the enrollment is made or comes back, and closes on suspension or removal). Everything inside a period counts as it always did; nothing after
  removal and nothing during a suspension counts. Completed counts as inside a period; a removed (cancelled) student is labelled Removed. A session before a student's first period, or one of a person with no enrollment, still counts (lenient rule).
- **Reactivation returns the student to the former Group** if it exists, is active and has room; otherwise they have no Group and the answer says which (`returned`, `none`, `archived`, `full`). This takes one more row lock (the Group, after the run row), so the
  pinned lock order in `lock-set-run.sql` gained a trailing `no key update`.
- **A homework figure counts everyone it was given to**, also before the deadline; open and not handed in is "not yet", never "missing".
- **The Students screen's "Missed N"** is the sum of the same per-Group misses the Group pages show; `report_attention` rows carry `missedByGroup`.
- **A rejected student may ask again with the same link** (the request goes back to pending); a rejected request can be approved. The reason a teacher types and `reviewed_by` are private to staff (a column grant; `mine` does not return them).
- **Refusals first (A3-09):** the right to manage and the cheap refusals are decided before any lock and again under it. Refused calls count toward the hourly limit **when the app asks for a non-raising answer** (`softRefusal`), because a raised error rolls
  its own counter row back; direct database callers get the exception, uncounted. Open question for the owner in the track write-up.
- **Link secrets are made in the database (A3-10)**, 32 random bytes as 43 characters, returned once; only the hash is stored; a client-chosen token is refused; the course must be published. Server, screens and migration deploy together.
- **Students beyond 1,000 (A3-08):** a `student` read by id and keyset paging by (name, id); the 1,000 cap is gone.
- **Applying it:** the owner's chat reviews the draft, applies it on dev, and runs the checks listed in `docs/ai/fixes/TRACK-07-enrollment-reports.md`.

## The worker, the poll and retention (fix track 8a, 2026-12-15; branch `claude/fix-08a-worker`, migration draft `20261222120000_worker_retention.sql`)

- **Decision (audit, FIX_LIST group 8, part G1; A7-03, A7-04, A7-05, A7-08, A7-09, A7-10, A7-16, Part 7 decisions of 2026-11-18):** the worker is required for V1 and is monitored, restarted when unhealthy and tells a person; push stays off
  until it is checked on staging (`NOTIFICATION_WORKER_PUSH` is `false` in every env example). The 30-second poll asks a `count` action, not a page of rows. A notice that opens nothing (a lesson no longer published or no longer reachable, a suspended or
  expired enrollment, a homework, exam or support notice without a link) is neither listed nor counted; `account_approved` is informational and still counts. A session notice is "closed" by a stored flag once its session has started
  (a class-started notice a day after it ended).
- **A 401 or 403 from the push provider means "stop and alert", never a failed row.** The worker stops sending, gives the unsent jobs back with `release` (the attempt stays counted, so a bad subscription still ends after 8 tries), pauses push for 15 minutes
  (`WORKER_PUSH_HALT_MINUTES`), and the host monitor tells a person. The database no longer treats 401 or 403 as permanent.
- **Retention** (weekly, batched, bounded, logged with counts, one worker at a time): deliveries 14 days after their notice; read notices over 90 days, any notice over 365 days, notices of revoked or closed events a day after; `support_requests` over 1 day; inactive
  subscriptions over 30 days with no delivery. **Notification events, tickets, messages and audit rows are never deleted** (events are the "announced once" memory of A7-02). Questions on the 365-day bound are in the track write-up.
- **Storage cleanup runs in the worker** (daily, `WORKER_STORAGE_MODE`: `off`, `report` (default), `apply`), with the exam upload list added; **orphans are only counted, never removed**. The operator script stays for development.
- **Alerts come from the host monitor only** (e-mail through Brevo, a webhook, or both, set in `/etc/edulabs/monitor.env`); the worker holds no mail or webhook secret. The destination is not decided: until it is set the monitor says "alerts not configured".
- **Applying it:** the owner's chat reviews the draft, applies it on dev, installs the worker and the monitor as listed in `docs/ai/fixes/TRACK-08a-worker-retention.md`, and runs the checks there. Open owner questions are listed there.

## Support, push ownership, e-mail and the password-reset limit (fix track 8b, 2026-12-15; branch `claude/fix-08b-support-push-email`, migration draft `20261223120000_support_push_email.sql`)

- **Decision (audit, FIX_LIST group 8, part G2; A7-06, A7-07, A7-12, A7-13, A7-14, A7-15, Part 7 decisions of 2026-11-18):** the password-reset limit is keyed by `cf-connecting-ip` (never `x-forwarded-for`, which behind the Cloudflare Tunnel is the tunnel's own
  address); `infra/deploy.sh` fails when the header is empty or different and when a published port is not on `127.0.0.1`. A refused reset request is not counted and one address gets at most 10 e-mails a day.
- **A push endpoint is a secret only the browser has:** a different account that shows it takes the row over, and the old owner's unsent deliveries for it are cancelled. Push stays off everywhere.
- **The space's owners and admins get a bell notice (new type `support_ticket`) when a student opens a ticket or replies;** nobody else, never the writer, a ticket with no space tells nobody. The ticket assignee list is built from operators, the space's owners and
  admins and its support staff, never from every profile.
- **Staff reads of another person's ticket are audited** (`get` every time; `list` once per ticket, actor and 10 minutes). Support operators are added and removed by `platform_support_operator`, platform administrators only, with a `platform_audit` row; there is no screen yet.
- **Brevo 408 and 429 are `unconfirmed`, never "provider refused";** the provider reference may be Brevo's `<id@host>`.
- `support_command('list')` was broken on the parent (42702 for every caller); fixed with the audit, since the audit sits in it.
- **Applying it:** the owner's chat reviews the draft, applies it on dev, sets `PASSWORD_RESET_CLIENT_IP_HEADER=cf-connecting-ip` in `/etc/edulabs/web.env`, installs `infra/deploy.sh` and `infra/deploy-check.sh`, and runs the checks listed in `docs/ai/fixes/TRACK-08b-support-push-email.md`.

## Other single fixes (fix track 12, audit track H, 2026-12-15; branch `claude/fix-12-single-fixes`, migration draft `20261224120000_single_fixes.sql`)

- **Decisions applied as recorded in the FIX_LIST rows (A0-09, A0-12, A0-14, A1-06, A1-07, A2a-06, A2a-10, A4-05, A5-05 to A5-07, A6a-07 to A6a-09, A8-09).** Nothing here changes authorization.
- **A5-06 (my choice, the row left two options):** the homework answer table limit is raised from 30,000 to **80,000 bytes**, and the 20,000-character limit is unchanged for every language. 20,000 Arabic letters are 40,000 bytes, so measuring bytes in the function
  would have kept Arabic at about 15,000 characters, not "the same length as English". The function also checks the stored size itself and answers the existing 'Invalid question answer' (23514), so a raw table error never reaches a student.
- **A0-09:** only an answer **save** moves to `FOR KEY SHARE`; a start, a retry and a hand-in stay `FOR SHARE`, because `exam_settle`'s release check skips an exam a start holds `FOR SHARE`. A save only has to keep the exam from being deleted or re-keyed.
- **A6a-07:** the row says "as `exam_save` does", but `exam_save` has no past-day check; the check is added to Reschedule only (a published exam's times move with Reschedule).
- **A6a-08:** the length checks live in `exam_save`, before the first write; `exam_check` runs after the write, on rows the tables have already accepted, so it cannot be where they are.
- **A6a-09:** a refused late save or hand-in **returns** `{refused, reason: deadline_passed, message: 'Time is up'}` (the web route answers the same 409 as before) instead of raising, because a raise rolled back the auto-submit it had just made. A try the student handed in themselves is still refused as stale.
- **A4-05:** a slot in the skipped hour is created at the first local minute that exists (01:00), by `private.group_slot_time`; a time that happens twice (the hour when summer time ends) is unchanged.
- **A5-07:** a version is "old" when a later version of the same family is published; students with any submission on it keep it (read, save, hand in, retry); unpublishing the newer version opens the old one again.
- **A1-07:** an expired, never-accepted invitation blocks a second provisioning for the same email (23505, the words say to Reissue). A revoked one does not. The admin screen has words for it (`pa.err.expired_exists`, en and ar).
- **Won't fix, recommended (rows stay open):** A8-13, A8-14, A9-09, A9-10, A9-12 (reasons in the FIX_LIST). A0-13 is fixed by `claude/fix-10-legacy-exams`; A3-12 goes to track J.
- **Applying it:** the owner's chat reviews the draft, applies it on dev, and runs the checks in `docs/ai/fixes/TRACK-12-single-fixes.md`, "What the owner's chat checks on dev".

## Demo polish (fix track 13, audit track I, 2026-12-15; branch `claude/fix-13-demo-polish`, migration draft `20261225120000_demo_polish.sql`)

- **Demo seed version 12** (the versioning rule above): module `demo_polish`, no new table. `private.demo_fill_core`, `private.demo_homework_try` and `private.platform_demo_status` are replaced; `private.platform_demo_refresh` and its public wrapper are new.
- **A8-10:** demo notices go to Demo Student 1, never to the real owner's bell, and each points at a real demo row (a lesson, a released result, a released correction). A notice that cannot get a real target is dropped (`support_reply`, `account_approved`). The `demo:` notices stay "always listed" in `notification_opens`.
- **A8-11:** the demo answers are text only. A shared demo image was not shipped: it needs a storage object under every demo assignment's own path on every environment, a step the seed cannot do. Student 1's deleted photo row stays.
- **A8-12:** the status shows `filledDaysAgo`; Refresh = Clear then Fill in one transaction, platform administrators only, with Clear's and Fill's own guards (not a demo space `PT409`; a real enrolled student blocks it, A8-14; an accepted teacher). An already filled space is not upgraded in place: Refresh it.

## Cleanup (fix track 14, audit track J, 2026-12-15; branch `claude/fix-14-cleanup`, migration draft `20261226120000_cleanup.sql`)

- **Dead code is deleted, proved by an import-graph walk plus `tsc`, lint, boundaries, `npm test` and the staging-layout run** (details in `docs/ai/fixes/TRACK-14-cleanup.md`). Track B's website, domain and stage code stays, with its boundary and lint exceptions, for when the feature returns.
- **Prisma, the account sync (the hard-coded admin e-mails and e-mail re-linking) and the legacy `/api/admin`, `/api/user`, `/api/courses`, `/api/progress`, `/api/support`, `/api/upload`, `/api/uploadthing` routes are gone.** The Clerk SDK shells (middleware, root layout, sign-in pages, the Clerk viewer branch) stay until the owner decides to drop `@clerk/nextjs` and `prisma`; the Clerk mode itself no longer works and is not a build the owner needs to keep. Nine packages with no import left were removed from `package.json` and the lock file.
- **`/api/homework` answers only the student's live actions** (list, get, revisions, history, work start/retry/stop/save/submit, upload-intent, finish-upload, cleanup, media). The teacher's authoring, correcting and lifecycle go through `/api/teacher/homework/**`.
- **A3-12 is partly kept (safer option):** the `accept` and `enroll` arms, personal invite links, the statuses `invited`/`completed`/`cancelled` and the run's capacity and date columns stay: they sit inside `student_administration`, which track F and the lock and listing pins build on. Recommendation: remove them with the first later change to that function.
- **Pruning:** `student_admin_commands` and `student_admin_refusals` rows older than a day are deleted by step 5 of the weekly `worker_retention` (not counted in its answer). A row lives at most about eight days; both limits read the last hour only.
- **The `lms-submissions` bucket** is deleted by the owner in Storage after the migration is applied; no policy or function names it.
- **The staff-only `support_ticket` type in a student's notification settings** is a screen filter (one line in `notifications-view.tsx`), left for the partner.

## The move screen (track M screen, 2026-12-19; branch `claude/move-student-v1`, no migration)

- **The four owner rules (2026-12-13) are all in the screen**, none by hiding things in CSS: no notice to the student (the dialog never emits one; it says so in one line), the list is
  the database's own `move-targets` read (only Groups this teacher manages, never filtered in or out by the screen, not even shown disabled), an open exam window is named and never blocks
  the move, and a moved-out student leaving Needs attention is the backend's (`report_group`, `report_groups`), so the screen needs nothing.
- **The move sends the version of the dialog's own read**, not the page's. A page that is a minute old would otherwise be refused (409) for a change that has nothing to do with this student.
- **"Full" and "Archived" Groups are shown, disabled, with their reason** (the spec's "shown disabled with its reason"): these are Groups the teacher manages, so nothing is revealed; the reason saves a
  question ("why can't I pick it?"). A Group that fills up while the dialog is open is read again after the refusal and shows "Full".
- **No new demo data.** The screen stores nothing of its own: a move is `group_command`'s `transfer`, whose rows (the new membership, the history rows) belong to the demo Groups, so Clear already removes
  them. Demo seed 11 already shows one move. See DEMO_DATA.md, "Moving a student: no new seed".
- **The shared Dialog's footer can stick** (`d-dialog-footer--sticky`): a dialog with four or five Groups, a note and a reason box is taller than a phone, and Move must not be at the bottom of a scroll.
- **`postJson` reads a refusal's reason on a 403 too.** The route sends `target_not_allowed` as 403 with a reason (the one refusal of a move that is not a 400); the client took reasons from 400s only, so
  that sentence would have been the general "you do not have access".
- **Names inside sentences are isolated** (Unicode FSI/PDI) in this screen, so an Arabic sentence with a Latin name reads in order. Other screens are unchanged; the same applies to them if the owner wants it.
- **The menu's accessible name changed** from "Remove {name}" to "Actions for {name}" because it now holds two actions.

## CSP enforced (2026-12-23; branch `claude/csp-enforce-v1`, no migration)

Technical calls made while the owner was away:

- **The policy moved from `next.config.js` to `middleware.ts`** and is sent as `Content-Security-Policy`. `headers()` is fixed at build time and the Dockerfile does not pass `LIVE_CLASS_*`, so an enforced
  build-time policy would have blocked every live class. Read at request time, the Jitsi origin follows the running server's setting with no new build argument.
- **`'unsafe-inline'` stays** in `script-src` and `style-src`. Removing it needs a per-request nonce and every page rendered on demand; that is a separate change. So the policy now blocks outside
  scripts, frames and requests, but not an injected inline script.
- **`media-src` keeps `https:`**, because a lesson may link any https MP4 or WebM (`lessonPlayback`).
- **`'unsafe-eval'` in development only** (`next dev` hot reload).
- **Not covered:** paths the middleware matcher skips (`_next` assets and files with an extension) get no CSP; `X-Frame-Options` and `nosniff` still apply to them.
- **A new outside origin** (a video host, an analytics script, an image host) must be added in `middleware.ts` or the browser blocks it.

## Production runbook (2026-12-23; branch `claude/prod-rehearsal-v1`, docs and script only)

Calls made while the owner was away, **to be confirmed by the owner**:

- **"Sign-up off" is applied to Supabase only. Firebase sign-up stays on:** students register through the app with `createUserWithEmailAndPassword`,
  so turning it off would stop registration.
- **The Firebase web API key gets API restrictions but no HTTP-referrer restriction:** the server calls Identity Toolkit with it and sends no
  referrer (avatar, homework and exam uploads).
- **App Check is not enforced:** the code does not initialise it. This corrects the advice in SECURITY-REVIEW-V1.md, "For MT" 3.
- `scripts/verify-migrations.cjs` is a release check beside the registry test, not part of `npm test`.

## Restoring a cancelled Session (2026-12-23; branch `claude/restore-session-01`, no migration)

- **Restore is offered only for a cancelled Session that has not started** (and whose attendance is not finalized), to the staff of an active Group: the same people and time limit as Cancel.
  The database would also restore a past one, which would then ask for attendance; that was not asked for.
- The command, route and database rule already existed (`supabase/tests/groups-attendance.sql` covers restore). Restoring a future online Session sends the usual "session details" notice.
- The Arabic words were added so the two languages keep the same keys; a partner should read them.


## Speed pass 3: academic and website reads, Course Results (2026-12-23; branch `claude/rls-speed-03`, draft `20261231130000`, not applied)

- The five policies named for this job (`lesson_progress_select`, `segment_progress_read`, `course_staff_select`, `organization_memberships_select`,
  `media_assets_select`) were already rewritten by `20261227120000_my_scope_policies.sql`; they are left as they are.
- Rewritten now: the academic programs, subjects, stages and course-stage policies, and `website_staff_read` on the five website tables. Old helpers unchanged.
- "Whole course" Course Results was slow because `report_exams` called `private.exam_released` for every result without `released_at` (since A8-07):
  about 21 s of 23 s on a 2,000-student, three-year course, past the hosted 8 s limit. It now asks once per exam. No range cap, and the homework part is unchanged.
- Not changed: `support_tickets_read`, `support_messages_read`, `notifications_read` (not asked for; their reads are paged) and the storage policies.
- Local timings (disposable PostgreSQL 17, one machine; not hosted), before -> after: Course Results "Whole course" 7.5 s -> 0.6 s (2,000 students,
  one year) and 23 s -> 2.1 s (three years); 200 stages 260-460 ms -> 2 ms; 200 course-stage rows 0.4-1.1 s -> 3 ms; 100 subjects 70-150 ms -> 1 ms.

## Server alerts to Matrix (2026-12-23; branch `claude/matrix-alerts-v1`, post-V1 job 25)

- With `MATRIX_HOMESERVER_URL`, `MATRIX_ROOM_ID` and `MATRIX_ACCESS_TOKEN` set, the monitor's alerts go to Matrix and not by e-mail; e-mail stays for when
  Matrix is not set up. A failed Matrix send does not fall back to e-mail (not asked for); it is tried again. The webhook channel is unchanged.
- "One message per problem per hour" counts recovery messages too, so a recovery can be told up to an hour late, and `ALERT_REPEAT_HOURS` below 1 means 1.
  A message lists only the problems that are due, not every open one. The rule applies to every channel.
- Matrix is sent without temporary files, and the record of what was told has a second place in `/run`, so a full disk can still be reported, once.
- Setup and limits: [MATRIX-ALERTS.md](MATRIX-ALERTS.md). Not tried against a real homeserver.

## Staff permissions (2026-12-23; branch `claude/staff-permissions-v1`, post-V1 job 8, draft `20261231140000`, not applied)

MT's rule: permissions are fully customizable per person. Eight switches (take attendance, correct homework, release results, edit course content, manage
students, manage staff, handle support tickets, see reports), three presets to start from (Co-teacher, Helper, Admin), backend only (the screen is for MT's
UI partner).

Calls made for MT (change any of them):
- **A person with no permission record keeps exactly the old access.** The migration writes no record. A record appears when an owner or admin sets one or
  an invitation is accepted; from then on the record alone decides for that person, granting and refusing. The old per-course assistant correct/release flags
  and the old support staff list stop counting for them. The owner never has a record.
- **Scope**: `space` (every course; the default of the presets) or `assigned` (the courses the person is assigned to and the groups they already staff).
  Everyone in scope can view; the switches decide what they can change.
- **"Manage staff" can be given to admins only**, because the rule says owner and admins add and remove teachers and assistants. To let a teacher do it, make
  them an admin and switch off what they should not have. Only the owner invites, changes or removes an admin; nobody makes an owner; nobody changes their own
  access; an admin cannot give a switch they do not have.
- An admin with every switch on behaves as an admin everywhere. A narrowed admin is treated as a teacher by the older owner-or-admin checks, except the work of
  a switch they hold (academics, website and storage with "edit content"; staff profiles with "manage staff"). So they do not see archived programs and subjects,
  other people's membership rows or uploads directly.
- An assistant given "edit course content" can edit the courses in scope but cannot create a course (the database has never allowed an assistant to own one).
- Removing a person suspends their membership. Inviting them again starts clean: old group and course assignments are removed (courses they created stay theirs).
- An invitation: 7 days, one use, only the invited verified email, dies if its sender loses the right to send it, never changes someone who is already staff.
  **No email is sent**: the invite call returns the link once (`/staff-invitation#<secret>`); only its hash is stored.

Not done, on purpose:
- No screens, including the `/staff-invitation` page the link points to (UI partner; its middleware entry belongs with the page).
- Sending invitation emails (not asked; needs the mail setup).
- The existing screens' buttons still follow the role, so a narrowed person can see a button the database then refuses. The new screen work should hide them.
- Applying the migration (needs MT).

## Post-V1 integration (2026-12-23; branch `claude/post-v1-integration`, local only, nothing applied)

* Migration order: `20261231130000` speed pass 3, `20261231140000` staff permissions, `20261231160000` R2 storage (was
  `20261231120000`), `20261231170000` video passes (was `20261231140000`). Only the file names changed. R2 has to run after staff
  permissions: it rewrites every function that reads `storage.objects`, and staff permissions redefines one (`private.demo_clear_core`)
  from text that still reads it. `20261231150000` is left for the notification cleanup, which was not committed when this was built.
* The R2 and video gateway origins are in the enforced policy in `middleware.ts`, read when a request is served.
* `scripts/lms-storage-maintenance.cjs` stays removed (R2 storage had added R2 deletion to it; the worker's storage sweep does both).

## Support helpers (2027-01-01; branch `claude/support-helpers-ou5def`, post-V1 job 9, draft `20261231190000`, not applied)

Owner rule (2026-12-23): EduLabs' own support helpers are added and removed only by a platform administrator; inside a teaching space, "answer support tickets" is one of the per-person permissions.

- **The page** is `/platform-admin/support`. Add and remove go through `platform_support_operator` (track 8b) unchanged, so both stay audited.
- **Finding a person by email asks Firebase,** because the database stores no address. The account must have a verified email (anybody can open an unverified account with somebody else's address, and a
  helper reads every space's tickets), be active, and have signed in once (only then does a profile exist). The database finds only accounts of the administrator's own issuer.
- **The list shows each helper's current email**, read from Firebase when the page opens; if Firebase does not answer, the names still show. Nothing new is stored. A suspended helper stays listed so they can be removed.
- **The ticket switch in the notification settings** is offered by the server (`notifications` action `events`), which asks `private.support_staff_for`, the rule `support_command` uses, for each of the
  person's spaces. Until the server answers, or if it cannot, the switch is hidden. The student settings never show it, as before.
- Open question for the owner: **EduLabs' helpers get no bell notice for a new ticket.** `emit_support_staff_notice` tells only the space's own people, and a ticket with no space tells nobody. So for a helper
  who also teaches, the switch shows but nothing is sent to them as a helper. Left as it is (who is told was not part of this job).
- No demo data: helpers belong to EduLabs, not to a teaching space, so the demo seed does not change.

## Rate limits in the database (2027-01-01; branch `claude/support-helpers-ou5def`, post-V1 job 12, draft `20261231200000`, not applied)

Closes L-5 of the security review (audit A9-10): the limits survive a restart and every app container shares them.

- **Same limits, same window, same trusted address header.** Sign-in (`session`, `provision`) and password reset moved as they were. Sign-in with no trusted address header still has no address limit.
- **If the database cannot answer, that one request is counted in the server's memory** (the limiter used before), with the same numbers, and the log gets `rate_limit_fallback` with a count, at most once a minute.
  Refusing instead would lock everybody out of sign-in because a counter is down; letting the request through uncounted would switch the limits off. The server waits at most 1.5 seconds for an answer.
- **Who may count:** a new database role, `edulabs_limiter`, that can run the two functions and nothing else. Signed-in people, anonymous callers and the service role are refused: with the public key anybody could
  otherwise use up somebody else's allowance. The web app still holds no service-role key. It signs in as that role with a Firebase custom token, which only the Admin SDK can make (the same boundary as file uploads), so there
  is **no new secret to set up**. Firebase will show one extra user with no email, `edulabs-rate-limiter`.
- **Only hashes are stored** (SHA-256 of the limit's name and the identifier). The weekly clean-up deletes finished windows.
- **New limits, per signed-in person, chosen here because these routes had none:** 60 video passes a minute; 20 accepted invitations (teacher, staff or student link) in 15 minutes; 20 join requests in 15 minutes. The database's own ten
  join requests an hour still apply.
- **Not moved:** the live-class Join button (30 a minute) and the upload slots stay per process. They were not in this job, and a restart costs them nothing.
- No demo data: nothing here belongs to a teaching space.

## The teacher redesign joins the code (2027-01-01; branch `claude/ui-integration`, no migration)

The partner's `teacher-ui-redesign` is merged as a real merge. His side decides how a teacher screen looks; this side decides behaviour, data, permissions, security and
server rules. How to bring in his next version: [docs/ui/UPDATING.md](../ui/UPDATING.md). Owner decisions that replace older ones in this file:

- **The Classic look is gone.** One look, light and dark. This replaces "Both looks stay permanently" and the Classic / New switch.
- **Course results are gone** from the course page; a Group's numbers are on its Students tab. The reports route and database function stay.
- **Homework and Exams share one Classwork item** in the teacher menu. Their addresses do not change.
- **A password is at least 8 characters with a number** (was 12 characters), at sign-up, in account security and on the reset page. Firebase is what stores and checks
  passwords; its own policy is set in the Firebase console and is not changed by this code.
