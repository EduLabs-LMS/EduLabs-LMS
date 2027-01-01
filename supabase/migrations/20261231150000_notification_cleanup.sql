-- DRAFT (claude/notification-cleanup-v1). Not applied to any hosted database; the owner applies it on dev. docs/ai/NOTIFICATION-CLEANUP.md.
--
-- MT approved deleting old notifications: the weekly clean-up removes unread ones after 365 days and read ones after 90 days, by the
-- date the notice was written, and nothing newer. It changes the weekly retention (latest body: 20261226120000_cleanup.sql, on 20261222120000_worker_retention.sql):
--   * a notice of a revoked or closed event is no longer removed a day later; it stays (hidden, as before) until it is that old;
--   * one call deletes at most one batch of each kind and ends, so its row locks are held for one short transaction. The pass
--     stays open while a batch was full, and the worker already calls again at once for an open pass;
--   * public.worker_retention_preview() (service_role) counts what is due and changes nothing; the first call of a pass also
--     returns those counts as "due", which the worker's log line carries.
-- The other rules of that function are unchanged: finished deliveries 14 days after their notice, support request keys after a
-- day, student-administration command rows after a day, inactive push subscriptions after 30 days; a notice waits while a delivery is pending or leased; events are never deleted.
begin;
set local lock_timeout='10s';

create function private.worker_retention_preview() returns jsonb
language sql stable security definer set search_path='' as $$
 select jsonb_build_object(
  'notices', n.read_due + n.unread_due, 'readNotices', n.read_due, 'unreadNotices', n.unread_due, 'waitingOnDelivery', n.waiting,
  'deliveries', (select count(*) from private.notification_deliveries d join public.notifications x on x.id=d.notification_id
                 where d.status in ('sent','failed','cancelled') and x.created_at<now()-interval '14 days'),
  'supportRequests', (select count(*) from private.support_requests r where r.created_at<now()-interval '1 day'),
  'subscriptions', (select count(*) from private.push_subscriptions s where not s.active and s.updated_at<now()-interval '30 days'
                    and not exists(select 1 from private.notification_deliveries d where d.subscription_id=s.id)))
 from (select count(*) filter (where not w.held and w.read_at is not null) read_due, count(*) filter (where not w.held and w.read_at is null) unread_due,
              count(*) filter (where w.held) waiting
       from (select x.read_at, exists(select 1 from private.notification_deliveries d where d.notification_id=x.id and d.status in ('pending','leased')) held
             from public.notifications x
             where x.created_at<now()-interval '90 days' and (x.read_at is not null or x.created_at<now()-interval '365 days')) w) n
$$;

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

create function public.worker_retention_preview() returns jsonb
language sql stable security invoker set search_path='' as $$ select private.worker_retention_preview() $$;
revoke all on function private.worker_retention_preview(),public.worker_retention_preview() from public,anon,authenticated,service_role;
grant execute on function private.worker_retention_preview(),public.worker_retention_preview() to service_role;

notify pgrst,'reload schema';
commit;
