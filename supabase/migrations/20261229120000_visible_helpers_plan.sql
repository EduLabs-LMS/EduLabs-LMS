-- can_upload_media, exam_upload_visible, homework_upload_visible and can_view_lesson: the same answers, helpers asked only about the rows that
-- matter. DRAFT: not applied anywhere; the owner's chat applies it on dev after 20261228120000. Speed only: who can see or do what does not
-- change. Four functions replaced; no table, row, index, grant, trigger or policy changes.
--
-- The problem is the one fixed for can_view_media in 20261228120000: an `exists(... where x.file=outer.id and helper(x.other))` tied to the outer
-- row by an equality can be planned as a hashed subplan, and then ONE call runs the helper for every row of x. Checked function by function:
--   private.exam_upload_visible      YES, its five content branches (exam_staff, exam_taker and exam_review_open are stable).
--   private.homework_upload_visible  YES, the three homework_unlocked branches. The two homework_enrolled branches could not be hashed, because that
--                                    function is volatile; they are written the same way so that this does not depend on it.
--   private.can_upload_media         YES, the can_edit_course branches over lesson_upload_scopes.
--   private.complete_media_upload    NO: its `m.id` is a plpgsql variable, not a column of an outer query, so each exists is already a one-time
--                                    InitPlan. Not touched (it calls can_upload_media and gets its fix).
--   private.exam_window_freeze       NO: its two `not exists` call no helper per inner row, and the second also compares with the outer exam in a
--                                    way that cannot be hashed. Not touched.
-- The fix, by kind:
--   * the file's id: compared with the function's own parameter. `x.id=p_upload` is already a condition, so the rows are the same, and the
--     exists no longer depends on the outer row: a one-time InitPlan, run only if the branches before it said no. can_upload_media receives a bucket
--     and a path, so the caller's own pending file is looked up once by them (media_assets is unique on both) with the same conditions as
--     before, and the rest is asked about its id. No such file: no helper is asked.
--   * a branch that joins: the rows of this file are found first, in a subquery with `offset 0`, and the helper is asked about those only. Without
--     it the planner may use the helper as a filter on one joined table, and read all of that table if it is small. `offset 0` removes no row.
--   * private.can_view_lesson (6 questions on dev where 3 are enough): its condition is an OR whose every arm has a part about the chapter only, so
--     PostgreSQL also applied those parts as a filter on course_modules: the helpers were asked there and again in the join. With `offset 0` the
--     lesson and its course are found first and each helper is asked at most once. can_view_segment does not have this (3 of 3) and is not touched.
--
-- md5(replace(pg_get_functiondef(oid),chr(13),'')), before and after:
--   private.can_upload_media(text,text)    91419828e5ab461f23395eea49c7b7ee  cbe144ac5b1207d5d646a3f8130158f7
--   private.exam_upload_visible(uuid)      e73a7f4276448d95bd3d122c32b5c931  c217c1b26dad3d183a76a704172aa827
--   private.homework_upload_visible(uuid)  fb812692efb6c69b88fe8cf16ff9e771  19391c7791f46e46c4b7e851b06985ef
--   private.can_view_lesson(uuid)          7ae792eb596c8336b19fe3dbd8d36dad  2112d175b9dd254d316af2ac14ce3656
-- `create or replace` keeps the owner and the grants. None of the four carries a lock_timeout. Proof: supabase/tests/visible-helpers-plan.sql.
begin;

CREATE OR REPLACE FUNCTION private.can_upload_media(p_bucket text, p_path text)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
 with file as materialized (select m.id, m.organization_id from public.media_assets m where m.bucket=p_bucket and m.object_path=p_path and m.bucket='lms-course-media'
  and m.storage_provider='supabase' and m.uploaded_by=(select private.current_app_user_id()) and m.status='pending' and m.upload_expires_at>now())
 select exists(select 1 from file m where
 (not exists(select 1 from private.lesson_upload_scopes u where u.asset_id=(select f.id from file f)) or exists(select 1 from private.lesson_upload_scopes u where u.asset_id=(select f.id from file f) and private.can_edit_course(u.course_id)))
 and (private.has_org_role(m.organization_id,array['owner','admin','teacher'])
 or exists(select 1 from private.lesson_upload_scopes u where u.asset_id=(select f.id from file f) and private.can_edit_course(u.course_id))))
$function$;

CREATE OR REPLACE FUNCTION private.exam_upload_visible(p_upload uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
 select exists(select 1 from private.exam_uploads x where x.id=p_upload and x.status='ready' and (
  private.exam_staff(x.exam_id)
  or exists(select 1 from private.exam_questions q where q.image_id=p_upload and private.exam_staff(q.exam_id))
  or exists(select 1 from (select q.exam_id from private.exam_keys k join private.exam_questions q on q.id=k.question_id where k.model_image_id=p_upload offset 0) j where private.exam_staff(j.exam_id))
  or (x.purpose='answer' and x.uploaded_by=(select private.current_app_user_id()) and private.exam_taker(x.exam_id))
  or (x.purpose='question' and exists(select 1 from (select a.exam_id from private.exam_questions q join private.exam_attempt_items i on i.question_id=q.id join private.exam_attempts a on a.id=i.attempt_id
   where q.image_id=p_upload and a.user_id=(select private.current_app_user_id()) offset 0) j where private.exam_taker(j.exam_id)))
  or (x.purpose='model' and exists(select 1 from (select q.exam_id from private.exam_keys k join private.exam_questions q on q.id=k.question_id where k.model_image_id=p_upload offset 0) j where private.exam_review_open(j.exam_id)))))
$function$;

CREATE OR REPLACE FUNCTION private.homework_upload_visible(p_upload uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
 select exists(select 1 from private.homework_uploads u where u.id=p_upload and private.is_active_user() and
 ((u.purpose<>'submission' and private.homework_staff(u.assignment_id)) or
 (u.purpose='submission' and private.homework_staff(u.assignment_id,'grade') and exists(select 1 from public.homework_submissions s where s.id=(select v.submission_id from private.homework_uploads v where v.id=p_upload) and s.status='submitted')) or
 (u.purpose='submission' and u.uploaded_by=(select private.current_app_user_id()) and private.homework_enrolled(u.assignment_id)) or
 (u.status='ready' and u.purpose='question' and exists(select 1 from public.homework_questions q where q.image_id=p_upload and private.homework_enrolled(q.assignment_id))) or
 (u.status='ready' and u.purpose='reference' and exists(select 1 from private.homework_materials m where m.upload_id=p_upload and m.purpose='reference' and private.homework_enrolled(m.assignment_id))) or
 (u.status='ready' and u.purpose='solution' and (exists(select 1 from private.homework_materials m where m.upload_id=p_upload and m.purpose='solution' and private.homework_unlocked(m.assignment_id)) or exists(select 1 from private.homework_solutions s where s.video_id=p_upload and private.homework_unlocked(s.assignment_id))
  or exists(select 1 from (select q.assignment_id from private.homework_keys k join public.homework_questions q on q.id=k.question_id where k.model_image_id=p_upload offset 0) j where private.homework_unlocked(j.assignment_id))))))
$function$;

CREATE OR REPLACE FUNCTION private.can_view_lesson(lesson_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
 select exists(select 1 from (select l.status, m.course_id from public.lessons l join public.course_modules m on m.id=l.module_id where l.id=$1 offset 0) j
 where (private.can_edit_course(j.course_id) or private.is_course_staff(j.course_id)) or (j.status='published' and private.can_view_course(j.course_id)))
$function$;

commit;
