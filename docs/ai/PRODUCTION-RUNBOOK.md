# Production runbook

The order of work for the first production release: **rehearse on a throwaway project, then do the real run**. Nothing here has been run,
and it gives no permission: every step marked **owner** needs the owner's yes at that moment.

Background (what each migration does, the dev comparison query, the md5 table, what can go wrong) is in `PRODUCTION-MIGRATIONS.md`. Where
the two differ, this file is newer. Jitsi itself is in `ONLINE_CLASS_RUNBOOK.md`.

Placeholders, filled in once. Never write a password or key into Git, a chat or a command line.

| Placeholder | Meaning |
| --- | --- |
| `<REF>` | Supabase project ref (the rehearsal one in part B, the production one in part C) |
| `<FB_PROJECT>` | Firebase project ID for this environment |
| `<ORIGIN>` | the address people open, exactly: `https://host`, no path, no trailing slash |
| `<SHA>` | the release commit |

## A. Release gates before anything (both runs)

All must be true. A "no" stops the release.

1. **owner:** the branch chain is reviewed and merged, and one commit `<SHA>` is chosen. Database and app both come from it.
2. On a clean Linux checkout of `<SHA>`:

```bash
git status --short                 # prints nothing
git rev-parse HEAD                 # <SHA>
node scripts/verify-migrations.cjs # "migration check ok: N files ..." and <SHA>; anything else: stop
npm ci
npm run check                      # tests, boundaries, types, lint
node scripts/exam-sql-local.cjs --postgres   # the full local SQL run, once (TESTING.md)
npm audit --omit=dev               # no critical or high that SECURITY-REVIEW-V1.md does not already list
```

3. The production image builds (part D2) from `<SHA>`.
4. **owner:** the open items in `SECURITY-REVIEW-V1.md` are accepted or fixed (at the time of writing: the zod advisory M-2, the inline-script
   allowance in the CSP, header gaps L-2).
5. **owner:** decided: the production host (see D3 about sharing the staging host), the production address, the Firebase project, a backup plan
   that fits real customers (daily backups or point-in-time recovery), and where alerts go.

## B. Rehearsal on a throwaway Supabase project

Purpose: find what differs between the local stand-in and hosted Supabase (Storage, sign-in tables, default permissions, third-party sign-in).

1. **owner:** create a Supabase project (PostgreSQL 17, same region as production) named so nobody can mistake it, e.g. `edulabs-rehearsal`.
2. **owner:** create a throwaway Firebase project (or use a non-production one that holds no real people).
3. Do **C2, C3 and C4** with the rehearsal `<REF>` and `<FB_PROJECT>`, timing them.
4. Run the rollback-only suites, one at a time. Each ends in `rollback`. Some expect local test data: write down which ones cannot run on an empty
   project.

```bash
for s in authorization direct-access-closed hardening firebase-identity legacy-exams-dropped website-off cleanup trusted-issuers; do
  echo "== $s"; psql -X -v ON_ERROR_STOP=1 -f "supabase/tests/$s.sql" </dev/null || echo "FAILED $s"
done
```

   Never run the `*-before.sql` files (some commit), `*-after.sql`, the benchmarks or `local-bootstrap.sql`.
   `trusted-issuers` may expect the seeded rows that C4 switched off.
5. Run the app against the rehearsal (D1, D2 on a private machine or port) and do **D7** with test accounts. The point is to prove C1's Firebase
   settings do not break sign-up, sign-in or the three uploads.
6. **owner:** record the results and timings, then **delete** the rehearsal Supabase and Firebase projects and their keys.

**Gate to part C:** C2 to C4 ran with no manual repair, every difference from the dev comparison is explained, and D7 passed.

## C. The database and the providers

### C1. Firebase: a separate production project (**owner**, console)

