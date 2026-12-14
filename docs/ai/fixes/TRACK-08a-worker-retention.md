# Fix track 8a: the worker, the poll and retention (A7-03, A7-04, A7-05, A7-08, A7-09, A7-10, A7-16)

Branch `claude/fix-08a-worker` (from `claude/fix-07-enrollment-reports` at `19e212d`, track F). Status: **fixed in branch, awaiting dev; the migration is a draft, not applied anywhere
except the local test database the SQL runner builds, not merged**. This is part G1 of audit track G (the worker, the notifications poll, retention, Storage). Part G2 (A7-06, A7-07,
A7-12 to A7-15) is a separate session and is not in this branch.

Decisions applied as recorded (FIX_LIST, "Part 7 decisions of 2026-11-18"): the worker is required for V1 and is not running on staging today (A7-05); **push stays OFF everywhere**
(`NOTIFICATION_WORKER_PUSH` is `false` in the env example and is set in no file by this branch); production Storage cleanup runs inside the worker with the storage secret, scheduled, the
operator script stays for development, the exam upload list is added (A6a-04), orphans are reported only (A7-16).

## What the migration does: `20261222120000_worker_retention.sql` (DRAFT)

One transaction, LF, `-text` in `.gitattributes`, one new line in `scripts/migrations.sha256`. No earlier migration is edited: `git diff 19e212d HEAD --stat -- supabase/migrations` shows only
the new file. In order:

1. **Schema** (private only): `private.notification_events.closed_at` (the stored "current" flag, A7-03), the partial index `notification_events_open_idx`, `notifications_age_idx` on
   `public.notifications(created_at, id)`, `support_requests_age_idx`, and the table `private.worker_state` (one row per job, `retention` and `storage`: row level security on, every privilege revoked).
2. **Seven new private functions**, executable by nobody but the owner role and, through `public.worker_task` (service_role only), the worker: `notification_events_close`, `notice_lesson_link`,
   `notification_opens`, `worker_retention`, `worker_storage`, `worker_stats`, `worker_task`.
3. **Five replaced functions**, each starting from the latest definition (table below): `notification_current`, `notification_visible`, `notification_link`, `notification_command`, `notification_worker`.
4. **`alter function ... set lock_timeout = '3s'`** re-applied on the two replaced functions that had it (`notification_command`, `notification_worker`) and set on the four new functions that write
   (`notification_events_close`, `worker_retention`, `worker_storage`, `worker_task`): **74** functions now carry it. A later migration that replaces one of them must set it again;
   `supabase/tests/time-limits-fanout.sql` fails if one is lost.

### A7-03 and A7-10: the poll, the stored flag, notices that open nothing

