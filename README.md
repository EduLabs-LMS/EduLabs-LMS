# EduLabs

EduLabs is a learning platform for private teachers and the students they teach. Each teacher gets
their own private teaching space with courses, Groups, sessions, homework, exams and live online
classes. Students join a teacher's course with a link, and the teacher approves them.

It is built for teachers first. Most teachers use it on their phones, so every teacher screen is
designed phone-first. The whole app works in English and Arabic (right to left), in light and dark
themes, and in two looks: **Classic** (the original style) and **New** (a calmer style). Each person
picks their own in Settings.

> **Status:** EduLabs is in active development toward **V1**. It does not run with real teachers or
> students yet. Work happens on feature branches, and `main` is not the current code. See
> [Where things stand](#where-things-stand).

---

## Contents

- [What it does](#what-it-does)
- [Tech stack](#tech-stack)
- [How it is built](#how-it-is-built)
- [Repository layout](#repository-layout)
- [Getting started](#getting-started)
- [Database and migrations](#database-and-migrations)
- [Checks and tests](#checks-and-tests)
- [Deployment](#deployment)
- [Where things stand](#where-things-stand)
- [Documentation map](#documentation-map)
- [Contributing](#contributing)
- [Credits and origins](#credits-and-origins)

---

## What it does

**For teachers**

- **Home:** the next session, Take attendance, homework waiting to be corrected and a live exam,
  each one or two taps away.
- **Courses:** chapters and lessons. A lesson holds parts: a YouTube or Vimeo link or an uploaded
  video, PDFs and pictures. Course, lesson and part each have their own publish switch, and a lesson
  can be published with no parts at all.
- **Groups and sessions:** a Group is one class of students on a schedule, including every-other-week
  schedules. Teachers create and edit Groups, add, remove and move students, and take attendance with
  one tap per student.
- **Students:** every student with search and filters, join requests to approve into a Group or
  reject, one join link per course, and suspend or reactivate.
- **Homework:** a step-by-step wizard (multiple choice and essay questions, with picture answers),
  deadlines with optional late hand-in, retry rules, correcting one student at a time, and releasing
  grades.
- **Exams:** online exams with a separate time window for each Group, and paper exams where the
  teacher types each mark.
- **Reports:** no separate page. The numbers live where teachers already look: the Groups list, the
  Group page, the Students list, a student's page and the course page.
- **Live online classes:** a self-hosted Jitsi class inside EduLabs, with a whiteboard that only staff
  can draw on. Attendance marks the students who joined online.
- **Helper:** a short spotlight tour on each teacher page (the "?" button), shown on first sign-in and
  replayable from Settings.
- **Assistants:** staff who help a teacher, with the rights the teacher gives them.

**For students:** their courses, lessons, homework, exams and results, notifications (in the app and
by Web Push), Continue Learning, and their own language, theme and look.

**For the platform admin:** creating teacher spaces, sending teacher invitations by email, and a demo
teacher space that can be filled with realistic demo data, or cleared, with one button.

---

## Tech stack

| Part | What we use |
| --- | --- |
| App | [Next.js](https://nextjs.org/) (App Router), React, TypeScript, Tailwind CSS, Radix UI |
| Sign-in | [Firebase Authentication](https://firebase.google.com/docs/auth). The server checks every token with Firebase Admin. |
| Database | [Supabase](https://supabase.com/) PostgreSQL with Row Level Security. Every write goes through a database function. |
| Files | Supabase Storage, with short-lived signed links |
| Email | [Brevo](https://www.brevo.com/) for invitations, password reset and other branded email |
| Live classes | Self-hosted [Jitsi Meet](https://jitsi.org/) with a TURN server |
| Hosting | Docker on a VPS behind [Caddy](https://caddyserver.com/), with Cloudflare in front |
| Background jobs | A small Node worker for reminders, Web Push and cleanup |

Node.js **24.12 or newer** is required.

---

## How it is built

One Next.js deployment with three code layers that are kept apart on purpose:

- **`frontend/`:** what people see: components, screens, hooks and the browser's API client.
- **`server/`:** server-only code: route handlers, services, database access and integrations.
- **`shared/`:** types, constants and small pure helpers used by both.
- **`app/`** puts pages together and exposes thin API routes that call into `server/`.

`npm run check:boundaries` fails the build if one layer reaches into another the wrong way.

**The security model, in short:**

- The **database decides who may do what**, not the menu or a role badge. Teaching spaces
  (organizations) are separate tenants, and a teacher in one space has no rights in another.
- The browser reads only the tables the app needs and **writes nothing directly**. Every change goes
  through a checked database function.
- Read rules work out "what may this person see" once per query, not once per row, so lists stay fast
  as data grows.
- Firebase proves who someone is, and Supabase maps that identity to a profile. An email address
  never grants access by itself.
- Privileged keys (the Supabase service key, the Web Push private key and Firebase Admin credentials)
  never reach the browser. Only the server and the worker hold them.
- Same-origin checks, request size limits and ID validation run on every API route.

The full map is in [docs/ai/ARCHITECTURE.md](docs/ai/ARCHITECTURE.md) and
[docs/architecture.md](docs/architecture.md).

---

## Repository layout

```
├── app/          # Next.js pages and API routes (thin)
├── frontend/     # UI components, screens, hooks, browser API client
├── server/       # Handlers, services, database access, integrations (server only)
├── shared/       # Types, constants and pure helpers used by both sides
├── supabase/     # Migrations, seed data, SQL tests and admin scripts run by hand
├── infra/        # Docker build, Caddy, deploy scripts, worker, monitoring, Jitsi setup
├── scripts/      # Test runners, checks and tooling
├── docs/         # Project docs; docs/ai/ is the current source of truth
├── public/       # Static files
└── prisma/       # Retired schema from the original project (see Credits and origins)
```

---

## Getting started

### 1. Install

```bash
git clone https://github.com/EduLabs-LMS/EduLabs-LMS.git
cd EduLabs-LMS
git checkout <the branch you are working on>   # see "Where things stand"
npm install
```

### 2. Configure

Copy `.env.example` to `.env.local` and fill it in. The comments in that file explain every value.
The main ones:

| Setting | What it is |
| --- | --- |
| `NEXT_PUBLIC_AUTH_BACKEND=firebase-staging` and `LMS_DATA_BACKEND=supabase-staging` | Turns on the current Firebase and Supabase app. A production build refuses any other value. |
| `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` | Your Supabase project's public URL and publishable key |
| `NEXT_PUBLIC_FIREBASE_*` | Your Firebase web app's settings |
| `GOOGLE_APPLICATION_CREDENTIALS` | Path to a Firebase Admin key file kept **outside** the repo |
| `APP_ORIGIN` | The exact address the app runs at, for example `http://localhost:3000` |
| `BREVO_API_KEY`, `AUTH_EMAIL_FROM` | Email sending. Without them, invitation links can still be copied. |
| `INVITATION_LINK_KEY` | A long random secret that invitation links are made from |

Never commit real keys, and never put a secret in a `NEXT_PUBLIC_` variable, because those are sent
to the browser. The worker and deployment settings have their own examples in `infra/*.env.example`.

### 3. Run

```bash
npm run dev        # http://localhost:3000
```

On Windows, the npm scripts load a small fix for running the project from an exFAT drive
(`scripts/windows-filesystem.cjs`). Linux and macOS are unaffected.

---

## Database and migrations

- Migrations live in `supabase/migrations/` and are applied in order. `supabase/seed.sql` holds
  development fixtures only. Never use real people's records as fixtures.
- Each migration has exactly one line in `scripts/migrations.sha256`, so a changed file is caught.
- A migration is written and tested on a disposable local PostgreSQL first, then applied to the
  development database after review. The staging server keeps a pinned list of approved migrations
  and refuses an image whose migrations don't match it.
- Every feature that stores data also extends the demo seed and
  [docs/ai/DEMO_DATA.md](docs/ai/DEMO_DATA.md).
- Admin scripts that are run by hand, such as creating the first platform admin or provisioning a
  space, are in `supabase/manual/`.

More: [docs/database-architecture.md](docs/database-architecture.md) and
[docs/database-operations.md](docs/database-operations.md).

---

## Checks and tests

```bash
npm run check                    # unit and backend tests, layer boundaries, TypeScript, lint
npm run build                    # production build (also checks the layer boundaries)
npm run test:exam-sql:postgres   # SQL suites and concurrency tests on a disposable local PostgreSQL
npm run test:security-smoke      # runtime security checks against a local production build
```

- The SQL runner builds the migrated, seeded database once and runs every suite in its own copy, in
  parallel. While working, run only the suites you touched (`LMS_SQL_ONLY`), and run the full set
  once before you push.
- The SQL tests only ever use a local disposable database, never a hosted Supabase project.
- Browser tests drive the real teacher and student screens with test data. Each feature's browser test
  is listed in [docs/ai/TESTING.md](docs/ai/TESTING.md).

---

## Deployment

Staging runs on a VPS with Docker Compose (`compose.yaml`): the app, Caddy for HTTPS, and the
notification worker. Each container is locked down, with a read-only file system, no extra privileges
and memory and CPU limits. Images are tagged by commit, so rolling back means starting the previous
image.

- `infra/build.sh` and `infra/build-config.cjs` build the image and refuse an unsafe configuration.
- `infra/deploy.sh` deploys a tagged image.
- `infra/monitor.sh` and its systemd timer watch the app's health.
- `infra/jitsi/` holds the live class server setup, and its README is the runbook.

See [docs/pre-vps-deployment.md](docs/pre-vps-deployment.md),
[docs/platform-admin-staging-release.md](docs/platform-admin-staging-release.md) and
[docs/ai/ONLINE_CLASS_RUNBOOK.md](docs/ai/ONLINE_CLASS_RUNBOOK.md).

---

## Where things stand

**V1** means: the teacher app is finished with no "Coming soon" left, the Helper tour, our own
password reset page and email, and pre-launch work (a full Arabic pass, a security review and a
production migration plan). The live checklist is [docs/ai/V1.md](docs/ai/V1.md).

- **Branches:** feature work branches from `claude/teacher-v1` and is merged back only after the owner
  approves it. `main` holds an older state and is not merged into until V1.
- **Backend audit:** a full audit of the database found issues, and they are being fixed one track at
  a time before V1. The list is [docs/ai/audit/FIX_LIST.md](docs/ai/audit/FIX_LIST.md), and each fix
  has a write-up in [docs/ai/fixes/](docs/ai/fixes/).
- **After V1:** teacher websites, class recordings, WhatsApp messages to parents, video protection,
  plan and billing tools, and a final polish of the UI.

---

## Documentation map

Start with [CLAUDE.md](CLAUDE.md), then the files it lists in `docs/ai/`:

| File | What it covers |
| --- | --- |
| [V1.md](docs/ai/V1.md) | What V1 means, and the checklist |
| [PROJECT_STATE.md](docs/ai/PROJECT_STATE.md) | What is built, and on which branch |
| [ARCHITECTURE.md](docs/ai/ARCHITECTURE.md) | The code layers and the security model |
| [DECISIONS.md](docs/ai/DECISIONS.md) | Product and technical decisions, with reasons |
| [TEACHER_UI_SPEC.md](docs/ai/TEACHER_UI_SPEC.md) | Every teacher screen and what it does |
| [TESTING.md](docs/ai/TESTING.md) | How to test each feature |
| [HANDOFF.md](docs/ai/HANDOFF.md) | Notes for whoever picks up the work next |

The older files directly in `docs/` describe earlier milestones. Where they disagree with `docs/ai/`,
`docs/ai/` is right.

---

## Contributing

EduLabs is built by a small team, and the repository doesn't take outside contributions yet.

For team members:

- Branch from the branch you were given, keep one feature or fix per branch, and open a pull request.
  Nothing is merged, deployed or migrated without the owner's approval.
- UI work by the design partner goes through the `ui-base` branch and the rules in its `docs/ui/`.
- Keep the three code layers apart, add tests with every change, and run `npm run check` before you
  push.
- Never weaken a database rule to make a screen work. Fix the screen instead.

---

## Credits and origins

Made by **Mohamed Tamer Mohamed** and **Mohamed Ahmed Yehia**, who created EduLabs' original visual
design.

EduLabs started from the open-source
[learning-management-system](https://github.com/shounoop/learning-management-system) by
[shounoop](https://github.com/shounoop), released under the MIT license. It has since been rebuilt on
Firebase and Supabase. The code left over from that project (Clerk, Prisma, Mux and UploadThing) is
retired, isn't used by the current app, and will be removed.
