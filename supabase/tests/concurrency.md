# Concurrent database regression tests

## Current Step 03A local verification

Run `npm run test:exam-sql:postgres` using the isolated localhost PostgreSQL
runtime described in `docs/step03a-exams-implementation.md`. It creates a fresh,
uniquely named test database, replays all 20 local migrations, rolls back nine SQL
suites (387 assertions), and runs ten independent-session races with verified PostgreSQL lock waits.
Migration 20 is applied to the authorized development project. The new races
cover competing audited grade corrections and atomic answer snapshots. Add
`--timers` to exercise a real 60-second deadline; that check also passed.
It then removes only that database. Never point this harness at Supabase.

The historical instructions below record the pre-Step-03A tests. **Do not execute
their setup/cleanup against migration 18**: the workflow now requires retry
decisions and protected participation/outcome records. They are retained as history.

## Historical development verification (before migration 18)

Executed on development project `gmvouqgjbtbkbhrdruzu` on 2026-10-10 through two concurrent official MCP calls per stage. These use real PostgreSQL transactions and `authenticated` database roles, with simulated JWT claims; they are not real-login HTTP capacity tests.

The fixture INSERT must fail on an existing ID. Do not reuse/delete an unrelated fixture. Only the rows newly created by this test are cleaned up. No auth users, existing courses, enrollments or academic records are removed.

1. Run setup below once. Launch capacity workers in two independent sessions concurrently. Expect one `admitted`, one `capacity_rejected`, and exactly one active enrollment.
2. (Removed with the legacy exam system, Track 10.)
3. (Removed with the legacy exam system, Track 10.)
4. (Removed with the legacy exam system, Track 10.)
5. Inspect results, then run the narrowly scoped cleanup. Baseline restored: 3 offerings, 3 enrollments. Rerun both rollback SQL suites.

## Setup

```sql
begin;
insert into public.course_offerings(id,course_id,name,delivery_mode,status,capacity) values('e1000000-0000-0000-0000-000000000001','30000000-0000-0000-0000-000000000001','[test-only] concurrency capacity fixture','scheduled','active',1);
commit;
```

## Capacity worker A

```sql
begin;
set local role authenticated;
select set_config('request.jwt.claims','{"sub":"10000000-0000-0000-0000-000000000001","role":"authenticated"}',true);
do $$ begin
 begin
 insert into public.enrollments(offering_id,user_id,status,enrolled_at) values('e1000000-0000-0000-0000-000000000001','10000000-0000-0000-0000-000000000005','active',now());
 perform pg_sleep(0.5);
 perform set_config('test.capacity_result','admitted',true);
 exception when check_violation then perform set_config('test.capacity_result','capacity_rejected',true);
 end;
end $$;
select current_setting('test.capacity_result') as result;
commit;
```

## Capacity worker B

```sql
begin;
set local role authenticated;
select set_config('request.jwt.claims','{"sub":"10000000-0000-0000-0000-000000000001","role":"authenticated"}',true);
do $$ begin
 begin
 insert into public.enrollments(offering_id,user_id,status,enrolled_at) values('e1000000-0000-0000-0000-000000000001','10000000-0000-0000-0000-000000000006','active',now());
 perform pg_sleep(0.5);
 perform set_config('test.capacity_result','admitted',true);
 exception when check_violation then perform set_config('test.capacity_result','capacity_rejected',true);
 end;
end $$;
select current_setting('test.capacity_result') as result;
commit;
```

The legacy exam workers (schedule, start, save, submit an attempt) were removed with the legacy exam system (Track 10). The new exam races are `scripts/exams-concurrency.cjs`.

## Cleanup

```sql
-- Remove ONLY synthetic rows created by this concurrency test. Never existing user records.
begin;
do $$ begin
 if not exists(select 1 from public.course_offerings where id='e1000000-0000-0000-0000-000000000001' and name='[test-only] concurrency capacity fixture' and course_id='30000000-0000-0000-0000-000000000001') then raise exception 'Test fixture identity mismatch'; end if;
end $$;
delete from public.enrollments where offering_id='e1000000-0000-0000-0000-000000000001';
delete from public.course_offerings where id='e1000000-0000-0000-0000-000000000001' and name='[test-only] concurrency capacity fixture';
commit;
select (select count(*) from public.course_offerings) as offerings,(select count(*) from public.enrollments) as enrollments;
```