| Setting | Value | Why |
| --- | --- | --- |
| Project | new, used by production only | dev and staging must not share it |
| Sign-in providers | Email/Password and Google | what the app offers |
| **New user sign-up** | **leave ON** | students create their account in the app (`createUserWithEmailAndPassword`). Turning it off stops registration. |
| Email enumeration protection | on | A9-01 |
| One account per email address | on | stops "register the victim's address first" (M-5) |
| Authorised domains | the host of `<ORIGIN>` and `<FB_PROJECT>.firebaseapp.com`; remove `localhost` | |
| Web API key, **API restrictions** | Identity Toolkit API and Token Service API only | |
| Web API key, **application (HTTP referrer) restriction** | **none** | the server calls Identity Toolkit with this key and sends no referrer (avatar, homework and exam uploads). A referrer restriction breaks all three. |
| App Check | **do not enforce** | the code does not initialise App Check; enforcing it blocks every sign-in |
| Quotas | lower sign-up and password-mail quotas | A9-01 |
| Service account | one new private key, saved only on the server as `/etc/edulabs/firebase-admin.json` | |

Write down what the console shows, with the date, in `docs/ai/`. The last two "none / do not enforce" rows are limits of today's code, not goals:
changing either needs a code change first.

### C2. Supabase project settings (**owner**, dashboard)

1. New project, PostgreSQL 17. Choose the backup plan.
2. Authentication: **"Allow new users to sign up" OFF**, and no Supabase sign-in provider enabled.
3. Authentication, third-party auth: add Firebase with `<FB_PROJECT>`.
4. Data API: expose only what dev exposes. Never `private`.
5. Role timeouts (SQL editor), equal to dev:

```sql
alter role authenticated set statement_timeout = '8s';
alter role anon set statement_timeout = '3s';
alter role authenticator set statement_timeout = '8s';
alter role authenticator set lock_timeout = '8s';
notify pgrst, 'reload config';
```

### C3. Apply the migrations

Connect with the project ref inside the settings, so the loop cannot hit another database. The password goes in `~/.pgpass` (mode 600).

```bash
export REF='<REF>'
export PGHOST="db.$REF.supabase.co" PGPORT=5432 PGUSER=postgres PGDATABASE=postgres PGSSLMODE=require
# No IPv6 on this machine? Use the session pooler instead: PGHOST=<region pooler host from the dashboard> PGUSER="postgres.$REF"
psql -XAt -c "select current_user, version()"
```

The target must be empty. This must print `0`:

```bash
psql -XAt -c "select count(*) from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname in ('public','private') and c.relkind in ('r','v','p')"
psql -X -v ON_ERROR_STOP=1 -c "create schema if not exists supabase_migrations; create table if not exists supabase_migrations.schema_migrations (version text primary key, statements text[], name text);"
```

Apply. The order and the transaction mode come from the check script, which prints nothing if any file is wrong, missing or unpinned. Do **not**
use `supabase db push` or `db reset`, and never load `supabase/seed.sql` (development identities).

```bash
set -euo pipefail
list=$(node scripts/verify-migrations.cjs --list)     # stops here if the check fails
while read -r ver name mode; do
  f="supabase/migrations/${ver}_${name}.sql"
  [ "$(psql -XAt -v ON_ERROR_STOP=1 -c "select count(*) from supabase_migrations.schema_migrations where version='$ver'" </dev/null)" = 1 ] && continue
  rec="insert into supabase_migrations.schema_migrations(version,name) values('$ver','$name')"
  if [ "$mode" = own ]; then
    psql -X -v ON_ERROR_STOP=1 -f "$f" </dev/null && psql -X -v ON_ERROR_STOP=1 -c "$rec" </dev/null
  else
    psql -X -v ON_ERROR_STOP=1 -1 -f "$f" -c "$rec" </dev/null
  fi || { echo "STOP: failed at $ver $name"; break; }
  echo "applied $ver $name"
done <<<"$list"
psql -XAt -c "select count(*), max(version) from supabase_migrations.schema_migrations"
```

The count must equal the number `verify-migrations.cjs` reports, and the version must be the last file's. Stop at the first failure; do not
repair by hand. One gap: if an `own` file succeeds and the connection drops before its history row is written, check that its objects exist and add
only the row. On an empty project the simplest recovery is to delete the project and start again.

Then check: the checkpoints in `PRODUCTION-MIGRATIONS.md` step 4 (counts up to file 76), the md5 list (step 5) and the dev comparison query
(step 6). Compare with dev only after confirming which files dev has; a file that only one side has shows up as differences. **A difference in
permissions is a stop.**

### C4. Trusted issuers, before anybody signs in

