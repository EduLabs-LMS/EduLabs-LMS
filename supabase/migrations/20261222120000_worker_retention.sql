-- Track G1 (FIX_LIST group 8, worker and notifications, part 1): A7-03 (a cheap count for the 30-second poll and a stored "over for everyone" flag), A7-10 (a notice that opens
-- nothing is not current), A7-09 (weekly retention), A7-16 (the storage cleanup list for the worker, the exam uploads and the orphan report), A7-04 (the claim takes up to 200 and
-- the worker loops while it comes back full), A7-08 (401 and 403 from the push provider give the deliveries back instead of failing them) and the worker's status for the monitor (A7-05).
-- DRAFT: not applied anywhere except the local test database the SQL runner builds; the owner's chat reviews it and applies it on dev. Applied after
-- 20261221120000_enrollment_reports.sql (track F); no earlier migration is edited. docs/ai/fixes/TRACK-08a-worker-retention.md has the proofs and the md5 of every changed function.
--
-- 1. Schema (private only, no grant, no policy): private.notification_events.closed_at (the stored flag), an index of the open session events, an index on notifications by age, an index on
--    support_requests by age, and the table private.worker_state (when retention and the storage cleanup last ran; one row each, so two workers never run the same job twice).
-- 2. New private functions, executable by nobody but the owner and, through public.worker_task (service_role only), the worker:
--      notification_events_close(limit)   closes the events that can never be current again (a session notice whose session has started; a class-started notice a day after the class ended)
--      notice_lesson_link(lesson, user)   the lesson branch of notification_link as one set-based statement (A7-03, A7-10)
--      notification_opens(event, user)    true while the notice would open something (informational notices, such as "account approved", stay true)
--      worker_retention(force), worker_storage(mode, force), worker_stats(), worker_task(task, data)   the weekly deletes, the daily storage list, the counts for the monitor, the one entry
-- 3. Functions replaced, each starting from the latest migration that defines it (create or replace keeps grants):
--      private.notification_current(uuid,uuid)  <-  20261119120000_live_class.sql   (a closed event is not current)
--      private.notification_visible(uuid,uuid)  <-  20261015185510_complete_notifications_support_workflows.sql   (current and opens something)
--      private.notification_link(uuid,uuid)  <-  20261217120000_legacy_exams_drop.sql   (the lesson branch is notice_lesson_link; the same link)
--      private.notification_command(text,jsonb)  <-  20261015185510_complete_notifications_support_workflows.sql   (the count action; list and count skip closed events and notices that open nothing)
--      private.notification_worker(text,jsonb)  <-  20261220120000_time_limits_fanout.sql   (claim takes up to 200 and a call with again=true skips the housekeeping; the sweep closes events;
--                                                    release gives deliveries back; finish no longer fails a delivery for 401 or 403)
-- 4. public.worker_task(text,jsonb): the wrapper of worker_task, service_role only (no other role can run it).
-- 5. alter function ... set lock_timeout = '3s' (track E's rule; a create or replace drops a SET clause) on the two replaced functions that had it and on the four new ones that write.
--
-- Decisions made here, not recorded before (the safer choice each time; docs/ai/fixes/TRACK-08a-worker-retention.md lists them): notices are deleted when READ and older than 90 days (the FIX_LIST
-- row; the owner's summary said "notices over 90 days"), or older than 365 days whatever their state, or when their event was revoked or closed more than a day ago; notification EVENTS are never
-- deleted (they are the "announced once" memory of A7-02); a delivery is deleted 14 days after its notice was written (when sent, failed or cancelled); the storage cleanup runs in report
-- mode (nothing deleted) until the owner's chat switches the worker to apply.
begin;

-- ---------------------------------------------------------------------------------------
-- 1. Schema
-- ---------------------------------------------------------------------------------------
alter table private.notification_events add column closed_at timestamptz;
create index notification_events_open_idx on private.notification_events(created_at,id) where closed_at is null and revoked_at is null and event_type in ('session_details','session_starting','class_started');
create index notifications_age_idx on public.notifications(created_at,id);
create index support_requests_age_idx on private.support_requests(created_at);

create table private.worker_state (
 task text primary key check(task in ('retention','storage')),
 in_progress boolean not null default false,
 last_started_at timestamptz, last_finished_at timestamptz,
 pass jsonb not null default '{}'::jsonb,
 result jsonb not null default '{}'::jsonb,
 updated_at timestamptz not null default clock_timestamp()
);
alter table private.worker_state enable row level security;
revoke all on private.worker_state from public,anon,authenticated,service_role;
insert into private.worker_state(task) values('retention'),('storage');

-- ---------------------------------------------------------------------------------------
-- 2. A7-03: the stored flag, and what "current" now also means
-- ---------------------------------------------------------------------------------------
-- A session notice is over for everyone once its session has started (the start time is in the notice's hash, so a later reschedule is a new notice); a class-started notice is over a
-- day after the class ended (its own window is 30 minutes). Called by notification_worker on every cycle: bounded, and it skips what another call holds.
create or replace function private.notification_events_close(p_limit integer default 1000) returns integer
language plpgsql security definer set search_path='' as $$
declare n integer;
begin
 with c as (select e.id from private.notification_events e
   where e.closed_at is null and e.revoked_at is null and e.event_type in ('session_details','session_starting','class_started') and e.session_id is not null
    and exists(select 1 from public.group_sessions s where s.id=e.session_id and (case when e.event_type='class_started' then s.ends_at+interval '1 day' else s.starts_at end)<=clock_timestamp())
   order by e.created_at,e.id limit least(greatest(p_limit,1),5000) for update skip locked)
 update private.notification_events x set closed_at=clock_timestamp() from c where x.id=c.id;
 get diagnostics n=row_count;return n;
end $$;


-- notification_current: the 20261119120000 body, with the closed flag as the one new line (marked).
create or replace function private.notification_current(p_event uuid,p_user uuid) returns boolean language plpgsql stable security definer set search_path='' as $$
declare e private.notification_events;s public.group_sessions;
begin
 select * into e from private.notification_events where id=p_event;
 if e.id is null or e.revoked_at is not null or e.closed_at is not null then return false;end if; -- A7-03: closed_at is the stored "over for everyone" flag (see notification_events_close)
 if e.event_type not in ('session_details','session_starting','class_started') then return true;end if; -- live class: class_started
 if not private.group_notice_recipient(e.resource_id,p_user) then return false;end if;
 if e.session_id is null then return e.event_type='session_details' and e.context_hash=private.group_notice_hash(e.resource_id) and private.group_notice_upcoming(e.resource_id);end if;
 select * into s from public.group_sessions where id=e.session_id and group_id=e.resource_id;
 -- live class: "Your class has started" while the class can be joined.
 if e.event_type='class_started' then
  return coalesce(s.id is not null and not s.cancelled and s.mode='online' and s.join_url='' and clock_timestamp()<s.ends_at+interval '30 minutes'
  and exists(select 1 from private.live_class_rooms r where r.session_id=s.id),false);
 end if;
 -- live class: no "s.join_url<>''" any more (an EduLabs class Session has no link).
 return coalesce(s.id is not null and not s.cancelled and s.mode='online' and s.starts_at>clock_timestamp()
 and e.context_hash=private.session_notice_hash(s.id),false);
end $$;


-- A7-03 / A7-10: the lesson branch of notification_link as one set-based statement. A lesson notice opens something while the lesson is published, has a published part, and the user is
-- enrolled (active, not expired) in an active run of the lesson's published course in an active space: the link is that run's first published part. (The old code asked
-- can_view_lesson, which an active enrollment gives, then the first published part by position, then the first run by id the user is enrolled in: the same three answers, 25 times 10 ms.)
create or replace function private.notice_lesson_link(p_lesson uuid,p_user uuid) returns text language sql stable security definer set search_path='' as $$
 select '/courses/'||c.id||'/chapters/'||s.id||'?offering='||o.id
 from public.lessons l join public.course_modules m on m.id=l.module_id join public.courses c on c.id=m.course_id join public.organizations g on g.id=c.organization_id
  join public.course_offerings o on o.course_id=c.id join public.enrollments en on en.offering_id=o.id and en.user_id=p_user
  join lateral (select x.id from public.lesson_segments x where x.lesson_id=l.id and x.status='published' order by x.position limit 1) s on true
 where l.id=p_lesson and l.status='published' and c.status='published' and g.status='active' and o.status='active' and en.status='active'
  and (en.expires_at is null or en.expires_at>now()) and (en.enrolled_at is null or en.enrolled_at<=now())
  and exists(select 1 from public.profiles p where p.id=p_user and p.status='active')
 order by o.id limit 1
$$;

-- notification_link: the 20261217120000 body (the new-exams line is there, no legacy table), the lesson branch changed (marked); the caller must still be p_user.
create or replace function private.notification_link(p_event uuid,p_user uuid) returns text language plpgsql stable security definer set search_path='' as $$
declare e private.notification_events; l public.lessons; course uuid; part uuid; off uuid; exam_ uuid;
begin
 if p_user is distinct from private.current_app_user_id() then return null;end if;
 select * into e from private.notification_events where id=p_event;
 if e.event_type='account_approved' then return null;
 elsif e.event_type='support_reply' then if private.support_access(e.resource_id) then return '/support?ticket='||e.resource_id;end if;
 elsif e.event_type in ('session_starting','session_details','class_started') then
  -- live class: "starts soon" and "has started" for an EduLabs class open the class page; everything else opens Groups as before.
  if private.notification_current(e.id,p_user) then
   if e.event_type in ('session_starting','class_started') and exists(select 1 from public.group_sessions s where s.id=e.session_id and s.mode='online' and s.join_url='') then return '/class/'||e.session_id;end if;
   return '/groups';
  end if;
 elsif e.event_type='exam_released' then
  -- A result of the new exams (20261114120000): the resource is the result; the link opens that exam once the student may see the result.
  select r.exam_id into exam_ from private.exam_results r where r.id=e.resource_id and r.user_id=p_user and private.exam_released(r.id);
  if exam_ is not null then return '/exams/'||exam_;end if;
 elsif e.event_type='homework_released' then
  select a.lesson_id,a.offering_id,a.segment_id into l.id,off,part from public.homework_submissions s join public.homework_assignments a on a.id=s.assignment_id join private.homework_corrections c on c.submission_id=s.id where s.id=e.resource_id and s.user_id=p_user and c.released_at is not null and private.homework_enrolled(a.id);
 elsif e.event_type='lesson_published' then
  return private.notice_lesson_link(e.resource_id,p_user); -- A7-03: one set-based statement (the part and the run the user is enrolled in), the same link as before
 end if;
 if l.id is not null then
  select m.course_id into course from public.course_modules m join public.lessons x on x.module_id=m.id where x.id=l.id;
  if part is null then select s.id into part from public.lesson_segments s where s.lesson_id=l.id and s.status='published' order by s.position limit 1;
  elsif not exists(select 1 from public.lesson_segments s where s.id=part and s.lesson_id=l.id and s.status='published') then return null;end if;
  if off is null then select o.id into off from public.course_offerings o where o.course_id=course and private.is_enrolled(o.id) order by o.id limit 1;end if;
  if part is not null and off is not null then return '/courses/'||course||'/chapters/'||part||'?offering='||off;end if;
  -- (b) NEW: homework in a lesson with no published part opens the lesson page by its id (a published lesson only: the page refuses any other).
  if part is null and off is not null and e.event_type='homework_released' and exists(select 1 from public.lessons x where x.id=l.id and x.status='published') then
   return '/courses/'||course||'/lessons/'||l.id||'?offering='||off;end if;
 end if;return null;
end $$;

-- A7-10: true while the notice would open something. A lesson notice by the set-based link above; a homework, exam or support notice by notification_link itself (which is null when
-- the resource is gone or the user may not open it; the caller must be p_user, as in notification_link); a session notice by notification_current; an informational notice
-- ("account approved" has no link by design) stays true.
create or replace function private.notification_opens(p_event uuid,p_user uuid) returns boolean language plpgsql stable security definer set search_path='' as $$
declare t text;r uuid;k text;
begin
 select e.event_type,e.resource_id,e.event_key into t,r,k from private.notification_events e where e.id=p_event;
 if t is null then return false;end if;
 -- The demo seed (keys 'demo:<space>:...', written directly by demo_fill_core) has notices whose resource matches nothing (Part 8, fixed with the demo in track I); they stay listed as they were.
 if k like 'demo:%' then return true;end if;
 if t='lesson_published' then return private.notice_lesson_link(r,p_user) is not null;end if;
 if t in ('homework_released','exam_released','support_reply') then return private.notification_link(p_event,p_user) is not null;end if;
 return true;
end $$;

create or replace function private.notification_visible(p_event uuid,p_user uuid) returns boolean language sql stable security definer set search_path='' as $$
 select p_user=(select private.current_app_user_id()) and private.notification_current(p_event,p_user) and private.notification_opens(p_event,p_user)
$$;

-- notification_command: the 20261015185510 body; the list branch skips closed events and notices that open nothing, and the new count branch (marked) is the 30-second poll.
create or replace function private.notification_command(p_action text,p_data jsonb) returns jsonb language plpgsql security definer set search_path='' as $$
declare u uuid:=private.current_app_user_id();kind text;sub private.push_subscriptions;n integer;item record;page integer:=coalesce((p_data->>'page')::int,0);filter text:=coalesce(p_data->>'filter','all');
begin
 if u is null then raise exception 'Sign in required' using errcode='42501';end if;
 if p_data is null or jsonb_typeof(p_data)<>'object' or octet_length(p_data::text)>12000 then raise exception 'Invalid input' using errcode='23514';end if;
 if p_action='list' then
  if page not between 0 and 100000 or filter not in ('all','read','unread') then raise exception 'Invalid filter' using errcode='23514';end if;
  -- A7-03 / A7-10: only notices of events that are not revoked or closed (the stored flags, an index lookup) are looked at, and of those only the ones that are current and open something.
  -- The 25 rows are chosen first and only those get a link (the link is the one expensive part).
  return jsonb_build_object('unread',(select count(*) from public.notifications n join private.notification_events e on e.id=n.event_id where n.recipient_id=u and n.in_app and n.read_at is null and e.revoked_at is null and e.closed_at is null and private.notification_current(n.event_id,u) and private.notification_opens(n.event_id,u)),
   'rows',coalesce((select jsonb_agg(to_jsonb(y) order by y.created_at desc,y.id) from (select x.id,x.event_type,x.created_at,x.read_at,private.notification_link(x.event_id,u) link from (select n.id,n.event_id,n.event_type,n.created_at,n.read_at from public.notifications n join private.notification_events e on e.id=n.event_id where n.recipient_id=u and n.in_app and e.revoked_at is null and e.closed_at is null and private.notification_current(n.event_id,u) and private.notification_opens(n.event_id,u) and (filter='all' or (n.read_at is null)=(filter='unread')) order by n.created_at desc,n.id limit 25 offset page*25) x) y),'[]'::jsonb),'page',page);
 -- A7-03: the 30-second poll asks for the number only: no rows, no links.
 elsif p_action='count' then
  return jsonb_build_object('unread',(select count(*) from public.notifications n join private.notification_events e on e.id=n.event_id where n.recipient_id=u and n.in_app and n.read_at is null and e.revoked_at is null and e.closed_at is null and private.notification_current(n.event_id,u) and private.notification_opens(n.event_id,u)));
 elsif p_action in ('read','unread','read-all') then
  update public.notifications set read_at=case when p_action='unread' then null else clock_timestamp() end where recipient_id=u and (p_action='read-all' or id=(p_data->>'id')::uuid);return jsonb_build_object('ok',true);
 elsif p_action='preferences' then
  return coalesce((select jsonb_agg(to_jsonb(p)-'user_id') from public.notification_preferences p where user_id=u),'[]'::jsonb);
 elsif p_action='preference' then
  insert into public.notification_preferences(user_id,event_type,in_app,push) values(u,p_data->>'event',(p_data->>'inApp')::boolean,(p_data->>'push')::boolean) on conflict(user_id,event_type) do update set in_app=excluded.in_app,push=excluded.push,updated_at=clock_timestamp();
  update private.notification_deliveries d set status='cancelled',lease_token=null where d.status in ('pending','leased') and exists(select 1 from public.notifications n where n.id=d.notification_id and n.recipient_id=u and n.event_type=p_data->>'event') and not (p_data->>'push')::boolean;return jsonb_build_object('ok',true);
 elsif p_action='subscribe' then
  -- Fixed provider suffixes prevent arbitrary endpoint SSRF. No credentials, fragments, ports or controls.
  if coalesce(p_data->>'endpoint','') !~ '^https://(fcm\.googleapis\.com|updates\.push\.services\.mozilla\.com|updates\.push\.services\.mozilla\.org|[a-z0-9-]+\.notify\.windows\.com|web\.push\.apple\.com)/[A-Za-z0-9_/:?=&%+.~-]+$' or length(p_data->>'endpoint')>2048
   or coalesce(p_data->>'p256dh','') !~ '^[A-Za-z0-9_-]{87}=?$' or coalesce(p_data->>'auth','') !~ '^[A-Za-z0-9_-]{22}={0,2}$' then raise exception 'Unsupported push endpoint or keys' using errcode='23514';end if;
  perform pg_advisory_xact_lock(hashtextextended('push:'||u,0));
  if (select count(*) from private.push_subscriptions where user_id=u and active)>=10 and not exists(select 1 from private.push_subscriptions where user_id=u and endpoint=p_data->>'endpoint') then raise exception 'Subscription limit' using errcode='23514';end if;
  select * into sub from private.push_subscriptions where endpoint=p_data->>'endpoint' for update;
  if sub.id is not null and sub.user_id<>u then raise exception 'Subscription belongs to another account' using errcode='42501';end if;
  insert into private.push_subscriptions(user_id,endpoint,p256dh,auth) values(u,p_data->>'endpoint',p_data->>'p256dh',p_data->>'auth') on conflict(endpoint) do update set p256dh=excluded.p256dh,auth=excluded.auth,active=true,updated_at=clock_timestamp();return jsonb_build_object('ok',true);
 elsif p_action='unsubscribe' then
  update private.push_subscriptions set active=false,updated_at=clock_timestamp() where user_id=u and endpoint=p_data->>'endpoint';return jsonb_build_object('ok',true);
 else raise exception 'Unknown action' using errcode='23514';end if;
end $$;

-- notification_worker: the 20261220120000 body (track E's fan-out drain and push release stay as they were, in the same order), with the A7-04, A7-05 and A7-08 lines marked.
create or replace function private.notification_worker(p_action text,p_data jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$

declare session_row record;d private.notification_deliveries;recipient uuid[];result jsonb;drained jsonb;n integer;
 batch integer:=least(greatest(coalesce(nullif(p_data->>'limit','')::integer,200),1),200);
begin
 if p_action in ('claim','sweep') then
  -- A7-01/A7-11: the worker's loop fills in the notices of the fan-out jobs (batches of 200), then creates the push deliveries of the session notices that have stood
  -- for 2 minutes (A7-02). Both are bounded per call; a larger backlog is finished by the next calls.
  -- A7-04: a call with again=true only claims. The first call of a cycle does the housekeeping, the calls that follow at once (while a claim comes back full) do not repeat it.
  if coalesce(p_data->>'again','')<>'true' or p_action='sweep' then
  drained:=private.notification_fanout_drain();
  perform private.notification_release_pushes();
  perform private.notification_events_close();
  for session_row in select x.* from public.group_sessions x join public.study_groups g on g.id=x.group_id
  where x.mode='online' and not x.cancelled and g.status='active' -- live class: no "x.join_url<>''": an EduLabs class Session gets the reminder too
  and x.starts_at between clock_timestamp() and clock_timestamp()+interval '15 minutes'
  and exists(select 1 from public.group_memberships m where m.group_id=x.group_id and private.group_notice_recipient(g.id,m.user_id)
   and (coalesce((select in_app from public.notification_preferences where user_id=m.user_id and event_type='session_starting'),true) or coalesce((select push from public.notification_preferences where user_id=m.user_id and event_type='session_starting'),false))
   and not exists(select 1 from public.notifications n join private.notification_events e on e.id=n.event_id where e.event_key='reminder:'||x.id||':'||x.version||':'||private.session_notice_hash(x.id) and n.recipient_id=m.user_id))
  order by x.starts_at,x.id limit 500 loop
   select array_agg(distinct m.user_id order by m.user_id) into recipient from public.group_memberships m where m.group_id=session_row.group_id and private.group_notice_recipient(m.group_id,m.user_id);
   perform private.emit_session_notice('reminder:'||session_row.id||':'||session_row.version||':'||private.session_notice_hash(session_row.id),'session_starting',session_row.group_id,session_row.id,recipient);
  end loop;
  if p_action='sweep' then return jsonb_build_object('ok',true,'more',coalesce((drained->>'more')::boolean,false));end if;
  update private.notification_deliveries set status='failed',lease_token=null,lease_until=null where status='leased' and lease_until<clock_timestamp() and attempts>=8;
  update private.notification_deliveries x set status='cancelled',lease_token=null where status in ('pending','leased') and (not exists(select 1 from private.push_subscriptions s where s.id=x.subscription_id and s.active) or exists(select 1 from public.notifications n join public.notification_preferences p on p.user_id=n.recipient_id and p.event_type=n.event_type where n.id=x.notification_id and not p.push) or not exists(select 1 from public.notifications n join public.profiles p on p.id=n.recipient_id and p.status='active' where n.id=x.notification_id) or exists(select 1 from public.notifications n where n.id=x.notification_id and not private.notification_current(n.event_id,n.recipient_id)));
  end if;
  with due as (select id from private.notification_deliveries where (status='pending' or status='leased' and lease_until<clock_timestamp()) and next_attempt_at<=clock_timestamp() and attempts<8 order by next_attempt_at,id for update skip locked limit batch), claimed as (update private.notification_deliveries x set status='leased',lease_token=gen_random_uuid(),lease_until=clock_timestamp()+interval '5 minutes',attempts=attempts+1 from due where x.id=due.id returning x.*)
  select coalesce(jsonb_agg(jsonb_build_object('id',x.id,'lease',x.lease_token,'endpoint',s.endpoint,'p256dh',s.p256dh,'auth',s.auth)),'[]'::jsonb) into result from claimed x join private.push_subscriptions s on s.id=x.subscription_id;return result;
 elsif p_action='check' then
  select * into d from private.notification_deliveries where id=(p_data->>'id')::uuid for update;
  if d.id is null or d.status<>'leased' or d.lease_token is distinct from (p_data->>'lease')::uuid or d.lease_until<=clock_timestamp() then return jsonb_build_object('valid',false);end if;
  if not exists(select 1 from public.notifications n join private.push_subscriptions s on s.id=d.subscription_id and s.active
   join public.profiles p on p.id=n.recipient_id and p.status='active'
   join public.notification_preferences pref on pref.user_id=n.recipient_id and pref.event_type=n.event_type and pref.push
   where n.id=d.notification_id and private.notification_current(n.event_id,n.recipient_id)) then
   update private.notification_deliveries set status='cancelled',lease_token=null,lease_until=null where id=d.id;return jsonb_build_object('valid',false);
  end if;
  return jsonb_build_object('valid',true);
 elsif p_action='finish' then
  select * into d from private.notification_deliveries where id=(p_data->>'id')::uuid for update;
  if d.status<>'leased' or d.lease_token is distinct from (p_data->>'lease')::uuid or d.lease_until<=clock_timestamp() then raise exception 'Expired lease' using errcode='PT409';end if;
  if (p_data->>'status')::int in (404,410) then update private.push_subscriptions set active=false where id=d.subscription_id;end if;
  update private.notification_deliveries set status=case when (p_data->>'status')::int between 200 and 299 then 'sent' when (p_data->>'status')::int in (400,404,410,413) or attempts>=8 then 'failed' else 'pending' end,last_status=(p_data->>'status')::int,sent_at=case when (p_data->>'status')::int between 200 and 299 then clock_timestamp() end,next_attempt_at=clock_timestamp()+make_interval(secs=>least(3600,(power(2,attempts)*30)::int)),lease_token=null,lease_until=null where id=d.id;return jsonb_build_object('ok',true);
  -- A7-08: a 401 or 403 from the push provider is not the delivery's fault (the key is wrong or rotated). The worker stops, alerts, and gives the deliveries back: pending again,
  -- the attempt stays counted (so one bad subscription still ends after 8 tries), due again after p_data.seconds (60 s to 1 hour, 15 minutes if absent). p_data.items is a list of {id,lease}, at most 200; a lease that expired is skipped.
 elsif p_action='release' then
  if jsonb_typeof(p_data->'items')<>'array' or jsonb_array_length(p_data->'items')>200 then raise exception 'Invalid input' using errcode='23514';end if;
  update private.notification_deliveries x set status='pending',lease_token=null,lease_until=null,
   next_attempt_at=clock_timestamp()+make_interval(secs=>least(3600,greatest(60,coalesce(nullif(p_data->>'seconds','')::integer,900))))
   from jsonb_to_recordset(p_data->'items') as i(id uuid,lease uuid) where x.id=i.id and x.status='leased' and x.lease_token=i.lease and x.lease_until>clock_timestamp();
  get diagnostics n=row_count;return jsonb_build_object('ok',true,'released',n);
 else raise exception 'Unknown action' using errcode='23514';end if;
end $$;

-- ---------------------------------------------------------------------------------------
-- 3. A7-09: retention. One pass a week, in bounded batches (1,000 rows a statement, about 8 seconds a call); the worker calls it again at once while a pass is not finished.
-- ---------------------------------------------------------------------------------------
-- What goes: deliveries that are sent, failed or cancelled and whose notice is older than 14 days; notices that are read and older than 90 days, or older than 365 days, or whose event was
-- revoked or closed more than a day ago (a notice with a delivery that is still pending or leased waits); support_requests older than 1 day; push subscriptions that are inactive and
-- older than 30 days with no delivery left. What stays: notification EVENTS (the "announced once" memory), and every support ticket, message and audit row.
-- Two workers never run it at once: the state row is taken with FOR UPDATE SKIP LOCKED.
create or replace function private.worker_retention(p_force boolean default false) returns jsonb
language plpgsql security definer set search_path='' as $$
declare st private.worker_state; started timestamptz:=clock_timestamp(); lim constant integer:=1000; ids uuid[]; n integer; hit boolean:=false;
 got jsonb:=jsonb_build_object('deliveries',0,'notices',0,'supportRequests',0,'subscriptions',0); total jsonb; finished boolean;
begin
 select * into st from private.worker_state where task='retention' for update skip locked;
 if st.task is null then return jsonb_build_object('ran',false,'reason','busy');end if;
 if not st.in_progress and not coalesce(p_force,false) and st.last_finished_at is not null and st.last_finished_at>clock_timestamp()-interval '7 days' then
  return jsonb_build_object('ran',false,'reason','not_due','lastFinishedAt',st.last_finished_at);
 end if;
 if not st.in_progress then
  update private.worker_state set in_progress=true,last_started_at=clock_timestamp(),pass=jsonb_build_object('deliveries',0,'notices',0,'supportRequests',0,'subscriptions',0),updated_at=clock_timestamp() where task='retention';
 end if;
 -- 1. finished deliveries
 loop
  if clock_timestamp()>started+interval '8 seconds' then hit:=true;exit;end if;
  with v as (select d.id from private.notification_deliveries d join public.notifications x on x.id=d.notification_id
    where d.status in ('sent','failed','cancelled') and x.created_at<clock_timestamp()-interval '14 days' order by d.id limit lim for update of d skip locked)
  delete from private.notification_deliveries d using v where d.id=v.id;
  get diagnostics n=row_count;got:=jsonb_set(got,'{deliveries}',to_jsonb((got->>'deliveries')::integer+n));
  exit when n<lim;
 end loop;
 -- 2. notices (their finished deliveries go first; the notice stays while a delivery is pending or leased)
 loop
  if clock_timestamp()>started+interval '8 seconds' then hit:=true;exit;end if;
  select array_agg(v.id) into ids from (select x.id from public.notifications x join private.notification_events e on e.id=x.event_id
    where ((x.read_at is not null and x.created_at<clock_timestamp()-interval '90 days') or x.created_at<clock_timestamp()-interval '365 days'
     or e.revoked_at<clock_timestamp()-interval '1 day' or e.closed_at<clock_timestamp()-interval '1 day')
    and not exists(select 1 from private.notification_deliveries d where d.notification_id=x.id and d.status in ('pending','leased'))
    order by x.created_at,x.id limit lim for update of x skip locked) v;
  exit when ids is null;
  delete from private.notification_deliveries d where d.notification_id=any(ids) and d.status in ('sent','failed','cancelled');
  delete from public.notifications x where x.id=any(ids) and not exists(select 1 from private.notification_deliveries d where d.notification_id=x.id);
  get diagnostics n=row_count;got:=jsonb_set(got,'{notices}',to_jsonb((got->>'notices')::integer+n));
  exit when n<lim;
 end loop;
 -- 3. support idempotency rows
 loop
  if clock_timestamp()>started+interval '8 seconds' then hit:=true;exit;end if;
  delete from private.support_requests r where (r.actor_id,r.request_id) in (select q.actor_id,q.request_id from private.support_requests q where q.created_at<clock_timestamp()-interval '1 day' limit lim);
  get diagnostics n=row_count;got:=jsonb_set(got,'{supportRequests}',to_jsonb((got->>'supportRequests')::integer+n));
  exit when n<lim;
 end loop;
 -- 4. inactive push subscriptions
 loop
  if clock_timestamp()>started+interval '8 seconds' then hit:=true;exit;end if;
  delete from private.push_subscriptions s where s.id in (select q.id from private.push_subscriptions q where not q.active and q.updated_at<clock_timestamp()-interval '30 days'
    and not exists(select 1 from private.notification_deliveries d where d.subscription_id=q.id) limit lim);
  get diagnostics n=row_count;got:=jsonb_set(got,'{subscriptions}',to_jsonb((got->>'subscriptions')::integer+n));
  exit when n<lim;
 end loop;
 -- A step that stopped because the time was up leaves the pass open; the next call goes on. A pass that ran every step to the end is finished.
 finished:=not hit;
 total:=case when st.in_progress then st.pass else jsonb_build_object('deliveries',0,'notices',0,'supportRequests',0,'subscriptions',0) end;
 total:=jsonb_build_object('deliveries',(total->>'deliveries')::integer+(got->>'deliveries')::integer,'notices',(total->>'notices')::integer+(got->>'notices')::integer,
  'supportRequests',(total->>'supportRequests')::integer+(got->>'supportRequests')::integer,'subscriptions',(total->>'subscriptions')::integer+(got->>'subscriptions')::integer);
 if finished then
  update private.worker_state set in_progress=false,last_finished_at=clock_timestamp(),pass='{}'::jsonb,result=total,updated_at=clock_timestamp() where task='retention';
 else
  update private.worker_state set pass=total,updated_at=clock_timestamp() where task='retention';
 end if;
 return jsonb_build_object('ran',true,'finished',finished,'deleted',got,'passTotal',total);
end $$;

-- ---------------------------------------------------------------------------------------
-- 4. A7-16: the storage cleanup list, for the worker. Once a day (the state row), at most 500 objects a bucket.
-- ---------------------------------------------------------------------------------------
-- The list is the one the operator script (scripts/lms-storage-maintenance.cjs) has, plus the exam uploads (A6a-04's private.expired_exam_uploads):
--   course media  a pending upload past its expiry, or an archived asset, that nothing references (the view private.expired_media_uploads checks all six references) and whose file is still
--                 in Storage; in apply mode the asset is first marked archived (the claim: only rows that are still unreferenced and expired or archived are updated) and a failure keeps the row for the next run
--   homework      the files of student photos a manager deleted (status deleted) that are still in Storage
--   exams         the files of an exam upload that never became ready (pending past its expiry) and are still in Storage; a ready file nothing references is only COUNTED (a teacher may still attach it)
-- Objects with no row at all (orphans) are only counted, per bucket, never removed (V1 rule): the object must be older than an hour, so an upload in progress is not counted.
-- p_mode 'report' lists and counts and changes nothing; 'apply' also claims the media rows and returns the paths for the worker to remove through the Storage API.
create or replace function private.worker_storage(p_mode text,p_force boolean default false) returns jsonb
language plpgsql security definer set search_path='' as $$
declare st private.worker_state; lim constant integer:=500; media jsonb; hw jsonb; ex jsonb; counts jsonb; orphans jsonb; ready_hw integer; ready_ex integer; res jsonb;
begin
 if p_mode is null or p_mode not in ('report','apply') then raise exception 'Invalid input' using errcode='23514';end if;
 select * into st from private.worker_state where task='storage' for update skip locked;
 if st.task is null then return jsonb_build_object('ran',false,'reason','busy');end if;
 if not coalesce(p_force,false) and st.last_finished_at is not null and st.last_finished_at>clock_timestamp()-interval '1 day' then
  return jsonb_build_object('ran',false,'reason','not_due','lastFinishedAt',st.last_finished_at);
 end if;
 update private.worker_state set in_progress=true,last_started_at=clock_timestamp(),updated_at=clock_timestamp() where task='storage';
 if p_mode='apply' then
  with c as (select m.id from public.media_assets m where m.storage_provider='supabase' and ((m.status='pending' and m.upload_expires_at<now()) or m.status='archived')
    and exists(select 1 from private.expired_media_uploads u where u.id=m.id)
    and exists(select 1 from storage.objects o where o.bucket_id=m.bucket and o.name=m.object_path)
    order by m.upload_expires_at,m.id limit lim for update of m skip locked),
   u as (update public.media_assets m set status='archived' from c where m.id=c.id returning m.bucket,m.object_path)
  select coalesce(jsonb_agg(jsonb_build_object('bucket',u.bucket,'path',u.object_path)),'[]'::jsonb) into media from u;
 else
  select coalesce(jsonb_agg(jsonb_build_object('bucket',x.bucket,'path',x.object_path)),'[]'::jsonb) into media from (select m.bucket,m.object_path from public.media_assets m
   where m.storage_provider='supabase' and ((m.status='pending' and m.upload_expires_at<now()) or m.status='archived') and exists(select 1 from private.expired_media_uploads u where u.id=m.id)
    and exists(select 1 from storage.objects o where o.bucket_id=m.bucket and o.name=m.object_path) order by m.upload_expires_at,m.id limit lim) x;
 end if;
 select coalesce(jsonb_agg(x.path),'[]'::jsonb) into hw from (select u.path from private.expired_homework_uploads u where u.status='deleted'
  and exists(select 1 from storage.objects o where o.bucket_id='lms-homework' and o.name=u.path) order by u.path limit lim) x;
 select coalesce(jsonb_agg(x.path),'[]'::jsonb) into ex from (select u.path from private.expired_exam_uploads u where u.status='pending'
  and exists(select 1 from storage.objects o where o.bucket_id='lms-exams' and o.name=u.path) order by u.path limit lim) x;
 select count(*)::integer into ready_hw from private.expired_homework_uploads u where u.status='ready';
 select count(*)::integer into ready_ex from private.expired_exam_uploads u where u.status='ready';
 -- Orphans: objects of the four buckets that no row names, older than an hour; counted up to 10,000 a bucket.
 orphans:=jsonb_build_object(
  'lms-course-media',(select count(*) from (select 1 from storage.objects o where o.bucket_id='lms-course-media' and coalesce((to_jsonb(o)->>'created_at')::timestamptz,'-infinity')<clock_timestamp()-interval '1 hour'
    and not exists(select 1 from public.media_assets m where m.bucket=o.bucket_id and m.object_path=o.name) limit 10000) q),
  'lms-homework',(select count(*) from (select 1 from storage.objects o where o.bucket_id='lms-homework' and coalesce((to_jsonb(o)->>'created_at')::timestamptz,'-infinity')<clock_timestamp()-interval '1 hour'
    and not exists(select 1 from private.homework_uploads u where u.path=o.name) limit 10000) q),
  'lms-exams',(select count(*) from (select 1 from storage.objects o where o.bucket_id='lms-exams' and coalesce((to_jsonb(o)->>'created_at')::timestamptz,'-infinity')<clock_timestamp()-interval '1 hour'
    and not exists(select 1 from private.exam_uploads u where u.path=o.name) limit 10000) q),
  'lms-avatars',(select count(*) from (select 1 from storage.objects o where o.bucket_id='lms-avatars' and coalesce((to_jsonb(o)->>'created_at')::timestamptz,'-infinity')<clock_timestamp()-interval '1 hour'
    and not exists(select 1 from private.account_avatar_assets a where a.object_path=o.name) limit 10000) q));
 counts:=jsonb_build_object('media',jsonb_array_length(media),'homework',jsonb_array_length(hw),'exams',jsonb_array_length(ex),'readyUnreferencedHomework',ready_hw,'readyUnreferencedExams',ready_ex);
 res:=jsonb_build_object('ran',true,'mode',p_mode,'counts',counts,'orphans',orphans);
 update private.worker_state set in_progress=false,last_finished_at=clock_timestamp(),result=jsonb_build_object('mode',p_mode,'counts',counts,'orphans',orphans),updated_at=clock_timestamp() where task='storage';
 -- The paths only in apply mode: the worker removes them (a failure leaves the file in Storage, so tomorrow's list has it again).
 if p_mode='apply' then res:=res||jsonb_build_object('remove',jsonb_build_object('media',media,'homework',hw,'exams',ex));end if;
 return res;
end $$;

-- ---------------------------------------------------------------------------------------
-- 5. A7-05 / A7-08: the counts the monitor shows (the worker writes them to its status file every few minutes)
-- ---------------------------------------------------------------------------------------
create or replace function private.worker_stats() returns jsonb language sql stable security definer set search_path='' as $$
 select jsonb_build_object(
  'at',clock_timestamp(),
  'deliveries',(select jsonb_build_object('pending',count(*) filter(where status='pending'),'leased',count(*) filter(where status='leased'),'failed',count(*) filter(where status='failed'),
    'sent',count(*) filter(where status='sent'),'cancelled',count(*) filter(where status='cancelled'),
    'pendingOlderThanHour',count(*) filter(where status in ('pending','leased') and next_attempt_at<clock_timestamp()-interval '1 hour')) from private.notification_deliveries),
  'fanout',(select jsonb_build_object('pending',count(*),'oldestPendingSeconds',coalesce(extract(epoch from clock_timestamp()-min(created_at))::integer,0)) from private.notification_fanout_jobs where status='pending'),
  'retention',(select jsonb_build_object('lastFinishedAt',last_finished_at,'inProgress',in_progress,'result',result) from private.worker_state where task='retention'),
  'storage',(select jsonb_build_object('lastFinishedAt',last_finished_at,'result',result) from private.worker_state where task='storage'),
  'estimates',jsonb_build_object('notices',(select greatest(reltuples,0)::bigint from pg_class where oid='public.notifications'::regclass),'deliveries',(select greatest(reltuples,0)::bigint from pg_class where oid='private.notification_deliveries'::regclass)))
$$;

-- The one entry of the worker for these jobs: public.worker_task, service_role only.
create or replace function private.worker_task(p_task text,p_data jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
begin
 if p_data is null or jsonb_typeof(p_data)<>'object' then raise exception 'Invalid input' using errcode='23514';end if;
 if p_task='retention' then return private.worker_retention(coalesce((p_data->>'force')::boolean,false));
 elsif p_task='storage' then return private.worker_storage(coalesce(p_data->>'mode','report'),coalesce((p_data->>'force')::boolean,false));
 elsif p_task='stats' then return private.worker_stats();
 else raise exception 'Unknown task' using errcode='23514';end if;
end $$;
create or replace function public.worker_task(p_task text,p_data jsonb default '{}') returns jsonb language sql security invoker set search_path='' as $$select private.worker_task(p_task,p_data)$$;

-- Nobody but the owner, and service_role through worker_task.
revoke all on function private.notification_events_close(integer),private.notice_lesson_link(uuid,uuid),private.notification_opens(uuid,uuid),private.worker_retention(boolean),private.worker_storage(text,boolean),
 private.worker_stats(),private.worker_task(text,jsonb),public.worker_task(text,jsonb) from public,anon,authenticated,service_role;
grant execute on function private.worker_task(text,jsonb),private.worker_retention(boolean),private.worker_storage(text,boolean),private.worker_stats(),public.worker_task(text,jsonb) to service_role;

-- ---------------------------------------------------------------------------------------
-- 6. Time limits: a create or replace drops a function's SET clause; track E's lock_timeout comes back on the two functions that had it, and the four new ones that write take it too.
-- ---------------------------------------------------------------------------------------
alter function private.notification_command(text,jsonb) set lock_timeout = '3s';
alter function private.notification_worker(text,jsonb) set lock_timeout = '3s';
alter function private.notification_events_close(integer) set lock_timeout = '3s';
alter function private.worker_retention(boolean) set lock_timeout = '3s';
alter function private.worker_storage(text,boolean) set lock_timeout = '3s';
alter function private.worker_task(text,jsonb) set lock_timeout = '3s';

notify pgrst,'reload schema';

commit;
