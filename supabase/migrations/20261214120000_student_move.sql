-- Moving a student between Groups (V1, "Group page: Students"): the backend the later move screen needs. DRAFT: not applied anywhere; the
-- owner's chat reviews it and applies it on dev. Applied after 20261213120000_helper.sql; no earlier migration is edited. The move itself is
-- private.group_command's existing 'transfer' action, unchanged (its locking and body are not touched). Resolves the caller with
-- private.current_app_user_id(), never auth.uid().
--
-- 1. private.group_move_targets(group, student): "where can this student go?". Read only (stable), security definer, search_path=''. The caller
--    must manage the Group (private.can_manage_group, the same check transfer makes; otherwise 42501) and the student must be a current member of
--    it (otherwise PT409 'Membership changed', transfer's own answer). It lists the other Groups of the same course run that the caller may
--    manage (the Groups list's rule: staff see the Groups they manage, so no other Group is revealed), at most 100, active first, then by name.
--    Each row: id, name, mode, location, status, capacity, the current number of students (open memberships, the count transfer checks
--    capacity against), the next Session's start (the next materialized, not cancelled Session that has not ended; catchingUp when an active
--    weekly time is not materialized up to today), and canMove with its reason: 'archived' (transfer refuses it: target_unavailable) or 'full'
--    (capacity reached: full). It also says whether the student still has access (an active, current enrollment and an active profile: the check
--    transfer makes, no_access) and the source Group's version (transfer needs it). For the move dialog's exam warning (owner, 2026-12-13) each
--    row says whether a per-Group exam window of that Group is open now (examOpen), and 'exams' lists the published per-Group exams whose
--    window is open now in this Group or in which the student has a try in progress. It writes nothing: Sessions are not materialized here.
--    Wrapped by public.group_move_targets (security invoker), EXECUTE to authenticated only, like the wrappers of 20261124120000.
-- 2. Demo seed version 11 (module student_move, docs/ai/DEMO_DATA.md). demo_fill_core is the 20261213120000 body with one block added before the
--    version is stored: Demo Student 14 was moved from Demo Group 1 to Demo Group 2 fourteen days before the Fill, recorded as a real move is
--    (the Group 1 membership ends, a Group 2 membership starts and is recorded in demo_seed_rows, both Groups' version goes up, a 'transfer' row
--    in Group 1's history and a 'transfer_in' row in Group 2's, with the reason). What the dated history says after that day follows from the
--    move: the student's two marks on Group 1's saved Sessions move to Group 2's two saved Sessions, and their Magnetism try (both Groups' windows
--    were the same hours) counts for Group 2. Student 14 is the one Group 1 student with no other try after that day. The version it stores,
--    reports and audits is 11; platform_demo_status reports 11 as the latest. Clear is unchanged: it removes every membership and history row of
--    the demo Groups, so it removes this move too.
-- 3. Reports (owner decision 2026-12-13): a student moved out of a Group stays in that Group's history (its summary and "Everyone" for the
--    month) but leaves its Needs attention list and the Groups list's Needs attention count. private.report_moved_out(group, student) says so
--    (no open membership in the Group, an open one in another Group of the same run; no client may call it); private.report_group and
--    private.report_groups are the 20261128130000_reports_scope.sql bodies with that one condition added in each.
begin;

