-- Demo polish (audit track I, FIX_LIST group 13: A8-10, A8-11, A8-12). DRAFT: not applied anywhere; applied after 20261223120000_support_push_email.sql and
-- the owner's chat applies it on dev. No earlier migration is edited. One transaction.
--
-- Demo seed version 12 (docs/ai/DEMO_DATA.md, module demo_polish):
--  * A8-10: the five owner notices of versions 3 to 11 are gone (all five landed in the real teacher's bell, three carried a Group id that no link can open).
--    Three notices go to Demo Student 1 and point at a real lesson, a released result and a released correction; support_reply and account_approved are
--    dropped (no demo ticket can exist; account_approved never opens anything). The 'demo:%' notices stay "always listed" in notification_opens.
--  * A8-11: the 22 ready photo rows with no stored file are gone: the demo answers are text only. Why not one shared image: every environment would need a storage
--    object under every demo assignment's own path, a step the seed cannot do. Student 1's deleted photo row stays (a deleted photo has no file).
--  * A8-12: platform_demo_status adds filledDaysAgo (whole days since the Fill, null while empty); platform_demo_refresh clears and fills in one transaction.
--
-- Functions changed (each create or replace starts from the latest definition):
--   private.demo_homework_try   20261109120000_homework_teacher_rules.sql   (the photo block is removed)
--   private.demo_fill_core      20261214120000_student_move.sql             (version 12; notices; the deleted photo row; lock_timeout re-applied)
--   private.platform_demo_status 20261214120000_student_move.sql            (latestSeedVersion 12, filledDaysAgo)
-- New: private.platform_demo_refresh(uuid), public.platform_demo_refresh(uuid).

begin;

-- A8-11: text-only demo answers.
create or replace function private.demo_homework_try(p_org uuid,p_owner uuid,p_hw uuid[],p_user uuid,p_number integer,p_at timestamptz,p_late boolean,p_state text,p_variant integer,p_photo boolean) returns uuid
language plpgsql security definer set search_path='' as $$
declare s uuid; x uuid; right1 boolean:=p_variant%3<>0; right2 boolean:=p_variant%2=0; essay numeric;
begin
 insert into public.homework_submissions(assignment_id,user_id,number,status,revision,submitted_at,missed_deadline,created_at,updated_at)
  values(p_hw[1],p_user,p_number,case when p_state='draft' then 'draft' else 'submitted' end,2,case when p_state<>'draft' then p_at end,p_late,p_at-interval '25 minutes',p_at) returning id into s;
 perform private.demo_track(p_org,'homework','homework_submissions',s);
 insert into public.homework_responses(submission_id,question_id,response) values(s,p_hw[2],jsonb_build_object('optionIds',jsonb_build_array(case when right1 then p_hw[5] else p_hw[6] end),'text','')) returning id into x;
 perform private.demo_track(p_org,'homework','homework_responses',x);
 insert into public.homework_responses(submission_id,question_id,response) values(s,p_hw[3],jsonb_build_object('optionIds',jsonb_build_array(case when right2 then p_hw[7] else p_hw[8] end),'text','')) returning id into x;
 perform private.demo_track(p_org,'homework','homework_responses',x);
 insert into public.homework_responses(submission_id,question_id,response) values(s,p_hw[4],jsonb_build_object('optionIds','[]'::jsonb,'text','Demo answer: R = V / I, so R = 12 / 3 = 4 ohms.')) returning id into x;
 perform private.demo_track(p_org,'homework','homework_responses',x);
 -- Seed version 12 (A8-11): p_photo is kept for the callers but adds nothing: a ready photo needs a storage file the seed cannot make, so the demo answers are text only.
 if p_state='draft' then return s; end if;
 essay:=case when p_state='waiting' then null else 2+p_variant%5 end;
 insert into private.homework_marks(submission_id,question_id,points,feedback) values(s,p_hw[2],case when right1 then 2 else 0 end,'') returning id into x;
 perform private.demo_track(p_org,'homework','homework_marks',x);
 insert into private.homework_marks(submission_id,question_id,points,feedback) values(s,p_hw[3],case when right2 then 2 else 0 end,'') returning id into x;
 perform private.demo_track(p_org,'homework','homework_marks',x);
 insert into private.homework_marks(submission_id,question_id,points,feedback) values(s,p_hw[4],essay,case when essay is null then '' else 'Demo feedback: check your units.' end) returning id into x;
 perform private.demo_track(p_org,'homework','homework_marks',x);
 -- A released correction notifies the demo student (the existing trigger); Clear removes those notifications with the demo students.
 insert into private.homework_corrections(submission_id,status,score,feedback,revision,corrected_by,corrected_at,released_at,released_by)
  values(s,case when p_state='waiting' then 'under_correction' else 'corrected' end,
   case when essay is null then null else essay+case when right1 then 2 else 0 end+case when right2 then 2 else 0 end end,
   case when essay is null then '' else 'Demo feedback.' end,case when p_state='waiting' then 0 else 1 end,
   case when essay is not null then p_owner end,case when essay is not null then least(p_at+interval '1 day',now()) end,
   case when p_state='released' then least(p_at+interval '2 days',now()) end,case when p_state='released' then p_owner end);
 perform private.demo_track(p_org,'homework','homework_corrections',s);
 return s;
end $$;

-- Seed version 12.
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

 -- Seed version 5, homework, in the published Physics course (the whole course gets it). Every state the board shows:
 --   1. Kirchhoff's laws (draft lesson): a draft.
 --   2. Ohm's law: open, deadline in 4 days, late allowed, fix mistakes with 2 tries, solutions after the deadline. Students 1-10 handed
 --      in: 1-5 waiting, 6-8 corrected and not released, 9 released and now on try 2 (a draft with one kept answer), 10 handed in try 2.
 --   3. Ohm's law: closed 3 days ago, late allowed, one time, solutions after hand-in. Students 1-26 handed in (25 and 26 late), 27 and
 --      28 missing: 1-9 waiting, 10-21 corrected and not released, 22-26 released.
 --   4. Magnetic field of a wire: closed 10 days ago, from zero with 2 tries, solutions after the deadline. Students 1-20, all released,
 --      each with a typed answer (seed version 12: no photo rows, a photo needs a stored file).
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
 -- Student 1's photo was removed to free space: the one upload row stays 'deleted' (as Delete images leaves it; a deleted photo has no file, so nothing is missing);
 -- the answer and marks are kept. Seed version 12 adds no other photo row.
 select s.id,s.submitted_at into sub_,hw_at from public.homework_submissions s where s.assignment_id=hw_[1] and s.user_id=studs_[1] and s.number=1;
 nxt := gen_random_uuid();
 insert into private.homework_uploads(id,assignment_id,uploaded_by,submission_id,purpose,name,mime,path,status,size_bytes,sha256,pages,expires_at,created_at,deleted_at)
  values(nxt,hw_[1],studs_[1],sub_,'submission','Demo photo 1.jpg','image/jpeg',hw_[1]::text||'/'||nxt::text||'/resource.jpg','deleted',1000000+(1*104729)%1000000,md5(nxt::text)||md5(sub_::text),1,hw_at,hw_at-interval '20 minutes',now()-interval '1 hour');
 perform private.demo_track(p_org,'homework','homework_uploads',nxt);
 insert into public.homework_submission_files(submission_id,question_id,upload_id) values(sub_,hw_[4],nxt) returning id into hw_row;
 perform private.demo_track(p_org,'homework','homework_submission_files',hw_row);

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

 -- Seed version 12 (A8-10), notifications: three notices for demo students, each pointing at a real demo row, so the link opens for that student: the first
 -- published lesson, the released result of "Magnetism: unit test (released)" and the released correction of "Magnetic field of a wire", all of Demo Student 1.
 -- The owner's bell gets none (version 3 to 11 sent five to the real teacher, three of them aimed at a Group). The support_reply and account_approved notices
 -- are dropped: a demo space has no support ticket to open, and account_approved never opens anything. They are inserted directly (never through
 -- private.emit_notification), so no push delivery is queued. Every key starts with 'demo:<org id>:', which Clear removes with the demo students' notices.
 for k in 1..3 loop
  insert into private.notification_events(event_key,event_type,organization_id,resource_id)
   values('demo:'||p_org::text||':notification:'||k::text,(array['lesson_published','exam_released','homework_released'])[k],p_org,
    case k when 1 then les_pub
     when 2 then (select r.id from private.exam_results r join private.exams x on x.id=r.exam_id where x.offering_id=off_id and x.title='Magnetism: unit test (released)' and r.user_id=studs_[1] and r.released_at is not null)
     else (select s.id from public.homework_submissions s join public.homework_assignments h on h.id=s.assignment_id where h.offering_id=off_id and h.title='Magnetic field of a wire' and s.user_id=studs_[1] and s.number=1) end)
   returning id into ev;
  insert into public.notifications(event_id,recipient_id,event_type,in_app,created_at)
   values(ev,studs_[1],(array['lesson_published','exam_released','homework_released'])[k],true,now()-make_interval(hours => k*5));
 end loop;

 update private.demo_spaces set seed_version=12,filled_at=clock_timestamp() where organization_id=p_org;
 perform private.write_platform_audit(p_actor,'demo.fill','organization',p_org,p_org,
  jsonb_build_object('seedVersion',12,'courses',n_courses,'lessons',n_lessons,'groups',n_groups,'sessions',n_sessions,'students',n_students,'notifications',3,'homework',5,'exams',n_exams));
 return jsonb_build_object('seedVersion',12,'courses',n_courses,'lessons',n_lessons,'groups',n_groups,'sessions',n_sessions,'students',n_students,'homework',5,'exams',n_exams);
end $$;

-- platform_demo_status: the 20261214120000 body with latestSeedVersion 12 and filledDaysAgo (whole days since the Fill; null when not filled).
create or replace function private.platform_demo_status(p_org uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
begin
 if private.current_app_user_id() is null or not private.is_platform_admin() then raise exception 'Platform administration denied' using errcode='42501'; end if;
 return coalesce((select jsonb_build_object('demo',true,'filled',d.filled_at is not null,'seedVersion',d.seed_version,'filledAt',d.filled_at,
   'filledDaysAgo',case when d.filled_at is not null then greatest(0,floor(extract(epoch from (clock_timestamp()-d.filled_at))/86400))::integer end,
   'latestSeedVersion',12) from private.demo_spaces d where d.organization_id=p_org),jsonb_build_object('demo',false,'filled',false,'latestSeedVersion',12));
end $$;

-- Refresh (A8-12): Clear then Fill in one transaction, platform administrators only. Each half keeps its own guards: a space that is not a demo space is refused
-- (PT409), a real enrolled student blocks the Clear (A8-14), a teacher who has not accepted blocks the Fill, and any refusal rolls the whole call back, so a
-- refused Refresh leaves the demo as it was. Both halves write their usual audit rows (demo.clear, demo.fill).
create function private.platform_demo_refresh(p_org uuid) returns jsonb
language plpgsql security definer set search_path='' as $$
declare u uuid := private.current_app_user_id(); cleared jsonb; filled jsonb;
begin
 if u is null or not private.is_platform_admin() then raise exception 'Platform administration denied' using errcode='42501'; end if;
 cleared := private.demo_clear_core(p_org,u);
 filled := private.demo_fill_core(p_org,u);
 return filled||jsonb_build_object('removedRows',cleared->'removedRows');
end $$;
revoke all on function private.platform_demo_refresh(uuid) from public,anon;
grant execute on function private.platform_demo_refresh(uuid) to authenticated;
create function public.platform_demo_refresh(p_org uuid) returns jsonb language sql security invoker set search_path='' as $$ select private.platform_demo_refresh(p_org) $$;
revoke all on function public.platform_demo_refresh(uuid) from public,anon;
grant execute on function public.platform_demo_refresh(uuid) to authenticated;

-- A create or replace drops the SET clause (track E): re-apply it to the function it replaced.
alter function private.demo_fill_core(uuid,uuid) set lock_timeout = '3s';

notify pgrst,'reload schema';

commit;
