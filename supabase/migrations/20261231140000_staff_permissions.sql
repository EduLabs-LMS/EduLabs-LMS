-- Staff permissions (post-V1 job 8). DRAFT: not applied anywhere.
--
-- One permission record per staff member of a teaching space. NOBODY gets a record when this file lands, and a person without a record keeps exactly
-- the access they had before: every changed function asks "is this person managed?" and, if not, runs the same logic as before.
-- A person with a record is decided by the record alone (it grants and it refuses). The space owner is never managed.
--   scope 'space'    : every course and run of the space.
--   scope 'assigned' : the courses they are course staff of and the runs they are offering staff of.
-- Every person in scope can view; the eight switches decide what they can change.
-- Every other function body below is the live one (pg_get_functiondef) with only the permission checks added.
begin;

create table private.staff_permissions (
  organization_id uuid not null,
  user_id uuid not null,
  preset text not null check (preset in ('co_teacher','helper','admin','custom')),
  scope text not null check (scope in ('space','assigned')),
  take_attendance boolean not null default false,
  correct_homework boolean not null default false,
  release_results boolean not null default false,
  edit_content boolean not null default false,
  manage_students boolean not null default false,
  manage_staff boolean not null default false,
  handle_support boolean not null default false,
  see_reports boolean not null default false,
  revision bigint not null default 1,
  updated_by uuid,
  updated_at timestamptz not null default clock_timestamp(),
  primary key (organization_id, user_id),
  foreign key (organization_id, user_id) references public.organization_memberships (organization_id, user_id) on delete cascade,
  check (not manage_staff or scope = 'space')
);
create index staff_permissions_user_idx on private.staff_permissions (user_id);

create table private.staff_invitations (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  email text not null check (email = lower(btrim(email)) and length(email) between 3 and 320),
  role text not null check (role in ('admin','teacher','assistant')),
  preset text not null check (preset in ('co_teacher','helper','admin','custom')),
  scope text not null check (scope in ('space','assigned')),
  switches jsonb not null,
  course_ids uuid[] not null default '{}',
  token_hash bytea not null unique,
  status text not null default 'pending' check (status in ('pending','accepted','revoked')),
  expires_at timestamptz not null default clock_timestamp() + interval '7 days',
  created_by uuid,
  created_at timestamptz not null default clock_timestamp(),
  accepted_by uuid,
  accepted_at timestamptz,
  revoked_by uuid,
  revoked_at timestamptz
);
create unique index staff_invitations_pending_idx on private.staff_invitations (organization_id, email) where status = 'pending';

create table private.staff_audit (
  id bigint generated always as identity primary key,
  organization_id uuid not null references public.organizations (id) on delete cascade,
  actor_id uuid,
  subject_id uuid,
  invitation_id uuid,
  action text not null,
  before_data jsonb,
  after_data jsonb,
  created_at timestamptz not null default clock_timestamp()
);
create index staff_audit_org_idx on private.staff_audit (organization_id, created_at);

alter table private.staff_permissions enable row level security;
alter table private.staff_invitations enable row level security;
alter table private.staff_audit enable row level security;
revoke all on private.staff_permissions, private.staff_invitations, private.staff_audit from public, anon, authenticated, service_role;

-- Is this person decided by a permission record? Never true for an owner.
create function private.staff_is_managed(p_org uuid, p_user uuid) returns boolean
language sql stable security definer set search_path='' as $$
 select exists(select 1 from private.staff_permissions p join public.organization_memberships m on m.organization_id=p.organization_id and m.user_id=p.user_id
  where p.organization_id=p_org and p.user_id=p_user and m.role<>'owner')
$$;
create function private.staff_managed(p_org uuid) returns boolean
language sql stable security definer set search_path='' as $$ select private.staff_is_managed(p_org,(select private.current_app_user_id())) $$;

-- The spaces where this MANAGED person is active and holds the switch ('view' is held by every record).
create function private.staff_grants(p_user uuid, p_switch text) returns table(organization_id uuid, scope text)
language sql stable security definer rows 2 set search_path='' as $$
 select p.organization_id, p.scope from private.staff_permissions p
 join public.organization_memberships m on m.organization_id=p.organization_id and m.user_id=p.user_id and m.status='active' and m.role in ('admin','teacher','assistant')
 join public.organizations o on o.id=p.organization_id and o.status='active'
 join public.profiles r on r.id=p.user_id and r.status='active'
 where p.user_id=p_user and case p_switch when 'view' then true when 'take_attendance' then p.take_attendance when 'correct_homework' then p.correct_homework
  when 'release_results' then p.release_results when 'edit_content' then p.edit_content when 'manage_students' then p.manage_students
  when 'manage_staff' then p.manage_staff when 'handle_support' then p.handle_support when 'see_reports' then p.see_reports else false end
$$;
create function private.staff_has(p_user uuid, p_org uuid, p_switch text) returns boolean
language sql stable security definer set search_path='' as $$ select exists(select 1 from private.staff_grants(p_user,p_switch) g where g.organization_id=p_org) $$;

create function private.staff_user_can_course(p_user uuid, p_course uuid, p_switch text) returns boolean
language sql stable security definer set search_path='' as $$
 select exists(select 1 from public.courses c join private.staff_grants(p_user,p_switch) g on g.organization_id=c.organization_id
  where c.id=p_course and (g.scope='space' or exists(select 1 from public.course_staff s where s.course_id=c.id and s.user_id=p_user)))
$$;
create function private.staff_user_can_offering(p_user uuid, p_offering uuid, p_switch text) returns boolean
language sql stable security definer set search_path='' as $$
 select exists(select 1 from public.course_offerings o join public.courses c on c.id=o.course_id join private.staff_grants(p_user,p_switch) g on g.organization_id=c.organization_id
  where o.id=p_offering and (g.scope='space' or exists(select 1 from public.course_staff s where s.course_id=c.id and s.user_id=p_user)
   or exists(select 1 from public.offering_staff s where s.offering_id=o.id and s.user_id=p_user)))
$$;
-- The same for the caller.
create function private.staff_can_course(p_course uuid, p_switch text) returns boolean
language sql stable security definer set search_path='' as $$ select private.staff_user_can_course((select private.current_app_user_id()),p_course,p_switch) $$;
create function private.staff_can_offering(p_offering uuid, p_switch text) returns boolean
language sql stable security definer set search_path='' as $$ select private.staff_user_can_offering((select private.current_app_user_id()),p_offering,p_switch) $$;
create function private.staff_courses(p_switch text) returns setof uuid
language sql stable security definer rows 10 set search_path='' as $$
 with me as materialized (select private.current_app_user_id() id), g as materialized (select * from private.staff_grants((select id from me),p_switch))
 select c.id from public.courses c join g on g.organization_id=c.organization_id
 where g.scope='space' or exists(select 1 from public.course_staff s where s.course_id=c.id and s.user_id=(select id from me))
$$;
create function private.staff_offerings(p_switch text) returns setof uuid
language sql stable security definer rows 10 set search_path='' as $$
 with me as materialized (select private.current_app_user_id() id), g as materialized (select * from private.staff_grants((select id from me),p_switch))
 select o.id from public.course_offerings o join public.courses c on c.id=o.course_id join g on g.organization_id=c.organization_id
 where g.scope='space' or exists(select 1 from public.course_staff s where s.course_id=c.id and s.user_id=(select id from me))
  or exists(select 1 from public.offering_staff s where s.offering_id=o.id and s.user_id=(select id from me))
$$;
-- What the older role checks see for a managed person. An admin stays an admin only with every switch on for the whole space. Anyone narrower is
-- a teacher with "edit course content" and an assistant without it, so creating courses and uploading (owner, admin or teacher) follow that switch.
-- An assistant stays an assistant.
create function private.staff_role(p_org uuid, p_user uuid, p_role text) returns text
language sql stable security definer set search_path='' as $$
 select coalesce((select case
   when p_role='admin' and p.scope='space' and p.take_attendance and p.correct_homework and p.release_results and p.edit_content and p.manage_students and p.manage_staff and p.handle_support and p.see_reports then 'admin'
   when p_role in ('admin','teacher') and p.edit_content then 'teacher'
   else 'assistant' end
  from private.staff_permissions p where p.organization_id=p_org and p.user_id=p_user and p_role<>'owner'),p_role)
$$;
-- A narrower managed admin still does the admin work of one switch (academics, website, storage, staff profiles).
create function private.staff_admin_can(p_org uuid, p_switch text) returns boolean
language sql stable security definer set search_path='' as $$
 select exists(select 1 from private.staff_grants((select private.current_app_user_id()),p_switch) g join public.organization_memberships m
  on m.organization_id=g.organization_id and m.user_id=(select private.current_app_user_id()) where g.organization_id=p_org and g.scope='space' and m.role='admin')
$$;
create function private.staff_report_offering(p_offering uuid) returns boolean
language sql stable security definer set search_path='' as $$
 select not exists(select 1 from public.course_offerings o join public.courses c on c.id=o.course_id where o.id=p_offering and private.staff_managed(c.organization_id))
  or private.staff_can_offering(p_offering,'see_reports')
$$;
create function private.staff_report_course(p_course uuid) returns boolean
language sql stable security definer set search_path='' as $$
 select not exists(select 1 from public.courses c where c.id=p_course and private.staff_managed(c.organization_id)) or private.staff_can_course(p_course,'see_reports')
$$;
-- A group command of a managed person needs the switch of that command.
create function private.staff_group_refused(p_group uuid, p_action text) returns boolean
language sql stable security definer set search_path='' as $$
 select exists(select 1 from public.study_groups g join public.course_offerings o on o.id=g.offering_id join public.courses c on c.id=o.course_id
  where g.id=p_group and private.staff_managed(c.organization_id)
   and not private.staff_can_offering(o.id,case when p_action in ('attendance','finalize') then 'take_attendance' else 'manage_students' end))
$$;


-- ------------------------------------------------------------------------------------------------------------------------------------------------
-- The existing functions, with the checks added.

CREATE OR REPLACE FUNCTION private.has_org_role(org_id uuid, roles text[])
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$ select private.is_active_user() and exists(select 1 from public.organization_memberships m join public.organizations o on o.id=m.organization_id where m.organization_id=org_id and m.user_id=(select private.current_app_user_id()) and m.status='active' and private.staff_role(m.organization_id,m.user_id,m.role)=any(roles) and o.status='active') $function$;

CREATE OR REPLACE FUNCTION private.my_space_roles()
 RETURNS TABLE(organization_id uuid, role text)
 LANGUAGE sql
 STABLE SECURITY DEFINER ROWS 4
 SET search_path TO ''
AS $function$
 select m.organization_id, private.staff_role(m.organization_id,m.user_id,m.role) from public.organization_memberships m join public.organizations o on o.id=m.organization_id
 where m.user_id=(select private.current_app_user_id()) and m.status='active' and o.status='active'
  and m.role in ('owner','admin','teacher','assistant')
$function$;

