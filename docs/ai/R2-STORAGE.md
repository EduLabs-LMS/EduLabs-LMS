# Stored files on Cloudflare R2 (claude/r2-storage-v2)

Status: built and tested on one machine (local R2 emulation and an in-memory PostgreSQL). **Not deployed. No real bucket,
project or database has been touched, and the migration has not been applied anywhere.** Staging only.

## The three modes (`R2_STORAGE_MODE`)

| | `off` (default) | `dual` | `r2` |
|---|---|---|---|
| Uploads go to | Supabase | Supabase, then copied to R2 | R2 directly (signed upload link) |
| Downloads from | Supabase | R2, else Supabase | R2 only |
| Who may do what | Storage policies | Storage policies (plus `storage_access` for files that are only on R2) | `storage_access` in the database |
| Needs migration 20261231120000 | no | no (yes to serve files uploaded in `r2`) | **yes** |

In every mode a link exists only if the database agreed for that caller. Links last as long as before (90 to 600 s); an
upload link lasts 600 s and takes exactly one new file of the declared size and type.

Code: `server/storage/` (signing, the layer in front of `client.storage`, the server's attestation),
`server/services/upload-url.ts` with `POST /api/storage/upload-url`, `frontend/lib/r2-upload.ts`,
`shared/upload-rules.ts` (bucket size and type limits), `scripts/r2-copy.cjs`, `infra/lms-r2-prune.*`.

## The migration: `supabase/migrations/20261231120000_r2_only_storage.sql` (draft)

* `private.stored_objects`: our record of files on R2. `private.object_facts`: that record plus `storage.objects`.
* The seven functions that check uploads (avatars, lesson media, homework, exams, website assets, demo clearing, the worker)
  now read `object_facts`. They are redefined from their own current text with only the table name replaced, and the
  migration fails if any function still reads `storage.objects`.
* `storage_access` answers what the Storage policies answer (compared case by case, below). The policies are **not** changed,
  so going back needs no database change.
* `storage_record` accepts a file only with the server's proof (`r2_object` claim) for the caller's own pending upload;
  `storage_forget` follows the delete rules; `storage_register`, `storage_registered`, `storage_forget_service` are
  `service_role` only.
* **A later migration that redefines one of the seven functions from its old text would silently stop seeing R2 files.**
  Write it from the current definition, and check nothing names `storage.objects` afterwards.

## The real run, in this order (each step needs the owner's approval)

1. **Cloudflare:** a private R2 bucket for staging (no public access), an API token with *Object Read & Write* on it only,
   and this CORS rule with the staging app's origin:
   ```json
   [{ "AllowedOrigins": ["https://STAGING-APP-ORIGIN"], "AllowedMethods": ["GET", "HEAD", "PUT"],
      "AllowedHeaders": ["Range", "Content-Type", "If-None-Match"],
      "ExposeHeaders": ["Content-Length", "Content-Range", "Accept-Ranges"], "MaxAgeSeconds": 3600 }]
   ```
2. **Apply the migration** on dev (by the owner). It changes nothing while the app is `off`.
3. **Copy**, from a checkout with `npm ci`, with `NEXT_PUBLIC_SUPABASE_URL`, `LMS_MAINTENANCE_SECRET_KEY`, `R2_ENDPOINT`,
   `R2_BUCKET`, `R2_ACCESS_KEY_ID` and `R2_SECRET_ACCESS_KEY` in the shell:
   ```bash
   npm run r2:copy -- --dry-run --report r2-dry-run.json   # writes nothing; check buckets and counts
   npm run r2:copy -- --report r2-copy.json                # copies, reads back, records each file in the database
   ```
4. **Switch to `dual`:** set the `R2_*` variables and `R2_STORAGE_MODE=dual` for the web server and the notification worker;
   `R2_STORAGE_MODE` and `R2_ENDPOINT` also **at build time** (security policy). Deploy. Run the copy again for files
   uploaded meanwhile. Open a lesson PDF, a picture, a homework file and a profile photo.
5. **Verify:** `npm run r2:copy -- --verify --report r2-verify.json` must end `CLEAN`.
6. **Switch to `r2`** and restart. Upload one lesson file, one homework submission, one exam picture and one profile photo;
   delete one unused file. Watch the logs for `R2` and `Stored file` errors.
7. **Schedule pruning:** install `infra/lms-r2-prune.service` and `.timer` (or run
   `npm run r2:copy -- --prune-orphans` daily). Run it once by hand with `--dry-run --prune-orphans` first.
8. **Later, by hand, only after a clean `--verify` and some days in `r2`:** empty the Supabase buckets. From then on R2 holds
   the only copy: **set up a backup of the R2 bucket first.**

## Going back

* `r2` to `dual`: set the variable. Files uploaded while in `r2` are still served (the database allows them, R2 has them).
* to `off`: files that are only on R2 would disappear from the app. First run `npm run r2:copy -- --restore` (add `--dry-run`
  to see the list); it uploads them back into Supabase. After the buckets were emptied this restores everything.

## Limits

* **Homework "Delete images" removes nothing at once** (found while testing, true today as well): deleting an object also
  needs permission to read it, and a deleted photo may be read by nobody. The maintenance job or the worker removes the
  files later. Not changed here.
* Supabase Storage enforced size and type limits; in `r2` mode the app does (`shared/upload-rules.ts`). The signed link fixes
  the size and type, and the server still checks the bytes before accepting them.
* In `r2` mode an upload that fails the server's check is left on R2 until the daily prune.
* The merge with `claude/csp-enforce-v1` needs the R2 origin added to `img-src` and `connect-src` in `middleware.ts` (that
  branch moves the policy there). Without it every R2 upload and download is blocked.
* Not tried against real R2 or a real Supabase project, nor in a browser. PGlite is not hosted Postgres.

## Tests

| Command | What |
|---|---|
| `npm test` | storage layer in both modes, upload links and route, copy script, worker delete, limits, migration shape |
| `WRANGLER=/path/to/wrangler.js npm run test:r2` | signed download and upload links and the copy script on local R2 |
| `LMS_SQL_RUNTIME=.local/step03a/runtime/node_modules npm run test:r2-sql` | every known file, identity and action: policies and `storage_access` answer the same (about 5,500 cases, allowed and refused); six suites pass with their uploads only on R2 |

Full SQL run with the migration (in memory): 68 of 70 suites pass. `academic-programs-stages` and
`platform-admin-provisioning` fail with or without it (in-memory PostgreSQL reports `23001` where they expect `23503`); run
the full set on the local PostgreSQL before applying. `listing-performance` was not run.
