-- DRAFT migration (audit track H: FIX_LIST group 12, other single fixes). Apply nothing from this file anywhere but the disposable local test database.
-- Frozen: every earlier migration. Each replaced function starts from its LATEST definition (found by git grep over all migrations, and read from the replayed database):
-- @@HEADER-END@@
begin;

-- ---------------------------------------------------------------------------------------
-- A0-14: private.is_enrolled reads the clock like every other enrollment check (clock_timestamp(), not now(): a long transaction no longer sees an enrollment that has ended).
--   starts from 20261001230357 (the only definition); no lock_timeout (a plain read).
-- ---------------------------------------------------------------------------------------
create or replace function private.is_enrolled(offering_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$ select private.is_active_user() and exists(select 1 from public.enrollments e join public.course_offerings o on o.id=e.offering_id join public.courses c on c.id=o.course_id join public.organizations g on g.id=c.organization_id where e.offering_id=$1 and e.user_id=(select private.current_app_user_id()) and e.status='active' and (e.expires_at is null or e.expires_at>clock_timestamp()) and (e.enrolled_at is null or e.enrolled_at<=clock_timestamp()) and o.status='active' and c.status='published' and g.status='active') $function$;

-- ---------------------------------------------------------------------------------------
-- A1-06: the last-owner rule counts only owners whose profile is active (a suspended owner cannot sign in, so a space could end with nobody who can).
--   private.protect_last_owner() starts from its latest definition (20261010144028; track E added lock_timeout with alter function).
-- ---------------------------------------------------------------------------------------
create or replace function private.protect_last_owner()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
  if old.role = 'owner' and old.status = 'active'
     and (tg_op = 'DELETE' or new.role <> 'owner' or new.status <> 'active') then
    perform 1 from public.organizations o where o.id = old.organization_id for update;
    if not found then
      if tg_op = 'DELETE' then return old; end if;
      return new;
    end if;
    if not exists (
      select 1 from public.organization_memberships m
      where m.organization_id = old.organization_id and m.user_id <> old.user_id
        and m.role = 'owner' and m.status = 'active'
        and exists (select 1 from public.profiles p where p.id = m.user_id and p.status = 'active')
    ) then
      raise exception 'Organization requires an active owner' using errcode = '23514';
    end if;
  end if;
  if tg_op = 'DELETE' then return old; end if;
  return new;
end $function$;

-- ---------------------------------------------------------------------------------------
-- A1-07: private.platform_provision_teacher refuses a new provisioning while the same email has an expired, never-accepted invitation (23505, and the words say to Reissue).
--   starts from its latest definition (20261105130000, the teaching-space name; track E added lock_timeout with alter function). The server maps the message to the reason
--   expired_exists (409); the admin screen has words for it in English and Arabic (pa.err.expired_exists).
-- ---------------------------------------------------------------------------------------
create or replace function private.platform_provision_teacher(p_request jsonb, p_token_hash text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
 u uuid := private.current_app_user_id();
 v_email text; v_days integer := 7; v_hash bytea;
 org uuid; inv uuid; prog uuid; stg uuid; subj uuid; crs uuid; v_expires timestamptz;
 sys jsonb; grd jsonb; sbj jsonb; v_course jsonb; sys_i integer; grd_i integer; sub_i integer;
 v_label text; v_board text; v_slug text; v_title text; v_space text;
 taken_programs text[] := '{}'; taken_stages text[]; taken_subjects text[] := '{}';
 sys_labels text[] := '{}'; grd_labels text[]; sub_labels text[] := '{}';
 grade_keys text[] := '{}'; subject_keys text[] := '{}'; k text;
 grade_stage jsonb := '{}'; subject_ids jsonb := '{}'; n_grades integer := 0;
begin
 if u is null or not private.is_platform_admin() then
  raise exception 'Platform administration denied' using errcode='42501'; end if;
 if p_request is null or jsonb_typeof(p_request) <> 'object' or octet_length(p_request::text) > 20000
  or exists(select 1 from jsonb_object_keys(p_request) x where x not in ('teacherEmail','expiresInDays','systems','subjects','course','spaceName')) then
  raise exception 'Invalid provisioning request' using errcode='22023'; end if;
 v_email := lower(private.clean_text(p_request->'teacherEmail',254,'Teacher email'));
 -- Required: the name the teacher and their students see. clean_text trims, collapses spaces and refuses control characters (1 to 200 characters).
 v_space := private.clean_text(p_request->'spaceName',200,'Teaching space name');
 if v_email !~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$' then raise exception 'Teacher email is invalid' using errcode='22023'; end if;
 if p_request ? 'expiresInDays' then
  if jsonb_typeof(p_request->'expiresInDays') <> 'number' or (p_request->>'expiresInDays') not in ('1','3','7','14','30') then
   raise exception 'Invitation lifetime is not allowed' using errcode='22023'; end if;
  v_days := (p_request->>'expiresInDays')::integer;
 end if;
 v_hash := private.token_hash_bytes(p_token_hash);
 if jsonb_typeof(p_request->'systems') is distinct from 'array' or jsonb_array_length(p_request->'systems') not between 1 and 5
  or jsonb_typeof(p_request->'subjects') is distinct from 'array' or jsonb_array_length(p_request->'subjects') not between 1 and 20
  or jsonb_typeof(p_request->'course') is distinct from 'object' then
  raise exception 'An education system, a subject and a first course are required' using errcode='22023'; end if;
 v_course := p_request->'course';
 if exists(select 1 from jsonb_object_keys(v_course) x where x not in ('title','gradeKey','subjectKey')) then
  raise exception 'Invalid course fields' using errcode='22023'; end if;
 v_title := private.clean_text(v_course->'title',160,'Course title');

 -- One live invitation per email; serialized so a double submit cannot create two portals.
 perform pg_advisory_xact_lock(hashtextextended('teacher-invitation:'||v_email,0));
 if exists(select 1 from private.teacher_invitations where email=v_email and status='pending' and expires_at > clock_timestamp()) then
  raise exception 'A pending invitation already exists for this email' using errcode='23505'; end if;
 -- A1-07: an invitation that expired without being accepted leaves its empty space; a second provisioning for the same email would make another. Refused, with the way out
 -- (Reissue / Replace invitation on that space). A revoked invitation is not this case: the admin chose to end it.
 if exists(select 1 from private.teacher_invitations where email=v_email and status='pending' and expires_at <= clock_timestamp()) then
  raise exception 'An expired invitation already exists for this email. Reissue it instead.' using errcode='23505'; end if;

 insert into public.organizations(name,slug,status)
  values(v_space,'portal-'||substr(replace(gen_random_uuid()::text,'-',''),1,12),'active') returning id into org;

 sys_i := 0;
 for sys in select value from jsonb_array_elements(p_request->'systems') loop
  if jsonb_typeof(sys) <> 'object' or exists(select 1 from jsonb_object_keys(sys) x where x not in ('label','examinationBoard','grades')) then
   raise exception 'Invalid education system' using errcode='22023'; end if;
  v_label := private.clean_text(sys->'label',160,'Education system name');
  if lower(v_label) = any(sys_labels) then raise exception 'Duplicate education system' using errcode='23505'; end if;
  sys_labels := sys_labels || lower(v_label);
  v_board := case when sys ? 'examinationBoard' and jsonb_typeof(sys->'examinationBoard') <> 'null'
   then private.clean_text(sys->'examinationBoard',120,'Examination board') end;
  if jsonb_typeof(sys->'grades') is distinct from 'array' or jsonb_array_length(sys->'grades') not between 1 and 20 then
   raise exception 'Each education system needs 1 to 20 grade levels' using errcode='22023'; end if;
  v_slug := private.next_free_slug(private.slugify(v_label,'education-system'),taken_programs);
  taken_programs := taken_programs || v_slug;
  insert into public.academic_programs(organization_id,slug,label,description,position,status,examination_board)
   values(org,v_slug,v_label,null,sys_i,'active',v_board) returning id into prog;
  sys_i := sys_i + 1;
  grd_i := 0; taken_stages := '{}'; grd_labels := '{}';
  for grd in select value from jsonb_array_elements(sys->'grades') loop
   if jsonb_typeof(grd) <> 'object' or exists(select 1 from jsonb_object_keys(grd) x where x not in ('key','label')) then
    raise exception 'Invalid grade level' using errcode='22023'; end if;
   k := private.clean_text(grd->'key',40,'Grade level key');
   if k !~ '^[a-z0-9_-]+$' or k = any(grade_keys) then raise exception 'Grade level key is invalid or repeated' using errcode='22023'; end if;
   grade_keys := grade_keys || k;
   v_label := private.clean_text(grd->'label',160,'Grade level name');
   if lower(v_label) = any(grd_labels) then raise exception 'Duplicate grade level' using errcode='23505'; end if;
   grd_labels := grd_labels || lower(v_label);
   v_slug := private.next_free_slug(private.slugify(v_label,'grade-level'),taken_stages);
   taken_stages := taken_stages || v_slug;
   insert into public.academic_stages(organization_id,program_id,slug,label,description,position,status)
    values(org,prog,v_slug,v_label,null,grd_i,'active') returning id into stg;
   grade_stage := grade_stage || jsonb_build_object(k,stg);
   grd_i := grd_i + 1; n_grades := n_grades + 1;
  end loop;
 end loop;

 sub_i := 0;
 for sbj in select value from jsonb_array_elements(p_request->'subjects') loop
  if jsonb_typeof(sbj) <> 'object' or exists(select 1 from jsonb_object_keys(sbj) x where x not in ('key','label')) then
   raise exception 'Invalid subject' using errcode='22023'; end if;
  k := private.clean_text(sbj->'key',40,'Subject key');
  if k !~ '^[a-z0-9_-]+$' or k = any(subject_keys) then raise exception 'Subject key is invalid or repeated' using errcode='22023'; end if;
  subject_keys := subject_keys || k;
  v_label := private.clean_text(sbj->'label',160,'Subject name');
  if lower(v_label) = any(sub_labels) then raise exception 'Duplicate subject' using errcode='23505'; end if;
  sub_labels := sub_labels || lower(v_label);
  v_slug := private.next_free_slug(private.slugify(v_label,'subject'),taken_subjects);
  taken_subjects := taken_subjects || v_slug;
  insert into public.academic_subjects(organization_id,slug,label,position) values(org,v_slug,v_label,sub_i) returning id into subj;
  subject_ids := subject_ids || jsonb_build_object(k,subj);
  sub_i := sub_i + 1;
 end loop;

 if jsonb_typeof(v_course->'gradeKey') is distinct from 'string' or not (grade_stage ? (v_course->>'gradeKey'))
  or jsonb_typeof(v_course->'subjectKey') is distinct from 'string' or not (subject_ids ? (v_course->>'subjectKey')) then
  raise exception 'The first course must use one of the configured grade levels and subjects' using errcode='22023'; end if;
 stg := (grade_stage->>(v_course->>'gradeKey'))::uuid;
 subj := (subject_ids->>(v_course->>'subjectKey'))::uuid;
 -- Empty course: no chapters, lessons, groups, students or media. Owner access is inherited
 -- from the organization owner role once the invitation is accepted.
 insert into public.courses(organization_id,title,slug,status,visibility,subject_id)
  values(org,v_title,private.slugify(v_title,'course'),'draft','private',subj) returning id into crs;
 insert into public.course_stage_assignments(course_id,stage_id,organization_id) values(crs,stg,org);
 insert into private.course_stage_versions(course_id,revision) values(crs,1);

 v_expires := clock_timestamp() + make_interval(days => v_days);
 insert into private.teacher_invitations(organization_id,email,token_hash,expires_at,created_by)
  values(org,v_email,v_hash,v_expires,u) returning id into inv;
 perform private.write_platform_audit(u,'portal.provision','organization',org,org,
  jsonb_build_object('invitationId',inv,'courseId',crs,'systems',sys_i,'grades',n_grades,'subjects',sub_i));
 return jsonb_build_object('organizationId',org,'invitationId',inv,'courseId',crs,'expiresAt',v_expires);
end $function$;

-- @@SECTIONS-END@@

-- ---------------------------------------------------------------------------------------
-- Time limits: a create or replace drops the SET clause of a function. lock_timeout = 3 s is set again on every replaced function that had it (the other 76 are untouched).
-- ---------------------------------------------------------------------------------------
alter function private.protect_last_owner() set lock_timeout = '3s';
alter function private.platform_provision_teacher(jsonb,text) set lock_timeout = '3s';
-- @@ALTERS-END@@

notify pgrst,'reload schema';

commit;
