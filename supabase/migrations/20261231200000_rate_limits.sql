-- Rate limits in the database (SECURITY-REVIEW-V1.md L-5, audit A9-10): they survive a restart and every app container shares them.
-- DRAFT: not applied anywhere but the disposable local test database. One transaction. Apply after 20261231150000_notification_cleanup.sql (the latest
-- worker_retention body, repeated here with one more step) and everything else before it.
--
--   * private.rate_limit_buckets: one row per key and window. The key is the SHA-256 of the limit's name and the identifier, made by the server: a
--     readable email, address or user id never reaches this table (the key check only accepts a 32-byte value).
--   * rate_limit_take(key, limit, window): takes one token. 0 = allowed; otherwise the seconds to wait. The same fixed window as the limiter in the
--     server's memory: it starts at the first take, a refusal is not counted, and it ends by itself. One atomic upsert, so two callers never pass the limit together.
--   * rate_limit_release(key): gives one token back (a password-reset request refused by another limit, A7-06).
--   * Who may call them: only the new role edulabs_limiter, which can do nothing else. anon, authenticated and service_role are refused, because anybody
--     holding the public key could otherwise use up somebody else's allowance. The app server holds no service-role key and still does not need one: it
--     signs itself in through Firebase with a token only the Admin SDK can make, whose role claim is edulabs_limiter (server/services/rate-limit.ts).
--   * The weekly clean-up (worker_retention) deletes the buckets whose window is over.
begin;
set local lock_timeout='10s';

do $$ begin
 if not exists(select 1 from pg_roles where rolname='edulabs_limiter') then create role edulabs_limiter nologin noinherit; end if;
 -- PostgREST signs in as authenticator and switches to the role the token names. The local test database has no such role.
 if exists(select 1 from pg_roles where rolname='authenticator') then grant edulabs_limiter to authenticator; end if;
end $$;

create table private.rate_limit_buckets (
 key bytea primary key check (octet_length(key)=32),
 taken integer not null check (taken>=0),
 expires_at timestamptz not null
) with (fillfactor=70);
create index rate_limit_buckets_expiry_idx on private.rate_limit_buckets(expires_at);
alter table private.rate_limit_buckets enable row level security;
revoke all on private.rate_limit_buckets from public,anon,authenticated,service_role;
comment on table private.rate_limit_buckets is 'Fixed-window rate limits shared by every app container. Keys are SHA-256 hashes; no address, email or id is stored. Written only by rate_limit_take and rate_limit_release.';

create function private.rate_limit_take(p_key text,p_limit integer,p_window_ms bigint) returns integer language plpgsql security definer set search_path='' set lock_timeout='3s' as $$
declare k bytea;t timestamptz:=clock_timestamp();w interval;ends timestamptz;
begin
 if p_key is null or p_key !~ '^[0-9a-f]{64}$' or p_limit is null or p_limit not between 1 and 100000 or p_window_ms is null or p_window_ms not between 1000 and 604800000 then
  raise exception 'Invalid input' using errcode='22023';end if;
 k:=decode(p_key,'hex');w:=p_window_ms*interval '1 millisecond';
 -- The row lock makes callers of one key take turns. When the bucket is full nothing is written, so nothing is returned.
 insert into private.rate_limit_buckets as b(key,taken,expires_at) values(k,1,t+w)
  on conflict(key) do update set taken=case when b.expires_at<=t then 1 else b.taken+1 end,expires_at=case when b.expires_at<=t then t+w else b.expires_at end
   where b.expires_at<=t or b.taken<p_limit;
 if found then return 0;end if;
 select b.expires_at into ends from private.rate_limit_buckets b where b.key=k;
 return greatest(1,ceil(extract(epoch from ends-t)))::integer;
end $$;

create function private.rate_limit_release(p_key text) returns void language plpgsql security definer set search_path='' set lock_timeout='3s' as $$
begin
 if p_key is null or p_key !~ '^[0-9a-f]{64}$' then raise exception 'Invalid input' using errcode='22023';end if;
 update private.rate_limit_buckets set taken=taken-1 where key=decode(p_key,'hex') and taken>0 and expires_at>clock_timestamp();
end $$;

create function public.rate_limit_take(p_key text,p_limit integer,p_window_ms bigint) returns integer language sql security invoker set search_path='' as $$select private.rate_limit_take(p_key,p_limit,p_window_ms)$$;
create function public.rate_limit_release(p_key text) returns void language sql security invoker set search_path='' as $$select private.rate_limit_release(p_key)$$;
revoke all on function private.rate_limit_take(text,integer,bigint),public.rate_limit_take(text,integer,bigint),private.rate_limit_release(text),public.rate_limit_release(text) from public,anon,authenticated,service_role;
grant usage on schema public,private to edulabs_limiter;
grant execute on function private.rate_limit_take(text,integer,bigint),public.rate_limit_take(text,integer,bigint),private.rate_limit_release(text),public.rate_limit_release(text) to edulabs_limiter;

-- The weekly clean-up: the body of 20261231150000_notification_cleanup.sql with step 6.
create or replace function private.worker_retention(p_force boolean default false) returns jsonb
language plpgsql security definer set search_path='' as $$
declare st private.worker_state; lim constant integer:=1000; ids uuid[]; n integer; more boolean:=false; due jsonb;
 got jsonb:=jsonb_build_object('deliveries',0,'notices',0,'supportRequests',0,'subscriptions',0); total jsonb;
