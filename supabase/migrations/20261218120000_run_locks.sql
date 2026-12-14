-- Track 5, part D1 (FIX_LIST group 5, the run row and the Group rows): A0-04 and A3-02 (shipped together), A4-03, A4-04, A5-04, A5-10, A6a-11.
-- DRAFT: not applied anywhere except the local test database the SQL runner builds; the owner's chat reviews it and applies it on dev. Applied after
-- 20261217120000_legacy_exams_drop.sql; no earlier migration is edited. docs/ai/fixes/TRACK-05-locks.md has the proofs, the per-function diffs and
-- the md5 each function has after the apply.
--
-- Only lock statements, their order, and a permission check moved before a lock change. No grant, policy, table, trigger, column, data, answer or
-- error text is touched; every function keeps its signature, so create or replace keeps its privileges. No lock_timeout (group 6, A0-06).
--
-- The lock strengths only work as a set: a FOR KEY SHARE join request (A3-02) still waits behind a FOR UPDATE attendance save, so A0-04 ships with it;
-- A4-03 removes the read locks that would still queue behind a save; A5-04 keeps the homework save from queueing behind the new run lock.
-- The course row (a lesson save, FOR UPDATE until D2 / A0-05) and the space row are still locked as before.
--
-- Eleven functions, each starting from the latest migration that defines it:
--   private.group_command(uuid,text,integer,jsonb)  <-  20261018100132_group_presentation_and_session_summary.sql  (A0-04, A4-04, A4-03 (3), A6a-11)
--   private.materialize_group(uuid)  <-  20261014054726_complete_group_attendance_workflows.sql  (A4-03)
--   private.snapshot_group_roster(uuid)  <-  20261014054726_complete_group_attendance_workflows.sql  (A4-03)
--   private.live_class_open(uuid,boolean)  <-  20261119120000_live_class.sql  (A4-03 (3))
--   private.enforce_capacity()  <-  20261001230358_lms_integrity.sql  (A3-02)
--   private.group_enrollment_interval()  <-  20261014054726_complete_group_attendance_workflows.sql  (A3-02, A0-04)
--   private.student_administration(text,uuid,uuid,bigint,uuid,jsonb)  <-  20261106120000_listing_performance.sql  (A3-02)
--   private.save_homework(uuid,uuid,uuid,uuid,bigint,jsonb,boolean)  <-  20261127130000_homework_marks_immediate.sql  (A5-04)
--   private.homework_work(uuid,text,uuid,bigint,jsonb)  <-  20261128140000_full_time_rule.sql  (A5-10)
--   private.exam_work(uuid,text,bigint,jsonb)  <-  20261128140000_full_time_rule.sql  (A6a-11)
--   private.exam_materialize(uuid)  <-  20261114120000_exams.sql  (A6a-11)
begin;

-- group_command (A0-04, A4-04; the session lock also serves A4-03 (3) and A6a-11). Starts from 20261018100132_group_presentation_and_session_summary.sql.
--   1. The run row is taken only for add, remove, transfer, staff and unarchive, and FOR NO KEY UPDATE (was FOR UPDATE, for every action but create).
--      create takes no run lock today (its branch skips the prelude) and still takes none; attendance, finalize, reopen, session, one-off, edit and
--      archive take none (Part 4, "Re-checked: A0-04"). staff and unarchive are named by neither list of the finding: they keep the run, with the weaker mode.
--   2. transfer: the lower of the two Groups is locked first (ascending id, the order a Home read takes Groups in), and the target is locked before
--      its status is read (the archive no longer holds the run, so the old order could move a student into a Group archived at that moment).
--   3. The Group row (after the permission check) and the session are locked FOR NO KEY UPDATE (were FOR UPDATE): still one writer at a time, but a
--      student's FOR KEY SHARE (Join, an exam start: the try names the Group and the linked session; any row that names them) no longer waits behind a
--      teacher's save. Every update this function makes to a Group or a session is a non-key update. The target Group of a transfer stays FOR UPDATE.
CREATE OR REPLACE FUNCTION private.group_command(p_group uuid, p_action text, p_version integer, p_data jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare g public.study_groups; s public.group_sessions; old jsonb; u uuid:=(select private.current_app_user_id()); lower_ uuid;
 e public.enrollments; m public.group_memberships; target uuid; entry jsonb; schedules jsonb; sid uuid; result jsonb; reason text;
begin
 if u is null or not private.is_active_user() then raise exception 'Sign in required' using errcode='42501'; end if;
 if p_data is null or jsonb_typeof(p_data)<>'object' or length(p_data::text)>65536 then raise exception 'Invalid input' using errcode='23514'; end if;

 if p_data?'applyMeetingDefaults' and jsonb_typeof(p_data->'applyMeetingDefaults')<>'boolean' then raise exception 'Invalid defaults instruction' using errcode='23514'; end if;
 if p_data?'streamLabel' and (jsonb_typeof(p_data->'streamLabel')<>'string' or length(btrim(p_data->>'streamLabel')) not between 1 and 80 or (p_data->>'streamLabel') ~ '[[:cntrl:]]') then raise exception 'Invalid stream label' using errcode='23514'; end if;
 if p_data?'streamIcon' and (jsonb_typeof(p_data->'streamIcon')<>'string' or (p_data->>'streamIcon') not in ('video','radio','users','presentation','headphones','messages')) then raise exception 'Invalid stream icon' using errcode='23514'; end if;
 if p_action='create' then
  target:=(p_data->>'offeringId')::uuid;
  if not private.can_manage_offering(target) then raise exception 'Permission denied' using errcode='42501'; end if;
  insert into public.study_groups(offering_id,name,mode,location,join_url,instructions,description,capacity,created_by)
  values(target,btrim(p_data->>'name'),p_data->>'mode',coalesce(p_data->>'location',''),coalesce(p_data->>'joinUrl',''),coalesce(p_data->>'instructions',''),coalesce(p_data->>'description',''),(p_data->>'capacity')::int,u) returning * into g;
 else
  -- Offering lock serializes membership capacity, uniqueness and transfers.
  select offering_id into target from public.study_groups where id=p_group;
  if not private.can_manage_group(p_group) then raise exception 'Permission denied' using errcode='42501'; end if;
  -- A0-04 (track 5): only a command that changes who is in a Group, its staff or its state takes the run, and FOR NO KEY UPDATE: a join request, a
  -- homework save (FOR KEY SHARE) and an insert that names the run no longer wait behind it. attendance, finalize, reopen, session, one-off, edit
  -- and archive take only the Group and the session (a roster is dated, so a move that commits just before or after gives the same roster).
  if p_action in ('add','remove','transfer','staff','unarchive') then perform 1 from public.course_offerings where id=target for no key update; end if;
  -- A4-04: a transfer locks its two Groups in ascending id order (a Home read takes Groups by id and keeps them). When the target is the lower
  -- one it is locked first, but only when the caller manages it and it is in this run; every later check is unchanged.
  if p_action='transfer' then
   begin lower_:=(p_data->>'targetGroupId')::uuid; exception when invalid_text_representation then lower_:=null; end;
   if lower_ < p_group and private.can_manage_group(lower_) then perform 1 from public.study_groups where id=lower_ and offering_id=target for update; end if;
  end if;
  -- The Group row is locked FOR NO KEY UPDATE (was FOR UPDATE): one writer at a time, but a student's FOR KEY SHARE (a try that names the Group, a
  -- membership row) no longer waits behind a teacher's session edit or attendance save (A6a-11, A4-03). Every update here is a non-key update.
  select * into g from public.study_groups where id=p_group for no key update;
  if not private.can_manage_group(p_group) then raise exception 'Permission changed' using errcode='42501'; end if;
  if p_action not in ('attendance','finalize','reopen','session') and p_version is distinct from g.version then raise exception 'Stale group' using errcode='PT409'; end if;
  if g.status='archived' and p_action not in ('reopen','attendance','finalize','unarchive') then raise exception 'Group archived' using errcode='23514'; end if;
 end if;
 old:=to_jsonb(g); reason:=coalesce(p_data->>'reason','');
 if length(reason)>1000 then raise exception 'Reason too long' using errcode='23514'; end if;
 if p_action in ('create','edit') then
  if p_action='edit' then
   if not private.can_manage_offering(g.offering_id) then raise exception 'Group configuration requires instructor' using errcode='42501'; end if;
   if (p_data->>'capacity')::int<(select count(*) from public.group_memberships where group_id=g.id and ends_at is null) then raise exception 'Capacity below membership' using errcode='23514'; end if;
   update public.study_groups set name=case when p_data?'name' then btrim(p_data->>'name') else name end,description=case when p_data?'description' then p_data->>'description' else description end,mode=case when p_data?'mode' then p_data->>'mode' else mode end,location=case when p_data?'location' then p_data->>'location' else location end,join_url=case when p_data?'joinUrl' then p_data->>'joinUrl' else join_url end,instructions=case when p_data?'instructions' then p_data->>'instructions' else instructions end,capacity=case when p_data?'capacity' then (p_data->>'capacity')::int else capacity end where id=g.id returning * into g;
  end if;
    -- Group defaults apply only to unstarted automatic draft occurrences.
    -- Stable IDs, recurrence templates, started/history and one-off exceptions survive.
    if p_action='edit' and p_data->'applyMeetingDefaults'='true'::jsonb then
     update public.group_sessions occurrence set mode=g.mode,location=g.location,join_url=g.join_url,instructions=g.instructions,
      version=occurrence.version+1,updated_at=clock_timestamp(),updated_by=u
     where occurrence.group_id=g.id and occurrence.starts_at>clock_timestamp() and not occurrence.exception and not occurrence.cancelled
      and occurrence.schedule_id is not null and occurrence.attendance_state='draft'
      and (occurrence.mode,occurrence.location,occurrence.join_url,occurrence.instructions) is distinct from (g.mode,g.location,g.join_url,g.instructions);
    end if;
  -- Omission leaves recurrence untouched. [] explicitly clears automatic future
  -- recurrence; exceptions and historical sessions are retained.
  if p_data?'schedules' then
   schedules:=p_data->'schedules';
   if jsonb_typeof(schedules) is distinct from 'array' or jsonb_array_length(schedules)>14 then raise exception 'Invalid weekly schedule' using errcode='23514'; end if;
   for entry in select value from jsonb_array_elements(schedules) loop
    if jsonb_typeof(entry) is distinct from 'object' or (entry->>'time') is null or entry->>'time' !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' or (entry->>'weekday') is null or (entry->>'weekday')::int not between 0 and 6 or (entry->>'durationMinutes') is null or (entry->>'durationMinutes')::int not between 1 and 1440 then raise exception 'Invalid weekly schedule' using errcode='23514'; end if;
   end loop;
   if exists(select 1 from jsonb_array_elements(schedules) x group by (x->>'weekday')::int,x->>'time' having count(*)>1) then raise exception 'Duplicate weekly slot' using errcode='23505'; end if;
   update public.group_schedules r set active=false where r.group_id=g.id and r.active and not exists(
    select 1 from jsonb_array_elements(schedules) x where (x->>'weekday')::int=r.weekday and (x->>'time')::time=r.local_time and (x->>'durationMinutes')::int=r.duration_minutes);
   update public.group_sessions set cancelled=true,cancellation_reason='Recurring schedule revised',version=version+1,updated_at=clock_timestamp(),updated_by=u
   where group_id=g.id and schedule_id in (select id from public.group_schedules where group_id=g.id and not active) and starts_at>clock_timestamp() and not exception and not cancelled;
   for entry in select value from jsonb_array_elements(schedules) loop
    if not exists(select 1 from public.group_schedules r where r.group_id=g.id and r.active and r.weekday=(entry->>'weekday')::int and r.local_time=(entry->>'time')::time and r.duration_minutes=(entry->>'durationMinutes')::int) then
     insert into public.group_schedules(group_id,weekday,local_time,duration_minutes) values(g.id,(entry->>'weekday')::int,(entry->>'time')::time,(entry->>'durationMinutes')::int);
    end if;
   end loop;
   perform private.materialize_group(g.id);
  end if;
 elsif p_action in ('archive','unarchive') then
  if not private.can_manage_offering(g.offering_id) then raise exception 'Instructor required' using errcode='42501'; end if;
  update public.study_groups set status=case p_action when 'archive' then 'archived' else 'active' end where id=g.id;
  if p_action='archive' then
   update public.group_sessions set cancelled=true,cancellation_reason='Group archived',version=version+1,updated_by=u,updated_at=clock_timestamp() where group_id=g.id and starts_at>clock_timestamp() and not cancelled;
  end if;
 elsif p_action='staff' then
  if not private.can_manage_offering(g.offering_id) then raise exception 'Instructor required' using errcode='42501'; end if;
  target:=(p_data->>'userId')::uuid;
  if not exists(select 1 from public.offering_staff os join public.course_offerings o on o.id=os.offering_id join public.courses c on c.id=o.course_id join public.organization_memberships om on om.organization_id=c.organization_id and om.user_id=os.user_id join public.profiles p on p.id=os.user_id where os.offering_id=g.offering_id and os.user_id=target and om.status='active' and p.status='active') then raise exception 'Assign offering staff first' using errcode='23514'; end if;
  if coalesce((p_data->>'remove')::boolean,false) then delete from public.group_staff where group_id=g.id and user_id=target;
  else insert into public.group_staff(group_id,user_id) values(g.id,target) on conflict do nothing; end if;
 elsif p_action in ('add','remove','transfer') then
  target:=(p_data->>'userId')::uuid;
  -- Enrollment UPDATE takes its row lock before its AFTER trigger acquires the
  -- offering lock. Do not invert that order with an enrollment FOR UPDATE here.
  -- The shared offering lock serializes the interval trigger with this command;
  -- a concurrent uncommitted suspension completes afterward and closes the interval.
  select * into e from public.enrollments where offering_id=g.offering_id and user_id=target;
  if p_action<>'remove' and (e.id is null or e.status<>'active' or (e.expires_at is not null and e.expires_at<=clock_timestamp()) or (e.enrolled_at is not null and e.enrolled_at>clock_timestamp()) or not exists(select 1 from public.profiles where id=target and status='active')) then raise exception 'Active eligible enrollment required' using errcode='23514'; end if;
  select * into m from public.group_memberships where offering_id=g.offering_id and user_id=target and ends_at is null for update;
  if p_action='add' and m.group_id=g.id then return jsonb_build_object('id',g.id,'version',g.version); end if;
  if p_action='add' and m.id is not null then raise exception 'Already assigned; use transfer' using errcode='23514'; end if;
  if p_action in ('remove','transfer') and (m.id is null or m.group_id<>g.id) then raise exception 'Membership changed' using errcode='PT409'; end if;
  if p_action='transfer' then
   sid:=(p_data->>'targetGroupId')::uuid;
   if sid=g.id or not private.can_manage_group(sid) then raise exception 'Target permission denied' using errcode='42501'; end if;
   -- The target is locked BEFORE its state is read: an archive no longer takes the run, so a target archived at this moment must be seen as archived.
   perform 1 from public.study_groups where id=sid and offering_id=g.offering_id for update;
   if not exists(select 1 from public.study_groups where id=sid and offering_id=g.offering_id and status='active') then raise exception 'Target offering mismatch' using errcode='23514'; end if;
  else sid:=g.id; end if;
  if p_action<>'remove' and exists(select 1 from public.study_groups x where x.id=sid and x.capacity is not null and x.capacity<=(select count(*) from public.group_memberships where group_id=sid and ends_at is null)) then raise exception 'Group is full' using errcode='23514'; end if;
  if m.id is not null then update public.group_memberships set ends_at=clock_timestamp() where id=m.id; end if;
  if p_action<>'remove' then
   insert into public.group_memberships(group_id,offering_id,user_id,enrollment_id,enrollment_expires_at,created_by) values(sid,g.offering_id,target,e.id,e.expires_at,u);
  end if;
  if sid<>g.id then

 if p_action in ('create','edit') then
  update public.study_groups set stream_label=case when p_data?'streamLabel' then btrim(p_data->>'streamLabel') else stream_label end,
   stream_icon=case when p_data?'streamIcon' then p_data->>'streamIcon' else stream_icon end where id=g.id;
 end if;
 update public.study_groups set version=version+1,updated_at=clock_timestamp() where id=sid;
   insert into private.group_audit(group_id,actor_id,action,reason,after_data) values(sid,u,'transfer_in',reason,jsonb_build_object('userId',target,'from',g.id));
  end if;
 elsif p_action='one-off' then
  insert into public.group_sessions(group_id,title,starts_at,ends_at,original_starts_at,original_ends_at,mode,location,join_url,instructions,exception,created_by,updated_by)
  values(g.id,btrim(p_data->>'title'),(p_data->>'startsAt')::timestamptz,(p_data->>'endsAt')::timestamptz,(p_data->>'startsAt')::timestamptz,(p_data->>'endsAt')::timestamptz,g.mode,g.location,g.join_url,g.instructions,true,u,u) returning id into sid;
 elsif p_action in ('session','attendance','finalize','reopen') then
  select * into s from public.group_sessions where id=(p_data->>'sessionId')::uuid and group_id=g.id for no key update;
  if s.id is null then raise exception 'Session unavailable' using errcode='42501'; end if;
  if s.version is distinct from (p_data->>'sessionVersion')::int then raise exception 'Stale session' using errcode='PT409'; end if;
  old:=jsonb_build_object('session',to_jsonb(s),'marks',(select coalesce(jsonb_agg(to_jsonb(a) order by a.user_id),'[]'::jsonb) from public.session_attendance a where session_id=s.id and p_action='attendance' and exists(select 1 from jsonb_array_elements(coalesce(p_data->'marks','[]'::jsonb)) mark where (mark->>'userId')::uuid=a.user_id))); sid:=s.id;
  if p_action='session' then
   if s.attendance_state<>'draft' then raise exception 'Attendance already finalized' using errcode='23514'; end if;
   if p_data->>'operation'='reschedule' then
    if s.starts_at<=clock_timestamp() or s.roster_at is not null then raise exception 'Past session or saved roster immutable' using errcode='23514'; end if;
    update public.group_sessions set starts_at=(p_data->>'startsAt')::timestamptz,ends_at=(p_data->>'endsAt')::timestamptz,
    mode=g.mode,location=g.location,join_url=g.join_url,instructions=g.instructions,exception=true where id=s.id;
   elsif p_data->>'operation' in ('cancel','restore') then
    update public.group_sessions set cancelled=(p_data->>'operation'='cancel'),cancellation_reason=reason,exception=true where id=s.id;
   else raise exception 'Invalid session operation' using errcode='23514'; end if;
  else
   if s.cancelled then raise exception 'Cancelled session' using errcode='23514'; end if;
   if p_action='reopen' then
    if not private.can_manage_offering(g.offering_id) then raise exception 'Instructor required' using errcode='42501'; end if;
    if s.attendance_state<>'finalized' or length(btrim(reason))<3 then raise exception 'Correction requires finalized sheet and reason' using errcode='23514'; end if;
    update public.group_sessions set attendance_state='reopened' where id=s.id;
   else
    if s.attendance_state='finalized' then raise exception 'Attendance finalized' using errcode='PT409'; end if;
    perform private.snapshot_group_roster(s.id);
    if p_action='attendance' then
     if jsonb_typeof(p_data->'marks')<>'array' or jsonb_array_length(p_data->'marks')>100 then raise exception 'Maximum 100 marks per atomic save' using errcode='23514'; end if;
     for entry in select value from jsonb_array_elements(p_data->'marks') loop
      update public.session_attendance set status=entry->>'status',updated_by=u,updated_at=clock_timestamp() where session_id=s.id and user_id=(entry->>'userId')::uuid;
      if not found then raise exception 'Student not in dated roster' using errcode='23514'; end if;
     end loop;
    else
     if not private.can_manage_offering(g.offering_id) then raise exception 'Instructor required' using errcode='42501'; end if;
     update public.group_sessions set attendance_state='finalized' where id=s.id;
    end if;
   end if;
  end if;
  update public.group_sessions set version=version+1,updated_at=clock_timestamp(),updated_by=u where id=s.id;
 else raise exception 'Unknown operation' using errcode='23514'; end if;

 if p_action in ('create','edit') then
  update public.study_groups set stream_label=case when p_data?'streamLabel' then btrim(p_data->>'streamLabel') else stream_label end,
   stream_icon=case when p_data?'streamIcon' then p_data->>'streamIcon' else stream_icon end where id=g.id;
 end if;
 update public.study_groups set version=version+1,updated_at=clock_timestamp() where id=g.id returning * into g;
 select case when sid is not null and p_action not in ('transfer','add','remove') then (select to_jsonb(x) from public.group_sessions x where id=sid) else to_jsonb(g) end into result;
 insert into private.group_audit(group_id,session_id,actor_id,action,reason,before_data,after_data) values(g.id,case when p_action in ('session','attendance','finalize','reopen','one-off') then sid end,u,p_action,reason,old,jsonb_build_object('record',result,'input',p_data,'sheetDigest',case when p_action in ('finalize','reopen') then (select encode(sha256(convert_to(coalesce(jsonb_agg(jsonb_build_array(a.user_id,a.membership_id,a.status) order by a.user_id)::text,'[]'),'UTF8')),'hex') from public.session_attendance a where a.session_id=sid) end));
 return jsonb_build_object('id',g.id,'version',g.version,'sessionId',case when p_action in ('session','attendance','finalize','reopen','one-off') then sid end);
