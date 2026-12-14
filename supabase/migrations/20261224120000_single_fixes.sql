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

-- ---------------------------------------------------------------------------------------
-- A2a-06 and A2a-10: private.edit_learning_content (a) refuses an archived course at the top, for every action; (b) edit_module_details takes a title, a summary and a description
--   only (no chapter type, no chapter number: they are refused, 23514 'Invalid chapter details').
--   starts from its latest definition (20261219120000_content_locks, track D2; 20261220120000_time_limits_fanout set lock_timeout with alter function).
-- ---------------------------------------------------------------------------------------
create or replace function private.edit_learning_content(p_course_id uuid, p_action text, p_id uuid, p_parent_id uuid, p_updated_at timestamp with time zone, p_data jsonb)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare target uuid; stamp timestamptz; parent uuid; item jsonb; n integer; i integer; tbl text; parent_col text; cur text;
begin
 -- A2a-07: the caller is checked BEFORE anything is locked, so a person who only knows a course id can no longer queue behind its editors (it was: the course
 -- row FOR UPDATE first, the check after; edit_course_structure already checks first). Same refusal, same words.
 -- A0-05: no save locks the whole course row any more (it was FOR UPDATE for every action). Order everywhere: course, then chapter, then lesson, then part or block.
 --   * create_module, reorder_modules and delete_segment change the chapter list or remove a row: the course FOR NO KEY UPDATE (see each).
 --   * create_lesson and reorder_lessons take the course FOR SHARE first (the lock refuse_archived_structure takes on every insert and every position change, now taken
 --     before the chapter instead of under it), then their chapter FOR NO KEY UPDATE; a title edit takes the course FOR SHARE too, only when the title changes.
 --   * create_segment and reorder_segments take their lesson FOR NO KEY UPDATE; edit_block, edit_segment, edit_lesson, edit_module, edit_module_details,
 --     set_lesson_cover, attach_resource and remove_resource take only their own row FOR NO KEY UPDATE, at the updated_at check.
 -- FOR SHARE on the course does not conflict with another FOR SHARE, nor with FOR KEY SHARE (a join request, a foreign-key check): two editors of one course no
 -- longer queue, and a structural action (course FOR NO KEY UPDATE) still waits for a create or a reorder in flight and makes it wait.
 if not private.can_edit_course(p_course_id) then raise exception 'Content editing denied' using errcode='42501'; end if;
 if p_data is null or jsonb_typeof(p_data)<>'object' then raise exception 'Invalid content' using errcode='23514'; end if;
 -- A2a-06: an archived course takes no content edit at all (before this, only the structure actions and delete_segment refused it; a lesson, a part or a block of an archived
 -- course could still be edited). A plain read, no lock: delete_segment and the structure actions still check again under their own locks. The same words and reason as theirs.
 if exists(select 1 from public.courses c where c.id=p_course_id and c.status='archived') then raise exception 'Course archived' using errcode='PT409',detail='{"reasons":["archived"]}'; end if;
 -- delete_segment (the lesson editor, 20261212120000): one part, with the updated_at the teacher read. An archived course is refused first, as every structure
 -- change is. Refused (23503, a JSON detail of reasons and counts) while any student progress, any homework or any homework submission points at the part:
 -- nothing is hidden and nothing is forced. Otherwise its attachments and the part go in this one transaction. An upload no longer referenced afterwards is
 -- archived by the existing cleanup (archive_unused_lesson_upload, then the Storage object is removed), exactly as an unused upload is today.
 if p_action='delete_segment' then
  declare reasons text[];
  begin
   -- A0-05: a delete is structural: the course FOR NO KEY UPDATE (was FOR UPDATE), taken here so that the archived check below reads the status of an archive in flight.
   perform 1 from public.courses c where c.id=p_course_id for no key update;
   if exists(select 1 from public.courses c where c.id=p_course_id and c.status='archived') then raise exception 'Course archived' using errcode='PT409',detail='{"reasons":["archived"]}'; end if;
   if p_data<>'{}'::jsonb then raise exception 'Invalid content' using errcode='23514'; end if;
   select s.updated_at into stamp from public.lesson_segments s join public.lessons l on l.id=s.lesson_id join public.course_modules m on m.id=l.module_id
    where s.id=p_id and m.course_id=p_course_id for update of s;
   if stamp is null then raise exception 'Content unavailable' using errcode='42501'; end if;
   if p_updated_at is null or stamp is distinct from p_updated_at then raise exception 'Content changed. Reload.' using errcode='PT409'; end if;
   -- Every foreign key that references public.lesson_segments: lesson_resources (deleted with the part), lesson_segment_progress and homework_assignments
   -- (blockers), and through homework_assignments the submissions (a blocker of their own, so the words can say students handed work in).
   reasons:=array_remove(array[
    case when exists(select 1 from public.homework_submissions hs join public.homework_assignments a on a.id=hs.assignment_id where a.segment_id=p_id) then 'student_work' end,
    case when exists(select 1 from public.homework_assignments a where a.segment_id=p_id) then 'homework' end,
    case when exists(select 1 from public.lesson_segment_progress p where p.segment_id=p_id) then 'student_progress' end
   ]::text[],null);
   if cardinality(reasons)>0 then
    raise exception 'Content is in use' using errcode='23503',detail=jsonb_build_object('reasons',to_jsonb(reasons),'segmentIds',jsonb_build_array(p_id),
     'homework',(select count(distinct a.family_id) from public.homework_assignments a where a.segment_id=p_id))::text;
   end if;
   begin
    delete from public.lesson_resources where segment_id=p_id;
    delete from public.lesson_segments where id=p_id;
   exception when foreign_key_violation or restrict_violation then
    raise exception 'Content is in use' using errcode='23503',detail=jsonb_build_object('reasons',jsonb_build_array('in_use'),'segmentIds',jsonb_build_array(p_id))::text;
   end;
   return p_id;
  end;
 end if;

 if p_action='edit_module_details' then
  -- A0-05: a title change is what refuse_archived_structure takes the course FOR SHARE for; take it first, then the chapter row (FOR NO KEY UPDATE, was FOR UPDATE).
  if (select m.title from public.course_modules m where m.id=p_id and m.course_id=p_course_id) is distinct from trim(p_data->>'title') then perform 1 from public.courses c where c.id=p_course_id for share; end if;
  select m.updated_at into stamp from public.course_modules m where m.id=p_id and m.course_id=p_course_id for no key update;
  if stamp is null then raise exception 'Module unavailable' using errcode='42501'; end if;
  if p_updated_at is null or stamp is distinct from p_updated_at then raise exception 'Content changed. Reload.' using errcode='PT409'; end if;
  -- A2a-10: the chapter type and number are no longer inputs (the screen never sends them; the type is always Chapter and the number is the chapter's position). A request that
  -- still carries either is refused, not silently discarded.
  if (p_data-array['title','summary','description'])<>'{}'::jsonb
   or length(trim(coalesce(p_data->>'title',''))) not between 1 and 120
   or length(coalesce(p_data->>'summary',''))>200 or length(coalesce(p_data->>'description',''))>2000 then
   raise exception 'Invalid chapter details' using errcode='23514';
  end if;
  update public.course_modules set title=trim(p_data->>'title'),
   summary=coalesce(p_data->>'summary',''),description=coalesce(p_data->>'description','') where id=p_id;
  return p_id;
 end if;
 if p_action='set_lesson_cover' then
  select l.updated_at,l.cover_asset_id into stamp,target from public.lessons l join public.course_modules m on m.id=l.module_id where l.id=p_id and m.course_id=p_course_id for no key update of l;
  if stamp is null then raise exception 'Lesson unavailable' using errcode='42501'; end if;
  if p_updated_at is null or stamp is distinct from p_updated_at then raise exception 'Content changed. Reload.' using errcode='PT409'; end if;
  if not (p_data ? 'cover_asset_id') or (p_data-'cover_asset_id')<>'{}'::jsonb then raise exception 'Invalid cover input' using errcode='23514'; end if;
  update public.lessons set cover_asset_id=(p_data->>'cover_asset_id')::uuid where id=p_id;
  return p_id;
 end if;

 if p_action in ('create_module','edit_module','reorder_modules') then
  tbl:='course_modules'; parent_col:='course_id'; parent:=p_course_id;
  -- A2a-09: the parent of a chapter is the course: a new chapter and a reorder of the chapters take it FOR NO KEY UPDATE (was FOR UPDATE).
  if p_action<>'edit_module' then perform 1 from public.courses c where c.id=p_course_id for no key update; end if;
 elsif p_action in ('create_lesson','edit_lesson','reorder_lessons') then
  tbl:='lessons'; parent_col:='module_id';
  if p_action='edit_lesson' then select l.module_id into parent from public.lessons l where l.id=p_id; else parent:=p_parent_id; end if;
  if p_action='edit_lesson' then
   if not exists(select 1 from public.course_modules m where m.id=parent and m.course_id=p_course_id) then raise exception 'Module unavailable' using errcode='42501'; end if;
  else
   -- A2a-09: the course FOR SHARE (what the archive trigger takes on the insert or the position change), then the chapter FOR NO KEY UPDATE: two creates or reorders
   -- under one chapter queue, and neither waits for anything in another chapter. The existence check and the lock are one statement.
   perform 1 from public.courses c where c.id=p_course_id for share;
   perform 1 from public.course_modules m where m.id=parent and m.course_id=p_course_id for no key update;
   if not found then raise exception 'Module unavailable' using errcode='42501'; end if;
  end if;
 elsif p_action='edit_block' then
  tbl:='lesson_blocks'; parent_col:='lesson_id';select b.lesson_id into parent from public.lesson_blocks b where b.id=p_id;
  if not exists(select 1 from public.lessons l join public.course_modules m on m.id=l.module_id where l.id=parent and m.course_id=p_course_id) then raise exception 'Lesson unavailable' using errcode='42501'; end if;
 elsif p_action in ('create_segment','edit_segment','reorder_segments','attach_resource','remove_resource') then
  tbl:='lesson_segments'; parent_col:='lesson_id';
  if p_action in ('edit_segment','attach_resource','remove_resource') then select s.lesson_id into parent from public.lesson_segments s where s.id=p_id; else parent:=p_parent_id; end if;
  if p_action in ('create_segment','reorder_segments') then
   -- A2a-09: the parent of a part is its lesson, FOR NO KEY UPDATE (the existence check and the lock are one statement).
   perform 1 from public.lessons l join public.course_modules m on m.id=l.module_id where l.id=parent and m.course_id=p_course_id for no key update of l;
   if not found then raise exception 'Lesson unavailable' using errcode='42501'; end if;
  elsif not exists(select 1 from public.lessons l join public.course_modules m on m.id=l.module_id where l.id=parent and m.course_id=p_course_id) then raise exception 'Lesson unavailable' using errcode='42501'; end if;
 else raise exception 'Unknown content action' using errcode='23514'; end if;
 if p_action like 'create_%' then
  if length(trim(coalesce(p_data->>'title',''))) not between 1 and 200 then raise exception 'Title required' using errcode='23514'; end if;
  execute format('select coalesce(max(position),-1)+1 from public.%I where %I=$1',tbl,parent_col) into n using parent;
  if n>=500 then raise exception 'Content limit reached' using errcode='23514'; end if;
  execute format('insert into public.%I(%I,title,position) values($1,$2,$3) returning id',tbl,parent_col) into target using parent,trim(p_data->>'title'),n;
  return target;
 end if;
 if p_action like 'reorder_%' then
  if jsonb_typeof(p_data->'items') is distinct from 'array' or jsonb_array_length(p_data->'items')>500 then raise exception 'Invalid order' using errcode='23514'; end if;
  execute format('select count(*) from public.%I where %I=$1',tbl,parent_col) into n using parent;
  if n<>jsonb_array_length(p_data->'items') or n<>(select count(distinct x->>'id') from jsonb_array_elements(p_data->'items') x) then raise exception 'Order changed. Reload.' using errcode='PT409'; end if;
  for item in select value from jsonb_array_elements(p_data->'items') loop
   execute format('select updated_at from public.%I where id=$1 and %I=$2 for no key update',tbl,parent_col) into stamp using (item->>'id')::uuid,parent;
   if stamp is null or stamp is distinct from (item->>'updated_at')::timestamptz then raise exception 'Content changed. Reload.' using errcode='PT409'; end if;
  end loop;
  -- Temporarily shift above the current maximum to satisfy immediate UNIQUE indexes.
  execute format('select coalesce(max(position),0)+1 from public.%I where %I=$1',tbl,parent_col) into i using parent;
  execute format('update public.%I set position=position+$2 where %I=$1',tbl,parent_col) using parent,i;
  i:=0;
  for item in select value from jsonb_array_elements(p_data->'items') loop
   execute format('update public.%I set position=$2 where id=$1',tbl) using (item->>'id')::uuid,i; i:=i+1;
  end loop;
  return parent;
 end if;
 -- A0-05: a title change on a chapter or a lesson takes the course FOR SHARE first (what the archive trigger would take under the row lock: a row-then-course order
 -- against a structural action's course-then-row order is a deadlock); the row itself FOR NO KEY UPDATE at the check, so the stale check and the write are one step.
 if p_action in ('edit_module','edit_lesson') then
  execute format('select title from public.%I where id=$1 and %I=$2',tbl,parent_col) into cur using p_id,parent;
  if cur is distinct from trim(p_data->>'title') then perform 1 from public.courses c where c.id=p_course_id for share; end if;
 end if;
 execute format('select updated_at from public.%I where id=$1 and %I=$2 for no key update',tbl,parent_col) into stamp using p_id,parent;
 if stamp is null then raise exception 'Content unavailable' using errcode='42501'; end if;
 if p_updated_at is null or stamp is distinct from p_updated_at then raise exception 'Content changed. Reload.' using errcode='PT409'; end if;
 if p_action='edit_block' then
  if jsonb_typeof(p_data->'text') is distinct from 'string' or length(p_data->>'text')>100000 or not exists(select 1 from public.lesson_blocks b where b.id=p_id and b.block_type in ('text','heading','callout')) then raise exception 'Invalid text block' using errcode='23514'; end if;
  update public.lesson_blocks set content=(content-'html')||jsonb_build_object('text',p_data->>'text') where id=p_id;return p_id;
 end if;
 if p_action='attach_resource' then
  insert into public.lesson_resources(segment_id,name,media_asset_id) values(p_id,p_data->>'name',(p_data->>'asset_id')::uuid) returning id into target;
  update public.lesson_segments set title=title where id=p_id; return target;
 elsif p_action='remove_resource' then
  delete from public.lesson_resources where id=(p_data->>'resource_id')::uuid and segment_id=p_id;
  update public.lesson_segments set title=title where id=p_id; return p_id;
 end if;
 if length(trim(coalesce(p_data->>'title',''))) not between 1 and 200 or length(coalesce(p_data->>'description',''))>100000 then raise exception 'Invalid title/description' using errcode='23514'; end if;
 if p_action='edit_module' then update public.course_modules set title=trim(p_data->>'title'),description=coalesce(p_data->>'description',''),group_type=coalesce(p_data->>'group_type',group_type) where id=p_id;
 elsif p_action='edit_lesson' then
  update public.lessons set title=trim(p_data->>'title'),description=coalesce(p_data->>'description',''),status=p_data->>'status' where id=p_id;
 else
  if p_data->>'status'='published' and nullif(trim(p_data->>'description'),'') is null and nullif(p_data->>'video_url','') is null and nullif(p_data->>'video_asset_id','') is null and not exists(select 1 from public.lesson_resources r where r.segment_id=p_id) and not exists(select 1 from public.lesson_blocks b where b.lesson_id=parent) then raise exception 'Add video, notes or a resource first' using errcode='23514'; end if;
  update public.lesson_segments set title=trim(p_data->>'title'),description=coalesce(p_data->>'description',''),status=p_data->>'status',video_url=nullif(p_data->>'video_url',''),video_asset_id=nullif(p_data->>'video_asset_id','')::uuid,thumbnail_asset_id=nullif(p_data->>'thumbnail_asset_id','')::uuid where id=p_id;
 end if;
 return p_id;
end $function$;

-- ---------------------------------------------------------------------------------------
-- A4-05: a weekly slot whose local time does not exist on its day (the hour skipped when Cairo's summer time starts, 2027-04-30 from 00:00 to 01:00) used to be skipped: that week
-- had no session. It is now created at the first local minute that exists (01:00). The conversion is one small stable helper so that it can be proved on its own (the Group
-- timezone is Africa/Cairo only, and that day is beyond the 90-day horizon today). A time that happens twice (the hour when summer time ends) is unchanged: one session, at the
-- instant PostgreSQL has always chosen for it (the standard-time one).
--   private.materialize_group starts from its latest definition (20261014054726, the A4-03 top-up check; 20261220120000 set lock_timeout with alter function).
-- ---------------------------------------------------------------------------------------
create or replace function private.group_slot_time(p_day date,p_time time,p_timezone text) returns timestamptz language plpgsql stable set search_path='' as $$
declare local_t timestamp:=p_day+p_time; t timestamptz;
begin
 t:=local_t at time zone p_timezone;
 -- a local time that does not exist comes back as a different local time: step forward a minute at a time to the first one that does (at most the length of the gap, an hour)
 while (t at time zone p_timezone)<>local_t loop local_t:=local_t+interval '1 minute'; t:=local_t at time zone p_timezone; end loop;
 return t;
end$$;
revoke all on function private.group_slot_time(date,time,text) from public, anon, authenticated;
create or replace function private.materialize_group(p_group uuid)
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
   t:=private.group_slot_time(d,r.local_time,g.timezone);
   if t<r.created_at then continue; end if;
   insert into public.group_sessions(group_id,schedule_id,occurrence_date,title,starts_at,ends_at,original_starts_at,original_ends_at,mode,location,join_url,instructions,created_by,updated_by)
   values(g.id,r.id,d,g.name,t,t+make_interval(mins=>r.duration_minutes),t,t+make_interval(mins=>r.duration_minutes),g.mode,g.location,g.join_url,g.instructions,g.created_by,g.created_by)
   on conflict(schedule_id,occurrence_date) do nothing;
  end loop;
  update public.group_schedules set materialized_through=last_day where id=r.id;
 end loop;
end$function$;

-- ---------------------------------------------------------------------------------------
-- A5-05 and A5-06: private.homework_work.
--   A5-05: a save with a null or incomplete payload is refused at the top (23514 'Invalid answer snapshot'), before anything is deleted.
--   A5-06: an essay answer may be 20,000 characters in Arabic as in English. The table limit was 30,000 bytes (about 15,000 Arabic letters, two bytes each, and a raw table
--   error beyond it). Option taken: the table limit is raised to 80,000 bytes, which holds 20,000 Arabic letters (40,000 bytes) with room for the option list; the function checks
--   the stored size itself and answers the existing 'Invalid question answer' (23514) for anything that would not fit (for example 20,000 four-byte characters), so a raw
--   table error never reaches a student. The character limit (20,000) is unchanged. The other option (counting bytes in the function) would have kept Arabic at about 15,000.
--   starts from its latest definition (20261218120000_run_locks, track D1, which carries the A5-10 order; 20261220120000_time_limits_fanout set lock_timeout with alter function).
-- ---------------------------------------------------------------------------------------
alter table public.homework_responses drop constraint homework_responses_response_check;
alter table public.homework_responses add constraint homework_responses_response_check check (octet_length(response::text)<=80000) not valid;
alter table public.homework_responses validate constraint homework_responses_response_check;
create or replace function private.homework_work(p_assignment uuid, p_action text, p_submission uuid DEFAULT NULL::uuid, p_revision bigint DEFAULT NULL::bigint, p_data jsonb DEFAULT '{}'::jsonb)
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
 -- A5-05: a save needs a complete snapshot (answers and fileIds, both lists). A null or incomplete payload used to pass the checks below (a null comparison is not a refusal) and
 -- then deleted the draft's answers. Refused first, with the words the later check has always used.
 if p_action='save' and (p_data is null or jsonb_typeof(p_data->'answers') is distinct from 'array' or jsonb_typeof(p_data->'fileIds') is distinct from 'array') then raise exception 'Invalid answer snapshot' using errcode='23514';end if;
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
    -- A5-06: the table keeps an answer to 80,000 bytes. 20,000 characters is the limit for every language; this refuses what could not be stored, in the same words, before the table does.
    if octet_length(jsonb_build_object('optionIds',to_jsonb(ids),'text',r->>'text')::text)>80000 then raise exception 'Invalid question answer' using errcode='23514';end if;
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

-- ---------------------------------------------------------------------------------------
-- A5-07: when a corrected version of a homework is published, a student who has not started sees only the newest version, and cannot start an old one. A student with work on an
--   old version (any submission, draft or handed in) keeps that version: reading it, saving, handing in and retrying are unchanged. The refusal to start an old version comes
--   through private.homework_enrolled (42501 'Active enrollment required', which the route already answers as "unavailable"). A version is old when a LATER version of the same
--   family is published; unpublishing the newer version opens the old one again. Teachers and assistants see every version, as before.
--   private.caller_visible_homework and private.homework_enrolled start from their latest definitions (20261128120000_my_scope_groups_work); neither carries lock_timeout.
-- ---------------------------------------------------------------------------------------
create or replace function private.caller_visible_homework()
 RETURNS SETOF uuid
 LANGUAGE sql
 STABLE SECURITY DEFINER ROWS 50
 SET search_path TO ''
AS $function$
 with me as materialized (select private.current_app_user_id() id)
 select a.id from public.homework_assignments a where a.course_id in (select private.caller_editable_courses())
 union
 select a.id from public.homework_assignments a where a.offering_id in (select private.my_supported_offerings())
 union
 select a.id from public.homework_assignments a join public.course_offerings o on o.id=a.offering_id join public.courses c on c.id=a.course_id
  join public.lessons l on l.id=a.lesson_id left join public.lesson_segments s on s.id=a.segment_id
 where a.status='published' and o.status='active' and c.status='published' and l.status='published' and (a.segment_id is null or s.status='published')
  and a.offering_id in (select private.caller_enrolled_offerings())
  and (not exists(select 1 from public.homework_assignments n where n.family_id=a.family_id and n.version>a.version and n.status='published')
   or exists(select 1 from public.homework_submissions hs where hs.assignment_id=a.id and hs.user_id=(select id from me)))
  and exists(select 1 from public.enrollments e where e.offering_id=a.offering_id and e.user_id=(select id from me) and e.status='active'
   and (e.enrolled_at is null or e.enrolled_at<=clock_timestamp()) and (e.expires_at is null or clock_timestamp()<e.expires_at))
$function$;

create or replace function private.homework_enrolled(p_assignment uuid)
 RETURNS boolean
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
 with me as materialized (select private.current_app_user_id() id)
 select exists(select 1 from public.homework_assignments a join public.course_offerings o on o.id=a.offering_id join public.courses c on c.id=a.course_id
 join public.lessons l on l.id=a.lesson_id left join public.lesson_segments s on s.id=a.segment_id
 where a.id=p_assignment and a.status='published' and o.status='active' and c.status='published' and l.status='published'
 and (not exists(select 1 from public.homework_assignments n where n.family_id=a.family_id and n.version>a.version and n.status='published')
  or exists(select 1 from public.homework_submissions hs where hs.assignment_id=a.id and hs.user_id=(select id from me)))
 and (a.segment_id is null or s.status='published')
 and exists(select 1 from public.enrollments e join public.course_offerings eo on eo.id=e.offering_id join public.courses ec on ec.id=eo.course_id
  join public.organizations eg on eg.id=ec.organization_id
  where e.offering_id=a.offering_id and e.user_id=(select id from me) and e.status='active' and (e.expires_at is null or e.expires_at>now())
   and (e.enrolled_at is null or e.enrolled_at<=now()) and eo.status='active' and ec.status='published' and eg.status='active')
 and exists(select 1 from public.enrollments e where e.offering_id=a.offering_id and e.user_id=(select id from me) and e.status='active' and (e.enrolled_at is null or e.enrolled_at<=clock_timestamp()) and (e.expires_at is null or clock_timestamp()<e.expires_at)))
$function$;

-- ---------------------------------------------------------------------------------------
-- A0-09 and A6a-08: a detail-only exam save (private.exam_save) locks the exam FOR NO KEY UPDATE, and a student's answer save (private.exam_work, action save) takes it FOR KEY SHARE, so a
--   teacher renaming a live exam no longer pauses every student's answer saves (and the saves no longer pause the rename). Proof: scripts/single-fixes-proof.cjs, before and after.
--   A6a-08 (the length checks, in exam_save) is below in the same function; A6a-09 (a refused late save returns the refusal) is in exam_work.
--   private.exam_save and private.exam_lifecycle start from 20261128140000_full_time_rule; private.exam_work from 20261218120000_run_locks (track D1); lock_timeout is set again below.
-- ---------------------------------------------------------------------------------------
create or replace function private.exam_save(p_exam uuid, p_offering uuid, p_revision bigint, p_definition jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare u uuid:=(select private.current_app_user_id());e private.exams;d jsonb:=coalesce(p_definition,'{}'::jsonb);course uuid;started boolean:=false;
 q jsonb;qi integer:=0;qid uuid;o jsonb;oi integer;oid_ uuid;ids uuid[];correct uuid[];qtype text;img uuid;mimg uuid;tolerance numeric;num numeric;before_ jsonb;qo jsonb;qc jsonb;draft_ boolean;nt text;omin integer;cmin integer;
begin
 if u is null or not private.is_active_user() then raise exception 'Sign in required' using errcode='42501';end if;
 if coalesce(jsonb_typeof(d),'')<>'object' or exists(select 1 from jsonb_object_keys(d) k where k not in ('kind','title','description','chapterIds','coversAllChapters','heldOn','maxMarks','timing','startingFrom',
   'opensAt','closesAt','timeLimitMinutes','tries','shuffle','photosAllowed','autoRelease','protectAnswers','questions'))
  or (d ? 'title' and coalesce(jsonb_typeof(d->'title'),'')<>'string') or (d ? 'description' and coalesce(jsonb_typeof(d->'description'),'')<>'string')
  or exists(select 1 from unnest(array['coversAllChapters','shuffle','photosAllowed','autoRelease','protectAnswers']) k where d ? k and coalesce(jsonb_typeof(d->k),'')<>'boolean')
  or (d ? 'chapterIds' and (coalesce(jsonb_typeof(d->'chapterIds'),'')<>'array' or jsonb_array_length(d->'chapterIds')>200)) or (d ? 'questions' and coalesce(jsonb_typeof(d->'questions'),'')<>'array')
  or (d ? 'maxMarks' and (coalesce(jsonb_typeof(d->'maxMarks'),'')<>'number' or d->>'maxMarks' !~ '^\d{1,4}$'))
  or (d ? 'timeLimitMinutes' and coalesce(jsonb_typeof(d->'timeLimitMinutes'),'')<>'null' and (coalesce(jsonb_typeof(d->'timeLimitMinutes'),'')<>'number' or d->>'timeLimitMinutes' !~ '^\d{1,4}$'))
  or exists(select 1 from unnest(array['heldOn','startingFrom']) k where d ? k and coalesce(jsonb_typeof(d->k),'')<>'null' and (coalesce(jsonb_typeof(d->k),'')<>'string' or d->>k !~ '^\d{4}-\d{2}-\d{2}$'))
  or (d ? 'timing' and d->>'timing' is distinct from 'per_group' and d->>'timing' is distinct from 'same_time')
  or (d ? 'tries' and coalesce(d->>'tries','') not in ('one_time','fix_mistakes','from_zero')) then raise exception 'Invalid exam' using errcode='23514';end if;
 -- A6a-08: the lengths the tables keep (title 200, notes 8,000, a question 10,000, an option 500, a model answer 10,000 characters) are checked here, before anything is written, and answered
 -- as 23514 with a plain message and a detail naming the field. Before this, a text over the limit reached the table's own check and came back as a raw constraint error.
 if length(btrim(coalesce(d->>'title','')))>200 then raise exception 'The title is too long' using errcode='23514',detail='{"reason":"too_long","field":"title","max":200}';end if;
 if length(coalesce(d->>'description',''))>8000 then raise exception 'The notes are too long' using errcode='23514',detail='{"reason":"too_long","field":"description","max":8000}';end if;
 if d ? 'questions' then
  qi:=0;
  for q in select x from jsonb_array_elements(d->'questions') x loop
   qi:=qi+1;
   if coalesce(jsonb_typeof(q),'')<>'object' then continue;end if;
   if coalesce(jsonb_typeof(q->'text'),'')='string' and length(q->>'text')>10000 then raise exception 'Question % is too long',qi using errcode='23514',detail='{"reason":"too_long","field":"question","max":10000}';end if;
   if coalesce(jsonb_typeof(q->'options'),'')='array' and exists(select 1 from jsonb_array_elements(q->'options') x where coalesce(jsonb_typeof(x),'')='string' and length(x#>>'{}')>500) then
    raise exception 'An option of question % is too long',qi using errcode='23514',detail='{"reason":"too_long","field":"option","max":500}';end if;
   if coalesce(jsonb_typeof(q->'modelText'),'')='string' and length(q->>'modelText')>10000 then raise exception 'The model answer of question % is too long',qi using errcode='23514',detail='{"reason":"too_long","field":"model_answer","max":10000}';end if;
  end loop;
  qi:=0;
 end if;
 if p_exam is null then
  select o.course_id into course from public.course_offerings o where o.id=p_offering;
  if course is null or not private.can_edit_course(course) then raise exception 'Exam denied' using errcode='42501';end if;
  if coalesce(d->>'kind','') not in ('online','paper') then raise exception 'Choose online or paper' using errcode='23514';end if;
  oid_:=gen_random_uuid();
  insert into private.exams(id,family_id,course_id,offering_id,kind,title,timing,tries_mode,max_marks,created_by)
   values(oid_,oid_,course,p_offering,d->>'kind',coalesce(nullif(btrim(d->>'title'),''),'Exam'),case when d->>'kind'='online' then 'per_group' end,
    case when d->>'kind'='online' then 'one_time' end,case when d->>'kind'='paper' then 100 end,u) returning * into e;
 else
  -- A0-09: a save that only changes the details (name, notes, chapters, the held-on day) takes the exam FOR NO KEY UPDATE, which does not conflict with the FOR KEY SHARE a student's
  -- answer save takes: a rename no longer makes every saving student wait. Anything else (times, questions, settings) keeps FOR UPDATE.
  if not exists(select 1 from jsonb_object_keys(d) k where k not in ('kind','title','description','chapterIds','coversAllChapters','heldOn')) then
   select * into e from private.exams where id=p_exam for no key update;
  else
   select * into e from private.exams where id=p_exam for update;
  end if;
  if e.id is null or not private.exam_staff(e.id,'author') then raise exception 'Exam denied' using errcode='42501';end if;
  if p_offering is not null and p_offering<>e.offering_id then raise exception 'An exam keeps its run' using errcode='23514';end if;
  if p_revision is distinct from e.revision then raise exception 'The exam changed; reload' using errcode='PT409',detail='{"reason":"stale"}';end if;
  if e.status='archived' then raise exception 'Archived exams are read only' using errcode='23514';end if;
  if d ? 'kind' and d->>'kind' is distinct from e.kind then raise exception 'An exam keeps its kind' using errcode='23514';end if;
  started:=exists(select 1 from private.exam_attempts where exam_id=e.id) or exists(select 1 from private.exam_results where exam_id=e.id);
  -- Once a student started (or a paper mark exists) only the details change; the times move with Reschedule.
  if started and exists(select 1 from jsonb_object_keys(d) k where k not in ('kind','title','description','chapterIds','coversAllChapters','heldOn')) then
   raise exception 'Students have started; only the details can change' using errcode='PT409',detail='{"reason":"started"}';end if;
 end if;
 before_:=private.exam_settings_json(e.id);
 if e.kind='paper' and exists(select 1 from jsonb_object_keys(d) k where k in ('timing','startingFrom','opensAt','closesAt','timeLimitMinutes','tries','shuffle','photosAllowed','autoRelease','protectAnswers','questions')) then
  raise exception 'A paper exam has a maximum mark only' using errcode='23514';end if;
 if e.kind='online' and (d ? 'maxMarks' or (d ? 'heldOn' and coalesce(jsonb_typeof(d->'heldOn'),'')<>'null')) then raise exception 'An online exam adds up its questions' using errcode='23514';end if;
 update private.exams set
  title=case when d ? 'title' then btrim(d->>'title') else title end,
  description=case when d ? 'description' then d->>'description' else description end,
  covers_all_chapters=case when d ? 'coversAllChapters' then (d->>'coversAllChapters')::boolean else covers_all_chapters end,
  held_on=case when d ? 'heldOn' then (d->>'heldOn')::date else held_on end,
  max_marks=case when d ? 'maxMarks' then (d->>'maxMarks')::integer else max_marks end,
  time_limit_minutes=case when d ? 'timeLimitMinutes' then (d->>'timeLimitMinutes')::integer else time_limit_minutes end,
  tries_mode=case when d ? 'tries' then d->>'tries' else tries_mode end,
  shuffle=case when d ? 'shuffle' then (d->>'shuffle')::boolean else shuffle end,
  photos_allowed=case when d ? 'photosAllowed' then (d->>'photosAllowed')::boolean else photos_allowed end,
  auto_release=case when d ? 'autoRelease' then (d->>'autoRelease')::boolean else auto_release end,
  protect_answers=case when d ? 'protectAnswers' then (d->>'protectAnswers')::boolean else protect_answers end
 where id=e.id returning * into e;
 if e.kind='online' and (d ? 'timing' or d ? 'startingFrom' or d ? 'opensAt' or d ? 'closesAt') then perform private.exam_apply_timing(e.id,d);end if;
 if d ? 'chapterIds' then
  if exists(select 1 from jsonb_array_elements(d->'chapterIds') x where coalesce(jsonb_typeof(x),'')<>'string' or x#>>'{}' !~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$') then raise exception 'Invalid chapters' using errcode='23514';end if;
  delete from private.exam_chapters where exam_id=e.id;
  insert into private.exam_chapters(exam_id,module_id) select distinct e.id,(x#>>'{}')::uuid from jsonb_array_elements(d->'chapterIds') x;
 end if;
 draft_:=e.status='draft';
 if d ? 'questions' then
  if jsonb_array_length(d->'questions')>100 then raise exception 'At most 100 questions' using errcode='23514';end if;
  delete from private.exam_questions where exam_id=e.id;
  for q in select x from jsonb_array_elements(d->'questions') x loop
   if coalesce(jsonb_typeof(q),'')<>'object' or exists(select 1 from jsonb_object_keys(q) k where k not in ('type','text','imageId','points','options','correct','numberValue','tolerance','responseMode','modelText','modelImageId'))
    or coalesce(q->>'type','') not in ('choice','single_choice','multiple_choice','number','essay') or (q ? 'text' and coalesce(jsonb_typeof(q->'text'),'')<>'string')
    or (q ? 'points' and (coalesce(jsonb_typeof(q->'points'),'')<>'number' or q->>'points' !~ '^\d{1,4}$')) or (q ? 'modelText' and coalesce(jsonb_typeof(q->'modelText'),'')<>'string')
    or (q ? 'responseMode' and coalesce(q->>'responseMode','') not in ('text','photo','both'))
    or exists(select 1 from unnest(array['imageId','modelImageId']) k where q ? k and coalesce(jsonb_typeof(q->k),'')<>'null' and (coalesce(jsonb_typeof(q->k),'')<>'string' or q->>k !~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'))
   then raise exception 'Invalid question %',qi+1 using errcode='23514';end if;
   img:=(q->>'imageId')::uuid;mimg:=(q->>'modelImageId')::uuid;
   -- Pictures: ready uploads of an exam of this family, for this use.
   if img is not null and not exists(select 1 from private.exam_uploads x join private.exams s on s.id=x.exam_id where x.id=img and x.purpose='question' and x.status='ready' and s.family_id=e.family_id) then
    raise exception 'Question picture unavailable' using errcode='23503';end if;
   if mimg is not null and not exists(select 1 from private.exam_uploads x join private.exams s on s.id=x.exam_id where x.id=mimg and x.purpose='model' and x.status='ready' and s.family_id=e.family_id) then
    raise exception 'Model answer picture unavailable' using errcode='23503';end if;
   qtype:=case when q->>'type' in ('choice','single_choice','multiple_choice') then 'choice' else q->>'type' end;
   insert into private.exam_questions(exam_id,position,type,text,image_id,points,response_mode)
    values(e.id,qi,case when qtype='choice' then 'single_choice' else qtype end,coalesce(q->>'text',''),img,coalesce((q->>'points')::integer,1),
     case when qtype='essay' then coalesce(q->>'responseMode','text') else 'text' end) returning id into qid;
   correct:='{}';num:=null;tolerance:=0;
   if qtype='choice' then
    -- 2 to 8 options (A to H), one or more right ones: one right answer is single choice, more is multiple choice (the type is derived).
    -- A draft may hold a choice still without options or a right answer; a published exam needs 2 to 8 options and one or more right ones.
    omin:=case when draft_ then 0 else 2 end;cmin:=case when draft_ then 0 else 1 end;
    qo:=case when draft_ and not q ? 'options' then '[]'::jsonb else q->'options' end;qc:=case when draft_ and not q ? 'correct' then '[]'::jsonb else q->'correct' end;
    if coalesce(jsonb_typeof(qo),'')<>'array' or jsonb_array_length(qo) not between omin and 8 or coalesce(jsonb_typeof(qc),'')<>'array' or jsonb_array_length(qc)<cmin
     or exists(select 1 from jsonb_array_elements(qo) x where coalesce(jsonb_typeof(x),'')<>'string')
     or exists(select 1 from jsonb_array_elements(qc) x where coalesce(jsonb_typeof(x),'')<>'number' or x#>>'{}' !~ '^\d$' or (x#>>'{}')::integer>=jsonb_array_length(qo))
     or (select count(distinct x#>>'{}') from jsonb_array_elements(qc) x)<>jsonb_array_length(qc) then raise exception 'Question %: options and right answers',qi+1 using errcode='23514';end if;
    oi:=0;ids:='{}';
    for o in select x from jsonb_array_elements(qo) x loop
     insert into private.exam_options(question_id,position,text) values(qid,oi,o#>>'{}') returning id into oid_;
     ids:=ids||oid_;oi:=oi+1;
    end loop;
    correct:=array(select ids[(x#>>'{}')::integer+1] from jsonb_array_elements(qc) x);
    update private.exam_questions set type=case when cardinality(correct)>1 then 'multiple_choice' else 'single_choice' end where id=qid;
   elsif q ? 'options' or q ? 'correct' then raise exception 'Question %: options are for choice questions',qi+1 using errcode='23514';
   end if;
   if qtype='number' then
    nt:=coalesce(jsonb_typeof(q->'numberValue'),'');
    if (nt<>'number' and not (draft_ and nt in ('','null'))) or (q ? 'tolerance' and coalesce(jsonb_typeof(q->'tolerance'),'')<>'number' and not (draft_ and jsonb_typeof(q->'tolerance')='null')) then raise exception 'Question %: the right number',qi+1 using errcode='23514';end if;
    num:=(q->>'numberValue')::numeric;tolerance:=coalesce((q->>'tolerance')::numeric,0);
   elsif q ? 'numberValue' or q ? 'tolerance' then raise exception 'Question %: a number is for number questions',qi+1 using errcode='23514';
   end if;
   if qtype<>'essay' and q ? 'responseMode' then raise exception 'Question %: photo answers are for essays',qi+1 using errcode='23514';end if;
   insert into private.exam_keys(question_id,correct_option_ids,number_value,number_tolerance,model_text,model_image_id) values(qid,correct,num,tolerance,coalesce(q->>'modelText',''),mimg);
   qi:=qi+1;
  end loop;
 end if;
 if e.status<>'draft' then perform private.exam_check(e.id);end if;
 update private.exams set revision=revision+1,updated_at=clock_timestamp() where id=e.id returning * into e;
 perform private.exam_audit_write(e.id,case when p_exam is null then 'create' else 'save' end,null,null,case when p_exam is not null then before_ end,private.exam_settings_json(e.id));
 return jsonb_build_object('id',e.id,'revision',e.revision,'status',e.status);
exception when invalid_text_representation or datetime_field_overflow or invalid_datetime_format or numeric_value_out_of_range then
 raise exception 'Invalid exam' using errcode='23514';
end $function$;

create or replace function private.exam_work(p_exam uuid, p_action text, p_revision bigint DEFAULT NULL::bigint, p_data jsonb DEFAULT '{}'::jsonb)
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
  -- A0-09: an answer save takes the exam FOR KEY SHARE (was FOR SHARE): it only has to keep the exam from being deleted or re-keyed, and no longer queues behind a teacher's rename
  -- (FOR NO KEY UPDATE). A start, a retry and a hand-in keep FOR SHARE: exam_settle's release check skips an exam a start holds FOR SHARE.
  if p_action='save' then
   select * into e from private.exams where id=p_exam for key share;
  else
   select * into e from private.exams where id=p_exam for share;
  end if;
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
  -- A6a-09: a save or hand-in after the deadline is answered, not raised: the try was handed in at its deadline (by exam_settle above, or by the branch below), and raising here would
  -- roll that hand-in back, so the next read would have to do it again. The answer carries the refusal (the server turns it into the same 409 deadline_passed as before). A try the
  -- student handed in themselves is still refused as stale.
  if a.status<>'in_progress' then
   if a.auto_submitted then return jsonb_build_object('refused',true,'reason','deadline_passed','message','Time is up','attemptId',a.id);end if;
   raise exception 'This try was handed in' using errcode='PT409',detail=jsonb_build_object('reason','stale')::text;
  end if;
  if p_revision is distinct from a.revision then raise exception 'The try changed; reload' using errcode='PT409',detail='{"reason":"stale"}';end if;
  if a.deadline_at<=clock_timestamp() then
   perform private.exam_finish(a.id,true);
   return jsonb_build_object('refused',true,'reason','deadline_passed','message','Time is up','attemptId',a.id);
  end if;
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

-- ---------------------------------------------------------------------------------------
-- A6a-07: private.exam_lifecycle, action reschedule: a starting day before today (Cairo) is refused (23514 'The new day has passed'; the screen already has words for time_passed).
--   exam_save has no such check today (the FIX_LIST row says "as exam_save does"; it does not): it is not added there, a published exam's times move with Reschedule only.
--   starts from 20261128140000_full_time_rule; lock_timeout is set again below.
-- ---------------------------------------------------------------------------------------
create or replace function private.exam_lifecycle(p_exam uuid, p_action text, p_revision bigint, p_data jsonb DEFAULT '{}'::jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare u uuid:=(select private.current_app_user_id());e private.exams;n private.exams;d jsonb:=coalesce(p_data,'{}'::jsonb);target uuid;q private.exam_questions;nq uuid;
begin
 if u is null or not private.is_active_user() then raise exception 'Sign in required' using errcode='42501';end if;
 if p_action is null or p_action not in ('publish','unpublish','clone','archive','reschedule') or coalesce(jsonb_typeof(d),'')<>'object' then raise exception 'Unknown action' using errcode='23514';end if;
 select * into e from private.exams where id=p_exam for update;
 if e.id is null or not private.exam_staff(e.id,'author') then raise exception 'Exam denied' using errcode='42501';end if;
 if p_revision is distinct from e.revision then raise exception 'The exam changed; reload' using errcode='PT409',detail='{"reason":"stale"}';end if;
 if p_action='publish' then
  if e.status<>'draft' then raise exception 'Only a draft is published' using errcode='23514';end if;
  perform private.exam_check(e.id);
  if e.timing='per_group' then perform private.exam_materialize(e.id);end if;
  update private.exams set status='published',published_at=coalesce(published_at,clock_timestamp()) where id=e.id returning * into e;
  perform private.exam_link(e.id);
 elsif p_action='unpublish' then
  if e.status<>'published' then raise exception 'Only a published exam is unpublished' using errcode='23514';end if;
  if private.exam_writing(e.id) then raise exception 'Students are still writing' using errcode='PT409',detail='{"reason":"students_writing"}';end if;
  if exists(select 1 from private.exam_attempts where exam_id=e.id) or exists(select 1 from private.exam_results where exam_id=e.id) then
   raise exception 'Students have started' using errcode='PT409',detail='{"reason":"started"}';end if;
  delete from private.exam_group_windows where exam_id=e.id and source='auto';
  update private.exam_group_windows set frozen_opens_at=null,frozen_closes_at=null where exam_id=e.id;
  update private.exams set status='draft' where id=e.id returning * into e;
 elsif p_action='archive' then
  if e.status='archived' then raise exception 'Already archived' using errcode='23514';end if;
  perform private.exam_settle(e.id);
  if private.exam_writing(e.id) then raise exception 'Students are still writing' using errcode='PT409',detail='{"reason":"students_writing"}';end if;
  update private.exams set status='archived' where id=e.id returning * into e;
 elsif p_action='reschedule' then
  if e.status<>'published' or e.kind<>'online' then raise exception 'Only a published online exam is rescheduled' using errcode='23514';end if;
  if exists(select 1 from jsonb_object_keys(d) k where k not in ('timing','startingFrom','opensAt','closesAt'))
   or (d ? 'startingFrom' and (coalesce(jsonb_typeof(d->'startingFrom'),'')<>'string' or d->>'startingFrom' !~ '^\d{4}-\d{2}-\d{2}$')) then raise exception 'Invalid times' using errcode='23514';end if;
  -- A6a-07: a published per-Group exam is not moved to a starting day before today (Cairo time, where every Group is): its sessions would all be in the past. Today and later are allowed.
  if d ? 'startingFrom' and coalesce(d->>'timing',e.timing)='per_group' and (d->>'startingFrom')::date<(clock_timestamp() at time zone 'Africa/Cairo')::date then
   raise exception 'The new day has passed' using errcode='23514';end if;
  perform private.exam_settle(e.id);
  perform private.exam_apply_timing(e.id,d);
  perform private.exam_check(e.id);
 else
  if d ? 'offeringId' and (coalesce(jsonb_typeof(d->'offeringId'),'')<>'string' or d->>'offeringId' !~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$') then raise exception 'Choose a run of this course' using errcode='23514';end if;
  target:=coalesce((d->>'offeringId')::uuid,e.offering_id);
  if not exists(select 1 from public.course_offerings o where o.id=target and o.course_id=e.course_id) then raise exception 'Choose a run of this course' using errcode='23514';end if;
  insert into private.exams(family_id,version,supersedes_id,course_id,offering_id,kind,title,description,max_marks,held_on,timing,starting_from,opens_at,closes_at,time_limit_minutes,
    tries_mode,shuffle,photos_allowed,auto_release,protect_answers,covers_all_chapters,created_by)
   select e.family_id,(select max(x.version)+1 from private.exams x where x.family_id=e.family_id),e.id,e.course_id,target,e.kind,e.title,e.description,e.max_marks,null,e.timing,
    case when e.timing='per_group' then e.starting_from end,null,null,e.time_limit_minutes,e.tries_mode,e.shuffle,e.photos_allowed,e.auto_release,e.protect_answers,e.covers_all_chapters,u returning * into n;
  insert into private.exam_chapters(exam_id,module_id) select n.id,c.module_id from private.exam_chapters c where c.exam_id=e.id;
  for q in select * from private.exam_questions x where x.exam_id=e.id order by x.position loop
   insert into private.exam_questions(exam_id,position,type,text,image_id,points,response_mode) values(n.id,q.position,q.type,q.text,q.image_id,q.points,q.response_mode) returning id into nq;
   insert into private.exam_options(question_id,position,text) select nq,o.position,o.text from private.exam_options o where o.question_id=q.id;
   insert into private.exam_keys(question_id,correct_option_ids,number_value,number_tolerance,model_text,model_image_id)
    select nq,array(select no.id from private.exam_options oo join private.exam_options no on no.question_id=nq and no.position=oo.position where oo.id=any(k.correct_option_ids) order by no.position),
     k.number_value,k.number_tolerance,k.model_text,k.model_image_id from private.exam_keys k where k.question_id=q.id;
  end loop;
  perform private.exam_audit_write(n.id,'clone',null,null,null,jsonb_build_object('from',e.id));
  return jsonb_build_object('id',n.id,'revision',n.revision,'status',n.status,'version',n.version);
 end if;
 update private.exams set revision=revision+1,updated_at=clock_timestamp() where id=e.id returning * into e;
 perform private.exam_audit_write(e.id,p_action,null,null,null,case when p_action='reschedule' then d end);
 return jsonb_build_object('id',e.id,'revision',e.revision,'status',e.status);
exception when invalid_text_representation or datetime_field_overflow or invalid_datetime_format then
 raise exception 'Invalid times' using errcode='23514';
end $function$;

-- @@SECTIONS-END@@

-- ---------------------------------------------------------------------------------------
-- Time limits: a create or replace drops the SET clause of a function. lock_timeout = 3 s is set again on every replaced function that had it (the other 76 are untouched).
-- ---------------------------------------------------------------------------------------
alter function private.protect_last_owner() set lock_timeout = '3s';
alter function private.platform_provision_teacher(jsonb,text) set lock_timeout = '3s';
alter function private.edit_learning_content(uuid,text,uuid,uuid,timestamptz,jsonb) set lock_timeout = '3s';
alter function private.materialize_group(uuid) set lock_timeout = '3s';
alter function private.homework_work(uuid,text,uuid,bigint,jsonb) set lock_timeout = '3s';
alter function private.exam_save(uuid,uuid,bigint,jsonb) set lock_timeout = '3s';
alter function private.exam_work(uuid,text,bigint,jsonb) set lock_timeout = '3s';
alter function private.exam_lifecycle(uuid,text,bigint,jsonb) set lock_timeout = '3s';
-- @@ALTERS-END@@

notify pgrst,'reload schema';

commit;
