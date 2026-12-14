-- Track 5, part D2 (FIX_LIST group 5, the course row and the content rows): A0-05 and A2a-09 (shipped together), A2a-07, A2a-08, A2b-01.
-- DRAFT: not applied anywhere except the local test database the SQL runner builds; the owner's chat reviews it and applies it on dev. Applied after
-- 20261218120000_run_locks.sql (part D1); no earlier migration is edited. docs/ai/fixes/TRACK-05-locks.md has the proofs, the per-function diffs and
-- the md5 each function has after the apply.
--
-- Only lock statements, their order, and a permission check moved before a lock change. No grant, policy, table, trigger, column, data, answer or
-- error text is touched; every function keeps its signature, so create or replace keeps its privileges. No lock_timeout (group 6, A0-06, A6a-12).
-- A5-10 (homework_work checks the caller before it locks the submission) was done in part D1 and is not touched here.
--
-- Five functions, each starting from the latest migration that defines it:
--   private.edit_learning_content(uuid,text,uuid,uuid,timestamptz,jsonb)  <-  20261212120000_lesson_editor.sql  (A2a-07, A0-05, A2a-09)
--   private.edit_course_structure(uuid,text,uuid,uuid,timestamptz,jsonb)  <-  20261110120000_lesson_publish.sql  (A0-05, A2a-09)
--   private.close_chapter_gaps(uuid)  <-  20261106130000_course_content_tree.sql  (A0-05: the lock edit_course_structure holds is not widened after a chapter delete)
--   private.save_segment_progress(uuid,uuid,integer,boolean,bigint)  <-  20261127140000_my_scope_content.sql  (A2a-08)
--   private.academic_command(text,uuid,uuid,bigint,jsonb)  <-  20261018203119_academic_programs_stages.sql  (A2b-01)
--
-- The order is course, then chapter, then lesson, then part or block. A lesson or chapter title edit, a new lesson and a reorder of lessons make the archive trigger
-- (refuse_archived_structure) take the course FOR SHARE under the row it holds; a structural action takes the course first and the row second, so the two functions
-- take the course first as well (plain SQL, scripts/content-locks-concurrency.cjs A2a-09.9: the other order is a deadlock, 40P01).
begin;

create or replace function private.edit_learning_content(p_course_id uuid,p_action text,p_id uuid,p_parent_id uuid,p_updated_at timestamptz,p_data jsonb) returns uuid
language plpgsql security definer set search_path='' as $$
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
  if (p_data-array['title','group_type','chapter_number','summary','description'])<>'{}'::jsonb
   or length(trim(coalesce(p_data->>'title',''))) not between 1 and 120
   or length(trim(coalesce(p_data->>'group_type',''))) not between 1 and 24
   or (p_data->>'group_type') ~ '[[:cntrl:]]'
   or coalesce(p_data->>'chapter_number','') !~ '^[0-9]{1,2}$'
   or (p_data->>'chapter_number')::integer not between 1 and 99
   or length(coalesce(p_data->>'summary',''))>200 or length(coalesce(p_data->>'description',''))>2000 then
   raise exception 'Invalid chapter details' using errcode='23514';
  end if;
  update public.course_modules set title=trim(p_data->>'title'),group_type=trim(p_data->>'group_type'),chapter_number=(p_data->>'chapter_number')::integer,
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
end $$;

