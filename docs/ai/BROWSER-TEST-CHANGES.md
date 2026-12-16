# Browser harness changes (`claude/fix-15-browser-tests`)

Every assertion removed or changed while repairing the stale harnesses. Commits that removed the features:

- `d3451e5` (2026-10-24): clean teacher UI foundation (old teacher screens deleted).
- `0aa23b9` (2026-12-14): legacy exam route, frontend and locale keys deleted.
- `cdcd6ba` (2026-11-27): the Home placeholder slides deleted (one welcome slide).

"Related harness" names a harness for the newer screen. Its steps were **not** compared one by one with the removed ones.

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
| Teacher dashboard status totals have AA contrast | `d3451e5` | `AdminHome` gone. Related: `teacher-home-browser`. |
| Teacher title editor accepts text | `d3451e5` | `TitleForm` gone. Related: `teacher-course-content-browser`. |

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

Assigned assistant sees attendance but no configuration; teacher stream label and icon, unsafe URL rejection, save, refresh and meeting
clear; center mode and location save (the student-side check stays, set through the fixture); 409 stays visible; attendance save,
finalize and lock; teacher overflow and screenshots; teacher dashboard attendance summaries (`AdminHome`).
Related: `teacher-settings-groups-browser`, `teacher-attendance-browser`. Stream label and icon editing has no teacher screen now.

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
| `platform-admin` | Request keys without `spaceName` | With `spaceName` (the teaching space name is required) |

Fixture and setup changes (no assertion affected) are described in each commit.
