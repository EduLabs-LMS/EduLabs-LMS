# Learning Management System

A new multi-tenant Learning Management System built with Next.js, Firebase Authentication and Supabase PostgreSQL, reusing the original website's adapted frontend design.

> **Working on the UI?** Start with [the UI guide](docs/ui/README.md) and [the rules for UI changes](docs/ui/RULES.md).
> Bringing in a new version of the teacher UI: [docs/ui/UPDATING.md](docs/ui/UPDATING.md).

**Active direction:** no legacy data migration or Clerk identity linking. See [the new LMS Phase 2 plan](docs/new-lms-phase2.md) for completed functionality, verification and the next teacher-editor slices.

The frontend and backend have distinct code layers within one Next.js deployment. See [the architecture guide](docs/architecture.md) for request flow, dependency rules, and how to add features.

The new multi-teacher Supabase database foundation is documented in
[database architecture](docs/database-architecture.md). Versioned SQL is in
`supabase/migrations/`, development fixtures in `supabase/seed.sql`, and executable
RLS checks in `supabase/tests/authorization.sql`. Typed browser/server Supabase
clients use the public URL and publishable key from `.env.local` (see `.env.example`).
The website signs in with Firebase and reads Supabase. A build without `NEXT_PUBLIC_AUTH_BACKEND=firebase-staging` serves nothing but the health check.

[Live Demo](https://lms.shounoop.vercel.app)

---

## Table of Contents

- [Learning Management System](#learning-management-system)
  - [Table of Contents](#table-of-contents)
  - [Features](#features)
  - [Tech Stack](#tech-stack)
  - [Getting Started](#getting-started)
    - [Prerequisites](#prerequisites)
    - [Installation](#installation)
    - [Environment Variables](#environment-variables)
    - [Database Setup](#database-setup)
    - [Running Locally](#running-locally)
  - [Database Schema](#database-schema)
  - [Folder Structure](#folder-structure)
  - [Contribution](#contribution)
  - [License](#license)
  - [Contact \& Links](#contact--links)

---

## Features

- Sign-in with Firebase Authentication; permissions in PostgreSQL (row-level security)
- Courses, lessons and lesson parts, with video, notes and files
- Homework and exams, correction and grades
- Groups, attendance, live classes and notifications

---

## Tech Stack

- **Frontend:** Next.js, React, Tailwind CSS, Radix UI
- **Backend:** Next.js API routes
- **Sign-in:** Firebase Authentication
- **Database and files:** Supabase (PostgreSQL, Storage)
- **Other:** Zustand, Zod, React Hook Form

---

## Getting Started

### Prerequisites
- Node.js 24.12 or newer
- A Firebase project and a Supabase project (development)

### Installation

```bash
git clone https://github.com/shounoop/learning-management-system.git
cd learning-management-system
npm install
```

### Environment Variables

Copy `.env.example` to `.env.local` and fill in your own project's values. See
[database operations](docs/database-operations.md) for applying migrations.

### Running Locally

```bash
npm run dev
```

On Windows, the npm scripts preload a narrow filesystem compatibility fix for
exFAT drives: Node reports `EISDIR` when reading a non-symlink, while Next.js expects
`EINVAL`. The fix verifies that the path is not a link before normalizing this error;
other errors are preserved. This avoids the [known exFAT build issue](https://github.com/vercel/next.js/discussions/38785)
when running this checkout on `D:`. Linux/macOS behavior is unchanged.

---

## Database Schema

The schema is the SQL in `supabase/migrations/`. See [database architecture](docs/database-architecture.md).

---

## Folder Structure

```
├── app/             # Next.js routing, server composition, and API adapters
├── frontend/        # Components, feature views, hooks, and browser API client
├── server/          # HTTP handlers, services and integrations
├── shared/          # Presentation contracts, constants, and pure utilities
├── supabase/        # Migrations, seed and SQL tests
├── public/          # Static assets (images, icons)
├── scripts/         # Utility scripts and validation
├── docs/            # Architecture and development guidance
```

Run `npm run check` for backend/architecture tests, dependency checks, TypeScript,
and lint. Run `npm run build` to validate a production build; it also enforces
the frontend/backend boundaries.

See the [operations guide](docs/database-operations.md).
`npm run test:lms-http` checks anonymous/token API boundaries; the opt-in
`npm run test:lms-load` requires dedicated real development sessions.

---

## Contribution

Dependency remediation is documented in the [security report](docs/dependency-security-report.md)
and [complete advisory inventory](docs/dependency-advisory-inventory.md).
Contributions are welcome! Please open an issue or submit a pull request.

---

## License

MIT

---

## Contact & Links

- Author: [shounoop](https://github.com/shounoop)
- [Project Repository](https://github.com/shounoop/learning-management-system)
- [Live Demo](https://lms.shounoop.vercel.app)