create or replace function private.edit_course_structure(p_course_id uuid,p_action text,p_id uuid,p_parent_id uuid,p_updated_at timestamptz,p_data jsonb) returns uuid
language plpgsql security definer set search_path='' as $$
declare state text; stamp timestamptz; other timestamptz; target uuid; item jsonb; n integer; i integer; name_ text; reasons text[]; blocked uuid[];
begin
 if private.current_app_user_id() is null or p_course_id is null or not private.can_edit_course(p_course_id) then raise exception 'Content editing denied' using errcode='42501'; end if;
 -- A0-05: FOR NO KEY UPDATE (was FOR UPDATE): a structural action still queues with every other one and with a create or a reorder, but no longer holds up a join
 -- request, an insert that names the course, or a stage pick (FOR KEY SHARE).
 select c.status into state from public.courses c where c.id=p_course_id for no key update;
 if not found then raise exception 'Content editing denied' using errcode='42501'; end if;
 if state='archived' then raise exception 'Course archived' using errcode='PT409',detail='{"reasons":["archived"]}'; end if;
 if p_data is null or jsonb_typeof(p_data)<>'object' then raise exception 'Invalid content' using errcode='23514'; end if;

 if p_action in ('create_chapter','rename_chapter','rename_lesson') then
  name_:=trim(p_data->>'title');
  i:=case when p_action='rename_lesson' then 200 else 120 end;
  if (p_data-'title')<>'{}'::jsonb or jsonb_typeof(p_data->'title') is distinct from 'string' or name_ ~ '[[:cntrl:]]' or length(name_) not between 1 and i then
   raise exception 'Invalid title' using errcode='23514';
  end if;
 end if;

 if p_action='create_chapter' then
  select count(*),coalesce(max(m.position),-1)+1 into n,i from public.course_modules m where m.course_id=p_course_id;
  if n>=500 then raise exception 'Content limit reached' using errcode='23514'; end if;
  insert into public.course_modules(course_id,title,position) values(p_course_id,name_,i) returning id into target;
  return target;
 end if;

 if p_action in ('rename_chapter','delete_chapter') then
  select m.updated_at into stamp from public.course_modules m where m.id=p_id and m.course_id=p_course_id for update;
  if stamp is null then raise exception 'Module unavailable' using errcode='42501'; end if;
 elsif p_action in ('rename_lesson','delete_lesson','move_lesson','publish_lesson','unpublish_lesson') then
  select l.updated_at into stamp from public.lessons l join public.course_modules m on m.id=l.module_id where l.id=p_id and m.course_id=p_course_id for update of l;
  if stamp is null then raise exception 'Lesson unavailable' using errcode='42501'; end if;
 else raise exception 'Unknown content action' using errcode='23514'; end if;
 if p_updated_at is null or stamp is distinct from p_updated_at then raise exception 'Content changed. Reload.' using errcode='PT409'; end if;

 if p_action='rename_chapter' then update public.course_modules set title=name_ where id=p_id; return p_id; end if;
 if p_action='rename_lesson' then update public.lessons set title=name_ where id=p_id; return p_id; end if;
 -- Publish or unpublish a lesson: only its status. No part, video, content item, cover or homework is needed (the owner's rule), nothing is copied and no
 -- version is made. Unpublishing keeps every answer, grade and file; students stop seeing the lesson and its homework until it is published again.
 -- Asking for the state it is already in writes nothing.
 if p_action in ('publish_lesson','unpublish_lesson') then
  if p_data<>'{}'::jsonb then raise exception 'Invalid content' using errcode='23514'; end if;
  update public.lessons set status=case when p_action='publish_lesson' then 'published' else 'draft' end
   where id=p_id and status<>case when p_action='publish_lesson' then 'published' else 'draft' end;
  return p_id;
 end if;

 if p_action='move_lesson' then
  -- items is the new full order of the target chapter, moved lesson included, each with the updated_at the teacher saw. Anything else changed there is a stale request.
  -- A2a-09: a move locks its parent, the target chapter, FOR NO KEY UPDATE (the existence check and the lock are one statement).
  perform 1 from public.course_modules m where m.id=p_parent_id and m.course_id=p_course_id for no key update;
  if not found then raise exception 'Module unavailable' using errcode='42501'; end if;
  if exists(select 1 from public.lessons l where l.id=p_id and l.module_id=p_parent_id) then raise exception 'The lesson is already in this chapter' using errcode='23514'; end if;
  if (p_data-'items')<>'{}'::jsonb or jsonb_typeof(p_data->'items') is distinct from 'array' then raise exception 'Invalid order' using errcode='23514'; end if;
  select count(*) into n from public.lessons l where l.module_id=p_parent_id;
  if n>=500 then raise exception 'Content limit reached' using errcode='23514'; end if;
  if jsonb_array_length(p_data->'items')<>n+1 or n+1<>(select count(distinct x->>'id') from jsonb_array_elements(p_data->'items') x) then raise exception 'Order changed. Reload.' using errcode='PT409'; end if;
  for item in select value from jsonb_array_elements(p_data->'items') loop
   if (item->>'id')::uuid=p_id then other:=stamp;
   else select l.updated_at into other from public.lessons l where l.id=(item->>'id')::uuid and l.module_id=p_parent_id for update; end if;
   if other is null or other is distinct from (item->>'updated_at')::timestamptz then raise exception 'Content changed. Reload.' using errcode='PT409'; end if;
  end loop;
  -- Shift above every position the loop below will write, so the immediate unique index on (module_id,position) is never hit.
  select coalesce(max(l.position),-1)+2 into i from public.lessons l where l.module_id=p_parent_id;
  update public.lessons set position=position+i where module_id=p_parent_id;
  n:=0;
  for item in select value from jsonb_array_elements(p_data->'items') loop
   update public.lessons set module_id=p_parent_id,position=n where id=(item->>'id')::uuid; n:=n+1;
  end loop;
  return p_id;
 end if;

 if p_action='delete_lesson' then
  if p_data<>'{}'::jsonb then raise exception 'Invalid content' using errcode='23514'; end if;
  reasons:=private.lesson_delete_blockers(p_id);
  if cardinality(reasons)>0 then
   raise exception 'Content is in use' using errcode='23503',detail=(jsonb_build_object('reasons',to_jsonb(reasons),'lessonIds',jsonb_build_array(p_id))||private.lesson_delete_counts(array[p_id]))::text;
  end if;
  begin
   delete from public.lessons where id=p_id;
  exception when foreign_key_violation or restrict_violation then
   raise exception 'Content is in use' using errcode='23503',detail=jsonb_build_object('reasons',jsonb_build_array('in_use'),'lessonIds',jsonb_build_array(p_id))::text;
  end;
  return p_id;
 end if;

 -- delete_chapter. items is every lesson the teacher saw in it (an empty array for an empty chapter), so a lesson added elsewhere is never removed unseen.
 if (p_data-'items')<>'{}'::jsonb or jsonb_typeof(p_data->'items') is distinct from 'array' then raise exception 'Invalid order' using errcode='23514'; end if;
 select count(*) into n from public.lessons l where l.module_id=p_id;
 if jsonb_array_length(p_data->'items')<>n or n<>(select count(distinct x->>'id') from jsonb_array_elements(p_data->'items') x) then raise exception 'Order changed. Reload.' using errcode='PT409'; end if;
 for item in select value from jsonb_array_elements(p_data->'items') loop
  select l.updated_at into other from public.lessons l where l.id=(item->>'id')::uuid and l.module_id=p_id for update;
  if other is null or other is distinct from (item->>'updated_at')::timestamptz then raise exception 'Content changed. Reload.' using errcode='PT409'; end if;
 end loop;
 select array_agg(distinct r),array_agg(distinct x.id) into reasons,blocked
  from (select l.id,private.lesson_delete_blockers(l.id) b from public.lessons l where l.module_id=p_id) x cross join lateral unnest(x.b) r;
 if cardinality(reasons)>0 then
  raise exception 'Content is in use' using errcode='23503',detail=(jsonb_build_object('reasons',to_jsonb(reasons),'lessonIds',to_jsonb(blocked))||private.lesson_delete_counts(blocked))::text;
 end if;
 begin
  delete from public.course_modules where id=p_id;
 exception when foreign_key_violation or restrict_violation then
  raise exception 'Content is in use' using errcode='23503',detail=jsonb_build_object('reasons',jsonb_build_array('in_use'),'lessonIds','[]'::jsonb)::text;
 end;
 return p_id;
end $$;

create or replace function private.close_chapter_gaps(p_course uuid) returns void language plpgsql security definer set search_path='' as $$
declare top integer;
begin
 -- A0-05: FOR NO KEY UPDATE (was FOR UPDATE), the mode edit_course_structure now holds: the lock is not widened at the end of a chapter delete.
 perform 1 from public.courses c where c.id=p_course for no key update;
 if not found then return; end if;
 -- Shift first, above every position in use, so the immediate unique index on (course_id,position) is never hit.
 select coalesce(max(m.position),-1)+1 into top from public.course_modules m where m.course_id=p_course;
 update public.course_modules m set position=m.position+top from (select x.id,row_number() over (order by x.position,x.id)-1 rn from public.course_modules x where x.course_id=p_course) w where w.id=m.id and m.position<>w.rn;
 update public.course_modules m set position=w.rn from (select x.id,row_number() over (order by x.position,x.id)-1 rn from public.course_modules x where x.course_id=p_course) w where w.id=m.id and m.position<>w.rn;
end $$;

create or replace function private.save_segment_progress(p_offering_id uuid, p_segment_id uuid, p_position integer, p_complete boolean, p_revision bigint)
 returns jsonb language plpgsql security definer set search_path='' as $function$
declare s public.lesson_segments; p public.lesson_segment_progress; c uuid; lesson_status text; total integer; done integer;
begin
 -- A2a-08: FOR KEY SHARE (was FOR SHARE): the part cannot be deleted or re-keyed while the save runs, but a teacher's save of the part (a non-key update) no longer waits
 -- for every student save in flight, and a student's save no longer waits for a teacher's.
 select x.* into s from public.lesson_segments x where x.id=p_segment_id for key share;
 select m.course_id, l.status into c, lesson_status from public.lessons l join public.course_modules m on m.id=l.module_id where l.id=s.lesson_id;
 -- Enrollment lock serializes saves for this student/offering, including different parts.
 perform 1 from public.enrollments e where e.offering_id=p_offering_id and e.user_id=(select private.current_app_user_id()) for share;
 if s.id is null or s.status<>'published'
 or not (case when lesson_status='published' then true else private.can_edit_course(c) or private.is_course_staff(c) end)
 or not private.is_enrolled(p_offering_id)
 or not exists(select 1 from public.course_offerings o where o.id=p_offering_id and o.course_id=c) then raise exception 'Lesson access denied' using errcode='42501'; end if;
 if p_position is null or p_position not between 0 and 604800 or p_complete is null or p_revision is null then raise exception 'Invalid progress' using errcode='23514'; end if;
 perform pg_advisory_xact_lock(hashtextextended(p_offering_id::text||':'||(select private.current_app_user_id())::text,0));
 select * into p from public.lesson_segment_progress x where x.offering_id=p_offering_id and x.segment_id=s.id and x.user_id=(select private.current_app_user_id()) for update;
 if coalesce(p.revision,0)<>p_revision then raise exception 'Progress changed. Reload.' using errcode='PT409'; end if;
 insert into public.lesson_segment_progress(offering_id,user_id,segment_id,lesson_id,status,video_position_seconds,completed_at,revision)
 values(p_offering_id,(select private.current_app_user_id()),s.id,s.lesson_id,case when p_complete then 'completed' else 'in_progress' end,p_position,case when p_complete then now() end,1)
 on conflict(offering_id,user_id,segment_id) do update set video_position_seconds=excluded.video_position_seconds,
 status=case when lesson_segment_progress.status='completed' or p_complete then 'completed' else 'in_progress' end,
 completed_at=coalesce(lesson_segment_progress.completed_at,excluded.completed_at),revision=lesson_segment_progress.revision+1 returning * into p;
 select count(*),count(*) filter(where x.status='completed') into total,done from public.lesson_segments sg left join public.lesson_segment_progress x on x.segment_id=sg.id and x.offering_id=p_offering_id and x.user_id=(select private.current_app_user_id()) where sg.lesson_id=s.lesson_id and sg.status='published';
 insert into public.lesson_progress(offering_id,lesson_id,user_id,status,started_at,completed_at,last_accessed_at,video_position_seconds)
 values(p_offering_id,s.lesson_id,(select private.current_app_user_id()),case when total>0 and total=done then 'completed' else 'in_progress' end,now(),case when total>0 and total=done then now() end,now(),p_position)
 on conflict(offering_id,lesson_id,user_id) do update set status=excluded.status,completed_at=excluded.completed_at,last_accessed_at=now(),video_position_seconds=excluded.video_position_seconds;
 return jsonb_build_object('revision',p.revision,'status',p.status,'position',p.video_position_seconds);
end $function$;

create or replace function private.academic_command(p_action text,p_organization_id uuid,p_entity_id uuid default null,p_revision bigint default null,p_data jsonb default '{}')
returns jsonb language plpgsql security definer set search_path='' as $$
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
 elsif not private.has_org_role(p_organization_id,array['owner','admin']) then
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
 if not private.has_org_role(p_organization_id,array['owner','admin']) then raise exception 'Academic access denied' using errcode='42501'; end if;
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
end $$;

commit;
