# EduLabs Teacher/Staff UI & UX Redesign — AI Handoff

> **Branch:** `teacher-ui-redesign` (branched from `ui-base`, HEAD on GitHub)
> **Scope:** UI-only redesign for teachers, assistants, and shared auth/account flows.

---

## Scope & Guardrails

- **Target audience:** Every screen for **teachers, assistants, and shared auth/account flows** (anyone who is not a student and not a platform admin). Student-facing screens and platform-admin screens were NOT touched on this branch.
- **UI-only:** Zero changes to `server/`, `supabase/`, `shared/contracts/`, `app/api/`, `middleware.ts`, `next.config.js`, `infra/`, or `package.json`. All data flows, routes, `data-tour` hooks, and tests remain intact.
- **Verification:** `npm run check` passed (**955/955** unit tests, architecture boundaries, `tsc --noEmit`, **0** ESLint errors).
- **Design system & UX rules applied globally:**
  - Rebuilt around **Material You 3 Expressive** seeded from the EduLabs logo palette, with Android 17-inspired glass/surface personalization (Classic design removed; desktop-only settings shown only on desktop, mobile-only settings shown only on mobile, visual setting previews added).
  - **100% native in-app controls:** Custom in-app dropdowns, date/time pickers, segmented controls, switches, dialogs, and an auto-hiding frame scrollbar — no OS/browser pop-outs.
  - **Lightweight animations everywhere:** Trigger-extending pop-out menus & profile dock, sliding pill indicators for M3 segmented tab bars (LTR & RTL), and `.d-view-swap` transitions (`prefers-reduced-motion` respected).
  - **Global form safety rule:** Save buttons stay disabled (`cursor: not-allowed`) until a field actually changes; leaving an edited view triggers a Save / Discard confirmation dialog (`useUnsavedChanges`).
  - **Copy & localization cleanup:** Stripped self-explanatory/AI-sounding filler text across English and Arabic; removed "Cairo time" UI hints; full RTL/LTR and Light/Dark parity verified across Desktop (`1366×900`) and Phone (`390×844`).
  - **Interactive walkthrough (Helper):** Rebuilt for both mobile (teaches swipe-up/tap profile dock and opens each tab as it tours) and desktop; forced on first visit, skippable on manual replay, no post-completion loop.

---

## Approved Screens (30 — Reviewed & QA-Verified across EN/AR, Light/Dark, Desktop/Phone)

- **Auth & Onboarding (5):** Sign in, Sign up (confirm password reveal + 8+ chars with a number), Forgot password, Reset password, Teacher invitation.
- **Core Navigation & Home (1):** Shared desktop sidebar + permanent 4-corner frame + extending profile dock, mobile bottom bar, Teacher Home (Updates section removed).
- **Groups & Attendance (5):** Groups list, Group page (Sessions + unified Students/Report tab with student TL;DR rows + Details; Invite/Add Session moved to mobile header), Create a Group (capacity removed), Edit a Group, Take attendance (Present / Not marked / Absent 3-way control).
- **Students & Courses (3):** Student detail (KPI cards, unified tabs, dynamic Back navigation to wherever it was opened from), Courses list, Course page (Content & Settings tabs; Course Results removed).
- **Classwork — Homework & Exams (10):** Homework list, New/Edit Homework (2-column M3E studio with clickable validated steps, live Student Preview, vertical optional A/B/C/D answer rows, Duplicate question), Homework hand-ins (top KPI cards), Correct homework (connected M3 segmented pill tabs), Exams list, New/Edit Exam (matching 2-column M3E studio with Choice/Number/Essay Student Preview), Correct exam (online), Exam marks (paper).
- **Settings, Notifications & Support (6):** Settings index, My account & Walkthrough, Language & appearance, Notifications preferences (moved into Settings), Notifications list, Support (full M3E list, ticket detail thread, and new ticket dialog).

---

## Open Q&A Items (Need Partner & Backend/Product Alignment — Left Out of Final Sign-Off)

1. **Students list (`/teacher/students`):** Needs product alignment on how global student management and "moving to group" should work before finalizing the UI.
2. **Invite students (`/teacher/students/invite`):** Currently has overlapping/repeated sections and widgets (e.g., duplicate attendance/widget placement); needs agreement on the exact invite flow before finalizing.
3. **Lesson editor (`/teacher/settings/courses/:courseId/lessons/:lessonId`):** Redesigned into a 2-column studio, but the product goal is to let teachers choose each part's type: (a) Video/PDF material, (b) Homework (tied to the lesson, while keeping standalone homework possible), or (c) Exam (tied to the lesson, while keeping standalone exams possible). Needs backend schema/API alignment with the partner.
4. **Live class & Live class board (`/class/:sessionId`, `/class/:sessionId/board`):** The product preference is for clicking a live class link to open Jitsi directly **in a new tab** (rather than embedded inside our website) and to use **Jitsi's built-in whiteboard** instead of the separate `/board` page. Left unchanged for now because `infra/jitsi` and `scripts/live-class.test.cjs` explicitly enforce embedded framing and disable Jitsi's whiteboard (2026-11-14 rule); needs partner sign-off and backend/infra updates to switch.

---

## Instructions for AI Assistants Continuing This Branch

1. Read [README.md](README.md), [docs/ui/README.md](docs/ui/README.md), and [docs/ui/RULES.md](docs/ui/RULES.md) before editing UI code.
2. Keep changes **UI-only** unless the partner explicitly approves backend/infra changes for Q&A items #3 or #4.
3. Run `npm run check` after changes and verify in **EN/AR**, **Light/Dark**, and **Desktop/Phone** (`1366×900` & `390×844`).
4. Do not reintroduce native browser dropdowns/pickers, hard black borders, or self-explanatory filler copy.
