# Browser harness changes (`claude/fix-15-browser-tests`)

Every assertion removed or changed while repairing the stale harnesses. Commits that removed the features:

- `d3451e5` (2026-10-24): clean teacher UI foundation (old teacher screens deleted).
- `0aa23b9` (2026-12-14): legacy exam route, frontend and locale keys deleted.
- `cdcd6ba` (2026-11-27): the Home placeholder slides deleted (one welcome slide).

A check whose screen was **replaced** is **ported**: the table says where it is asserted now ("already there" means the newer harness
asserted it before this branch). A check for a **deleted** feature stays dropped.

## Skipped, not removed

`public-website-browser` prints `SKIP ... website feature off in V1 (middleware 404 on /t/*)` and exits 0 while `middleware.ts` switches
`/t/*` off. It keeps every assertion and runs again when that line is removed (it needs a current `npm run build`; it has not run against
one since the build-hook requirement was removed).

## Removed assertions

### `website-editor-browser-components` (file deleted; `TeacherWebsiteWorkspace` removed in `d3451e5`, no replacement)

Draft creation and disabled upload; private course denied; public title, summary and stage consent persist; publication snapshot stays
frozen; 409 keeps input and needs a reload; Arabic RTL, section order and mobile overflow; desktop and mobile screenshots; unpublish;
malformed domain rejected; owner claim shows TXT name and value with activation disabled; challenge rotation; domain 409 and disable;
domain instructions at both widths; five domain states and expiry; staff without proof or actions; organization switch clears the draft;
read-only teacher or assistant; load failure and retry; course search, pagination and keyboard focus; no page errors.

### `academics-browser-components` (file deleted; `AcademicWorkspace` and `CourseStages` removed in `d3451e5`, no replacement editor)

Create program and stage with order and persistence; conflict keeps the draft; edit, archive and restore programs and stages; no
overflow; organization switch and empty state; load failure and retry; read-only staff; multi-program stage selection persists; conflict
and archived assignments; empty save gives Unassigned; pagination, keyboard focus and mobile overflow; course switch discards the draft;
no page errors. The course page's read-only grade display has related coverage in `teacher-course-page-browser`.

### `appearance-browser`

| Removed | Removed by | Note |
| --- | --- | --- |
| Website preview descendants unchanged by the dark switch | `d3451e5` | `WebsitePreview` gone. The "no network" half stays. |
| Teacher dashboard status totals have AA contrast | `d3451e5` | **Ported** (already there): `teacher-home-browser`, "Dark appearance" and the Attendance on Home step assert 4.5:1. |
| Teacher title editor accepts text | `d3451e5` | **Ported** (already there): `teacher-course-content-browser`, "Add and rename inline". The course title itself has no editor now. |

The gallery no longer renders the learning tree editor (`d3451e5`). The legacy exam components are replaced by `StudentExamsList`
(`0aa23b9`), and the Quill check renders `components/editor` directly instead of opening it from the removed course editor.

### `language-browser`

| Removed | Removed by | Note |
| --- | --- | --- |
| RTL carousel moves to the second slide | `cdcd6ba` | Replaced: the one welcome slide occupies the viewport in RTL. |
| Exam table and its Status column header | `0aa23b9` | The student list is not a table. The support dialog checks stay. |
| Website Studio preview isolated from the language switch | `d3451e5` | `WebsitePreview` gone. |
| "Edit description" button before Quill | `d3451e5` | Quill is rendered directly; the editing assertion stays. |

### `group-browser-components` (staff controls left the student Group page in `d3451e5`)

| Removed | Now |
| --- | --- |
| Meeting link: unsafe URL rejected, save, reload, clear; meeting defaults applied, times left out | **Ported** (new step): `teacher-settings-groups-browser`, "Edit, meeting link". |
| Center mode and location save | **Ported** (already there): same harness, "Edit from Details". The student-side check also stays here, set through the fixture. |
| 409 stays visible, no success claimed | **Ported** (already there): same harness, "Edit, conflicts and limits". |
| Attendance save, finalize, locked sheet (and reopen) | **Ported** (already there): `teacher-attendance-browser`, "Desktop English". |
| Assistant takes attendance, cannot configure the Group | **Ported** (already there): `teacher-attendance-browser`, "A finalized sheet opens read-only"; `teacher-settings-groups-browser`, "Edit, conflicts and limits" (no Edit for a non-instructor). |
| Teacher overflow and screenshots at phone and desktop | **Ported** (already there): `teacher-settings-groups-browser`, the phone and Edit steps. |
| Assistant has no "Create group" button | **Ported** (new step): `teacher-settings-groups-browser`, "someone who may not create a Group". The list had shown the button to every staff member although the database refuses an assistant; the UI now hides it. |
| Stream label and icon editing; "Open Jitsi" link | Dropped: no teacher screen has them. |
| Teacher dashboard attendance totals (`AdminHome`) | Dropped: no teacher screen shows these totals. |

