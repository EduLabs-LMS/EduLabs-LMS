-- private.can_view_media: the same answers, planned through the indexes. DRAFT: not applied anywhere; the owner's chat applies it on dev after
-- 20261227120000. Speed only: who can see what does not change. One function replaced; no table, row, index, grant, trigger or policy changes.
--
-- The problem (measured on dev, 2026-12-16: one call 3.8 ms through the indexes, 324 to 466 ms as planned by default):
--   the four content branches were `exists(select 1 from T x where x.media_asset_id=a.id and private.can_view_lesson(...))`. Such an EXISTS,
--   tied to the outer row by an equality, may be run by PostgreSQL in two ways: look up the rows of this one file, or (a "hashed SubPlan") read
--   the whole of T once and keep the result for later rows. On small tables it picked the second. There is no later row here, because
--   the function asks about ONE file, so a single call ran can_view_lesson or can_view_segment for every item, cover or attachment of the database.
-- The fix: inside the branches a.id is written as $1. `a.id=$1` is already a condition of the query, so the rows are the same. The branches
--   no longer depend on the outer row, so each is a one-time InitPlan: it runs only if the branches before it said no, stops at the first
--   yes, and asks the helper only about rows that name this file. The hashed form does not exist for it, at any table size. The cheap test
--   on the file comes before the helper even when the planner reads a small table in full.
-- The indexes were already there: lesson_blocks_media_asset_id_idx, lesson_segments_video_asset_idx, lesson_segments_thumbnail_idx,
--   lessons_cover_asset_idx, lesson_resources_media_idx.
--
-- Who calls it, all unchanged: private.can_download_media (the Storage read policy lms_objects_select), and the triggers
--   private.check_segment_media (lesson_segments, lesson_resources) and private.require_ready_lesson_media (lesson_blocks).
--   media_assets_select stopped calling it in 20261227120000.
-- can_view_lesson and can_view_segment do not have this problem (no EXISTS tied to an outer row) and are not touched.
--
-- md5(replace(pg_get_functiondef(oid),chr(13),'')): before 208dab0fa9572cf572d54ce3124e0f27 (20261226120000), after 1b91b348d3aec0ef6c89314701b571dc.
-- `create or replace` keeps the owner and the grants (EXECUTE to authenticated, not to anon). Proof: supabase/tests/can-view-media-plan.sql.
begin;

CREATE OR REPLACE FUNCTION private.can_view_media(asset_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
 -- The branches compare with the parameter, not with a.id: a correlated branch can be planned as a hashed subplan over its whole table.
 select exists(select 1 from public.media_assets a where a.id=$1 and
 (a.uploaded_by=(select private.current_app_user_id()) and private.is_active_user() or private.has_org_role(a.organization_id,array['owner','admin'])
 or exists(select 1 from public.lesson_blocks b where b.media_asset_id=$1 and private.can_view_lesson(b.lesson_id))
 or exists(select 1 from public.lesson_segments s where (s.video_asset_id=$1 or s.thumbnail_asset_id=$1) and private.can_view_segment(s.id))
 or exists(select 1 from public.lessons l where l.cover_asset_id=$1 and private.can_view_lesson(l.id))
 or exists(select 1 from public.lesson_resources r where r.media_asset_id=$1 and private.can_view_segment(r.segment_id))))
$function$;

commit;