- `notification_command('count')` answers `{unread: n}` and nothing else. The 30-second poll (the teacher frame's `UnreadProvider`, and the student bell while its panel is closed) uses it instead of `list`.
- `private.notification_events.closed_at` is the stored "current" flag. `notification_events_close` (called by the worker's sweep, 1,000 events a call, `for update skip locked`) sets it for a
  `session_details` or `session_starting` event once its session has started, and for a `class_started` event 1 day after the session's `ends_at`. `notification_current` returns false for a closed event, so past
  session notices stop costing a per-row check, and `list` and `count` filter `closed_at is null` before they call any function. A revoked event is untouched (already filtered).
- `notification_opens(event, user)` (A7-10): a `lesson_published` notice opens only while `notice_lesson_link` finds a link (a published lesson in a published course of an active space, an active enrollment
  that has begun and not expired, an active profile, a published part); `homework_released`, `exam_released` and `support_reply` while `notification_link` finds one; everything else is true
  (`account_approved` is informational and has no link by design, so it still counts). Link-less rows are therefore not listed and not counted. The demo seed's notices (`event_key like 'demo:%'`, written by
  `demo_fill_core` with resources that match nothing) stay listed exactly as before.
- `notification_visible` (the policy function of `public.notifications`) is `caller and notification_current and notification_opens`.
- `list` picks its 25 rows first and builds links only for them (an offset row no longer pays for a link), and `notice_lesson_link` is one set-based statement for what `notification_link` did in five.
  The link text is unchanged.

### A7-04 and A7-08: the claim, the loop, the provider's refusal

- `claim` returns up to `p_data.limit` jobs (default **200**, never more); `p_data.again = true` skips the housekeeping that a pass has just done. `sweep` returns `{ok:true, more:<fan-out drain has more>}`.
- New action `release`: `p_data.items` (at most 200 of `{id, lease}`) and `p_data.seconds` (60 to 3,600, default 900) give leased jobs back as `pending`, lease cleared, due after the pause. **The attempt stays counted**, so one bad
  subscription still ends after 8 tries.
- `finish`: **401 and 403 are no longer a permanent failure.** The permanent list is 400, 404, 410, 413 or 8 attempts. The worker never writes a 401 or 403 at all (below); the database side is the safety net.
- The worker (`scripts/notification-dispatch.cjs`): a pass sweeps first (reminders, the fan-out drain, release of due pushes, closing, expired leases), loops again at once while `more` is true, then claims 200
  at a time with 20 sends in parallel and claims again at once while a claim comes back full. It waits 30 s only when there is nothing to do (at most 100 passes in a row, then one wait).
  A 401 or 403 from the provider stops the sending, hands this job and every unsent job of the claim back with `release`, pauses push for `WORKER_PUSH_HALT_MINUTES` (15 by default; the sweeps go on), logs
  `push-halted`, and puts `push_halted=1` and the status in the status file, which makes the monitor alert a person. After the pause it tries again and logs `push-resumed`.

### A7-09: retention (weekly, batched, bounded, logged with counts)

`worker_task('retention')` runs once a week (the state row says when; the worker asks about once an hour, which is cheap) and goes on at once while a pass is not finished. One call stops at about 8 seconds and
deletes at most 1,000 rows a statement. It takes the state row with `FOR UPDATE SKIP LOCKED`, so two workers never run it at once (the second is told `busy`). What it deletes:

| Table | Deleted | Decision |
| --- | --- | --- |
| `private.notification_deliveries` | `sent`, `failed` or `cancelled` and the notice is older than **14 days** | as in the FIX_LIST row |
| `public.notifications` | read and older than **90 days**; or older than **365 days** (read or not); or its event was revoked or closed more than **1 day** ago; never while a delivery is pending or leased | FIX_LIST says "read notices over 90 days, revoked or past ones"; the 365-day bound is mine (see decisions) |
| `private.support_requests` | older than **1 day** | as in the FIX_LIST row (the idempotency keys; tickets and messages are never touched) |
| `private.push_subscriptions` | inactive for **30 days** and no delivery left | as in the FIX_LIST row |

**Never deleted:** `private.notification_events` (the "announced once" memory of A7-02 and A7-18), tickets, messages, audit rows. Each call returns `{ran, finished, deleted:{deliveries, notices, supportRequests, subscriptions},
passTotal}` and the worker logs that line as JSON.

### A7-16: the Storage list, inside the worker

`worker_task('storage', {mode})` runs once a day (state row). **`WORKER_STORAGE_MODE` is `report` by default** (lists and counts, removes nothing); `apply` is the owner's switch; `off` skips it.
It lists what the operator script lists (expired or archived course media that nothing references and whose file is still in Storage; homework files of images a manager deleted) **plus the exam uploads** (A6a-04: an exam upload
that never became ready and is past its expiry) and counts unreferenced `ready` homework and exam uploads (a teacher may still attach one: counted, not removed). **Orphans** (objects of `lms-course-media`, `lms-homework`,
`lms-exams`, `lms-avatars` older than an hour that no row names, up to 10,000 a bucket) are only counted, per bucket, in the answer and the status file; no code path can remove one (a test pins that). In apply mode the database first marks
the media rows `archived` (the claim) and returns the paths; the worker removes them through the Storage API in chunks of 100 with the same service key; a failed chunk stays in Storage, so tomorrow's list has it again.
The operator script `scripts/lms-storage-maintenance.cjs` is unchanged and stays for development.

## A7-05: the worker is monitored, restarted and alerts a person

- **Self-watchdog** (`infra/worker.cjs`): a loop with no finished pass for 5 minutes (`WORKER_STUCK_SECONDS`, 60 or more) ends the container with a failure code; `restart: unless-stopped` starts it again. The wrapper
  still throws `disabled` without touching a file or a process when `NOTIFICATION_WORKER_ENABLED` is not `true`.
- **Bounds:** every database and Storage call keeps the `AbortSignal.timeout(15000)` from track E; the database side has `lock_timeout 3s` on every function the worker calls. A pass that fails is logged and counted
  (`consecutive_failures` in the status file) and the loop goes on; before this change one error ended the process.
- **Status file** `/tmp/worker-status.txt` (the container's tmpfs; `name=value` lines, no secret): heartbeat time, mode, push halted, failures, delivery counts (`pending`, `leased`, `failed`, `pending_old` older than 1 hour), fan-out
  jobs waiting and the age of the oldest, retention and storage last finished, orphans, failures of each job. Refreshed from the database every 5 minutes (`worker_task('stats')`).
- **Host monitor** (`infra/monitor.sh`, every 5 minutes by `edulabs-monitor.timer`): the app and disk as before, and, when a worker container exists (and as a problem when `EDULABS_WORKER_EXPECTED=true` and it does not), its
  state, Docker health, heartbeat age, and the status file. It restarts the worker (`docker restart`, `docker start`) when Docker marks it unhealthy, it is not running, or its heartbeat is over 5 minutes old (never within 5 minutes of its start).
  It prints one summary line with the failed and old-pending counts. Problems: worker missing, down, unhealthy, stalled, status stale, push halted, 5 passes failed in a row, more than 20 push jobs (`WORKER_ALERT_PENDING_OLD`) waiting over an hour,
  a fan-out job waiting over 15 minutes, retention or Storage failing three times in a row.
- **Alerts** (`infra/alert.sh`, sourced by the monitor): e-mail through Brevo (`BREVO_API_KEY`, `ALERT_EMAIL_FROM`, `ALERT_EMAIL_TO`), a generic JSON webhook (`ALERT_WEBHOOK_URL`, https), or both, chosen by environment in
  `/etc/edulabs/monitor.env`. A secret goes to `curl` on standard input, never on a command line, and is never printed. A problem is told once, again after `ALERT_REPEAT_HOURS` (6), and "recovered" once when it ends; a
  message that could not be delivered is tried again at the next run. **With nothing set the monitor prints `alerts not configured` and nobody is told** (the alert destination is not decided; question 1).
  The worker itself holds no mail or webhook secret (audit A9-07 keeps its two secrets), so every alert comes from the host monitor.

## Proof

### A7-03 and A7-10: the poll (`scripts/notification-bell-proof.cjs`, a race in `RACES`; `LMS_BELL_MEASURE=1` prints and asserts nothing)

One student of one Group, one school year of rows: 72 "starts soon" and 72 "class started" notices of sessions that are over, and 148 lesson notices that are still current (292 rows, 148 current; the audit's homework and exam notices are lesson notices here,
the cost class is the same); four years is four times that (1,168). The worker's sweep runs before the timing in the "after" case. Every number is the student's own call (a real function, Firebase identity, role `authenticated`, the platform's 8 s statement timeout),
the median of 3 runs, local PostgreSQL 17. "Before" was taken on the parent commit with `LMS_BELL_MEASURE=1`.

| Measurement | 292 rows, before | 292 rows, after | 1,168 rows, before | 1,168 rows, after |
| --- | --- | --- | --- | --- |
| **The 30-second poll** (before: `list` unread first page; after: `count`) | 286 ms | **11 ms** | 299 ms | **23 ms** |
| `list`, unread, first page | 286 ms | 26 ms | 299 ms | 33 ms |
| `list`, all, page 6 | 1,705 ms | 25 ms | 1,722 ms | 50 ms |
| `select count(*) from notifications` (the RLS path; the app does not use it) | 50 ms | 54 ms | 189 ms | 196 ms |

The RLS path is **not** improved (the policy now also calls `notification_opens`); the application never reads `notifications` that way, only through `notification_command`. The assertions are loose on purpose (poll under 100 ms,
page 6 under 400 ms) so a slow machine does not fail them. The unread count is 149 and 593 before and after in this fixture (every one of its lesson notices still opens); the A7-10 behaviour (a lesson back to draft, a suspended or expired
enrollment, a part set to draft: not listed, not counted) is proved in `supabase/tests/worker-retention.sql`.

### A7-04 and A7-09 (`scripts/worker-retention-concurrency.cjs`, a race in `RACES`)

| Case | Result |
| --- | --- |
| Two workers claim at once from 450 queued push jobs | 200 and 200, no job twice, 19 ms for both; a third gets the remaining 50 (before: 25 a claim, one worker, 30 s apart, so 50 a minute) |
| Two workers start retention at once | the second is told `busy` at once; the same for the Storage list; a third call is `not_due` |
| A student's row held while retention runs | skipped (no wait, no error), taken by the next pass |
| 12,000 old read notices with 12,000 finished deliveries | 1 call, 182 ms, 12,000 notices and 12,000 deliveries deleted, counts returned |
| Sending (`scripts/worker.test.cjs`, a stand-in provider) | 200 sends in one claim, never more than 20 at once; a 401 or 403 stops the sending, the unsent jobs are released, nothing is written as failed |

### The suites

`supabase/tests/worker-retention.sql` (95 checks, registered before `live-class`, rolls back, synthetic data only): pins (the `proconfig` of the four new functions and the md5 of the twelve new or replaced functions, closed grants, the
state table), A7-10 and A7-03 behaviour (a lesson back to draft, an enrollment suspended or expired, a part set to draft, read, anonymous and another student), the closed flag, claim 200 from 205 people, `again`, the limit cap, `release`, `finish`
statuses, retention (eight notices, five deliveries, four subscriptions, support requests, events untouched, once a week, `force`, an open pass continuing, 2,500 notices in one call), the Storage list (media, homework, exams, report and apply, the `not_due` gate,
re-listing until removed, orphans counted), and the stats. `scripts/worker.test.cjs` (25 tests, in `npm test`, no git, no network; the shell tests run only where bash exists) covers the loop, the 401 and 403 rule, retention and Storage from the loop, the status file, the
watchdog, the monitor and the alert sender with stand-in `docker` and `curl`, and the migration's shape.

## Functions changed

"md5 before" is the definition at `19e212d` (`md5(replace(pg_get_functiondef(oid), chr(13), ''))`), "after" is the definition after the apply; both are pinned in `supabase/tests/worker-retention.sql` (the `notification_worker` pin of
`time-limits-fanout.sql` moved to the new md5).

| Function | Started from | md5 before | md5 after (expected) | `proconfig` after |
| --- | --- | --- | --- | --- |
| `private.notification_current(uuid,uuid)` | `20261119120000_live_class.sql` | `28df7f5ef0c374409f9132dd9ad2a435` | `ad3aaed8ba31290ab91f95fb9109b149` | `{search_path=""}` |
| `private.notification_visible(uuid,uuid)` | `20261015185510_complete_notifications_support_workflows.sql` | `e9c8e506092dc7e4a4ef443e1ada35ac` | `a2178500c099f6b012f27d520159b34e` | `{search_path=""}` |
| `private.notification_link(uuid,uuid)` | `20261217120000_legacy_exams_drop.sql` | `7fa2951a7fcba14999ae30f0379a8a03` | `8ff8fe4d1c7ea9de4731f69aae9e9d4c` | `{search_path=""}` |
| `private.notification_command(text,jsonb)` | `20261015185510_complete_notifications_support_workflows.sql` (`lock_timeout` from `20261220120000`) | `e473000c39eb703ef1c994d320eae543` | `40709167642338a1483fb03df8465601` | `{search_path="",lock_timeout=3s}` |
| `private.notification_worker(text,jsonb)` | `20261220120000_time_limits_fanout.sql` | `77b117040b625955d3f011197418bea0` | `372d2ad72475166f66e19c9c6c25256f` | `{search_path="",lock_timeout=3s}` |
| `private.notification_events_close(integer)` (new) | | | `82e292aab2c30579c2f71ce19f92bca7` | `{search_path="",lock_timeout=3s}` |
| `private.notice_lesson_link(uuid,uuid)` (new) | | | `ca399ba72949d667c8f7d01d81f3680a` | `{search_path=""}` |
| `private.notification_opens(uuid,uuid)` (new) | | | `de177c3e0e49e16a0a7fce3dac212c5f` | `{search_path=""}` |
| `private.worker_retention(boolean)` (new) | | | `cece9c5877dc4f93f04c7d30d4617cd3` | `{search_path="",lock_timeout=3s}` |
| `private.worker_storage(text,boolean)` (new) | | | `d78928d127f5aa78171f84510dc1f4ae` | `{search_path="",lock_timeout=3s}` |
| `private.worker_stats()` (new) | | | `bde006a2e3c06c17ff0b59bf9d92315b` | `{search_path=""}` |
| `private.worker_task(text,jsonb)` (new) | | | `12584de73caf48b8ae32359e05db9eed` | `{search_path="",lock_timeout=3s}` |
| `public.worker_task(text,jsonb)` (new, security invoker) | | | `e1ba9d216e29267347085eb074d05430` | `{search_path=""}` |

Grants: the new private functions and `public.worker_task` are revoked from `public`, `anon`, `authenticated` and `service_role`; `service_role` gets execute on `worker_task` (both), `worker_retention`, `worker_storage` and `worker_stats` only.
`notification_worker` keeps its grants. No grant to a client role anywhere.

## Existing tests changed, and why

- `supabase/tests/time-limits-fanout.sql`: the count of functions that carry `lock_timeout` is **74** (the 70 of that track plus the four of this one, named in a table), and the md5 pin of `private.notification_worker(text,jsonb)` is the new one. Stricter: every one of the 74 is listed.
- `scripts/content-locks.test.cjs`, `scripts/run-locks.test.cjs`, `scripts/time-limits.test.cjs`: the regular expressions that pin the order of `SUITES` and `RACES` allow `'worker-retention'` before `'live-class'` and the two new races at the end of `RACES`, the same way earlier tracks added theirs.
- `scripts/teacher-foundation.test.cjs`: a `track08a` block pins by SHA-256 the five baseline files this branch changes (`infra/worker.cjs`, `infra/worker.env.example`, `infra/monitor.sh`, `infra/edulabs-monitor.service`, `shared/contracts/communications.ts`); the older pin loops skip those files, nothing else is relaxed.
- `package.json`: `scripts/worker.test.cjs` added to `test:files`.
- Nothing else. `notifications-support`, `group-notifications`, `live-class`, `demo-notifications`, `direct-access-closed`, `legacy-exams-dropped`, the communications race and the fan-out races pass unchanged.

## Files outside `supabase/` that changed

| File | Change |
| --- | --- |
| `scripts/notification-dispatch.cjs` | the worker loop (in the worker image) |
| `infra/worker.cjs` | self-watchdog (in the worker image) |
| `infra/worker.env.example` | names and safe defaults of the new settings (push stays `false`) |
| `infra/monitor.sh` | worker checks, restart, alert, state |
| `infra/alert.sh` | new: the alert sender (Brevo e-mail, webhook) |
| `infra/monitor.env.example` | new: names only for `/etc/edulabs/monitor.env` |
| `infra/edulabs-monitor.service` | `EnvironmentFile=-/etc/edulabs/monitor.env`, `StateDirectory=edulabs-monitor` |
| `shared/contracts/communications.ts`, `frontend/features/teacher-frame/unread.tsx`, `frontend/features/notifications/notifications-view.tsx` | the `count` action and the poll that uses it (no text, no screen change) |

`Dockerfile` and `compose.yaml` are **not** changed: the worker image copies `scripts/notification-dispatch.cjs`, `infra/worker.cjs`, `infra/worker-health.cjs` and `infra/buffer-compat.cjs`, and that is all this branch's
worker needs (a test pins that `notification-dispatch.cjs` requires no other repository file).

## What the owner's chat does outside the repository

Nothing is applied by this branch.

### On dev, before the apply (the parent state)

1. `select count(*) from pg_proc p where p.proconfig::text ~ 'lock_timeout'` is 70; `select to_regclass('private.worker_state')` is null; `select column_name from information_schema.columns where table_schema='private' and table_name='notification_events' and column_name='closed_at'` is empty.
2. A dry look at what retention will delete the first time (read only):
   - notices: `select count(*) from public.notifications x join private.notification_events e on e.id=x.event_id where (x.read_at is not null and x.created_at<now()-interval '90 days') or x.created_at<now()-interval '365 days' or e.revoked_at<now()-interval '1 day'`
   - deliveries: `select count(*) from private.notification_deliveries d join public.notifications x on x.id=d.notification_id where d.status in ('sent','failed','cancelled') and x.created_at<now()-interval '14 days'`
   - `select count(*) from private.support_requests where created_at<now()-interval '1 day'`
   - `select count(*) from private.push_subscriptions s where not s.active and s.updated_at<now()-interval '30 days' and not exists(select 1 from private.notification_deliveries d where d.subscription_id=s.id)`
3. As a student with a lesson notice on dev: note the bell count and the time of the `list` call (the browser's network tab).

### Apply `20261222120000_worker_retention.sql` (a draft; review it first), then check

1. `select count(*) from pg_proc p where p.proconfig::text ~ 'lock_timeout'` is **74**; the md5 column of "Functions changed" matches (`md5(replace(pg_get_functiondef(p.oid),chr(13),''))`); `closed_at` exists; `select * from private.worker_state` has two rows.
2. As the service role (SQL editor, or the worker's key): `select public.worker_task('stats')` returns counts; as `authenticated` or `anon` it is refused (`permission denied`). `select has_function_privilege('authenticated','public.worker_task(text,jsonb)','execute')` is false.
3. After one worker sweep, `select count(*) from private.notification_events where closed_at is not null` is above 0 when old sessions exist. A student's bell count equals the number of rows the Notifications page lists; a notice for a lesson that is a draft is not listed.
4. The poll: the browser's network tab shows `action: "count"` every 30 s and the answer is `{"unread": n}`; compare the time with step 3 before the apply.
5. **Retention is not run by hand.** Its first run happens by itself about a minute after the worker starts. Do the dry look of "before" again after it: the counts are zero, `select public.worker_task('stats')` shows `retention.lastFinishedAt` and the result, and `select count(*) from private.notification_events` is unchanged.
6. Storage: see below.

### The worker on the VPS (staging builds from copies kept on the server)

The worker is not running on staging today. **Push stays off**: `NOTIFICATION_WORKER_PUSH=false`, and no `PUSH_VAPID_*` value is set.

1. Put this branch's files in the server's copy the way the web release is put there (a `git archive` of the branch head into the release folder, `/opt/edulabs/current` for the monitor and the compose files). The files that changed outside the image are `infra/monitor.sh`, `infra/alert.sh`, `infra/edulabs-monitor.service`, `infra/monitor.env.example`.
2. Build the worker image: `infra/build.sh <the public env file> <a new immutable tag> worker`, and set `EDULABS_WORKER_IMAGE=<that tag>` in `/etc/edulabs/deployment.env`. (The image carries `scripts/notification-dispatch.cjs` and `infra/worker.cjs`; both changed.)
3. Create the secret file `/etc/edulabs/notification-worker.key` (the Supabase service-role key of that project, one line, `chmod 600`, owned by root). It is mounted by `compose.yaml` and never goes in an env file.
4. Create `/etc/edulabs/worker.env` from `infra/worker.env.example` (`chmod 600`). **Names to set:** `NOTIFICATION_WORKER_ENABLED=true`, `NOTIFICATION_WORKER_PROJECT_ID=<the project ref>`, `SUPABASE_URL=https://<the project ref>.supabase.co`,
   `NOTIFICATION_WORKER_PUSH=false`. **Names with a default that can stay:** `WORKER_RETENTION` (`on`), `WORKER_STORAGE_MODE` (`report`), `WORKER_PUSH_HALT_MINUTES` (`15`), `WORKER_STUCK_SECONDS` (`300`). Leave `PUSH_VAPID_*` empty.
5. Start it: `docker compose --env-file /etc/edulabs/deployment.env --profile notifications up -d notification-worker`. Check: `docker compose --env-file /etc/edulabs/deployment.env --profile notifications ps` shows it `healthy` within about two minutes;
   `docker logs` shows a JSON line `{"swept":true}` about every 30 s; `docker exec <container> cat /tmp/worker-status.txt` shows `mode=in-app`, `push_halted=0`.
6. The monitor: create `/etc/edulabs/monitor.env` from `infra/monitor.env.example` (`chmod 600`, root). **Names to set:** `EDULABS_WORKER_EXPECTED=true`, and the alert destination (the owner decides, question 1): `BREVO_API_KEY`, `ALERT_EMAIL_FROM`, `ALERT_EMAIL_TO`
   and/or `ALERT_WEBHOOK_URL`; optional `ALERT_REPEAT_HOURS`, `WORKER_ALERT_PENDING_OLD`. Install the unit (the file changed): copy `infra/edulabs-monitor.service` and `infra/edulabs-monitor.timer` to `/etc/systemd/system/`, `systemctl daemon-reload`,
   `systemctl enable --now edulabs-monitor.timer`. Run it once by hand: `systemctl start edulabs-monitor.service; journalctl -u edulabs-monitor.service -n 20` shows the worker summary line, and `alerts not configured` until step 6's names are set.
7. Prove the alert: `bash /opt/edulabs/current/infra/alert.sh "EduLabs test" "alert test"` (with the names set in the shell) reaches the person. Prove the restart: `docker stop` is answered by Docker's own restart policy; to see the monitor act, `docker pause <worker>` for ten minutes (the heartbeat goes stale, the monitor restarts it and alerts).
8. Add "the worker is running, monitored, restarts on unhealthy and alerts a person" to the V1 checklist as done (the row is in `docs/ai/V1.md`, "not started" until this is checked).

### Storage

1. The report: with the worker running in `report` mode, `docker logs` shows a `{"task":"storage","mode":"report","counts":{...},"orphans":{...}}` line within a day (or `select public.worker_task('storage','{"mode":"report","force":true}')` as the service role). `counts` are what apply mode would remove; `orphans` are objects with no row (never removed).
2. **Review the counts** (and a sample of the paths the operator script prints, `scripts/lms-storage-maintenance.cjs`, on dev). Only then set `WORKER_STORAGE_MODE=apply` in `/etc/edulabs/worker.env` and restart the worker. The service-role key already has the Storage remove right; no bucket policy changes.
3. Orphans are the owner's to look at in the Supabase Storage screen; nothing here removes them.

## Questions for the owner

1. **Where do alerts go?** Not decided. The code supports a Brevo e-mail (the account that sends sign-in mail; a verified sender), a webhook, or both, set only in `/etc/edulabs/monitor.env`. Until then the monitor says `alerts not configured` and nobody is told.
2. **The 365-day and 90-day rules.** The FIX_LIST row says "read notices over 90 days, revoked or past ones"; the owner's summary says "notices over 90 days". I deleted read notices over 90 days, any notice over 365 days, and notices of revoked or closed events a day after. Is an unread notice over a year old right to delete?
3. **Should `service_role` get a role-level `statement_timeout`?** Still open from track E: outside the repository, and the worker is bounded by the 15 s call limit and the 3 s `lock_timeout`.
4. **Is `apply` for Storage wanted at all on staging**, or should the list stay in `report` until the first review? The default is `report`.
5. **A 403 can be one device's subscription** after a VAPID key rotation, not the whole project. The finding says to stop and alert on any 401 or 403, so the worker pauses for 15 minutes; the attempt is counted, so a bad subscription ends after 8 tries. Is a pause the right answer for 403, or should only 401 stop everything?

## Decisions I made on points that were not recorded

- Retention thresholds: see question 2. Deliveries are deleted 14 days after their **notice** (a delivery has no date of its own). Events are never deleted.
- Storage cleanup defaults to `report`; `apply` is the owner's switch (safer). Exam handling removes only an upload that never became ready; ready, unreferenced homework and exam files are counted, not removed. Avatars are in the orphan report only.
- `account_approved` still counts as unread: it is informational and has no link by design.
- A class-started notice closes 1 day after the session ends; a session-starting or session-details notice closes when the session starts.
- The worker holds no alert secret; the host monitor sends every alert (keeps A9-07: the worker has two secrets only).
- Finished fan-out jobs (`private.notification_fanout_jobs`) are not purged (out of scope for A7-09's list).
- `release` keeps the attempt counted (a refused job still ends after 8 tries).
- A pass that fails no longer ends the worker process: it is logged and counted, and the watchdog and Docker health catch a loop that makes no progress.
- The unread poll of the student bell asks `count` only while its panel is closed; while it is open the 30-second refresh reads the rows as before.
