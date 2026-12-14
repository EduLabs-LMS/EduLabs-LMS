# Fix track 8b: support, push ownership, e-mail and the password-reset limit (A7-06, A7-07, A7-12, A7-13, A7-14, A7-15)

Branch `claude/fix-08b-support-push-email` (from `claude/fix-08a-worker` at `ca5c4d0`, track G1). Status: **fixed in branch, awaiting dev; the migration is a draft, not applied anywhere
except the local test database the SQL runner builds, not merged**. This is part G2 of audit track G. Push stays OFF everywhere: `NOTIFICATION_WORKER_PUSH` is `false` in every env example
and this branch sets it in no file.

Decisions applied as recorded (FIX_LIST, "Part 7 decisions of 2026-11-18"): the password-reset header is `cf-connecting-ip` (not `x-forwarded-for`: the tunnel's own address), the deploy fails
when it is empty and when a published port is not on `127.0.0.1`; the space's owner and admins get a bell notice when a student opens a ticket or replies (option a).

## What the migration does: `20261223120000_support_push_email.sql` (DRAFT)

One transaction, LF, `-text` in `.gitattributes`, one new line in `scripts/migrations.sha256`. No earlier migration is edited: `git diff ca5c4d0 HEAD --stat -- supabase/migrations` shows only the new
file. In order:

1. **Constraints.** `support_ticket` joins the three lists of notification types (`notification_preferences` and `private.notification_events`; `notifications.event_type` has no check). `private.platform_audit` accepts
   the actions `support.operator_add` and `support.operator_remove` and the target type `user`. The invitation's `delivery_provider_ref` check accepts Brevo's `<id@host>` (the old pattern is a subset: no stored value changes).
2. **Two new private functions:** `emit_support_staff_notice` (closed to every role) and `platform_support_operator` (with its `public` wrapper, for signed-in callers; it refuses everybody who is not a platform administrator).
3. **Five replaced functions**, each from its latest definition (table below): `support_command`, `notification_command`, `notification_link`, `notification_opens`, `platform_record_invitation_delivery`.
4. **`alter function ... set lock_timeout = '3s'`** again on the three replaced functions that had it (`support_command`, `notification_command`, `platform_record_invitation_delivery`) and set on the two new ones that write:
   **76** functions now carry it. A later migration that replaces one of them must set it again; `supabase/tests/time-limits-fanout.sql` fails if one is lost.

### A7-07: a different account takes the push endpoint over

`notification_command('subscribe')`: an endpoint that belongs to another account is no longer refused with "Subscription belongs to another account". The row is locked (`for update`, as before), the old owner's
`pending` and `leased` deliveries for it become `cancelled` (the lease is cleared, so a worker that holds one cannot finish it), and the row is taken over: new owner, new keys, `active`. Deliveries already
`sent` and every other endpoint of the old owner are untouched. The old owner's `unsubscribe` (which only matches `user_id = caller`) no longer reaches the row. The endpoint format check, the 10-subscription cap and the
per-user advisory lock are as before. An endpoint is a secret only the browser has, so whoever shows it is on that browser (the finding's reasoning).

### A7-12: the assignee list

`support_command('get')` builds `assignees` from three sources instead of calling `support_staff_for` for every row of `public.profiles`: active operators (`private.support_operators`), the ticket space's active owners
and admins, and that space's active `organization_support_staff` with an active membership, all with an `active` profile. The suite proves it is exactly the set the old scan found (and that a suspended admin, an inactive operator
and a student are not in it). Only a staff reader gets the list (unchanged).

### A7-13: the space's owners and admins are told (a new staff notification type, `support_ticket`)

- `private.emit_support_staff_notice(ticket, org, actor, message)` writes one event per message (`support-staff:<message id>`) through `private.emit_notification`, track E's path: the same event-key rule, the
  same in-app and push preferences, the push release and retention. Recipients: the space's **active owners and admins**, never the person who wrote the message, at most `notification_fanout_limit()` (200; far above any real space).
  A ticket with no space (`organizationId` null) tells nobody. A requester who is also an owner or admin is not told about their own message.
- `support_command('create')` calls it after the first message; `support_command('reply')` calls it when the reply is the requester's (a staff reply notifies the requester with `support_reply`, as before). A repeated request id
  returns the saved answer before any of this, so nobody is told twice.
- `notification_link`: a `support_ticket` notice opens `/support?ticket=<id>` while the reader may still open the ticket; `notification_opens` counts it only while it opens something (an admin who lost access no longer sees it listed
  or counted). `notification_current` needs no change (any non-session type is current while the event is not revoked or closed). The retention job treats it like every notice.
- The type is in the preference list: a staff member can turn it off (in-app) or on (push, like every type; push is off in the worker everywhere). **Partner to restyle:** the Notifications preferences list (`notificationEvents`) shows every
  type to every user, so students also see a switch "A student opened or answered a support ticket". I made the smallest change (the contract list, the English label and the two locale keys `notifications.eventSupportTicket`
  in en and ar). Hiding it from non-staff is a screen change for the partner.

### A7-14: staff reads are audited; an audited operator function

- `support_command('get')` by a person other than the requester inserts a `get` row into `private.support_audit` (every read, including a page of messages); `list` inserts one `list` row for each ticket on the returned page that belongs to
  someone else, at most one per ticket, actor and **10 minutes** (a screen that reloads does not fill the table; my choice, see decisions). The rows carry `{}` and `{}`: no ticket text. The requester's own reads are not audited.
- `private.platform_support_operator(p_user, p_active)` (wrapped by `public.platform_support_operator`): platform administrators only (`private.is_platform_admin()`, the same check as the other platform functions);
  adding needs an active profile, removing needs an existing one. It is idempotent (a call that changes nothing writes no audit row), takes an advisory lock per person, keeps the operator row with `active=false` on removal, and writes
  `private.platform_audit` (`support.operator_add` or `support.operator_remove`, target type `user`, detail `{"active": ...}`; the table is append only). There is **no route or screen yet** (it is a database function; the server contract file
  `shared/contracts/database.types.ts` is pinned and was not touched). Until one exists, the function can be called only with a platform administrator's own session; the SQL way (`docs/trial-operations.md`) still works.

### An extra finding, fixed because A7-14 needs it: `support_command('list')` failed for everybody

On the parent, `support_command('list')` answers **42702 `column reference "t.*" is ambiguous`** for every caller (the alias `t` clashes with the function's own variable `t`): no test called it, so it was never noticed. The A7-14 audit
sits in that branch, so the query now uses the alias `k` (nothing else about the query changes: the same 25-row page, search and filter). The proof shows it before and after.

### A7-15: Brevo 408 and 429, and the message id

- `invitation-delivery.ts` and `password-reset.ts`: **408 and 429 are `unconfirmed`**, like a timeout or a 5xx: the provider did not refuse, nothing is recorded as "provider refused", and nothing is retried automatically (Brevo has no
  idempotency key). Every other 4xx is still `rejected`.
- The provider reference pattern (`providerReference`, the table check and `platform_record_invitation_delivery`) is `^(?:[A-Za-z0-9_.:-]{1,100}|<[A-Za-z0-9_.+=-]{1,35}@[A-Za-z0-9-]{1,20}(?:\.[A-Za-z0-9-]{1,20}){1,2}>)$`: the old token
  or Brevo's documented `<201798300811.5787683@relay.domain.com>`, never more than 100 characters, a host with at least one dot. (Not verified against a live Brevo send: the owner's chat should look at one real reference after the first send.)

### A7-06: the password-reset limit (outside the migration)

- `infra/web.env.example` sets `PASSWORD_RESET_CLIENT_IP_HEADER=cf-connecting-ip`.
- `infra/deploy-check.sh` (sourced by `infra/deploy.sh` before anything starts, runnable by hand): **fails** when the header is empty, missing or anything but `cf-connecting-ip` in the web environment file (named by `WEB_ENV_FILE`), and
  **fails** when a published port of the rendered `docker compose config` is not bound to `127.0.0.1` (a missing `host_ip` means every address; output it cannot read is also a failure). It prints names only.
- The limiter (`server/services/password-reset-limiter.ts`, `password-reset.ts`): **a refused request is not counted** (what it took from the other buckets is given back) and there is a **daily cap of 10 per address** (`emailDay`).
  The FIX_LIST row asked for both. The reply is unchanged: 202 for every address, 429 with `retryAfterSeconds` when limited.
- The limiter is still in memory in one process (compose runs one app container); it is not moved to the database (the row says "if a second web container is ever added").

## Proof

Taken with `scripts/support-proof.cjs` (a race in `RACES`, mapped in `RACE_SUITES`; `LMS_SUP_MEASURE=1` prints and asserts nothing, which is how the "before" column was taken, on the parent commit), local PostgreSQL 17.
One synthetic space (an owner, an admin, a teacher who is support staff), a student with an enrollment, a second student on the same browser; every call is the person's own (a real function, Firebase identity, role
`authenticated`, the platform's 8 s statement timeout). The A7-06 and A7-15 rows are node tests with stand-ins (no network).

| Finding | Check | Before (parent `ca5c4d0`) | After |
| --- | --- | --- | --- |
| A7-07 | student subscribes, unsubscribes; student2 on the same browser subscribes | refused `42501 Subscription belongs to another account` | accepted |
| A7-07 | student2 subscribes an endpoint student still owns while a delivery of student is pending | refused `42501`; owner stays student; delivery `pending` | accepted; owner student2, active; student's delivery `cancelled` |
| A7-12 | staff `get` of a ticket at 20,007 profiles | **130.7 ms** (3 assignees); requester's get 1.0 ms | **3.1 ms** (the same 3 assignees); requester's get 1.1 ms |
| A7-13 | unread staff notices (owner / admin / support staff): at start, after the ticket, after the student's reply | 0/0/0, 0/0/0, 0/0/0 | owner 0/1/2, admin 0/1/2, staff 0/0/0 |
| A7-14 | audit rows after two staff reads, one staff list and the requester's own read | get 0, list 0 | get 2, list 1 |
| A7-14 | the staff list of tickets | **`ERROR 42702 column reference "t.*" is ambiguous`** | 1 ticket listed |
| A7-15 | Brevo 408, 429 | `rejected` ("provider refused"), 429 in both mailers | `unconfirmed` (400, 401, 403, 422 stay `rejected`) |
| A7-15 | reference `<201798300811.5787683@relay.domain.com>` | dropped (`providerRef: null`) | stored |
| A7-06 | 300 requests, 300 addresses, header unset | 200 accepted then 429 for everybody (the audit's proof, unchanged code path) | the deploy fails before it can run without the header; with a header, refusals are not counted: 30 refused requests leave the client's 20-request allowance (and the shared bucket) intact |
| A7-06 | one address, 96 windows of 15 minutes, 4 requests each | 288 e-mails a day | **10** a day |

### Test counts

Full SQL run (once, before pushing, `listing-performance` excluded because no listing read changed): **62 suites and 29 races, all passed** (208 s wall clock). `npm run check`: 1,018 node tests, 0 failures,
typecheck clean, lint 0 errors (3 `<img>` warnings that were already there). The staging-layout run with no git is in the report of the run.

### The suites

`supabase/tests/support-push-email.sql` (65 checks, registered before `live-class`, rolls back, synthetic data only, passes on PostgreSQL 17 and on PGlite 18): the md5 and `proconfig` of the new and replaced functions, closed grants,
the constraints and the reference pattern; the endpoint take-over (owner, keys, cancelled `pending` and `leased` deliveries, a `sent` one and another endpoint untouched, the old owner cannot switch it off, taking it back, one row per
endpoint); the assignee list (equal to the old scan; excludes a suspended admin, an inactive operator and students); the staff notice (once per message, owner and admin only, never the requester, not a suspended admin, not the other
space's owner, a repeated request id, a staff reply, the opt-out, push creating a pending delivery, the link, an admin who loses access, a student of another space, a ticket with no space); the audit of reads (own reads not audited, every
`get`, one `list` per ticket per 10 minutes, no ticket text); the operator function (denied to an owner and to anonymous, add, add again, remove, remove again, the audit rows, a suspended person cannot be added).
`scripts/support-push-email.test.cjs` (6 tests: migration shape, contract and locales, registrations, the env example, the limiter), `scripts/deploy-check.test.cjs` (4 tests with a stand-in `docker`; skipped where bash is missing),
and the new tests in `scripts/password-reset.test.cjs` and `scripts/teacher-invitation.test.cjs`.

## Functions changed

"md5 before" is the definition at `ca5c4d0` (`md5(replace(pg_get_functiondef(oid), chr(13), ''))`), "after" is the definition after the apply; the "after" values are pinned in `supabase/tests/support-push-email.sql`.

| Function | Started from | md5 before | md5 after (expected) | `proconfig` after |
| --- | --- | --- | --- | --- |
| `private.support_command(text,uuid,integer,uuid,jsonb)` | `20261015185510_complete_notifications_support_workflows.sql` (`lock_timeout` from `20261220120000`) | `402731e5a4c15f39d4d96015d81f0b78` | `aa81de76f59b35de2dbbacb00c71d9f1` | `{search_path="",lock_timeout=3s}` |
| `private.notification_command(text,jsonb)` | `20261222120000_worker_retention.sql` | `40709167642338a1483fb03df8465601` | `8777d10bdd5a29cfec0bc8bd2bd39955` | `{search_path="",lock_timeout=3s}` |
| `private.notification_link(uuid,uuid)` | `20261222120000_worker_retention.sql` | `8ff8fe4d1c7ea9de4731f69aae9e9d4c` | `1185b299f13a3e4eb8c013725b525ec3` | `{search_path=""}` |
| `private.notification_opens(uuid,uuid)` | `20261222120000_worker_retention.sql` | `de177c3e0e49e16a0a7fce3dac212c5f` | `23f02e91ceec25941d774d8a3d38d04f` | `{search_path=""}` |
| `private.platform_record_invitation_delivery(uuid,text,text,text)` | `20261025100000_teacher_invitation_delivery.sql` (`lock_timeout` from `20261220120000`) | `84304a82538841faba9920655f37cb81` | `e9599d06f5ef2494e1bc49250a0d9ac5` | `{search_path="",lock_timeout=3s}` |
| `private.emit_support_staff_notice(uuid,uuid,uuid,uuid)` (new) | | | `bcea41e57ab03412391ce7603e4201aa` | `{search_path="",lock_timeout=3s}` |
| `private.platform_support_operator(uuid,boolean)` (new) | | | `a0e464826e1002b927e2afdc07b2273a` | `{search_path="",lock_timeout=3s}` |
| `public.platform_support_operator(uuid,boolean)` (new, security invoker) | | | see the suite pin | `{search_path=""}` |

Grants: `emit_support_staff_notice` is revoked from `public`, `anon`, `authenticated` and `service_role` and granted to nobody (only the owner role, through `support_command`). `platform_support_operator` (both) is revoked from
`public`, `anon` and `service_role` and granted to `authenticated` (it refuses any caller who is not a platform administrator, code `42501`). No other grant changed.

## Existing tests changed, and why

- `supabase/tests/notifications-support.sql`: (1) the line "subscription account takeover denied" (`42501`) now expects the take-over to succeed (that is A7-07) and the first account subscribes again at once so the push checks below it run as before;
  (2) "immutable mutation history recorded" counted every `support_audit` row (4); it now counts the four mutation actions (`create`, `reply`, `status`, `assign`), since staff reads add `get` rows (A7-14), and a new check says a `get` row exists.
- `supabase/tests/time-limits-fanout.sql`: **76** functions carry `lock_timeout` (the 70, the 4 of G1 and the 2 of this track, named in a table).
- `supabase/tests/worker-retention.sql`: the md5 pins of `notification_command`, `notification_link` and `notification_opens` moved to this migration's definitions (the G1 values are in a comment).
- `scripts/teacher-invitation.test.cjs` and `scripts/password-reset.test.cjs`: 429 was asserted `rejected` in three places (A7-15 says it is `unconfirmed`); 408 added; the old test that a Brevo id `<abc@x>` is not stored still holds (a host needs a dot).
- `scripts/communications.test.cjs`: nine notification events, not eight.
- `scripts/content-locks.test.cjs`, `scripts/run-locks.test.cjs`, `scripts/time-limits.test.cjs`: the order regular expressions allow `'support-push-email'` before `'live-class'` and `'support-proof'` at the end of `RACES`.
- `scripts/teacher-foundation.test.cjs`: a `track08b` block pins by SHA-256 the seven baseline files this branch changes (`infra/deploy.sh`, `infra/web.env.example`, `shared/contracts/communications.ts`, `frontend/locales/en.ts`,
  `frontend/locales/ar.ts`, `scripts/communications.test.cjs`, `supabase/tests/notifications-support.sql`); the earlier pins skip them, as the `track08a` block did.
- Nothing else. `worker-retention`, `group-notifications`, `live-class`, `demo-notifications`, `direct-access-closed`, `teacher-invitation-delivery`, `platform-admin-provisioning`, `legacy-exams-dropped`, `settings` and the communications race pass unchanged.

## Files outside `supabase/` that changed

| File | Change |
| --- | --- |
| `infra/web.env.example` | `PASSWORD_RESET_CLIENT_IP_HEADER=cf-connecting-ip` with a comment |
| `infra/deploy-check.sh` | new: the two deploy checks |
| `infra/deploy.sh` | runs the checks after `config --quiet` and before anything starts (installed by hand on the VPS, like every `infra/` file) |
| `server/services/password-reset-limiter.ts`, `password-reset.ts` | refusals are given back, a daily cap of 10, 408 and 429 unconfirmed |
| `server/services/invitation-delivery.ts` | 408 and 429 unconfirmed, `providerReference` |
| `shared/contracts/communications.ts`, `frontend/locales/en.ts`, `frontend/locales/ar.ts` | the `support_ticket` type, its label and the two locale keys (no screen change) |

`Dockerfile`, `compose.yaml` and the worker image files are **not** changed. `NOTIFICATION_WORKER_PUSH` is not touched.

## What the owner's chat does outside the repository

Nothing is applied by this branch. Env names are listed by name only.

### Before the apply (dev, the parent state)

1. `select count(*) from pg_proc p where p.proconfig::text ~ 'lock_timeout'` is 74 (after G1's apply); `select to_regprocedure('public.platform_support_operator(uuid,boolean)')` is null.
2. As a staff member on dev: `select public.support_command('list')` answers `42702` (the extra finding). Note the time of a staff `get` of a ticket.

### Apply `20261223120000_support_push_email.sql` (review it first), then check

1. `select count(*) from pg_proc p where p.proconfig::text ~ 'lock_timeout'` is **76**; the md5 column of "Functions changed" matches; `select pg_get_constraintdef(oid) from pg_constraint where conname='notification_events_event_type_check'` ends with `'support_ticket'`.
2. A student opens a ticket in a space; its owner and admins see one new bell notice that opens `/support?ticket=...`; a reply by the student adds one more; a staff reply adds a `support_reply` for the student only.
3. A staff `get` of the ticket is about 3 ms and lists the operators, the owners and admins and the space's support staff; `select action,count(*) from private.support_audit group by 1` shows `get` (and `list`) rows by the staff
   member; the staff list of tickets now answers.
4. Two accounts on one browser: the second turns push on; `select user_id,active from private.push_subscriptions where endpoint=...` shows the second account (push is off in the worker, so nothing is sent).
5. As a platform administrator: `select public.platform_support_operator('<user id>', true)` then `false`; `select action,target_id,detail from private.platform_audit where action like 'support.operator%'` has the rows. As anybody else it is refused.
6. After the first real invitation e-mail send: `select delivery_status,delivery_provider_ref from private.teacher_invitations order by created_at desc limit 1` shows a reference in Brevo's `<...@...>` shape (this is the live check the finding says is missing).

### On the VPS (staging builds from copies kept on the server; `infra/` reaches it only when installed)

1. Put the branch's `infra/deploy.sh`, `infra/deploy-check.sh` and `infra/web.env.example` in the server's copy the way the web release is put there.
2. In `/etc/edulabs/web.env` set **`PASSWORD_RESET_CLIENT_IP_HEADER=cf-connecting-ip`** (the only new env name of this track; the value is a header name, not a secret). Restart the app container through the normal deploy.
3. Run `infra/deploy.sh /etc/edulabs/deployment.env`: it must print `deploy check ok` twice. To prove the check, blank the value in a copy of the file and run `bash infra/deploy-check.sh <deployment.env>`: it must print `deploy check FAILED` and exit 1.
4. **Verify the port check against the real compose version once:** `docker compose --env-file /etc/edulabs/deployment.env config | grep -B1 -A4 published` should show `host_ip: 127.0.0.1` for every port. The check assumes that long form (Compose v2); an
   unrecognised output fails the deploy on purpose (it never passes unread).
5. With the header set, 21 reset requests for different addresses from one client in 15 minutes give the 21st a 429 for that client only; another visitor is not affected (before: one shared bucket of 200 for everybody).

No Storage change in this track. No other env name. No new secret.

## Questions for the owner

1. **Should a staff-only type be hidden from students' preference lists?** It is in the shared list now. Hiding it needs a screen change (the partner's).
2. **A screen or route for `platform_support_operator`?** Only the database function exists. Who calls it (a platform administrator screen, or the existing trial-operations SQL)?
3. **Is a 10-minute window right for `list` audit rows?** The alternative is one row per ticket per list call (up to 25 rows per page load).
4. **Brevo's real message id shape** is documented as `<id@host>` and allowed here; confirm on the first live send (step 6 above).

## Decisions I made on points that were not recorded

- The audit of `list` is one row per listed ticket of someone else, throttled to one per ticket, actor and 10 minutes; `get` is audited every time.
- `support_ticket` goes to active **owners and admins** of the ticket's space only (not support staff, not operators), excluding the writer, capped at 200; a ticket with no space tells nobody.
- A staff notice stays current until revoked or closed, and counts only while the reader can still open the ticket.
- The endpoint take-over cancels only unsent (`pending`, `leased`) deliveries of the old owner; nothing else of theirs changes.
- Removing an operator keeps the row (`active=false`); adding needs an active profile; both are idempotent and audited only when something changed.
- The password-reset daily cap is per address (not per client), 10 a day, in memory like the other buckets.
- The unrecognised-compose-output case fails the deploy check (fail closed).
- The commits end with `Co-Authored-By: Claude Sonnet 5.5` (the harness attribution), not the Opus line of the brief.
