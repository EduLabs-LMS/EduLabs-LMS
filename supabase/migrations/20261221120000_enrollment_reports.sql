-- Fix track 7: enrollment and report rules (A3-03, A3-04, A3-08, A3-09, A3-10, A3-11, A8-01, A8-03, A8-05, A8-06; FIX_LIST group 7).
-- DRAFT: not applied anywhere; the owner's chat reviews it and applies it on dev. Applied after 20261220120000_time_limits_fanout.sql; no earlier migration is edited.
-- The write-up is docs/ai/fixes/TRACK-07-enrollment-reports.md (what each finding does, the md5 of every changed function, the proof tables, the checks for dev).
--
-- 1. Active periods (A3-04, A8-01, A8-05). private.enrollment_periods holds one row per stretch in which an enrollment counted (status active or completed): it opens when
--    the enrollment is made or comes back, it closes when the student is suspended or removed (or when an expired access is renewed). enrolled_at stays the first enrollment date:
--    student_administration no longer moves it on a reactivation. private.enrollment_periods_track keeps the table (after insert, and after an update of status, expires_at or
--    enrolled_at; it needs no lock). It also notes the Group the student left, so a reactivation can bring them back. The reports read the periods instead of enrolled_at.
--    The existing enrollments are given their periods from the audit rows of earlier suspensions and reactivations (the first enrollment date is read from the audit row of the
--    first reactivation, which kept the date that was overwritten).
-- 2. Reports (A8-01, A8-03, A8-05, A8-06). A session, a homework and an exam count for a student only inside one of their active periods; a homework counts everyone it was given
--    to (open and not handed in is "not yet"); the Group payload carries each student's status (active, suspended, removed); the student page opens for a removed student; the
--    Students screen's "Missed N sessions" carries the Groups the misses belong to. report_moved_out (track M) is not touched and keeps its place in report_group and report_groups.
-- 3. student_administration (A3-03, A3-04, A3-08, A3-09, A3-10, A3-11): a rejected student's new request goes back to pending and a rejected request can be approved; a reactivation
--    keeps enrolled_at and brings the student back to their former Group when it is active and has room, and says which; the roster pages by (name, id) and a `student` read finds
--    one student by id; the right to manage and the cheap refusals are decided before the first lock (and again under the locks), and the app's refused calls count toward the
--    hourly limit; a link is refused unless the course is published and its secret is made here; `mine` no longer returns the reason.
-- 4. A3-11 also closes the table: the student's own row of enrollment_requests no longer shows reason and reviewed_by (a column grant).
-- The lock_timeout of private.student_administration (track 6) is set again after its create or replace.
begin;

-- ---------------------------------------------------------------------------------------------------------------------------------
-- 1. The periods
-- ---------------------------------------------------------------------------------------------------------------------------------
create table private.enrollment_periods (
 id uuid primary key default gen_random_uuid(),
 enrollment_id uuid not null references public.enrollments(id) on delete cascade,
 starts_at timestamptz not null,
 ends_at timestamptz,
 left_group_id uuid,
 created_at timestamptz not null default clock_timestamp(),
 check(ends_at is null or ends_at>=starts_at)
);
create unique index enrollment_periods_one_open on private.enrollment_periods(enrollment_id) where ends_at is null;
create index enrollment_periods_lookup on private.enrollment_periods(enrollment_id,starts_at);
alter table private.enrollment_periods enable row level security;
revoke all on private.enrollment_periods from public,anon,authenticated,service_role;
comment on table private.enrollment_periods is 'Each stretch in which an enrollment counted (status active or completed). The reports count an item only inside one. Kept by private.enrollment_periods_track.';

create function private.enrollment_periods_track() returns trigger language plpgsql security definer set search_path='' as $$
declare counting_old boolean; counting_new boolean:=new.status in ('active','completed'); first_start timestamptz; open_period private.enrollment_periods; fg uuid;
begin
 if tg_op='INSERT' then
  if counting_new then insert into private.enrollment_periods(enrollment_id,starts_at) values(new.id,coalesce(new.enrolled_at,'-infinity'::timestamptz)); end if;
  return new;
 end if;
 counting_old:=old.status in ('active','completed');
 select * into open_period from private.enrollment_periods where enrollment_id=new.id and ends_at is null;
 if counting_old and not counting_new then
  -- Suspended or removed: the period ends now (or when the access had already run out). The Group the student is in at this moment is kept for a reactivation. A membership that
  -- the Group trigger ended in this very statement still counts; one that a teacher ended earlier does not.
  select m.group_id into fg from public.group_memberships m where m.enrollment_id=new.id and (m.ends_at is null or m.ends_at>=statement_timestamp()) order by (m.ends_at is null) desc,m.ends_at desc limit 1;
  update private.enrollment_periods set ends_at=greatest(starts_at,least(clock_timestamp(),coalesce(old.expires_at,'infinity'::timestamptz))),left_group_id=fg where id=open_period.id;
 elsif counting_new and not counting_old then
  select min(starts_at) into first_start from private.enrollment_periods where enrollment_id=new.id;
  insert into private.enrollment_periods(enrollment_id,starts_at) values(new.id,case when first_start is null then coalesce(new.enrolled_at,'-infinity'::timestamptz) else clock_timestamp() end);
 elsif counting_new and counting_old then
  if new.expires_at is distinct from old.expires_at and old.expires_at is not null and old.expires_at<=clock_timestamp() then
   -- An access that had run out is renewed: the period ended when it ran out, a new one starts now (unless the new end is already past).
   update private.enrollment_periods set ends_at=greatest(starts_at,old.expires_at) where id=open_period.id;
   if new.expires_at is null or new.expires_at>clock_timestamp() then insert into private.enrollment_periods(enrollment_id,starts_at) values(new.id,clock_timestamp()); end if;
  elsif new.enrolled_at is distinct from old.enrolled_at then
   -- The first enrollment date was corrected (a data repair): the first period follows it.
   update private.enrollment_periods set starts_at=coalesce(new.enrolled_at,'-infinity'::timestamptz),ends_at=case when ends_at is null then null else greatest(ends_at,coalesce(new.enrolled_at,'-infinity'::timestamptz)) end
   where id=(select id from private.enrollment_periods where enrollment_id=new.id order by starts_at limit 1);
  end if;
 end if;
 return new;
end$$;
alter function private.enrollment_periods_track() owner to postgres;
revoke all on function private.enrollment_periods_track() from public,anon,authenticated,service_role;
-- The name sorts before group_enrollment_interval, so the student's open membership is still open when the period closes (the statement_timestamp test above works either way).
create trigger enrollment_periods_track after insert or update of status,expires_at,enrolled_at on public.enrollments for each row execute function private.enrollment_periods_track();

