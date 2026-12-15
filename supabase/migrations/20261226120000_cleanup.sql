-- Cleanup (FIX_LIST group 14, audit track J: A9-13, A1-08, A2a-12, A4-06, A5-11, A7-17, A3-12 and the three follow-ups of the owner's chat review). DRAFT: not applied
-- anywhere; the owner's chat reviews it and applies it on dev after track I's migration (20261225120000). One transaction, no earlier migration edited.
--
-- What it does (each part below says which latest body it started from):
--   1. group_command      the duplicate stream_label update (A4-06) is removed. lock_timeout 3s kept.
--   2. can_view_media     the offering_id (student submission) branch is removed (left over from track C).
--   3. check_lms_integrity the media_assets/offering_id (student submission) branch is removed (same).
--   4. worker_retention   step 5 deletes student_admin_commands (A3-12) and student_admin_refusals (A3-09) rows older than a day. lock_timeout 3s kept.
--   5. lms_trusted_identity the lms-submissions bucket is no longer named by the policy (left over from track C).
--   6. drops: public/private homework_inbox (A5-11) and public/private create_organization (A1-08).
-- Not here: the empty lms-submissions bucket (the owner deletes it in Storage after the apply; SQL cannot), media_assets.offering_id (the column stays), the table
-- write grants of A2a-12 (lesson_progress and media_assets have had no write grant for authenticated since 20261124120000, so there is nothing to revoke).
-- Kept on purpose (A3-12): the accept/enroll arms and personal invite links of student_administration, the enrollment statuses invited/completed/cancelled and the run's
-- capacity and date columns: they sit inside student_administration, whose body, md5 pins and listing reads track F built on; see docs/ai/fixes/TRACK-14-cleanup.md.

begin;

-- 1. group_command (latest body: 20261220120000 time_limits_fanout, with its lock_timeout kept in the header). The first of the two identical stream_label/stream_icon
--    updates sat inside the add/remove/transfer branch, where p_action can never be create or edit: it never ran. The second, after the branches, is the one that runs.
CREATE OR REPLACE FUNCTION private.group_command(p_group uuid, p_action text, p_version integer, p_data jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
 SET lock_timeout TO '3s'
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
end$function$
;

-- 2. can_view_media (latest body: 20261018091735 lesson_covers). The offering_id branch served student submissions, which track C (20261217120000) closed: no function writes
--    media_assets.offering_id and no row has it set. The column stays.
CREATE OR REPLACE FUNCTION private.can_view_media(asset_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
 select exists(select 1 from public.media_assets a where a.id=$1 and
 (a.uploaded_by=(select private.current_app_user_id()) and private.is_active_user() or private.has_org_role(a.organization_id,array['owner','admin'])
 or exists(select 1 from public.lesson_blocks b where b.media_asset_id=a.id and private.can_view_lesson(b.lesson_id))
 or exists(select 1 from public.lesson_segments s where (s.video_asset_id=a.id or s.thumbnail_asset_id=a.id) and private.can_view_segment(s.id))
 or exists(select 1 from public.lessons l where l.cover_asset_id=a.id and private.can_view_lesson(l.id))
 or exists(select 1 from public.lesson_resources r where r.media_asset_id=a.id and private.can_view_segment(r.segment_id))))
$function$
;

-- 3. check_lms_integrity (latest body: 20261217120000 legacy_exams_drop). The media_assets/offering_id branch checked a student submission's organization; same reason as 2.
CREATE OR REPLACE FUNCTION private.check_lms_integrity()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare course uuid; org uuid; other_course uuid; linked_org uuid; row_data jsonb;
begin
 row_data:=to_jsonb(new);
 if tg_table_name='course_staff' then
   select c.organization_id into org from public.courses c where c.id=(row_data->>'course_id')::uuid;
   if not exists(select 1 from public.organization_memberships m where m.organization_id=org and m.user_id=(row_data->>'user_id')::uuid and m.status='active'
     and ((row_data->>'role')::text in ('assistant','editor') or m.role in ('owner','admin','teacher'))) then
     raise exception 'Course staff must be active staff of its organization' using errcode='23514';
   end if;
 elsif tg_table_name='offering_staff' then
   select c.organization_id into org from public.course_offerings o join public.courses c on c.id=o.course_id where o.id=(row_data->>'offering_id')::uuid;
   if not exists(select 1 from public.organization_memberships m where m.organization_id=org and m.user_id=(row_data->>'user_id')::uuid and m.status='active'
     and ((row_data->>'role')::text='teaching_assistant' or m.role in ('owner','admin','teacher'))) then
     raise exception 'Offering staff must be active staff of its organization' using errcode='23514';
   end if;
 elsif tg_table_name='course_offerings' then
   if not exists(select 1 from pg_catalog.pg_timezone_names z where z.name=(row_data->>'timezone')::text) then raise exception 'Unknown timezone' using errcode='23514'; end if;
 elsif tg_table_name='lesson_progress' then
   select o.course_id into course from public.course_offerings o where o.id=(row_data->>'offering_id')::uuid;
   select m.course_id into other_course from public.lessons l join public.course_modules m on m.id=l.module_id where l.id=(row_data->>'lesson_id')::uuid;
   if course is distinct from other_course then raise exception 'Lesson is outside the enrolled offering course' using errcode='23514'; end if;
 elsif tg_table_name='lesson_blocks' and (row_data->>'media_asset_id')::uuid is not null then
   select c.organization_id into org from public.lessons l join public.course_modules m on m.id=l.module_id join public.courses c on c.id=m.course_id where l.id=(row_data->>'lesson_id')::uuid;
   select a.organization_id into linked_org from public.media_assets a where a.id=(row_data->>'media_asset_id')::uuid and a.bucket='lms-course-media';
   if org is distinct from linked_org then raise exception 'Lesson media must belong to its organization' using errcode='23514'; end if;
 end if;
 return new;
end $function$
;

-- 4. worker_retention (latest body: 20261222120000 worker_retention, lock_timeout kept in the header): step 5 prunes the two student-administration tables.
CREATE OR REPLACE FUNCTION private.worker_retention(p_force boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
 SET lock_timeout TO '3s'
AS $function$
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
 -- 5. student-administration rows older than a day (audit A3-12, A3-09): the command rows (a write's idempotency record) and the refusal rows (the rate limit of refused
 -- calls). Both limits read the last hour only. These two deletes are not added to the worker's four counts, so its answer keeps its shape.
 loop
  if clock_timestamp()>started+interval '8 seconds' then hit:=true;exit;end if;
  delete from private.student_admin_commands x where (x.actor_id,x.request_id) in (select q.actor_id,q.request_id from private.student_admin_commands q where q.created_at<clock_timestamp()-interval '1 day' limit lim);
  get diagnostics n=row_count;
  exit when n<lim;
 end loop;
 loop
  if clock_timestamp()>started+interval '8 seconds' then hit:=true;exit;end if;
  delete from private.student_admin_refusals x where x.id in (select q.id from private.student_admin_refusals q where q.created_at<clock_timestamp()-interval '1 day' limit lim);
  get diagnostics n=row_count;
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
end $function$
;

-- 5. lms_trusted_identity: the lms-submissions bucket is no longer named (it is empty and nothing may upload to or read it). The policy is recreated for lms-course-media only.
--    The bucket itself is deleted by the owner in Storage after this migration is applied (SQL cannot delete a bucket).
drop policy lms_trusted_identity on storage.objects;
create policy lms_trusted_identity on storage.objects as restrictive to authenticated
 using (bucket_id <> 'lms-course-media' or (select private.current_app_user_id()) is not null)
 with check (bucket_id <> 'lms-course-media' or (select private.current_app_user_id()) is not null);

-- 6. Dead functions (no caller in the app, no other function calls them; their grants went with them). Wrapper first, then the definer. No CASCADE: a hidden dependent
--    makes this migration fail instead of dropping something.
--    homework_inbox: the old teacher inbox (A5-11). create_organization: closed to every browser role since 20261011184623 and dead since the manual route was removed (A1-08).
drop function public.homework_inbox(uuid,uuid,text,integer);
drop function private.homework_inbox(uuid,uuid,text,integer);
drop function public.create_organization(text,text);
drop function private.create_organization(text,text);

commit;
