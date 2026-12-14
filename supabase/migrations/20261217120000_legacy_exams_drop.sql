-- Remove the legacy exam system (FIX_LIST group 10: A6b-07, A6b-08, A6b-09; audit Part 6b; owner's decision A0-13, 2026-11-16). DRAFT: not applied
-- anywhere; the owner's chat reviews it, counts the legacy rows on dev (all 0 on 2026-12-14), and applies it on dev. Applied after the latest migration
-- on its branch; no earlier migration is edited.
--
-- What goes: the six legacy tables in public (assessments, offering_assessments, assessment_questions, assessment_options, assessment_attempts,
-- assessment_responses), the four in private (assessment_answer_keys, assessment_participations, assessment_question_outcomes, exam_grade_changes), and 77
-- legacy functions (27 public wrappers, 50 private definers, trigger functions and the *_v17 copies). Dropping a table takes its triggers, policies, grants
-- and indexes with it. No CASCADE anywhere: a hidden dependent makes this migration fail loudly instead of silently dropping something.
-- What stays: the new exams (private.exams family and the exam_* functions: not touched), the empty lms-submissions bucket (a bucket cannot be deleted
-- through SQL; it holds no object and no policy lets anyone upload or read it; FIX_LIST group 14 has the note), and every other object.
--
-- Part 1 below rewrites the shared pieces with ONLY their legacy branch removed (each started from the latest definition on its branch):
--   private.check_lms_integrity()               20261001230955_lms_verification_fixes.sql   offering_assessments and assessment_responses branches
--   private.can_upload_media(text,text)         20261013141230_complete_lesson_workflows.sql  the lms-submissions / is_enrolled branch
--   private.complete_media_upload(uuid)         20261013141230_complete_lesson_workflows.sql  the lms-submissions / is_enrolled branch
--   private.can_remove_lesson_upload(text,text) 20261018091735_lesson_covers.sql            the assessment_responses "is referenced" check
--   private.archive_unused_lesson_upload(uuid)  20261018091735_lesson_covers.sql            the assessment_responses "is referenced" check
--   private.notification_business_event()       20261119120000_live_class.sql               the assessment_participations branch
--   private.notification_link(uuid,uuid)        20261119120000_live_class.sql               the legacy exam_released link line (the new exam result branch stays)
--   private.demo_clear_core(uuid,uuid)          20261114120000_exams.sql                    the 'exams' blocker that read assessments / offering_assessments
--   view private.expired_media_uploads          20261124120000_close_direct_table_access.sql  the assessment_response_uses_media condition (same columns)
-- Policies: media_assets_insert was dropped and lms_objects_insert / lms_objects_select were limited to lms-course-media by 20261124120000
-- (A6b-01), so no policy needs an edit here. lms_trusted_identity names the bucket in a restrictive "not these two buckets" test and is left alone.
begin;

-- 1. The shared pieces, legacy branches removed. create or replace keeps owner, grants and dependent triggers.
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
 elsif tg_table_name='media_assets' and (row_data->>'offering_id')::uuid is not null then
   select c.organization_id into org from public.course_offerings o join public.courses c on c.id=o.course_id where o.id=(row_data->>'offering_id')::uuid;
   if org is distinct from (row_data->>'organization_id')::uuid then raise exception 'Submission media has a different organization' using errcode='23514'; end if;
 end if;
 return new;
end $function$;

CREATE OR REPLACE FUNCTION private.can_upload_media(p_bucket text, p_path text)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
 select exists(select 1 from public.media_assets m where m.bucket=p_bucket and m.object_path=p_path
 and m.storage_provider='supabase' and m.uploaded_by=(select private.current_app_user_id()) and m.status='pending' and m.upload_expires_at>now()
 and (not exists(select 1 from private.lesson_upload_scopes u where u.asset_id=m.id) or exists(select 1 from private.lesson_upload_scopes u where u.asset_id=m.id and private.can_edit_course(u.course_id)))
 and ((m.bucket='lms-course-media' and (private.has_org_role(m.organization_id,array['owner','admin','teacher'])
 or exists(select 1 from private.lesson_upload_scopes u where u.asset_id=m.id and private.can_edit_course(u.course_id))))))
$function$;

CREATE OR REPLACE FUNCTION private.complete_media_upload(p_asset_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare m public.media_assets; object_owner text; bytes bigint; actual_mime text; limit_bytes bigint; scoped boolean;
begin
 select * into m from public.media_assets where id=p_asset_id for update;
 select exists(select 1 from private.lesson_upload_scopes u where u.asset_id=m.id) into scoped;
 if scoped and not exists(select 1 from private.lesson_upload_scopes u where u.asset_id=m.id and private.can_edit_course(u.course_id)) then raise exception 'Course upload permission was revoked' using errcode='42501'; end if;
 if m.id is null or m.uploaded_by is distinct from (select private.current_app_user_id()) or not private.is_active_user()
 or not ((m.bucket='lms-course-media' and (private.has_org_role(m.organization_id,array['owner','admin','teacher']) or scoped))) then raise exception 'Upload completion not permitted' using errcode='42501'; end if;
 if m.status='ready' then return; end if;
 if not private.can_upload_media(m.bucket,m.object_path) then raise exception 'Upload expired or unavailable' using errcode='42501'; end if;
 select o.owner_id,(o.metadata->>'size')::bigint,o.metadata->>'mimetype' into object_owner,bytes,actual_mime from storage.objects o where o.bucket_id=m.bucket and o.name=m.object_path;
 select b.file_size_limit into limit_bytes from storage.buckets b where b.id=m.bucket;
 if scoped then limit_bytes:=least(limit_bytes,case when m.mime_type='video/mp4' then 50000000 when m.mime_type='application/pdf' then 20971520 else 5242880 end); end if;
 if bytes is null then raise exception 'Storage object does not exist' using errcode='23514'; end if;
 if object_owner is distinct from (select auth.jwt()->>'sub') or bytes<0 or bytes>limit_bytes or actual_mime is distinct from m.mime_type then
  raise exception 'Storage object ownership, size or MIME mismatch' using errcode='23514'; end if;
 update public.media_assets set status='ready',size_bytes=bytes where id=m.id;
end $function$;

CREATE OR REPLACE FUNCTION private.can_remove_lesson_upload(p_bucket text, p_path text)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
 select p_bucket='lms-course-media' and private.is_active_user() and exists(select 1 from public.media_assets m where m.bucket=p_bucket and m.object_path=p_path
 and m.status='archived' and m.uploaded_by=(select private.current_app_user_id())
 and not exists(select 1 from public.lessons l where l.cover_asset_id=m.id)
 and not exists(select 1 from public.lesson_blocks b where b.media_asset_id=m.id)
 and not exists(select 1 from public.lesson_segments s where s.video_asset_id=m.id or s.thumbnail_asset_id=m.id)
 and not exists(select 1 from public.lesson_resources r where r.media_asset_id=m.id))
$function$;

CREATE OR REPLACE FUNCTION private.archive_unused_lesson_upload(p_asset_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare m public.media_assets;
begin
 select * into m from public.media_assets where id=p_asset_id for update;
 if m.id is null or m.bucket<>'lms-course-media' or m.uploaded_by is distinct from (select private.current_app_user_id()) or not private.is_active_user() then raise exception 'Cleanup denied' using errcode='42501'; end if;
 if exists(select 1 from public.lessons l where l.cover_asset_id=m.id) or exists(select 1 from public.lesson_blocks b where b.media_asset_id=m.id)
 or exists(select 1 from public.lesson_segments s where s.video_asset_id=m.id or s.thumbnail_asset_id=m.id) or exists(select 1 from public.lesson_resources r where r.media_asset_id=m.id) then raise exception 'Media is referenced' using errcode='23514'; end if;
 update public.media_assets set status='archived' where id=m.id;
end $function$;

CREATE OR REPLACE FUNCTION private.notification_business_event()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare org uuid;resource uuid;kind text;recipients uuid[];key text;item record;lesson public.lessons;
begin
 if tg_table_name='courses' then
  if new.status<>'published' or (tg_op='UPDATE' and old.status='published') then return new;end if;
  select array_agg(distinct e.user_id) into recipients from public.enrollments e join public.course_offerings o on o.id=e.offering_id where o.course_id=new.id and o.status='active' and e.status='active' and (e.enrolled_at is null or e.enrolled_at<=clock_timestamp()) and (e.expires_at is null or e.expires_at>clock_timestamp());
  for item in select l.id from public.lessons l join public.course_modules m on m.id=l.module_id where m.course_id=new.id and l.status='published' loop
   perform private.emit_notification('course-publish:'||new.id||':'||new.updated_at||':'||item.id,'lesson_published',new.organization_id,item.id,recipients);
  end loop;return new;
 elsif tg_table_name='lesson_segments' then
  if new.status<>'published' or (tg_op='UPDATE' and old.status='published') or (select count(*) from public.lesson_segments where lesson_id=new.lesson_id and status='published')<>1 then return new;end if;
  select * into lesson from public.lessons where id=new.lesson_id and status='published';if lesson.id is null then return new;end if;
  select c.organization_id into org from public.course_modules m join public.courses c on c.id=m.course_id where m.id=lesson.module_id and c.status='published';if org is null then return new;end if;
  select array_agg(distinct e.user_id) into recipients from public.enrollments e join public.course_offerings o on o.id=e.offering_id join public.course_modules m on m.course_id=o.course_id where m.id=lesson.module_id and o.status='active' and e.status='active' and (e.enrolled_at is null or e.enrolled_at<=clock_timestamp()) and (e.expires_at is null or e.expires_at>clock_timestamp());
  kind:='lesson_published';resource:=lesson.id;key:='lesson:'||lesson.id||':'||lesson.updated_at;
 elsif tg_table_name='enrollments' then
  if new.status<>'active' or (tg_op='UPDATE' and old.status='active') then return new;end if;
  select c.organization_id into org from public.course_offerings o join public.courses c on c.id=o.course_id where o.id=new.offering_id;
  kind:='account_approved';resource:=new.id;recipients:=array[new.user_id];key:='enrollment:'||new.id||':'||new.updated_at;
 elsif tg_table_name='lessons' then
  if new.status<>'published' or (tg_op='UPDATE' and old.status='published') then return new;end if;
  select c.organization_id into org from public.course_modules m join public.courses c on c.id=m.course_id where m.id=new.module_id and c.status='published';
  if org is null then return new;end if;
  select array_agg(distinct e.user_id) into recipients from public.enrollments e join public.course_offerings o on o.id=e.offering_id join public.course_modules m on m.course_id=o.course_id where m.id=new.module_id and o.status='active' and e.status='active' and (e.enrolled_at is null or e.enrolled_at<=clock_timestamp()) and (e.expires_at is null or e.expires_at>clock_timestamp());
  kind:='lesson_published';resource:=new.id;key:='lesson:'||new.id||':'||new.updated_at;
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
  select array_agg(distinct m.user_id) into recipients from public.group_memberships m where m.group_id=new.group_id and private.group_notice_recipient(new.group_id,m.user_id);
  perform private.emit_session_notice('session:'||new.id||':'||new.version||':'||private.session_notice_hash(new.id),'session_details',new.group_id,new.id,recipients);return new;
 end if;
 if kind is not null then perform private.emit_notification(key,kind,org,resource,recipients);end if;return new;
end $function$;

CREATE OR REPLACE FUNCTION private.notification_link(p_event uuid, p_user uuid)
 RETURNS text
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare e private.notification_events; l public.lessons; course uuid; part uuid; off uuid; exam_ uuid;
begin
 if p_user is distinct from private.current_app_user_id() then return null;end if;
 select * into e from private.notification_events where id=p_event;
 if e.event_type='account_approved' then return null;
 elsif e.event_type='support_reply' then if private.support_access(e.resource_id) then return '/support?ticket='||e.resource_id;end if;
 elsif e.event_type in ('session_starting','session_details','class_started') then
  -- live class: "starts soon" and "has started" for an EduLabs class open the class page; everything else opens Groups as before.
  if private.notification_current(e.id,p_user) then
   if e.event_type in ('session_starting','class_started') and exists(select 1 from public.group_sessions s where s.id=e.session_id and s.mode='online' and s.join_url='') then return '/class/'||e.session_id;end if;
   return '/groups';
  end if;
 elsif e.event_type='exam_released' then
  -- A result of the new exams (20261114120000): the resource is the result; the link opens that exam once the student may see the result.
  select r.exam_id into exam_ from private.exam_results r where r.id=e.resource_id and r.user_id=p_user and private.exam_released(r.id);
  if exam_ is not null then return '/exams/'||exam_;end if;
 elsif e.event_type='homework_released' then
  select a.lesson_id,a.offering_id,a.segment_id into l.id,off,part from public.homework_submissions s join public.homework_assignments a on a.id=s.assignment_id join private.homework_corrections c on c.submission_id=s.id where s.id=e.resource_id and s.user_id=p_user and c.released_at is not null and private.homework_enrolled(a.id);
 elsif e.event_type='lesson_published' then
  select x.* into l from public.lessons x where x.id=e.resource_id and x.status='published' and private.can_view_lesson(x.id);
 end if;
 if l.id is not null then
  select m.course_id into course from public.course_modules m join public.lessons x on x.module_id=m.id where x.id=l.id;
  if part is null then select s.id into part from public.lesson_segments s where s.lesson_id=l.id and s.status='published' order by s.position limit 1;
  elsif not exists(select 1 from public.lesson_segments s where s.id=part and s.lesson_id=l.id and s.status='published') then return null;end if;
  if off is null then select o.id into off from public.course_offerings o where o.course_id=course and private.is_enrolled(o.id) order by o.id limit 1;end if;
  if part is not null and off is not null then return '/courses/'||course||'/chapters/'||part||'?offering='||off;end if;
  -- (b) NEW: homework in a lesson with no published part opens the lesson page by its id (a published lesson only: the page refuses any other).
  if part is null and off is not null and e.event_type='homework_released' and exists(select 1 from public.lessons x where x.id=l.id and x.status='published') then
   return '/courses/'||course||'/lessons/'||l.id||'?offering='||off;end if;
 end if;return null;
end $function$;

CREATE OR REPLACE FUNCTION private.demo_clear_core(p_org uuid, p_actor uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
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

create or replace view private.expired_media_uploads with (security_invoker=true) as
 select m.id,m.organization_id,m.uploaded_by,m.storage_provider,m.bucket,m.object_path,m.upload_expires_at
 from public.media_assets m
 where ((m.status='pending' and m.upload_expires_at<now()) or m.status='archived')
  and not exists(select 1 from public.lessons l where l.cover_asset_id=m.id)
  and not exists(select 1 from public.lesson_blocks b where b.media_asset_id=m.id)
  and not exists(select 1 from public.lesson_segments s where s.video_asset_id=m.id or s.thumbnail_asset_id=m.id)
  and not exists(select 1 from public.lesson_resources r where r.media_asset_id=m.id);

-- 2. The ten legacy tables, children first, no CASCADE. assessment_attempts and assessment_participations point at each other, so they go in one statement.
drop table public.assessment_responses, private.assessment_question_outcomes, private.exam_grade_changes, private.assessment_answer_keys;
drop table public.assessment_attempts, private.assessment_participations;
drop table public.assessment_options;
drop table public.assessment_questions;
drop table public.offering_assessments;
drop table public.assessments;

-- 3. The legacy functions, each with its full signature (no "if exists": a mismatch fails loudly). Public wrappers first.
drop function public.clone_assessment(uuid,text);
drop function public.clone_exam_schedule(uuid);
drop function public.decide_exam_retry(uuid,text,bigint);
drop function public.finalize_assessment_grade(uuid);
drop function public.get_assessment_answer_keys(uuid);
drop function public.get_assessment_results(uuid);
drop function public.get_exam_attempt_content(uuid);
drop function public.get_exam_definition(uuid);
drop function public.get_exam_definition_v2(uuid);
drop function public.get_exam_grade_changes(uuid);
drop function public.get_exam_grading_detail(uuid);
drop function public.get_exam_review(uuid);
drop function public.get_exam_submission_page(uuid,uuid,integer);
drop function public.get_exam_summaries(uuid[]);
drop function public.grade_assessment_response(uuid,numeric,text);
drop function public.grade_exam_paper(uuid,bigint,jsonb,text,text,uuid);
drop function public.release_exam_result(uuid,uuid,bigint);
drop function public.release_exam_review(uuid,uuid,bigint);
drop function public.save_assessment_response(uuid,uuid,jsonb,uuid);
drop function public.save_exam_answers(uuid,bigint,jsonb);
drop function public.save_exam_definition(uuid,uuid,timestamp with time zone,jsonb);
drop function public.save_exam_definition_v2(uuid,uuid,timestamp with time zone,jsonb);
drop function public.save_exam_response(uuid,uuid,jsonb,uuid,bigint);
drop function public.set_assessment_answer_key(uuid,jsonb);
drop function public.start_assessment_attempt(uuid);
drop function public.submit_assessment_attempt(uuid);
drop function public.sync_exam_participation(uuid);

drop function private.assessment_response_uses_media(uuid);
drop function private.auto_grade_attempt(uuid);
drop function private.auto_grade_attempt_v17(uuid);
drop function private.can_grade_assessment(uuid);
drop function private.can_view_assessment(uuid);
drop function private.clone_assessment(uuid,text);
drop function private.clone_exam_schedule(uuid);
drop function private.decide_exam_retry(uuid,text,bigint);
drop function private.exam_enrolled(uuid);
drop function private.exam_integrity();
drop function private.exam_state(uuid,uuid);
drop function private.finalize_assessment_grade(uuid);
drop function private.finalize_assessment_grade_v17(uuid);
drop function private.finish_exam_attempt(uuid);
drop function private.get_assessment_answer_keys(uuid);
drop function private.get_assessment_results(uuid);
drop function private.get_exam_attempt_content(uuid);
drop function private.get_exam_definition(uuid);
drop function private.get_exam_definition_v2(uuid);
drop function private.get_exam_grade_changes(uuid);
drop function private.get_exam_grading_detail(uuid);
drop function private.get_exam_review(uuid);
drop function private.get_exam_submission_page(uuid,uuid,integer);
drop function private.get_exam_summaries(uuid[]);
drop function private.grade_assessment_response(uuid,numeric,text);
drop function private.grade_assessment_response_v17(uuid,numeric,text);
drop function private.grade_exam_paper(uuid,bigint,jsonb,text,text,uuid);
drop function private.grade_on_submission();
drop function private.immutable_grade_change();
drop function private.lock_exam(uuid,uuid);
drop function private.preserve_assessment_history();
drop function private.reconcile_exam(uuid);
drop function private.refresh_exam_grade(uuid);
drop function private.release_exam_result(uuid,uuid,bigint);
drop function private.release_exam_review(uuid,uuid,bigint);
drop function private.require_completed_response_file();
drop function private.save_assessment_response(uuid,uuid,jsonb,uuid);
drop function private.save_assessment_response_v17(uuid,uuid,jsonb,uuid);
drop function private.save_exam_answers(uuid,bigint,jsonb);
drop function private.save_exam_definition(uuid,uuid,timestamp with time zone,jsonb);
drop function private.save_exam_definition_v2(uuid,uuid,timestamp with time zone,jsonb);
drop function private.save_exam_response(uuid,uuid,jsonb,uuid,bigint);
drop function private.set_assessment_answer_key(uuid,jsonb);
drop function private.start_assessment_attempt(uuid);
drop function private.start_assessment_attempt_v17(uuid);
drop function private.submit_assessment_attempt(uuid);
drop function private.submit_assessment_attempt_v17(uuid);
drop function private.sync_exam_participation(uuid);
drop function private.valid_objective_key(uuid);
drop function private.validate_exam_settings();

notify pgrst,'reload schema';

commit;