-- The periods of the enrollments that exist. For each enrollment: it started at its first enrollment date (the oldest enrolled_at kept by a reactivation's audit row, else enrolled_at,
-- else it always counted); each suspension in the audit closes the period, each reactivation opens one; an enrollment that is not counting now is closed at its last change.
do $$
declare e record; ev record; cur_start timestamptz; is_open boolean; last_end timestamptz; first_enrolled timestamptz; fg uuid;
begin
 for e in select * from public.enrollments where status in ('active','completed','suspended','cancelled') order by id loop
  select min((a.before_data->>'enrolled_at')::timestamptz) into first_enrolled from private.student_admin_audit a where a.offering_id=e.offering_id and a.subject_id=e.user_id and a.action='reactivate' and a.before_data?'enrolled_at';
  cur_start:=coalesce(least(e.enrolled_at,first_enrolled),first_enrolled,'-infinity'::timestamptz); is_open:=true; last_end:=null;
  for ev in select a.action,a.created_at from private.student_admin_audit a where a.offering_id=e.offering_id and a.subject_id=e.user_id and a.action in ('suspend','reactivate') order by a.created_at,a.id loop
   if ev.action='suspend' and is_open then
    insert into private.enrollment_periods(enrollment_id,starts_at,ends_at) values(e.id,cur_start,greatest(cur_start,ev.created_at)); last_end:=greatest(cur_start,ev.created_at); is_open:=false;
   elsif ev.action='reactivate' and not is_open then cur_start:=greatest(ev.created_at,coalesce(last_end,ev.created_at)); is_open:=true; end if;
  end loop;
  if is_open and e.status in ('active','completed') then insert into private.enrollment_periods(enrollment_id,starts_at) values(e.id,cur_start);
  elsif is_open then insert into private.enrollment_periods(enrollment_id,starts_at,ends_at) values(e.id,cur_start,greatest(cur_start,e.updated_at)); last_end:=greatest(cur_start,e.updated_at);
  elsif e.status in ('active','completed') then insert into private.enrollment_periods(enrollment_id,starts_at) values(e.id,greatest(last_end,e.updated_at)); end if;
  -- A student who is suspended now can come back to the Group the suspension ended.
  if e.status='suspended' and last_end is not null then
   select m.group_id into fg from public.group_memberships m where m.enrollment_id=e.id and m.ends_at is not null and m.ends_at>=last_end-interval '1 minute' order by m.ends_at desc limit 1;
   update private.enrollment_periods set left_group_id=fg where enrollment_id=e.id and ends_at=last_end;
  end if;
 end loop;
end $$;

-- ---------------------------------------------------------------------------------------------------------------------------------
-- 2. Join requests and refusals (A3-03, A3-09, A3-11)
-- ---------------------------------------------------------------------------------------------------------------------------------
-- When the student last asked (null: when the row was made). A rejected student who asks again sets it; the hourly limit counts it.
alter table public.enrollment_requests add column asked_at timestamptz;
-- A3-11: the student's own row no longer shows the reason a teacher typed or who reviewed it. Staff read both through student_administration('requests').
revoke select on public.enrollment_requests from authenticated;
grant select(id,offering_id,user_id,status,version,created_at,updated_at,asked_at) on public.enrollment_requests to authenticated;

-- Calls the app asked to be answered as a refusal (A3-09): one row each, counted with the answered commands by the hourly limit.
create table private.student_admin_refusals (
 id bigint generated always as identity primary key,
 actor_id uuid not null,
 created_at timestamptz not null default clock_timestamp()
);
create index student_admin_refusals_recent_idx on private.student_admin_refusals(actor_id,created_at);
alter table private.student_admin_refusals enable row level security;
revoke all on private.student_admin_refusals from public,anon,authenticated,service_role;