A fresh database trusts the **old** Firebase project and the **dev** Supabase sign-in until this runs.

```bash
export FB_PROJECT='<FB_PROJECT>'
psql -X -v ON_ERROR_STOP=1 -v fb="$FB_PROJECT" <<'SQL'
begin;
insert into private.trusted_issuers(issuer,provider,audience,require_verified_email,note)
  values ('https://securetoken.google.com/' || :'fb', 'firebase', :'fb', true, 'this environment');
update private.trusted_issuers set active=false where issuer <> 'https://securetoken.google.com/' || :'fb';
commit;
SQL
psql -XAt -c "select issuer, provider, active from private.trusted_issuers order by 1"
```

**Gate:** exactly one row is active, and it is `<FB_PROJECT>`.

## D. The application

### D1. Settings

All files live in `/etc/edulabs/`, mode 600, owner root. Start from the `infra/*.env.example` files. Secrets are **new for production**; none is
copied from staging except the Jitsi ones.

**`public.env`** (build time; public values, fixed into the image, so production needs its own image):

```
NEXT_PUBLIC_FIREBASE_API_KEY=
NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN=<FB_PROJECT>.firebaseapp.com
NEXT_PUBLIC_FIREBASE_PROJECT_ID=<FB_PROJECT>
NEXT_PUBLIC_FIREBASE_APP_ID=
NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET=
NEXT_PUBLIC_FIREBASE_MESSAGING_SENDER_ID=
NEXT_PUBLIC_FIREBASE_MEASUREMENT_ID=
NEXT_PUBLIC_SUPABASE_URL=https://<REF>.supabase.co
NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY=sb_publishable_
```

**`web.env`** (run time):

```
APP_ORIGIN=<ORIGIN>
PASSWORD_RESET_CLIENT_IP_HEADER=cf-connecting-ip     # only right behind Cloudflare; the deploy check refuses anything else
INVITATION_LINK_KEY=                                 # new, 32+ random characters (openssl rand -base64 48); back it up, changing it kills open invitation links
BREVO_API_KEY=
AUTH_EMAIL_FROM=                                     # a sender Brevo has verified for the production domain
LIVE_CLASS_PROVIDER=jitsi
LIVE_CLASS_URL=https://<meet host>
LIVE_CLASS_APP_ID=                                   # the Jitsi server's JWT_APP_ID
LIVE_CLASS_SECRET=                                   # the Jitsi server's JWT_APP_SECRET (64+ characters)
PUSH_VAPID_PUBLIC_KEY=                               # empty while push is off
```

The four `LIVE_CLASS_*` lines are read when the app runs; the class buttons and the Jitsi origin in the page's Content-Security-Policy both
follow them. `ONLINE_CLASS_RUNBOOK.md` step 10 copies them from the Jitsi server's file without printing the secret.

`NEXT_PUBLIC_AUTH_BACKEND=firebase-staging` and `LMS_DATA_BACKEND=supabase-staging` are set by the image and compose. They are mode names, not
addresses; production uses them too.

**`deployment.env`** (compose): `EDULABS_IMAGE=edulabs-web:<SHA>`, `EDULABS_WORKER_IMAGE=edulabs-worker:<SHA>`, `WEB_ENV_FILE`,
`CADDY_ENV_FILE`, `FIREBASE_ADMIN_FILE`, `HTTPS_BIND=127.0.0.1`, `WORKER_ENV_FILE`, `NOTIFICATION_WORKER_KEY_FILE`.

**`caddy.env`**: `APP_HOST`, `TLS_EMAIL`, `REVIEW_USER`, `REVIEW_PASSWORD_HASH`. **owner:** the Caddyfile has a review password in front of the
site; decide whether production keeps it (removing it is a Caddyfile change in the release commit).

**`worker.env`**: `NOTIFICATION_WORKER_ENABLED`, `NOTIFICATION_WORKER_PROJECT_ID=<REF>`, `SUPABASE_URL=https://<REF>.supabase.co`,
`NOTIFICATION_WORKER_PUSH=false`, `WORKER_RETENTION=on`, `WORKER_STORAGE_MODE=report`. The service-role key is only in
`notification-worker.key`; the web app never gets it.

