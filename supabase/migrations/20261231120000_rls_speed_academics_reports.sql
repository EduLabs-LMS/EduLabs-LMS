-- Speed pass 3 (rls-speed-03). DRAFT: not applied anywhere. Who may read what, and every report number, stay as they are.
--  1. The read policies of academic_programs, academic_subjects, academic_stages, course_stage_assignments and the five website tables check each
--     row against sets worked out once per statement, instead of calling a helper per row. The old helpers are unchanged and still used elsewhere.
--  2. private.report_exams (scoped; behind Course Results and the other reports) asks "is this exam closed?" once per exam instead of calling
--     private.exam_released for every unreleased result. The body is otherwise 20261221120000_enrollment_reports.sql's.
-- Proof: supabase/tests/rls-speed-academics.sql.
begin;

-- The spaces can_view_academic_organization says yes to: the caller's own, and those of a course they are actively enrolled in.
create or replace function private.caller_academic_organizations() returns setof uuid language sql stable security definer set search_path='' rows 4 as $$
 select r.organization_id from private.my_space_roles() r
 union
 select c.organization_id from public.enrollments e join public.course_offerings o on o.id=e.offering_id join public.courses c on c.id=o.course_id
 where e.user_id=(select private.current_app_user_id()) and private.is_enrolled(o.id)
$$;
-- The stages can_view_academic_stage says yes to: in such a space, every stage for its own people, else an active stage of an active program.
create or replace function private.caller_viewable_stages() returns setof uuid language sql stable security definer set search_path='' rows 20 as $$
 select s.id from public.academic_stages s join public.academic_programs p on (p.organization_id,p.id)=(s.organization_id,s.program_id)
 where s.organization_id in (select private.caller_academic_organizations())
  and (s.organization_id in (select r.organization_id from private.my_space_roles() r) or (s.status='active' and p.status='active'))
$$;
revoke all on function private.caller_academic_organizations(),private.caller_viewable_stages() from public,anon,authenticated,service_role;
grant execute on function private.caller_academic_organizations(),private.caller_viewable_stages() to authenticated;

alter policy academic_programs_select on public.academic_programs using (organization_id in (select private.caller_academic_organizations())
 and (status='active' or organization_id in (select r.organization_id from private.my_space_roles() r)));
alter policy academic_subjects_select on public.academic_subjects using (organization_id in (select private.caller_academic_organizations())
 and (status='active' or organization_id in (select r.organization_id from private.my_space_roles() r)));
alter policy academic_stages_select on public.academic_stages using (id in (select private.caller_viewable_stages()));
alter policy course_stage_assignments_select on public.course_stage_assignments using (course_id in (select a.course_id from private.caller_course_access() a)
 and stage_id in (select private.caller_viewable_stages()));
alter policy website_staff_read on public.organization_website_domains using (organization_id in (select r.organization_id from private.my_space_roles() r));
alter policy website_staff_read on public.organization_websites using (organization_id in (select r.organization_id from private.my_space_roles() r));
alter policy website_staff_read on public.public_website_assets using (organization_id in (select r.organization_id from private.my_space_roles() r));
alter policy website_staff_read on public.website_catalog_entries using (organization_id in (select r.organization_id from private.my_space_roles() r));
alter policy website_staff_read on public.website_stage_selections using (organization_id in (select r.organization_id from private.my_space_roles() r));

-- create or replace keeps the grants (nobody: the report functions are internal).
CREATE OR REPLACE FUNCTION private.report_exams(p_offerings uuid[], p_lo timestamp with time zone, p_hi timestamp with time zone, p_groups uuid[], p_user uuid, p_active_only boolean)
 RETURNS TABLE(kind text, offering_id uuid, group_id uuid, user_id uuid, item_id uuid, title text, ref_at timestamp with time zone, state text, score numeric, maxv numeric, detail text, lesson_id uuid)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
 SET plan_cache_mode TO 'force_custom_plan'