-- ---------------------------------------------------------------------------------------------------------------------------------
-- 3. student_administration. Starts from 20261218120000_run_locks.sql (track 5, D1; its lock_timeout is set again below).
-- ---------------------------------------------------------------------------------------------------------------------------------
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
 grp_row public.study_groups; former uuid; grp jsonb; refusal text; refusal_code text; after_id uuid; after_name text;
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
 elsif p_action='mine' then return jsonb_build_object('profileId',u,'rows',coalesce((select jsonb_agg(to_jsonb(x)) from(select r.id,r.status,r.version,r.created_at,o.name offering_name,g.name organization_name from public.enrollment_requests r join public.course_offerings o on o.id=r.offering_id join public.courses c on c.id=o.course_id join public.organizations g on g.id=c.organization_id where r.user_id=u order by r.created_at desc,r.id limit 25 offset page*25)x),'[]'));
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
  -- A3-08: keyset paging. afterName and afterId are the last row of the page before (name, then id), so a page costs the same at the 1,000th student as at the first.
  if (p_data?'afterId') is distinct from (p_data?'afterName') or length(coalesce(p_data->>'afterName',''))>400 or (p_data?'afterId' and page<>0) then raise exception 'Invalid input' using errcode='23514';end if;
  if p_data?'afterId' then after_id:=(p_data->>'afterId')::uuid; after_name:=coalesce(p_data->>'afterName',''); end if;
  return jsonb_build_object('manage',private.can_manage_offering(f.id),'page',page,'rows',coalesce((select jsonb_agg(to_jsonb(x)) from(
   select e.id,e.user_id,p.display_name,e.status,e.expires_at,e.enrolled_at,coalesce(v.version,0) version,
    (e.status='active' and p.status='active' and (e.enrolled_at is null or e.enrolled_at<=clock_timestamp()) and (e.expires_at is null or e.expires_at>clock_timestamp()) and f.status='active' and course_row.status='published') eligible
   from public.enrollments e join public.profiles p on p.id=e.user_id left join private.enrollment_admin_versions v on v.enrollment_id=e.id
   where e.offering_id=f.id and (search='' or position(lower(search) in lower(coalesce(p.display_name,'')))>0)
   and (filter='all' or filter=e.status and (filter<>'active' or e.expires_at is null or e.expires_at>clock_timestamp()) or filter='expired' and e.expires_at<=clock_timestamp())
   and (after_id is null or (coalesce(p.display_name,''),e.id)>(after_name,after_id))
   order by coalesce(p.display_name,''),e.id limit 25 offset page*25)x),'[]'));
 elsif p_action='student' then
  -- A3-08: one student of this run by id: the roster row, or null when the person has no enrollment here.
  return jsonb_build_object('manage',private.can_manage_offering(f.id),'row',(select to_jsonb(x) from(
   select e.id,e.user_id,p.display_name,e.status,e.expires_at,e.enrolled_at,coalesce(v.version,0) version,
    (e.status='active' and p.status='active' and (e.enrolled_at is null or e.enrolled_at<=clock_timestamp()) and (e.expires_at is null or e.expires_at>clock_timestamp()) and f.status='active' and course_row.status='published') eligible
   from public.enrollments e join public.profiles p on p.id=e.user_id left join private.enrollment_admin_versions v on v.enrollment_id=e.id
   where e.offering_id=f.id and e.user_id=p_subject)x));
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
 fingerprint:=encode(sha256(convert_to(jsonb_build_array(p_action,p_offering,p_subject,p_version,p_data)::text,'UTF8')),'hex');
 -- A3-09: what needs no lock is decided before the first lock: a command that was already answered, the rate limit and the cheap refusals (the right to
 -- manage, the kind of link, an existing enrollment, a course that is not published). Every one of them is decided again under the locks below.
 -- An answered command returns first, so a replay still gets its answer when the situation has since changed.
 select * into saved from private.student_admin_commands where actor_id=u and request_id=p_request;
 if found then if fingerprint<>saved.fingerprint then raise exception 'Request ID reused' using errcode='23514';end if;return saved.result;end if;
 if (select count(*) from private.student_admin_commands where actor_id=u and created_at>clock_timestamp()-interval '1 hour')+(select count(*) from private.student_admin_refusals where actor_id=u and created_at>clock_timestamp()-interval '1 hour')>=(case when private.can_manage_offering(f.id) then 2000 else 100 end) then raise exception 'Command rate limit' using errcode='PT429';end if;
 if p_action not in ('request','accept') and not private.can_manage_offering(f.id) then refusal_code:='42501';refusal:='Instructor required';
 elsif p_action not in ('link','revoke-link','request','approve','reject','accept','enroll','suspend','reactivate') then refusal_code:='23514';refusal:='Unknown action';
 elsif p_action='link' and (p_data?'token' or p_data->>'kind' not in ('request','invite')) then refusal_code:='23514';refusal:='Invalid link';
 elsif p_action='link' and course_row.status<>'published' then refusal_code:='23514';refusal:='Course must be published';
 elsif p_action='request' and link.kind<>'request' then refusal_code:='23514';refusal:='Wrong link type';
 elsif p_action='request' and (f.status<>'active' or course_row.status<>'published' or not exists(select 1 from public.organizations where id=course_row.organization_id and status='active') or (f.enrollment_opens_at is not null and f.enrollment_opens_at>clock_timestamp()) or (f.enrollment_closes_at is not null and f.enrollment_closes_at<=clock_timestamp()) or (f.ends_at is not null and f.ends_at<=clock_timestamp())) then refusal_code:='42501';refusal:='Enrollment unavailable';
 elsif p_action='request' and exists(select 1 from public.enrollments where offering_id=f.id and user_id=u) then refusal_code:='23514';refusal:='Contact teacher about existing enrollment';
 elsif p_action='accept' and link.kind<>'invite' then refusal_code:='23514';refusal:='Wrong link type';
 end if;
 if refusal_code is not null then
  -- The app asks for a refusal as an answer ("softRefusal"), because a raised error rolls back the row that would count it: the refused call is written
  -- to private.student_admin_refusals and counts toward the same hourly limit as an answered command. A direct call still gets the error, as before.
  if p_data->'softRefusal'='true'::jsonb then
   insert into private.student_admin_refusals(actor_id) values(u);
   return jsonb_build_object('refused',true,'code',refusal_code,'message',refusal);
  end if;
  raise exception using errcode=refusal_code,message=refusal;
 end if;
 perform pg_advisory_xact_lock(hashtextextended('student-admin:'||u,0));
 select * into saved from private.student_admin_commands where actor_id=u and request_id=p_request;
 if found then if fingerprint<>saved.fingerprint then raise exception 'Request ID reused' using errcode='23514';end if;return saved.result;end if;
 if (select count(*) from private.student_admin_commands where actor_id=u and created_at>clock_timestamp()-interval '1 hour')+(select count(*) from private.student_admin_refusals where actor_id=u and created_at>clock_timestamp()-interval '1 hour')>=(case when private.can_manage_offering(f.id) then 2000 else 100 end) then raise exception 'Command rate limit' using errcode='PT429';end if;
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
  if p_data?'token' or p_data->>'kind' not in ('request','invite') then raise exception 'Invalid link' using errcode='23514';end if;
  if course_row.status<>'published' then raise exception 'Course must be published' using errcode='23514';end if;
  -- A3-10: the secret is made here and returned once: 32 random bytes (two gen_random_uuid values) as 43 URL-safe characters. Only its hash is stored, and the
  -- saved answer and the audit row never hold it.
  token:=translate(rtrim(encode(uuid_send(gen_random_uuid())||uuid_send(gen_random_uuid()),'base64'),'='),'+/','-_');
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
  select * into req from public.enrollment_requests where offering_id=f.id and user_id=u;
  -- A3-03: a new request and a rejected student asking again are the same kind of request for the hourly limit (10).
  if (req.id is null or req.status='rejected') and (select count(*) from public.enrollment_requests where user_id=u and coalesce(asked_at,created_at)>clock_timestamp()-interval '1 hour')>=10 then raise exception 'Request rate limit' using errcode='PT429';end if;
  if req.id is null then
   insert into public.enrollment_requests(offering_id,user_id) values(f.id,u) on conflict(offering_id,user_id) do nothing;
  elsif req.status='rejected' then
   -- The same link asks again: the request goes back to pending (the rejection and its reason stay in the audit row).
   previous:=to_jsonb(req);
   update public.enrollment_requests set status='pending',version=version+1,reason='',reviewed_by=null,reviewed_at=null,asked_at=clock_timestamp() where id=req.id and status='rejected';
  end if;
  select * into req from public.enrollment_requests where offering_id=f.id and user_id=u;
  result:=jsonb_build_object('id',req.id,'status',req.status,'version',req.version);
 elsif p_action in ('approve','reject','accept','enroll') then
  if p_action in ('approve','reject') then
   select * into req from public.enrollment_requests where offering_id=f.id and user_id=target for update;
   if req.id is null then raise exception 'Request unavailable' using errcode='42501';end if;
   if p_version is distinct from req.version then raise exception 'Stale request' using errcode='PT409';end if;
   -- A3-03: a rejected request can still be approved; only a pending one can be rejected.
   if req.status<>'pending' and not (p_action='approve' and req.status='rejected') then raise exception 'Request already decided' using errcode='PT409';end if;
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
  -- A3-04: enrolled_at stays the first enrollment date; the active periods are kept by private.enrollment_periods_track.
  update public.enrollments set status=case when p_action='suspend' then 'suspended' else 'active' end,
   expires_at=case when p_action='reactivate' then expires else expires_at end where id=enrollment_row.id returning * into enrollment_row;
  result:=jsonb_build_object('id',enrollment_row.id,'status',enrollment_row.status,'version',(select version from private.enrollment_admin_versions where enrollment_id=enrollment_row.id));
  if p_action='reactivate' then
   -- Back to the Group the student was in when they were suspended, if it is still active and has room (the run is locked, so the room cannot change).
   select ep.left_group_id into former from private.enrollment_periods ep where ep.enrollment_id=enrollment_row.id and ep.ends_at is not null order by ep.ends_at desc,ep.starts_at desc limit 1;
   if former is null then grp:=jsonb_build_object('status','none');
   else
    select * into grp_row from public.study_groups where id=former and offering_id=f.id for no key update;
    if grp_row.id is null then grp:=jsonb_build_object('status','none');
    elsif grp_row.status<>'active' then grp:=jsonb_build_object('status','archived','groupId',grp_row.id,'groupName',grp_row.name);
    elsif grp_row.capacity is not null and grp_row.capacity<=(select count(*) from public.group_memberships m where m.group_id=grp_row.id and m.ends_at is null) then grp:=jsonb_build_object('status','full','groupId',grp_row.id,'groupName',grp_row.name);
    elsif exists(select 1 from public.group_memberships m where m.offering_id=f.id and m.user_id=target and m.ends_at is null) then grp:=jsonb_build_object('status','none');
    else
     insert into public.group_memberships(group_id,offering_id,user_id,enrollment_id,enrollment_expires_at,created_by) values(grp_row.id,f.id,target,enrollment_row.id,enrollment_row.expires_at,u);
     update public.study_groups set version=version+1,updated_at=clock_timestamp() where id=grp_row.id;
     insert into private.group_audit(group_id,actor_id,action,after_data) values(grp_row.id,u,'reactivate_return',jsonb_build_object('userId',target));
     grp:=jsonb_build_object('status','returned','groupId',grp_row.id,'groupName',grp_row.name);
    end if;
   end if;
   result:=result||jsonb_build_object('group',grp);
  end if;
 else raise exception 'Unknown action' using errcode='23514';end if;
 insert into private.student_admin_audit(offering_id,actor_id,subject_id,action,before_data,after_data) values(f.id,u,target,p_action,previous,result);
 insert into private.student_admin_commands(actor_id,request_id,fingerprint,result) values(u,p_request,fingerprint,result);
 return case when p_action='link' then result||jsonb_build_object('token',token) else result end;
