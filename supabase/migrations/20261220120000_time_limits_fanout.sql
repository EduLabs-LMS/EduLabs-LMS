-- Track 6 (FIX_LIST group 6, time limits and notification fan-out): A0-06 and A6a-12 (a lock_timeout on every function that locks a shared row), A7-01, A7-11 (the fan-out
-- of a notice leaves the teacher's transaction above 200 recipients), A7-02 (a lesson is announced once; session pushes wait 2 minutes), A7-18 (one "account approved" per enrollment).
-- DRAFT: not applied anywhere except the local test database the SQL runner builds; the owner's chat reviews it and applies it on dev. Applied after
-- 20261219120000_content_locks.sql (part D2); no earlier migration is edited. docs/ai/fixes/TRACK-06-time-limits-fanout.md has the proofs, the md5 of every changed function
-- and the proconfig of every function on the time-limit list after the apply.
--
-- 1. Schema (private only, no grant, no policy): the job table private.notification_fanout_jobs; push_due_at and push_released_at on private.notification_events; two indexes.
-- 2. Six new private functions (nobody can execute them but the owner and, through notification_worker, service_role):
--      notification_fanout_limit()  the ONE named constant: 200 (the inline limit and the batch size)
--      notification_fanout_large(kind, source)  true when the course or Group has more than 200 recipients (counts at most 201 rows)
--      notification_announced(key, type, resource)  true when this key, or this lesson / enrollment, was announced before (the "once" rule; also finds announcements made before this migration)
--      notification_fanout_enqueue(...)  writes one job row (on conflict do nothing)
--      notification_fanout_drain(batches, seconds)  fills in the notices of the pending jobs, 200 recipients a batch, bounded; safe to run twice (on conflict do nothing on the notice key)
--      notification_release_pushes(limit)  creates the push deliveries of a session notice that has stood for 2 minutes without a newer revision
-- 3. Five functions replaced, each starting from the latest migration that defines it (create or replace keeps their grants):
--      private.notification_business_event()  <-  20261127130000_homework_marks_immediate.sql  (the live definition after 20261217120000)
--      private.emit_notification(text,text,uuid,uuid,uuid[])  <-  20261015185510_complete_notifications_support_workflows.sql
--      private.emit_group_joining_notice(uuid,uuid)  <-  20261015185510_complete_notifications_support_workflows.sql
--      private.emit_class_started(uuid)  <-  20261119120000_live_class.sql
--      private.notification_worker(text,jsonb)  <-  20261119120000_live_class.sql
-- 4. alter function ... set lock_timeout = '3s' on the 67 functions of the time-limit list and the three new job functions (a SET clause, not a body rewrite, so every other
--    function keeps the body D1 and D2 gave it; each keeps search_path = ''). Left out, and listed in the write-up as "with the stage feature": set_student_stage_preference,
--    website_command, review_website_resource (track B closed them to every client role). academic_command stays on the list.
--
-- Decisions: A7-02 (owner, 2026-11-18, option a) and A7-18 are applied as recorded. A fan-out of 200 recipients or fewer is still written inline, in the teacher's transaction,
-- exactly as before; only a larger one becomes a job, and a job waits for the notification worker (A7-05: it is not running on staging yet). Push stays off everywhere.
begin;

-- ---------------------------------------------------------------------------------------
-- 1. Schema
-- ---------------------------------------------------------------------------------------
create table private.notification_fanout_jobs (
 id uuid primary key default gen_random_uuid(),
 kind text not null check(kind in ('course_publish','lesson','group_details','session_details','class_started')),
 event_key text not null unique check(length(event_key)<=300),
 event_type text not null check(event_type in ('lesson_published','session_details','class_started')),
 organization_id uuid, resource_id uuid not null,
 source_kind text not null check(source_kind in ('course','group')), source_id uuid not null,
 session_id uuid, revision bigint,
 after_user uuid, batches integer not null default 0 check(batches>=0),
 status text not null default 'pending' check(status in ('pending','done','skipped')),
 created_at timestamptz not null default clock_timestamp(), finished_at timestamptz
);
create index notification_fanout_jobs_pending_idx on private.notification_fanout_jobs(created_at,id) where status='pending';
alter table private.notification_fanout_jobs enable row level security;
revoke all on private.notification_fanout_jobs from public,anon,authenticated;

alter table private.notification_events add column push_due_at timestamptz, add column push_released_at timestamptz;
create index notification_events_push_due_idx on private.notification_events(push_due_at,id) where push_due_at is not null and push_released_at is null;
create index notification_events_once_idx on private.notification_events(resource_id) where event_type in ('lesson_published','account_approved');

-- ---------------------------------------------------------------------------------------
-- 2. The new functions
-- ---------------------------------------------------------------------------------------
-- The one named constant: the inline limit (a fan-out of this many recipients or fewer is written in the teacher's transaction) and the batch size of the drain.
create or replace function private.notification_fanout_limit() returns integer language sql immutable set search_path='' as $$select 200$$;

-- True when a fan-out to this course's students or this Group's members is larger than the limit. It reads at most limit+1 rows, so the check does not grow with the class.
-- A course counts enrollments (a student in two runs of the course counts twice): that can only turn a fan-out of about 200 into a job, which is always safe.
create or replace function private.notification_fanout_large(p_kind text,p_source uuid) returns boolean
language plpgsql security definer set search_path='' as $$
declare lim integer:=private.notification_fanout_limit(); n integer;
begin
 if p_kind='course' then
  select count(*) into n from (select 1 from public.enrollments e join public.course_offerings o on o.id=e.offering_id where o.course_id=p_source and o.status='active' and e.status='active'
   and (e.enrolled_at is null or e.enrolled_at<=clock_timestamp()) and (e.expires_at is null or e.expires_at>clock_timestamp()) limit lim+1) q;
 else
  select count(*) into n from (select 1 from public.group_memberships m where m.group_id=p_source and m.ends_at is null limit lim+1) q;
 end if;
 return n>lim;
end $$;

-- A7-02 / A7-18: the "announced once" rule. True when an event with this key exists, or a job with this key is waiting, or (for a lesson or an enrollment) any event of this type
-- was ever written for this resource, whatever its key was when it was written.
create or replace function private.notification_announced(p_key text,p_type text,p_resource uuid) returns boolean
language sql stable security definer set search_path='' as $$
 select exists(select 1 from private.notification_events where event_key=p_key)
  or exists(select 1 from private.notification_fanout_jobs where event_key=p_key)
  or (p_resource is not null and exists(select 1 from private.notification_events where event_type=p_type and resource_id=p_resource))
$$;

create or replace function private.notification_fanout_enqueue(p_kind text,p_key text,p_type text,p_org uuid,p_resource uuid,p_source_kind text,p_source uuid,p_session uuid,p_revision bigint) returns void
language sql security definer set search_path='' as $$
 insert into private.notification_fanout_jobs(kind,event_key,event_type,organization_id,resource_id,source_kind,source_id,session_id,revision)
 values(p_kind,p_key,p_type,p_org,p_resource,p_source_kind,p_source,p_session,p_revision) on conflict(event_key) do nothing
$$;

-- The worker's drain. One call does at most p_batches batches of 200 recipients and stops after p_seconds, whichever comes first; the next call (the worker's loop runs it every cycle)
-- goes on. A job is looked at only if nobody else holds it (FOR UPDATE SKIP LOCKED), and each batch is written with the same functions the inline path uses, whose notice key makes a
-- second write of the same recipient a no-op (on conflict do nothing): draining twice, or two workers, never duplicate a notice. A job whose announcement is no longer the current
-- one (the course was unpublished, the lesson unpublished, the Group edited again, the session moved or cancelled, the class over) is marked skipped and writes nothing.
create or replace function private.notification_fanout_drain(p_batches integer default 10,p_seconds numeric default 5) returns jsonb
language plpgsql security definer set search_path='' as $$
declare j private.notification_fanout_jobs; s public.group_sessions; state private.group_notification_state; ids uuid[]; org uuid; ok boolean;
 started timestamptz:=clock_timestamp(); lim integer:=private.notification_fanout_limit(); n integer:=0; finished integer:=0; skipped integer:=0;
begin
 loop
  exit when n>=p_batches or clock_timestamp()>=started+make_interval(secs=>p_seconds);
  select * into j from private.notification_fanout_jobs where status='pending' order by created_at,id for update skip locked limit 1;
  exit when j.id is null;
  ok:=false;
  if j.kind='course_publish' then
   ok:=exists(select 1 from public.courses c where c.id=j.source_id and c.status='published');
  elsif j.kind='lesson' then
   ok:=exists(select 1 from public.lessons l join public.course_modules m on m.id=l.module_id join public.courses c on c.id=m.course_id where l.id=j.resource_id and l.status='published' and c.status='published');
  elsif j.kind='group_details' then
   select * into state from private.group_notification_state where group_id=j.source_id;
   ok:=state.group_id is not null and state.revision=j.revision and private.group_notice_upcoming(j.source_id);
  elsif j.kind='session_details' then
   select * into s from public.group_sessions where id=j.session_id;
   -- Still the newest revision: the content hash in the key is the session's hash now (the version in the key may have moved without a content change), and no newer
   -- job of this session exists (a change A, B, A leaves one current notice: the job of the last A).
   ok:=s.id is not null and starts_with(j.event_key,'session:'||s.id||':') and right(j.event_key,64)=private.session_notice_hash(s.id)
    and not exists(select 1 from private.notification_fanout_jobs x where x.session_id=j.session_id and x.kind='session_details' and (x.created_at,x.id)>(j.created_at,j.id));
  elsif j.kind='class_started' then
   select * into s from public.group_sessions where id=j.session_id;
   ok:=s.id is not null and not s.cancelled and s.mode='online' and s.join_url='' and clock_timestamp()<s.ends_at+interval '30 minutes';
  end if;
  if not ok then
   update private.notification_fanout_jobs set status='skipped',finished_at=clock_timestamp() where id=j.id;skipped:=skipped+1;continue;
  end if;
  -- The next batch: the next 200 candidates after the last one written, in id order (the filters are the ones the inline path uses).
  if j.source_kind='course' then
   select array_agg(x.user_id order by x.user_id) into ids from (select distinct e.user_id from public.enrollments e join public.course_offerings o on o.id=e.offering_id
    where o.course_id=j.source_id and o.status='active' and e.status='active' and (e.enrolled_at is null or e.enrolled_at<=clock_timestamp()) and (e.expires_at is null or e.expires_at>clock_timestamp())
    and (j.after_user is null or e.user_id>j.after_user) order by e.user_id limit lim) x;
  else
   select array_agg(x.user_id order by x.user_id) into ids from (select m.user_id from public.group_memberships m where m.group_id=j.source_id and m.ends_at is null
    and (j.after_user is null or m.user_id>j.after_user) order by m.user_id limit lim) x;
  end if;
  if ids is null then
   update private.notification_fanout_jobs set status='done',finished_at=clock_timestamp() where id=j.id;finished:=finished+1;continue;
  end if;
  if j.kind in ('course_publish','lesson') then
   perform private.emit_notification(j.event_key,j.event_type,j.organization_id,j.resource_id,ids);
  elsif j.kind='group_details' then
   perform private.emit_session_notice(j.event_key,'session_details',j.source_id,null,ids);
  elsif j.kind='session_details' then
   perform private.emit_session_notice(j.event_key,'session_details',j.source_id,j.session_id,ids);
  else
   select c.organization_id into org from public.study_groups g join public.course_offerings o on o.id=g.offering_id join public.courses c on c.id=o.course_id where g.id=j.source_id;
   perform private.emit_notification(j.event_key,'class_started',org,j.source_id,array(select x from unnest(ids) x where private.group_notice_recipient(j.source_id,x)));
   update private.notification_events set session_id=j.session_id where event_key=j.event_key and session_id is null;
  end if;
  update private.notification_fanout_jobs set after_user=ids[cardinality(ids)],batches=batches+1,status=case when cardinality(ids)<lim then 'done' else 'pending' end,
   finished_at=case when cardinality(ids)<lim then clock_timestamp() end where id=j.id;
  n:=n+1;if cardinality(ids)<lim then finished:=finished+1;end if;
 end loop;
 return jsonb_build_object('batches',n,'finished',finished,'skipped',skipped,'more',exists(select 1 from private.notification_fanout_jobs where status='pending'));
end $$;

-- A7-02: the push deliveries of a session notice, created once the notice has stood for 2 minutes (push_due_at, set by emit_notification) and was not revoked by a newer
-- revision; only the recipients who have push on, an active subscription and a notice that is still current get one. A revoked notice is closed without a delivery.
create or replace function private.notification_release_pushes(p_limit integer default 25) returns integer
language plpgsql security definer set search_path='' as $$
declare e record; made integer:=0; n integer;
begin
 for e in select v.id,v.revoked_at from private.notification_events v where v.push_due_at<=clock_timestamp() and v.push_released_at is null order by v.push_due_at,v.id limit p_limit for update skip locked loop
  if e.revoked_at is null then
   with c as materialized (select x.id notice,x.event_id,x.recipient_id,s.id subscription from public.notifications x join private.push_subscriptions s on s.user_id=x.recipient_id and s.active
    join public.notification_preferences p on p.user_id=x.recipient_id and p.event_type=x.event_type and p.push where x.event_id=e.id)
   insert into private.notification_deliveries(notification_id,subscription_id) select c.notice,c.subscription from c where private.notification_current(c.event_id,c.recipient_id) on conflict do nothing;
   get diagnostics n=row_count;made:=made+n;
  end if;
  update private.notification_events set push_released_at=clock_timestamp() where id=e.id;
 end loop;
 return made;
end $$;

revoke all on function private.notification_fanout_limit(),private.notification_fanout_large(text,uuid),private.notification_announced(text,text,uuid),
 private.notification_fanout_enqueue(text,text,text,uuid,uuid,text,uuid,uuid,bigint),private.notification_fanout_drain(integer,numeric),private.notification_release_pushes(integer)
 from public,anon,authenticated;

-- ---------------------------------------------------------------------------------------
-- 3. The replaced functions
-- ---------------------------------------------------------------------------------------

create or replace function private.notification_business_event() returns trigger
language plpgsql security definer set search_path='' as $$

declare org uuid;resource uuid;kind text;recipients uuid[];key text;lesson public.lessons;course uuid;
begin
 if tg_table_name='courses' then
  if new.status<>'published' or (tg_op='UPDATE' and old.status='published') then return new;end if;
  -- A7-01: ONE notice per student for a course publish (it was one per lesson: 62 lessons x 300 students = 18,786 rows in the teacher's call). A7-02: the first publish
  -- of a course announces it and a publish after an unpublish does not announce it again (the key no longer holds updated_at). The notice opens the first published lesson.
  key:='course-publish:'||new.id;
  if private.notification_announced(key,null,null) then return new;end if;
  select l.id into resource from public.lessons l join public.course_modules m on m.id=l.module_id where m.course_id=new.id and l.status='published' order by m.position,l.position,l.id limit 1;
  if resource is null then return new;end if;
  -- A7-01/A7-11: more students than the fan-out limit: the teacher's transaction writes one job row, the worker's drain writes the notices in batches.
  if private.notification_fanout_large('course',new.id) then
   perform private.notification_fanout_enqueue('course_publish',key,'lesson_published',new.organization_id,resource,'course',new.id,null,null);return new;
  end if;
  select array_agg(distinct e.user_id) into recipients from public.enrollments e join public.course_offerings o on o.id=e.offering_id where o.course_id=new.id and o.status='active' and e.status='active' and (e.enrolled_at is null or e.enrolled_at<=clock_timestamp()) and (e.expires_at is null or e.expires_at>clock_timestamp());
  perform private.emit_notification(key,'lesson_published',new.organization_id,resource,recipients);return new;
 elsif tg_table_name='lesson_segments' then
  if new.status<>'published' or (tg_op='UPDATE' and old.status='published') or (select count(*) from public.lesson_segments where lesson_id=new.lesson_id and status='published')<>1 then return new;end if;
  select * into lesson from public.lessons where id=new.lesson_id and status='published';if lesson.id is null then return new;end if;
  select c.organization_id,c.id into org,course from public.course_modules m join public.courses c on c.id=m.course_id where m.id=lesson.module_id and c.status='published';if org is null then return new;end if;
  -- A7-02: a lesson is announced once, also when it is unpublished and published again (an announcement made before this change counts too).
  key:='lesson:'||lesson.id;
  if private.notification_announced(key,'lesson_published',lesson.id) then return new;end if;
  if private.notification_fanout_large('course',course) then
   perform private.notification_fanout_enqueue('lesson',key,'lesson_published',org,lesson.id,'course',course,null,null);return new;
  end if;
  select array_agg(distinct e.user_id) into recipients from public.enrollments e join public.course_offerings o on o.id=e.offering_id join public.course_modules m on m.course_id=o.course_id where m.id=lesson.module_id and o.status='active' and e.status='active' and (e.enrolled_at is null or e.enrolled_at<=clock_timestamp()) and (e.expires_at is null or e.expires_at>clock_timestamp());
  kind:='lesson_published';resource:=lesson.id;
 elsif tg_table_name='enrollments' then
  if new.status<>'active' or (tg_op='UPDATE' and old.status='active') then return new;end if;
  -- A7-18: one "account approved" notice per enrollment, on its first approval only (a reactivation after a suspension does not send another).
  key:='enrollment:'||new.id;
  if private.notification_announced(key,'account_approved',new.id) then return new;end if;
  select c.organization_id into org from public.course_offerings o join public.courses c on c.id=o.course_id where o.id=new.offering_id;
  kind:='account_approved';resource:=new.id;recipients:=array[new.user_id];
 elsif tg_table_name='lessons' then
  if new.status<>'published' or (tg_op='UPDATE' and old.status='published') then return new;end if;
  select c.organization_id,c.id into org,course from public.course_modules m join public.courses c on c.id=m.course_id where m.id=new.module_id and c.status='published';
  if org is null then return new;end if;
  -- A7-02: announced once (see the lesson_segments branch).
  key:='lesson:'||new.id;
  if private.notification_announced(key,'lesson_published',new.id) then return new;end if;
  if private.notification_fanout_large('course',course) then
   perform private.notification_fanout_enqueue('lesson',key,'lesson_published',org,new.id,'course',course,null,null);return new;
  end if;
  select array_agg(distinct e.user_id) into recipients from public.enrollments e join public.course_offerings o on o.id=e.offering_id join public.course_modules m on m.course_id=o.course_id where m.id=new.module_id and o.status='active' and e.status='active' and (e.enrolled_at is null or e.enrolled_at<=clock_timestamp()) and (e.expires_at is null or e.expires_at>clock_timestamp());
  kind:='lesson_published';resource:=new.id;
 elsif tg_table_name='homework_corrections' then
  if new.released_at is null or (tg_op='UPDATE' and old.released_at is not distinct from new.released_at) then return new;end if;
  select c.organization_id,array[s.user_id] into org,recipients from public.homework_submissions s join public.homework_assignments a on a.id=s.assignment_id join public.course_offerings o on o.id=a.offering_id join public.courses c on c.id=o.course_id where s.id=new.submission_id;
  kind:='homework_released';resource:=new.submission_id;key:='homework:'||new.submission_id||':'||new.released_at;
 elsif tg_table_name='study_groups' then
  if tg_op='UPDATE' and (old.mode,old.join_url,old.instructions,old.status) is not distinct from (new.mode,new.join_url,new.instructions,new.status) then return new;end if;
  perform private.revoke_session_notices(new.id,null);
  perform private.emit_group_joining_notice(new.id);return new;
 elsif tg_table_name='group_memberships' then
  if new.ends_at is null then perform private.emit_group_joining_notice(new.group_id,new.user_id);end if;return new;
 elsif tg_table_name='group_sessions' then
  if tg_op='UPDATE' then
   if (old.starts_at,old.ends_at,old.mode,old.join_url,old.instructions,old.cancelled) is not distinct from (new.starts_at,new.ends_at,new.mode,new.join_url,new.instructions,new.cancelled) then return new;end if;
   perform private.revoke_session_notices(new.group_id,new.id);
  end if;
  -- live class: an online Session with no link (an EduLabs class) gets the per-Session notices too. The Group-level joining notice below still
  -- needs a link: private.emit_group_joining_notice stops at private.group_notice_upcoming, which is unchanged.
  if new.mode<>'online' or new.cancelled or new.starts_at<=clock_timestamp() then return new;end if;
  if tg_op='UPDATE' and new.schedule_id is not null and not new.exception and (old.starts_at,old.ends_at) is not distinct from (new.starts_at,new.ends_at) then
   -- A defaults-only change uses the existing bounded, recipient-aware group
   -- announcement revision. It must not announce every 90-day occurrence.
   if new.starts_at<=clock_timestamp()+interval '14 days' then perform private.emit_group_joining_notice(new.group_id);end if;return new;
  end if;
  if tg_op='INSERT' and new.schedule_id is not null and not new.exception then
   -- Materialization is silent per occurrence. At most one joining summary per
   -- recipient/revision is created, and only for the next 14 days.
   if new.starts_at<=clock_timestamp()+interval '14 days' then perform private.emit_group_joining_notice(new.group_id);end if;return new;
  end if;
  key:='session:'||new.id||':'||new.version||':'||private.session_notice_hash(new.id);
  -- A7-11: more members than the fan-out limit: one job row (the drain checks that this revision is still the newest before it writes any notice).
  if private.notification_fanout_large('group',new.group_id) then
   perform private.notification_fanout_enqueue('session_details',key,'session_details',null,new.group_id,'group',new.group_id,new.id,null);return new;
  end if;
  select array_agg(distinct m.user_id) into recipients from public.group_memberships m where m.group_id=new.group_id and private.group_notice_recipient(new.group_id,m.user_id);
  perform private.emit_session_notice(key,'session_details',new.group_id,new.id,recipients);return new;
 end if;
 if kind is not null then perform private.emit_notification(key,kind,org,resource,recipients);end if;return new;
end $$;

create or replace function private.emit_notification(p_key text,p_type text,p_org uuid,p_resource uuid,p_users uuid[]) returns void
language plpgsql security definer set search_path='' as $$

declare event uuid;recipient uuid;n uuid;held boolean:=false;
begin
 -- Empty/inactive/fully opted-out recipient sets do not consume the source key.
 select array_agg(distinct p.id order by p.id) into p_users from public.profiles p where p.id=any(coalesce(p_users,'{}'::uuid[])) and p.status='active'
 and (coalesce((select in_app from public.notification_preferences where user_id=p.id and event_type=p_type),true) or coalesce((select push from public.notification_preferences where user_id=p.id and event_type=p_type),false));
 if coalesce(cardinality(p_users),0)=0 then return;end if;
 insert into private.notification_events(event_key,event_type,organization_id,resource_id) values(p_key,p_type,p_org,p_resource) on conflict(event_key) do nothing returning id into event;
 if event is null then select id into event from private.notification_events where event_key=p_key and event_type=p_type and organization_id is not distinct from p_org and resource_id=p_resource and revoked_at is null;end if;
 if event is null then return;end if;
 -- A7-02: a session notice is in the bell at once, but its push deliveries are not created here. They are created by notification_release_pushes once the notice has stood,
 -- not revoked by a newer revision, for 2 minutes (push_due_at), so ten reschedules in a row queue deliveries for the newest time only. A recipient added after the
 -- deliveries were released (held=false) gets his own delivery at once, as before.
 if p_type='session_details' then
  update private.notification_events set push_due_at=coalesce(push_due_at,clock_timestamp()+interval '2 minutes') where id=event and push_released_at is null;
  held:=exists(select 1 from private.notification_events where id=event and push_released_at is null);
 end if;
 foreach recipient in array coalesce(p_users,'{}'::uuid[]) loop
  if not exists(select 1 from public.profiles where id=recipient and status='active') then continue;end if;
  if coalesce((select in_app from public.notification_preferences where user_id=recipient and event_type=p_type),true) or coalesce((select push from public.notification_preferences where user_id=recipient and event_type=p_type),false) then
   insert into public.notifications(event_id,recipient_id,event_type,in_app) values(event,recipient,p_type,coalesce((select in_app from public.notification_preferences where user_id=recipient and event_type=p_type),true)) on conflict do nothing returning id into n;
   if n is not null and not held and coalesce((select push from public.notification_preferences where user_id=recipient and event_type=p_type),false) then
    insert into private.notification_deliveries(notification_id,subscription_id) select n,s.id from private.push_subscriptions s where s.user_id=recipient and s.active on conflict do nothing;
   end if;
  end if;
 end loop;
end $$;

create or replace function private.emit_group_joining_notice(p_group uuid,p_user uuid default null) returns void
language plpgsql security definer set search_path='' as $$

declare g public.study_groups;state private.group_notification_state;users uuid[];fingerprint text;
begin
 -- Group before state/event locks: matches group_command/materialization ordering.
 select * into g from public.study_groups where id=p_group for share;
 if g.id is null then return;end if;
 fingerprint:=private.group_notice_hash(g.id);
 insert into private.group_notification_state(group_id,details_hash) values(g.id,fingerprint)
 on conflict(group_id) do update set details_hash=excluded.details_hash,revision=case when group_notification_state.details_hash<>excluded.details_hash
 or exists(select 1 from private.notification_events e where e.event_key='group-details:'||g.id||':'||group_notification_state.revision and e.revoked_at is not null)
 then group_notification_state.revision+1 else group_notification_state.revision end returning * into state;
 if not private.group_notice_upcoming(g.id) then return;end if;
 -- A7-11: a Group above the fan-out limit announces this revision through one job row (the members of a Group that is small enough are still written here, as before).
 -- An announcement that already exists for this revision is not queued again: a later member is announced by his own call (p_user).
 if p_user is null and private.notification_fanout_large('group',g.id) then
  if not private.notification_announced('group-details:'||g.id||':'||state.revision,null,null) then
   perform private.notification_fanout_enqueue('group_details','group-details:'||g.id||':'||state.revision,'session_details',null,g.id,'group',g.id,null,state.revision);
  end if;
  return;
 end if;
 select array_agg(distinct m.user_id order by m.user_id) into users from public.group_memberships m where m.group_id=g.id and (p_user is null or m.user_id=p_user)
 and private.group_notice_recipient(g.id,m.user_id) and not exists(select 1 from public.notifications n join private.notification_events e on e.id=n.event_id where e.event_key='group-details:'||g.id||':'||state.revision and n.recipient_id=m.user_id);
 perform private.emit_session_notice('group-details:'||g.id||':'||state.revision,'session_details',g.id,null,users);
end $$;

create or replace function private.emit_class_started(p_session uuid) returns void
language plpgsql security definer set search_path='' as $$

declare s public.group_sessions; org uuid; users uuid[]; k text:='class-started:'||p_session;
begin
 select * into s from public.group_sessions where id=p_session;
 if s.id is null then return; end if;
 select c.organization_id into org from public.study_groups g join public.course_offerings o on o.id=g.offering_id join public.courses c on c.id=o.course_id where g.id=s.group_id;
 -- A7-11: above the fan-out limit the class-started notices are a job; the worker's drain writes them (the notice is only useful while the class is open).
 if private.notification_fanout_large('group',s.group_id) then
  perform private.notification_fanout_enqueue('class_started',k,'class_started',org,s.group_id,'group',s.group_id,s.id,null);return;
 end if;
 select array_agg(distinct m.user_id order by m.user_id) into users from public.group_memberships m
  where m.group_id=s.group_id and m.ends_at is null and private.group_notice_recipient(s.group_id,m.user_id);
 perform private.emit_notification(k,'class_started',org,s.group_id,users);
 update private.notification_events set session_id=s.id where event_key=k and session_id is null;
end $$;

create or replace function private.notification_worker(p_action text,p_data jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$

declare session_row record;d private.notification_deliveries;recipient uuid[];result jsonb;
begin
 if p_action in ('claim','sweep') then
  -- A7-01/A7-11: the worker's loop fills in the notices of the fan-out jobs (batches of 200), then creates the push deliveries of the session notices that have stood
  -- for 2 minutes (A7-02). Both are bounded per call; a larger backlog is finished by the next calls.
  perform private.notification_fanout_drain();
  perform private.notification_release_pushes();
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
  if p_action='sweep' then return jsonb_build_object('ok',true);end if;
  update private.notification_deliveries set status='failed',lease_token=null,lease_until=null where status='leased' and lease_until<clock_timestamp() and attempts>=8;
  update private.notification_deliveries x set status='cancelled',lease_token=null where status in ('pending','leased') and (not exists(select 1 from private.push_subscriptions s where s.id=x.subscription_id and s.active) or exists(select 1 from public.notifications n join public.notification_preferences p on p.user_id=n.recipient_id and p.event_type=n.event_type where n.id=x.notification_id and not p.push) or not exists(select 1 from public.notifications n join public.profiles p on p.id=n.recipient_id and p.status='active' where n.id=x.notification_id) or exists(select 1 from public.notifications n where n.id=x.notification_id and not private.notification_current(n.event_id,n.recipient_id)));
  with due as (select id from private.notification_deliveries where (status='pending' or status='leased' and lease_until<clock_timestamp()) and next_attempt_at<=clock_timestamp() and attempts<8 order by next_attempt_at,id for update skip locked limit 25), claimed as (update private.notification_deliveries x set status='leased',lease_token=gen_random_uuid(),lease_until=clock_timestamp()+interval '5 minutes',attempts=attempts+1 from due where x.id=due.id returning x.*)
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
  update private.notification_deliveries set status=case when (p_data->>'status')::int between 200 and 299 then 'sent' when (p_data->>'status')::int in (400,401,403,404,410,413) or attempts>=8 then 'failed' else 'pending' end,last_status=(p_data->>'status')::int,sent_at=case when (p_data->>'status')::int between 200 and 299 then clock_timestamp() end,next_attempt_at=clock_timestamp()+make_interval(secs=>least(3600,(power(2,attempts)*30)::int)),lease_token=null,lease_until=null where id=d.id;return jsonb_build_object('ok',true);
 else raise exception 'Unknown action' using errcode='23514';end if;
end $$;

-- ---------------------------------------------------------------------------------------
-- 4. Time limits (A0-06, A6a-12): lock_timeout = 3 s on every function that locks a shared row.
-- ---------------------------------------------------------------------------------------
-- A function-level SET applies while the function runs and is undone when it returns; a lock wait longer than 3 s is cancelled with 55P03 (lock_not_available), which the
-- server answers as "busy, try again" (shared/database-busy.ts). create or replace drops a function's SET clause, so this block comes after every replace above, and a
-- later migration that replaces one of these functions must set it again (supabase/tests/time-limits-fanout.sql pins the proconfig of every function on the list).
-- The platform's 8 s limits on authenticated and authenticator stay as the outer bound.
alter function private.abandon_media_upload(uuid) set lock_timeout = '3s';
alter function private.academic_command(text,uuid,uuid,bigint,jsonb) set lock_timeout = '3s';
alter function private.accept_teacher_invitation(text) set lock_timeout = '3s';
alter function private.account_profile(text,bigint,jsonb) set lock_timeout = '3s';
alter function private.archive_unused_lesson_upload(uuid) set lock_timeout = '3s';
alter function private.check_lesson_cover() set lock_timeout = '3s';
alter function private.check_segment_media() set lock_timeout = '3s';
alter function private.close_chapter_gaps(uuid) set lock_timeout = '3s';
alter function private.complete_media_upload(uuid) set lock_timeout = '3s';
alter function private.course_run(uuid) set lock_timeout = '3s';
alter function private.course_update(uuid,timestamp with time zone,jsonb) set lock_timeout = '3s';
alter function private.demo_clear_core(uuid,uuid) set lock_timeout = '3s';
alter function private.demo_fill_core(uuid,uuid) set lock_timeout = '3s';
alter function private.edit_course_structure(uuid,text,uuid,uuid,timestamp with time zone,jsonb) set lock_timeout = '3s';
alter function private.edit_learning_content(uuid,text,uuid,uuid,timestamp with time zone,jsonb) set lock_timeout = '3s';
alter function private.emit_class_started(uuid) set lock_timeout = '3s';
alter function private.emit_group_joining_notice(uuid,uuid) set lock_timeout = '3s';
alter function private.emit_notification(text,text,uuid,uuid,uuid[]) set lock_timeout = '3s';
alter function private.emit_session_notice(text,text,uuid,uuid,uuid[]) set lock_timeout = '3s';
alter function private.enforce_capacity() set lock_timeout = '3s';
alter function private.exam_finish(uuid,boolean) set lock_timeout = '3s';
alter function private.exam_lifecycle(uuid,text,bigint,jsonb) set lock_timeout = '3s';
alter function private.exam_link_group() set lock_timeout = '3s';
alter function private.exam_mark_try(uuid) set lock_timeout = '3s';
alter function private.exam_paper_mark(uuid,jsonb) set lock_timeout = '3s';
alter function private.exam_release_many(uuid,jsonb) set lock_timeout = '3s';
alter function private.exam_save(uuid,uuid,bigint,jsonb) set lock_timeout = '3s';
alter function private.exam_settle(uuid,uuid) set lock_timeout = '3s';
alter function private.exam_set_window(uuid,uuid,bigint,jsonb) set lock_timeout = '3s';
alter function private.exam_storage(text,text,text) set lock_timeout = '3s';
alter function private.exam_upload(uuid,text,uuid,jsonb) set lock_timeout = '3s';
alter function private.exam_work(uuid,text,bigint,jsonb) set lock_timeout = '3s';
alter function private.group_command(uuid,text,integer,jsonb) set lock_timeout = '3s';
alter function private.group_enrollment_interval() set lock_timeout = '3s';
alter function private.homework_asset(uuid,uuid,text,uuid) set lock_timeout = '3s';
alter function private.homework_delete_images(uuid) set lock_timeout = '3s';
alter function private.homework_lifecycle(uuid,text,bigint,jsonb) set lock_timeout = '3s';
alter function private.homework_release_many(uuid,jsonb) set lock_timeout = '3s';
alter function private.homework_storage(text,text,text) set lock_timeout = '3s';
alter function private.homework_upload(uuid,text,uuid,uuid,jsonb) set lock_timeout = '3s';
alter function private.homework_work(uuid,text,uuid,bigint,jsonb) set lock_timeout = '3s';
alter function private.lesson_opened(uuid,uuid) set lock_timeout = '3s';
alter function private.live_class_open(uuid,boolean) set lock_timeout = '3s';
alter function private.materialize_group(uuid) set lock_timeout = '3s';
alter function private.notification_business_event() set lock_timeout = '3s';
alter function private.notification_command(text,jsonb) set lock_timeout = '3s';
alter function private.notification_worker(text,jsonb) set lock_timeout = '3s';
alter function private.onboard_firebase_profile() set lock_timeout = '3s';
alter function private.platform_provision_teacher(jsonb,text) set lock_timeout = '3s';
alter function private.platform_record_invitation_delivery(uuid,text,text,text) set lock_timeout = '3s';
alter function private.platform_reissue_teacher_invitation(uuid,text,integer,text) set lock_timeout = '3s';
alter function private.platform_rename_teaching_space(uuid,text) set lock_timeout = '3s';
alter function private.platform_revoke_teacher_invitation(uuid) set lock_timeout = '3s';
alter function private.platform_set_demo_space(uuid,boolean) set lock_timeout = '3s';
alter function private.platform_store_invitation_salt(uuid,text) set lock_timeout = '3s';
alter function private.protect_last_owner() set lock_timeout = '3s';
alter function private.refuse_archived_structure() set lock_timeout = '3s';
alter function private.register_lesson_upload(uuid,text,text) set lock_timeout = '3s';
alter function private.rename_my_teaching_space(uuid,text) set lock_timeout = '3s';
alter function private.require_ready_lesson_media() set lock_timeout = '3s';
alter function private.revoke_session_notices(uuid,uuid) set lock_timeout = '3s';
alter function private.save_homework(uuid,uuid,uuid,uuid,bigint,jsonb,boolean) set lock_timeout = '3s';
alter function private.save_segment_progress(uuid,uuid,integer,boolean,bigint) set lock_timeout = '3s';
alter function private.set_homework_assistant(uuid,uuid,boolean,boolean,timestamp with time zone) set lock_timeout = '3s';
alter function private.snapshot_group_roster(uuid) set lock_timeout = '3s';
alter function private.student_administration(text,uuid,uuid,bigint,uuid,jsonb) set lock_timeout = '3s';
alter function private.support_command(text,uuid,integer,uuid,jsonb) set lock_timeout = '3s';
alter function private.notification_fanout_enqueue(text,text,text,uuid,uuid,text,uuid,uuid,bigint) set lock_timeout = '3s';
alter function private.notification_fanout_drain(integer,numeric) set lock_timeout = '3s';
alter function private.notification_release_pushes(integer) set lock_timeout = '3s';

commit;