-- ---------------------------------------------------------------------------------------------------------------------------------
-- 1. The read: where can this student go?
-- ---------------------------------------------------------------------------------------------------------------------------------
create or replace function private.group_move_targets(p_group uuid,p_user uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare u uuid := private.current_app_user_id(); g public.study_groups; res jsonb; exams jsonb;
begin
 if u is null or not exists(select 1 from public.profiles p where p.id=u and p.status='active') then raise exception 'Sign in required' using errcode='42501'; end if;
 select * into g from public.study_groups where id=p_group;
 if g.id is null or not private.can_manage_group(p_group) then raise exception 'Group unavailable' using errcode='42501'; end if;
 if not exists(select 1 from public.group_memberships m where m.group_id=g.id and m.user_id=p_user and m.ends_at is null) then
  raise exception 'Membership changed' using errcode='PT409'; end if;
 with cand as materialized (
   select x.* from public.study_groups x where x.offering_id=g.offering_id and x.id<>g.id and private.can_manage_group(x.id)
   order by x.status='active' desc,lower(x.name),x.id limit 100),
  open_w as materialized (
   select w.group_id from private.exams e cross join lateral private.exam_windows(e.id) w
   where e.offering_id=g.offering_id and e.status='published' and e.kind='online' and e.timing='per_group'
    and w.opens_at<=clock_timestamp() and w.closes_at>clock_timestamp()),
  counted as (
   select c.*,(select count(*) from public.group_memberships m where m.group_id=c.id and m.ends_at is null)::integer members,
    (select s.starts_at from public.group_sessions s where s.group_id=c.id and not s.cancelled and s.ends_at>clock_timestamp() order by s.starts_at,s.id limit 1) next_at,
    exists(select 1 from public.group_schedules r where r.group_id=c.id and r.active and r.materialized_through<(clock_timestamp() at time zone c.timezone)::date) catching,
    exists(select 1 from open_w o where o.group_id=c.id) exam_open
   from cand c)
 select coalesce(jsonb_agg(jsonb_build_object('id',x.id,'name',x.name,'mode',x.mode,'location',x.location,'status',x.status,'capacity',x.capacity,
   'members',x.members,'nextSessionAt',x.next_at,'catchingUp',x.catching and x.status='active',
   'examOpen',x.exam_open,
   'canMove',x.status='active' and (x.capacity is null or x.members<x.capacity),
   'reason',case when x.status<>'active' then 'archived' when x.capacity is not null and x.members>=x.capacity then 'full' end)
   order by x.status='active' desc,lower(x.name),x.id),'[]'::jsonb) into res
 from counted x;
 -- Exams the move dialog warns about (owner, 2026-12-13): published per-Group exams of this run whose window is open now in this Group,
 -- or in which the student has a try in progress (it keeps its own deadline; a student who has not started takes the new Group's window).
 select coalesce(jsonb_agg(jsonb_build_object('id',x.id,'title',x.title,'sourceOpen',x.source_open,'tryInProgress',x.in_progress) order by x.title,x.id),'[]'::jsonb) into exams
 from (select e.id,e.title,
   exists(select 1 from private.exam_windows(e.id) w where w.group_id=g.id and w.opens_at<=clock_timestamp() and w.closes_at>clock_timestamp()) source_open,
   exists(select 1 from private.exam_attempts a where a.exam_id=e.id and a.user_id=p_user and a.status='in_progress') in_progress
  from private.exams e where e.offering_id=g.offering_id and e.status='published' and e.kind='online' and e.timing='per_group' order by e.title,e.id limit 50) x
 where x.source_open or x.in_progress;
 return jsonb_build_object('group',jsonb_build_object('id',g.id,'version',g.version,'status',g.status),
  'student',(select jsonb_build_object('userId',p.id,'name',p.display_name,'access',
    exists(select 1 from public.enrollments e where e.offering_id=g.offering_id and e.user_id=p.id and e.status='active'
     and (e.expires_at is null or e.expires_at>clock_timestamp()) and (e.enrolled_at is null or e.enrolled_at<=clock_timestamp())) and p.status='active')
   from public.profiles p where p.id=p_user),
  'rows',res,'exams',exams,'serverNow',clock_timestamp());
end $$;
alter function private.group_move_targets(uuid,uuid) owner to postgres;
revoke all on function private.group_move_targets(uuid,uuid) from public,anon;
grant execute on function private.group_move_targets(uuid,uuid) to authenticated;
create or replace function public.group_move_targets(p_group uuid,p_user uuid) returns jsonb
language sql stable security invoker set search_path='' as $$ select private.group_move_targets(p_group,p_user) $$;
revoke all on function public.group_move_targets(uuid,uuid) from public,anon;
grant execute on function public.group_move_targets(uuid,uuid) to authenticated;

-- ---------------------------------------------------------------------------------------------------------------------------------
-- 2. Demo seed version 11 = version 10 (20261213120000) with the one block above. create or replace keeps the existing grants.
-- ---------------------------------------------------------------------------------------------------------------------------------

create or replace function private.demo_fill_core(p_org uuid,p_actor uuid) returns jsonb
language plpgsql security definer set search_path='' as $$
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

 -- Seed version 3, notifications: five real notifications for the teacher, one per event type that can reach a teacher's Home. They are
 -- inserted directly (not through private.emit_notification), so no push delivery is ever queued for a demo notification. Every event key
 -- starts with 'demo:<org id>:', which is what Clear already removes. The newest four are unread (Home lists unread ones); the oldest is read.
 -- Not seeded: session_details and session_starting. They are only "current" for a student who is a member of the Group, never for staff.
 for k in 1..5 loop
  insert into private.notification_events(event_key,event_type,organization_id,resource_id)
   values('demo:'||p_org::text||':notification:'||k::text,
    (array['account_approved','lesson_published','support_reply','exam_released','homework_released'])[k],p_org,
    case k when 1 then p_org when 2 then les_pub when 3 then g1 else g2 end) returning id into ev;
  insert into public.notifications(event_id,recipient_id,event_type,in_app,created_at,read_at)
   values(ev,v_owner,(array['account_approved','lesson_published','support_reply','exam_released','homework_released'])[k],true,
    now()-make_interval(hours => k*5),case when k=5 then now()-interval '1 hour' end);
 end loop;

 -- Seed version 5, homework, in the published Physics course (the whole course gets it). Every state the board shows:
 --   1. Kirchhoff's laws (draft lesson): a draft.
 --   2. Ohm's law: open, deadline in 4 days, late allowed, fix mistakes with 2 tries, solutions after the deadline. Students 1-10 handed
 --      in: 1-5 waiting, 6-8 corrected and not released, 9 released and now on try 2 (a draft with one kept answer), 10 handed in try 2.
 --   3. Ohm's law: closed 3 days ago, late allowed, one time, solutions after hand-in. Students 1-26 handed in (25 and 26 late), 27 and
 --      28 missing: 1-9 waiting, 10-21 corrected and not released, 22-26 released.
 --   4. Magnetic field of a wire: closed 10 days ago, from zero with 2 tries, solutions after the deadline. Students 1-20, all released,
 --      each with one photo (an upload row with no file).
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
 -- Student 1's photo was removed to free space: the row stays 'deleted' (as Delete images leaves it); the answer and marks are kept.
 update private.homework_uploads u set status='deleted',deleted_at=now()-interval '1 hour'
  where u.assignment_id=hw_[1] and u.uploaded_by=studs_[1] and u.purpose='submission';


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

 update private.demo_spaces set seed_version=11,filled_at=clock_timestamp() where organization_id=p_org;
 perform private.write_platform_audit(p_actor,'demo.fill','organization',p_org,p_org,
  jsonb_build_object('seedVersion',11,'courses',n_courses,'lessons',n_lessons,'groups',n_groups,'sessions',n_sessions,'students',n_students,'notifications',5,'homework',5,'exams',n_exams));
 return jsonb_build_object('seedVersion',11,'courses',n_courses,'lessons',n_lessons,'groups',n_groups,'sessions',n_sessions,'students',n_students,'homework',5,'exams',n_exams);
end $$;

-- platform_demo_status: the 20261213120000 body with latestSeedVersion 11.
create or replace function private.platform_demo_status(p_org uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
begin
 if private.current_app_user_id() is null or not private.is_platform_admin() then raise exception 'Platform administration denied' using errcode='42501'; end if;
 return coalesce((select jsonb_build_object('demo',true,'filled',d.filled_at is not null,'seedVersion',d.seed_version,'filledAt',d.filled_at,
   'latestSeedVersion',11) from private.demo_spaces d where d.organization_id=p_org),jsonb_build_object('demo',false,'filled',false,'latestSeedVersion',11));
end $$;

-- ---------------------------------------------------------------------------------------------------------------------------------
-- 3. Reports: a student moved out of a Group stays in its history but leaves its Needs attention list (owner, 2026-12-13).
-- ---------------------------------------------------------------------------------------------------------------------------------
-- private.report_moved_out(group, student): no open membership in this Group and an open one in another Group of the same course run. A
-- student removed from every Group, or whose access ended, is not "moved out" and is treated as before. Called only by the two reads below;
-- no client may call it.
create or replace function private.report_moved_out(p_group uuid,p_user uuid) returns boolean
language sql stable security definer set search_path='' as $$
 select not exists(select 1 from public.group_memberships m where m.group_id=p_group and m.user_id=p_user and m.ends_at is null)
  and exists(select 1 from public.group_memberships m join public.study_groups g on g.id=p_group
   where m.offering_id=g.offering_id and m.user_id=p_user and m.group_id<>p_group and m.ends_at is null)
$$;
alter function private.report_moved_out(uuid,uuid) owner to postgres;
revoke all on function private.report_moved_out(uuid,uuid) from public,anon,authenticated;

-- report_group and report_groups: the 20261128130000_reports_scope.sql bodies byte for byte, one condition added in each (marked). The
-- moved-out student still counts in the Group's summary and its "Everyone" list for the month; only its Needs attention list and the Groups
-- list's Needs attention count leave them out. create or replace keeps the existing grants.
create or replace function private.report_group(p_group uuid,p_month text default null) returns jsonb language plpgsql stable security definer set search_path='' as $$
declare u uuid:=private.report_caller();g public.study_groups;b record;res jsonb;
begin
 select * into g from public.study_groups where id=p_group;
 if g.id is null or not private.can_support_offering(g.offering_id) then raise exception 'Group unavailable' using errcode='42501'; end if;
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
    coalesce(s.att_total,0) att_total,coalesce(s.att_present,0) att_present,coalesce(s.hw_given,0) hw_given,coalesce(s.hw_done,0) hw_done,coalesce(s.hw_missing,0) hw_missing,
    coalesce(s.hw_score,0) hw_score,coalesce(s.hw_max,0) hw_max,coalesce(s.ex_count,0) ex_count,coalesce(s.ex_score,0) ex_score,coalesce(s.ex_max,0) ex_max,coalesce(s.ex_absent,0) ex_absent,
    coalesce(s.absent_titles,'{}') titles
   from roster r join public.profiles p on p.id=r.user_id left join st s on s.user_id=r.user_id),
  ranked as materialized (
   select pr.*,private.report_reason_count(pr.att_total,pr.att_present,pr.hw_missing,pr.ex_max,pr.ex_score,pr.ex_absent) n,
    coalesce(least(private.report_pct(pr.att_present,pr.att_total),private.report_pct(pr.ex_score,pr.ex_max),private.report_pct(pr.hw_done,pr.hw_given)),100) worst
   from per pr),
  one as (select jsonb_build_object('userId',r.user_id,'name',r.display_name,
     'attendance',jsonb_build_object('pct',private.report_pct(r.att_present,r.att_total),'present',r.att_present,'total',r.att_total),
     'homework',jsonb_build_object('done',r.hw_done,'given',r.hw_given,'missing',r.hw_missing),
     'exams',jsonb_build_object('pct',private.report_pct(r.ex_score,r.ex_max),'count',r.ex_count,'absent',r.ex_absent),
     'reasons',private.report_reasons(r.att_total,r.att_present,r.hw_missing,r.ex_max,r.ex_score,r.ex_absent,r.titles)) j,r.n,r.worst,r.display_name,r.user_id,r.active
   from ranked r)
 select jsonb_build_object('month',b.label,'timezone','Africa/Cairo','from',b.lo,'to',b.hi,'firstMonth',to_char(g.created_at at time zone 'Africa/Cairo','YYYY-MM'),
   'group',jsonb_build_object('id',g.id,'name',g.name),
   'summary',jsonb_build_object(
    'attendance',jsonb_build_object('pct',private.report_pct((select coalesce(sum(att_present),0) from per),(select coalesce(sum(att_total),0) from per)),'sessions',(select count(distinct item_id) from f where kind='session')),
    'homework',jsonb_build_object('pct',private.report_pct((select coalesce(sum(hw_done),0) from per),(select coalesce(sum(hw_given),0) from per)),'given',(select count(distinct item_id) from f where kind='homework' and state<>'open')),
    'exams',jsonb_build_object('pct',private.report_pct((select coalesce(sum(ex_score),0) from per),(select coalesce(sum(ex_max),0) from per)),'count',(select count(distinct item_id) from f where kind='exam' and state<>'pending'))),
   'attentionTotal',(select count(*) from one where active and n>0),
   'attention',coalesce((select jsonb_agg(x.j order by x.n desc,x.worst,x.display_name,x.user_id) from (select * from one where active and n>0 order by n desc,worst,display_name,user_id limit 200) x),'[]'::jsonb),
   'everyoneTotal',(select count(*) from one where not (active and n>0)),
   'everyone',coalesce((select jsonb_agg(x.j order by x.display_name,x.user_id) from (select * from one where not (active and n>0) order by display_name,user_id limit 300) x),'[]'::jsonb)) into res;
 return res;
end $$;

create or replace function private.report_groups(p_groups uuid[]) returns jsonb language plpgsql stable security definer set search_path='' as $$
declare u uuid:=private.report_caller();b record;offs uuid[];n integer;res jsonb;
begin
 if p_groups is null or cardinality(p_groups) not between 1 and 100 then raise exception 'Send 1 to 100 Groups' using errcode='23514'; end if;
 select count(*),array_agg(distinct g.offering_id) into n,offs from public.study_groups g where g.id=any(p_groups);
 if n<>(select count(distinct x) from unnest(p_groups) x) or exists(select 1 from public.study_groups g where g.id=any(p_groups) and g.offering_id not in (select private.my_supported_offerings())) then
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
   (select count(distinct f.item_id) from f where f.group_id=gid and f.kind='homework' and f.state<>'open') hw,
   (select count(distinct f.item_id) from f where f.group_id=gid and f.kind='exam' and f.state<>'pending') exams,
   coalesce((select sum(s.att_present) from st s where s.group_id=gid),0)::integer present,coalesce((select sum(s.att_total) from st s where s.group_id=gid),0)::integer att_total,
   coalesce((select sum(s.hw_done) from st s where s.group_id=gid),0)::integer hw_done,coalesce((select sum(s.hw_given) from st s where s.group_id=gid),0)::integer hw_given,
   coalesce((select sum(s.ex_score) from st s where s.group_id=gid),0) ex_score,coalesce((select sum(s.ex_max) from st s where s.group_id=gid),0) ex_max,
   (select count(*) from st s where s.group_id=gid and s.active and not private.report_moved_out(gid,s.user_id) /* student move */ and private.report_reason_count(s.att_total,s.att_present,s.hw_missing,s.ex_max,s.ex_score,s.ex_absent)>0)::integer attention
  from (select distinct unnest(p_groups) gid) ids) x;
 return res;
end $$;

notify pgrst,'reload schema';

commit;