end$function$;

-- The reports. Each function starts from its latest definition: report_sessions and report_stats from 20261128130000_reports_scope.sql, report_homework and report_exams from
-- 20261128140000_full_time_rule.sql, report_group and report_groups from 20261214120000_student_move.sql (report_moved_out is called exactly as there), report_attention and
-- report_student from 20261128130000_reports_scope.sql. The three-argument wrappers, report_facts, report_course, report_reasons and the public wrappers are not touched.
create or replace function private.report_sessions(p_offerings uuid[],p_lo timestamptz,p_hi timestamptz,p_groups uuid[],p_user uuid,p_active_only boolean)
returns table(kind text,offering_id uuid,group_id uuid,user_id uuid,item_id uuid,title text,ref_at timestamptz,state text,score numeric,maxv numeric,detail text,lesson_id uuid)
language plpgsql stable security definer set search_path='' set plan_cache_mode='force_custom_plan' as $$
#variable_conflict use_column
begin
 return query select x.kind::text,x.offering_id::uuid,x.group_id::uuid,x.user_id::uuid,x.item_id::uuid,x.title::text,x.ref_at::timestamptz,x.state::text,x.score::numeric,x.maxv::numeric,x.detail::text,x.lesson_id::uuid from (
 select 'session'::text,g.offering_id,s.group_id,a.user_id,s.id,s.title,s.starts_at,case when a.status='attended' then 'present' else 'absent' end,
  null::numeric,null::numeric,null::text,null::uuid
 from public.group_sessions s join public.study_groups g on g.id=s.group_id join public.session_attendance a on a.session_id=s.id and a.status in ('attended','absent')
 where g.offering_id=any(p_offerings) and s.attendance_state='finalized' and not s.cancelled and s.ends_at<=clock_timestamp()
  and s.starts_at>=p_lo and s.starts_at<p_hi
  and (p_groups is null or s.group_id=any(p_groups)) and (p_user is null or a.user_id=p_user)
  and (p_active_only is not true or exists(select 1 from public.enrollments e where e.offering_id=g.offering_id and e.user_id=a.user_id and e.status='active'))
  -- A8-05: a session counts only inside one of the student's active periods (before they were suspended or removed, after they came back). A session before the
  -- first period (or of a person with no enrollment) is left as it was: only attendance rows that already exist can make it count.
  and not exists(select 1 from public.enrollments e where e.offering_id=g.offering_id and e.user_id=a.user_id and exists(select 1 from private.enrollment_periods ep0 where ep0.enrollment_id=e.id and ep0.starts_at<=s.starts_at)
   and not (exists(select 1 from private.enrollment_periods ep where ep.enrollment_id=e.id and ep.starts_at<=s.starts_at and s.starts_at<coalesce(ep.ends_at,e.expires_at,'infinity'::timestamptz))))
 ) x(kind,offering_id,group_id,user_id,item_id,title,ref_at,state,score,maxv,detail,lesson_id);
end $$;

-- report_homework (scoped): a draft started before the deadline and still inside its grace is open, not missing (A8-08); a student counts only inside their active periods (A8-05).
CREATE OR REPLACE FUNCTION private.report_homework(p_offerings uuid[], p_lo timestamp with time zone, p_hi timestamp with time zone, p_groups uuid[], p_user uuid, p_active_only boolean)
 RETURNS TABLE(kind text, offering_id uuid, group_id uuid, user_id uuid, item_id uuid, title text, ref_at timestamp with time zone, state text, score numeric, maxv numeric, detail text, lesson_id uuid)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
 SET plan_cache_mode TO 'force_custom_plan'