### `milestone1-browser` (legacy exam screens, `0aa23b9`)

Baseline failure shown as empty exams; legacy error stays explicit and retry reaches the empty state; distinct staff and student empty
states. The baseline "before" bundle no longer lists the two deleted exam files.

## Changed to match current behaviour

| Harness | Before | Now |
| --- | --- | --- |
| `milestone1` | Exams error "Try again" calls `router.refresh` | The student list error shows a retry link to `/exams` |
| `milestone1` | "8 unread" | "8 Unread" (`c46266f`) |
| `group` | "No assigned groups yet. Your teacher will arrange your group." | "No Group yet. Your teacher will add you to one." |
| `language` | Exams heading "الاختبارات" | "الامتحانات" |
| `appearance`, `language` | `input[type=radio]` selectors | `role=radio` buttons (`1955217`) |
| `teacher-settings-groups` | Refused add: "may already be in another Group" | "is already in another Group of this course"; the fixture now sends the database's `reason` (`ba68262`). The More actions selector excludes the Help button. |
| `platform-admin` | Request keys without `spaceName` | With `spaceName` (the teaching space name is required) |

## Second pass: every harness in `scripts/`

| Harness | Before | Now |
| --- | --- | --- |
| `settings-browser-components` | 15 switches, 7 events | 17 switches, 8 events. New: **`class_started` in-app** and **`class_started` push** (`b595eca`; sent to Group members). Checked-switch counts 6, 8, 8 became 7, 9, 9. The fixture answers the bell's `count` action (`0350710`). |
| `teacher-course-page` | Description as text | An editor sees it in the Course settings form (`ba68262`). |
| `teacher-course-page` | "cannot change this course", "Only the owner, an admin or the course team" | "Only the course owner, its instructor, or the space owner or an admin can publish..." |
| `teacher-course-page` | Arabic "محرر الدروس" | "افتح درسًا لإضافة أجزائه" (the lesson editor exists, `d0e923a`) |
| `teacher-attendance` | The "?" is hidden; no "?" button | The "?" is shown; no other "?" button |
| `teacher-students` | Fails the `roster` read | Fails the `student` read the page uses now |
| `homework-correct` | Allowed calls | Also `POST /api/learning/opened` (`cdcd6ba`) |

**App bug fixed, not a test change:** the student notification settings offered a `support_ticket` switch, which only a space's owners and
admins are ever sent. The settings harness asserts the eight student events by name, and `communications.test.cjs` pins the list.

**Intermittent failures, resolved:** `teacher-course-content-browser` failed in most runs. All three causes were the harness's timing, fixed
with no assertion changed (22 of 22 runs pass afterwards):

- A full-page screenshot taken while a dialog was open resized the page past the phone breakpoint; the row swapped its ⋯ button and the
  closing dialog had nothing to hand focus back to. Screenshots are now viewport-only while a dialog is open.
- "The same name sends nothing" pressed Enter before the name box had focus. It now waits for the focus.
- The chapter drag started while the lesson move was still saving, which the screen ignores. It now waits for the "moved" announcement.

Seen on the way, not changed: a real window crossing 767px while a row dialog is open (rotating a tablet) would leave the focus on the page
body when the dialog closes, for the same reason as the first point.

Fixture and setup changes (no assertion affected) are described in each commit.

## Changed for the move screen (`claude/move-student-v1`)

One assertion, in `teacher-settings-groups-browser`, step "Students: add from those with access...": the name of a student row's ⋯ menu is now "Actions for Synthetic student 1" (it was "Remove Synthetic student 1")
because the menu holds Move to another Group as well as Remove. The step still opens the menu, chooses Remove and asserts its question, Keep and Yes, remove as before. In `scripts/teacher-settings-groups.test.cjs`
the command list gains `transfer` and the line saying `transfer` is never called is removed, because the Students tab now sends it.

## Run of 2026-12-23 (`claude/harness-fixes-v1`, after the CSP was enforced)

Fixed, no assertion changed: `teacher-lesson-editor-browser` failed about half its runs, with or without the CSP change. It set a file on the hidden input while the screen was still busy with a save, and the input ignores it. It now waits for the pick button to be enabled (10 of 10 runs pass).

Left for the owner of the design checks: `exams-ui-browser` stops at "44px targets", New look, the paper exam's edit screen: an "All" button is 43x44. With that one check switched off locally (not committed), its 10 steps pass.

Environment, not staleness, on the owner's Linux machine: `account-browser-components` and `group-browser-components` need `playwright` and `esbuild` in one `LMS_BROWSER_RUNTIME` folder; `milestone1-browser` needs `EDULABS_BROWSER_TOOLS` pointing at such a folder. All three pass with that.

Not run: the design and language harnesses (`appearance`, `design-foundation`, `language`, `ui-batch-2`, `ui-quick-fixes`, `classic-visual-compare`) and `jitsi-web-build-browser`.