**`monitor.env`**: `EDULABS_WORKER_EXPECTED=true` (once the worker runs), `MATRIX_HOMESERVER_URL`, `MATRIX_ROOM_ID`, `MATRIX_ACCESS_TOKEN` (alerts to Matrix, setup in [MATRIX-ALERTS.md](MATRIX-ALERTS.md)); without those, `BREVO_API_KEY`, `ALERT_EMAIL_FROM`, `ALERT_EMAIL_TO` and/or
`ALERT_WEBHOOK_URL`.

### D2. Build

```bash
infra/build.sh /etc/edulabs/public.env edulabs-web:<SHA> web
infra/build.sh /etc/edulabs/public.env edulabs-worker:<SHA> worker
```

### D3. Deploy (**owner**)

**Warning:** `compose.yaml` names its project `edulabs-staging`. On the same host as staging, running it with production settings **replaces
staging**. Use a separate host, or decide on a separate `COMPOSE_PROJECT_NAME` and ports first (neither has been tried).

```bash
infra/deploy.sh /etc/edulabs/deployment.env      # must print "deploy check ok" twice
curl -sI <ORIGIN>/sign-in | grep -i content-security-policy     # enforced (not -Report-Only), names <REF>.supabase.co, <FB_PROJECT>.firebaseapp.com and the meet host
```

Behind the review password, add `-u "$REVIEW_USER"` to `curl`.

### D4. First administrator (**owner**)

Sign in once on the site with the administrator's account (verified email), copy its User UID from the Firebase console, then:

```bash
psql -X -v ON_ERROR_STOP=1 -v firebase_issuer="https://securetoken.google.com/<FB_PROJECT>" -v firebase_uid='<UID>' \
  -v grant_note='<who approved this and why>' -f supabase/manual/bootstrap_platform_admin.sql
```

### D5. Live classes: let production frame the meeting

On the Jitsi server, add `<ORIGIN>` to `CSP_HEADER` with the script in `ONLINE_CLASS_RUNBOOK.md` step 16 (`NEW_ORIGIN=<ORIGIN>`). The result is
one line, `CSP_HEADER=frame-ancestors https://staging.edulabs-eg.com <ORIGIN>`.

### D6. Worker, monitor, Storage

Start the worker (`docker compose --env-file /etc/edulabs/deployment.env --profile notifications up -d notification-worker`) and install
`infra/edulabs-monitor.service` and `.timer`. **Gate:** the worker is `healthy` and a test alert reaches a person. Keep push off and Storage in
`report`. In the Storage screen, delete the **empty** bucket `lms-submissions` (read the name twice).

### D7. Smoke test, with the browser console open

Any "Refused to ... Content Security Policy" line is a failure: add the origin in `middleware.ts`, rebuild, repeat.

| # | Do | Proves |
| --- | --- | --- |
| 1 | Invite a teacher; accept by the real email | Brevo, invitation key |
| 2 | Teacher signs in with email, another account with Google | Firebase settings, issuers |
| 3 | Teacher creates a Group and a join link; a student registers from it and verifies the email | sign-up is on |
| 4 | Account photo upload; homework file upload; exam picture upload | the three server calls that use the API key |
| 5 | Lesson with a YouTube link and an uploaded MP4; open a homework PDF | CSP frame, media and worker sources |
| 6 | Exam: publish, take, correct, release | |
| 7 | Start class as teacher, Join as student, camera and microphone, attendance | Jitsi, `CSP_HEADER` |
| 8 | Forgot password, with a real inbox | reset mail |

**Release gate (owner):** all eight pass, a backup is taken and its time written down, the alert test passed. Only then are real people invited.

## E. If something goes wrong

**Before the first real person signs in: delete the Supabase project and start again** at C2. Nothing is lost.

After that: fix forward or restore. Take a backup before every later migration. A restore loses work done since the backup and does not bring back
Storage files. Never go back to an app image older than the database's schema. The table of risky steps is in `PRODUCTION-MIGRATIONS.md` section 5.

## Not verified

Nothing was run against a hosted Supabase project, a Firebase console, a server or Jitsi. In particular: the connection settings in C3, the
dashboard names in C1 and C2 (they change), the API-key restriction against the three uploads (part B must prove it), and two deployments on one
host.
