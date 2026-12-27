<div align="center">

# EduLabs — Teacher UI Redesign

**Material You 3 Expressive redesign of the entire teacher, assistant & auth experience.**

![Scope](https://img.shields.io/badge/Scope-Teacher%20%2F%20Staff%20UI%20Only-356A20)
![Tests](https://img.shields.io/badge/npm%20run%20check-955%2F955%20Passing-7FD959)
![Locales](https://img.shields.io/badge/Languages-EN%20%2B%20AR%20(RTL)-256866)
![Themes](https://img.shields.io/badge/Themes-Light%20%2B%20Dark-191C17)

*Branch: `teacher-ui-redesign` · Base: `ui-base` · Zero backend or database changes*

</div>

---

## ⚡ TL;DR

We redesigned and QA-verified **every teacher/assistant and auth screen (30 approved screens)** into a calm, fast, **Material You 3 Expressive** interface — while keeping all data flows, routes, `data-tour` hooks, and tests green.

> **For AI assistants & collaborators:** Read [AI_HANDOFF.md](AI_HANDOFF.md) for the full screen-by-screen breakdown, design rules, and open Q&A items.

---

## ✨ What Changed

| Area | Summary |
| :--- | :--- |
| **Visual System** | Material You 3 Expressive palette seeded from the EduLabs logo, Android 17-inspired glass/surface options, rounded surfaces, zero black outlines or hard shadows. Classic design removed. |
| **Native In-App Controls** | Custom dropdowns, date/time pickers, segmented pills, switches, dialogs, and auto-hiding scrollbars — zero OS/browser pop-outs. |
| **Motion & Polish** | Trigger-extending profile dock & menus, sliding M3 segmented pill tabs (LTR & RTL), and smooth view swaps (`prefers-reduced-motion` respected). |
| **Form Safety** | Save buttons stay disabled (`cursor: not-allowed`) until something actually changes; leaving unsaved edits prompts a Save / Discard dialog. |
| **Copy & I18n** | Stripped filler/AI-sounding text in EN & AR, removed "Cairo time" UI hints, verified RTL/LTR & Light/Dark across Desktop (`1366×900`) and Phone (`390×844`). |
| **Walkthrough (Helper)** | Interactive mobile & desktop onboarding tours that open tabs as they guide — forced on first visit, skippable on replay, zero loops. |

---

## ✅ Approved Screens (30)

- **Auth (5):** Sign in · Sign up · Forgot password · Reset password · Teacher invitation
- **Home & Shell (1):** Desktop sidebar + extending profile dock · Mobile bottom bar · Teacher Home
- **Groups & Attendance (5):** Groups list · Group page (Sessions, unified Students/Report, Details) · Create a Group · Edit a Group · Take attendance (`Present` / `Not marked` / `Absent`)
- **Students & Courses (3):** Student detail · Courses list · Course page (`Content`, `Settings`)
- **Classwork (10):** Homework list · New/Edit Homework studio · Hand-ins · Correct homework · Exams list · New/Edit Exam studio · Correct exam · Paper marks
- **Settings, Notifications & Support (6):** Settings index · Account & Walkthrough · Language & appearance · Notification preferences · Notifications · Support (list, thread, new ticket)

---

## 💬 Open Q&A (Pending Partner Sign-Off)

Left out of final sign-off — see [AI_HANDOFF.md](AI_HANDOFF.md) for details:

1. **Students list** (`/teacher/students`) — global management & "moving to group" UX.
2. **Invite students** (`/teacher/students/invite`) — repeated sections/widgets to streamline.
3. **Lesson editor** (`/teacher/settings/courses/:courseId/lessons/:lessonId`) — part types (`Video/PDF`, `Homework`, `Exam`) need schema/API alignment.
4. **Live class & Board** (`/class/:sessionId`, `/class/:sessionId/board`) — preference is opening Jitsi in a new tab using Jitsi's built-in board; requires partner sign-off on existing `infra/jitsi` rules.

---

## 🧪 Verify Locally

```bash
npm run check   # 955/955 unit tests, architecture boundaries, typecheck, ESLint
```

UI rules & harness docs: [docs/ui/README.md](docs/ui/README.md) · [docs/ui/RULES.md](docs/ui/RULES.md) · [AI_HANDOFF.md](AI_HANDOFF.md)