CREATE OR REPLACE FUNCTION private.can_edit_course(course_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$ select exists(select 1 from public.courses c where c.id=$1 and case when private.staff_managed(c.organization_id) then private.staff_can_course(c.id,'edit_content') else ((private.has_org_role(c.organization_id,array['owner','admin']) or (private.is_org_member(c.organization_id) and exists(select 1 from public.course_staff s where s.course_id=c.id and s.user_id=(select private.current_app_user_id()) and s.role in ('owner','instructor','editor'))))) end) $function$;

CREATE OR REPLACE FUNCTION private.can_manage_offering(offering_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$ select exists(select 1 from public.course_offerings o join public.courses c on c.id=o.course_id where o.id=$1 and case when private.staff_managed(c.organization_id) then private.staff_can_offering(o.id,'manage_students') else ((private.has_org_role(c.organization_id,array['owner','admin']) or (private.is_org_member(c.organization_id) and (exists(select 1 from public.course_staff s where s.course_id=c.id and s.user_id=(select private.current_app_user_id()) and s.role in ('owner','instructor')) or exists(select 1 from public.offering_staff s where s.offering_id=o.id and s.user_id=(select private.current_app_user_id()) and s.role='instructor'))))) end) $function$;

CREATE OR REPLACE FUNCTION private.can_manage_course_staff(course_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$ select exists(select 1 from public.courses c where c.id=$1 and case when private.staff_managed(c.organization_id) then private.staff_can_course(c.id,'manage_staff') else ((private.has_org_role(c.organization_id,array['owner','admin']) or (private.is_org_member(c.organization_id) and exists(select 1 from public.course_staff s where s.course_id=c.id and s.user_id=(select private.current_app_user_id()) and s.role='owner')))) end) $function$;

CREATE OR REPLACE FUNCTION private.homework_course_manager(p_course uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
 select exists(select 1 from public.courses c where c.id=p_course and case when private.staff_managed(c.organization_id) then private.staff_can_course(c.id,'manage_staff') else ((private.has_org_role(c.organization_id,array['owner','admin'])
  or (private.is_org_member(c.organization_id) and exists(select 1 from public.course_staff s where s.course_id=c.id and s.user_id=(select private.current_app_user_id()) and s.role in ('owner','instructor'))))) end)
$function$;

CREATE OR REPLACE FUNCTION private.can_support_offering(offering_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$ select coalesce((select private.staff_can_offering($1,'view') from public.course_offerings x join public.courses y on y.id=x.course_id where x.id=$1 and private.staff_managed(y.organization_id)),
 private.can_manage_offering($1) or exists(select 1 from public.offering_staff s join public.course_offerings o on o.id=s.offering_id join public.courses c on c.id=o.course_id where s.offering_id=$1 and s.user_id=(select private.current_app_user_id()) and private.is_org_member(c.organization_id))) $function$;

CREATE OR REPLACE FUNCTION private.is_course_staff(course_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$ select coalesce((select private.staff_can_course($1,'view') from public.courses y where y.id=$1 and private.staff_managed(y.organization_id)),
 exists(select 1 from public.course_staff s join public.courses c on c.id=s.course_id where s.course_id=$1 and s.user_id=(select private.current_app_user_id()) and private.is_org_member(c.organization_id))) $function$;

CREATE OR REPLACE FUNCTION private.can_manage_group(p_group uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
 select exists(select 1 from public.study_groups g cross join lateral private.caller_offering_rights(g.offering_id) r where g.id=p_group and
  (r.manage or exists(select 1 from public.course_offerings x join public.courses y on y.id=x.course_id where x.id=g.offering_id and private.staff_managed(y.organization_id) and private.staff_can_offering(x.id,'take_attendance'))
   or (r.support and not exists(select 1 from public.course_offerings x join public.courses y on y.id=x.course_id where x.id=g.offering_id and private.staff_managed(y.organization_id)) and exists(select 1 from public.group_staff s where s.group_id=g.id and s.user_id=(select private.current_app_user_id())))))
$function$;

CREATE OR REPLACE FUNCTION private.caller_offering_rights(p_offering uuid, OUT manage boolean, OUT support boolean)
 RETURNS record
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
 with me as materialized (select private.current_app_user_id() id),
 run as materialized (select o.id, o.course_id, c.organization_id from public.course_offerings o join public.courses c on c.id=o.course_id where o.id=p_offering),
 roles as materialized (select private.staff_role(m.organization_id,m.user_id,m.role) as role from public.organization_memberships m join public.organizations x on x.id=m.organization_id
  where m.user_id=(select id from me) and m.organization_id=(select organization_id from run) and m.status='active' and x.status='active'
   and m.role in ('owner','admin','teacher','assistant')),
 r as materialized (select exists(select 1 from roles where role in ('owner','admin')) owner_admin, exists(select 1 from roles) member,
  exists(select 1 from public.course_staff s where s.course_id=(select course_id from run) and s.user_id=(select id from me) and s.role in ('owner','instructor')) course_lead,
  exists(select 1 from public.offering_staff s where s.offering_id=p_offering and s.user_id=(select id from me) and s.role='instructor') run_instructor,
  exists(select 1 from public.offering_staff s where s.offering_id=p_offering and s.user_id=(select id from me)) run_staff)
 select case when (select private.staff_managed(organization_id) from run) then private.staff_can_offering(p_offering,'manage_students') else coalesce(owner_admin or (member and (course_lead or run_instructor)),false) end,
  case when (select private.staff_managed(organization_id) from run) then private.staff_can_offering(p_offering,'view') else coalesce(owner_admin or (member and (course_lead or run_instructor or run_staff)),false) end
 from r where (select id from me) is not null and exists(select 1 from run)
 union all select false,false where (select id from me) is null or not exists(select 1 from run)
$function$;

CREATE OR REPLACE FUNCTION private.caller_course_edit(p_course uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
 with me as materialized (select private.current_app_user_id() id),
 course as materialized (select c.id, c.organization_id from public.courses c where c.id=p_course),
 roles as materialized (select private.staff_role(m.organization_id,m.user_id,m.role) as role from public.organization_memberships m join public.organizations x on x.id=m.organization_id
  where m.user_id=(select id from me) and m.organization_id=(select organization_id from course) and m.status='active' and x.status='active'
   and m.role in ('owner','admin','teacher','assistant'))
 select case when (select private.staff_managed(organization_id) from course) then private.staff_can_course(p_course,'edit_content')
 else (select id from me) is not null and exists(select 1 from course) and (exists(select 1 from roles where role in ('owner','admin'))
  or (exists(select 1 from roles) and exists(select 1 from public.course_staff s where s.course_id=p_course and s.user_id=(select id from me) and s.role in ('owner','instructor','editor')))) end
$function$;

CREATE OR REPLACE FUNCTION private.caller_editable_courses()
 RETURNS SETOF uuid
 LANGUAGE sql
 STABLE SECURITY DEFINER ROWS 20
 SET search_path TO ''
AS $function$
 with me as materialized (select private.current_app_user_id() id),
 spaces as materialized (select organization_id, role from private.my_space_roles() where not private.staff_managed(organization_id))
 select c.id from public.courses c where c.organization_id in (select organization_id from spaces where role in ('owner','admin'))
 union
 select s.course_id from public.course_staff s join public.courses c on c.id=s.course_id
 where s.user_id=(select id from me) and s.role in ('owner','instructor','editor') and c.organization_id in (select organization_id from spaces) union
 select private.staff_courses('edit_content')
$function$;

CREATE OR REPLACE FUNCTION private.caller_managed_offerings()
 RETURNS SETOF uuid
 LANGUAGE sql
 STABLE SECURITY DEFINER ROWS 20
 SET search_path TO ''
AS $function$
 with me as materialized (select private.current_app_user_id() id),
 spaces as materialized (select organization_id, role from private.my_space_roles() where not private.staff_managed(organization_id))
 select o.id from public.course_offerings o join public.courses c on c.id=o.course_id
 where c.organization_id in (select organization_id from spaces where role in ('owner','admin'))
 union
 select o.id from public.course_offerings o join public.courses c on c.id=o.course_id join public.course_staff s on s.course_id=c.id
 where s.user_id=(select id from me) and s.role in ('owner','instructor') and c.organization_id in (select organization_id from spaces)
 union
 select s.offering_id from public.offering_staff s join public.course_offerings o on o.id=s.offering_id join public.courses c on c.id=o.course_id
 where s.user_id=(select id from me) and s.role='instructor' and c.organization_id in (select organization_id from spaces) union
 select private.staff_offerings('manage_students')
$function$;

CREATE OR REPLACE FUNCTION private.my_supported_offerings()
 RETURNS SETOF uuid
 LANGUAGE sql
 STABLE SECURITY DEFINER ROWS 20
 SET search_path TO ''
AS $function$
 with me as materialized (select private.current_app_user_id() id),
 spaces as materialized (select organization_id, role from private.my_space_roles() where not private.staff_managed(organization_id))
 select o.id from public.course_offerings o join public.courses c on c.id=o.course_id
 where c.organization_id in (select organization_id from spaces where role in ('owner','admin'))
 union
 select o.id from public.course_offerings o join public.courses c on c.id=o.course_id join public.course_staff s on s.course_id=c.id
 where s.user_id=(select id from me) and s.role in ('owner','instructor') and c.organization_id in (select organization_id from spaces)
 union
 select s.offering_id from public.offering_staff s join public.course_offerings o on o.id=s.offering_id join public.courses c on c.id=o.course_id
 where s.user_id=(select id from me) and c.organization_id in (select organization_id from spaces) union
 select private.staff_offerings('view')
$function$;

CREATE OR REPLACE FUNCTION private.caller_managed_groups()
 RETURNS SETOF uuid
 LANGUAGE sql
 STABLE SECURITY DEFINER ROWS 20
 SET search_path TO ''
AS $function$
 select g.id from public.study_groups g where g.offering_id in (select private.caller_managed_offerings())
 union
 select s.group_id from public.group_staff s join public.study_groups g on g.id=s.group_id
 where s.user_id=(select private.current_app_user_id()) and g.offering_id in (select private.my_supported_offerings())
  and not exists(select 1 from public.course_offerings o join public.courses c on c.id=o.course_id where o.id=g.offering_id and private.staff_managed(c.organization_id))
 union
 select g.id from public.study_groups g where g.offering_id in (select private.staff_offerings('take_attendance'))
$function$;

CREATE OR REPLACE FUNCTION private.my_course_access()
 RETURNS TABLE(course_id uuid, staff boolean)
 LANGUAGE sql
 STABLE SECURITY DEFINER ROWS 20
 SET search_path TO ''
AS $function$
 with me as materialized (select private.current_app_user_id() id),
 spaces as materialized (
  select m.organization_id, private.staff_role(m.organization_id,m.user_id,m.role) as role from public.organization_memberships m join public.organizations o on o.id=m.organization_id
  where m.user_id=(select id from me) and m.status='active' and o.status='active' and m.role in ('owner','admin','teacher','assistant') and not private.staff_managed(m.organization_id)),
 found as (
  -- can_edit_course: owner or admin of the space.
  select c.id course_id, true staff from public.courses c where c.organization_id in (select organization_id from spaces where role in ('owner','admin'))
  union all
  -- can_edit_course (owner/instructor/editor) and is_course_staff (any role): a course_staff row, member of the space.
  select s.course_id, true from public.course_staff s join public.courses c on c.id=s.course_id
  where s.user_id=(select id from me) and c.organization_id in (select organization_id from spaces)
  union all
  -- can_support_offering through offering_staff (any role), member of the space. (Its can_manage_offering branches are covered above.)
  select o.course_id, false from public.offering_staff s join public.course_offerings o on o.id=s.offering_id join public.courses c on c.id=o.course_id
  where s.user_id=(select id from me) and c.organization_id in (select organization_id from spaces)
  union all
  select private.staff_courses('view'), true
  union all
  select o.course_id, false from public.course_offerings o where o.id in (select private.staff_offerings('view'))
  union all
  -- is_enrolled.
  select o.course_id, false from public.enrollments e join public.course_offerings o on o.id=e.offering_id join public.courses c on c.id=o.course_id
   join public.organizations g on g.id=c.organization_id
  where e.user_id=(select id from me) and e.status='active' and (e.expires_at is null or e.expires_at>now()) and (e.enrolled_at is null or e.enrolled_at<=now())
   and o.status='active' and c.status='published' and g.status='active')
 select course_id, bool_or(staff) from found where (select id from me) is not null group by course_id
$function$;

CREATE OR REPLACE FUNCTION private.caller_course_access()
 RETURNS TABLE(course_id uuid, staff boolean)
 LANGUAGE sql
 STABLE SECURITY DEFINER ROWS 20
 SET search_path TO ''
AS $function$
 with me as materialized (select private.current_app_user_id() id),
 spaces as materialized (select r.organization_id, r.role from private.my_space_roles() r where not private.staff_managed(r.organization_id)),
 found as (
  -- can_edit_course: owner or admin of the space.
  select c.id course_id, true staff from public.courses c where c.organization_id in (select s.organization_id from spaces s where s.role in ('owner','admin'))
  union all
  -- can_edit_course (owner/instructor/editor) and is_course_staff (any role): a course_staff row, member of the space.
  select s.course_id, true from public.course_staff s join public.courses c on c.id=s.course_id
  where s.user_id=(select id from me) and c.organization_id in (select organization_id from spaces)
  union all
  -- can_support_offering through offering_staff (any role), member of the space. (Its can_manage_offering branches are covered above.)
  select o.course_id, false from public.offering_staff s join public.course_offerings o on o.id=s.offering_id join public.courses c on c.id=o.course_id
  where s.user_id=(select id from me) and c.organization_id in (select organization_id from spaces)
  union all
  select private.staff_courses('view'), true
  union all
  select o.course_id, false from public.course_offerings o where o.id in (select private.staff_offerings('view'))
  union all
  -- is_enrolled.
  select o.course_id, false from public.enrollments e join public.course_offerings o on o.id=e.offering_id join public.courses c on c.id=o.course_id
   join public.organizations g on g.id=c.organization_id
  where e.user_id=(select id from me) and e.status='active' and (e.expires_at is null or e.expires_at>clock_timestamp())
   and (e.enrolled_at is null or e.enrolled_at<=clock_timestamp()) and o.status='active' and c.status='published' and g.status='active')
 select f.course_id, bool_or(f.staff) from found f where (select id from me) is not null group by f.course_id
$function$;

CREATE OR REPLACE FUNCTION private.homework_staff(p_assignment uuid, p_capability text DEFAULT 'view'::text)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
 select exists(select 1 from public.homework_assignments a cross join lateral private.caller_offering_rights(a.offering_id) r where a.id=p_assignment and case when exists(select 1 from public.courses y where y.id=a.course_id and private.staff_managed(y.organization_id)) then case p_capability
  when 'author' then private.staff_can_course(a.course_id,'edit_content')
  when 'grade' then private.staff_can_offering(a.offering_id,'correct_homework') or private.staff_can_offering(a.offering_id,'release_results')
  when 'manage' then private.staff_can_offering(a.offering_id,'edit_content')
  when 'correct' then private.staff_can_offering(a.offering_id,'correct_homework')
  when 'release' then private.staff_can_offering(a.offering_id,'release_results')
  else private.staff_can_course(a.course_id,'edit_content') or private.staff_can_offering(a.offering_id,'view') end else case p_capability
 when 'author' then private.caller_course_edit(a.course_id)
 when 'grade' then r.support
 when 'manage' then r.manage
 when 'correct' then r.manage or (r.support and coalesce((select p.can_correct from private.homework_assistant_permissions p where p.course_id=a.course_id and p.user_id=(select private.current_app_user_id())),true))
 when 'release' then r.manage or (r.support and coalesce((select p.can_release from private.homework_assistant_permissions p where p.course_id=a.course_id and p.user_id=(select private.current_app_user_id())),true))
 else private.caller_course_edit(a.course_id) or r.support end end)
$function$;

CREATE OR REPLACE FUNCTION private.exam_staff(p_exam uuid, p_capability text DEFAULT 'view'::text)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
 select exists(select 1 from private.exams e where e.id=p_exam and case when exists(select 1 from public.courses y where y.id=e.course_id and private.staff_managed(y.organization_id)) then case p_capability
  when 'author' then private.staff_can_course(e.course_id,'edit_content')
  when 'grade' then private.staff_can_offering(e.offering_id,'correct_homework') or private.staff_can_offering(e.offering_id,'release_results')
  when 'manage' then private.staff_can_offering(e.offering_id,'edit_content')
  when 'correct' then private.staff_can_offering(e.offering_id,'correct_homework')
  when 'release' then private.staff_can_offering(e.offering_id,'release_results')
  else private.staff_can_course(e.course_id,'edit_content') or private.staff_can_offering(e.offering_id,'view') end else case p_capability
  when 'author' then private.can_edit_course(e.course_id)
  when 'grade' then private.can_support_offering(e.offering_id)
  when 'manage' then private.can_manage_offering(e.offering_id)
  when 'correct' then private.course_assistant_right(e.offering_id,e.course_id,'correct')
  when 'release' then private.course_assistant_right(e.offering_id,e.course_id,'release')
  else private.can_edit_course(e.course_id) or private.can_support_offering(e.offering_id) end end)
$function$;

CREATE OR REPLACE FUNCTION private.course_assistant_right(p_offering uuid, p_course uuid, p_right text)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
 select case when exists(select 1 from public.courses y where y.id=p_course and private.staff_managed(y.organization_id))
 then coalesce(private.staff_can_offering(p_offering,case p_right when 'correct' then 'correct_homework' when 'release' then 'release_results' end),false)
 else private.can_manage_offering(p_offering) or (private.can_support_offering(p_offering) and coalesce((select case p_right when 'correct' then p.can_correct when 'release' then p.can_release end
  from private.homework_assistant_permissions p where p.course_id=p_course and p.user_id=(select private.current_app_user_id())),true) and p_right in ('correct','release')) end
$function$;

CREATE OR REPLACE FUNCTION private.course_update(p_course_id uuid, p_revision timestamp with time zone, p_fields jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
 SET lock_timeout TO '3s'
AS $function$
declare u uuid := private.current_app_user_id(); c public.courses; k text; v_admin boolean; v_lead boolean;
 v_title text; v_slug text; v_desc text; v_vis text; v_status text; v_updated timestamptz;
begin
 if u is null or not private.is_active_user() then raise exception 'Sign in required' using errcode='42501'; end if;
 if p_course_id is null or p_revision is null or p_fields is null or jsonb_typeof(p_fields)<>'object' or p_fields='{}'::jsonb then
  raise exception 'Invalid course details' using errcode='22023'; end if;
 for k in select jsonb_object_keys(p_fields) loop
  if k not in ('title','slug','description','visibility','status') then raise exception 'Invalid course details' using errcode='22023'; end if;
 end loop;
 if not private.can_edit_course(p_course_id) then raise exception 'Course not found or editing not permitted' using errcode='42501'; end if;
 select * into c from public.courses where id=p_course_id for no key update;
 if not found or not private.can_edit_course(p_course_id) then raise exception 'Course not found or editing not permitted' using errcode='42501'; end if;
 if c.updated_at is distinct from p_revision then raise exception 'Course changed; reload' using errcode='PT409'; end if;

 v_title := c.title; v_slug := c.slug; v_desc := c.description; v_vis := c.visibility; v_status := c.status;
 if p_fields ? 'title' then v_title := private.clean_text(p_fields->'title',200,'Course title'); end if;
 if p_fields ? 'slug' then
  if jsonb_typeof(p_fields->'slug')<>'string' then raise exception 'Course slug is invalid' using errcode='22023'; end if;
  v_slug := p_fields->>'slug';
  if length(v_slug) not between 1 and 100 or v_slug !~ '^[a-z0-9]+(-[a-z0-9]+)*$' then raise exception 'Course slug is invalid' using errcode='22023'; end if;
 end if;
 if p_fields ? 'description' then
  if jsonb_typeof(p_fields->'description') not in ('string','null') then raise exception 'Course description is invalid' using errcode='22023'; end if;
  v_desc := p_fields->>'description';
  if v_desc is not null and (length(v_desc)>20000 or v_desc ~ '[\x01-\x08\x0b\x0c\x0e-\x1f\x7f]') then raise exception 'Course description is invalid' using errcode='22023'; end if;
 end if;
 if p_fields ? 'visibility' then
  v_vis := p_fields->>'visibility';
  if jsonb_typeof(p_fields->'visibility')<>'string' or v_vis not in ('private','unlisted','public') then raise exception 'Course visibility is invalid' using errcode='22023'; end if;
 end if;
 if p_fields ? 'status' then
  v_status := p_fields->>'status';
  if jsonb_typeof(p_fields->'status')<>'string' or v_status not in ('draft','published','archived') then raise exception 'Course status is invalid' using errcode='22023'; end if;
 end if;

 if v_status is distinct from c.status then
  v_admin := private.has_org_role(c.organization_id,array['owner','admin']) or private.staff_admin_can(c.organization_id,'edit_content');
  v_lead := case when private.staff_managed(c.organization_id) then private.staff_can_course(c.id,'edit_content')
   else v_admin or (private.is_org_member(c.organization_id) and exists(select 1 from public.course_staff s where s.course_id=c.id and s.user_id=u and s.role in ('owner','instructor'))) end;
  if not v_lead then raise exception 'Only the course owner, its instructor or the space owner or admin can publish, unpublish or archive a course' using errcode='42501'; end if;
  if c.status='archived' and not v_admin then raise exception 'Only the space owner or admin can restore an archived course' using errcode='42501'; end if;
 end if;

 update public.courses set title=v_title,slug=v_slug,description=v_desc,visibility=v_vis,status=v_status where id=c.id returning updated_at into v_updated;
 return jsonb_build_object('id',c.id,'updatedAt',v_updated);
end $function$;

CREATE OR REPLACE FUNCTION private.course_run(p_course_id uuid)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
 SET lock_timeout TO '3s'
AS $function$
declare u uuid := private.current_app_user_id(); c public.courses; v_run uuid; v_may boolean;
begin
 if u is null or not private.is_active_user() then raise exception 'Sign in required' using errcode='42501'; end if;
 select * into c from public.courses where id=p_course_id;
 if not found or not private.can_view_course(p_course_id) then raise exception 'Group unavailable or permission denied' using errcode='42501'; end if;
 v_may := case when private.staff_managed(c.organization_id) then private.staff_can_course(c.id,'edit_content')
   else private.has_org_role(c.organization_id,array['owner','admin'])
    or (private.is_org_member(c.organization_id) and exists(select 1 from public.course_staff s where s.course_id=c.id and s.user_id=u and s.role in ('owner','instructor'))) end;
 select o.id into v_run from public.course_offerings o where o.course_id=p_course_id and o.status='active' and (o.ends_at is null or o.ends_at>clock_timestamp())
  order by coalesce(o.starts_at,'epoch'::timestamptz) desc,o.id limit 1;
 if v_run is not null then
  if not private.can_support_offering(v_run) then raise exception 'Group unavailable or permission denied' using errcode='42501'; end if;
  return v_run;
 end if;
 if not v_may then raise exception 'Group unavailable or permission denied' using errcode='42501'; end if;
 select * into c from public.courses where id=p_course_id for no key update;
 if c.status='archived' then raise exception 'An archived course cannot get a new run' using errcode='23514'; end if;
 select o.id into v_run from public.course_offerings o where o.course_id=p_course_id and o.status='active' and (o.ends_at is null or o.ends_at>clock_timestamp())
  order by coalesce(o.starts_at,'epoch'::timestamptz) desc,o.id limit 1;
 if v_run is not null then return v_run; end if;
 insert into public.course_offerings(course_id,name,delivery_mode,status) values(p_course_id,c.title,'scheduled','active') returning id into v_run;
 return v_run;
end $function$;

CREATE OR REPLACE FUNCTION private.academic_command(p_action text, p_organization_id uuid, p_entity_id uuid DEFAULT NULL::uuid, p_revision bigint DEFAULT NULL::bigint, p_data jsonb DEFAULT '{}'::jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
 SET lock_timeout TO '3s'
AS $function$
declare
 u uuid:=private.current_app_user_id(); pr public.academic_programs; st public.academic_stages;
 c public.courses; program uuid; ids uuid[]; current_ids uuid[]; r bigint;
 v_label text; v_slug text; v_description text; v_position integer; v_status text;
begin
 if u is null then raise exception 'Academic access denied' using errcode='42501'; end if;
 if p_action is null or p_action not in ('program.create','program.edit','stage.create','stage.edit','course.assign')
 or p_data is null or jsonb_typeof(p_data)<>'object' or octet_length(p_data::text)>16000 then
  raise exception 'Invalid academic command' using errcode='22023'; end if;
 -- Reject outsiders before they can queue on another tenant's mutation lock.
 -- This early gate never replaces the checks after acquiring authorization locks.
 if p_action='course.assign' then
  if not exists(select 1 from public.courses where id=p_entity_id and organization_id=p_organization_id and private.can_edit_course(id)) then
   raise exception 'Academic access denied' using errcode='42501'; end if;
 elsif not (private.has_org_role(p_organization_id,array['owner','admin']) or private.staff_admin_can(p_organization_id,'edit_content')) then
  raise exception 'Academic access denied' using errcode='42501'; end if;
 -- A2b-01: course.assign locks the course and nothing of the space (its revision is per course): student_administration takes the run, the course FOR SHARE, then the
 -- space FOR SHARE, and course.assign took the space FOR UPDATE, then the course: a deadlock (40P01 after 1 s). Every other action takes the space as before.
 if p_action<>'course.assign' then perform 1 from public.organizations where id=p_organization_id for update; end if;
 perform 1 from public.profiles where id=u for share;
 -- The existing last-owner trigger locks membership then organization. Never
 -- wait here while holding its inverse order: abort safely and let caller retry.
 perform 1 from public.organization_memberships where organization_id=p_organization_id and user_id=u for share nowait;
 if private.current_app_user_id() is distinct from u or not private.is_active_user() then
  raise exception 'Academic access denied' using errcode='42501'; end if;
 if p_action='course.assign' then
  select * into c from public.courses where id=p_entity_id and organization_id=p_organization_id for update;
  perform 1 from public.course_staff where course_id=p_entity_id and user_id=u for share nowait;
  if c.id is null or not private.can_edit_course(c.id) then raise exception 'Academic access denied' using errcode='42501'; end if;
  if exists(select 1 from jsonb_object_keys(p_data) k where k<>'stageIds') or jsonb_typeof(p_data->'stageIds') is distinct from 'array'
  then raise exception 'Expected stageIds array' using errcode='22023'; end if;
  if jsonb_array_length(p_data->'stageIds')>50 or exists(select 1 from jsonb_array_elements(p_data->'stageIds') x where jsonb_typeof(x)<>'string') then
   raise exception 'Invalid stage list' using errcode='22023'; end if;
  select coalesce(array_agg(value::uuid order by value::uuid),'{}'::uuid[]) into ids from jsonb_array_elements_text(p_data->'stageIds');
  if cardinality(ids)<>(select count(distinct x) from unnest(ids) x) then raise exception 'Duplicate stages' using errcode='22023'; end if;
  if exists(select 1 from unnest(ids) x left join public.academic_stages s on s.id=x left join public.academic_programs p on p.id=s.program_id
    where s.id is null or s.organization_id<>p_organization_id or s.status<>'active' or p.status<>'active') then
   raise exception 'Stage unavailable' using errcode='42501'; end if;
  select revision into r from private.course_stage_versions where course_id=c.id;
  r:=coalesce(r,0);
  if p_revision is distinct from r then raise exception 'Classification changed; reload' using errcode='PT409'; end if;
  select coalesce(array_agg(stage_id order by stage_id),'{}'::uuid[]) into current_ids from public.course_stage_assignments where course_id=c.id;
  if current_ids is distinct from ids then
   delete from public.course_stage_assignments where course_id=c.id and not(stage_id=any(ids));
   insert into public.course_stage_assignments(course_id,stage_id,organization_id)
    select c.id,x,p_organization_id from unnest(ids) x on conflict(course_id,stage_id) do nothing;
   r:=r+1;
   insert into private.course_stage_versions(course_id,revision) values(c.id,r) on conflict(course_id) do update set revision=excluded.revision;
  end if;
  return jsonb_build_object('courseId',c.id,'revision',r,'stageIds',to_jsonb(ids));
 end if;
 if not (private.has_org_role(p_organization_id,array['owner','admin']) or private.staff_admin_can(p_organization_id,'edit_content')) then raise exception 'Academic access denied' using errcode='42501'; end if;
 if exists(select 1 from jsonb_object_keys(p_data) k where k not in ('label','slug','description','position','status','programId'))
 or (p_action<>'stage.create' and p_data?'programId') then raise exception 'Unsupported academic field' using errcode='22023'; end if;
 if p_action in ('program.create','stage.create') then
  if p_entity_id is not null or p_revision is not null then raise exception 'Create cannot select identity/version' using errcode='22023'; end if;
 else
  if p_action='program.edit' then
   select * into pr from public.academic_programs where id=p_entity_id and organization_id=p_organization_id for update;
   if pr.id is null then raise exception 'Academic access denied' using errcode='42501'; end if;
   r:=pr.revision;
  else
   select * into st from public.academic_stages where id=p_entity_id and organization_id=p_organization_id for update;
   if st.id is null then raise exception 'Academic access denied' using errcode='42501'; end if;
   select * into pr from public.academic_programs where id=st.program_id;
   r:=st.revision;
  end if;
  if p_revision is distinct from r then raise exception 'Academic record changed; reload' using errcode='PT409'; end if;
 end if;
 if p_action='stage.create' then
  if jsonb_typeof(p_data->'programId') is distinct from 'string' then raise exception 'Program required' using errcode='22023'; end if;
  program:=(p_data->>'programId')::uuid;
  select * into pr from public.academic_programs where id=program and organization_id=p_organization_id;
  if pr.id is null or pr.status<>'active' then raise exception 'Program unavailable' using errcode='42501'; end if;
 elsif p_action='stage.edit' then
  program:=st.program_id;
 end if;
 if (p_data?'label' and jsonb_typeof(p_data->'label')<>'string') or (p_data?'slug' and jsonb_typeof(p_data->'slug')<>'string')
 or (p_data?'status' and jsonb_typeof(p_data->'status')<>'string')
 or (p_data?'description' and jsonb_typeof(p_data->'description') not in ('string','null'))
 or (p_data?'position' and (jsonb_typeof(p_data->'position')<>'number' or p_data->>'position' !~ '^[0-9]{1,7}$')) then
  raise exception 'Invalid academic field types' using errcode='22023'; end if;
 v_label:=case when p_data?'label' then btrim(p_data->>'label') when p_action='program.edit' then pr.label when p_action='stage.edit' then st.label end;
 v_slug:=case when p_data?'slug' then p_data->>'slug' when p_action='program.edit' then pr.slug when p_action='stage.edit' then st.slug end;
 v_description:=case when p_data?'description' then p_data->>'description' when p_action='program.edit' then pr.description when p_action='stage.edit' then st.description end;
 v_position:=case when p_data?'position' then (p_data->>'position')::integer when p_action='program.edit' then pr.position when p_action='stage.edit' then st.position else 0 end;
 v_status:=case when p_data?'status' then p_data->>'status' when p_action='program.edit' then pr.status when p_action='stage.edit' then st.status else 'active' end;
 if v_label is null or v_slug is null or length(v_label) not between 1 and 160 or v_label ~ '[[:cntrl:]]'
 or length(v_slug) not between 1 and 100 or v_slug !~ '^[a-z0-9]+(-[a-z0-9]+)*$' or length(v_description)>4000
 or v_position not between 0 and 1000000 or v_status not in ('active','archived') then
  raise exception 'Invalid academic metadata' using errcode='22023'; end if;
 if p_action='stage.edit' and v_status='active' and pr.status<>'active' then raise exception 'Program unavailable' using errcode='42501'; end if;
 if p_action='program.create' then
  insert into public.academic_programs(organization_id,slug,label,description,position,status)
   values(p_organization_id,v_slug,v_label,v_description,v_position,v_status) returning * into pr;
 elsif p_action='program.edit' then
  update public.academic_programs set label=v_label,slug=v_slug,description=v_description,position=v_position,status=v_status,revision=revision+1
   where id=pr.id returning * into pr;
 elsif p_action='stage.create' then
  insert into public.academic_stages(organization_id,program_id,slug,label,description,position,status)
   values(p_organization_id,program,v_slug,v_label,v_description,v_position,v_status) returning * into st;
 else
  update public.academic_stages set label=v_label,slug=v_slug,description=v_description,position=v_position,status=v_status,revision=revision+1
   where id=st.id returning * into st;
 end if;
 if p_action like 'program.%' then return to_jsonb(pr); else return to_jsonb(st); end if;
end $function$;

CREATE OR REPLACE FUNCTION private.website_command(p_action text, p_org uuid, p_revision bigint, p_data jsonb DEFAULT '{}'::jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare u uuid:=private.current_app_user_id();w public.organization_websites;asset_record public.public_website_assets;domain_record public.organization_website_domains;v uuid;item jsonb;ids uuid[];
begin
 if u is null or not (private.has_org_role(p_org,array['owner','admin']) or private.staff_admin_can(p_org,'edit_content')) then raise exception 'Website management denied' using errcode='42501';end if;
 if p_data is null or jsonb_typeof(p_data)<>'object' or octet_length(p_data::text)>20000 then raise exception 'Invalid website payload' using errcode='22023';end if;
 perform 1 from public.organizations where id=p_org for update;
 perform 1 from public.profiles where id=u for share;
 perform 1 from public.organization_memberships where organization_id=p_org and user_id=u for share nowait;
 if private.current_app_user_id() is distinct from u or not (private.has_org_role(p_org,array['owner','admin']) or private.staff_admin_can(p_org,'edit_content')) then raise exception 'Website management denied' using errcode='42501';end if;
 select * into w from public.organization_websites where organization_id=p_org for update;
 if p_action='create' then
  if w.id is not null or p_revision is distinct from 0 then raise exception 'Website changed' using errcode='PT409';end if;
  if exists(select 1 from jsonb_object_keys(p_data) x where x not in ('slug','config')) or jsonb_typeof(p_data->'slug') is distinct from 'string' then raise exception 'Invalid website fields' using errcode='22023';end if;
  insert into public.organization_websites(organization_id,slug,draft_config) values(p_org,p_data->>'slug',p_data->'config') returning * into w;
 else
  if w.id is null then raise exception 'Website unavailable' using errcode='42501';end if;
  if p_revision is distinct from w.revision then raise exception 'Website changed; reload' using errcode='PT409';end if;
  if p_action='draft' then
   if exists(select 1 from jsonb_object_keys(p_data) x where x<>'config') or not p_data?'config' then raise exception 'Invalid draft' using errcode='22023';end if;
   update public.organization_websites set draft_config=p_data->'config' where id=w.id;
  elsif p_action='catalog' then
   if exists(select 1 from jsonb_object_keys(p_data) x where x not in ('courses','stages')) or jsonb_typeof(p_data->'courses') is distinct from 'array' or jsonb_typeof(p_data->'stages') is distinct from 'array' then raise exception 'Invalid catalog' using errcode='22023';end if;
   if jsonb_array_length(p_data->'courses')>200 or jsonb_array_length(p_data->'stages')>100 then raise exception 'Catalog too large' using errcode='22023';end if;
   if exists(select 1 from jsonb_array_elements(p_data->'courses') x where jsonb_typeof(x)<>'object' or exists(select 1 from jsonb_object_keys(x) k where k not in ('id','title','summary','assetId')) or jsonb_typeof(x->'id') is distinct from 'string' or jsonb_typeof(x->'title') is distinct from 'string' or jsonb_typeof(x->'summary') is distinct from 'string') then raise exception 'Invalid public course fields' using errcode='22023';end if;
   if exists(select 1 from jsonb_array_elements(p_data->'stages') x where jsonb_typeof(x)<>'string') then raise exception 'Invalid stage IDs' using errcode='22023';end if;
   delete from public.website_catalog_entries where website_id=w.id;
   for item in select * from jsonb_array_elements(p_data->'courses') loop
    insert into public.website_catalog_entries(website_id,organization_id,course_id,title,summary,asset_id) values(w.id,p_org,(item->>'id')::uuid,item->>'title',item->>'summary',(item->>'assetId')::uuid);
   end loop;
   delete from public.website_stage_selections where website_id=w.id;
   insert into public.website_stage_selections(website_id,organization_id,stage_id) select w.id,p_org,value::uuid from jsonb_array_elements_text(p_data->'stages');
  elsif p_action='publish' then
   if p_data<>'{}' then raise exception 'Unexpected publish fields' using errcode='22023';end if;
   if not private.website_config_valid(w.draft_config) or (select count(*) from public.website_catalog_entries where website_id=w.id)>200 or (select count(*) from public.website_stage_selections where website_id=w.id)>100 then raise exception 'Invalid publication' using errcode='22023';end if;
   if exists(select 1 from public.website_catalog_entries e join public.courses c on c.id=e.course_id where e.website_id=w.id and (c.status<>'published' or c.visibility<>'public')) then raise exception 'Catalog contains non-public course' using errcode='42501';end if;
   if exists(select 1 from public.website_stage_selections e join public.academic_stages s on s.id=e.stage_id join public.academic_programs p on p.id=s.program_id where e.website_id=w.id and (s.status<>'active' or p.status<>'active')) then raise exception 'Catalog contains inactive stage' using errcode='42501';end if;
   select coalesce(array_agg(id),'{}'::uuid[]) into ids from (
    select (w.draft_config->>'logoAssetId')::uuid id union select (w.draft_config->>'heroAssetId')::uuid union select asset_id from public.website_catalog_entries where website_id=w.id
   ) x where id is not null;
   if exists(select 1 from unnest(ids) chosen(asset_id) where not exists(select 1 from public.public_website_assets a where a.id=chosen.asset_id and a.website_id=w.id and a.organization_id=p_org and a.status='approved')) then raise exception 'Approved same-site asset required' using errcode='42501';end if;
   insert into private.website_publications(website_id,revision,config) values(w.id,w.revision+1,w.draft_config) returning id into v;
   insert into private.website_publication_courses select v,course_id,title,summary,asset_id from public.website_catalog_entries where website_id=w.id;
   insert into private.website_publication_stages select v,s.id,p.id,s.label,p.label,s.position,p.position from public.website_stage_selections e join public.academic_stages s on s.id=e.stage_id join public.academic_programs p on p.id=s.program_id where e.website_id=w.id;
   insert into private.website_publication_course_stages select v,a.course_id,a.stage_id from public.course_stage_assignments a join public.website_catalog_entries e on e.course_id=a.course_id and e.website_id=w.id join public.website_stage_selections s on s.stage_id=a.stage_id and s.website_id=w.id;
   update public.organization_websites set status='published',published_version_id=v where id=w.id;
  elsif p_action='unpublish' then
   if p_data<>'{}' then raise exception 'Unexpected unpublish fields' using errcode='22023';end if;
   update public.organization_websites set status='unpublished' where id=w.id;
  elsif p_action='asset.reserve' then
   if exists(select 1 from jsonb_object_keys(p_data) x where x<>'kind') or jsonb_typeof(p_data->'kind') is distinct from 'string' or (select count(*) from public.public_website_assets where website_id=w.id and status<>'revoked')>=10 then raise exception 'Invalid asset reservation' using errcode='22023';end if;
   v:=gen_random_uuid();insert into public.public_website_assets(id,organization_id,website_id,kind,object_path) values(v,p_org,w.id,p_data->>'kind',w.id::text||'/'||v::text||'.image') returning * into asset_record;
  elsif p_action='domain.claim' then
   if exists(select 1 from jsonb_object_keys(p_data) x where x<>'hostname') or not coalesce(private.website_hostname_allowed(p_data->>'hostname'),false) or (select count(*) from public.organization_website_domains where website_id=w.id)>=10 then raise exception 'Invalid hostname or binding limit' using errcode='22023';end if;
   insert into public.organization_website_domains(organization_id,website_id,hostname,challenge,challenge_expires_at) values(p_org,w.id,p_data->>'hostname',replace(gen_random_uuid()::text||gen_random_uuid()::text,'-',''),clock_timestamp()+interval '24 hours') returning * into domain_record;
  elsif p_action in ('domain.rotate','domain.activate','domain.disable') then
   if exists(select 1 from jsonb_object_keys(p_data) x where x not in ('id','revision')) or jsonb_typeof(p_data->'revision') is distinct from 'number' then raise exception 'Invalid domain command' using errcode='22023';end if;
   select * into domain_record from public.organization_website_domains where id=(p_data->>'id')::uuid and website_id=w.id for update;
   if domain_record.id is null then raise exception 'Domain denied' using errcode='42501';end if;
   if domain_record.revision is distinct from (p_data->>'revision')::bigint then raise exception 'Domain changed' using errcode='PT409';end if;
   if domain_record.state='revoked' then raise exception 'Domain revoked' using errcode='42501';end if;
   if p_action='domain.activate' then
    if domain_record.state<>'verified' or domain_record.valid_until<=clock_timestamp() or not domain_record.certificate_ready or not private.website_hostname_allowed(domain_record.hostname) then raise exception 'Verified certificate-eligible binding required' using errcode='42501';end if;
    update public.organization_website_domains set state='active' where id=domain_record.id;
   elsif p_action='domain.disable' then update public.organization_website_domains set state='disabled',certificate_ready=false where id=domain_record.id;
   else update public.organization_website_domains set state='pending',challenge=replace(gen_random_uuid()::text||gen_random_uuid()::text,'-',''),challenge_expires_at=clock_timestamp()+interval '24 hours',verified_at=null,valid_until=null,certificate_ready=false where id=domain_record.id;
   end if;
   update public.organization_website_domains set revision=revision+1,updated_at=clock_timestamp() where id=domain_record.id returning * into domain_record;
  else raise exception 'Unsupported website action' using errcode='22023';end if;
  update public.organization_websites set revision=revision+1,updated_at=clock_timestamp() where id=w.id returning * into w;
 end if;
 insert into private.website_audit(website_id,actor_id,event,revision,details) values(w.id,u,p_action,w.revision,jsonb_strip_nulls(jsonb_build_object('domainId',domain_record.id,'assetId',asset_record.id,'publicationId',case when p_action='publish' then v end)));
 return jsonb_build_object('website',to_jsonb(w),'asset',case when asset_record.id is null then null else to_jsonb(asset_record) end,'domain',case when domain_record.id is null then null else to_jsonb(domain_record) end);
end$function$;

CREATE OR REPLACE FUNCTION private.exam_storage_usage(p_space uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
 if private.current_app_user_id() is null or not (private.has_org_role(p_space,array['owner','admin']) or private.staff_admin_can(p_space,'edit_content')) then raise exception 'Storage usage denied' using errcode='42501';end if;
 return (with ex as materialized (select e.id,e.title,e.course_id,e.version from private.exams e join public.courses c on c.id=e.course_id where c.organization_id=p_space),
  f as materialized (select x.exam_id,x.purpose,x.size_bytes from private.exam_uploads x where x.exam_id in (select id from ex) and x.status='ready'),
  per as materialized (select ex.id,ex.title,ex.course_id,ex.version,
    coalesce(sum(f.size_bytes) filter(where f.purpose='answer'),0) student_bytes,count(f.exam_id) filter(where f.purpose='answer') student_files,
    coalesce(sum(f.size_bytes) filter(where f.purpose<>'answer'),0) teacher_bytes,count(f.exam_id) filter(where f.purpose<>'answer') teacher_files
   from ex left join f on f.exam_id=ex.id group by ex.id,ex.title,ex.course_id,ex.version)
  select jsonb_build_object('studentBytes',coalesce(sum(student_bytes),0),'studentFiles',coalesce(sum(student_files),0),'teacherBytes',coalesce(sum(teacher_bytes),0),'teacherFiles',coalesce(sum(teacher_files),0),
   'examCount',count(*),
   'exams',coalesce((select jsonb_agg(jsonb_build_object('id',p.id,'title',p.title,'courseId',p.course_id,'version',p.version,'studentBytes',p.student_bytes,'studentFiles',p.student_files,'teacherBytes',p.teacher_bytes,'teacherFiles',p.teacher_files) order by p.student_bytes+p.teacher_bytes desc,p.id)
    from (select * from per where student_files+teacher_files>0 order by student_bytes+teacher_bytes desc,id limit 100) p),'[]'::jsonb)) from per);
end $function$;

CREATE OR REPLACE FUNCTION private.homework_storage_usage(p_space uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
 if private.current_app_user_id() is null or not (private.has_org_role(p_space,array['owner','admin']) or private.staff_admin_can(p_space,'edit_content')) then raise exception 'Storage usage denied' using errcode='42501';end if;
 return (with h as materialized (select a.id,a.title,a.course_id,a.version from public.homework_assignments a join public.courses c on c.id=a.course_id where c.organization_id=p_space),
  f as materialized (select x.assignment_id,x.purpose,x.size_bytes from private.homework_uploads x where x.assignment_id in (select id from h) and x.status='ready'),
  per as materialized (select h.id,h.title,h.course_id,h.version,
    coalesce(sum(f.size_bytes) filter(where f.purpose='submission'),0) student_bytes,count(f.assignment_id) filter(where f.purpose='submission') student_files,
    coalesce(sum(f.size_bytes) filter(where f.purpose<>'submission'),0) teacher_bytes,count(f.assignment_id) filter(where f.purpose<>'submission') teacher_files
   from h left join f on f.assignment_id=h.id group by h.id,h.title,h.course_id,h.version)
  select jsonb_build_object('studentBytes',coalesce(sum(student_bytes),0),'studentFiles',coalesce(sum(student_files),0),'teacherBytes',coalesce(sum(teacher_bytes),0),'teacherFiles',coalesce(sum(teacher_files),0),
   'homeworkCount',count(*),
   'homework',coalesce((select jsonb_agg(jsonb_build_object('id',p.id,'title',p.title,'courseId',p.course_id,'version',p.version,'studentBytes',p.student_bytes,'studentFiles',p.student_files,'teacherBytes',p.teacher_bytes,'teacherFiles',p.teacher_files) order by p.student_bytes+p.teacher_bytes desc,p.id)
    from (select * from per where student_files+teacher_files>0 order by student_bytes+teacher_bytes desc,id limit 100) p),'[]'::jsonb)) from per);
end $function$;

CREATE OR REPLACE FUNCTION private.can_view_profile(user_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$ select private.is_active_user() and ($1=(select private.current_app_user_id()) or exists(select 1 from public.organization_memberships m where m.user_id=$1 and (private.has_org_role(m.organization_id,array['owner','admin']) or private.staff_admin_can(m.organization_id,'manage_staff'))) or exists(select 1 from public.enrollments e where e.user_id=$1 and private.can_support_offering(e.offering_id))) $function$;

CREATE OR REPLACE FUNCTION private.my_visible_profiles()
 RETURNS SETOF uuid
 LANGUAGE sql
 STABLE SECURITY DEFINER ROWS 50
 SET search_path TO ''
AS $function$
 with me as materialized (select private.current_app_user_id() id)
 select id from me where id is not null
 union
 select m.user_id from public.organization_memberships m
 where m.organization_id in (select organization_id from private.my_space_roles() where role in ('owner','admin')
   union select x.organization_id from private.my_space_roles() x where private.staff_admin_can(x.organization_id,'manage_staff'))
 union
 select e.user_id from public.enrollments e where e.offering_id in (select private.my_supported_offerings())
$function$;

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
  if not private.can_manage_group(p_group) or private.staff_group_refused(p_group,p_action) then raise exception 'Permission denied' using errcode='42501'; end if;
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
  if not private.can_manage_group(p_group) or private.staff_group_refused(p_group,p_action) then raise exception 'Permission changed' using errcode='42501'; end if;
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
end$function$;

CREATE OR REPLACE FUNCTION private.report_course(p_course uuid, p_month text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare u uuid:=private.report_caller();b record;offs uuid[];res jsonb;editor boolean;
begin
 if p_course is null or not exists(select 1 from public.courses c where c.id=p_course) then raise exception 'Course unavailable' using errcode='42501'; end if;
 editor:=private.can_edit_course(p_course) and private.staff_report_course(p_course);
 offs:=array(select o.id from public.course_offerings o where o.course_id=p_course and (editor or (o.id in (select private.my_supported_offerings()) and private.staff_report_offering(o.id))));
 if not editor and cardinality(offs)=0 then raise exception 'Course unavailable' using errcode='42501'; end if;
 select * into b from private.report_bounds(p_month);
 with f as materialized (select * from private.report_homework(offs,b.lo,b.hi,null,null,false) union all select * from private.report_exams(offs,b.lo,b.hi,null,null,false) where state<>'pending'),
  mods as materialized (select m.id,m.chapter_number,m.title,m.position from public.course_modules m where m.course_id=p_course),
  items as materialized (
   select 'homework'::text kind,f.item_id,f.group_id,f.user_id,f.score,f.maxv,l.module_id from f join public.lessons l on l.id=f.lesson_id where f.kind='homework' and l.module_id in (select id from mods)
   union all
   select 'exam',f.item_id,f.group_id,f.user_id,f.score,f.maxv,m.id from f join private.exams e on e.id=f.item_id
    join mods m on e.covers_all_chapters or exists(select 1 from private.exam_chapters x where x.exam_id=e.id and x.module_id=m.id) where f.kind='exam'),
  per as materialized (select i.module_id,i.group_id,count(*) filter(where i.score is not null)::integer marks,coalesce(sum(i.score),0) sc,coalesce(sum(i.maxv),0) mx from items i group by i.module_id,i.group_id),
  ch as materialized (
   select m.id,m.chapter_number,m.title,m.position,
    (select count(distinct i.item_id) from items i where i.module_id=m.id and i.kind='exam') exams,(select count(distinct i.item_id) from items i where i.module_id=m.id and i.kind='homework') hws,
    (select coalesce(sum(p.sc),0) from per p where p.module_id=m.id) sc,(select coalesce(sum(p.mx),0) from per p where p.module_id=m.id) mx
   from mods m),
  weak as (select c.id from ch c where c.mx>0 and (select count(*) from ch where mx>0)>=2 order by c.sc/c.mx,c.position limit 1)
 select jsonb_build_object('month',b.label,'timezone','Africa/Cairo','from',b.lo,'to',b.hi,
  'firstMonth',(select to_char(min(o.created_at) at time zone 'Africa/Cairo','YYYY-MM') from public.course_offerings o where o.id=any(offs)),
  'groups',coalesce((select jsonb_agg(jsonb_build_object('id',g.id,'name',g.name) order by g.name,g.id) from public.study_groups g where g.offering_id=any(offs) and (g.status='active' or g.id in (select group_id from per where group_id is not null))),'[]'::jsonb),
  'chapters',coalesce((select jsonb_agg(jsonb_build_object('id',c.id,'number',c.chapter_number,'title',c.title,'exams',c.exams,'homework',c.hws,'pct',private.report_pct(c.sc,c.mx),'weakest',c.id in (select id from weak),
     'groups',coalesce((select jsonb_agg(jsonb_build_object('groupId',p.group_id,'pct',private.report_pct(p.sc,p.mx),'marks',p.marks) order by p.group_id nulls last) from per p where p.module_id=c.id and p.mx>0),'[]'::jsonb)) order by c.position,c.id) from ch c),'[]'::jsonb)) into res;
 return res;
end $function$;

CREATE OR REPLACE FUNCTION private.report_attention(p_offering uuid DEFAULT NULL::uuid, p_page integer DEFAULT 0)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare u uuid:=private.report_caller();b record;offs uuid[];res jsonb;
begin
 if p_page is null or p_page not between 0 and 100000 then raise exception 'Invalid page' using errcode='23514'; end if;
 if p_offering is not null then
  if not private.can_support_offering(p_offering) or not private.staff_report_offering(p_offering) then raise exception 'Course unavailable' using errcode='42501'; end if;
  offs:=array[p_offering];
 else
  offs:=array(select o.id from public.course_offerings o join public.courses c on c.id=o.course_id
   where c.organization_id in (select m.organization_id from public.organization_memberships m where m.user_id=u and m.status='active') and o.id in (select private.my_supported_offerings()) and private.staff_report_offering(o.id));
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
end $function$;

CREATE OR REPLACE FUNCTION private.report_groups(p_groups uuid[])
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare u uuid:=private.report_caller();b record;offs uuid[];n integer;res jsonb;
begin
 if p_groups is null or cardinality(p_groups) not between 1 and 100 then raise exception 'Send 1 to 100 Groups' using errcode='23514'; end if;
 select count(*),array_agg(distinct g.offering_id) into n,offs from public.study_groups g where g.id=any(p_groups);
 if n<>(select count(distinct x) from unnest(p_groups) x) or exists(select 1 from public.study_groups g where g.id=any(p_groups) and (g.offering_id not in (select private.my_supported_offerings()) or not private.staff_report_offering(g.offering_id))) then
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
end $function$;

CREATE OR REPLACE FUNCTION private.report_group(p_group uuid, p_month text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare u uuid:=private.report_caller();g public.study_groups;b record;res jsonb;
begin
 select * into g from public.study_groups where id=p_group;
 if g.id is null or not private.can_support_offering(g.offering_id) or not private.staff_report_offering(g.offering_id) then raise exception 'Group unavailable' using errcode='42501'; end if;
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
end $function$;

CREATE OR REPLACE FUNCTION private.report_student(p_student uuid, p_offering uuid, p_month text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare u uuid:=private.report_caller();b record;res jsonb;
begin
 if p_student is null or p_offering is null or not private.can_support_offering(p_offering) or not private.staff_report_offering(p_offering)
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
end $function$;

CREATE OR REPLACE FUNCTION private.support_staff_for(p_org uuid, p_user uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
 select exists(select 1 from public.profiles p where p.id=p_user and p.status='active') and (
 exists(select 1 from private.support_operators x where x.user_id=p_user and x.active) or
 exists(select 1 from public.organization_memberships m where m.organization_id=p_org and m.user_id=p_user and m.status='active' and
 (case when private.staff_is_managed(p_org,p_user) then private.staff_has(p_user,p_org,'handle_support') else (m.role in ('owner','admin') or exists(select 1 from private.organization_support_staff s where s.organization_id=p_org and s.user_id=p_user and s.active)) end)))
$function$;

CREATE OR REPLACE FUNCTION private.emit_support_staff_notice(p_ticket uuid, p_org uuid, p_actor uuid, p_message uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
 SET lock_timeout TO '3s'
AS $function$
declare users uuid[];
begin
 if p_org is null or p_message is null then return;end if;
 select array_agg(x.user_id order by x.user_id) into users from (select m.user_id from public.organization_memberships m where m.organization_id=p_org and m.status='active' and (case when private.staff_is_managed(p_org,m.user_id) then private.staff_has(m.user_id,p_org,'handle_support') else m.role in ('owner','admin') end) and m.user_id<>p_actor order by m.user_id limit private.notification_fanout_limit())x;
 perform private.emit_notification('support-staff:'||p_message,'support_ticket',p_org,p_ticket,users);
end $function$;

CREATE OR REPLACE FUNCTION private.support_command(p_action text, p_ticket uuid, p_version integer, p_request uuid, p_data jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
 SET lock_timeout TO '3s'
AS $function$
declare u uuid:=private.current_app_user_id();t public.support_tickets;previous jsonb;result jsonb;fingerprint text;saved private.support_requests;staff boolean;org uuid;target uuid;msg uuid;page integer:=coalesce((p_data->>'page')::int,0);search text:=coalesce(p_data->>'search','');filter text:=coalesce(p_data->>'filter','ALL');
begin
 if u is null then raise exception 'Sign in required' using errcode='42501';end if;
 if p_data is null or jsonb_typeof(p_data)<>'object' or octet_length(p_data::text)>12000 or page not between 0 and 100000 or length(search)>120 or filter not in ('ALL','OPEN','IN_PROGRESS','RESOLVED') then raise exception 'Invalid input' using errcode='23514';end if;
 if p_action='organizations' then return coalesce((select jsonb_agg(jsonb_build_object('id',id,'name',name)) from public.organizations o where private.support_contact_org(o.id)),'[]'::jsonb);end if;
 if p_action='list' then
  -- A7-14: a staff member listing tickets that belong to somebody else leaves one 'list' audit row for each such ticket on the page (at most one per ticket, actor and 10 minutes,
  -- so a screen that reloads does not fill the table). The requester's own list is not audited.
  insert into private.support_audit(ticket_id,actor_id,action,before_data,after_data)
  select x.id,u,'list','{}'::jsonb,'{}'::jsonb from (select k.id,k.requester_id from public.support_tickets k where private.support_access(k.id) and (filter='ALL' or k.status=filter) and (position(lower(search) in lower(k.subject))>0 or search='') order by k.updated_at desc,k.id limit 25 offset page*25)x
  where x.requester_id<>u and not exists(select 1 from private.support_audit a where a.ticket_id=x.id and a.actor_id=u and a.action='list' and a.created_at>clock_timestamp()-interval '10 minutes');
  return jsonb_build_object('page',page,'rows',coalesce((select jsonb_agg(to_jsonb(x)) from (select k.*,private.support_staff_for(k.organization_id,u) staff from public.support_tickets k where private.support_access(k.id) and (filter='ALL' or k.status=filter) and (position(lower(search) in lower(k.subject))>0 or search='') order by k.updated_at desc,k.id limit 25 offset page*25)x),'[]'::jsonb));
 end if;
 if p_action='get' then
  if not private.support_access(p_ticket) then raise exception 'Ticket unavailable' using errcode='42501';end if;
  select * into t from public.support_tickets where id=p_ticket;
  -- A7-14: a staff member opening somebody else's ticket is recorded (every read, a page of messages included).
  if t.requester_id<>u then insert into private.support_audit(ticket_id,actor_id,action,before_data,after_data) values(t.id,u,'get','{}'::jsonb,'{}'::jsonb);end if;
  return jsonb_build_object('ticket',to_jsonb(t),'staff',private.support_staff_for(t.organization_id,u),'messages',coalesce((select jsonb_agg(to_jsonb(x)) from (select m.id,m.body,m.created_at,m.staff,m.sender_id=u mine,coalesce(p.display_name,'Learner') sender_name from public.support_messages m join public.profiles p on p.id=m.sender_id where m.ticket_id=t.id order by m.created_at desc,m.id limit 25 offset page*25)x),'[]'::jsonb),'page',page,'assignees',case when private.support_staff_for(t.organization_id,u) then coalesce((select jsonb_agg(jsonb_build_object('id',p.id,'name',p.display_name)) from public.profiles p where p.status='active' and p.id in (
   select o.user_id from private.support_operators o where o.active
   union select m.user_id from public.organization_memberships m where m.organization_id=t.organization_id and m.status='active'
    and (case when private.staff_is_managed(m.organization_id,m.user_id) then private.staff_has(m.user_id,m.organization_id,'handle_support') else (m.role in ('owner','admin') or exists(select 1 from private.organization_support_staff s where s.organization_id=m.organization_id and s.user_id=m.user_id and s.active)) end))),'[]'::jsonb) else '[]'::jsonb end);
 end if;
 if p_request is null then raise exception 'Request ID required' using errcode='23514';end if;
 -- Serialize per actor before locking a ticket, including the rate-limit check.
 perform pg_advisory_xact_lock(hashtextextended('support-actor:'||u,0));
 perform pg_advisory_xact_lock(hashtextextended(u||':'||p_request,0));
 fingerprint:=encode(sha256(convert_to(jsonb_build_array(p_action,p_ticket,p_version,p_data)::text,'UTF8')),'hex');
 select * into saved from private.support_requests where actor_id=u and request_id=p_request;
 if found then if saved.fingerprint<>fingerprint then raise exception 'Request ID reused' using errcode='23514';end if;return saved.result;end if;
 if p_action='create' then
  perform pg_advisory_xact_lock(hashtextextended('support:'||u,0));
  if (select count(*) from public.support_tickets where requester_id=u and created_at>clock_timestamp()-interval '1 hour')>=5 then raise exception 'Ticket rate limit' using errcode='PT429';end if;
  org:=(p_data->>'organizationId')::uuid;if not private.support_contact_org(org) then raise exception 'Organization unavailable' using errcode='42501';end if;
  insert into public.support_tickets(organization_id,requester_id,category,subject,response_due_at) values(org,u,p_data->>'category',btrim(p_data->>'subject'),clock_timestamp()+interval '48 hours') returning * into t;
  insert into public.support_messages(ticket_id,sender_id,staff,body) values(t.id,u,false,btrim(p_data->>'body')) returning id into msg;
  perform private.emit_support_staff_notice(t.id,t.organization_id,u,msg); -- A7-13
  previous:='{}';
 else
  if not private.support_access(p_ticket) then raise exception 'Ticket unavailable' using errcode='42501';end if;
  select * into t from public.support_tickets where id=p_ticket for update;
  if not private.support_access(t.id) then raise exception 'Permission changed' using errcode='42501';end if;
  if p_version is distinct from t.version then raise exception 'Stale ticket' using errcode='PT409';end if;
  previous:=to_jsonb(t);staff:=private.support_staff_for(t.organization_id,u) and t.requester_id<>u;
  if p_action='reply' then
   if (select count(*) from public.support_messages where sender_id=u and created_at>clock_timestamp()-interval '1 hour')>=60 then raise exception 'Message rate limit' using errcode='PT429';end if;
   insert into public.support_messages(ticket_id,sender_id,staff,body) values(t.id,u,staff,btrim(p_data->>'body')) returning id into msg;
   update public.support_tickets set last_message_at=clock_timestamp(),status=case when staff then 'IN_PROGRESS' when status='RESOLVED' then 'OPEN' else status end,response_due_at=case when staff then null else clock_timestamp()+interval '48 hours' end,first_staff_response_at=case when staff then coalesce(first_staff_response_at,clock_timestamp()) else first_staff_response_at end where id=t.id;
   if staff then perform private.emit_notification('support:'||msg,'support_reply',t.organization_id,t.id,array[t.requester_id]);
   else perform private.emit_support_staff_notice(t.id,t.organization_id,u,msg);end if; -- A7-13: the requester's own reply tells the space's owners and admins
  elsif p_action='status' then
   if not staff and p_data->>'status' not in ('OPEN','RESOLVED') then raise exception 'Staff required' using errcode='42501';end if;
   update public.support_tickets set status=p_data->>'status',response_due_at=case when p_data->>'status'='OPEN' then clock_timestamp()+interval '48 hours' when p_data->>'status'='RESOLVED' then null else response_due_at end where id=t.id;
  elsif p_action='assign' then
   target:=(p_data->>'userId')::uuid;
   if not staff or (target is not null and not private.support_staff_for(t.organization_id,target)) then raise exception 'Assignment denied' using errcode='42501';end if;
   update public.support_tickets set assigned_to=target where id=t.id;
  else raise exception 'Unknown action' using errcode='23514';end if;
  update public.support_tickets set version=version+1,updated_at=clock_timestamp() where id=t.id returning * into t;
 end if;
 insert into private.support_audit(ticket_id,actor_id,action,before_data,after_data) values(t.id,u,p_action,previous,to_jsonb(t));
 result:=jsonb_build_object('id',t.id,'version',t.version);
 insert into private.support_requests(actor_id,request_id,fingerprint,result) values(u,p_request,fingerprint,result);return result;
end $function$;

CREATE OR REPLACE FUNCTION private.student_link_issuer(p_offering uuid, p_user uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
 select exists(select 1 from public.course_offerings o join public.courses c on c.id=o.course_id join public.organizations g on g.id=c.organization_id and g.status='active'
 join public.profiles p on p.id=p_user and p.status='active' join public.organization_memberships m on m.organization_id=g.id and m.user_id=p_user and m.status='active'
 where o.id=p_offering and case when private.staff_is_managed(g.id,p_user) then private.staff_user_can_offering(p_user,o.id,'manage_students') else (m.role in ('owner','admin') or exists(select 1 from public.course_staff s where s.course_id=c.id and s.user_id=p_user and s.role in ('owner','instructor')) or exists(select 1 from public.offering_staff s where s.offering_id=o.id and s.user_id=p_user and s.role='instructor')) end)
$function$;

CREATE OR REPLACE FUNCTION private.demo_fill_core(p_org uuid, p_actor uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
 SET lock_timeout TO '3s'
AS $function$
declare
 v_owner uuid; v_day timestamp; crs_a uuid; crs_b uuid; mod_id uuid; off_id uuid; g1 uuid; g2 uuid; s uuid; i integer; j integer;
 groups_ uuid[]; fin_ uuid[] := '{}'; dra_ uuid[] := '{}'; g uuid; gi integer; n integer; sn integer := 0; st timestamptz; dur interval;
 pid uuid; eid uuid; mid uuid; a_status text; a_marked boolean; les_pub uuid; ev uuid; k integer; titles_ text[];
 n_courses integer := 0; n_lessons integer := 0; n_groups integer := 0; n_sessions integer := 0; n_students integer := 0;
 les_ uuid[] := '{}'; studs_ uuid[] := '{}'; hw_ uuid[]; hw_at timestamptz; dl timestamptz; sub_ uuid; nxt uuid; hw_row uuid; st_ text;
 mag_ uuid; les_review uuid; lc_ uuid; lc_at timestamptz;
 ex_ uuid[]; ex_day date; at_ uuid; n_exams integer := 5; win_open timestamptz; win_close timestamptz; gx uuid; sx uuid; rr uuid;
begin
 perform 1 from private.demo_spaces where organization_id=p_org for update;
 if not found then raise exception 'This space is not marked as a demo space' using errcode='PT409'; end if;
 if exists(select 1 from private.demo_spaces where organization_id=p_org and filled_at is not null) then
  raise exception 'Demo data is already present. Clear it first.' using errcode='PT409'; end if;
 select user_id into v_owner from public.organization_memberships
  where organization_id=p_org and role='owner' and status='active' order by joined_at nulls last limit 1;
 if v_owner is null then raise exception 'The teacher has not accepted the invitation yet' using errcode='PT409'; end if;
 if private.space_has_real_students(p_org) then
  raise exception 'A space with enrolled students cannot receive demo data' using errcode='PT409'; end if;
 v_day := date_trunc('day', now() at time zone 'Africa/Cairo');

 -- Courses: A (published) and B (draft). Seed version 4: A has the board's tree, three chapters with 3, 2 and 0 lessons, the first lesson of a chapter published and
 -- the others draft; B has no chapters, so the empty Content section can be tried. The type and the number come from the trigger, like a chapter a teacher adds.
 insert into public.courses(organization_id,title,slug,status,visibility,created_by)
  values(p_org,'Demo · Physics, Third Secondary','demo-physics','published','private',v_owner) returning id into crs_a;
 perform private.demo_track(p_org,'courses','courses',crs_a);
 insert into public.courses(organization_id,title,slug,status,visibility,created_by)
  values(p_org,'Demo · Chemistry, Second Secondary','demo-chemistry','draft','private',v_owner) returning id into crs_b;
 perform private.demo_track(p_org,'courses','courses',crs_b);
 n_courses := 2;
 for i in 0..2 loop
  insert into public.course_modules(course_id,title,position)
   values(crs_a,(array['Electric current','Magnetism','Electromagnetic induction'])[i+1],i) returning id into mod_id;
  perform private.demo_track(p_org,'courses','course_modules',mod_id);
  titles_ := case i when 0 then array['Ohm''s law','Resistors in series and parallel','Kirchhoff''s laws'] when 1 then array['Magnetic field of a wire','Force on a wire'] else '{}'::text[] end;
  for j in 1..cardinality(titles_) loop
   insert into public.lessons(module_id,title,position,status) values(mod_id,titles_[j],j-1,case when j=1 then 'published' else 'draft' end) returning id into s;
   perform private.demo_track(p_org,'courses','lessons',s); n_lessons := n_lessons+1; les_ := les_||s;
   if les_pub is null and j=1 then les_pub := s; end if;
  end loop;
 end loop;
 insert into public.course_offerings(course_id,name,delivery_mode,status)
  values(crs_a,'Demo offering','blended','active') returning id into off_id;
 perform private.demo_track(p_org,'courses','course_offerings',off_id);

 -- Groups with upcoming sessions (Cairo wall time): one at a centre, one online; one session is cancelled.
 insert into public.study_groups(offering_id,name,mode,location,created_by)
  values(off_id,'Demo Group 1','center','Demo centre, room 1',v_owner) returning id into g1;
 perform private.demo_track(p_org,'groups','study_groups',g1);
 insert into public.study_groups(offering_id,name,mode,created_by)
  values(off_id,'Demo Group 2','online',v_owner) returning id into g2;
 perform private.demo_track(p_org,'groups','study_groups',g2);
 n_groups := 2; groups_ := array[g1,g2];
 insert into public.group_staff(group_id,user_id) values(g1,v_owner),(g2,v_owner);
 perform private.demo_track(p_org,'groups','group_staff',g1);
 perform private.demo_track(p_org,'groups','group_staff',g2);
 for i in 1..3 loop
  insert into public.group_sessions(group_id,title,starts_at,ends_at,original_starts_at,original_ends_at,mode,location,created_by,updated_by,cancelled,cancellation_reason)
   select g1,'Demo session '||i,t,t+interval '90 minutes',t,t+interval '90 minutes','center','Demo centre, room 1',v_owner,v_owner,(i=2),case when i=2 then 'Demo cancellation' else '' end
   from (select ((v_day + make_interval(days => i*2+1) + interval '18 hours') at time zone 'Africa/Cairo') as t) x returning id into s;
  perform private.demo_track(p_org,'groups','group_sessions',s); n_sessions := n_sessions+1;
 end loop;
 for i in 1..2 loop
  insert into public.group_sessions(group_id,title,starts_at,ends_at,original_starts_at,original_ends_at,mode,location,created_by,updated_by)
   select g2,'Demo session '||i,t,t+interval '60 minutes',t,t+interval '60 minutes','online','',v_owner,v_owner
   from (select ((v_day + make_interval(days => i*3) + interval '20 hours') at time zone 'Africa/Cairo') as t) x returning id into s;
  perform private.demo_track(p_org,'groups','group_sessions',s); n_sessions := n_sessions+1;
 end loop;

 -- Seed version 2, attendance: per Group one finalized and one draft past Session. Their list of students is saved (roster_at) with the
 -- students below, so Take attendance opens them as they are.
 for gi in 1..2 loop
  g := groups_[gi]; dur := case when gi=1 then interval '90 minutes' else interval '60 minutes' end;
  for j in 1..2 loop
   st := ((v_day - make_interval(days => case when j=1 then 9-gi+1 else 3-gi end) + case when gi=1 then interval '18 hours' else interval '20 hours' end) at time zone 'Africa/Cairo');
   insert into public.group_sessions(group_id,title,starts_at,ends_at,original_starts_at,original_ends_at,mode,location,created_by,updated_by,attendance_state,roster_at)
    values(g,'Demo earlier session '||j,st,st+dur,st,st+dur,case when gi=1 then 'center' else 'online' end,case when gi=1 then 'Demo centre, room 1' else '' end,
     v_owner,v_owner,case when j=1 then 'finalized' else 'draft' end,st+dur) returning id into s;
   perform private.demo_track(p_org,'attendance','group_sessions',s); n_sessions := n_sessions+1;
   if j=1 then fin_ := fin_||s; else dra_ := dra_||s; end if;
  end loop;
 end loop;

 -- Seed version 2, students: 14 per Group, named plainly, enrolled in the one offering, members of their Group, with attendance on the
 -- two past Sessions. Finalized: every student marked (every fourth absent). Draft: the first eight marked, the rest not marked yet.
 for gi in 1..2 loop
  g := groups_[gi];
  for n in 1..14 loop
   sn := sn+1;
   insert into public.profiles(id,display_name) values(gen_random_uuid(),'Demo Student '||sn) returning id into pid;
   perform private.demo_track(p_org,'students','profiles',pid); studs_ := studs_||pid;
   insert into public.enrollments(offering_id,user_id,status,enrolled_at,source,created_by)
    values(off_id,pid,'active',now()-interval '60 days','demo',v_owner) returning id into eid;
   perform private.demo_track(p_org,'students','enrollments',eid);
   insert into public.group_memberships(group_id,offering_id,user_id,enrollment_id,starts_at,created_by)
    values(g,off_id,pid,eid,now()-interval '60 days',v_owner) returning id into mid;
   perform private.demo_track(p_org,'students','group_memberships',mid);
   n_students := n_students+1;
   a_status := case when n%4=0 then 'absent' else 'attended' end;
   insert into public.session_attendance(session_id,user_id,membership_id,status,updated_by) values(fin_[gi],pid,mid,a_status,v_owner);
   a_marked := n<=8;
   insert into public.session_attendance(session_id,user_id,membership_id,status,updated_by)
    values(dra_[gi],pid,mid,case when a_marked then a_status else 'not_marked' end,case when a_marked then v_owner end);
  end loop;
 end loop;

 -- Seed version 5, homework, in the published Physics course (the whole course gets it). Every state the board shows:
 --   1. Kirchhoff's laws (draft lesson): a draft.
 --   2. Ohm's law: open, deadline in 4 days, late allowed, fix mistakes with 2 tries, solutions after the deadline. Students 1-10 handed
 --      in: 1-5 waiting, 6-8 corrected and not released, 9 released and now on try 2 (a draft with one kept answer), 10 handed in try 2.
 --   3. Ohm's law: closed 3 days ago, late allowed, one time, solutions after hand-in. Students 1-26 handed in (25 and 26 late), 27 and
 --      28 missing: 1-9 waiting, 10-21 corrected and not released, 22-26 released.
 --   4. Magnetic field of a wire: closed 10 days ago, from zero with 2 tries, solutions after the deadline. Students 1-20, all released,
 --      each with a typed answer (seed version 12: no photo rows, a photo needs a stored file).
 hw_ := private.demo_homework_make(p_org,v_owner,crs_a,off_id,les_[3],'Kirchhoff''s laws practice','draft',((v_day+interval '7 days'+interval '20 hours') at time zone 'Africa/Cairo'),false,'from_zero',3,'after_deadline');
 dl := ((v_day+interval '4 days'+interval '20 hours') at time zone 'Africa/Cairo');
 hw_ := private.demo_homework_make(p_org,v_owner,crs_a,off_id,les_[1],'Ohm''s law: practice set','published',dl,true,'fix_mistakes',2,'after_deadline');
 for i in 1..10 loop
  st_ := case when i<=5 then 'waiting' when i<=8 then 'corrected' else 'released' end;
  hw_at := now()-make_interval(hours => 2+i*3);
  sub_ := private.demo_homework_try(p_org,v_owner,hw_,studs_[i],1,hw_at,false,case when i=10 then 'corrected' else st_ end,case when i=9 then 1 else i end,false);
  if i=9 then
   -- Try 2 started: the right textbook answer is kept and cannot change.
   insert into public.homework_submissions(assignment_id,user_id,number,status,revision,created_at,updated_at)
    values(hw_[1],studs_[i],2,'draft',1,now()-interval '30 minutes',now()-interval '30 minutes') returning id into nxt;
   perform private.demo_track(p_org,'homework','homework_submissions',nxt);
   insert into public.homework_responses(submission_id,question_id,response) select nxt,r.question_id,r.response from public.homework_responses r where r.submission_id=sub_ and r.question_id=hw_[2] returning id into hw_row;
   perform private.demo_track(p_org,'homework','homework_responses',hw_row);
   insert into private.homework_carried(submission_id,question_id,source_submission_id) values(nxt,hw_[2],sub_);
  elsif i=10 then
   nxt := private.demo_homework_try(p_org,v_owner,hw_,studs_[i],2,now()-interval '1 hour',false,'waiting',2,false);
  end if;
 end loop;
 dl := ((v_day-interval '3 days'+interval '20 hours') at time zone 'Africa/Cairo');
 hw_ := private.demo_homework_make(p_org,v_owner,crs_a,off_id,les_[1],'Ohm''s law: textbook page 34','published',dl,true,'one_time',1,'after_hand_in');
 for i in 1..26 loop
  st_ := case when i<=9 then 'waiting' when i<=21 then 'corrected' else 'released' end;
  hw_at := case when i>=25 then dl+make_interval(hours => i-23) else dl-make_interval(hours => 2+i*2) end;
  sub_ := private.demo_homework_try(p_org,v_owner,hw_,studs_[i],1,hw_at,i>=25,st_,i,false);
 end loop;
 dl := ((v_day-interval '10 days'+interval '20 hours') at time zone 'Africa/Cairo');
 hw_ := private.demo_homework_make(p_org,v_owner,crs_a,off_id,les_[4],'Magnetic field of a wire','published',dl,false,'from_zero',2,'after_deadline');
 for i in 1..20 loop
  sub_ := private.demo_homework_try(p_org,v_owner,hw_,studs_[i],1,dl-make_interval(hours => 3+i*2),false,'released',i,true);
 end loop;

 -- Seed version 6, a lesson with homework and no parts (DECISIONS.md, "A lesson is never tethered to one of its components"), so the student
 -- lesson page addressed by the lesson id and correcting can be tried. "Magnetism review" is the third lesson of Magnetism, published, with no
 -- part, video, content item or cover. Its homework (a blank-answer question, a choice question and an essay) closed yesterday at 20:00 Cairo,
 -- late hand-ins allowed, one time, solutions after hand-in. Students 1-14 handed in, 15-28 are missing:
 --   1-5 waiting (1, 2 and 4 with a photo; student 1's photo deleted to free space), 6-9 corrected and not released (for "Release N grades"),
 --   10-12 released, 13-14 handed in late and waiting ("Missed the deadline").
 select m.id into mag_ from public.course_modules m where m.course_id=crs_a and m.position=1;
 insert into public.lessons(module_id,title,position,status) values(mag_,'Magnetism review',2,'published') returning id into les_review;
 perform private.demo_track(p_org,'courses','lessons',les_review); n_lessons := n_lessons+1; les_ := les_||les_review;
 dl := ((v_day-interval '1 day'+interval '20 hours') at time zone 'Africa/Cairo');
 hw_ := private.demo_homework_make(p_org,v_owner,crs_a,off_id,les_review,'Magnetism review homework','published',dl,true,'one_time',1,'after_hand_in');
 for i in 1..14 loop
  st_ := case when i<=5 or i>=13 then 'waiting' when i<=9 then 'corrected' else 'released' end;
  hw_at := case when i>=13 then dl+make_interval(hours => i-11) else dl-make_interval(hours => 1+i) end;
  sub_ := private.demo_homework_try(p_org,v_owner,hw_,studs_[i],1,hw_at,i>=13,st_,i,i in (1,2,4));
 end loop;
 -- Student 1's photo was removed to free space: the one upload row stays 'deleted' (as Delete images leaves it; a deleted photo has no file, so nothing is missing);
 -- the answer and marks are kept. Seed version 12 adds no other photo row.
 select s.id,s.submitted_at into sub_,hw_at from public.homework_submissions s where s.assignment_id=hw_[1] and s.user_id=studs_[1] and s.number=1;
 nxt := gen_random_uuid();
 insert into private.homework_uploads(id,assignment_id,uploaded_by,submission_id,purpose,name,mime,path,status,size_bytes,sha256,pages,expires_at,created_at,deleted_at)
  values(nxt,hw_[1],studs_[1],sub_,'submission','Demo photo 1.jpg','image/jpeg',hw_[1]::text||'/'||nxt::text||'/resource.jpg','deleted',1000000+(1*104729)%1000000,md5(nxt::text)||md5(sub_::text),1,hw_at,hw_at-interval '20 minutes',now()-interval '1 hour');
 perform private.demo_track(p_org,'homework','homework_uploads',nxt);
 insert into public.homework_submission_files(submission_id,question_id,upload_id) values(sub_,hw_[4],nxt) returning id into hw_row;
 perform private.demo_track(p_org,'homework','homework_submission_files',hw_row);

 -- Seed version 7, exams, in the published Physics course (the whole course gets them). Online: 4 questions (a choice, several choices, a number, an
 -- essay with text and a photo allowed), 12 points, 30 minutes. Paper: out of 50. Students 1-14 are in Demo Group 1, 15-28 in Demo Group 2.
 --   1. "Electric current: quiz (open now)": Group 1's window runs from an hour before the fill to three hours after it (students 1-3 handed in,
 --      4 and 5 are still working, 6-14 have not started); Group 2's window is its next session. Fix mistakes (a second try inside the window).
 --   2. "Electric current: mid-term (closed)": both windows closed (3 and 2 days ago); students 1-12 and 15-26 handed in; essays are waiting for
 --      most, every third one is corrected and not released.
 --   3. "Magnetism: unit test (released)": both windows closed 9 days ago; students 1-20 handed in, all corrected and released, so answer review is open.
 --   4. "Electromagnetic induction: quiz (upcoming)": each Group's window is its next session.
 --   5. "Electricity: paper exam": out of 50, held two days ago: students 1-9 and 15-22 have a mark (1-4 released), student 10 is Absent, the rest are missing.
 ex_day := (now() at time zone 'Africa/Cairo')::date;
 ex_ := private.demo_exam_make(p_org,v_owner,crs_a,off_id,'Electric current: quiz (open now)',30,'fix_mistakes',ex_day,now()-interval '2 hours');
 win_open := now()-interval '1 hour'; win_close := now()+interval '3 hours';
 insert into private.exam_group_windows(exam_id,group_id,source,custom_opens_at,custom_closes_at,updated_by) values(ex_[1],g1,'custom',win_open,win_close,v_owner);
 select x.id into sx from public.group_sessions x where x.group_id=g2 and not x.cancelled and x.starts_at>=now() order by x.starts_at,x.id limit 1;
 insert into private.exam_group_windows(exam_id,group_id,source,session_id,updated_by) values(ex_[1],g2,'auto',sx,v_owner);
 for i in 1..5 loop
  at_ := private.demo_exam_try(p_org,ex_,studs_[i],g1,1,case when i<=3 then now()-make_interval(mins => 50-i) else now()-make_interval(mins => 15-i) end,30,i<=3,i);
 end loop;

 ex_ := private.demo_exam_make(p_org,v_owner,crs_a,off_id,'Electric current: mid-term (closed)',30,'one_time',ex_day-3,now()-interval '4 days');
 insert into private.exam_group_windows(exam_id,group_id,source,custom_opens_at,custom_closes_at,updated_by) values
  (ex_[1],g1,'custom',now()-interval '3 days 2 hours',now()-interval '3 days',v_owner),(ex_[1],g2,'custom',now()-interval '2 days 2 hours',now()-interval '2 days',v_owner);
 for i in 1..28 loop
  if (i<=12) or (i>=15 and i<=26) then
   at_ := private.demo_exam_try(p_org,ex_,studs_[i],case when i<=14 then g1 else g2 end,1,
    case when i<=14 then now()-interval '3 days 90 minutes'+make_interval(mins => i) else now()-interval '2 days 90 minutes'+make_interval(mins => i-14) end,30,true,i);
   if i%3=0 then perform private.demo_exam_correct(at_,(i%9)::numeric/2); end if;
  end if;
 end loop;

 ex_ := private.demo_exam_make(p_org,v_owner,crs_a,off_id,'Magnetism: unit test (released)',30,'one_time',ex_day-10,now()-interval '11 days');
 insert into private.exam_group_windows(exam_id,group_id,source,custom_opens_at,custom_closes_at,updated_by) values
  (ex_[1],g1,'custom',now()-interval '9 days 2 hours',now()-interval '9 days',v_owner),(ex_[1],g2,'custom',now()-interval '9 days 2 hours',now()-interval '9 days',v_owner);
 for i in 1..20 loop
  at_ := private.demo_exam_try(p_org,ex_,studs_[i],case when i<=14 then g1 else g2 end,1,now()-interval '9 days 90 minutes'+make_interval(mins => i),30,true,i);
  perform private.demo_exam_correct(at_,((i*3)%9)::numeric/2);
  update private.exam_results set released_at=now()-interval '8 days',released_by=v_owner where exam_id=ex_[1] and user_id=studs_[i];
 end loop;

 ex_ := private.demo_exam_make(p_org,v_owner,crs_a,off_id,'Electromagnetic induction: quiz (upcoming)',30,'one_time',ex_day,now()-interval '1 hour');
 foreach gx in array groups_ loop
  select x.id into sx from public.group_sessions x where x.group_id=gx and not x.cancelled and x.starts_at>=now() order by x.starts_at,x.id limit 1;
  insert into private.exam_group_windows(exam_id,group_id,source,session_id,updated_by) values(ex_[1],gx,'auto',sx,v_owner);
 end loop;

 -- The paper exam: no windows, no tries; a result row per student with a mark (the mark is also the score), Absent, or none.
 at_ := gen_random_uuid();
 insert into private.exams(id,family_id,course_id,offering_id,kind,title,status,published_at,max_marks,held_on,created_by,revision)
  values(at_,at_,crs_a,off_id,'paper','Electricity: paper exam','published',now()-interval '1 day',50,ex_day-2,v_owner,1);
 perform private.demo_track(p_org,'exams','exams',at_);
 for i in 1..22 loop
  if i<=9 or i>=15 then
   insert into private.exam_results(exam_id,user_id,paper_mark,status,score,max_score,released_at,released_by,updated_by)
    values(at_,studs_[i],20+((i*7)%25)+case when i%2=0 then 0.5 else 0 end,'corrected',20+((i*7)%25)+case when i%2=0 then 0.5 else 0 end,50,
     case when i<=4 then now()-interval '1 day' end,case when i<=4 then v_owner end,v_owner) returning id into rr;
  elsif i=10 then
   insert into private.exam_results(exam_id,user_id,absent,status,max_score,updated_by) values(at_,studs_[i],true,'corrected',50,v_owner) returning id into rr;
  else rr := null;
  end if;
  if rr is not null then perform private.demo_track(p_org,'exams','exam_results',rr); end if;
 end loop;


 -- Seed version 9, live_class (migration 20261119120000_live_class.sql). Demo Group 2 is online with no link, so it is an EduLabs class.
 -- (1) Group 2's draft earlier Session was held as an EduLabs class: started by the teacher at its start time, and students 17 to 26 (3rd to
 --     12th of the Group) opened it. Take attendance shows them as "Joined online" and saves the joined ones still not marked (students 23
 --     to 26) as Present; students 18 and 22 joined but stay Absent (a mark is never overwritten); 27 and 28 neither joined nor are marked.
 -- (2) A class the teacher can start now: a one-off Group 2 Session that starts 5 minutes after the fill and lasts an hour. Not started.
 select x.starts_at into lc_at from public.group_sessions x where x.id=dra_[2];
 insert into private.live_class_rooms(session_id,room,started_by,started_at)
  values(dra_[2],replace(gen_random_uuid()::text,'-','')||replace(gen_random_uuid()::text,'-',''),v_owner,lc_at);
 perform private.demo_track(p_org,'live_class','live_class_rooms',dra_[2]);
 insert into private.live_class_joins(session_id,user_id,staff,first_at,last_at) values(dra_[2],v_owner,true,lc_at,lc_at) returning id into lc_;
 perform private.demo_track(p_org,'live_class','live_class_joins',lc_);
 for i in 17..26 loop
  insert into private.live_class_joins(session_id,user_id,staff,first_at,last_at)
   values(dra_[2],studs_[i],false,lc_at+make_interval(mins => i-16),lc_at+make_interval(mins => i-16)) returning id into lc_;
  perform private.demo_track(p_org,'live_class','live_class_joins',lc_);
 end loop;
 insert into public.group_sessions(group_id,title,starts_at,ends_at,original_starts_at,original_ends_at,mode,location,exception,created_by,updated_by)
  values(g2,'Demo live class',now()+interval '5 minutes',now()+interval '65 minutes',now()+interval '5 minutes',now()+interval '65 minutes','online','',true,v_owner,v_owner)
  returning id into lc_;
 perform private.demo_track(p_org,'live_class','group_sessions',lc_); n_sessions := n_sessions+1;

 -- Seed version 10 (helper): the space's teacher sees the first-run walkthrough again on the next sign-in after a Fill.
 delete from public.user_walkthroughs w using public.organization_memberships m
  where m.organization_id=p_org and m.role='owner' and m.status='active' and w.user_id=m.user_id and w.walkthrough='first_run';

 -- Seed version 11 (student move): Demo Student 14 moved from Demo Group 1 to Demo Group 2 fourteen days before the Fill, recorded as a real move
 -- is. The dated history after that day follows: their marks on Group 1's two saved Sessions move to Group 2's, their Magnetism try counts for Group 2.
 pid := studs_[14]; st := now()-interval '14 days';
 select m.id,m.enrollment_id into mid,eid from public.group_memberships m where m.group_id=g1 and m.user_id=pid and m.ends_at is null;
 update public.group_memberships set ends_at=st where id=mid;
 insert into public.group_memberships(group_id,offering_id,user_id,enrollment_id,starts_at,created_by)
  values(g2,off_id,pid,eid,st,v_owner) returning id into mid;
 perform private.demo_track(p_org,'student_move','group_memberships',mid);
 delete from public.session_attendance where user_id=pid and session_id in (fin_[1],dra_[1]);
 insert into public.session_attendance(session_id,user_id,membership_id,status,updated_by)
  values(fin_[2],pid,mid,'attended',v_owner),(dra_[2],pid,mid,'not_marked',null);
 update private.exam_attempts a set window_group_id=g2 from private.exams x
  where x.id=a.exam_id and x.offering_id=off_id and x.title='Magnetism: unit test (released)' and a.user_id=pid;
 update public.study_groups set version=version+1,updated_at=clock_timestamp() where id in (g1,g2);
 insert into private.group_audit(group_id,actor_id,action,reason,after_data,created_at) values
  (g1,v_owner,'transfer','Moved to the online Group for the evening timetable',jsonb_build_object('input',jsonb_build_object('userId',pid,'targetGroupId',g2)),st),
  (g2,v_owner,'transfer_in','Moved to the online Group for the evening timetable',jsonb_build_object('userId',pid,'from',g1),st);

 -- Seed version 12 (A8-10), notifications: three notices for demo students, each pointing at a real demo row, so the link opens for that student: the first
 -- published lesson, the released result of "Magnetism: unit test (released)" and the released correction of "Magnetic field of a wire", all of Demo Student 1.
 -- The owner's bell gets none (version 3 to 11 sent five to the real teacher, three of them aimed at a Group). The support_reply and account_approved notices
 -- are dropped: a demo space has no support ticket to open, and account_approved never opens anything. They are inserted directly (never through
 -- private.emit_notification), so no push delivery is queued. Every key starts with 'demo:<org id>:', which Clear removes with the demo students' notices.
 for k in 1..3 loop
  insert into private.notification_events(event_key,event_type,organization_id,resource_id)
   values('demo:'||p_org::text||':notification:'||k::text,(array['lesson_published','exam_released','homework_released'])[k],p_org,
    case k when 1 then les_pub
     when 2 then (select r.id from private.exam_results r join private.exams x on x.id=r.exam_id where x.offering_id=off_id and x.title='Magnetism: unit test (released)' and r.user_id=studs_[1] and r.released_at is not null)
     else (select s.id from public.homework_submissions s join public.homework_assignments h on h.id=s.assignment_id where h.offering_id=off_id and h.title='Magnetic field of a wire' and s.user_id=studs_[1] and s.number=1) end)
   returning id into ev;
  insert into public.notifications(event_id,recipient_id,event_type,in_app,created_at)
   values(ev,studs_[1],(array['lesson_published','exam_released','homework_released'])[k],true,now()-make_interval(hours => k*5));
 end loop;


 -- Seed version 13 (staff permissions): a co-teacher, a helper of course A and an admin who does not manage staff, none of whom can sign in,
 -- and one invitation nobody can open (only a random hash is stored).
 for k in 1..3 loop
  insert into public.profiles(id,display_name) values(gen_random_uuid(),(array['Demo Co-teacher','Demo Helper','Demo Admin'])[k]) returning id into pid;
  insert into public.organization_memberships(organization_id,user_id,role,status,joined_at)
   values(p_org,pid,(array['teacher','assistant','admin'])[k],'active',now()) returning id into mid;
  perform private.demo_track(p_org,'staff','organization_memberships',mid);
  perform private.staff_write(p_org,pid,private.staff_shape(case k
    when 1 then '{"preset":"co_teacher"}'::jsonb
    when 2 then '{"preset":"helper","scope":"assigned"}'::jsonb
    else '{"preset":"admin","switches":{"manageStaff":false}}'::jsonb end,null),v_owner);
  if k=2 then insert into public.course_staff(course_id,user_id,role) values(crs_a,pid,'assistant'); end if;
 end loop;
 insert into private.staff_invitations(organization_id,email,role,preset,scope,switches,token_hash,created_by)
  values(p_org,'demo.assistant@example.invalid','assistant','helper','space',private.staff_preset('helper')->'switches',
   sha256(convert_to(gen_random_uuid()::text||gen_random_uuid()::text,'UTF8')),v_owner) returning id into mid;
 perform private.demo_track(p_org,'staff','staff_invitations',mid);

 update private.demo_spaces set seed_version=13,filled_at=clock_timestamp() where organization_id=p_org;
 perform private.write_platform_audit(p_actor,'demo.fill','organization',p_org,p_org,
  jsonb_build_object('seedVersion',13,'courses',n_courses,'lessons',n_lessons,'groups',n_groups,'sessions',n_sessions,'students',n_students,'notifications',3,'homework',5,'exams',n_exams));
 return jsonb_build_object('seedVersion',13,'courses',n_courses,'lessons',n_lessons,'groups',n_groups,'sessions',n_sessions,'students',n_students,'homework',5,'exams',n_exams);
end $function$;

CREATE OR REPLACE FUNCTION private.platform_demo_status(p_org uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
 if private.current_app_user_id() is null or not private.is_platform_admin() then raise exception 'Platform administration denied' using errcode='42501'; end if;
 return coalesce((select jsonb_build_object('demo',true,'filled',d.filled_at is not null,'seedVersion',d.seed_version,'filledAt',d.filled_at,
   'filledDaysAgo',case when d.filled_at is not null then greatest(0,floor(extract(epoch from (clock_timestamp()-d.filled_at))/86400))::integer end,
   'latestSeedVersion',13) from private.demo_spaces d where d.organization_id=p_org),jsonb_build_object('demo',false,'filled',false,'latestSeedVersion',13));
end $function$;

CREATE OR REPLACE FUNCTION private.demo_clear_core(p_org uuid, p_actor uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
 SET lock_timeout TO '3s'
AS $function$
declare
 courses_ uuid[]; offerings_ uuid[]; groups_ uuid[]; sessions_ uuid[]; events_ uuid[]; lessons_ uuid[]; profiles_ uuid[]; enrollments_ uuid[]; blockers_ text[] := '{}';
 n_tracked integer := 0; n_added integer := 0; n_support integer := 0; cnt integer;
 added jsonb := '{}'::jsonb; hws_ uuid[]; subs_ uuid[]; n_hw integer := 0; exams_ uuid[]; results_ uuid[]; attempts_ uuid[]; n_ex integer := 0;
begin
 perform 1 from private.demo_spaces where organization_id=p_org for update;
 if not found then raise exception 'This space is not marked as a demo space' using errcode='PT409'; end if;

 select coalesce(array_agg(row_id) filter (where table_name='courses'),'{}'),
        coalesce(array_agg(row_id) filter (where table_name='profiles'),'{}'),
        coalesce(array_agg(row_id) filter (where table_name='enrollments'),'{}')
  into courses_,profiles_,enrollments_ from private.demo_seed_rows where organization_id=p_org;
 if exists(select 1 from public.courses where id=any(courses_) and organization_id<>p_org) then
  raise exception 'Demo records do not match this space' using errcode='PT409'; end if;
 select coalesce(array_agg(distinct o.id),'{}') into offerings_ from public.course_offerings o
  where o.course_id=any(courses_)
     or o.id in (select row_id from private.demo_seed_rows where organization_id=p_org and table_name='course_offerings');
 select coalesce(array_agg(distinct g.id),'{}') into groups_ from public.study_groups g
  where g.offering_id=any(offerings_)
     or g.id in (select row_id from private.demo_seed_rows where organization_id=p_org and table_name='study_groups');
 select coalesce(array_agg(s.id),'{}') into sessions_ from public.group_sessions s where s.group_id=any(groups_);
 select coalesce(array_agg(l.id),'{}') into lessons_ from public.lessons l join public.course_modules m on m.id=l.module_id where m.course_id=any(courses_);
 select coalesce(array_agg(h.id),'{}') into hws_ from public.homework_assignments h where h.course_id=any(courses_) or h.offering_id=any(offerings_);
 select coalesce(array_agg(s.id),'{}') into subs_ from public.homework_submissions s where s.assignment_id=any(hws_);
 select coalesce(array_agg(e.id),'{}') into exams_ from private.exams e where e.course_id=any(courses_) or e.offering_id=any(offerings_);
 select coalesce(array_agg(r.id),'{}') into results_ from private.exam_results r where r.exam_id=any(exams_);
 select coalesce(array_agg(a.id),'{}') into attempts_ from private.exam_attempts a where a.exam_id=any(exams_);

 -- A real student (any enrollment that is not recorded as a demo enrollment), and content this function does not remove. Refuse, naming it.
 if private.space_has_real_students(p_org) then blockers_ := array_append(blockers_,'enrolled students'::text); end if;
 if exists(select 1 from public.homework_submissions where id=any(subs_) and not (user_id=any(profiles_))) then blockers_ := array_append(blockers_,'homework from real people'::text); end if;
 if exists(select 1 from storage.objects o where o.bucket_id='lms-homework' and split_part(o.name,'/',1)=any(array(select x::text from unnest(hws_) x))) then blockers_ := array_append(blockers_,'homework files'::text); end if;
 if exists(select 1 from private.exam_attempts where id=any(attempts_) and not (user_id=any(profiles_))) or exists(select 1 from private.exam_results where id=any(results_) and not (user_id=any(profiles_))) then
  blockers_ := array_append(blockers_,'exams from real people'::text); end if;
 if exists(select 1 from storage.objects o where o.bucket_id='lms-exams' and split_part(o.name,'/',1)=any(array(select x::text from unnest(exams_) x))) then blockers_ := array_append(blockers_,'exam files'::text); end if;
 if exists(select 1 from public.media_assets where offering_id=any(offerings_)) or exists(select 1 from private.lesson_upload_scopes where course_id=any(courses_)) then blockers_ := array_append(blockers_,'media'::text); end if;
 if exists(select 1 from public.lesson_segments where lesson_id=any(lessons_)) then blockers_ := array_append(blockers_,'lesson segments'::text); end if;
 if exists(select 1 from public.lesson_progress where offering_id=any(offerings_)) then blockers_ := array_append(blockers_,'student progress'::text); end if;
 if exists(select 1 from public.website_catalog_entries where course_id=any(courses_)) or exists(select 1 from private.website_publication_courses where course_id=any(courses_)) then blockers_ := array_append(blockers_,'website courses'::text); end if;
 -- The Students screen: a teacher's own use (a join link, a suspension) is removed below. What a REAL person did is never touched: Clear stops and says so.
 if exists(select 1 from public.enrollment_requests where offering_id=any(offerings_) and not (user_id=any(profiles_)))
   or exists(select 1 from private.student_access_links where offering_id=any(offerings_)
     and ((recipient_id is not null and not (recipient_id=any(profiles_))) or (claimed_by is not null and not (claimed_by=any(profiles_))))) then
  blockers_ := array_append(blockers_,'join requests or invitations from real people'::text); end if;
 if exists(select 1 from private.student_admin_audit where offering_id=any(offerings_) and subject_id is not null and not (subject_id=any(profiles_))) then
  blockers_ := array_append(blockers_,'student administration records of real people'::text); end if;
 if cardinality(blockers_)>0 then
  raise exception 'This demo space holds content that Clear does not remove: %. Remove it first.',array_to_string(blockers_,', ') using errcode='PT409'; end if;

 -- Notifications that belong to the Groups, Sessions and demo students (by event key prefix, session, group, enrollment or recipient).
 select coalesce(array_agg(id),'{}') into events_ from private.notification_events
  where event_key like 'demo:'||p_org::text||':%' or session_id=any(sessions_) or resource_id=any(groups_) or resource_id=any(sessions_) or resource_id=any(enrollments_)
     or resource_id=any(subs_) or resource_id=any(results_)
     or id in (select event_id from public.notifications where recipient_id=any(profiles_));
 delete from private.notification_deliveries where notification_id in (select id from public.notifications where event_id=any(events_) or recipient_id=any(profiles_));
 get diagnostics cnt = row_count; n_support := n_support+cnt;
 delete from public.notifications where event_id=any(events_) or recipient_id=any(profiles_);
 get diagnostics cnt = row_count; n_support := n_support+cnt;
 delete from private.notification_events where id=any(events_);
 get diagnostics cnt = row_count; n_support := n_support+cnt;
 delete from private.group_notification_state where group_id=any(groups_);
 get diagnostics cnt = row_count; n_support := n_support+cnt;
 delete from private.group_audit where group_id=any(groups_) or session_id=any(sessions_);
 get diagnostics cnt = row_count; n_support := n_support+cnt;
 delete from public.session_attendance where session_id=any(sessions_);
 get diagnostics cnt = row_count; n_support := n_support+cnt;

 -- Homework of the space's courses and offerings, in foreign-key order: correction rows, tries and their answers, the homework's own rows
 -- and upload rows, then the versions, newest first (a version is removed once nothing supersedes it).
 delete from private.homework_annotations where submission_id=any(subs_);
 get diagnostics cnt = row_count; n_support := n_support+cnt;
 delete from private.homework_marks where submission_id=any(subs_);
 get diagnostics cnt = row_count; n_hw := n_hw+cnt;
 delete from private.homework_corrections where submission_id=any(subs_);
 get diagnostics cnt = row_count; n_hw := n_hw+cnt;
 delete from private.homework_carried where submission_id=any(subs_);
 get diagnostics cnt = row_count; n_support := n_support+cnt;
 delete from private.homework_solutions_seen where assignment_id=any(hws_);
 get diagnostics cnt = row_count; n_support := n_support+cnt;
 delete from public.homework_responses where submission_id=any(subs_);
 get diagnostics cnt = row_count; n_hw := n_hw+cnt;
 delete from public.homework_submission_files where submission_id=any(subs_);
 get diagnostics cnt = row_count; n_hw := n_hw+cnt;
 delete from private.homework_audit where assignment_id=any(hws_);
 get diagnostics cnt = row_count; n_support := n_support+cnt;
 delete from private.homework_clone_sources where upload_id in (select id from private.homework_uploads where assignment_id=any(hws_)) or source_id in (select id from private.homework_uploads where assignment_id=any(hws_));
 get diagnostics cnt = row_count; n_support := n_support+cnt;
 delete from private.homework_materials where assignment_id=any(hws_);
 get diagnostics cnt = row_count; n_hw := n_hw+cnt;
 delete from private.homework_solutions where assignment_id=any(hws_);
 get diagnostics cnt = row_count; n_hw := n_hw+cnt;
 -- Keys and options first (they would also go by ON DELETE CASCADE), so every removed row is counted.
 delete from private.homework_keys where question_id in (select id from public.homework_questions where assignment_id=any(hws_));
 get diagnostics cnt = row_count; n_hw := n_hw+cnt;
 delete from public.homework_options where question_id in (select id from public.homework_questions where assignment_id=any(hws_));
 get diagnostics cnt = row_count; n_hw := n_hw+cnt;
 delete from public.homework_questions where assignment_id=any(hws_);
 get diagnostics cnt = row_count; n_hw := n_hw+cnt;
 delete from private.homework_uploads where assignment_id=any(hws_);
 get diagnostics cnt = row_count; n_hw := n_hw+cnt;
 delete from public.homework_submissions where id=any(subs_);
 get diagnostics cnt = row_count; n_hw := n_hw+cnt;
 loop
  delete from public.homework_assignments h where h.id=any(hws_) and not exists(select 1 from public.homework_assignments c where c.supersedes_id=h.id or (c.family_id=h.id and c.id<>h.id));
  get diagnostics cnt = row_count; n_hw := n_hw+cnt;
  exit when cnt=0;
 end loop;
 n_added := n_added+n_hw; added := added||jsonb_build_object('homework',n_hw);

 -- Exams of the space's courses and offerings (20261114120000): what the teacher added and demo students' work (real people's work and
 -- stored files were refused above), in foreign-key order, then the versions, newest first.
 delete from private.exam_audit where exam_id=any(exams_);
 get diagnostics cnt = row_count; n_support := n_support+cnt;
 delete from private.exam_marks where attempt_id=any(attempts_);
 get diagnostics cnt = row_count; n_ex := n_ex+cnt;
 delete from private.exam_responses where attempt_id=any(attempts_);
 get diagnostics cnt = row_count; n_ex := n_ex+cnt;
 delete from private.exam_attempt_items where attempt_id=any(attempts_);
 get diagnostics cnt = row_count; n_ex := n_ex+cnt;
 delete from private.exam_results where id=any(results_);
 get diagnostics cnt = row_count; n_ex := n_ex+cnt;
 delete from private.exam_group_windows where exam_id=any(exams_);
 get diagnostics cnt = row_count; n_ex := n_ex+cnt;
 delete from private.exam_keys where question_id in (select id from private.exam_questions where exam_id=any(exams_));
 get diagnostics cnt = row_count; n_ex := n_ex+cnt;
 delete from private.exam_options where question_id in (select id from private.exam_questions where exam_id=any(exams_));
 get diagnostics cnt = row_count; n_ex := n_ex+cnt;
 delete from private.exam_questions where exam_id=any(exams_);
 get diagnostics cnt = row_count; n_ex := n_ex+cnt;
 delete from private.exam_uploads where exam_id=any(exams_);
 get diagnostics cnt = row_count; n_ex := n_ex+cnt;
 delete from private.exam_attempts where id=any(attempts_);
 get diagnostics cnt = row_count; n_ex := n_ex+cnt;
 delete from private.exam_chapters where exam_id=any(exams_);
 get diagnostics cnt = row_count; n_ex := n_ex+cnt;
 loop
  delete from private.exams e where e.id=any(exams_) and not exists(select 1 from private.exams c where c.supersedes_id=e.id);
  get diagnostics cnt = row_count; n_ex := n_ex+cnt;
  exit when cnt=0;
 end loop;
 n_added := n_added+n_ex; added := added||jsonb_build_object('exams',n_ex);

 -- What the teacher's own use of the Students screen left behind in this space, found by the space's recorded offerings only:
 -- join links (the teacher's, or for a demo student), requests of demo students, and the student-administration audit rows about demo students
 -- or about no student at all (links). Real people's rows were refused above, so none of these is a real person's. The audit table is not
 -- append-only in the database; removing these rows is recorded in the platform audit row written at the end (removedByTable).
 delete from private.student_access_links where offering_id=any(offerings_);
 get diagnostics cnt = row_count; n_added := n_added+cnt; added := added||jsonb_build_object('student_access_links',cnt);
 delete from public.enrollment_requests where offering_id=any(offerings_);
 get diagnostics cnt = row_count; n_added := n_added+cnt; added := added||jsonb_build_object('enrollment_requests',cnt);
 delete from private.student_admin_audit where offering_id=any(offerings_);
 get diagnostics cnt = row_count; n_support := n_support+cnt; added := added||jsonb_build_object('student_admin_audit',cnt);

 -- Everything that hangs off the Groups, recorded or added by the teacher.
 delete from public.group_sessions where group_id=any(groups_);
 get diagnostics cnt = row_count; n_added := n_added+cnt; added := added||jsonb_build_object('group_sessions',cnt);
 delete from public.group_schedules where group_id=any(groups_);
 get diagnostics cnt = row_count; n_added := n_added+cnt; added := added||jsonb_build_object('group_schedules',cnt);
 delete from public.group_memberships where group_id=any(groups_);
 get diagnostics cnt = row_count; n_added := n_added+cnt; added := added||jsonb_build_object('group_memberships',cnt);
 delete from public.group_staff where group_id=any(groups_);
 get diagnostics cnt = row_count; n_added := n_added+cnt; added := added||jsonb_build_object('group_staff',cnt);
 delete from public.study_groups where id=any(groups_);
 get diagnostics cnt = row_count; n_added := n_added+cnt; added := added||jsonb_build_object('study_groups',cnt);
 -- The demo students: enrollments (the per-enrollment administration version goes by ON DELETE CASCADE), then the fake profiles.
 delete from public.enrollments where id=any(enrollments_);
 get diagnostics cnt = row_count; n_added := n_added+cnt; added := added||jsonb_build_object('enrollments',cnt);
 delete from public.profiles where id=any(profiles_);
 get diagnostics cnt = row_count; n_added := n_added+cnt; added := added||jsonb_build_object('profiles',cnt);
 -- Staff permissions (seed version 13): the recorded invitation, then the demo staff (membership and permission record go by ON DELETE CASCADE).
 delete from private.staff_invitations where organization_id=p_org and id in (select row_id from private.demo_seed_rows where organization_id=p_org and table_name='staff_invitations');
 get diagnostics cnt = row_count; n_added := n_added+cnt; added := added||jsonb_build_object('staff_invitations',cnt);
 delete from public.profiles where id in (select m.user_id from public.organization_memberships m join private.demo_seed_rows r on r.row_id=m.id and r.table_name='organization_memberships'
  where r.organization_id=p_org and m.organization_id=p_org and m.role<>'owner');
 get diagnostics cnt = row_count; n_added := n_added+cnt; added := added||jsonb_build_object('staff',cnt);
 -- Course-level rows that block the course itself.
 delete from public.course_stage_assignments where course_id=any(courses_);
 get diagnostics cnt = row_count; n_added := n_added+cnt; added := added||jsonb_build_object('course_stage_assignments',cnt);
 delete from private.course_stage_versions where course_id=any(courses_);
 get diagnostics cnt = row_count; n_support := n_support+cnt;
 delete from public.course_offerings where id=any(offerings_);
 get diagnostics cnt = row_count; n_added := n_added+cnt; added := added||jsonb_build_object('course_offerings',cnt);
 -- The recorded courses. Chapters, lessons and lesson blocks (recorded or added by the teacher), course staff and offering staff are removed
 -- by the existing ON DELETE CASCADE chain (courses -> course_modules -> lessons -> lesson_blocks). Chapters and lessons are counted first; lesson blocks and
 -- course/offering staff rows (a trigger adds the course owner) cascade and are not counted.
 select count(*) into cnt from public.course_modules where course_id=any(courses_);
 n_tracked := cnt+cardinality(lessons_); added := added||jsonb_build_object('course_modules',cnt,'lessons',cardinality(lessons_));
 delete from public.courses where id=any(courses_);
 get diagnostics cnt = row_count; n_tracked := n_tracked+cnt; added := added||jsonb_build_object('courses',cnt);
 delete from private.demo_seed_rows where organization_id=p_org;
 update private.demo_spaces set seed_version=null,filled_at=null where organization_id=p_org;
 perform private.write_platform_audit(p_actor,'demo.clear','organization',p_org,p_org,
  jsonb_build_object('rows',n_tracked+n_added,'removedRows',n_tracked+n_added,'removedSupportRows',n_support,'removedByTable',added,
   'removedCourseTree',n_tracked));
 return jsonb_build_object('removedRows',n_tracked+n_added,'removedSupportRows',n_support);
end $function$;


-- ------------------------------------------------------------------------------------------------------------------------------------------------
-- Staff commands and invitations.

create function private.staff_switch_names() returns text[] language sql immutable set search_path='' as $$
 select array['takeAttendance','correctHomework','releaseResults','editContent','manageStudents','manageStaff','handleSupport','seeReports'] $$;

-- The ready-made presets. The owner can change any switch per person afterwards.
create function private.staff_preset(p_preset text) returns jsonb language sql immutable set search_path='' as $$
 select case p_preset
  when 'co_teacher' then '{"role":"teacher","scope":"space","switches":{"takeAttendance":true,"correctHomework":true,"releaseResults":true,"editContent":true,"manageStudents":true,"manageStaff":false,"handleSupport":true,"seeReports":true}}'::jsonb
  when 'helper' then '{"role":"assistant","scope":"space","switches":{"takeAttendance":true,"correctHomework":true,"releaseResults":false,"editContent":false,"manageStudents":false,"manageStaff":false,"handleSupport":false,"seeReports":false}}'::jsonb
  when 'admin' then '{"role":"admin","scope":"space","switches":{"takeAttendance":true,"correctHomework":true,"releaseResults":true,"editContent":true,"manageStudents":true,"manageStaff":true,"handleSupport":true,"seeReports":true}}'::jsonb
 end $$;

create function private.staff_record(p private.staff_permissions) returns jsonb language sql immutable set search_path='' as $$
 select jsonb_build_object('preset',p.preset,'scope',p.scope,'revision',p.revision,'switches',jsonb_build_object('takeAttendance',p.take_attendance,'correctHomework',p.correct_homework,
  'releaseResults',p.release_results,'editContent',p.edit_content,'manageStudents',p.manage_students,'manageStaff',p.manage_staff,'handleSupport',p.handle_support,'seeReports',p.see_reports)) $$;

-- May this person manage the staff of this space? Returns 'owner', 'admin' or null.
create function private.staff_actor(p_org uuid, p_user uuid) returns text language sql stable security definer set search_path='' as $$
 select m.role from public.organization_memberships m join public.organizations o on o.id=m.organization_id and o.status='active'
 join public.profiles p on p.id=m.user_id and p.status='active'
 where m.organization_id=p_org and m.user_id=p_user and m.status='active'
  and (m.role='owner' or (m.role='admin' and (not private.staff_is_managed(p_org,p_user) or private.staff_has(p_user,p_org,'manage_staff')))) $$;

-- The first switch of p_new that p_old does not have on and that this person does not hold themselves (null = all allowed).
create function private.staff_missing_switch(p_org uuid, p_user uuid, p_new jsonb, p_old jsonb) returns text
language sql stable security definer set search_path='' as $$
 select n from unnest(private.staff_switch_names()) n
 where (p_new->>n)::boolean and coalesce((p_old->>n)::boolean,false) is false and private.staff_is_managed(p_org,p_user)
  and not exists(select 1 from private.staff_permissions p where p.organization_id=p_org and p.user_id=p_user and (private.staff_record(p)->'switches'->>n)::boolean)
 limit 1 $$;

-- Role, scope, switches and preset name from a preset and the changes on top of it.
create function private.staff_shape(p_data jsonb, p_base jsonb) returns jsonb language plpgsql immutable set search_path='' as $$
declare r jsonb; k text; v_preset text:=p_data->>'preset'; base jsonb:=p_base;
begin
 if v_preset is not null and v_preset<>'custom' then
  base:=private.staff_preset(v_preset);
  if base is null then raise exception 'Unknown preset' using errcode='22023'; end if;
 end if;
 if base is null then raise exception 'Choose a preset' using errcode='22023'; end if;
 r:=base;
 if p_data?'role' then r:=jsonb_set(r,'{role}',p_data->'role'); end if;
 if p_data?'scope' then r:=jsonb_set(r,'{scope}',p_data->'scope'); end if;
 if p_data?'switches' then
  if jsonb_typeof(p_data->'switches')<>'object' then raise exception 'Invalid switches' using errcode='22023'; end if;
  for k in select jsonb_object_keys(p_data->'switches') loop
   if not k=any(private.staff_switch_names()) or jsonb_typeof(p_data->'switches'->k)<>'boolean' then raise exception 'Invalid switches' using errcode='22023'; end if;
   r:=jsonb_set(r,array['switches',k],p_data->'switches'->k);
  end loop;
 end if;
 if r->>'role' is null or r->>'role' not in ('admin','teacher','assistant') then raise exception 'That role cannot be given' using errcode='42501'; end if;
 if r->>'scope' is null or r->>'scope' not in ('space','assigned') then raise exception 'Invalid scope' using errcode='22023'; end if;
 if (r->'switches'->>'manageStaff')::boolean and (r->>'role'<>'admin' or r->>'scope'<>'space') then
  raise exception 'Only an admin of the whole space can manage staff' using errcode='22023'; end if;
 return r||jsonb_build_object('preset',case when coalesce(v_preset,'custom')<>'custom' and r=private.staff_preset(v_preset) then v_preset else 'custom' end);
end $$;

create function private.staff_course_ids(p_org uuid, p_data jsonb) returns uuid[] language plpgsql stable security definer set search_path='' as $$
declare ids uuid[];
begin
 if not p_data?'courseIds' then return null; end if;
 if jsonb_typeof(p_data->'courseIds')<>'array' or jsonb_array_length(p_data->'courseIds')>100 then raise exception 'Invalid courses' using errcode='22023'; end if;
 ids:=array(select distinct x::uuid from jsonb_array_elements_text(p_data->'courseIds') x);
 if exists(select 1 from unnest(ids) i where not exists(select 1 from public.courses c where c.id=i and c.organization_id=p_org)) then
  raise exception 'Course unavailable' using errcode='PT404'; end if;
 return ids;
end $$;

-- Replace what this person is assigned to in this space. The courses they created (course owner) stay.
create function private.staff_assign(p_org uuid, p_user uuid, p_role text, p_courses uuid[]) returns void language plpgsql security definer set search_path='' as $$
begin
 delete from public.group_staff s using public.study_groups g, public.course_offerings o, public.courses c
  where s.user_id=p_user and g.id=s.group_id and o.id=g.offering_id and c.id=o.course_id and c.organization_id=p_org;
 delete from public.offering_staff s using public.course_offerings o, public.courses c where s.user_id=p_user and o.id=s.offering_id and c.id=o.course_id and c.organization_id=p_org;
 delete from public.course_staff s using public.courses c where s.user_id=p_user and c.id=s.course_id and c.organization_id=p_org and s.role<>'owner';
 insert into public.course_staff(course_id,user_id,role)
  select c.id,p_user,case when p_role='assistant' then 'assistant' else 'instructor' end from public.courses c where c.id=any(p_courses) and c.organization_id=p_org
  on conflict do nothing;
end $$;

create function private.staff_write(p_org uuid, p_user uuid, p_shape jsonb, p_actor uuid) returns void language sql security definer set search_path='' as $$
 insert into private.staff_permissions(organization_id,user_id,preset,scope,take_attendance,correct_homework,release_results,edit_content,manage_students,manage_staff,handle_support,see_reports,updated_by)
 values(p_org,p_user,p_shape->>'preset',p_shape->>'scope',(p_shape->'switches'->>'takeAttendance')::boolean,(p_shape->'switches'->>'correctHomework')::boolean,
  (p_shape->'switches'->>'releaseResults')::boolean,(p_shape->'switches'->>'editContent')::boolean,(p_shape->'switches'->>'manageStudents')::boolean,
  (p_shape->'switches'->>'manageStaff')::boolean,(p_shape->'switches'->>'handleSupport')::boolean,(p_shape->'switches'->>'seeReports')::boolean,p_actor)
 on conflict (organization_id,user_id) do update set preset=excluded.preset,scope=excluded.scope,take_attendance=excluded.take_attendance,correct_homework=excluded.correct_homework,
  release_results=excluded.release_results,edit_content=excluded.edit_content,manage_students=excluded.manage_students,manage_staff=excluded.manage_staff,
  handle_support=excluded.handle_support,see_reports=excluded.see_reports,revision=private.staff_permissions.revision+1,updated_by=excluded.updated_by,updated_at=clock_timestamp() $$;

create function private.staff_command(p_action text, p_organization_id uuid, p_data jsonb) returns jsonb
language plpgsql security definer set search_path='' set lock_timeout='3s' as $$
declare
 u uuid:=private.current_app_user_id(); actor text; target uuid; m public.organization_memberships; cur private.staff_permissions; old jsonb; shape jsonb;
 ids uuid[]; v_email text; v_hash bytea; inv private.staff_invitations; missing text;
begin
 if u is null or p_data is null or jsonb_typeof(p_data)<>'object' or length(p_data::text)>16384 then raise exception 'Staff management denied' using errcode='42501'; end if;
 actor:=private.staff_actor(p_organization_id,u);
 if actor is null then raise exception 'Staff management denied' using errcode='42501'; end if;
 if p_action='list' then
  return jsonb_build_object('canManageAdmins',actor='owner',
   'staff',coalesce((select jsonb_agg(jsonb_build_object('userId',s.user_id,'displayName',p.display_name,'role',s.role,'status',s.status,'self',s.user_id=u,
      'permissions',(select private.staff_record(x) from private.staff_permissions x where x.organization_id=s.organization_id and x.user_id=s.user_id and s.role<>'owner'),
      'courseIds',(select coalesce(jsonb_agg(distinct cs.course_id),'[]'::jsonb) from public.course_staff cs join public.courses c on c.id=cs.course_id where cs.user_id=s.user_id and c.organization_id=s.organization_id))
      order by s.role,p.display_name,s.user_id) from public.organization_memberships s join public.profiles p on p.id=s.user_id
     where s.organization_id=p_organization_id and s.status='active'),'[]'::jsonb),
   'invitations',coalesce((select jsonb_agg(jsonb_build_object('id',i.id,'email',i.email,'role',i.role,'preset',i.preset,'scope',i.scope,'switches',i.switches,'courseIds',to_jsonb(i.course_ids),
      'expiresAt',i.expires_at,'expired',i.expires_at<=clock_timestamp()) order by i.created_at desc,i.id) from private.staff_invitations i where i.organization_id=p_organization_id and i.status='pending'),'[]'::jsonb),
   'courses',coalesce((select jsonb_agg(jsonb_build_object('id',c.id,'title',c.title) order by c.title,c.id) from public.courses c where c.organization_id=p_organization_id and c.status<>'archived'),'[]'::jsonb),
   'presets',jsonb_build_object('co_teacher',private.staff_preset('co_teacher'),'helper',private.staff_preset('helper'),'admin',private.staff_preset('admin')));
 end if;
 if p_action not in ('invite','revoke_invite','set','remove') then raise exception 'Unknown action' using errcode='22023'; end if;
 -- One staff change at a time per space; the rights are read again under the lock.
 perform 1 from public.organizations where id=p_organization_id for no key update;
 actor:=private.staff_actor(p_organization_id,u);
 if actor is null then raise exception 'Staff management denied' using errcode='42501'; end if;

 if p_action='invite' then
  v_email:=lower(btrim(coalesce(p_data->>'email','')));
  if v_email !~ '^[^@[:space:]]+@[^@[:space:]]+[.][^@[:space:]]+$' or length(v_email)>320 then raise exception 'Invalid email' using errcode='22023'; end if;
  v_hash:=private.token_hash_bytes(p_data->>'tokenHash');
  shape:=private.staff_shape(p_data,null);
  if shape->>'role'='admin' and actor<>'owner' then raise exception 'Only the owner adds admins' using errcode='42501'; end if;
  missing:=private.staff_missing_switch(p_organization_id,u,shape->'switches',null);
  if missing is not null then raise exception 'You cannot give a permission you do not have: %',missing using errcode='42501'; end if;
  ids:=coalesce(private.staff_course_ids(p_organization_id,p_data),'{}');
  -- A newer invitation for the same email replaces the older one.
  select * into inv from private.staff_invitations where organization_id=p_organization_id and email=v_email and status='pending' for update;
  if inv.id is not null then
   if inv.role='admin' and actor<>'owner' then raise exception 'Only the owner changes an admin invitation' using errcode='42501'; end if;
   update private.staff_invitations set status='revoked',revoked_by=u,revoked_at=clock_timestamp() where id=inv.id;
  end if;
  if (select count(*) from private.staff_invitations where organization_id=p_organization_id and status='pending' and expires_at>clock_timestamp())>=50
   or (select count(*) from private.staff_audit where organization_id=p_organization_id and action='invite' and created_at>clock_timestamp()-interval '1 hour')>=100 then
   raise exception 'Too many invitations' using errcode='PT429'; end if;
  insert into private.staff_invitations(organization_id,email,role,preset,scope,switches,course_ids,token_hash,created_by)
   values(p_organization_id,v_email,shape->>'role',shape->>'preset',shape->>'scope',shape->'switches',ids,v_hash,u) returning * into inv;
  insert into private.staff_audit(organization_id,actor_id,invitation_id,action,after_data) values(p_organization_id,u,inv.id,'invite',shape);
  return jsonb_build_object('invitationId',inv.id,'expiresAt',inv.expires_at);
 end if;

 if p_action='revoke_invite' then
  select * into inv from private.staff_invitations where id=(p_data->>'invitationId')::uuid and organization_id=p_organization_id for update;
  if inv.id is null or inv.status<>'pending' then raise exception 'Invitation unavailable' using errcode='PT404'; end if;
  if inv.role='admin' and actor<>'owner' then raise exception 'Only the owner changes an admin invitation' using errcode='42501'; end if;
  update private.staff_invitations set status='revoked',revoked_by=u,revoked_at=clock_timestamp() where id=inv.id;
  insert into private.staff_audit(organization_id,actor_id,invitation_id,action) values(p_organization_id,u,inv.id,'revoke_invite');
  return jsonb_build_object('invitationId',inv.id);
 end if;

 target:=(p_data->>'userId')::uuid;
 if target is null or target=u then raise exception 'You cannot change your own access' using errcode='42501'; end if;
 select * into m from public.organization_memberships where organization_id=p_organization_id and user_id=target for update;
 if m.id is null or m.status<>'active' then raise exception 'Staff member unavailable' using errcode='PT404'; end if;
 if m.role='owner' then raise exception 'The owner cannot be changed' using errcode='42501'; end if;
 if m.role='admin' and actor<>'owner' then raise exception 'Only the owner changes admins' using errcode='42501'; end if;
 select * into cur from private.staff_permissions where organization_id=p_organization_id and user_id=target for update;
 if cur.user_id is not null then old:=private.staff_record(cur)||jsonb_build_object('role',m.role); end if;

 if p_action='remove' then
  delete from private.staff_permissions where organization_id=p_organization_id and user_id=target;
  update public.organization_memberships set status='suspended' where id=m.id;
  insert into private.staff_audit(organization_id,actor_id,subject_id,action,before_data) values(p_organization_id,u,target,'remove',coalesce(old,jsonb_build_object('role',m.role)));
  return jsonb_build_object('userId',target,'removed',true);
 end if;

 -- set
 if coalesce((p_data->>'revision')::bigint,0)<>coalesce(cur.revision,0) then raise exception 'Permissions changed; reload and try again' using errcode='PT409'; end if;
 shape:=private.staff_shape(p_data,case when cur.user_id is not null then jsonb_build_object('role',m.role,'scope',cur.scope,'switches',private.staff_record(cur)->'switches') end);
 if shape->>'role'='admin' and actor<>'owner' then raise exception 'Only the owner adds admins' using errcode='42501'; end if;
 missing:=private.staff_missing_switch(p_organization_id,u,shape->'switches',old->'switches');
 if missing is not null then raise exception 'You cannot give a permission you do not have: %',missing using errcode='42501'; end if;
 ids:=private.staff_course_ids(p_organization_id,p_data);
 if shape->>'role'<>m.role then update public.organization_memberships set role=shape->>'role' where id=m.id; end if;
 perform private.staff_write(p_organization_id,target,shape,u);
 if ids is not null then perform private.staff_assign(p_organization_id,target,shape->>'role',ids); end if;
 insert into private.staff_audit(organization_id,actor_id,subject_id,action,before_data,after_data) values(p_organization_id,u,target,'set',old,shape);
 return jsonb_build_object('userId',target,'permissions',(select private.staff_record(x) from private.staff_permissions x where x.organization_id=p_organization_id and x.user_id=target));
end $$;

-- The checks shared by preview and accept: the signed-in person's verified email is the invited one, and the invitation can still be used.
create function private.staff_invitation_check(p_token_hash text) returns private.staff_invitations
language plpgsql security definer set search_path='' as $$
declare u uuid:=private.current_app_user_id(); v_email text; inv private.staff_invitations; actor text;
begin
 if u is null then raise exception 'Invitation unavailable' using errcode='42501'; end if;
 v_email:=lower(btrim(coalesce(auth.jwt()->>'email','')));
 if v_email='' or auth.jwt()->>'email_verified' is distinct from 'true'
  or not exists(select 1 from private.external_identities e where e.profile_id=u and e.provider='firebase'
   and e.issuer=auth.jwt()->>'iss' and e.subject=auth.jwt()->>'sub' and e.status='active') then
  raise exception 'A verified email is required to accept an invitation' using errcode='42501'; end if;
 select * into inv from private.staff_invitations where token_hash=private.token_hash_bytes(p_token_hash);
 if inv.id is null then raise exception 'Invitation unavailable' using errcode='PT404'; end if;
 if inv.email<>v_email then raise exception 'This invitation was issued to a different email address' using errcode='42501'; end if;
 if inv.status='accepted' then raise exception 'Invitation already used' using errcode='PT409'; end if;
 if inv.status='revoked' then raise exception 'Invitation revoked' using errcode='PT410'; end if;
 if inv.expires_at<=clock_timestamp() then raise exception 'Invitation expired' using errcode='PT410'; end if;
 if not exists(select 1 from public.organizations where id=inv.organization_id and status='active') then raise exception 'Invitation unavailable' using errcode='PT404'; end if;
 -- The person who sent it must still be able to send it.
 actor:=private.staff_actor(inv.organization_id,inv.created_by);
 if actor is null or (inv.role='admin' and actor<>'owner') or private.staff_missing_switch(inv.organization_id,inv.created_by,inv.switches,null) is not null then
  raise exception 'Invitation no longer valid' using errcode='PT410'; end if;
 return inv;
end $$;

create function private.staff_invitation_preview(p_token_hash text) returns jsonb
language plpgsql security definer set search_path='' set lock_timeout='3s' as $$
declare inv private.staff_invitations:=private.staff_invitation_check(p_token_hash);
begin
 return jsonb_build_object('organizationName',(select name from public.organizations where id=inv.organization_id),
  'role',inv.role,'preset',inv.preset,'scope',inv.scope,'switches',inv.switches,'expiresAt',inv.expires_at);
end $$;

create function private.accept_staff_invitation(p_token_hash text) returns jsonb
language plpgsql security definer set search_path='' set lock_timeout='3s' as $$
declare u uuid:=private.current_app_user_id(); inv private.staff_invitations; m public.organization_memberships; org uuid;
begin
 select organization_id into org from private.staff_invitations where token_hash=private.token_hash_bytes(p_token_hash);
 if org is not null then perform 1 from public.organizations where id=org for no key update; end if;
 perform 1 from public.profiles where id=u for share;
 inv:=private.staff_invitation_check(p_token_hash);
 select * into m from public.organization_memberships where organization_id=inv.organization_id and user_id=u for update;
 -- An owner or a current staff member keeps what they have: an invitation never replaces it.
 if m.id is not null and (m.role='owner' or m.status='active') then raise exception 'You are already staff of this space' using errcode='PT409'; end if;
 if m.id is null then
  insert into public.organization_memberships(organization_id,user_id,role,status,joined_at) values(inv.organization_id,u,inv.role,'active',clock_timestamp());
 else
  update public.organization_memberships set role=inv.role,status='active',joined_at=coalesce(joined_at,clock_timestamp()) where id=m.id;
 end if;
 perform private.staff_assign(inv.organization_id,u,inv.role,inv.course_ids);
 perform private.staff_write(inv.organization_id,u,jsonb_build_object('preset',inv.preset,'scope',inv.scope,'switches',inv.switches),inv.created_by);
 update private.staff_invitations set status='accepted',accepted_by=u,accepted_at=clock_timestamp() where id=inv.id;
 insert into private.staff_audit(organization_id,actor_id,subject_id,invitation_id,action) values(inv.organization_id,u,u,inv.id,'accept');
 return jsonb_build_object('organizationId',inv.organization_id,'role',inv.role);
end $$;

-- What the server routes ask before they show an editor: the database decides, not the membership role.
create function public.staff_course_rights(p_course_ids uuid[]) returns table(course_id uuid, can_edit boolean)
language sql stable security invoker set search_path='' as $$
 select i, private.can_edit_course(i) from unnest(p_course_ids[1:200]) i $$;
create function public.staff_command(p_action text, p_organization_id uuid, p_data jsonb default '{}'::jsonb) returns jsonb
language sql security invoker set search_path='' as $$ select private.staff_command(p_action,p_organization_id,p_data) $$;
create function public.staff_invitation_preview(p_token_hash text) returns jsonb
language sql security invoker set search_path='' as $$ select private.staff_invitation_preview(p_token_hash) $$;
create function public.accept_staff_invitation(p_token_hash text) returns jsonb
language sql security invoker set search_path='' as $$ select private.accept_staff_invitation(p_token_hash) $$;

-- New functions: nobody may call them except the four entry points (and their private bodies).
do $$ declare f record; begin
 for f in select p.oid::regprocedure::text sig from pg_proc p join pg_namespace n on n.oid=p.pronamespace
  where (n.nspname='private' and (p.proname like 'staff\_%' or p.proname='accept_staff_invitation'))
     or (n.nspname='public' and p.proname in ('staff_command','staff_invitation_preview','accept_staff_invitation','staff_course_rights')) loop
  execute format('revoke all on function %s from public, anon, authenticated, service_role',f.sig);
 end loop;
end $$;
grant execute on function private.staff_command(text,uuid,jsonb), public.staff_command(text,uuid,jsonb) to authenticated;
grant execute on function private.staff_invitation_preview(text), public.staff_invitation_preview(text) to authenticated;
grant execute on function private.accept_staff_invitation(text), public.accept_staff_invitation(text) to authenticated;
grant execute on function public.staff_course_rights(uuid[]) to authenticated;


-- ------------------------------------------------------------------------------------------------------------------------------------------------
-- Demo seed records the two new kinds of row.
alter table private.demo_seed_rows drop constraint demo_seed_rows_table_name_check;
alter table private.demo_seed_rows add constraint demo_seed_rows_table_name_check check (table_name = any (array['courses','course_modules','lessons','course_offerings','study_groups','group_staff','group_sessions','profiles','enrollments','group_memberships','homework_assignments','homework_questions','homework_options','homework_keys','homework_solutions','homework_submissions','homework_responses','homework_marks','homework_corrections','homework_uploads','homework_submission_files','exams','exam_questions','exam_options','exam_keys','exam_attempts','exam_results','live_class_rooms','live_class_joins','organization_memberships','staff_invitations']));


commit;
