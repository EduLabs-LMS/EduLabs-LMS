# EduLabs UI guide

For a front-end developer who is new to this repository. Start here, then read [RULES.md](RULES.md) (the rules every UI pull request
follows). Questions: ask MT.

Your branch starts from `ui-base`. It is exactly what staging runs, with every finished backend track inside it.
You run the screens with [path 1](#path-1-the-real-screens-with-fictional-data-no-secrets-no-backend): real screens, fictional data, no
secrets. Path 2 (the full app with sign-in) stays closed for now.

## What EduLabs is

- A learning platform for private teachers and small teaching teams, in English and Arabic.
- A teacher builds **Courses** (Chapters → Lessons → parts) and teaches them to **Groups** of **Students**.
- A Group meets in **Sessions**. A Session is in a room or online in the built-in live class. Attendance is taken per Session.
- Students do **homework** inside Lessons and sit **exams**. The teacher corrects and releases the marks.
- A teaching space has an owner, sometimes a few staff, and its students. The platform admin creates teacher spaces.

**Teacher words.** Teacher screens say only: Course, Chapter, Lesson, Group, Session, Students (and homework, exam, attendance, Settings).
These words are **never shown to teachers** (they are database names): offering, enrolment/enrollment, segment, organization, tenant, slug,
program/programme, stage, module, roster, membership, and in Arabic منظمة, مؤسسة, وحدة, برنامج, مرحلة.
`scripts/helper.test.cjs` checks the Helper's words against this list. Check your own words by eye.

## Map of the screens

How to read the table:
- **Who:** T = teacher (staff of a space), S = student, A = platform admin.
- **Targets:** the `data-tour` names the Helper points at on that page. The source of truth is
  `frontend/features/teacher-helper/steps.ts`.
- **Harness:** the browser harness that renders the page (`npm run ui:harness -- <name>`; see [How to run it](#how-to-run-it)).
- **Allow-list:** `middleware.ts` lets only listed paths through, so a new page needs a backend track from us.
- **Shared component:** `app/(dashboard)/_components/` holds server components that several routes use.

### Teacher

| URL | Who | Route file | Main feature component | Targets (Helper) | Harness |
| --- | --- | --- | --- | --- | --- |
| `/home` | T | `app/(dashboard)/(routes)/home/page.tsx` → `app/(dashboard)/_components/teacher-home-pages.tsx` | `frontend/features/teacher-home/home-view.tsx` | menu, home-summary, next-session, take-attendance, unsaved-attendance, home-updates, help | teacher-home, teacher-helper |
| `/teacher/courses` | T | `app/(dashboard)/(routes)/teacher/courses/page.tsx` | `frontend/features/teacher-home/courses-view.tsx` | create-course, course-cards | teacher-home |
| `/teacher/settings/courses/<id>` (one Course) | T | `app/(dashboard)/(routes)/teacher/settings/courses/[courseId]/page.tsx` | `frontend/features/teacher-course/course-view.tsx`, `frontend/features/teacher-course/content-section.tsx` | course-results-switch, course-status, content-add-chapter, content-rows, course-settings | teacher-course-page, teacher-course-content |
| `/teacher/settings/courses/<id>/lessons/<id>` (Lesson editor) | T | `app/(dashboard)/(routes)/teacher/settings/courses/[courseId]/lessons/[lessonId]/page.tsx` | `frontend/features/teacher-course/lesson-editor.tsx` | lesson-details, lesson-parts, add-part | teacher-lesson-editor |
| `/teacher/groups` | T | `app/(dashboard)/(routes)/teacher/groups/page.tsx` | `frontend/features/teacher-groups/list-view.tsx` | create-group, group-filters, group-list | teacher-settings-groups, teacher-reports |
| `/teacher/groups/new` | T | `app/(dashboard)/(routes)/teacher/groups/new/page.tsx` | `frontend/features/teacher-groups/group-form.tsx` | group-name, group-place, weekly-times, group-course, save-group | teacher-settings-groups |
| `/teacher/groups/<id>` (one Group) | T | `app/(dashboard)/(routes)/teacher/groups/[groupId]/page.tsx` | `frontend/features/teacher-groups/group-view.tsx` | add-session, group-tabs, group-sessions, group-report-tab, edit-group | teacher-settings-groups, teacher-reports |
| `/teacher/groups/<id>/attendance/<id>` | T | `app/(dashboard)/(routes)/teacher/groups/[groupId]/attendance/[sessionId]/page.tsx` | `frontend/features/teacher-attendance/attendance-view.tsx` | status-bar, mark-all, student-search, student-rows, save-actions | teacher-attendance |
| `/teacher/students` | T | `app/(dashboard)/(routes)/teacher/students/page.tsx` | `frontend/features/teacher-students/students-view.tsx` | invite-students, join-requests, needs-attention-filter, student-filters, student-rows | teacher-students, teacher-reports |
| `/teacher/students/invite` | T | `app/(dashboard)/(routes)/teacher/students/invite/page.tsx` | `frontend/features/teacher-students/invite.tsx` | invite-panel, create-link | teacher-students |
| `/teacher/students/<id>` | T | `app/(dashboard)/(routes)/teacher/students/[studentId]/page.tsx` | `frontend/features/teacher-students/student-view.tsx` | student-access, student-groups, student-attendance, student-marks | teacher-students, teacher-reports |
| `/teacher/homework` | T | `app/(dashboard)/(routes)/teacher/homework/page.tsx` | `frontend/features/teacher-homework/homework-page.tsx` | new-homework, homework-to-correct, homework-list | teacher-homework |
| `/teacher/homework/new`, `/teacher/homework/<id>` | T | `app/(dashboard)/(routes)/teacher/homework/new/page.tsx`, `app/(dashboard)/(routes)/teacher/homework/[homeworkId]/page.tsx` | `frontend/features/teacher-homework/homework-wizard.tsx` | none | teacher-homework, ui-batch-2 |
| `/teacher/homework/<id>/correct` | T | `app/(dashboard)/(routes)/teacher/homework/[homeworkId]/correct/page.tsx` | `frontend/features/teacher-homework/correct-screen.tsx` | none | homework-correct |
| `/teacher/homework/<id>/students` | T | `app/(dashboard)/(routes)/teacher/homework/[homeworkId]/students/page.tsx` | `frontend/features/teacher-homework/students-screen.tsx` | none | ui-batch-2 |
| `/teacher/exams` | T | `app/(dashboard)/(routes)/teacher/exams/page.tsx` | `frontend/features/teacher-exams/exams-page.tsx` | new-exam, exams-to-correct, exams-list | exams-ui |
| `/teacher/exams/new`, `/teacher/exams/<id>` | T | `app/(dashboard)/(routes)/teacher/exams/new/page.tsx`, `app/(dashboard)/(routes)/teacher/exams/[examId]/page.tsx` | `frontend/features/teacher-exams/exam-wizard.tsx` | none | exams-ui |
| `/teacher/exams/<id>/correct`, `/teacher/exams/<id>/marks` | T | `app/(dashboard)/(routes)/teacher/exams/[examId]/correct/page.tsx`, `app/(dashboard)/(routes)/teacher/exams/[examId]/marks/page.tsx` | `frontend/features/teacher-exams/exam-correct.tsx`, `frontend/features/teacher-exams/paper-marks.tsx` | none | exams-ui |
| `/teacher/settings`, `/teacher/settings/account` | T | `app/(dashboard)/(routes)/teacher/settings/page.tsx`, `app/(dashboard)/(routes)/teacher/settings/account/page.tsx` | `frontend/features/teacher-settings/settings-index.tsx`, `frontend/features/teacher-settings/account-section.tsx` | settings-sections, space-name, walkthrough-again | teacher-settings-groups, teacher-helper |
| `/teacher/settings/language` | T | `app/(dashboard)/(routes)/teacher/settings/language/page.tsx` | `frontend/features/teacher-settings/frame-settings.tsx` (+ the two personalization settings) | settings-sections, settings-language, settings-appearance, settings-look | teacher-settings-groups, design-foundation |
| `/teacher/settings/notifications` | T | `app/(dashboard)/(routes)/teacher/settings/notifications/page.tsx` | `frontend/features/teacher-settings/notifications-section.tsx` | settings-sections, settings-notifications | teacher-settings-groups |
| `/class/<id>`, `/class/<id>/board` (live class) | T, S | `app/(dashboard)/(routes)/class/[sessionId]/page.tsx`, `app/(board)/class/[sessionId]/board/page.tsx` | `frontend/features/live-class/class-view.tsx`, `frontend/features/live-class/board.tsx` | none | live-class, live-class-board |

The frame and menu around every teacher page: `frontend/features/teacher-frame/teacher-frame.tsx`. The harnesses are teacher-home and
design-foundation.

**Groups pages.** You may redesign them freely. We are building the backend for **moving a student to another Group** in a separate track.
Its button and screen come later, inside your redesigned Groups pages. Leave room for a **"Move to another Group"** action on a student row
(the Students tab of `/teacher/groups/<id>`, and the row actions on `/teacher/students/<id>`).

**Placeholders.** `/teacher/create`, `/teacher/analytics` and `/teacher/programs` show a neutral placeholder,
`app/(dashboard)/_components/teacher-foundation-page.tsx`. They are not screens to design yet.

### Student

The student pages keep their approved design. Change them only when MT asks.

| URL | Who | Route file | Main feature component | Harness |
| --- | --- | --- | --- | --- |
| `/home` (a student's) | S | `app/(dashboard)/(routes)/home/page.tsx` → `app/(dashboard)/_components/website-pages.tsx` | `frontend/features/dashboard/student-home.tsx` | continue-learning, ui-quick-fixes |
| `/self-learning` | S | `app/(dashboard)/(routes)/self-learning/page.tsx` | `frontend/features/self-learning/self-learning-view.tsx` | continue-learning |
| `/search` | S | `app/(dashboard)/(routes)/search/page.tsx` | `app/(dashboard)/_components/website-pages.tsx` | none |
| `/courses/<id>`, `/courses/<id>/detail` | S | `app/(dashboard)/(routes)/courses/[courseId]/page.tsx`, `app/(dashboard)/(routes)/courses/[courseId]/detail/page.tsx` | `frontend/features/courses/course-detail.tsx` | ui-quick-fixes |
| `/courses/<id>/chapters/<id>` (a lesson) | S | `app/(dashboard)/(routes)/courses/[courseId]/chapters/[chapterId]/page.tsx` | `frontend/features/courses/lesson/lesson-tabs.tsx` | continue-learning, teacher-lesson-editor, language |
| `/group` (also `/groups`, `/sessions`, `/sessions-groups`) | S | `app/(dashboard)/(routes)/group/page.tsx` | `frontend/features/groups/group-roster-view.tsx` | none |
| `/exams`, `/exams/<id>` | S | `app/(dashboard)/(routes)/exams/page.tsx`, `app/(dashboard)/(routes)/exams/[examId]/page.tsx` → `app/(dashboard)/_components/website-exams.tsx` | `frontend/features/student-exams/exam-list.tsx`, `frontend/features/student-exams/exam-screen.tsx` | exams-student |
| `/notifications` | T, S | `app/(dashboard)/(routes)/notifications/page.tsx` | `frontend/features/notifications/notifications-view.tsx` | design-foundation, milestone1 |
| `/settings` | S | `app/(dashboard)/(routes)/settings/page.tsx` | `frontend/features/personalization/dashboard-form.tsx` | appearance, language |
| `/support` | T, S | `app/(dashboard)/(routes)/support/page.tsx` | `frontend/features/support/supabase-support-view.tsx` | appearance |
| `/access` (My requests) | S | `app/(dashboard)/(routes)/access/page.tsx` | `frontend/features/student-access/student-access.tsx` | student-access |
| `/join/<token>` (join link) | S | `app/join/[token]/page.tsx` | `frontend/features/student-access/student-access.tsx` | student-access, teacher-students |

### Sign-in and accounts

| URL | Who | Route file | Main feature component | Harness |
| --- | --- | --- | --- | --- |
| `/sign-in`, `/sign-up` | everyone | `app/(auth)/(routes)/sign-in/[[...sign-in]]/page.tsx`, `app/(auth)/(routes)/sign-up/[[...sign-up]]/page.tsx` | `frontend/features/auth/firebase-form.tsx` | sign-in |
| `/forgot-password`, `/reset-password` | everyone | `app/(auth)/(routes)/forgot-password/page.tsx`, `app/(auth)/(routes)/reset-password/page.tsx` | `frontend/features/auth/forgot-password.tsx`, `frontend/features/auth/reset-password.tsx` | password-reset |
| `/teacher-invitation` (a new teacher accepts) | new teacher | `app/teacher-invitation/page.tsx` | `frontend/features/teacher-invitation/invitation-view.tsx` | platform-admin |

### Platform admin (admin only, low priority)

| URL | Who | Route file | Main feature component | Harness |
| --- | --- | --- | --- | --- |
| `/platform-admin/teachers`, `/platform-admin/teachers/new`, `/platform-admin/teachers/<id>`, `/platform-admin/settings` | A | `app/platform-admin/teachers/page.tsx`, `app/platform-admin/teachers/new/page.tsx`, `app/platform-admin/teachers/[portalId]/page.tsx`, `app/platform-admin/settings/page.tsx` | `frontend/features/platform-admin/teachers-view.tsx`, `frontend/features/platform-admin/provision-form.tsx`, `frontend/features/platform-admin/portal-view.tsx`, `frontend/features/platform-admin/settings-view.tsx` | platform-admin |

## The shared parts

**Design components.** `frontend/components/design/`, imported from `@/frontend/components/design`. Use these before writing new styles:

| Component | What it is |
| --- | --- |
| `PageHeader` | The page title row: title, a line under it, one primary action, secondary actions, and the Helper's "?" |
| `Button`, `buttonClass` | Buttons in their variants; `buttonClass` gives a link the same look |
| `Card`, `CardHead`, `IconBadge`, `ListRow` | A boxed section, its heading, a round icon, a list row |
| `Dialog` | The modal dialog (Radix); a bottom sheet on phones |
| `ActionMenu` | The "more actions" menu on a row or a header |
| `Tabs` | Tabs with a sliding indicator (keyboard and RTL aware) |
| `Field`, `SearchField` | A labelled input with hint and error; the search box |
| `Select`, `Switch`, `SegmentedControl`, `ChoiceGroup` | The form controls |
| `StatusPill` | A small coloured status label (`Tone`: the colour) |
| `StickyActionBar` | The save/cancel bar that stays at the bottom while editing |
| `AttendanceBar` | Present / late / absent counts as one bar |
| `Avatar` | A person's picture or initials |
| `DateTile` | The day-and-month tile used in Session lists |
| `Countdown`, `useServerMinute` | A time left that follows the server's clock |
| `Icon` | The icon set (`IconName` lists the names) |
| `DesignSkeleton` | Loading placeholders |
| `TeacherSurface`, `useTeacherSurface` | Marks a page as a teacher surface so the New look applies |
| `Collapse` | Smooth grid-row expand/collapse that unmounts closed content cleanly |
| `useUnsavedChanges` | Guards unsaved edits when switching tabs or leaving the page, asking Save or Discard |
| `usePhone` | True on a phone-width screen |

**Frame and menu.** `frontend/features/teacher-frame/teacher-frame.tsx`:
- Desktop: the sidebar menu (`frontend/features/teacher-home/teacher-nav.tsx`).
- Phone: a 56 px header and the bottom tabs Home, Groups, Students and More.

**The Helper.** `frontend/features/teacher-helper/`:
- The "?" button: `help-button.tsx`.
- The tour box and spotlight: `helper.tsx`.
- Which page has which steps: `steps.ts`.
- "Show the walkthrough again": `walkthrough-again.tsx`.

A step points at an element by its `data-tour="…"` name. If the element is missing, the step is skipped.

**Two looks, two themes.** Every teacher screen works in both looks, each in light and dark:
- **Classic** and **New**: `<html data-design="classic|new">`. The New look applies only inside teacher (and sign-in) surfaces.
- **Light** and **dark**: the `dark` class on `<html>`.

**Where the CSS lives:**

| File | What it holds |
| --- | --- |
| `frontend/styles/design-tokens.css` | Every colour, size and font, as CSS variables named `--d-<name>`. Examples: `--d-canvas`, `--d-surface`, `--d-ink`, `--d-meta`, `--d-line`, `--d-accent`, `--d-target`, `--d-sidebar-width`. There is one block per look × theme, so components never hard-code a colour. |
| `frontend/styles/design-components.css` | The component classes, all prefixed `d-`: `.d-page`, `.d-card`, `.d-btn`, `.d-dialog`… |
| `frontend/styles/design-bridge.css` | Makes older Tailwind pages follow the tokens |
| `frontend/styles/appearance.css`, `frontend/styles/language.css` | Text size, contrast, motion and language-specific rules |
| `app/globals.css` | Tailwind's base and the app-wide rules |

Tailwind is available (`tailwind.config.js`), but teacher screens use the `d-` classes and tokens.

## Design rules

The full contract is [docs/ai/TEACHER_UI_SPEC.md](../ai/TEACHER_UI_SPEC.md); the decisions behind it are in
[docs/ai/DECISIONS.md](../ai/DECISIONS.md). In short:

- **Every screen works in both looks, light and dark, English and Arabic, phone and desktop.**
- **Calm phone rule:** list rows instead of boxed cards, one main action, generous spacing.
- **Touch targets:** at least **44 px**, measured by the screen matrix. TEACHER_UI_SPEC's component-system update (2026-11-06) set 44 px
  for every target. Phone actions and the Helper's "?" use **48 px**, as the calm phone rule asks.
- **Minimum text size:** 12 px.
- **Helper animation:**
  - The dim fades in over about 250 ms, in a soft dark green.
  - The spotlight glides over about 350 ms, ease-out.
  - The box rises 8 px in about 200 ms.
  - Transform and opacity only. Never confetti, bounce, pulsing or auto-advance.
  - `prefers-reduced-motion` gets plain fades only.
- **No fake data:** no fake numbers, fake success messages or buttons that do nothing.
- **Boards and screenshots:**
  - `docs/design/teacher-ui-v2/` holds the design boards (open the `.dc.html` files in a browser).
  - `docs/design/exams/`, `docs/design/homework-content/` and `docs/design/reports/` hold design notes.
  - `docs/design/screenshots/` holds the approved screenshots per feature.

## Languages and RTL

- **Every visible string** lives in `frontend/locales/en.ts`, with the same key in `frontend/locales/ar.ts` and the same `{placeholders}`.
  - Use it as `t('key')` from `useLanguage()`, or `<L id="key" />` (both in `frontend/components/language-provider.tsx`).
  - TypeScript refuses a key that is not in `en.ts`, and `ar.ts` must have every key.
  - `scripts/ui-hooks.test.cjs` also checks placeholders and keys built from templates.
  - Arabic plural forms zero, one and two may leave out `{count}`, because the word says the number.
- **User text** (a name, a title a teacher typed) inside a sentence goes in `<bdi dir="auto">…</bdi>`. Mixed Arabic and English then reads
  in the right order.
- **Use logical CSS:**
  - Write `margin-inline-start`, `padding-inline-end`, `inset-inline-start` and `text-align: start`, not left and right.
  - In Tailwind, write `ms-`, `me-`, `ps-`, `pe-`, `start-` and `end-`.
  - Icons that point (arrows, chevrons) flip in RTL.
- **Switching while you work:**
  - In the app: Settings → Language and appearance (`/teacher/settings/language`, or `/settings` for a student). Language, light or dark,
    and Classic or New are all there.
  - In the browser's DevTools, on `<html>`: set `lang="ar" dir="rtl"`, toggle the `dark` class, set `data-design="new"`. This changes
    the look only. The words change only through Settings.
  - Harnesses: `--matrix` shoots every combination (below).

## How to run it

You need **Node 24.12 or later** (`node -v`) and git.

```bash
git clone --branch ui-base https://github.com/EduLabs-LMS/EduLabs-LMS.git
```

```bash
cd EduLabs-LMS
```

```bash
npm ci
```

### Path 1: the real screens with fictional data (no secrets, no backend)

The browser harnesses (`scripts/*-browser.cjs`) build the real components with the real CSS and send every page and API request through
the real `middleware.ts`. A fictional server answers the requests. They click through each screen, check it, and save screenshots.

Do these once on a fresh machine:

```bash
npm run ui:harness -- setup
```

This installs Playwright into `.local/ui-runtime/` (git-ignored) and downloads its Chromium into Playwright's own cache
(`~/.cache/ms-playwright` on Linux, about 650 MB). On Linux, if Chromium complains about
missing system libraries, run `sudo .local/ui-runtime/node_modules/.bin/playwright install-deps chromium` once.

```bash
npm run ui:harness -- build
```

This is a production build with fictional public settings, needed for the fonts. It takes about a minute. Run it again only after a font
change. The harness compiles the CSS fresh from your sources on every run, so you do not rebuild after a CSS change.

Then run any harness:

```bash
npm run ui:harness -- teacher-home
```

```bash
npm run ui:harness -- teacher-settings-groups
```

- Each step prints PASS or FAIL.
- Screenshots land in `.local/<name>-browser/screenshots/`. The command prints the folder.
- `npm run ui:harness -- list` lists all harnesses.
- `--only '<regex>'` runs only the steps whose name matches.
- `--matrix` runs only the screen matrix: every look × theme × language × phone/desktop of that harness's screens, with a contrast,
  target-size and no-sideways-scroll check. Its pictures land in `.local/design-screens/<screen>/<look>-<theme>-<lang>-<size>.png`. The
  matrix exists for teacher-home, teacher-attendance, teacher-students, teacher-settings-groups, teacher-course-page and design-foundation.
- `LMS_CHROMIUM_EXECUTABLE=/path/to/chrome` uses your own Chrome instead of the downloaded one.

What path 1 cannot do:
- **Harnesses that need more than this:**
  - `jitsi-web-build` needs the live-class web build.
  - `continue-learning`, `language` and `appearance` need extra local builds (their first lines say which).
  - `public-website` belongs to the website feature, which is off for V1.
  - The others work with the steps above.
- **First run after a build:** a step that presses Escape right after opening a menu or sheet can fail once (the Arabic step or the
  Keyboard step of `teacher-home`). Run the harness again. Tell MT if it repeats.

### Path 2: the full app with sign-in (not for you yet)

**You work on path 1 for now.** Path 2 needs the server's Firebase Admin key (`FIREBASE_PRIVATE_KEY` below). Today dev, staging and every
other environment share one Firebase project, so that key controls every account on all of them. It is **never shared** until dev has its
own Firebase project. MT will tell you when path 2 opens. This section is here so you know what it will need.

Once it opens, it runs the real app against the **dev** project, and you need two things from MT:

1. The values for a `.env.local` file in the repository root (git-ignored; never commit it). These are the variable names. MT gives you
   the values:
   - `NEXT_PUBLIC_AUTH_BACKEND` (`firebase-staging`) and `LMS_DATA_BACKEND` (`supabase-staging`)
   - `NEXT_PUBLIC_FIREBASE_API_KEY`, `NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN`, `NEXT_PUBLIC_FIREBASE_PROJECT_ID`,
     `NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET`, `NEXT_PUBLIC_FIREBASE_MESSAGING_SENDER_ID`, `NEXT_PUBLIC_FIREBASE_APP_ID`
   - `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`
   - `APP_ORIGIN` (`http://localhost:3000`)
   - `FIREBASE_CLIENT_EMAIL` and `FIREBASE_PRIVATE_KEY`: the server's Firebase credential. **This one is a secret.** Keep it only in
     `.env.local`.
2. A **teacher account** on the dev project (an e-mail and password). Sign in with it.

Do not copy values from `.env.example`: they are only examples. The web app **never** gets the Supabase service-role key or any other
server secret beyond the Firebase credential above. If something seems to need one, ask MT.

```bash
npm run dev
```

Open `http://localhost:3000/sign-in`. The teaching space has demo content to work with: fake Groups, students, homework, exams and live
classes, all fictional. See [docs/ai/DEMO_DATA.md](../ai/DEMO_DATA.md). Never put real people's data in screenshots or fixtures.

### `npm run check`

Run it before every pull request. It runs:
- the whole fast test suite (`npm test`: about 950 tests, no browser, no database, a few minutes);
- `npm run check:boundaries` (server code never imports UI code; API routes only point at `server/http/`);
- `npm run typecheck` (TypeScript);
- `npm run lint` (ESLint).

The tests that most often catch a UI change:
- `scripts/helper.test.cjs`: every Helper step's `data-tour` target exists.
- `scripts/ui-hooks.test.cjs`: every translation key exists in both languages with the same placeholders, and every path this guide
  names exists.
- The feature tests in `scripts/` named after the screen (for example `scripts/teacher-settings-groups.test.cjs`). They often read the
  component source for a hook or a word.

The browser harnesses are not part of `npm run check`. Run the ones for the screens you changed.

## How to send work back

1. Branch from `ui-base`: `git switch -c ui/<topic> origin/ui-base`, for example `ui/groups-page`. One screen or one shared part per
   branch.
2. Keep a pull request small enough to review in about 30 minutes.
3. Open the pull request **into `ui-base`** (not `main`). The template asks for:
   - before and after screenshots in English and Arabic, Classic and New, light and dark, phone and desktop (`--matrix` makes them);
   - the hooks you kept or moved;
   - `npm run check` green.
4. The owner's chat reviews it, and MT approves the merge.
5. `ui-base` is updated with our finished backend tracks from time to time. To catch up, **merge** `ui-base` into your branch
   (`git merge origin/ui-base`). Do not rebase a branch someone else has pulled.

## Who to ask

MT, for anything: wording (especially Arabic), access, a new piece of data a screen needs, or whether something is in scope.