AS $function$
#variable_conflict use_column
begin
 return query select x.kind::text,x.offering_id::uuid,x.group_id::uuid,x.user_id::uuid,x.item_id::uuid,x.title::text,x.ref_at::timestamptz,x.state::text,x.score::numeric,x.maxv::numeric,x.detail::text,x.lesson_id::uuid from (
 with who as materialized (select gm.user_id from public.group_memberships gm where gm.group_id=any(p_groups)),
  hw as materialized (
   select x.* from (select distinct on (a.family_id) a.id,a.family_id,a.offering_id,a.title,a.lesson_id,a.deadline_at,coalesce(a.deadline_at,a.created_at) ref
     from public.homework_assignments a join public.lessons l on l.id=a.lesson_id and l.status='published' join public.courses c on c.id=a.course_id and c.status='published'
      left join public.lesson_segments sg on sg.id=a.segment_id
      where a.offering_id=any(p_offerings) and a.status='published' and (a.segment_id is null or sg.status='published') order by a.family_id,a.version desc) x
   where x.ref>=p_lo and x.ref<p_hi),
  -- tot (the homework's points) is worked out once per homework version here, not once per hand-in: the same expression.
  fam as materialized (select a.id,a.family_id,a.mode,a.file_points,a.uses_marks,
    case when a.mode='PLATFORM_QUESTIONS' then (select coalesce(sum(q.points),0) from public.homework_questions q where q.assignment_id=a.id) else a.file_points end tot
   from public.homework_assignments a where a.family_id in (select family_id from hw)),
  subs as materialized (
   select distinct on (f.family_id,s.user_id) f.family_id,s.user_id,s.id sub_id,f.uses_marks,c.released_at,c.score,
    f.tot
   from fam f join public.homework_submissions s on s.assignment_id=f.id and s.status='submitted'
    and (p_user is null or s.user_id=p_user) and (p_groups is null or s.user_id in (select w0.user_id from who w0))
   left join private.homework_corrections c on c.submission_id=s.id
   order by f.family_id,s.user_id,s.submitted_at desc,s.id),
  stu as materialized (
   select h.id hw_id,h.family_id,h.offering_id,h.title,h.lesson_id,h.deadline_at,h.ref,e.user_id,
    (select m.group_id from public.group_memberships m where m.offering_id=h.offering_id and m.user_id=e.user_id and m.starts_at<=h.ref and (m.ends_at is null or m.ends_at>h.ref) order by m.starts_at desc limit 1) gid
   -- A8-05 / A8-01: a student is given a homework when its date lies inside one of their active periods (the first enrollment date is kept across a suspension).
   from hw h join public.enrollments e on e.offering_id=h.offering_id and exists(select 1 from private.enrollment_periods ep where ep.enrollment_id=e.id and ep.starts_at<=h.ref and h.ref<coalesce(ep.ends_at,e.expires_at,'infinity'::timestamptz))
   where (p_user is null or e.user_id=p_user) and (p_groups is null or e.user_id in (select w0.user_id from who w0)) and (p_active_only is not true or e.status='active'))
 select 'homework'::text,st.offering_id,st.gid,st.user_id,st.hw_id,st.title,st.ref,
  case when sb.sub_id is not null then 'done' when st.deadline_at is not null and st.deadline_at<=clock_timestamp()
   and not (clock_timestamp()<=st.deadline_at+private.homework_grace() and exists(select 1 from public.homework_submissions d join fam df on df.id=d.assignment_id
    where df.family_id=st.family_id and d.user_id=st.user_id and d.status='draft' and d.created_at<=st.deadline_at)) then 'missing' else 'open' end,
  case when sb.released_at is not null and sb.uses_marks and sb.score is not null then sb.score end,
  case when sb.released_at is not null and sb.uses_marks and sb.score is not null then sb.tot end,
  case when sb.released_at is not null then 'released' when sb.sub_id is not null then 'waiting' end,
  st.lesson_id
 from stu st left join subs sb on sb.family_id=st.family_id and sb.user_id=st.user_id
 where p_groups is null or st.gid=any(p_groups)
 ) x(kind,offering_id,group_id,user_id,item_id,title,ref_at,state,score,maxv,detail,lesson_id);
end $function$;

-- report_exams (scoped): the enrollment rules are the active periods (A8-05); everything else is the 20261128140000 body (a mark is shown exactly when private.exam_released says so, A8-07).
CREATE OR REPLACE FUNCTION private.report_exams(p_offerings uuid[], p_lo timestamp with time zone, p_hi timestamp with time zone, p_groups uuid[], p_user uuid, p_active_only boolean)
 RETURNS TABLE(kind text, offering_id uuid, group_id uuid, user_id uuid, item_id uuid, title text, ref_at timestamp with time zone, state text, score numeric, maxv numeric, detail text, lesson_id uuid)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
 SET plan_cache_mode TO 'force_custom_plan'
AS $function$
#variable_conflict use_column
begin
 return query select x.kind::text,x.offering_id::uuid,x.group_id::uuid,x.user_id::uuid,x.item_id::uuid,x.title::text,x.ref_at::timestamptz,x.state::text,x.score::numeric,x.maxv::numeric,x.detail::text,x.lesson_id::uuid from (
 with who as materialized (select gm.user_id from public.group_memberships gm where gm.group_id=any(p_groups)
   union select a.user_id from private.exam_attempts a where a.window_group_id=any(p_groups)),
  ex as materialized (
   select e.id,e.kind,e.timing,e.offering_id,e.title,e.auto_release,e.opens_at,e.closes_at,e.held_on,e.published_at
   from private.exams e where e.offering_id=any(p_offerings) and e.status in ('published','archived') and e.published_at is not null),
  win as materialized (
   select x.id exam_id,w.group_id wgid,w.closes_at ref from ex x cross join lateral private.exam_windows(x.id) w where x.kind='online' and x.timing='per_group' and w.state='ok'
   union all select x.id,null::uuid,x.closes_at from ex x where x.kind='online' and x.timing='same_time' and x.closes_at is not null
   union all select x.id,null::uuid,coalesce(x.held_on::timestamp at time zone 'Africa/Cairo',x.published_at) from ex x where x.kind='paper'),
  w2 as materialized (select w.exam_id,w.wgid,w.ref,x.kind,x.offering_id from win w join ex x on x.id=w.exam_id where w.ref>=p_lo and w.ref<p_hi),
  lastw as materialized (select w.exam_id,max(w.ref) ref from win w group by w.exam_id),
  res as materialized (
   select r.id rid,r.exam_id,r.user_id,r.status,r.score,r.max_score,r.absent,r.released_at,a.window_group_id wg
   from private.exam_results r left join private.exam_attempts a on a.id=r.final_attempt_id where r.exam_id in (select w3.exam_id from w2 w3 union select l3.exam_id from lastw l3 where l3.ref>=p_lo and l3.ref<p_hi)
    and (p_user is null or r.user_id=p_user) and (p_groups is null or r.user_id in (select w0.user_id from who w0))
    and (p_active_only is not true or exists(select 1 from ex x0 join public.enrollments e0 on e0.offering_id=x0.offering_id and e0.user_id=r.user_id and e0.status='active' where x0.id=r.exam_id))),
  cand as (
   select w.exam_id,w.wgid,w.ref,r.user_id,1 pr from w2 w join res r on r.exam_id=w.exam_id and (w.kind='paper' or w.wgid is null or r.wg=w.wgid)
   union all
   -- A per-Group result whose final attempt is missing, or names no window: it stays in the numbers, at the exam's last window.
   select l.exam_id,null::uuid,l.ref,r.user_id,1 from lastw l join ex x on x.id=l.exam_id and x.kind='online' and x.timing='per_group' join res r on r.exam_id=l.exam_id
    where l.ref>=p_lo and l.ref<p_hi and (r.wg is null or not exists(select 1 from win w where w.exam_id=r.exam_id and w.wgid=r.wg))
   union all
   select w.exam_id,w.wgid,w.ref,e.user_id,2 from w2 w join public.enrollments e on e.offering_id=w.offering_id and exists(select 1 from private.enrollment_periods ep where ep.enrollment_id=e.id and ep.starts_at<=w.ref and w.ref<coalesce(ep.ends_at,e.expires_at,'infinity'::timestamptz))
   where (p_user is null or e.user_id=p_user) and (p_groups is null or e.user_id in (select w0.user_id from who w0)) and (p_active_only is not true or e.status='active')
    and not exists(select 1 from res r where r.exam_id=w.exam_id and r.user_id=e.user_id)
    and w.wgid is null
   union all
   -- The same rows for a Group's window (w.wgid set): the Group's members at the time, then their enrollment. One read per window, not one
   -- membership probe per enrolled student. distinct: a student counted twice here would still be one row after "one" below. res holds every
   -- result of this exam for a student who passes the scope (e does), so the table's (exam, student) key answers the same as res.
   select distinct w.exam_id,w.wgid,w.ref,e.user_id,2 from w2 w
    join public.group_memberships m on m.group_id=w.wgid and m.starts_at<=least(w.ref,clock_timestamp()) and (m.ends_at is null or m.ends_at>least(w.ref,clock_timestamp()))
    join public.enrollments e on e.offering_id=w.offering_id and e.user_id=m.user_id and exists(select 1 from private.enrollment_periods ep where ep.enrollment_id=e.id and ep.starts_at<=w.ref and w.ref<coalesce(ep.ends_at,e.expires_at,'infinity'::timestamptz))
   where (p_user is null or e.user_id=p_user) and (p_groups is null or e.user_id in (select w0.user_id from who w0)) and (p_active_only is not true or e.status='active')
    and not exists(select 1 from private.exam_results r where r.exam_id=w.exam_id and r.user_id=e.user_id)
   union all
   -- A student in no Group can take a per-Group exam between the earliest opening and the last closing (private.exam_student_window): a no-show counts as Absent after the last close.
   select l.exam_id,null::uuid,l.ref,e.user_id,3 from lastw l join ex x on x.id=l.exam_id and x.kind='online' and x.timing='per_group'
    join public.enrollments e on e.offering_id=x.offering_id and exists(select 1 from private.enrollment_periods ep where ep.enrollment_id=e.id and ep.starts_at<=l.ref and l.ref<coalesce(ep.ends_at,e.expires_at,'infinity'::timestamptz))
   where l.ref>=p_lo and l.ref<p_hi and not exists(select 1 from res r where r.exam_id=l.exam_id and r.user_id=e.user_id)
    and (p_user is null or e.user_id=p_user) and (p_groups is null or e.user_id in (select w0.user_id from who w0)) and (p_active_only is not true or e.status='active')
    and not exists(select 1 from public.group_memberships m join public.study_groups sg on sg.id=m.group_id and sg.status='active'
     where m.offering_id=x.offering_id and m.user_id=e.user_id and m.starts_at<=least(l.ref,clock_timestamp()) and (m.ends_at is null or m.ends_at>least(l.ref,clock_timestamp())))),
  one as materialized (select distinct on (c.exam_id,c.user_id) c.* from cand c order by c.exam_id,c.user_id,c.pr,c.ref desc),
  st as (
   select o.exam_id,o.user_id,o.ref,x.kind,x.offering_id,x.title,r.score,r.max_score,
    coalesce(o.wgid,(select m.group_id from public.group_memberships m where m.offering_id=x.offering_id and m.user_id=o.user_id and m.starts_at<=least(o.ref,clock_timestamp()) and (m.ends_at is null or m.ends_at>least(o.ref,clock_timestamp())) order by m.starts_at desc limit 1)) gid,
    case when r.absent then 'absent'
     when r.rid is null then case when x.kind='online' and o.ref<=clock_timestamp()
       and not exists(select 1 from private.exam_attempts a where a.exam_id=o.exam_id and a.user_id=o.user_id and a.status='in_progress') then 'absent' else 'pending' end
     when r.status='corrected' and r.score is not null and (r.released_at is not null or private.exam_released(r.rid)) then 'marked'
     else 'waiting' end state
   from one o join ex x on x.id=o.exam_id left join res r on r.exam_id=o.exam_id and r.user_id=o.user_id)
 select 'exam'::text,s.offering_id,s.gid,s.user_id,s.exam_id,s.title,s.ref,s.state,case when s.state='marked' then s.score end,case when s.state='marked' then s.max_score end,s.kind,null::uuid
 from st s
 where (p_groups is null or s.gid=any(p_groups))
  -- A8-05: Absent counts only inside an active period (a mark made earlier of a result that exists stays, as it was).
  and (s.state<>'absent' or exists(select 1 from public.enrollments e where e.offering_id=s.offering_id and e.user_id=s.user_id and exists(select 1 from private.enrollment_periods ep where ep.enrollment_id=e.id and ep.starts_at<=s.ref and s.ref<coalesce(ep.ends_at,e.expires_at,'infinity'::timestamptz))))
 ) x(kind,offering_id,group_id,user_id,item_id,title,ref_at,state,score,maxv,detail,lesson_id);
end $function$;

-- report_stats: hw_given is every student the homework was given to, also before its deadline (A8-03). Open and not handed in is neither done nor missing.
create or replace function private.report_stats(p_offerings uuid[],p_lo timestamptz,p_hi timestamptz,p_by_group boolean,p_groups uuid[],p_user uuid,p_active_only boolean)
returns table(offering_id uuid,group_id uuid,user_id uuid,active boolean,att_total integer,att_present integer,hw_given integer,hw_done integer,hw_missing integer,hw_score numeric,hw_max numeric,
 ex_count integer,ex_score numeric,ex_max numeric,ex_absent integer,absent_titles text[])
language sql stable security definer set search_path='' as $$
 with f as materialized (select * from private.report_facts(p_offerings,p_lo,p_hi,p_groups,p_user,p_active_only))
 select f.offering_id,case when p_by_group then f.group_id end,f.user_id,coalesce(bool_or(e.status='active'),false),
  (count(*) filter(where f.kind='session'))::integer,(count(*) filter(where f.kind='session' and f.state='present'))::integer,
  (count(*) filter(where f.kind='homework'))::integer,(count(*) filter(where f.kind='homework' and f.state='done'))::integer,(count(*) filter(where f.kind='homework' and f.state='missing'))::integer,
  coalesce(sum(f.score) filter(where f.kind='homework'),0),coalesce(sum(f.maxv) filter(where f.kind='homework'),0),
  (count(*) filter(where f.kind='exam' and f.state='marked'))::integer,coalesce(sum(f.score) filter(where f.kind='exam' and f.state='marked'),0),coalesce(sum(f.maxv) filter(where f.kind='exam' and f.state='marked'),0),
  (count(*) filter(where f.kind='exam' and f.state='absent'))::integer,coalesce(array_agg(f.title order by f.ref_at,f.item_id) filter(where f.kind='exam' and f.state='absent'),'{}')
 from f left join public.enrollments e on e.offering_id=f.offering_id and e.user_id=f.user_id
 group by f.offering_id,case when p_by_group then f.group_id end,f.user_id
$$;

create or replace function private.report_groups(p_groups uuid[]) returns jsonb language plpgsql stable security definer set search_path='' as $$
declare u uuid:=private.report_caller();b record;offs uuid[];n integer;res jsonb;
begin
 if p_groups is null or cardinality(p_groups) not between 1 and 100 then raise exception 'Send 1 to 100 Groups' using errcode='23514'; end if;
 select count(*),array_agg(distinct g.offering_id) into n,offs from public.study_groups g where g.id=any(p_groups);
 if n<>(select count(distinct x) from unnest(p_groups) x) or exists(select 1 from public.study_groups g where g.id=any(p_groups) and g.offering_id not in (select private.my_supported_offerings())) then
  raise exception 'Groups unavailable' using errcode='42501'; end if;
 select * into b from private.report_bounds(null);
 with f as materialized (select * from private.report_facts(offs,b.lo,b.hi,p_groups,null,false) where group_id=any(p_groups)),
  st as materialized (select * from private.report_stats(offs,b.lo,b.hi,true,p_groups,null,false) where group_id=any(p_groups))
 select jsonb_build_object('month',b.label,'timezone','Africa/Cairo','from',b.lo,'to',b.hi,'groups',coalesce(jsonb_agg(jsonb_build_object(
   'groupId',x.gid,'hasNumbers',x.sessions+x.hw+x.exams>0,
   'attendance',jsonb_build_object('pct',private.report_pct(x.present,x.att_total),'present',x.present,'total',x.att_total),
   'homework',jsonb_build_object('pct',private.report_pct(x.hw_done,x.hw_given),'done',x.hw_done,'given',x.hw_given),
   'exams',jsonb_build_object('pct',private.report_pct(x.ex_score,x.ex_max),'count',x.exams),
   'attention',x.attention) order by x.gid),'[]'::jsonb)) into res
 from (select gid,
   (select count(distinct f.item_id) from f where f.group_id=gid and f.kind='session') sessions,
   (select count(distinct f.item_id) from f where f.group_id=gid and f.kind='homework') hw,
   (select count(distinct f.item_id) from f where f.group_id=gid and f.kind='exam' and f.state<>'pending') exams,
   coalesce((select sum(s.att_present) from st s where s.group_id=gid),0)::integer present,coalesce((select sum(s.att_total) from st s where s.group_id=gid),0)::integer att_total,
   coalesce((select sum(s.hw_done) from st s where s.group_id=gid),0)::integer hw_done,coalesce((select sum(s.hw_given) from st s where s.group_id=gid),0)::integer hw_given,
   coalesce((select sum(s.ex_score) from st s where s.group_id=gid),0) ex_score,coalesce((select sum(s.ex_max) from st s where s.group_id=gid),0) ex_max,
   (select count(*) from st s where s.group_id=gid and s.active and not private.report_moved_out(gid,s.user_id) /* student move */ and private.report_reason_count(s.att_total,s.att_present,s.hw_missing,s.ex_max,s.ex_score,s.ex_absent)>0)::integer attention
  from (select distinct unnest(p_groups) gid) ids) x;
 return res;
end $$;

create or replace function private.report_group(p_group uuid,p_month text default null) returns jsonb language plpgsql stable security definer set search_path='' as $$
declare u uuid:=private.report_caller();g public.study_groups;b record;res jsonb;
begin
 select * into g from public.study_groups where id=p_group;
 if g.id is null or not private.can_support_offering(g.offering_id) then raise exception 'Group unavailable' using errcode='42501'; end if;
 select * into b from private.report_bounds(p_month);
 with f as materialized (select * from private.report_facts(array[g.offering_id],b.lo,b.hi,array[p_group],null,false) where group_id=p_group),
  st as materialized (select * from private.report_stats(array[g.offering_id],b.lo,b.hi,true,array[p_group],null,false) where group_id=p_group),
  roster as materialized (
   select s.user_id from st s
   union select m.user_id from public.group_memberships m join public.enrollments e on e.offering_id=m.offering_id and e.user_id=m.user_id and e.status='active'
    where m.group_id=p_group and m.starts_at<b.hi and (m.ends_at is null or m.ends_at>b.lo)),
  per as materialized (
   select r.user_id,p.display_name,coalesce(s.active,exists(select 1 from public.enrollments e where e.offering_id=g.offering_id and e.user_id=r.user_id and e.status='active'))
     and not private.report_moved_out(p_group,r.user_id) active, -- student move: moved out of this Group, so not in its Needs attention
    -- A8-05: the label of the row: Removed (the enrollment was cancelled), Suspended, or active.
    (select case when e.status='cancelled' then 'removed' when e.status='suspended' then 'suspended' else 'active' end from public.enrollments e where e.offering_id=g.offering_id and e.user_id=r.user_id) enrollment_state,
    coalesce(s.att_total,0) att_total,coalesce(s.att_present,0) att_present,coalesce(s.hw_given,0) hw_given,coalesce(s.hw_done,0) hw_done,coalesce(s.hw_missing,0) hw_missing,
    coalesce(s.hw_score,0) hw_score,coalesce(s.hw_max,0) hw_max,coalesce(s.ex_count,0) ex_count,coalesce(s.ex_score,0) ex_score,coalesce(s.ex_max,0) ex_max,coalesce(s.ex_absent,0) ex_absent,
    coalesce(s.absent_titles,'{}') titles
   from roster r join public.profiles p on p.id=r.user_id left join st s on s.user_id=r.user_id),
  ranked as materialized (
   select pr.*,private.report_reason_count(pr.att_total,pr.att_present,pr.hw_missing,pr.ex_max,pr.ex_score,pr.ex_absent) n,
    coalesce(least(private.report_pct(pr.att_present,pr.att_total),private.report_pct(pr.ex_score,pr.ex_max),private.report_pct(pr.hw_done,pr.hw_given)),100) worst
   from per pr),
  one as (select jsonb_build_object('userId',r.user_id,'name',r.display_name,'status',coalesce(r.enrollment_state,'active'),
     'attendance',jsonb_build_object('pct',private.report_pct(r.att_present,r.att_total),'present',r.att_present,'total',r.att_total),
     'homework',jsonb_build_object('done',r.hw_done,'given',r.hw_given,'missing',r.hw_missing),
     'exams',jsonb_build_object('pct',private.report_pct(r.ex_score,r.ex_max),'count',r.ex_count,'absent',r.ex_absent),
     'reasons',private.report_reasons(r.att_total,r.att_present,r.hw_missing,r.ex_max,r.ex_score,r.ex_absent,r.titles)) j,r.n,r.worst,r.display_name,r.user_id,r.active
   from ranked r)
 select jsonb_build_object('month',b.label,'timezone','Africa/Cairo','from',b.lo,'to',b.hi,'firstMonth',to_char(g.created_at at time zone 'Africa/Cairo','YYYY-MM'),
   'group',jsonb_build_object('id',g.id,'name',g.name),
   'summary',jsonb_build_object(
    'attendance',jsonb_build_object('pct',private.report_pct((select coalesce(sum(att_present),0) from per),(select coalesce(sum(att_total),0) from per)),'sessions',(select count(distinct item_id) from f where kind='session')),
    'homework',jsonb_build_object('pct',private.report_pct((select coalesce(sum(hw_done),0) from per),(select coalesce(sum(hw_given),0) from per)),'given',(select count(distinct item_id) from f where kind='homework')),
    'exams',jsonb_build_object('pct',private.report_pct((select coalesce(sum(ex_score),0) from per),(select coalesce(sum(ex_max),0) from per)),'count',(select count(distinct item_id) from f where kind='exam' and state<>'pending'))),
   'attentionTotal',(select count(*) from one where active and n>0),
   'attention',coalesce((select jsonb_agg(x.j order by x.n desc,x.worst,x.display_name,x.user_id) from (select * from one where active and n>0 order by n desc,worst,display_name,user_id limit 200) x),'[]'::jsonb),
   'everyoneTotal',(select count(*) from one where not (active and n>0)),
   'everyone',coalesce((select jsonb_agg(x.j order by x.display_name,x.user_id) from (select * from one where not (active and n>0) order by display_name,user_id limit 300) x),'[]'::jsonb)) into res;
 return res;
end $$;

create or replace function private.report_attention(p_offering uuid default null,p_page integer default 0) returns jsonb language plpgsql stable security definer set search_path='' as $$
declare u uuid:=private.report_caller();b record;offs uuid[];res jsonb;
begin
 if p_page is null or p_page not between 0 and 100000 then raise exception 'Invalid page' using errcode='23514'; end if;
 if p_offering is not null then
  if not private.can_support_offering(p_offering) then raise exception 'Course unavailable' using errcode='42501'; end if;
  offs:=array[p_offering];
 else
  offs:=array(select o.id from public.course_offerings o join public.courses c on c.id=o.course_id
   where c.organization_id in (select m.organization_id from public.organization_memberships m where m.user_id=u and m.status='active') and o.id in (select private.my_supported_offerings()));
  if cardinality(offs)=0 then raise exception 'Students unavailable' using errcode='42501'; end if;
 end if;
 select * into b from private.report_bounds(null);
 with st as materialized (select * from private.report_stats(offs,b.lo,b.hi,false,null,null,true) s where s.active),
  flagged as materialized (
   select s.*,private.report_reason_count(s.att_total,s.att_present,s.hw_missing,s.ex_max,s.ex_score,s.ex_absent) n,
    coalesce(least(private.report_pct(s.att_present,s.att_total),private.report_pct(s.ex_score,s.ex_max),private.report_pct(s.hw_done,s.hw_given)),100) worst
   from st s),
  hit as materialized (select f.*,p.display_name from flagged f join public.profiles p on p.id=f.user_id where f.n>0),
  pg as materialized (select h.* from hit h order by h.n desc,h.worst,h.display_name,h.user_id limit 25 offset p_page*25),
  -- A8-06: each missed session of the page's students, by the Group it belongs to: the total "Missed N" is the sum of these, so the Students screen and the Group pages agree.
  miss as materialized (
   select h.user_id,h.offering_id,jsonb_agg(jsonb_build_object('id',x.group_id,'name',g.name,'n',x.n) order by g.name,x.group_id) groups
   from pg h cross join lateral (select s.group_id,count(*)::integer n from private.report_sessions(array[h.offering_id],b.lo,b.hi,null,h.user_id,true) s where s.state='absent' group by s.group_id) x
    join public.study_groups g on g.id=x.group_id group by h.user_id,h.offering_id)
 select jsonb_build_object('month',b.label,'timezone','Africa/Cairo','from',b.lo,'to',b.hi,'page',p_page,'pageSize',25,'total',(select count(*) from hit),
  'rows',coalesce((select jsonb_agg(jsonb_build_object('userId',h.user_id,'name',h.display_name,'offeringId',h.offering_id,'courseTitle',c.title,
     'group',(select jsonb_build_object('id',g.id,'name',g.name) from public.group_memberships m join public.study_groups g on g.id=m.group_id
        where m.offering_id=h.offering_id and m.user_id=h.user_id and (m.ends_at is null or m.ends_at>b.lo) and m.starts_at<b.hi order by (m.ends_at is null) desc,m.starts_at desc limit 1),
     'reasons',private.report_reasons(h.att_total,h.att_present,h.hw_missing,h.ex_max,h.ex_score,h.ex_absent,h.absent_titles),
     'missedByGroup',coalesce(m.groups,'[]'::jsonb)) order by h.n desc,h.worst,h.display_name,h.user_id)
    from pg h join public.course_offerings o on o.id=h.offering_id join public.courses c on c.id=o.course_id left join miss m on m.user_id=h.user_id and m.offering_id=h.offering_id),'[]'::jsonb)) into res;
 return res;
end $$;

create or replace function private.report_student(p_student uuid,p_offering uuid,p_month text default null) returns jsonb language plpgsql stable security definer set search_path='' as $$
declare u uuid:=private.report_caller();b record;res jsonb;
begin
 if p_student is null or p_offering is null or not private.can_support_offering(p_offering)
  or not exists(select 1 from public.enrollments e where e.offering_id=p_offering and e.user_id=p_student and e.status in ('active','completed','suspended','cancelled')) then
  raise exception 'Student unavailable' using errcode='42501'; end if;
 select * into b from private.report_bounds(p_month);
 with f as materialized (select * from private.report_facts(array[p_offering],b.lo,b.hi,null,p_student,false) where user_id=p_student),
  gn as materialized (select g.id,g.name from public.study_groups g where g.id in (select group_id from f where group_id is not null)),
  se as materialized (select * from f where kind='session' order by ref_at,item_id),
  hw as materialized (select * from f where kind='homework' order by ref_at,item_id),
  ex as materialized (select * from f where kind='exam' and state<>'pending' order by ref_at,item_id)
 select jsonb_build_object('month',b.label,'timezone','Africa/Cairo','from',b.lo,'to',b.hi,
  'status',(select case when e.status='cancelled' then 'removed' when e.status='suspended' then 'suspended' else 'active' end from public.enrollments e where e.offering_id=p_offering and e.user_id=p_student),
  'firstMonth',(select to_char(min(e.created_at) at time zone 'Africa/Cairo','YYYY-MM') from public.enrollments e where e.offering_id=p_offering and e.user_id=p_student),
  'groups',coalesce((select jsonb_agg(jsonb_build_object('id',id,'name',name) order by name,id) from gn),'[]'::jsonb),
  'attendance',jsonb_build_object('pct',private.report_pct((select count(*) from se where state='present'),(select count(*) from se)),'present',(select count(*) from se where state='present'),'total',(select count(*) from se)),
  'homework',jsonb_build_object('done',(select count(*) from hw where state='done'),'given',(select count(*) from hw),'missing',(select count(*) from hw where state='missing'),
    'avgPct',private.report_pct((select coalesce(sum(score),0) from hw),(select coalesce(sum(maxv),0) from hw))),
  'exams',jsonb_build_object('pct',private.report_pct((select coalesce(sum(score),0) from ex where state='marked'),(select coalesce(sum(maxv),0) from ex where state='marked')),
    'count',(select count(*) from ex where state='marked'),'absent',(select count(*) from ex where state='absent')),
  'sessions',coalesce((select jsonb_agg(jsonb_build_object('id',item_id,'groupId',group_id,'day',extract(day from ref_at at time zone 'Africa/Cairo')::integer,'date',to_char(ref_at at time zone 'Africa/Cairo','YYYY-MM-DD'),'state',state) order by ref_at,item_id) from (select * from se limit 200) x),'[]'::jsonb),
  'homeworkList',coalesce((select jsonb_agg(jsonb_build_object('id',item_id,'title',title,'groupId',group_id,'state',state,'score',score,'max',maxv,'detail',detail,'dueAt',ref_at) order by ref_at,item_id) from (select * from hw limit 200) x),'[]'::jsonb),
  'examList',coalesce((select jsonb_agg(jsonb_build_object('id',item_id,'title',title,'groupId',group_id,'state',state,'score',score,'max',maxv,'kind',detail,'at',ref_at) order by ref_at,item_id) from (select * from ex limit 200) x),'[]'::jsonb)) into res;
 return res;
end $$;

-- create or replace drops a function's SET clause: track 6's lock_timeout comes back (it is on the 70 functions of 20261220120000_time_limits_fanout.sql).
alter function private.student_administration(text,uuid,uuid,bigint,uuid,jsonb) set lock_timeout = '3s';

notify pgrst,'reload schema';

commit;
