-- "My scope" for the last five per-row read policies: lesson_progress_select, segment_progress_read, course_staff_select,
-- organization_memberships_select and media_assets_select. DRAFT: not applied anywhere; the owner's chat applies it on dev after
-- 20261226120000. Speed only: who can see what does not change.
--
-- Before: each policy called a security definer helper (can_support_offering, can_view_course, has_org_role, can_view_media) for EVERY row
-- the statement looked at, and each helper resolved the caller again inside every nested helper.
-- After (the pattern of 20261127140000 and 20261128120000, whose comment blocks list the helpers' rules): the policy checks the row against
-- a set that PostgreSQL computes once per statement (an uncorrelated hashed subplan), or against the caller's own id.
--
--   policy                           before                                                  after
--   lesson_progress_select           own row and is_active_user(), or                        own row, or offering_id in my_supported_offerings()
--                                    can_support_offering(offering_id)                       (the same text as enrollments_select)
--   segment_progress_read            the same                                                the same
--   course_staff_select              can_view_course(course_id)                              course_id in caller_course_access()
--   organization_memberships_select  own row, or has_org_role(org, owner/admin)              own row, or organization_id in my_space_roles()
--                                                                                            where the caller's role is owner or admin
--   media_assets_select              can_view_media(id)                                      own upload, or a space the caller owns or
--                                                                                            administers, or id in caller_lesson_media()
--
-- is_active_user() is dropped where it sat next to the caller: current_app_user_id() returns only an active profile, so it was always true
-- when the caller was known. The restrictive trusted_identity policies stay.
--
-- New sets (2a's my_* names are a closed list checked by supabase/tests/my-scope.sql, so these are caller_*):
--   caller_course_access()  = can_view_course, with staff = can_edit_course or is_course_staff. It is 2a's my_course_access() with one
--                             difference: the enrollment dates are read with clock_timestamp(), as is_enrolled does since 20261224120000
--                             (A0-14). my_course_access() still reads now(), so using it here would have changed the rule inside a long
--                             transaction. The functions and policies of 2a are not touched.
--   caller_lesson_media()   = the four content branches of can_view_media (latest body: 20261226120000): files of an item or the cover of a
--                             lesson the caller may view (can_view_lesson), and the video, picture and attachments of a part the caller may
--                             view (can_view_segment).
--
-- The helpers are unchanged, and everything else that calls them (storage policies, functions) keeps its meaning. As in 2a the caller is not
-- cached between statements. No table, row, index or existing grant changes; nothing is dropped. Proof: supabase/tests/my-scope-policies.sql.
begin;

-- can_view_course for every course; staff = can_edit_course or is_course_staff.
create or replace function private.caller_course_access() returns table(course_id uuid, staff boolean)
language sql stable security definer set search_path='' rows 20 as $$
 with me as materialized (select private.current_app_user_id() id),
 spaces as materialized (select r.organization_id, r.role from private.my_space_roles() r),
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
  -- is_enrolled.
  select o.course_id, false from public.enrollments e join public.course_offerings o on o.id=e.offering_id join public.courses c on c.id=o.course_id
   join public.organizations g on g.id=c.organization_id
  where e.user_id=(select id from me) and e.status='active' and (e.expires_at is null or e.expires_at>clock_timestamp())
   and (e.enrolled_at is null or e.enrolled_at<=clock_timestamp()) and o.status='active' and c.status='published' and g.status='active')
 select f.course_id, bool_or(f.staff) from found f where (select id from me) is not null group by f.course_id
$$;

-- The files of the lessons and parts the caller may view.
create or replace function private.caller_lesson_media() returns setof uuid
language sql stable security definer set search_path='' rows 200 as $$
 -- can_view_lesson: every lesson of a staff course, the published lessons of a viewable one.
 with seen as materialized (
  select l.id, l.cover_asset_id, a.staff from private.caller_course_access() a join public.course_modules m on m.course_id=a.course_id
   join public.lessons l on l.module_id=m.id where a.staff or l.status='published'),
 -- can_view_segment: every part of a staff course, the published parts of published lessons of a viewable one.
 parts as materialized (
  select s.id, s.video_asset_id, s.thumbnail_asset_id from seen v join public.lesson_segments s on s.lesson_id=v.id where v.staff or s.status='published')
 select b.media_asset_id from seen v join public.lesson_blocks b on b.lesson_id=v.id where b.media_asset_id is not null
 union
 select v.cover_asset_id from seen v where v.cover_asset_id is not null
 union
 select p.video_asset_id from parts p where p.video_asset_id is not null
 union
 select p.thumbnail_asset_id from parts p where p.thumbnail_asset_id is not null
 union
 select r.media_asset_id from parts p join public.lesson_resources r on r.segment_id=p.id
$$;

do $$ declare f text; begin
 foreach f in array array['private.caller_course_access()','private.caller_lesson_media()'] loop
  execute format('revoke all on function %s from public, anon, service_role', f);
  execute format('grant execute on function %s to authenticated', f);
 end loop;
end $$;

-- The read policies: same name, same command, same role, same meaning.
alter policy lesson_progress_select on public.lesson_progress
 using (user_id = (select private.current_app_user_id()) or offering_id in (select private.my_supported_offerings()));
alter policy segment_progress_read on public.lesson_segment_progress
 using (user_id = (select private.current_app_user_id()) or offering_id in (select private.my_supported_offerings()));
alter policy course_staff_select on public.course_staff
 using (course_id in (select a.course_id from private.caller_course_access() a));
alter policy organization_memberships_select on public.organization_memberships
 using (user_id = (select private.current_app_user_id())
  or organization_id in (select r.organization_id from private.my_space_roles() r where r.role in ('owner','admin')));
alter policy media_assets_select on public.media_assets
 using (uploaded_by = (select private.current_app_user_id())
  or organization_id in (select r.organization_id from private.my_space_roles() r where r.role in ('owner','admin'))
  or id in (select private.caller_lesson_media()));

commit;
