-- Teacher pages: fewer round trips and no helper per run. DRAFT: not applied anywhere; the owner's chat applies it on dev after 20261229120000.
-- Speed only: who can see or do what does not change, and every answer is the answer the previous call gave. One transaction. No table, row, index,
-- policy or grant of an existing function changes. Measured on the disposable local PostgreSQL (supabase/tests/teacher-pages-benchmark.sql,
-- node scripts/speed/sql-pages.cjs) with a teacher of two spaces, 10 Groups, 1,500 other Groups; see docs/ai/TESTING.md, "Teacher pages speed".
--
-- 1. public.current_viewer(): who is signed in, in ONE call. Every page and every API call first asked current_profile_id() and then read the
--    profile row with that id (two calls in a row, so two round trips before any work). private.current_viewer() returns the same three columns
--    for the profile private.current_app_user_id() resolves: that function already requires an active identity and an active profile, so the
--    answer is null exactly when the old two-step answer was null. The own-row read policy of profiles lets a person read their own row, which is
--    all the old second step ever returned. current_profile_id() stays (other callers use it).
--
-- 2. public.group_recent_sessions(uuid[]): teacher Home read each Group's first page of sessions with its own call (up to 10 calls a page load, to
--    find the classes whose attendance is not saved). This runs private.group_view(group,'sessions',0,'') for each id, in the order given, in one
--    call and returns the answers: the rows, the access rule (can_view_group inside group_view, so the first Group the caller may not see refuses
--    the whole call with 42501, as the single call did) and the materialization of the Group's dates are the single call's, because it IS the
--    single call. At most 10 Groups; a null list or a null id is refused (a null id would ask for the list of Groups instead).
--
-- 3. private.student_administration, actions 'offerings' and 'metrics' (Home asks for 'metrics' on every load): the runs the caller supports were
--    decided by private.can_support_offering once per run of the caller's spaces (14 helper calls each: 109 calls for 2 runs, 529 for 32, 37.7 ms
--    in the database against 8.9 ms). Both now ask private.my_supported_offerings() once, the set the read policies already use
--    (TRACK-02a/02b), which supabase/tests/my-scope.sql proves equal to can_support_offering. Every other line of the function is copied unchanged
--    from 20261221120000_enrollment_reports.sql; lock_timeout is set again, because create or replace drops the SET clause.
begin;

create function private.current_viewer() returns jsonb
language sql stable security definer set search_path='' as $$
 select jsonb_build_object('id',p.id,'display_name',p.display_name,'status',p.status)
 from public.profiles p where p.id=(select private.current_app_user_id())
$$;
revoke all on function private.current_viewer() from public,anon;
grant execute on function private.current_viewer() to authenticated;
create function public.current_viewer() returns jsonb
language sql stable security invoker set search_path='' as $$ select private.current_viewer() $$;
revoke all on function public.current_viewer() from public,anon;
grant execute on function public.current_viewer() to authenticated;

create function private.group_recent_sessions(p_groups uuid[]) returns jsonb
language plpgsql security definer set search_path='' as $$
declare g uuid; result jsonb:='[]'::jsonb;
begin
 if p_groups is null or cardinality(p_groups)>10 or exists(select 1 from unnest(p_groups) x where x is null) then raise exception 'Invalid input' using errcode='23514'; end if;
 foreach g in array p_groups loop
  result:=result||jsonb_build_array(jsonb_build_object('groupId',g,'page',private.group_view(g,'sessions',0,'')));
 end loop;
 return result;
end$$;
revoke all on function private.group_recent_sessions(uuid[]) from public,anon;
grant execute on function private.group_recent_sessions(uuid[]) to authenticated;
create function public.group_recent_sessions(p_groups uuid[]) returns jsonb
language sql security invoker set search_path='' as $$ select private.group_recent_sessions(p_groups) $$;
revoke all on function public.group_recent_sessions(uuid[]) from public,anon;
grant execute on function public.group_recent_sessions(uuid[]) to authenticated;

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
  return jsonb_build_object('page',page,'rows',coalesce((with sup as materialized (select private.my_supported_offerings() as id) select jsonb_agg(to_jsonb(x)) from(
   select o.id,o.name,c.title course_title,g.name organization_name,private.can_manage_offering(o.id) manage
   from public.course_offerings o join public.courses c on c.id=o.course_id join public.organizations g on g.id=c.organization_id
   where o.id in (select id from sup) order by g.name,o.name,o.id limit 25 offset page*25)x),'[]'));
 elsif p_action='metrics' then
  if p_data->>'organizationId' is not null then org:=(p_data->>'organizationId')::uuid;
   if not private.is_org_member(org) then raise exception 'Organization unavailable' using errcode='42501';end if;
  end if;
  -- The offerings the caller supports are decided once for all four counts (it was once per offering row of each count, over the whole database).
  return (with sup as materialized (select private.my_supported_offerings() as id) select jsonb_build_object(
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

-- create or replace drops a function's SET clause: lock_timeout comes back (the same line as 20261221120000_enrollment_reports.sql).
alter function private.student_administration(text,uuid,uuid,bigint,uuid,jsonb) set lock_timeout = '3s';

notify pgrst,'reload schema';

commit;