end$function$;

-- materialize_group (A4-03). Starts from 20261014054726_complete_group_attendance_workflows.sql. The Group lock is taken only when a schedule is due
-- (materialized_through < today+90 in the Group's time zone, the loop's own test); otherwise the call returns without a lock or a write.
CREATE OR REPLACE FUNCTION private.materialize_group(p_group uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare g public.study_groups; r public.group_schedules; d date; t timestamptz; first_day date; last_day date;
begin
 -- A4-03: a read of a Group page, Home or a sheet calls this on every open and used to lock the Group each time, though a schedule is topped up only
 -- once a day. Look without a lock first and leave when nothing is due (the loop below skips a schedule whose first day is past today+90).
 select * into g from public.study_groups where id=p_group;
 if g.id is null or g.status<>'active' then return; end if;
 if not exists(select 1 from public.group_schedules x where x.group_id=g.id and x.active and x.materialized_through<(clock_timestamp() at time zone g.timezone)::date+90) then return; end if;
 select * into g from public.study_groups where id=p_group for update;
 if g.status<>'active' then return; end if;
 for r in select * from public.group_schedules where group_id=g.id and active loop
  first_day:=r.materialized_through+1;
  last_day:=least(first_day+90,(clock_timestamp() at time zone g.timezone)::date+90);
  if first_day>last_day then continue; end if;
  for d in select x::date from generate_series(first_day::timestamp,last_day::timestamp,interval '1 day') x loop
   if extract(dow from d)::int<>r.weekday then continue; end if;
   t:=(d+r.local_time) at time zone g.timezone;
   if t<r.created_at or t at time zone g.timezone<>d+r.local_time then continue; end if;
   insert into public.group_sessions(group_id,schedule_id,occurrence_date,title,starts_at,ends_at,original_starts_at,original_ends_at,mode,location,join_url,instructions,created_by,updated_by)
   values(g.id,r.id,d,g.name,t,t+make_interval(mins=>r.duration_minutes),t,t+make_interval(mins=>r.duration_minutes),g.mode,g.location,g.join_url,g.instructions,g.created_by,g.created_by)
   on conflict(schedule_id,occurrence_date) do nothing;
  end loop;
  update public.group_schedules set materialized_through=last_day where id=r.id;
 end loop;
end$function$;

-- snapshot_group_roster (A4-03). Starts from 20261014054726_complete_group_attendance_workflows.sql. Returns before the lock when the roster is saved;
-- the lock (and the check again under it) is taken only to make the roster.
CREATE OR REPLACE FUNCTION private.snapshot_group_roster(p_session uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare s public.group_sessions;
begin
 -- A4-03: a roster that is saved is never written again; a sheet read of such a session no longer locks it.
 select * into s from public.group_sessions where id=p_session;
 if s.roster_at is not null then return; end if;
 select * into s from public.group_sessions where id=p_session for update;
 if s.roster_at is not null then return; end if;
 if s.cancelled or s.starts_at>clock_timestamp() then raise exception 'Session has not started or is cancelled' using errcode='23514'; end if;
 insert into public.session_attendance(session_id,user_id,membership_id)
 select s.id,m.user_id,m.id from public.group_memberships m
 where m.group_id=s.group_id and m.starts_at<=s.starts_at and (m.ends_at is null or m.ends_at>s.starts_at)
 and (m.enrollment_expires_at is null or m.enrollment_expires_at>s.starts_at)
 on conflict do nothing;
 update public.group_sessions set roster_at=clock_timestamp() where id=s.id;
end$function$;

-- live_class_open (A4-03 (3)). Starts from 20261119120000_live_class.sql. The Session is locked FOR KEY SHARE (was FOR SHARE).
CREATE OR REPLACE FUNCTION private.live_class_open(p_session uuid, p_start boolean)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare u uuid:=private.current_app_user_id(); s public.group_sessions; g public.study_groups; staff boolean; r private.live_class_rooms;
 opens timestamptz; closes timestamptz; base jsonb; who text; fresh boolean:=false;
begin
 if u is null or not private.is_active_user() then raise exception 'Sign in required' using errcode='42501'; end if;
 if p_session is null or p_start is null then raise exception 'Session unavailable' using errcode='42501'; end if;
 -- A4-03: FOR KEY SHARE (was FOR SHARE): this only needs the Session not to be deleted or re-keyed. A cancel, move or "apply to future sessions"
 -- (group_command takes the Session FOR NO KEY UPDATE) and a student's Join no longer wait for each other; the statement sees the committed row.
 select * into s from public.group_sessions where id=p_session for key share;
 if s.id is null then raise exception 'Session unavailable' using errcode='42501'; end if;
 select * into g from public.study_groups where id=s.group_id;
 staff:=private.can_manage_group(g.id);
 if not staff and not private.can_view_group(g.id) then raise exception 'Session unavailable' using errcode='42501'; end if;
 if s.mode<>'online' or s.join_url<>'' then raise exception 'Not an EduLabs class' using errcode='23514'; end if;
 opens:=s.starts_at-interval '15 minutes'; closes:=s.ends_at+interval '30 minutes';
 base:=jsonb_build_object('sessionId',s.id,'groupId',g.id,'title',s.title,'groupName',g.name,'startsAt',s.starts_at,'endsAt',s.ends_at,
  'opensAt',opens,'closesAt',closes,'serverNow',clock_timestamp(),'staff',staff);
 if s.cancelled or g.status<>'active' then return base||jsonb_build_object('state','cancelled'); end if;
 if clock_timestamp()<opens then return base||jsonb_build_object('state','early'); end if;
 if clock_timestamp()>=closes then return base||jsonb_build_object('state','ended'); end if;
 select * into r from private.live_class_rooms where session_id=s.id;
 if r.session_id is null then
  if not staff then return base||jsonb_build_object('state','waiting'); end if;
  if not p_start then return base||jsonb_build_object('state','ready'); end if;
  insert into private.live_class_rooms(session_id,room,started_by)
   values(s.id,replace(gen_random_uuid()::text,'-','')||replace(gen_random_uuid()::text,'-',''),u)
   on conflict(session_id) do nothing returning * into r;
  if r.session_id is not null then
   fresh:=true;
   perform private.emit_class_started(s.id);
   insert into private.group_audit(group_id,session_id,actor_id,action,after_data) values(g.id,s.id,u,'live_class_start',jsonb_build_object('startedAt',r.started_at));
  else
   select * into r from private.live_class_rooms where session_id=s.id;
  end if;
 end if;
 insert into private.live_class_joins(session_id,user_id,staff) values(s.id,u,staff)
  on conflict(session_id,user_id) do update set last_at=greatest(live_class_joins.last_at,clock_timestamp()),joins=least(live_class_joins.joins+1,1000),staff=excluded.staff;
 select display_name into who from public.profiles where id=u;
 return base||jsonb_build_object('state','open','room',r.room,'moderator',staff,'displayName',coalesce(nullif(btrim(who),''),'EduLabs'),
  'startedAt',r.started_at,'startedNow',fresh);
end $function$;

-- enforce_capacity (A3-02). Starts from 20261001230358_lms_integrity.sql. The run is locked FOR NO KEY UPDATE (was FOR UPDATE): capacity checks still
-- serialize with each other and with every run-row writer, but not with a join request's FOR KEY SHARE.
CREATE OR REPLACE FUNCTION private.enforce_capacity()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare cap integer;
begin
 select o.capacity into cap from public.course_offerings o where o.id=new.offering_id for no key update;
 if new.status='active' and cap is not null and (select count(*) from public.enrollments e where e.offering_id=new.offering_id and e.status='active' and e.id<>new.id)>=cap then
   raise exception 'Offering capacity exceeded' using errcode='23514';
 end if;
 return new;
end $function$;

-- group_enrollment_interval (A3-02; the membership lock for A0-04). Starts from 20261014054726_complete_group_attendance_workflows.sql.
--   1. The run is locked FOR NO KEY UPDATE (was FOR UPDATE), as in enforce_capacity.
--   2. The memberships it closes and re-opens are locked FOR NO KEY UPDATE (was FOR UPDATE). The attendance save no longer holds the run, so the
--      first save of a session (Group locked, then a foreign-key check on each member's membership) could meet this trigger (membership locked,
--      then the Group's version): a deadlock. A non-key update never blocks that foreign-key check, so the cycle cannot form.
CREATE OR REPLACE FUNCTION private.group_enrollment_interval()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare m public.group_memberships; actor uuid;
begin
 if new.status is not distinct from old.status and new.expires_at is not distinct from old.expires_at and new.enrolled_at is not distinct from old.enrolled_at then return new; end if;
 perform 1 from public.course_offerings where id=new.offering_id for no key update;
 for m in select * from public.group_memberships where enrollment_id=new.id and ends_at is null for no key update loop
  update public.group_memberships set ends_at=greatest(starts_at,clock_timestamp()) where id=m.id;
  if new.status='active' and (new.expires_at is null or new.expires_at>clock_timestamp()) and (new.enrolled_at is null or new.enrolled_at<=clock_timestamp()) then
   insert into public.group_memberships(group_id,offering_id,user_id,enrollment_id,enrollment_expires_at,created_by)
   values(m.group_id,m.offering_id,m.user_id,m.enrollment_id,new.expires_at,m.created_by);
  end if;
  actor:=(select private.current_app_user_id());
  insert into private.group_audit(group_id,actor_id,action,before_data,after_data) values(m.group_id,actor,'enrollment_interval',to_jsonb(m),jsonb_build_object('status',new.status,'expiresAt',new.expires_at));
  update public.study_groups set version=version+1,updated_at=clock_timestamp() where id=m.group_id;
 end loop;
 return new;
end$function$;

-- student_administration (A3-02). Starts from 20261106120000_listing_performance.sql. request: run, course, space and the link row FOR KEY SHARE.
-- Every other action: the run FOR NO KEY UPDATE (was FOR UPDATE); the course and space FOR SHARE and an accept's link FOR UPDATE as before. The
-- course row is still locked FOR UPDATE by a lesson save until D2 (A0-05), so a request still waits behind that until then.
CREATE OR REPLACE FUNCTION private.student_administration(p_action text, p_offering uuid, p_subject uuid, p_version bigint, p_request uuid, p_data jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare u uuid:=private.current_app_user_id(); f public.course_offerings; course_row public.courses; link private.student_access_links;
 req public.enrollment_requests; enrollment_row public.enrollments; saved private.student_admin_commands; result jsonb; previous jsonb:='{}';
 fingerprint text; token text:=p_data->>'token'; page integer:=coalesce((p_data->>'page')::integer,0); search text:=coalesce(p_data->>'search','');
 filter text:=coalesce(p_data->>'filter','all'); expires timestamptz; v bigint; target uuid:=p_subject; org uuid;
begin
 if u is null or not private.is_active_user() then raise exception 'Sign in required' using errcode='42501';end if;
 if p_data is null or jsonb_typeof(p_data)<>'object' or octet_length(p_data::text)>8000 or page not between 0 and 100000 or length(search)>120 then raise exception 'Invalid input' using errcode='23514';end if;
 if p_action='offerings' then
  -- Supporting an offering needs an active membership of its space, so only offerings of the caller's own spaces are asked, each once by
  -- private.can_support_offering (it was every offering of the database).
  return jsonb_build_object('page',page,'rows',coalesce((with sup as materialized (select o2.id from public.course_offerings o2 join public.courses c2 on c2.id=o2.course_id where c2.organization_id in (select m.organization_id from public.organization_memberships m where m.user_id=u and m.status='active') and private.can_support_offering(o2.id)) select jsonb_agg(to_jsonb(x)) from(
   select o.id,o.name,c.title course_title,g.name organization_name,private.can_manage_offering(o.id) manage
   from public.course_offerings o join public.courses c on c.id=o.course_id join public.organizations g on g.id=c.organization_id
   where o.id in (select id from sup) order by g.name,o.name,o.id limit 25 offset page*25)x),'[]'));
 elsif p_action='metrics' then
  if p_data->>'organizationId' is not null then org:=(p_data->>'organizationId')::uuid;
   if not private.is_org_member(org) then raise exception 'Organization unavailable' using errcode='42501';end if;
  end if;
  -- The offerings the caller supports are decided once for all four counts (it was once per offering row of each count, over the whole database).
  return (with sup as materialized (select o2.id from public.course_offerings o2 join public.courses c2 on c2.id=o2.course_id where c2.organization_id in (select m.organization_id from public.organization_memberships m where m.user_id=u and m.status='active') and private.can_support_offering(o2.id)) select jsonb_build_object(
   'totalStudents',(select count(distinct e.user_id) from public.enrollments e join public.course_offerings o on o.id=e.offering_id join public.courses c on c.id=o.course_id join public.organizations g on g.id=c.organization_id join public.profiles p on p.id=e.user_id
    where o.id in (select id from sup) and (org is null or c.organization_id=org) and e.status='active' and (e.enrolled_at is null or e.enrolled_at<=clock_timestamp()) and (e.expires_at is null or e.expires_at>clock_timestamp()) and p.status='active' and o.status='active' and c.status='published' and g.status='active'),
   'pendingWaitlistCount',(select count(*) from public.enrollment_requests r join public.course_offerings o on o.id=r.offering_id join public.courses c on c.id=o.course_id where r.status='pending' and o.id in (select id from sup) and (org is null or c.organization_id=org)),
   'pendingHomeworkCount',(select count(*) from public.homework_submissions s join private.homework_corrections h on h.submission_id=s.id join public.homework_assignments a on a.id=s.assignment_id join public.courses c on c.id=a.course_id where s.status='submitted' and h.status='under_correction' and h.released_at is null and private.homework_staff(a.id,'grade') and (org is null or c.organization_id=org)),
   'activeGroupsCount',(select count(*) from public.study_groups g join public.course_offerings o on o.id=g.offering_id join public.courses c on c.id=o.course_id where g.status='active' and o.id in (select id from sup) and (org is null or c.organization_id=org))
  ));
 elsif p_action='mine' then return jsonb_build_object('profileId',u,'rows',coalesce((select jsonb_agg(to_jsonb(x)) from(select r.id,r.status,r.version,r.reason,r.created_at,o.name offering_name,g.name organization_name from public.enrollment_requests r join public.course_offerings o on o.id=r.offering_id join public.courses c on c.id=o.course_id join public.organizations g on g.id=c.organization_id where r.user_id=u order by r.created_at desc,r.id limit 25 offset page*25)x),'[]'));
 end if;
 if p_action in ('inspect','request','accept') then
  if coalesce(token,'')!~'^[A-Za-z0-9_-]{43}$' then raise exception 'Link unavailable' using errcode='42501';end if;
  select * into link from private.student_access_links where token_hash=encode(sha256(convert_to(token,'UTF8')),'hex');
  if link.id is null or link.revoked_at is not null or link.expires_at<=clock_timestamp() or (link.kind='invite' and link.recipient_id<>u) or (link.claimed_by is not null and link.claimed_by<>u) or not private.student_link_issuer(link.offering_id,link.created_by) then
   raise exception 'Link unavailable' using errcode='42501';end if;
  p_offering:=link.offering_id;target:=u;
 end if;
 select * into f from public.course_offerings where id=p_offering;
 select * into course_row from public.courses where id=f.course_id;
 if f.id is null then raise exception 'Offering unavailable' using errcode='42501';end if;
 if p_action='inspect' then
  if f.status<>'active' or course_row.status<>'published' or not exists(select 1 from public.organizations where id=course_row.organization_id and status='active') then raise exception 'Link unavailable' using errcode='42501';end if;
  return jsonb_build_object('name',f.name,'organization',(select name from public.organizations where id=course_row.organization_id),'kind',link.kind,'expiresAt',link.expires_at,'enrolled',private.is_enrolled(f.id),'requestStatus',(select status from public.enrollment_requests where offering_id=f.id and user_id=u));
 end if;
 if p_action not in ('request','accept') and not private.can_support_offering(f.id) then raise exception 'Offering unavailable' using errcode='42501';end if;
 if p_action='roster' then
  if filter not in ('all','active','suspended','expired','completed','cancelled','invited') then raise exception 'Invalid filter' using errcode='23514';end if;
  return jsonb_build_object('manage',private.can_manage_offering(f.id),'page',page,'rows',coalesce((select jsonb_agg(to_jsonb(x)) from(
   select e.id,e.user_id,p.display_name,e.status,e.expires_at,e.enrolled_at,coalesce(v.version,0) version,
    (e.status='active' and p.status='active' and (e.enrolled_at is null or e.enrolled_at<=clock_timestamp()) and (e.expires_at is null or e.expires_at>clock_timestamp()) and f.status='active' and course_row.status='published') eligible
   from public.enrollments e join public.profiles p on p.id=e.user_id left join private.enrollment_admin_versions v on v.enrollment_id=e.id
   where e.offering_id=f.id and (search='' or position(lower(search) in lower(coalesce(p.display_name,'')))>0)
   and (filter='all' or filter=e.status and (filter<>'active' or e.expires_at is null or e.expires_at>clock_timestamp()) or filter='expired' and e.expires_at<=clock_timestamp())
   order by coalesce(p.display_name,''),e.id limit 25 offset page*25)x),'[]'));
 elsif p_action='requests' then
  if filter not in ('all','pending','approved','rejected') then raise exception 'Invalid filter' using errcode='23514';end if;
  return jsonb_build_object('manage',private.can_manage_offering(f.id),'page',page,'rows',coalesce((select jsonb_agg(to_jsonb(x)) from(
   select r.id,r.user_id,p.display_name,r.status,r.version,r.reason,r.created_at from public.enrollment_requests r join public.profiles p on p.id=r.user_id
   where r.offering_id=f.id and (filter='all' or r.status=filter) and (search='' or position(lower(search) in lower(coalesce(p.display_name,'')))>0)
   order by r.created_at,r.id limit 25 offset page*25)x),'[]'));
 elsif p_action='links' then
  if not private.can_manage_offering(f.id) then raise exception 'Instructor required' using errcode='42501';end if;
  return coalesce((select jsonb_agg(to_jsonb(x)) from(select id,kind,expires_at,revoked_at,claimed_at from private.student_access_links where offering_id=f.id order by created_at desc,id limit 25 offset page*25)x),'[]');
 end if;
 if p_request is null then raise exception 'Request ID required' using errcode='23514';end if;
 perform pg_advisory_xact_lock(hashtextextended('student-admin:'||u,0));
 fingerprint:=encode(sha256(convert_to(jsonb_build_array(p_action,p_offering,p_subject,p_version,p_data)::text,'UTF8')),'hex');
 select * into saved from private.student_admin_commands where actor_id=u and request_id=p_request;
 if found then if fingerprint<>saved.fingerprint then raise exception 'Request ID reused' using errcode='23514';end if;return saved.result;end if;
 if (select count(*) from private.student_admin_commands where actor_id=u and created_at>clock_timestamp()-interval '1 hour')>=(case when private.can_manage_offering(f.id) then 2000 else 100 end) then raise exception 'Command rate limit' using errcode='PT429';end if;
 -- Offering first matches capacity/group enrollment trigger lock order.
 -- A3-02: a join request needs these rows not to change key or disappear, so it takes the run, the course, the space and its link FOR KEY SHARE and
 -- 200 students on one link no longer queue; every other action takes the run FOR NO KEY UPDATE (the course, the space and a claimed link as before).
 if p_action='request' then select * into f from public.course_offerings where id=f.id for key share; else select * into f from public.course_offerings where id=f.id for no key update; end if;
 if p_action='request' then select * into course_row from public.courses where id=f.course_id for key share; else select * into course_row from public.courses where id=f.course_id for share; end if;
 perform 1 from public.profiles p where p.id in(u,target,case when p_action in ('request','accept') then link.created_by else u end) order by p.id for share;
 if not private.is_active_user() then raise exception 'Identity revoked' using errcode='42501';end if;
 -- Keep the authorizing membership/assignment stable through the grant transaction.
 perform 1 from public.organization_memberships m where m.organization_id=course_row.organization_id and m.user_id=case when p_action in ('request','accept') then link.created_by else u end for share;
 perform 1 from public.course_staff s where s.course_id=course_row.id and s.user_id=case when p_action in ('request','accept') then link.created_by else u end for share;
 perform 1 from public.offering_staff s where s.offering_id=f.id and s.user_id=case when p_action in ('request','accept') then link.created_by else u end for share;
 -- The existing last-owner trigger locks membership before organization.
 if p_action='request' then perform 1 from public.organizations where id=course_row.organization_id for key share; else perform 1 from public.organizations where id=course_row.organization_id for share; end if;
 if p_action in ('request','accept') then
  if p_action='request' then select * into link from private.student_access_links where id=link.id for key share; else select * into link from private.student_access_links where id=link.id for update; end if;
  if link.revoked_at is not null or link.expires_at<=clock_timestamp() or (link.kind='invite' and link.recipient_id<>u) or (link.claimed_by is not null and link.claimed_by<>u) or not private.student_link_issuer(f.id,link.created_by) then raise exception 'Link unavailable' using errcode='42501';end if;
 else
  if not private.can_manage_offering(f.id) then raise exception 'Instructor required' using errcode='42501';end if;
 end if;
 if p_action='link' then
  if coalesce(token,'')!~'^[A-Za-z0-9_-]{43}$' or p_data->>'kind' not in ('request','invite') then raise exception 'Invalid link' using errcode='23514';end if;
  expires:=(p_data->>'expiresAt')::timestamptz;
  if expires is null or expires<=clock_timestamp() or expires>clock_timestamp()+interval '30 days' or (p_data->>'enrollmentExpiresAt' is not null and (p_data->>'enrollmentExpiresAt')::timestamptz<=clock_timestamp()) then raise exception 'Invalid expiry' using errcode='23514';end if;
  if (select count(*) from private.student_access_links where created_by=u and created_at>clock_timestamp()-interval '1 hour')>=100 then raise exception 'Rate limit' using errcode='PT429';end if;
  if p_data->>'kind'='invite' and not exists(select 1 from public.profiles where id=(p_data->>'recipientId')::uuid and status='active') then raise exception 'Recipient unavailable' using errcode='42501';end if;
  insert into private.student_access_links(offering_id,token_hash,kind,recipient_id,created_by,expires_at,enrollment_expires_at) values(f.id,encode(sha256(convert_to(token,'UTF8')),'hex'),p_data->>'kind',(p_data->>'recipientId')::uuid,u,expires,(p_data->>'enrollmentExpiresAt')::timestamptz) returning * into link;
  result:=jsonb_build_object('id',link.id);target:=null;
 elsif p_action='revoke-link' then
  update private.student_access_links set revoked_at=coalesce(revoked_at,clock_timestamp()) where id=(p_data->>'linkId')::uuid and offering_id=f.id returning * into link;
  if link.id is null then raise exception 'Link unavailable' using errcode='42501';end if;result:=jsonb_build_object('id',link.id);target:=null;
 elsif p_action='request' then
  if link.kind<>'request' then raise exception 'Wrong link type' using errcode='23514';end if;
  if f.status<>'active' or course_row.status<>'published' or not exists(select 1 from public.organizations where id=course_row.organization_id and status='active') or (f.enrollment_opens_at is not null and f.enrollment_opens_at>clock_timestamp()) or (f.enrollment_closes_at is not null and f.enrollment_closes_at<=clock_timestamp()) or (f.ends_at is not null and f.ends_at<=clock_timestamp()) then raise exception 'Enrollment unavailable' using errcode='42501';end if;
  if exists(select 1 from public.enrollments where offering_id=f.id and user_id=u) then raise exception 'Contact teacher about existing enrollment' using errcode='23514';end if;
  if (select count(*) from public.enrollment_requests where user_id=u and created_at>clock_timestamp()-interval '1 hour')>=10 and not exists(select 1 from public.enrollment_requests where offering_id=f.id and user_id=u) then raise exception 'Request rate limit' using errcode='PT429';end if;
  insert into public.enrollment_requests(offering_id,user_id) values(f.id,u) on conflict(offering_id,user_id) do nothing;
  select * into req from public.enrollment_requests where offering_id=f.id and user_id=u;
  result:=jsonb_build_object('id',req.id,'status',req.status,'version',req.version);
 elsif p_action in ('approve','reject','accept','enroll') then
  if p_action in ('approve','reject') then
   select * into req from public.enrollment_requests where offering_id=f.id and user_id=target for update;
   if req.id is null then raise exception 'Request unavailable' using errcode='42501';end if;
   if p_version is distinct from req.version then raise exception 'Stale request' using errcode='PT409';end if;
   if req.status<>'pending' then raise exception 'Request already decided' using errcode='PT409';end if;
   previous:=to_jsonb(req);
  elsif p_action='accept' then
   if link.kind<>'invite' then raise exception 'Wrong link type' using errcode='23514';end if;
   if (f.enrollment_opens_at is not null and f.enrollment_opens_at>clock_timestamp()) or (f.enrollment_closes_at is not null and f.enrollment_closes_at<=clock_timestamp()) then raise exception 'Enrollment unavailable' using errcode='42501';end if;
  elsif not exists(select 1 from public.enrollments prior_enrollment join public.course_offerings o on o.id=prior_enrollment.offering_id join public.courses pc on pc.id=o.course_id where prior_enrollment.user_id=target and pc.organization_id=course_row.organization_id) then raise exception 'Use a student request or invitation first' using errcode='42501';end if;
  if p_action='reject' then
   update public.enrollment_requests set status='rejected',version=version+1,reason=coalesce(p_data->>'reason',''),reviewed_by=u,reviewed_at=clock_timestamp(),updated_at=clock_timestamp() where id=req.id returning * into req;
   result:=jsonb_build_object('id',req.id,'version',req.version,'status',req.status);
  else
   if f.status<>'active' or course_row.status<>'published' or not exists(select 1 from public.organizations where id=course_row.organization_id and status='active') or (f.ends_at is not null and f.ends_at<=clock_timestamp()) then raise exception 'Enrollment unavailable' using errcode='42501';end if;
   if target is null or not exists(select 1 from public.profiles where id=target and status='active') then raise exception 'Student unavailable' using errcode='42501';end if;
   expires:=case when p_action='accept' then link.enrollment_expires_at else (p_data->>'expiresAt')::timestamptz end;
   if expires<=clock_timestamp() then raise exception 'Expiry must be future' using errcode='23514';end if;
   select * into enrollment_row from public.enrollments where offering_id=f.id and user_id=target for update;
   if enrollment_row.id is not null and (enrollment_row.status<>'active' or enrollment_row.expires_at<=clock_timestamp()) then raise exception 'Existing access requires explicit reactivation' using errcode='23514';end if;
   if enrollment_row.id is null then insert into public.enrollments(offering_id,user_id,status,enrolled_at,expires_at,created_by,source) values(f.id,target,'active',now(),expires,case when p_action='accept' then link.created_by else u end,'student-administration') returning * into enrollment_row;end if;
   if req.id is not null then update public.enrollment_requests set status='approved',version=version+1,reviewed_by=u,reviewed_at=clock_timestamp(),updated_at=clock_timestamp() where id=req.id returning * into req;end if;
   if p_action='accept' then
    update private.student_access_links set claimed_by=u,claimed_at=coalesce(claimed_at,clock_timestamp()) where id=link.id;
    update public.enrollment_requests set status='approved',version=version+1,reviewed_by=link.created_by,reviewed_at=clock_timestamp(),updated_at=clock_timestamp() where offering_id=f.id and user_id=u and status<>'approved';
   end if;
   result:=jsonb_build_object('id',enrollment_row.id,'status',enrollment_row.status);
  end if;
 elsif p_action in ('suspend','reactivate') then
  select * into enrollment_row from public.enrollments where offering_id=f.id and user_id=target for update;
  if enrollment_row.id is null then raise exception 'Enrollment unavailable' using errcode='42501';end if;
  select coalesce((select version from private.enrollment_admin_versions where enrollment_id=enrollment_row.id),0) into v;
  if p_version is distinct from v then raise exception 'Stale enrollment' using errcode='PT409';end if;
  previous:=to_jsonb(enrollment_row);expires:=(p_data->>'expiresAt')::timestamptz;
    if p_action='reactivate' and (expires<=clock_timestamp() or f.status<>'active' or (f.ends_at is not null and f.ends_at<=clock_timestamp()) or course_row.status<>'published' or not exists(select 1 from public.organizations where id=course_row.organization_id and status='active') or not exists(select 1 from public.profiles where id=target and status='active')) then raise exception 'Cannot reactivate' using errcode='23514';end if;
  update public.enrollments set status=case when p_action='suspend' then 'suspended' else 'active' end,
   enrolled_at=case when p_action='reactivate' then now() else enrolled_at end,
   expires_at=case when p_action='reactivate' then expires else expires_at end where id=enrollment_row.id returning * into enrollment_row;
  result:=jsonb_build_object('id',enrollment_row.id,'status',enrollment_row.status,'version',(select version from private.enrollment_admin_versions where enrollment_id=enrollment_row.id));
 else raise exception 'Unknown action' using errcode='23514';end if;
 insert into private.student_admin_audit(offering_id,actor_id,subject_id,action,before_data,after_data) values(f.id,u,target,p_action,previous,result);
 insert into private.student_admin_commands(actor_id,request_id,fingerprint,result) values(u,p_request,fingerprint,result);
 return result;
end$function$;

-- save_homework (A5-04). Starts from 20261127130000_homework_marks_immediate.sql. The run (and, for a move, both runs, in id order) is locked FOR KEY
-- SHARE (was FOR SHARE), so a save no longer queues behind a Group membership change, which holds the run FOR NO KEY UPDATE.
CREATE OR REPLACE FUNCTION private.save_homework(p_assignment uuid, p_offering uuid, p_lesson uuid, p_segment uuid, p_revision bigint, p_definition jsonb, p_confirm_mode_change boolean DEFAULT false)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare a public.homework_assignments; o public.course_offerings; q jsonb; opt jsonb; item jsonb; n integer:=0; k integer; qid uuid; oid uuid; keys uuid[]; asset uuid; mode text;
 r jsonb; v_deadline timestamptz; v_late boolean; v_tries text; v_max integer; v_solutions text; v_photos boolean; v_from uuid; moving boolean:=false; model uuid;
begin
 if not private.is_active_user() then raise exception 'Authentication required' using errcode='42501';end if;
 if p_assignment is null then
  select * into o from public.course_offerings where id=p_offering for key share;
 else
  -- Both runs, in id order, before the homework: a move and a student's start (homework FOR SHARE) never wait on each other crosswise.
  -- A5-04: FOR KEY SHARE (was FOR SHARE), which does not wait behind a membership change's FOR NO KEY UPDATE on the run.
  select h.offering_id into v_from from public.homework_assignments h where h.id=p_assignment;
  if v_from is null then raise exception 'Authoring denied' using errcode='42501';end if;
  perform 1 from public.course_offerings x where x.id in (v_from,p_offering) order by x.id for key share;
  select * into o from public.course_offerings where id=p_offering;
 end if;
 -- The target course: the caller must be able to edit it.
 if o.id is null or not private.can_edit_course(o.course_id) then raise exception 'Homework authoring denied' using errcode='42501';end if;
 if p_assignment is null then
  p_assignment:=gen_random_uuid();insert into public.homework_assignments(id,family_id,course_id,offering_id,lesson_id,segment_id,title,mode,workflow,tries_mode,max_tries,solutions_open,created_by)
   values(p_assignment,p_assignment,o.course_id,o.id,p_lesson,p_segment,p_definition->>'title','PLATFORM_QUESTIONS','questions','one_time',1,'after_hand_in',(select private.current_app_user_id()));
 end if;
 select * into a from public.homework_assignments where id=p_assignment for update;
 -- The homework's own course: 'author' is can_edit_course of the course it is in now.
 if a.id is null or a.segment_id is distinct from p_segment or not private.homework_staff(a.id,'author') then raise exception 'Authoring denied' using errcode='42501';end if;
 if v_from is not null and a.offering_id<>v_from then raise exception 'Homework changed; reload' using errcode='PT409';end if;
 if a.revision<>coalesce(p_revision,0) then raise exception 'Homework changed; reload' using errcode='PT409';end if;
 moving:=a.offering_id<>p_offering or a.lesson_id<>p_lesson;
 if moving then
  -- One space: a course in another teaching space is refused even when the caller can edit both.
  if (select c.organization_id from public.courses c where c.id=o.course_id) is distinct from (select c.organization_id from public.courses c where c.id=a.course_id) then
   raise exception 'A homework stays in its teaching space' using errcode='PT409',detail='{"reason":"other_space"}';end if;
  if exists(select 1 from public.homework_submissions where assignment_id=a.id) then raise exception 'Work has started; this homework stays in its lesson' using errcode='PT409',detail='{"reason":"started"}';end if;
  if exists(select 1 from public.homework_assignments v where v.family_id=a.family_id and v.id<>a.id) then raise exception 'A later version stays in its lesson' using errcode='PT409',detail='{"reason":"versioned"}';end if;
 end if;
 if exists(select 1 from public.homework_submissions where assignment_id=a.id) then raise exception 'Work has started; clone a new version' using errcode='PT409';end if;
 if jsonb_typeof(p_definition)<>'object' or octet_length(p_definition::text)>500000 then raise exception 'Invalid definition' using errcode='23514';end if;
 mode:=p_definition->>'mode';
 v_deadline:=a.deadline_at;v_late:=a.late_allowed;v_tries:=a.tries_mode;v_max:=a.max_tries;v_solutions:=a.solutions_open;v_photos:=a.photos_allowed;
 r:=coalesce(nullif(p_definition->'rules','null'::jsonb),'{}'::jsonb);
 if a.workflow='legacy' then
  if r<>'{}'::jsonb then raise exception 'Rules apply to new homework only' using errcode='23514';end if;
 else
  if mode is distinct from 'PLATFORM_QUESTIONS' then raise exception 'New homework is questions only' using errcode='23514';end if;
  if jsonb_typeof(r)<>'object' then raise exception 'Invalid homework rules' using errcode='23514';end if;
  if exists(select 1 from jsonb_object_keys(r) x where x not in ('deadline','lateAllowed','tries','maxTries','solutionsOpen','photosAllowed'))
   or (r ? 'deadline' and not (jsonb_typeof(r->'deadline')='null' or (jsonb_typeof(r->'deadline')='string' and r->>'deadline' ~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,6})?)?(Z|[+-]\d{2}:\d{2})$')))
   or (r ? 'lateAllowed' and jsonb_typeof(r->'lateAllowed')<>'boolean') or (r ? 'photosAllowed' and jsonb_typeof(r->'photosAllowed')<>'boolean')
   or (r ? 'tries' and (jsonb_typeof(r->'tries')<>'string' or r->>'tries' not in ('one_time','fix_mistakes','from_zero')))
   or (r ? 'solutionsOpen' and (jsonb_typeof(r->'solutionsOpen')<>'string' or r->>'solutionsOpen'<>'after_hand_in'))
   or (r ? 'maxTries' and (jsonb_typeof(r->'maxTries')<>'number' or r->>'maxTries' !~ '^\d{1,2}$')) then raise exception 'Invalid homework rules' using errcode='23514';end if;
  if r ? 'deadline' then
   begin v_deadline:=(r->>'deadline')::timestamptz; exception when others then raise exception 'Invalid homework deadline' using errcode='23514'; end;
  end if;
  v_late:=coalesce((r->>'lateAllowed')::boolean,v_late);v_photos:=coalesce((r->>'photosAllowed')::boolean,v_photos);
  v_solutions:=coalesce(r->>'solutionsOpen',v_solutions);v_tries:=coalesce(r->>'tries',v_tries);
  v_max:=case when v_tries='one_time' then 1 when r ? 'maxTries' then (r->>'maxTries')::integer when a.tries_mode='one_time' then 2 else v_max end;
  if (v_tries='one_time' and r ? 'maxTries' and (r->>'maxTries')::integer<>1) or (v_tries<>'one_time' and v_max not between 2 and 10) then raise exception 'Tries must be one, or two to ten' using errcode='23514';end if;
  if coalesce((p_definition->>'published')::boolean,false) and v_deadline is null then raise exception 'Set a deadline before publishing' using errcode='23514';end if;
 end if;
 if mode<>a.mode and exists(select 1 from public.homework_questions where assignment_id=a.id) and not p_confirm_mode_change then raise exception 'Confirm removal of authored questions' using errcode='23514';end if;
 if mode not in ('FILE_UPLOAD','PLATFORM_QUESTIONS') or jsonb_typeof(p_definition->'questions')<>'array' or jsonb_array_length(p_definition->'questions')>100 or
 (mode='FILE_UPLOAD' and jsonb_array_length(p_definition->'questions')<>0) or (mode='PLATFORM_QUESTIONS' and jsonb_array_length(p_definition->'questions')<1) then raise exception 'Invalid mode/question set' using errcode='23514';end if;
 -- This deletes only an explicitly saved, unstarted draft definition; no submitted work is affected.
 delete from public.homework_questions where assignment_id=a.id;
 for q in select value from jsonb_array_elements(p_definition->'questions') loop
  qid:=(q->>'id')::uuid;
  if q->>'type' not in ('single_choice','multiple_choice','essay') or jsonb_typeof(q->'options')<>'array' or jsonb_typeof(q->'correctIds')<>'array' then raise exception 'Invalid question structure' using errcode='23514';end if;
  if a.workflow='questions' and q->>'type'='essay' and not v_photos and q->>'responseMode' is distinct from 'text' then raise exception 'Photo answers are off for this homework' using errcode='23514';end if;
  asset:=(q->>'imageId')::uuid;if asset is not null then perform private.homework_asset(a.id,asset,'question');end if;
  -- The model answer picture: a ready 'solution' upload of this homework (family), and an image.
  model:=(q->>'modelImageId')::uuid;
  if model is not null then
   perform private.homework_asset(a.id,model,'solution');
   if not exists(select 1 from private.homework_uploads where id=model and mime in ('image/png','image/jpeg','image/webp')) then raise exception 'A model answer picture is an image' using errcode='23514';end if;
  end if;
  insert into public.homework_questions(id,assignment_id,position,type,text,image_id,points,response_mode) values(qid,a.id,n,q->>'type',coalesce(q->>'text',''),asset,(q->>'points')::integer,q->>'responseMode');n:=n+1;
  keys:=array(select value::uuid from jsonb_array_elements_text(q->'correctIds'));
  if q->>'type'='essay' then
   if jsonb_array_length(q->'options')<>0 or cardinality(keys)<>0 then raise exception 'Essay cannot contain choices' using errcode='23514';end if;
  else
   if jsonb_array_length(q->'options') not between 2 and 8 or cardinality(keys)>8 or (q->>'type'='single_choice' and cardinality(keys)>1) or ((p_definition->>'published')::boolean and cardinality(keys)=0) or cardinality(keys)<>(select count(distinct v) from unnest(keys) v) then raise exception 'Invalid choice structure/key' using errcode='23514';end if;
   k:=0;for opt in select value from jsonb_array_elements(q->'options') loop
    oid:=(opt->>'id')::uuid;insert into public.homework_options(id,question_id,position,text) values(oid,qid,k,coalesce(opt->>'text',''));k:=k+1;
   end loop;
   if exists(select 1 from unnest(keys) v where not exists(select 1 from public.homework_options where id=v and question_id=qid)) then raise exception 'Foreign answer key' using errcode='23514';end if;
  end if;
  insert into private.homework_keys(question_id,correct_ids,model_answer,model_image_id) values(qid,keys,coalesce(q->>'modelAnswer',''),model);
 end loop;
 asset:=(p_definition->>'solutionVideoId')::uuid;if asset is not null then perform private.homework_asset(a.id,asset,'solution');if not exists(select 1 from private.homework_uploads where id=asset and mime='video/mp4') then raise exception 'Solution video must be MP4' using errcode='23514';end if;end if;
 insert into private.homework_solutions(assignment_id,text,video_url,video_id) values(a.id,coalesce(p_definition->>'modelAnswer',''),coalesce(p_definition->>'solutionVideo',''),asset)
 on conflict(assignment_id) do update set text=excluded.text,video_url=excluded.video_url,video_id=excluded.video_id;
 delete from private.homework_materials where assignment_id=a.id;
 foreach mode in array array['reference','solution'] loop
  if jsonb_typeof(p_definition->case mode when 'reference' then 'referenceIds' else 'solutionIds' end)<>'array' then raise exception 'Invalid resource set' using errcode='23514';end if;
  k:=0;for item in select value from jsonb_array_elements(p_definition->case mode when 'reference' then 'referenceIds' else 'solutionIds' end) loop
   k:=k+1;if k>10 then raise exception 'Too many resources' using errcode='23514';end if;asset:=(item#>>'{}')::uuid;perform private.homework_asset(a.id,asset,mode);
   insert into private.homework_materials(assignment_id,upload_id,purpose) values(a.id,asset,mode);
  end loop;
 end loop;
 update public.homework_assignments set course_id=o.course_id,offering_id=o.id,lesson_id=p_lesson,
  title=p_definition->>'title',instructions=coalesce(p_definition->>'instructions',''),mode=p_definition->>'mode',status=case when (p_definition->>'published')::boolean then 'published' else 'draft' end,uses_marks=(p_definition->>'usesMarks')::boolean,file_points=(p_definition->>'filePoints')::integer,
  deadline_at=v_deadline,late_allowed=v_late,tries_mode=v_tries,max_tries=v_max,solutions_open=v_solutions,photos_allowed=v_photos,revision=revision+1,updated_at=clock_timestamp() where id=a.id;
 if moving then
  insert into private.homework_audit(assignment_id,actor,action,before_value,after_value) values(a.id,(select private.current_app_user_id()),'moved',
   jsonb_build_object('courseId',a.course_id,'offeringId',a.offering_id,'lessonId',a.lesson_id),jsonb_build_object('courseId',o.course_id,'offeringId',o.id,'lessonId',p_lesson));
 end if;
 insert into private.homework_audit(assignment_id,actor,action,before_value,after_value) values(a.id,(select private.current_app_user_id()),'definition',to_jsonb(a),p_definition);
 return a.id;
end $function$;

-- homework_work (A5-10). Starts from 20261128140000_full_time_rule.sql. The student check (save, submit) and the staff check (grade, release,
-- annotate) are made on an unlocked read of the submission before it is locked FOR UPDATE; both are made again under the lock, unchanged.
CREATE OR REPLACE FUNCTION private.homework_work(p_assignment uuid, p_action text, p_submission uuid DEFAULT NULL::uuid, p_revision bigint DEFAULT NULL::bigint, p_data jsonb DEFAULT '{}'::jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
#variable_conflict use_column
declare a public.homework_assignments;s public.homework_submissions;c private.homework_corrections;u uuid:=(select private.current_app_user_id());
 q public.homework_questions;r jsonb;f jsonb;asset uuid;ids uuid[];keys uuid[];points numeric;total numeric;previous jsonb;annotation private.homework_annotations;ordinal integer;
 latest public.homework_submissions;at_ timestamptz;stored jsonb;note text;keep_ boolean;
begin
 if u is null or not private.is_active_user() or octet_length(p_data::text)>500000 then raise exception 'Authentication or payload invalid' using errcode='42501';end if;
 -- Authoring/unpublication take an exclusive root lock. Student work holds a shared
 -- root lock and serializes only the exact student's submission/correction rows.
 select * into a from public.homework_assignments where id=p_assignment for share;
 if a.id is null then raise exception 'Homework unavailable' using errcode='42501';end if;
 if p_action in ('start','retry','save','submit') then perform 1 from public.enrollments e where e.offering_id=a.offering_id and e.user_id=u for share;end if;
 if p_action='start' then
  if not private.homework_enrolled(a.id) then raise exception 'Active enrollment required' using errcode='42501';end if;
  perform pg_advisory_xact_lock(hashtextextended(a.id::text||u::text,0));
  select * into s from public.homework_submissions where assignment_id=a.id and user_id=u order by number desc limit 1 for update;
  if not private.homework_enrolled(a.id) then raise exception 'Enrollment expired during start' using errcode='42501';end if;
  if s.status='draft' then return private.homework_submission_json(s.id);end if;
  if a.workflow='questions' then
   if s.id is not null then return private.homework_submission_json(s.id);end if;
   if exists(select 1 from private.homework_solutions_seen x where x.assignment_id=a.id and x.user_id=u) then raise exception 'No tries left' using errcode='PT409',detail='{"reason":"no_tries_left"}';end if;
   at_:=clock_timestamp();
   if private.homework_is_late(at_,a.deadline_at) and not a.late_allowed then raise exception 'Deadline passed' using errcode='PT409',detail='{"reason":"deadline_passed"}';end if;
   insert into public.homework_submissions(assignment_id,user_id,number,created_at) values(a.id,u,1,at_) returning * into s;
   return private.homework_submission_json(s.id);
  end if;
  if s.id is not null and not exists(select 1 from private.homework_corrections where submission_id=s.id and status='resubmit_required' and released_at is not null) then return private.homework_submission_json(s.id);end if;
  ordinal:=coalesce(s.number,0)+1;
  insert into public.homework_submissions(assignment_id,user_id,number) values(a.id,u,ordinal) returning * into s;
  return private.homework_submission_json(s.id);
 end if;
 if p_action='stop' then
  if a.workflow<>'questions' then raise exception 'Tries are not available for this homework' using errcode='23514';end if;
  if not private.homework_enrolled(a.id) then raise exception 'Active enrollment required' using errcode='42501';end if;
  perform pg_advisory_xact_lock(hashtextextended(a.id::text||u::text,0));
  select * into latest from public.homework_submissions where assignment_id=a.id and user_id=u order by number desc limit 1 for update;
  select * into s from public.homework_submissions where id=p_submission and assignment_id=a.id and user_id=u;
  if s.id is null or latest.id is null then raise exception 'Submission unavailable' using errcode='42501';end if;
  if latest.id<>s.id or s.status<>'submitted' or p_revision is null or s.revision<>p_revision then raise exception 'Homework changed; reload' using errcode='PT409';end if;
  if not private.homework_enrolled(a.id) then raise exception 'Enrollment expired during work' using errcode='42501';end if;
  if private.homework_solutions_rule(a.id,u) or exists(select 1 from private.homework_solutions_seen x where x.assignment_id=a.id and x.user_id=u) then return private.homework_submission_json(s.id);end if;
  insert into private.homework_solutions_seen(assignment_id,user_id,opened_at,deadline_at,reason) values(a.id,u,clock_timestamp(),a.deadline_at,'stopped');
  insert into private.homework_audit(assignment_id,submission_id,actor,action) values(a.id,s.id,u,'stopped');
  return private.homework_submission_json(s.id);
 end if;
 if p_action='retry' then
  if a.workflow<>'questions' then raise exception 'Tries are not available for this homework' using errcode='23514';end if;
  if not private.homework_enrolled(a.id) then raise exception 'Active enrollment required' using errcode='42501';end if;
  perform pg_advisory_xact_lock(hashtextextended(a.id::text||u::text,0));
  select * into latest from public.homework_submissions where assignment_id=a.id and user_id=u order by number desc limit 1 for update;
  select * into s from public.homework_submissions where id=p_submission and assignment_id=a.id and user_id=u;
  if s.id is null or latest.id is null then raise exception 'Submission unavailable' using errcode='42501';end if;
  -- A second tab asking for the same next try gets it.
  if latest.status='draft' and latest.number=s.number+1 then return private.homework_submission_json(latest.id);end if;
  if latest.id<>s.id or s.status<>'submitted' then raise exception 'Homework changed; reload' using errcode='PT409';end if;
  -- The solutions were open for this student when the deadline changed: the tries ended then.
  if exists(select 1 from private.homework_solutions_seen x where x.assignment_id=a.id and x.user_id=u) then raise exception 'No tries left' using errcode='PT409',detail='{"reason":"no_tries_left"}';end if;
  at_:=clock_timestamp();
  if private.homework_is_late(at_,a.deadline_at) then raise exception 'Deadline passed' using errcode='PT409',detail='{"reason":"deadline_passed"}';end if;
  if s.number>=a.max_tries then raise exception 'No tries left' using errcode='PT409',detail='{"reason":"no_tries_left"}';end if;
  if not private.homework_enrolled(a.id) then raise exception 'Enrollment expired during retry' using errcode='42501';end if;
  insert into public.homework_submissions(assignment_id,user_id,number,created_at) values(a.id,u,s.number+1,at_) returning * into latest;
  if a.tries_mode='fix_mistakes' then
   for q in select * from public.homework_questions where assignment_id=a.id order by position loop
    keep_:=case when q.type='essay' then q.points>0
      and exists(select 1 from private.homework_marks m where m.submission_id=s.id and m.question_id=q.id and m.points is not null and m.points>=q.points)
      and exists(select 1 from private.homework_corrections hc where hc.submission_id=s.id and hc.released_at is not null)
     else exists(select 1 from public.homework_responses hr join private.homework_keys hk on hk.question_id=hr.question_id where hr.submission_id=s.id and hr.question_id=q.id and cardinality(hk.correct_ids)>0
      and array(select x::uuid from jsonb_array_elements_text(hr.response->'optionIds') x order by 1)=array(select y from unnest(hk.correct_ids) y order by 1)) end;
    if keep_ then
     insert into public.homework_responses(submission_id,question_id,response) select latest.id,q.id,hr.response from public.homework_responses hr where hr.submission_id=s.id and hr.question_id=q.id;
     insert into public.homework_submission_files(submission_id,question_id,upload_id) select latest.id,q.id,hf.upload_id from public.homework_submission_files hf where hf.submission_id=s.id and hf.question_id=q.id;
     insert into private.homework_carried(submission_id,question_id,source_submission_id)
      values(latest.id,q.id,coalesce((select k.source_submission_id from private.homework_carried k where k.submission_id=s.id and k.question_id=q.id),s.id));
    end if;
   end loop;
  end if;
  insert into private.homework_audit(assignment_id,submission_id,actor,action) values(a.id,latest.id,u,'retry');
  return private.homework_submission_json(latest.id);
 end if;
 -- A5-10: the caller's right to this submission is checked on an unlocked read BEFORE the row is locked, so a person who only knows a submission id
 -- cannot make its owner's save wait. The same refusals, with the same words, are made again under the lock below, as before.
 select * into s from public.homework_submissions where id=p_submission and assignment_id=a.id;
 if s.id is null then raise exception 'Submission unavailable' using errcode='42501';end if;
 if p_action in ('save','submit') then
  if s.user_id<>u or not private.homework_enrolled(a.id) then raise exception 'Student work denied' using errcode='42501';end if;
 elsif p_action not in ('grade','release','annotate') or not private.homework_staff(a.id,case when p_action='release' then 'release' else 'correct' end) then raise exception 'Correction denied' using errcode='42501';end if;
 select * into s from public.homework_submissions where id=p_submission and assignment_id=a.id for update;
 if s.id is null then raise exception 'Submission unavailable' using errcode='42501';end if;
 if p_action in ('save','submit') then
  if s.user_id<>u or not private.homework_enrolled(a.id) then raise exception 'Student work denied' using errcode='42501';end if;
  if p_action='submit' and s.status='submitted' then return private.homework_submission_json(s.id);end if;
  if s.status<>'draft' then raise exception 'Submitted work is immutable' using errcode='PT409';end if;
  if p_revision is null or s.revision<>p_revision then raise exception 'Answers changed; reload' using errcode='PT409';end if;
  if a.workflow='questions' and exists(select 1 from private.homework_solutions_seen x where x.assignment_id=a.id and x.user_id=u) then raise exception 'No tries left' using errcode='PT409',detail='{"reason":"no_tries_left"}';end if;
  at_:=clock_timestamp();
  if a.workflow='questions' and private.homework_is_late(at_,a.deadline_at,s.created_at) and (not a.late_allowed or s.number>1
   or exists(select 1 from public.homework_submissions x where x.assignment_id=a.id and x.user_id=u and x.status='submitted')) then
   raise exception 'Deadline passed' using errcode='PT409',detail='{"reason":"deadline_passed"}';end if;
  if p_action='save' then
   if jsonb_typeof(p_data->'answers')<>'array' or jsonb_array_length(p_data->'answers')>100 or jsonb_typeof(p_data->'fileIds')<>'array' or jsonb_array_length(p_data->'fileIds')>10 then raise exception 'Invalid answer snapshot' using errcode='23514';end if;
   if (a.mode='FILE_UPLOAD' and jsonb_array_length(p_data->'answers')<>0) or (a.mode='PLATFORM_QUESTIONS' and jsonb_array_length(p_data->'fileIds')<>0) then raise exception 'Wrong submission mode' using errcode='23514';end if;
   if (select count(distinct value->>'questionId') from jsonb_array_elements(p_data->'answers'))<>jsonb_array_length(p_data->'answers') then raise exception 'Duplicate question' using errcode='23514';end if;
   -- Kept answers stay exactly as they are.
   delete from public.homework_responses x where x.submission_id=s.id and not exists(select 1 from private.homework_carried k where k.submission_id=s.id and k.question_id=x.question_id);
   delete from public.homework_submission_files x where x.submission_id=s.id and (x.question_id is null or not exists(select 1 from private.homework_carried k where k.submission_id=s.id and k.question_id=x.question_id));
   for r in select value from jsonb_array_elements(p_data->'answers') loop
    select * into q from public.homework_questions where id=(r->>'questionId')::uuid and assignment_id=a.id;
    if q.id is null or jsonb_typeof(r->'optionIds')<>'array' or jsonb_typeof(r->'fileIds')<>'array' or jsonb_typeof(r->'text')<>'string' or length(r->>'text')>20000 then raise exception 'Invalid question answer' using errcode='23514';end if;
    ids:=array(select value::uuid from jsonb_array_elements_text(r->'optionIds'));
    if cardinality(ids)<>(select count(distinct v) from unnest(ids) v) or (q.type='single_choice' and cardinality(ids)>1) or exists(select 1 from unnest(ids) v where not exists(select 1 from public.homework_options where id=v and question_id=q.id)) then raise exception 'Invalid answer choices' using errcode='23514';end if;
    if exists(select 1 from private.homework_carried k where k.submission_id=s.id and k.question_id=q.id) then
     select response into stored from public.homework_responses where submission_id=s.id and question_id=q.id;
     if array(select x from unnest(ids) x order by 1) is distinct from array(select y::uuid from jsonb_array_elements_text(stored->'optionIds') y order by 1)
      or (r->>'text') is distinct from coalesce(stored->>'text','')
      or array(select z::uuid from jsonb_array_elements_text(r->'fileIds') z order by 1) is distinct from array(select hf.upload_id from public.homework_submission_files hf where hf.submission_id=s.id and hf.question_id=q.id order by 1) then
      raise exception 'A right answer from your last try cannot change' using errcode='23514';end if;
     continue;
    end if;
    if q.type='essay' then
     ordinal:=case when a.workflow='questions' then 1 else 4 end;
     if cardinality(ids)<>0 or jsonb_array_length(r->'fileIds')>ordinal or (q.response_mode='text' and jsonb_array_length(r->'fileIds')>0) or (q.response_mode='photo' and length(r->>'text')>0) then raise exception 'Wrong written answer format' using errcode='23514';end if;
    elsif jsonb_array_length(r->'fileIds')>0 or length(r->>'text')>0 then raise exception 'Choice answers cannot contain files/text' using errcode='23514';end if;
    insert into public.homework_responses(submission_id,question_id,response) values(s.id,q.id,jsonb_build_object('optionIds',to_jsonb(ids),'text',r->>'text'));
    for f in select value from jsonb_array_elements(r->'fileIds') loop
     asset:=(f#>>'{}')::uuid;perform private.homework_asset(a.id,asset,'submission',s.id);
     if a.workflow='questions' and not exists(select 1 from private.homework_uploads x where x.id=asset and x.mime in ('image/png','image/jpeg','image/webp')) then raise exception 'Photo answers are images only' using errcode='23514';end if;
     insert into public.homework_submission_files(submission_id,question_id,upload_id) values(s.id,q.id,asset);
    end loop;
   end loop;
   for f in select value from jsonb_array_elements(p_data->'fileIds') loop
    asset:=(f#>>'{}')::uuid;perform private.homework_asset(a.id,asset,'submission',s.id);insert into public.homework_submission_files(submission_id,upload_id) values(s.id,asset);
   end loop;
   if (select count(*) from public.homework_submission_files where submission_id=s.id)>10 then raise exception 'Maximum ten files per submission' using errcode='23514';end if;
  else
   if a.mode='FILE_UPLOAD' and not exists(select 1 from public.homework_submission_files where submission_id=s.id) then raise exception 'Upload your completed work before submitting' using errcode='23514';end if;
   -- A completely empty online draft is not a successful submission/unlock event.
   if a.mode='PLATFORM_QUESTIONS' and not exists(select 1 from public.homework_responses where submission_id=s.id and (jsonb_array_length(response->'optionIds')>0 or length(trim(response->>'text'))>0)) and not exists(select 1 from public.homework_submission_files where submission_id=s.id) then raise exception 'Answer at least one question before submitting' using errcode='23514';end if;
   for q in select * from public.homework_questions where assignment_id=a.id order by position loop
    -- A kept answer keeps the mark it earned.
    select m.points,m.feedback into points,note from private.homework_carried k join private.homework_marks m on m.submission_id=k.source_submission_id and m.question_id=k.question_id where k.submission_id=s.id and k.question_id=q.id;
    if found then insert into private.homework_marks(submission_id,question_id,points,feedback) values(s.id,q.id,points,note);continue;end if;
    select response into r from public.homework_responses where submission_id=s.id and question_id=q.id;
    if q.type='essay' then points:=null;else
     ids:=coalesce(array(select value::uuid from jsonb_array_elements_text(r->'optionIds')),'{}');select correct_ids into keys from private.homework_keys where question_id=q.id;
     if cardinality(keys)=0 then raise exception 'Published key is invalid' using errcode='23514';end if;
     points:=case when cardinality(ids)=cardinality(keys) and ids@>keys and keys@>ids then q.points else 0 end;
    end if;
    insert into private.homework_marks(submission_id,question_id,points) values(s.id,q.id,points);
   end loop;
   -- Nothing left for a teacher (every mark is set): the result is released now, by the rule (released_by null, so no notice).
   keep_:=a.mode='PLATFORM_QUESTIONS' and not exists(select 1 from private.homework_marks where submission_id=s.id and points is null);
   insert into private.homework_corrections(submission_id,status,score,released_at) values(s.id,case when keep_ then 'corrected' else 'under_correction' end,
    case when keep_ then (select sum(m.points) from private.homework_marks m where m.submission_id=s.id) end,case when keep_ then at_ end);
   update public.homework_submissions set status='submitted',submitted_at=at_,missed_deadline=case when a.workflow='questions' then private.homework_is_late(at_,a.deadline_at,s.created_at) else private.homework_is_late(at_,a.deadline_at) end where id=s.id;
   insert into private.homework_audit(assignment_id,submission_id,actor,action) values(a.id,s.id,u,'submitted');
  end if;
  if not private.homework_enrolled(a.id) then raise exception 'Enrollment expired during work' using errcode='42501';end if;
  update public.homework_submissions set revision=revision+1,updated_at=clock_timestamp() where id=s.id;
  return private.homework_submission_json(s.id);
 end if;
 if p_action not in ('grade','release','annotate') or not private.homework_staff(a.id,case when p_action='release' then 'release' else 'correct' end) or s.status<>'submitted' then raise exception 'Correction denied' using errcode='42501';end if;
 if a.workflow='questions' and p_action='annotate' then raise exception 'Student images are never edited' using errcode='23514';end if;
 if a.workflow='questions' and p_action='release' and p_data->>'status'='resubmit_required' then raise exception 'Tries replace the resubmit request for this homework' using errcode='23514';end if;
 select * into c from private.homework_corrections where submission_id=s.id for update;
 if p_revision is null or c.revision<>p_revision then raise exception 'Correction changed; reload' using errcode='PT409';end if;
 if c.released_at is not null and length(trim(coalesce(p_data->>'reason','')))<3 then raise exception 'Released correction requires an audit reason' using errcode='23514';end if;
 previous:=to_jsonb(c)||jsonb_build_object('marks',(select jsonb_agg(to_jsonb(m)) from private.homework_marks m where m.submission_id=s.id),'annotations',(select jsonb_agg(to_jsonb(n)) from private.homework_annotations n where n.submission_id=s.id));
 if p_action='grade' then
  if a.mode='FILE_UPLOAD' then total:=(p_data->>'score')::numeric;if a.uses_marks and (total is null or total<0 or total>a.file_points) then raise exception 'Invalid file marks' using errcode='23514';end if;
  else
   if jsonb_typeof(p_data->'marks')<>'array' or jsonb_array_length(p_data->'marks')>100 or (select count(distinct value->>'questionId') from jsonb_array_elements(p_data->'marks'))<>jsonb_array_length(p_data->'marks') then raise exception 'Invalid mark set' using errcode='23514';end if;
   for r in select value from jsonb_array_elements(p_data->'marks') loop
    select * into q from public.homework_questions where id=(r->>'questionId')::uuid and assignment_id=a.id and type='essay';points:=(r->>'points')::numeric;
    if q.id is null or points is null or points<0 or points>q.points then raise exception 'Invalid written marks' using errcode='23514';end if;
    update private.homework_marks set points=(r->>'points')::numeric,feedback=coalesce(r->>'feedback','') where submission_id=s.id and question_id=q.id;
   end loop;
   total:=case when not exists(select 1 from private.homework_marks where submission_id=s.id and points is null) then (select sum(m.points) from private.homework_marks m where m.submission_id=s.id) end;
  end if;
  update private.homework_corrections set score=total,feedback=coalesce(p_data->>'feedback',''),status=case when total is null and a.uses_marks then 'under_correction' else 'corrected' end,corrected_by=u,corrected_at=clock_timestamp() where submission_id=s.id;
 elsif p_action='annotate' then
  asset:=(p_data->>'fileId')::uuid;if not exists(select 1 from public.homework_submission_files where submission_id=s.id and upload_id=asset) then raise exception 'Annotation file is not this submission' using errcode='42501';end if;
  if not exists(select 1 from private.homework_uploads where id=asset and (p_data->>'page')::int between 1 and pages) then raise exception 'Annotation page does not exist' using errcode='23514';end if;
  if p_data->>'id' is not null then
   select * into annotation from private.homework_annotations where id=(p_data->>'id')::uuid and submission_id=s.id for update;
   if annotation.id is null or annotation.revision<>(p_data->>'annotationRevision')::bigint then raise exception 'Annotation changed' using errcode='PT409';end if;
   insert into private.homework_audit(assignment_id,submission_id,actor,action,reason,before_value) values(a.id,s.id,u,'annotation_previous',coalesce(p_data->>'reason',''),to_jsonb(annotation));
   update private.homework_annotations set page=(p_data->>'page')::int,x=(p_data->>'x')::numeric,y=(p_data->>'y')::numeric,width=(p_data->>'width')::numeric,height=(p_data->>'height')::numeric,note=p_data->>'note',revision=revision+1,author=u,updated_at=clock_timestamp() where id=annotation.id;
  else
   insert into private.homework_annotations(submission_id,upload_id,page,x,y,width,height,note,author) values(s.id,asset,(p_data->>'page')::int,(p_data->>'x')::numeric,(p_data->>'y')::numeric,(p_data->>'width')::numeric,(p_data->>'height')::numeric,p_data->>'note',u);
  end if;
 else
  if p_data->>'status' not in ('corrected','approved','resubmit_required') or (p_data->>'status'<>'resubmit_required' and ((a.uses_marks and c.score is null) or exists(select 1 from private.homework_marks where submission_id=s.id and points is null))) then raise exception 'Finish correction before release' using errcode='23514';end if;
  update private.homework_corrections set status=p_data->>'status',released_at=clock_timestamp(),released_by=u where submission_id=s.id;
 end if;
 -- Editing an already released correction withdraws it until authorized re-release.
 update private.homework_corrections set revision=revision+1,released_at=case when p_action='release' then released_at end,released_by=case when p_action='release' then released_by end where submission_id=s.id returning * into c;
 insert into private.homework_audit(assignment_id,submission_id,actor,action,reason,before_value,after_value) values(a.id,s.id,u,p_action,coalesce(p_data->>'reason',''),previous,to_jsonb(c)||jsonb_build_object('marks',(select jsonb_agg(to_jsonb(m)) from private.homework_marks m where m.submission_id=s.id),'annotations',(select jsonb_agg(to_jsonb(n)) from private.homework_annotations n where n.submission_id=s.id)));
 return private.homework_submission_json(s.id);
end $function$;

-- exam_work (A6a-11). Starts from 20261128140000_full_time_rule.sql. A start locks the linked Session FOR KEY SHARE (was FOR SHARE). A6a-12
-- (function-level lock_timeout) is group 6 and is not done here.
CREATE OR REPLACE FUNCTION private.exam_work(p_exam uuid, p_action text, p_revision bigint DEFAULT NULL::bigint, p_data jsonb DEFAULT '{}'::jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare u uuid:=(select private.current_app_user_id());e private.exams;a private.exam_attempts;first_ private.exam_attempts;r private.exam_results;q private.exam_questions;
 d jsonb:=coalesce(p_data,'{}'::jsonb);w record;num integer;now_ timestamptz;deadline timestamptz;sess uuid;x private.exam_responses;up private.exam_uploads;
 opts uuid[];m jsonb;pts numeric;total numeric;waiting integer;before_ jsonb;reason_ text;
begin
 if u is null or not private.is_active_user() then raise exception 'Sign in required' using errcode='42501';end if;
 if p_action is null or p_action not in ('start','retry','save','submit','grade','release') or coalesce(jsonb_typeof(d),'')<>'object' then raise exception 'Unknown action' using errcode='23514';end if;
 if p_action in ('start','retry','save','submit') then
  select * into e from private.exams where id=p_exam for share;
  if e.id is null or e.kind<>'online' or not private.exam_taker(e.id) then raise exception 'Exam unavailable' using errcode='42501';end if;
  if e.status<>'published' then raise exception 'The exam has closed' using errcode='PT409',detail='{"reason":"deadline_passed"}';end if;
  -- One student's writes one at a time (two tabs), then the clock.
  perform pg_advisory_xact_lock(hashtextextended(e.id::text||':'||u::text||':exam-student',0));
  perform private.exam_settle(e.id,u);
  if p_action in ('start','retry') then
   if exists(select 1 from jsonb_object_keys(d) k) then raise exception 'Invalid start' using errcode='23514';end if;
   select * into a from private.exam_attempts where exam_id=e.id and user_id=u and status='in_progress';
   if a.id is not null then return private.exam_attempt_json(a.id);end if;
   select * into first_ from private.exam_attempts where exam_id=e.id and user_id=u and number=1;
   -- A released result is final for the student: no new try can change it (and so never un-release or notify it again).
   if exists(select 1 from private.exam_results rel where rel.exam_id=e.id and rel.user_id=u and rel.released_at is not null) then
    raise exception 'No tries left' using errcode='PT409',detail='{"reason":"no_tries_left"}';end if;
   if p_action='start' then
    if first_.id is not null then raise exception 'You have taken this exam' using errcode='PT409',detail=jsonb_build_object('reason',case when e.tries_mode='one_time' or exists(select 1 from private.exam_attempts where exam_id=e.id and user_id=u and number=2) then 'no_tries_left' else 'started' end)::text;end if;
    num:=1;
   else
    if first_.id is null then raise exception 'Start the exam first' using errcode='23514';end if;
    if e.tries_mode='one_time' or exists(select 1 from private.exam_attempts where exam_id=e.id and user_id=u and number=2) then raise exception 'No tries left' using errcode='PT409',detail='{"reason":"no_tries_left"}';end if;
    num:=2;
   end if;
   select * into w from private.exam_student_window(e.id,u);
   if w.state='needs_time' then raise exception 'The exam has no time yet' using errcode='PT409',detail='{"reason":"needs_time"}';end if;
   if w.state<>'ok' then raise exception 'No window for you' using errcode='PT409',detail='{"reason":"no_window"}';end if;
   if w.group_id is not null then
    -- The linked session cannot move while the try starts (a move waits, and then keeps the opened times).
    select wx.session_id into sess from private.exam_windows(e.id) wx where wx.group_id=w.group_id and not wx.frozen and wx.source<>'custom';
    -- A6a-11: FOR KEY SHARE (was FOR SHARE): a teacher editing the Session (FOR NO KEY UPDATE) no longer holds up a start; the opened times are kept by the freeze trigger.
    if sess is not null then perform 1 from public.group_sessions s where s.id=sess for key share;select * into w from private.exam_student_window(e.id,u);end if;
   end if;
   now_:=clock_timestamp();
   if w.state<>'ok' then raise exception 'No window for you' using errcode='PT409',detail='{"reason":"no_window"}';end if;
   if now_<w.opens_at then raise exception 'The exam has not opened' using errcode='PT409',detail=jsonb_build_object('reason','not_open','opensAt',w.opens_at)::text;end if;
   if now_>=w.closes_at then raise exception 'The exam has closed' using errcode='PT409',detail='{"reason":"deadline_passed"}';end if;
   -- The deadline is fixed now (owner, 2026-11-17, A5-12): a start before the close gets the full time limit, even past the close; no limit is
   -- the window's end, as before.
   deadline:=case when e.time_limit_minutes is not null then now_+make_interval(mins=>e.time_limit_minutes) else w.closes_at end;
   insert into private.exam_attempts(exam_id,user_id,number,window_group_id,started_at,deadline_at) values(e.id,u,num,w.group_id,now_,deadline) returning * into a;
   if num=2 and e.tries_mode='fix_mistakes' then
    insert into private.exam_attempt_items(attempt_id,question_id,position,option_order) select a.id,i.question_id,i.position,i.option_order from private.exam_attempt_items i where i.attempt_id=first_.id;
    insert into private.exam_responses(attempt_id,question_id,option_ids,number_value,text,upload_id,kept)
     select a.id,p.question_id,case when qq.type='essay' then '{}' else p.option_ids end,case when qq.type='essay' then null else p.number_value end,
      case when qq.type='essay' then p.text else '' end,case when qq.type='essay' then p.upload_id end,qq.type<>'essay'
     from private.exam_responses p join private.exam_questions qq on qq.id=p.question_id left join private.exam_marks pm on pm.attempt_id=p.attempt_id and pm.question_id=p.question_id
     where p.attempt_id=first_.id and (qq.type='essay' or (pm.points is not null and pm.points=qq.points and pm.auto and (cardinality(p.option_ids)>0 or p.number_value is not null)));
   else
    perform private.exam_items(a.id,e.id,e.shuffle);
   end if;
   perform private.exam_audit_write(e.id,p_action,u,null,null,jsonb_build_object('attemptId',a.id,'number',num,'deadlineAt',deadline));
   return private.exam_attempt_json(a.id);
  end if;
  if exists(select 1 from jsonb_object_keys(d) k where k not in ('attemptId','questionId','optionIds','numberValue','text','uploadId'))
   or coalesce(jsonb_typeof(d->'attemptId'),'')<>'string' or d->>'attemptId' !~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' then raise exception 'Invalid answer' using errcode='23514';end if;
  select * into a from private.exam_attempts where id=(d->>'attemptId')::uuid and exam_id=e.id and user_id=u for update;
  if a.id is null then raise exception 'Try unavailable' using errcode='42501';end if;
  if a.status<>'in_progress' then raise exception 'This try was handed in' using errcode='PT409',detail=jsonb_build_object('reason',case when a.auto_submitted then 'deadline_passed' else 'stale' end)::text;end if;
  if p_revision is distinct from a.revision then raise exception 'The try changed; reload' using errcode='PT409',detail='{"reason":"stale"}';end if;
  if a.deadline_at<=clock_timestamp() then raise exception 'Time is up' using errcode='PT409',detail='{"reason":"deadline_passed"}';end if;
  if p_action='submit' then
   if exists(select 1 from jsonb_object_keys(d) k where k<>'attemptId') then raise exception 'Invalid submit' using errcode='23514';end if;
   perform private.exam_finish(a.id,false);
   return private.exam_attempt_json(a.id);
  end if;
  -- save
  if coalesce(jsonb_typeof(d->'questionId'),'')<>'string' or d->>'questionId' !~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' then raise exception 'Invalid answer' using errcode='23514';end if;
  select qq.* into q from private.exam_questions qq join private.exam_attempt_items i on i.question_id=qq.id where i.attempt_id=a.id and qq.id=(d->>'questionId')::uuid;
  if q.id is null then raise exception 'Question unavailable' using errcode='42501';end if;
  select * into x from private.exam_responses where attempt_id=a.id and question_id=q.id;
  if x.kept then raise exception 'This answer is kept from your first try' using errcode='23514';end if;
  if q.type in ('single_choice','multiple_choice') then
   if exists(select 1 from jsonb_object_keys(d) k where k not in ('attemptId','questionId','optionIds')) or coalesce(jsonb_typeof(d->'optionIds'),'')<>'array' or jsonb_array_length(d->'optionIds')>8
    or exists(select 1 from jsonb_array_elements(d->'optionIds') o where coalesce(jsonb_typeof(o),'')<>'string' or o#>>'{}' !~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$') then raise exception 'Invalid answer' using errcode='23514';end if;
   opts:=array(select distinct (o#>>'{}')::uuid from jsonb_array_elements(d->'optionIds') o);
   if exists(select 1 from unnest(opts) o where not exists(select 1 from private.exam_options eo where eo.id=o and eo.question_id=q.id)) or (q.type='single_choice' and cardinality(opts)>1) then raise exception 'Invalid choice' using errcode='23514';end if;
   insert into private.exam_responses(attempt_id,question_id,option_ids) values(a.id,q.id,opts) on conflict(attempt_id,question_id) do update set option_ids=excluded.option_ids,saved_at=clock_timestamp() returning * into x;
  elsif q.type='number' then
   if exists(select 1 from jsonb_object_keys(d) k where k not in ('attemptId','questionId','numberValue')) or coalesce(jsonb_typeof(d->'numberValue'),'') not in ('number','null') then raise exception 'Invalid answer' using errcode='23514';end if;
   insert into private.exam_responses(attempt_id,question_id,number_value) values(a.id,q.id,(d->>'numberValue')::numeric) on conflict(attempt_id,question_id) do update set number_value=excluded.number_value,saved_at=clock_timestamp() returning * into x;
  else
   if exists(select 1 from jsonb_object_keys(d) k where k not in ('attemptId','questionId','text','uploadId')) or (d ? 'text' and coalesce(jsonb_typeof(d->'text'),'')<>'string')
    or (d ? 'uploadId' and coalesce(jsonb_typeof(d->'uploadId'),'')<>'null' and (coalesce(jsonb_typeof(d->'uploadId'),'')<>'string' or d->>'uploadId' !~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$')) then raise exception 'Invalid answer' using errcode='23514';end if;
   if d ? 'text' and q.response_mode='photo' and coalesce(d->>'text','')<>'' then raise exception 'This question takes a photo' using errcode='23514';end if;
   if d->>'uploadId' is not null then
    if q.response_mode='text' or not e.photos_allowed then raise exception 'This question takes text' using errcode='23514';end if;
    -- A photo of this student for this exam: of this try, or carried from the first try.
    select * into up from private.exam_uploads where id=(d->>'uploadId')::uuid;
    if up.id is null or up.exam_id<>e.id or up.purpose<>'answer' or up.uploaded_by<>u or up.status<>'ready' or not exists(select 1 from private.exam_attempts t where t.id=up.attempt_id and t.user_id=u and t.exam_id=e.id) then
     raise exception 'Photo unavailable' using errcode='23503';end if;
   end if;
   insert into private.exam_responses(attempt_id,question_id,text,upload_id) values(a.id,q.id,coalesce(d->>'text',''),(d->>'uploadId')::uuid)
    on conflict(attempt_id,question_id) do update set text=case when d ? 'text' then excluded.text else private.exam_responses.text end,
     upload_id=case when d ? 'uploadId' then excluded.upload_id else private.exam_responses.upload_id end,saved_at=clock_timestamp() returning * into x;
  end if;
  return jsonb_build_object('attemptId',a.id,'questionId',q.id,'savedAt',x.saved_at,'revision',a.revision,'deadlineAt',a.deadline_at);
 end if;
 -- Teacher: grade, release.
 select * into e from private.exams where id=p_exam for share;
 if e.id is null or not private.exam_staff(e.id,case when p_action='grade' then 'correct' else 'release' end) then raise exception 'Correction denied' using errcode='42501';end if;
 perform private.exam_settle(e.id);
 if p_action='grade' then
  if e.kind<>'online' then raise exception 'A paper exam takes marks on the mark sheet' using errcode='23514';end if;
  if exists(select 1 from jsonb_object_keys(d) k where k not in ('attemptId','marks','reason')) or coalesce(jsonb_typeof(d->'attemptId'),'')<>'string' or d->>'attemptId' !~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
   or coalesce(jsonb_typeof(d->'marks'),'')<>'array' or jsonb_array_length(d->'marks') not between 1 and 100 or (d ? 'reason' and coalesce(jsonb_typeof(d->'reason'),'')<>'string') then raise exception 'Invalid marks' using errcode='23514';end if;
  select * into a from private.exam_attempts where id=(d->>'attemptId')::uuid and exam_id=e.id for update;
  if a.id is null then raise exception 'Correction denied' using errcode='42501';end if;
  if a.status<>'submitted' then raise exception 'The try is not handed in' using errcode='PT409',detail='{"reason":"unfinished"}';end if;
  select * into r from private.exam_results where exam_id=e.id and user_id=a.user_id for update;
  if r.final_attempt_id is distinct from a.id then raise exception 'Only the latest try is marked' using errcode='23514';end if;
  if p_revision is distinct from r.revision then raise exception 'The result changed; reload' using errcode='PT409',detail='{"reason":"stale"}';end if;
  reason_:=nullif(btrim(coalesce(d->>'reason','')),'');
  if r.released_at is not null and reason_ is null then raise exception 'Say why a released mark changes' using errcode='23514',detail='{"reason":"reason_required"}';end if;
  before_:=to_jsonb(r)||jsonb_build_object('marks',(select jsonb_agg(to_jsonb(mm) order by mm.question_id) from private.exam_marks mm where mm.attempt_id=a.id));
  for m in select y from jsonb_array_elements(d->'marks') y loop
   if coalesce(jsonb_typeof(m),'')<>'object' or exists(select 1 from jsonb_object_keys(m) k where k not in ('questionId','points','note')) or coalesce(jsonb_typeof(m->'points'),'')<>'number'
    or (m ? 'note' and coalesce(jsonb_typeof(m->'note'),'')<>'string') or coalesce(jsonb_typeof(m->'questionId'),'')<>'string' or m->>'questionId' !~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' then raise exception 'Invalid marks' using errcode='23514';end if;
   select qq.* into q from private.exam_questions qq join private.exam_attempt_items i on i.question_id=qq.id where i.attempt_id=a.id and qq.id=(m->>'questionId')::uuid;
   pts:=(m->>'points')::numeric;
   if q.id is null or pts<0 or pts>q.points or pts*2<>trunc(pts*2) then raise exception 'Marks are 0 to the question''s points, in halves' using errcode='23514';end if;
   insert into private.exam_marks(attempt_id,question_id,points,auto,note) values(a.id,q.id,pts,false,coalesce(m->>'note',''))
    on conflict(attempt_id,question_id) do update set points=excluded.points,auto=false,note=case when m ? 'note' then excluded.note else private.exam_marks.note end;
  end loop;
  select coalesce(sum(mm.points),0),count(*) filter(where mm.points is null) into total,waiting from private.exam_marks mm where mm.attempt_id=a.id;
  update private.exam_results set status=case when waiting=0 then 'corrected' else 'waiting' end,score=case when waiting=0 then total end,revision=revision+1,updated_by=u,updated_at=clock_timestamp()
   where id=r.id returning * into r;
  perform private.exam_audit_write(e.id,'grade',r.user_id,reason_,before_,to_jsonb(r)||jsonb_build_object('marks',(select jsonb_agg(to_jsonb(mm) order by mm.question_id) from private.exam_marks mm where mm.attempt_id=a.id)));
  return jsonb_build_object('resultId',r.id,'status',r.status,'score',r.score,'maxScore',r.max_score,'revision',r.revision,'released',r.released_at is not null);
 end if;
 -- release
 if exists(select 1 from jsonb_object_keys(d) k where k<>'resultId') or coalesce(jsonb_typeof(d->'resultId'),'')<>'string' or d->>'resultId' !~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' then raise exception 'Invalid release' using errcode='23514';end if;
 select * into r from private.exam_results where id=(d->>'resultId')::uuid and exam_id=e.id for update;
 if r.id is null then raise exception 'Correction denied' using errcode='42501';end if;
 if p_revision is distinct from r.revision then raise exception 'The result changed; reload' using errcode='PT409',detail='{"reason":"stale"}';end if;
 perform private.exam_release_check(e.id,r.id);
 update private.exam_results set released_at=clock_timestamp(),released_by=u,revision=revision+1 where id=r.id returning * into r;
 perform private.exam_audit_write(e.id,'release',r.user_id,null,null,jsonb_build_object('resultId',r.id,'score',r.score));
 return jsonb_build_object('resultId',r.id,'revision',r.revision,'releasedAt',r.released_at);
exception when invalid_text_representation or numeric_value_out_of_range then
 raise exception 'Invalid answer' using errcode='23514';
end $function$;

-- exam_materialize (A6a-11). Starts from 20261114120000_exams.sql. The loop reads one row more than the limit to know the limit was reached and
-- then raises a WARNING; the first 100 active Groups, by id, are prepared exactly as before.
CREATE OR REPLACE FUNCTION private.exam_materialize(p_exam uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare g uuid; n integer:=0;
begin
 -- A6a-11: the stop at 100 Groups says so (a warning; nothing else changes: the first 100 Groups, by id, are still prepared).
 for g in select s.id from public.study_groups s join private.exams e on e.offering_id=s.offering_id where e.id=p_exam and s.status='active' order by s.id limit 101 loop
  n:=n+1;
  if n>100 then raise warning 'Exam %: only the first 100 active Groups of the run were prepared; the others were not', p_exam; exit; end if;
  perform private.materialize_group(g);
 end loop;
end $function$;

commit;