AS $function$
#variable_conflict use_column
begin
 return query select x.kind::text,x.offering_id::uuid,x.group_id::uuid,x.user_id::uuid,x.item_id::uuid,x.title::text,x.ref_at::timestamptz,x.state::text,x.score::numeric,x.maxv::numeric,x.detail::text,x.lesson_id::uuid from (
 with who as materialized (select gm.user_id from public.group_memberships gm where gm.group_id=any(p_groups)
   union select a.user_id from private.exam_attempts a where a.window_group_id=any(p_groups)),
  ex as materialized (
   select e.id,e.kind,e.timing,e.offering_id,e.title,e.auto_release,e.opens_at,e.closes_at,e.held_on,e.published_at
   from private.exams e where e.offering_id=any(p_offerings) and e.status in ('published','archived') and e.published_at is not null),
  win as materialized (
   select x.id exam_id,w.group_id wgid,w.closes_at ref from ex x cross join lateral private.exam_windows(x.id) w where x.kind='online' and x.timing='per_group' and w.state='ok'
   union all select x.id,null::uuid,x.closes_at from ex x where x.kind='online' and x.timing='same_time' and x.closes_at is not null
   union all select x.id,null::uuid,coalesce(x.held_on::timestamp at time zone 'Africa/Cairo',x.published_at) from ex x where x.kind='paper'),
  w2 as materialized (select w.exam_id,w.wgid,w.ref,x.kind,x.offering_id from win w join ex x on x.id=w.exam_id where w.ref>=p_lo and w.ref<p_hi),
  lastw as materialized (select w.exam_id,max(w.ref) ref from win w group by w.exam_id),
  res as materialized (
   select r.id rid,r.exam_id,r.user_id,r.status,r.score,r.max_score,r.absent,r.released_at,a.window_group_id wg
   from private.exam_results r left join private.exam_attempts a on a.id=r.final_attempt_id where r.exam_id in (select w3.exam_id from w2 w3 union select l3.exam_id from lastw l3 where l3.ref>=p_lo and l3.ref<p_hi)
    and (p_user is null or r.user_id=p_user) and (p_groups is null or r.user_id in (select w0.user_id from who w0))
    and (p_active_only is not true or exists(select 1 from ex x0 join public.enrollments e0 on e0.offering_id=x0.offering_id and e0.user_id=r.user_id and e0.status='active' where x0.id=r.exam_id))),
  -- can the marks of an exam be shown before released_at is set (private.exam_released's second case: auto release, exam closed)? Asked once per
  -- exam that has such a result, not once per result.
  due as materialized (select distinct r.exam_id from res r where r.status='corrected' and r.score is not null and r.released_at is null),
  shut as materialized (select d.exam_id from due d join ex x on x.id=d.exam_id and x.auto_release where private.exam_closed(d.exam_id)),
  cand as (
   select w.exam_id,w.wgid,w.ref,r.user_id,1 pr from w2 w join res r on r.exam_id=w.exam_id and (w.kind='paper' or w.wgid is null or r.wg=w.wgid)
   union all
   -- A per-Group result whose final attempt is missing, or names no window: it stays in the numbers, at the exam's last window.
   select l.exam_id,null::uuid,l.ref,r.user_id,1 from lastw l join ex x on x.id=l.exam_id and x.kind='online' and x.timing='per_group' join res r on r.exam_id=l.exam_id
    where l.ref>=p_lo and l.ref<p_hi and (r.wg is null or not exists(select 1 from win w where w.exam_id=r.exam_id and w.wgid=r.wg))
   union all
   select w.exam_id,w.wgid,w.ref,e.user_id,2 from w2 w join public.enrollments e on e.offering_id=w.offering_id and exists(select 1 from private.enrollment_periods ep where ep.enrollment_id=e.id and ep.starts_at<=w.ref and w.ref<coalesce(ep.ends_at,e.expires_at,'infinity'::timestamptz))
   where (p_user is null or e.user_id=p_user) and (p_groups is null or e.user_id in (select w0.user_id from who w0)) and (p_active_only is not true or e.status='active')
    and not exists(select 1 from res r where r.exam_id=w.exam_id and r.user_id=e.user_id)
    and w.wgid is null
   union all
   -- The same rows for a Group's window (w.wgid set): the Group's members at the time, then their enrollment. One read per window, not one
   -- membership probe per enrolled student. distinct: a student counted twice here would still be one row after "one" below. res holds every
   -- result of this exam for a student who passes the scope (e does), so the table's (exam, student) key answers the same as res.
   select distinct w.exam_id,w.wgid,w.ref,e.user_id,2 from w2 w
    join public.group_memberships m on m.group_id=w.wgid and m.starts_at<=least(w.ref,clock_timestamp()) and (m.ends_at is null or m.ends_at>least(w.ref,clock_timestamp()))
    join public.enrollments e on e.offering_id=w.offering_id and e.user_id=m.user_id and exists(select 1 from private.enrollment_periods ep where ep.enrollment_id=e.id and ep.starts_at<=w.ref and w.ref<coalesce(ep.ends_at,e.expires_at,'infinity'::timestamptz))
   where (p_user is null or e.user_id=p_user) and (p_groups is null or e.user_id in (select w0.user_id from who w0)) and (p_active_only is not true or e.status='active')
    and not exists(select 1 from private.exam_results r where r.exam_id=w.exam_id and r.user_id=e.user_id)
   union all
   -- A student in no Group can take a per-Group exam between the earliest opening and the last closing (private.exam_student_window): a no-show counts as Absent after the last close.
   select l.exam_id,null::uuid,l.ref,e.user_id,3 from lastw l join ex x on x.id=l.exam_id and x.kind='online' and x.timing='per_group'
    join public.enrollments e on e.offering_id=x.offering_id and exists(select 1 from private.enrollment_periods ep where ep.enrollment_id=e.id and ep.starts_at<=l.ref and l.ref<coalesce(ep.ends_at,e.expires_at,'infinity'::timestamptz))
   where l.ref>=p_lo and l.ref<p_hi and not exists(select 1 from res r where r.exam_id=l.exam_id and r.user_id=e.user_id)
    and (p_user is null or e.user_id=p_user) and (p_groups is null or e.user_id in (select w0.user_id from who w0)) and (p_active_only is not true or e.status='active')
    and not exists(select 1 from public.group_memberships m join public.study_groups sg on sg.id=m.group_id and sg.status='active'
     where m.offering_id=x.offering_id and m.user_id=e.user_id and m.starts_at<=least(l.ref,clock_timestamp()) and (m.ends_at is null or m.ends_at>least(l.ref,clock_timestamp())))),
  one as materialized (select distinct on (c.exam_id,c.user_id) c.* from cand c order by c.exam_id,c.user_id,c.pr,c.ref desc),
  st as (
   select o.exam_id,o.user_id,o.ref,x.kind,x.offering_id,x.title,r.score,r.max_score,
    coalesce(o.wgid,(select m.group_id from public.group_memberships m where m.offering_id=x.offering_id and m.user_id=o.user_id and m.starts_at<=least(o.ref,clock_timestamp()) and (m.ends_at is null or m.ends_at>least(o.ref,clock_timestamp())) order by m.starts_at desc limit 1)) gid,
    case when r.absent then 'absent'
     when r.rid is null then case when x.kind='online' and o.ref<=clock_timestamp()
       and not exists(select 1 from private.exam_attempts a where a.exam_id=o.exam_id and a.user_id=o.user_id and a.status='in_progress') then 'absent' else 'pending' end
     when r.status='corrected' and r.score is not null and (r.released_at is not null or r.exam_id in (select h.exam_id from shut h)) then 'marked'
     else 'waiting' end state
   from one o join ex x on x.id=o.exam_id left join res r on r.exam_id=o.exam_id and r.user_id=o.user_id)
 select 'exam'::text,s.offering_id,s.gid,s.user_id,s.exam_id,s.title,s.ref,s.state,case when s.state='marked' then s.score end,case when s.state='marked' then s.max_score end,s.kind,null::uuid
 from st s
 where (p_groups is null or s.gid=any(p_groups))
  -- A8-05: Absent counts only inside an active period (a mark made earlier of a result that exists stays, as it was).
  and (s.state<>'absent' or exists(select 1 from public.enrollments e where e.offering_id=s.offering_id and e.user_id=s.user_id and exists(select 1 from private.enrollment_periods ep where ep.enrollment_id=e.id and ep.starts_at<=s.ref and s.ref<coalesce(ep.ends_at,e.expires_at,'infinity'::timestamptz))))
 ) x(kind,offering_id,group_id,user_id,item_id,title,ref_at,state,score,maxv,detail,lesson_id);
end $function$;

commit;
