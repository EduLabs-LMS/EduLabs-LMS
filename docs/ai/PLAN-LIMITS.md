# Plans and limits (claude/plan-limits-v1)

MT's rule: a teacher sees their plan and every limit whose overuse costs EduLabs money, plus caps such as a student count.
No payments, no screen yet. Migration `20261231180000_plan_limits.sql` (draft, not applied).

## What is counted

| Metric | Counted as | Hard cap refuses |
|---|---|---|
| `active_students` | distinct students with an active, unexpired enrollment in any course of the space. Archiving a run does not free places; ending the enrollment does | an enrollment (new, reactivated, renewed) that adds a student |
| `storage_bytes` | size of pending and ready lesson files, homework files and exam pictures | a new upload when full; an upload whose size would pass the limit |
| `video_seconds` | recorded length of each video linked to a lesson part, once per video | linking a video new to the space. A real length is always recorded, even past the limit |
| `live_class_seconds` | planned length of the classes opened in the calendar month (Cairo); deleting a Session gives nothing back | opening a class that would pass the month's hours |

Not counted, on purpose: profile pictures (per person, not per space), video watch time (the player is not built), e-mail
(invitations are sent by EduLabs staff; password resets are not per space), push notifications (free), participants in a
live class. Say if any of these should be metered.

## Rules

- No plan means no limit: applying the migration changes nothing for a real space until the owner gives it one.
- A hard limit refuses with SQLSTATE `PT409` and detail `{"reason":"plan_limit","metric":"..."}`. A limit that is not hard is
  only shown. Lowering a limit removes nothing.
- The server answers 409 with a sentence naming the limit (`shared/plan-limit.ts`): student administration, lesson and
  homework uploads in `error`; exams and live classes as `{kind:'refused', reason:'plan_limit', message}`. **Screens that
  translate `reason` into their own words have none for `plan_limit` yet**, and should show `message`.

## Read API

`GET /api/teacher/plan?organization={id}` (owner, admin or teacher of that space): `shared/contracts/plan.ts`.

## Operator, with the service role (no admin screen)

    select public.upsert_plan('starter','Starter','{"active_students":{"limit":100,"hard":true}}');
    select public.set_organization_plan('<space>','starter');            -- null removes
    select public.set_organization_limit('<space>','storage_bytes',10737418240,true);  -- hard null removes the exception
    select public.set_video_duration('v-xxxxxxxxxx', 3600);             -- needed for video_seconds

Only the `demo` plan is created. Real plans and their numbers are the owner's decision.

## Tests

`supabase/tests/plan-limits.sql` and `scripts/plan-limits-concurrency.cjs` (`npm run test:exam-sql`),
`scripts/plan-limits.test.cjs` (`npm test`).
