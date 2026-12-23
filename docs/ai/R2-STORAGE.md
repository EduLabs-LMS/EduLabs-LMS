# Stored files on Cloudflare R2 (claude/r2-storage-v1)

Status: built and tested against local R2 emulation. **Not deployed; no real bucket, project or database has been touched.**
Staging only, until the owner says otherwise.

## What it does

| | |
|---|---|
| Files | lesson PDFs, pictures and videos, homework uploads, exam pictures, avatars: every `lms-*` Supabase bucket |
| Layout | one private R2 bucket; key = `<supabase bucket>/<object path>` |
| Who may download | unchanged. Supabase signs the object first (its Storage policies decide); only then does the server hand out an R2 link of the same lifetime |
| Uploads | still go to Supabase, and are copied to R2: server uploads at once, browser uploads when the server downloads them to check |
| Deletes | what Supabase removes through the app is removed from R2 too |
| Code | `server/storage/r2.ts` (in front of `client.storage`), `server/storage/s3.ts` (signing), `scripts/r2-copy.cjs` |

`R2_STORAGE_MODE`: `off` (default, today's behaviour), `dual` (copy new files; serve from R2, fall back to Supabase), `r2`
(fallback stopped: a file not on R2 is not served, and an upload whose copy fails is refused).

## Limits, read before relying on it

* **Merging with `claude/csp-enforce-v1` needs one edit, or every R2 download is blocked.** This branch adds the R2 origin to
  the report-only policy in `next.config.js`. That branch moves the policy to `middleware.ts` and enforces it. There, add the
  same origin to `img-src` and `connect-src` (`media-src` already allows any https):
  `const r2 = env.R2_STORAGE_MODE && env.R2_STORAGE_MODE !== 'off' ? httpsOrigin(env.R2_ENDPOINT) : null;`
  `httpsOrigin` must be reachable from the edge runtime; do not import `server/storage/r2.ts` there.
* **Supabase still holds every file.** The database checks each upload against `storage.objects`, and the download rules are
  policies on that table. Downloads move to R2 (saving egress); Supabase storage does not shrink. Writing to R2 only, or
  deleting the Supabase copies, needs a database migration that moves those checks off `storage.objects`. None was written.
  **Do not empty the Supabase buckets.**
* **Deletions by the notification worker, `lms-storage-maintenance.cjs` or the Supabase dashboard do not reach R2.** Those
  R2 copies can no longer be downloaded (nothing will sign them), but they remain stored until
  `r2-copy.cjs --prune-orphans` runs. Schedule it (daily) before relying on retention.
* A link already handed out works until it expires (90 to 600 s), as today.
* Not tried in a browser against real R2: the PDF viewer and video seeking depend on the bucket's CORS rule below.

## The real run (each step needs the owner's approval)

1. **Cloudflare:** create a private R2 bucket for staging (no public access, no custom domain). Create an R2 API token with
   *Object Read & Write* on that bucket only. Add this CORS rule, with the staging app's origin:
   ```json
   [{ "AllowedOrigins": ["https://STAGING-APP-ORIGIN"], "AllowedMethods": ["GET", "HEAD"], "AllowedHeaders": ["Range"],
      "ExposeHeaders": ["Content-Length", "Content-Range", "Accept-Ranges"], "MaxAgeSeconds": 3600 }]
   ```
2. **Operator machine**, in this repository (`npm ci` first), with the variables in the shell and nowhere else:
   `NEXT_PUBLIC_SUPABASE_URL`, `LMS_MAINTENANCE_SECRET_KEY`, `R2_ENDPOINT`, `R2_BUCKET`, `R2_ACCESS_KEY_ID`,
   `R2_SECRET_ACCESS_KEY`.
   ```bash
   npm run r2:copy -- --dry-run --report r2-dry-run.json     # writes nothing; check the bucket list and counts
   npm run r2:copy -- --report r2-copy-report.json           # copy; every object is read back and compared
   npm run r2:copy -- --verify --report r2-verify.json       # downloads both sides of everything and compares
   ```
   Each must end with `CLEAN` (exit code 0). `problems` in the report names anything that did not; fix and run again. It is
   safe to re-run: unchanged objects are not downloaded again.
3. **Switch on:** set `R2_STORAGE_MODE=dual`, `R2_ENDPOINT`, `R2_BUCKET`, `R2_ACCESS_KEY_ID` and `R2_SECRET_ACCESS_KEY` for
   the web server. `R2_STORAGE_MODE` and `R2_ENDPOINT` must also be set **when the app is built** (content security policy).
   Deploy.
4. Run the copy again (it picks up files uploaded between step 2 and the switch). Open a lesson PDF, a picture, a homework
   file and a profile photo; check the links point at `r2.cloudflarestorage.com`. Watch the logs for `R2 copy failed` and
   `R2 check failed` for a few days, re-running the copy.
5. **Stop the fallback:** once a `--verify` run is `CLEAN` and the logs are quiet, set `R2_STORAGE_MODE=r2` and restart.
6. Schedule `npm run r2:copy -- --prune-orphans` daily.

**Going back:** set `R2_STORAGE_MODE=off` and redeploy. Supabase has every file, so nothing is lost.

## Tests

* `npm test` includes `scripts/r2-storage.test.cjs`: access rules, fallback, copying, deletes, the copy script (in memory),
  and the published AWS signature example.
* `WRANGLER=/path/to/node_modules/wrangler/bin/wrangler.js npm run test:r2`: the client, signed links and the copy script
  against Cloudflare's local R2 emulation. Wrangler is not a dependency of this app (the video repository has it).
