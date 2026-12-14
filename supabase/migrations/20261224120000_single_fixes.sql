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

-- @@SECTIONS-END@@

-- ---------------------------------------------------------------------------------------
-- Time limits: a create or replace drops the SET clause of a function. lock_timeout = 3 s is set again on every replaced function that had it (the other 76 are untouched).
-- ---------------------------------------------------------------------------------------
alter function private.protect_last_owner() set lock_timeout = '3s';
alter function private.platform_provision_teacher(jsonb,text) set lock_timeout = '3s';
alter function private.edit_learning_content(uuid,text,uuid,uuid,timestamptz,jsonb) set lock_timeout = '3s';
alter function private.materialize_group(uuid) set lock_timeout = '3s';
-- @@ALTERS-END@@

notify pgrst,'reload schema';

commit;