begin
 select * into st from private.worker_state where task='retention' for update skip locked;
 if st.task is null then return jsonb_build_object('ran',false,'reason','busy');end if;
 if not st.in_progress and not coalesce(p_force,false) and st.last_finished_at is not null and st.last_finished_at>clock_timestamp()-interval '7 days' then
  return jsonb_build_object('ran',false,'reason','not_due','lastFinishedAt',st.last_finished_at);
 end if;
 if not st.in_progress then
  due:=private.worker_retention_preview();
  update private.worker_state set in_progress=true,last_started_at=clock_timestamp(),pass=got,updated_at=clock_timestamp() where task='retention';
 end if;
 -- 1. finished deliveries
 with v as (select d.id from private.notification_deliveries d join public.notifications x on x.id=d.notification_id
   where d.status in ('sent','failed','cancelled') and x.created_at<clock_timestamp()-interval '14 days' order by d.id limit lim for update of d skip locked)
 delete from private.notification_deliveries d using v where d.id=v.id;
 get diagnostics n=row_count;got:=jsonb_set(got,'{deliveries}',to_jsonb(n));more:=more or n=lim;
 -- 2. notices, by age alone (their finished deliveries go first; the notice stays while a delivery is pending or leased)
 select array_agg(v.id) into ids from (select x.id from public.notifications x
   where x.created_at<clock_timestamp()-interval '90 days' and (x.read_at is not null or x.created_at<clock_timestamp()-interval '365 days')
    and not exists(select 1 from private.notification_deliveries d where d.notification_id=x.id and d.status in ('pending','leased'))
   order by x.created_at,x.id limit lim for update of x skip locked) v;
 if ids is not null then
  delete from private.notification_deliveries d where d.notification_id=any(ids) and d.status in ('sent','failed','cancelled');
  get diagnostics n=row_count;got:=jsonb_set(got,'{deliveries}',to_jsonb((got->>'deliveries')::integer+n));
  delete from public.notifications x where x.id=any(ids) and not exists(select 1 from private.notification_deliveries d where d.notification_id=x.id);
  get diagnostics n=row_count;got:=jsonb_set(got,'{notices}',to_jsonb(n));
  -- A full batch that deleted nothing (every notice gained a delivery meanwhile) must not keep the pass open for ever.
  more:=more or (cardinality(ids)=lim and n>0);
 end if;
 -- 3. support idempotency rows
 delete from private.support_requests r where (r.actor_id,r.request_id) in (select q.actor_id,q.request_id from private.support_requests q where q.created_at<clock_timestamp()-interval '1 day' limit lim);
 get diagnostics n=row_count;got:=jsonb_set(got,'{supportRequests}',to_jsonb(n));more:=more or n=lim;
 -- 4. inactive push subscriptions
 delete from private.push_subscriptions s where s.id in (select q.id from private.push_subscriptions q where not q.active and q.updated_at<clock_timestamp()-interval '30 days'
   and not exists(select 1 from private.notification_deliveries d where d.subscription_id=q.id) limit lim);
 get diagnostics n=row_count;got:=jsonb_set(got,'{subscriptions}',to_jsonb(n));more:=more or n=lim;

 -- 5. student-administration command and refusal rows older than a day (20261226120000_cleanup.sql, A3-12 and A3-09); not in the four counts.
 delete from private.student_admin_commands x where (x.actor_id,x.request_id) in (select q.actor_id,q.request_id from private.student_admin_commands q where q.created_at<clock_timestamp()-interval '1 day' limit lim);
 get diagnostics n=row_count;more:=more or n=lim;
 delete from private.student_admin_refusals x where x.id in (select q.id from private.student_admin_refusals q where q.created_at<clock_timestamp()-interval '1 day' limit lim);
 get diagnostics n=row_count;more:=more or n=lim;

 -- 6. rate-limit buckets whose window is over (20261231200000_rate_limits.sql); not in the four counts.
 delete from private.rate_limit_buckets x where x.key in (select q.key from private.rate_limit_buckets q where q.expires_at<=clock_timestamp() limit lim for update skip locked);
 get diagnostics n=row_count;more:=more or n=lim;

 total:=case when st.in_progress then st.pass else jsonb_build_object('deliveries',0,'notices',0,'supportRequests',0,'subscriptions',0) end;
 total:=jsonb_build_object('deliveries',(total->>'deliveries')::integer+(got->>'deliveries')::integer,'notices',(total->>'notices')::integer+(got->>'notices')::integer,
  'supportRequests',(total->>'supportRequests')::integer+(got->>'supportRequests')::integer,'subscriptions',(total->>'subscriptions')::integer+(got->>'subscriptions')::integer);
 if not more then
  update private.worker_state set in_progress=false,last_finished_at=clock_timestamp(),pass='{}'::jsonb,result=total,updated_at=clock_timestamp() where task='retention';
 else
  update private.worker_state set pass=total,updated_at=clock_timestamp() where task='retention';
 end if;
 return jsonb_strip_nulls(jsonb_build_object('ran',true,'finished',not more,'deleted',got,'passTotal',total,'due',due));
end $$;
-- create or replace drops a SET clause (track E's rule).
alter function private.worker_retention(boolean) set lock_timeout = '3s';

notify pgrst,'reload schema';
commit;
