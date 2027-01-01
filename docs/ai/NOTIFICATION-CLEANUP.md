# Deleting old notifications (claude/notification-cleanup-v1)

Approved by MT: the weekly clean-up deletes **unread notifications after 365 days and read ones after 90 days**. Age is counted
from when the notice was written. Migration `20261231150000_notification_cleanup.sql` (draft, not applied).

## What changes from fix-08a

- A notice of a revoked or closed event used to be deleted a day later. It now stays (still hidden) until it is old enough.
- One call deletes at most 1,000 of each kind and ends. The worker calls again at once while a batch was full, so no
  transaction holds row locks for long. Rows someone else holds are skipped and taken next time.
- The first call of each pass logs `due`: the counts before anything is deleted.

## Count first

With the service role, before the worker runs on an applied database:

    select public.worker_retention_preview();

`{notices, readNotices, unreadNotices, waitingOnDelivery, deliveries, supportRequests, subscriptions}`. It changes nothing.

## Order of applying

After `20261222120000_worker_retention.sql` and `20261226120000_cleanup.sql`. A database that already runs that one keeps the old rules until this is applied.
`WORKER_RETENTION=off` in the worker's environment stops the clean-up altogether.
