-- Disposable local PostgreSQL only. Synthetic verified-gateway claims (Firebase identities, non-UUID subjects); every change rolls back; no real account.
-- Fix track 7 (20261221120000_enrollment_reports.sql): enrollment and report rules. A3-03 (a rejected student asks again), A3-04 + A8-01 (suspend then reactivate keeps
-- the enrollment date, the periods table, the student's former Group), A3-08 (a student by id, keyset paging), A3-09 (the cheap refusals before any lock, counted),
-- A3-10 (the database makes the link secret), A3-11 (a student never reads the teacher's reason), A8-03 (open homework counts as given, never as missing),
-- A8-05 (nothing after removal or during a suspension counts; the student stays listed with a label; staff read a removed student's page), A8-06 (Missed N by Group
-- agrees with the Group pages), and the proof that Track M's report_moved_out rule still holds.
begin;
create temp table er_results(name text primary key);
create temp table er_users(label text primary key,id uuid not null);
create temp table er_ids(label text primary key,id uuid not null);
grant select,insert,update on er_results,er_users,er_ids to authenticated,anon,service_role;
select set_config('er.run',gen_random_uuid()::text,true);
create function pg_temp.ok(v boolean,label text) returns void language plpgsql set search_path='' as $$begin
 if v is distinct from true then raise exception 'FAILED %',label; end if; insert into pg_temp.er_results values(label);end$$;
create function pg_temp.refusal(statement text) returns text language plpgsql set search_path='' as $$declare c text;m text;begin
 begin execute statement; exception when others then get stacked diagnostics c=returned_sqlstate,m=message_text; return c||' '||m; end;
 raise exception 'FAILED nothing was refused: %',statement;end$$;
create function pg_temp.denied(statement text,expected text,label text) returns void language plpgsql set search_path='' as $$declare r text;begin
 r:=pg_temp.refusal(statement);
 if r is distinct from expected then raise exception 'FAILED % expected "%" got "%"',label,expected,r; end if;
 insert into pg_temp.er_results values(label);end$$;
create function pg_temp.claim(label text) returns void language plpgsql set search_path='' as $$begin
 perform set_config('request.jwt.claims',jsonb_build_object('iss','https://securetoken.google.com/diagonproduction','aud','diagonproduction','role','authenticated','email_verified',true,
  'email',label||'.'||current_setting('er.run')||'@example.test','auth_time',floor(extract(epoch from now()))::bigint,'sub','er-'||current_setting('er.run')||'-'||label)::text,true);end$$;
create function pg_temp.uid(k text) returns uuid language sql as $$select id from pg_temp.er_users where label=k$$;
create function pg_temp.key(k text) returns uuid language sql as $$select id from pg_temp.er_ids where label=k$$;
create function pg_temp.put(k text,v uuid) returns uuid language sql as $$insert into pg_temp.er_ids values(k,v) on conflict(label) do update set id=excluded.id returning id$$;
grant execute on function pg_temp.ok(boolean,text),pg_temp.refusal(text),pg_temp.denied(text,text,text),pg_temp.claim(text),pg_temp.uid(text),pg_temp.key(text),pg_temp.put(text,uuid) to authenticated,anon,service_role;

-- As someone, through the browser role: a student_administration command on the run (or another), and the report reads. The role is set and reset inside, so a failure leaves nothing behind.
create function pg_temp.sa(who text,act text,subj text,ver bigint,data jsonb default '{}',run text default 'off') returns jsonb language plpgsql set search_path='' as $$declare r jsonb;begin
 perform pg_temp.claim(who); set local role authenticated;
 r:=public.student_administration(act,pg_temp.key(run),case when subj is null then null else pg_temp.uid(subj) end,ver,gen_random_uuid(),data); reset role; return r;end$$;
-- The same, asked as the app asks (an answer for a refusal, which is counted).
create function pg_temp.soft(who text,act text,subj text,ver bigint,run text default 'off') returns jsonb language plpgsql set search_path='' as $$begin
 return pg_temp.sa(who,act,subj,ver,jsonb_build_object('softRefusal',true),run);end$$;
-- A student's own call (no run: the link carries it).
create function pg_temp.mine(who text,act text,data jsonb default '{}') returns jsonb language plpgsql set search_path='' as $$declare r jsonb;begin
 perform pg_temp.claim(who); set local role authenticated; r:=public.student_administration(act,null,null,null,gen_random_uuid(),data); reset role; return r;end$$;
create function pg_temp.mine_read(who text,act text,data jsonb default '{}') returns jsonb language plpgsql set search_path='' as $$declare r jsonb;begin
 perform pg_temp.claim(who); set local role authenticated; r:=public.student_administration(act,null,null,null,null,data); reset role; return r;end$$;
create function pg_temp.rs(who text,student text,m text default 'all') returns jsonb language plpgsql set search_path='' as $$declare r jsonb;begin
 perform pg_temp.claim(who); set local role authenticated; r:=public.report_student(pg_temp.uid(student),pg_temp.key('off'),m); reset role; return r;end$$;
create function pg_temp.rg(who text,grp text,m text default 'all') returns jsonb language plpgsql set search_path='' as $$declare r jsonb;begin
 perform pg_temp.claim(who); set local role authenticated; r:=public.report_group(pg_temp.key(grp),m); reset role; return r;end$$;
create function pg_temp.ra(who text) returns jsonb language plpgsql set search_path='' as $$declare r jsonb;begin
 perform pg_temp.claim(who); set local role authenticated; r:=public.report_attention(pg_temp.key('off'),0); reset role; return r;end$$;
-- The row of a student in a Group report (Needs attention or Everyone), or null.
create function pg_temp.row_in(rep jsonb,student text) returns jsonb language sql set search_path='' as $$
 select x from (select x from jsonb_array_elements(rep->'attention') x union all select x from jsonb_array_elements(rep->'everyone') x) q(x) where (x->>'userId')::uuid=pg_temp.uid(student) limit 1$$;
create function pg_temp.token() returns text language sql as $$select current_setting('er.token')$$;
create function pg_temp.enrolled_at(who text) returns timestamptz language sql as $$select enrolled_at from public.enrollments where offering_id=pg_temp.key('off') and user_id=pg_temp.uid(who)$$;
create function pg_temp.enr(who text) returns uuid language sql as $$select id from public.enrollments where offering_id=pg_temp.key('off') and user_id=pg_temp.uid(who)$$;
create function pg_temp.open_group(who text) returns text language sql as $$
 select g.name from public.group_memberships m join public.study_groups g on g.id=m.group_id where m.offering_id=pg_temp.key('off') and m.user_id=pg_temp.uid(who) and m.ends_at is null$$;
create function pg_temp.periods(who text) returns text language sql as $$
 select coalesce(string_agg((case when ends_at is null then 'open' else 'closed' end),',' order by starts_at),'none') from private.enrollment_periods where enrollment_id=pg_temp.enr(who)$$;
grant execute on function pg_temp.sa(text,text,text,bigint,jsonb,text),pg_temp.soft(text,text,text,bigint,text),pg_temp.mine(text,text,jsonb),pg_temp.mine_read(text,text,jsonb),
 pg_temp.rs(text,text,text),pg_temp.rg(text,text,text),pg_temp.ra(text),pg_temp.row_in(jsonb,text),pg_temp.token() to authenticated;

-- ---------------------------------------------------------------------------------------------------------------------------------
-- Structure: the periods table, its trigger function, the column grants, the lock time limit that the replaced function must keep.
-- ---------------------------------------------------------------------------------------------------------------------------------
select pg_temp.ok((select relrowsecurity from pg_class where oid='private.enrollment_periods'::regclass)
 and not has_table_privilege('anon','private.enrollment_periods','select') and not has_table_privilege('authenticated','private.enrollment_periods','select')
 and not has_table_privilege('service_role','private.enrollment_periods','select') and not has_table_privilege('authenticated','private.enrollment_periods','insert'),
 'the periods table is private: row level security on, no privilege for the browser or service roles');
select pg_temp.ok((select prosecdef and proconfig=array['search_path=""'] from pg_proc where oid='private.enrollment_periods_track()'::regprocedure)
 and not has_function_privilege('authenticated','private.enrollment_periods_track()','execute') and not has_function_privilege('anon','private.enrollment_periods_track()','execute'),
 'the trigger function is a definer with the empty search path and no EXECUTE for a browser role');
select pg_temp.ok(exists(select 1 from pg_trigger where tgrelid='public.enrollments'::regclass and tgname='enrollment_periods_track' and not tgisinternal),'the periods trigger is on enrollments');
select pg_temp.ok((select proconfig from pg_proc where oid='private.student_administration(text,uuid,uuid,bigint,uuid,jsonb)'::regprocedure)=array['search_path=""','lock_timeout=3s'],
 'student_administration keeps its 3 second lock time limit (track 6) after being replaced');
select pg_temp.ok(not has_column_privilege('authenticated','public.enrollment_requests','reason','select') and not has_column_privilege('authenticated','public.enrollment_requests','reviewed_by','select')
 and not has_column_privilege('authenticated','public.enrollment_requests','reviewed_at','select') and has_column_privilege('authenticated','public.enrollment_requests','status','select')
 and has_column_privilege('authenticated','public.enrollment_requests','user_id','select') and not has_table_privilege('authenticated','public.enrollment_requests','select'),
 'a signed-in person reads no reason, reviewer or review time of a join request directly (A3-11)');

-- ---------------------------------------------------------------------------------------------------------------------------------
-- Fixture: one space, a published course with a lesson, a draft course, three Groups (g1 holds 2), many students.
-- ---------------------------------------------------------------------------------------------------------------------------------
set local role authenticated;
do $$ declare label text; begin
 foreach label in array array['owner','ta','a','b','c','d','e','f','g','h','m','k','l','n','p','r1','r2','r3','x1','outsider'] loop
  perform pg_temp.claim(label); insert into pg_temp.er_users values(label,public.onboard_firebase_profile());
 end loop;
end $$;
reset role;
update public.profiles p set display_name=initcap(u.label)||' Student' from pg_temp.er_users u where u.id=p.id and u.label not in ('owner','ta','outsider');
select pg_temp.put(k,gen_random_uuid()) from unnest(array['org','org_b','course','course_d','off','off_d','g1','g2','g3','g4','g5','m1','l1','l2']) k;
insert into public.organizations(id,name,slug) values(pg_temp.key('org'),'Synthetic enrollment','er-'||current_setting('er.run')),(pg_temp.key('org_b'),'Synthetic other','er-b-'||current_setting('er.run'));
insert into public.organization_memberships(organization_id,user_id,role,status,joined_at) values
 (pg_temp.key('org'),pg_temp.uid('owner'),'owner','active',now()),(pg_temp.key('org'),pg_temp.uid('ta'),'assistant','active',now()),(pg_temp.key('org_b'),pg_temp.uid('outsider'),'owner','active',now());
insert into public.courses(id,organization_id,title,slug,status,visibility,created_by) values
 (pg_temp.key('course'),pg_temp.key('org'),'Synthetic Physics','er-physics-'||current_setting('er.run'),'published','private',pg_temp.uid('owner')),
 (pg_temp.key('course_d'),pg_temp.key('org'),'Synthetic Draft','er-draft-'||current_setting('er.run'),'draft','private',pg_temp.uid('owner'));
insert into public.course_offerings(id,course_id,name,delivery_mode,status) values(pg_temp.key('off'),pg_temp.key('course'),'Synthetic run','scheduled','active'),
 (pg_temp.key('off_d'),pg_temp.key('course_d'),'Synthetic draft run','scheduled','active');
insert into public.offering_staff(offering_id,user_id,role) values(pg_temp.key('off'),pg_temp.uid('ta'),'teaching_assistant');
insert into public.course_modules(id,course_id,title,position) values(pg_temp.key('m1'),pg_temp.key('course'),'Electricity',0);
insert into public.lessons(id,module_id,title,position,status) values(pg_temp.key('l1'),pg_temp.key('m1'),'Ohm',0,'published');
insert into public.study_groups(id,offering_id,name,mode,location,join_url,capacity,status,created_by) values
 (pg_temp.key('g1'),pg_temp.key('off'),'Group one','center','Room 1','',2,'active',pg_temp.uid('owner')),
 (pg_temp.key('g2'),pg_temp.key('off'),'Group two','center','Room 2','',null,'active',pg_temp.uid('owner')),
 (pg_temp.key('g3'),pg_temp.key('off'),'Group three','center','Room 3','',null,'active',pg_temp.uid('owner')),
 (pg_temp.key('g4'),pg_temp.key('off'),'Group four','center','Room 4','',1,'active',pg_temp.uid('owner')),
 (pg_temp.key('g5'),pg_temp.key('off'),'Group five','center','Room 5','',null,'active',pg_temp.uid('owner'));
insert into public.group_staff(group_id,user_id) values(pg_temp.key('g1'),pg_temp.uid('ta'));
-- Enrollments: a, b, c, d, e, f, g, h, m enrolled 60 days ago (the trigger writes the first period).
insert into public.enrollments(offering_id,user_id,status,enrolled_at) select pg_temp.key('off'),pg_temp.uid(l),'active',now()-interval '60 days' from unnest(array['a','b','c','d','e','f','g','h','m','r1','r2','r3','x1']) l;
insert into public.group_memberships(group_id,offering_id,user_id,enrollment_id,starts_at,created_by)
 select pg_temp.key(v.gk),pg_temp.key('off'),pg_temp.uid(v.l),pg_temp.enr(v.l),now()-interval '60 days',pg_temp.uid('owner')
 from (values('a','g1'),('b','g1'),('c','g2'),('d','g3'),('f','g2'),('g','g1'),('h','g2'),('m','g1'),('r1','g4'),('r2','g5')) v(l,gk);
-- Homework (published lesson, 10 points, one essay question each): hw_old 50 days ago, hw1 20 days ago, hw2 15 days ago, hw_after 5 days ago, hw3 in ten days (open).
insert into public.homework_assignments(id,course_id,offering_id,lesson_id,title,status,family_id,created_by,deadline_at,uses_marks,workflow,mode,tries_mode,max_tries,solutions_open)
 select pg_temp.put(v.k,gen_random_uuid()),pg_temp.key('course'),pg_temp.key('off'),pg_temp.key('l1'),v.t,'published',pg_temp.key(v.k),pg_temp.uid('owner'),now()+v.d,true,'questions','PLATFORM_QUESTIONS','one_time',1,'after_hand_in'
 from (values ('hw_old','Homework old',interval '-50 days'),('hw1','Homework one',interval '-20 days'),('hw2','Homework two',interval '-15 days'),('hw_after','Homework after',interval '-5 days'),('hw3','Homework open',interval '10 days')) v(k,t,d);
update public.homework_assignments set family_id=id where course_id=pg_temp.key('course');
insert into public.homework_questions(id,assignment_id,position,type,text,points,response_mode) select gen_random_uuid(),a.id,0,'essay','Explain',10,'text' from public.homework_assignments a where a.course_id=pg_temp.key('course');
insert into public.homework_submissions(id,assignment_id,user_id,number,status,submitted_at)
 select gen_random_uuid(),pg_temp.key(v.h),pg_temp.uid(v.l),1,'submitted',now()-interval '1 day' from (values
  ('hw1','f'),('hw_old','g'),('hw1','g'),('hw_old','h'),('hw1','a'),('hw2','a')) v(h,l);
-- Paper exams: pe1 20 days ago (f marked 30 of 40, g marked 20 of 40), pe2 12 days ago (f absent), pe3 5 days ago (g marked absent: after g left).
insert into private.exams(id,family_id,course_id,offering_id,kind,title,status,published_at,max_marks,held_on,created_by)
 select pg_temp.put(v.k,gen_random_uuid()),pg_temp.key(v.k),pg_temp.key('course'),pg_temp.key('off'),'paper',v.t,'published',now()-interval '70 days',40,((now()+v.d) at time zone 'Africa/Cairo')::date,pg_temp.uid('owner')
 from (values ('pe1','Paper one',interval '-20 days'),('pe2','Paper two',interval '-12 days'),('pe3','Paper three',interval '-5 days')) v(k,t,d);
update private.exams set family_id=id where course_id=pg_temp.key('course');
insert into private.exam_chapters(exam_id,module_id) select id,pg_temp.key('m1') from private.exams where course_id=pg_temp.key('course');
insert into private.exam_results(exam_id,user_id,paper_mark,absent,status,score,max_score,released_at,released_by) values
 (pg_temp.key('pe1'),pg_temp.uid('f'),30,false,'corrected',30,40,now(),pg_temp.uid('owner')),(pg_temp.key('pe1'),pg_temp.uid('g'),20,false,'corrected',20,40,now(),pg_temp.uid('owner')),
 (pg_temp.key('pe2'),pg_temp.uid('f'),null,true,'corrected',null,40,null,null),(pg_temp.key('pe3'),pg_temp.uid('g'),null,true,'corrected',null,40,null,null);
-- Sessions (finalized, with their attendance). g2: s_f1 20 days ago (f attended), s_f2 10 days ago (f absent). g1: s_g0 20 days ago (g attended), s_g3 5 days ago (g absent: after g left).
-- Student m (moved from Group one to Group two ten days ago): s_m1 and s_m2 in Group one (absent both), s_m3 in Group two (absent).
insert into public.group_sessions(id,group_id,title,starts_at,ends_at,original_starts_at,original_ends_at,mode,cancelled,attendance_state,created_by,updated_by)
 select pg_temp.put(v.k,gen_random_uuid()),pg_temp.key(v.g),v.k,now()+v.d,now()+v.d+interval '1 hour',now()+v.d,now()+v.d+interval '1 hour','center',false,'finalized',pg_temp.uid('owner'),pg_temp.uid('owner')
 from (values ('s_f1','g2',interval '-20 days'),('s_f2','g2',interval '-10 days'),('s_g0','g1',interval '-20 days'),('s_g3','g1',interval '-5 days'),
  ('s_m1','g1',interval '-20 days 2 hours'),('s_m2','g1',interval '-15 days'),('s_m3','g2',interval '-5 days 3 hours')) v(k,g,d);
insert into public.session_attendance(session_id,user_id,membership_id,status)
 select pg_temp.key(v.s),pg_temp.uid(v.l),(select id from public.group_memberships where group_id=pg_temp.key(v.g) and user_id=pg_temp.uid(v.l) order by starts_at limit 1),v.st from (values
  ('s_f1','f','g2','attended'),('s_f2','f','g2','absent'),('s_g0','g','g1','attended'),('s_g3','g','g1','absent'),('s_m1','m','g1','absent'),('s_m2','m','g1','absent')) v(s,l,g,st);
-- m moves from Group one to Group two ten days ago (the way a transfer writes it): the Group one membership ends, a Group two one starts; then s_m3 is marked.
update public.group_memberships set ends_at=now()-interval '10 days' where group_id=pg_temp.key('g1') and user_id=pg_temp.uid('m');
insert into public.group_memberships(group_id,offering_id,user_id,enrollment_id,starts_at,created_by) values(pg_temp.key('g2'),pg_temp.key('off'),pg_temp.uid('m'),pg_temp.enr('m'),now()-interval '10 days',pg_temp.uid('owner'));
insert into public.session_attendance(session_id,user_id,membership_id,status)
 select pg_temp.key('s_m3'),pg_temp.uid('m'),(select id from public.group_memberships where group_id=pg_temp.key('g2') and user_id=pg_temp.uid('m')),'absent';

-- ---------------------------------------------------------------------------------------------------------------------------------
-- 1. The periods trigger (A3-04, A8-05).
-- ---------------------------------------------------------------------------------------------------------------------------------
select pg_temp.ok(pg_temp.periods('a')='open' and (select starts_at=enrolled_at from private.enrollment_periods p join public.enrollments e on e.id=p.enrollment_id where e.id=pg_temp.enr('a')),
 'a new enrollment has one open period that starts at its enrollment date');
-- a suspends (directly, as a trigger test): the period closes and remembers the Group the student was in.
update public.enrollments set status='suspended' where id=pg_temp.enr('a');
select pg_temp.ok(pg_temp.periods('a')='closed' and (select left_group_id=pg_temp.key('g1') and ends_at is not null from private.enrollment_periods where enrollment_id=pg_temp.enr('a')),
 'suspending closes the period and records the Group the student was in');
update public.enrollments set status='active' where id=pg_temp.enr('a');
select pg_temp.ok(pg_temp.periods('a')='closed,open' and pg_temp.enrolled_at('a')=(select starts_at from private.enrollment_periods where enrollment_id=pg_temp.enr('a') order by starts_at limit 1)
 and (select count(*)=1 from private.enrollment_periods where enrollment_id=pg_temp.enr('a') and ends_at is null),'reactivating opens a second period; the first stays and the enrollment date is the first period''s start');
update public.enrollments set status='cancelled' where id=pg_temp.enr('a');
select pg_temp.ok(pg_temp.periods('a')='closed,closed','removing a student closes the open period');
update public.enrollments set status='active' where id=pg_temp.enr('a');
-- an enrollment whose end date passed and is then extended: the old stretch ends at the old end date, a new one starts now.
insert into public.profiles(id,display_name,status) values(gen_random_uuid(),'Expiry Student','active');
insert into public.enrollments(offering_id,user_id,status,enrolled_at,expires_at) select pg_temp.key('off'),id,'active',now()-interval '30 days',now()-interval '10 days' from public.profiles where display_name='Expiry Student';
select set_config('er.exp',(select id::text from public.enrollments e where e.offering_id=pg_temp.key('off') and e.user_id=(select id from public.profiles where display_name='Expiry Student')),true);
update public.enrollments set expires_at=now()+interval '30 days' where id=current_setting('er.exp')::uuid;
select pg_temp.ok((select count(*)=2 and bool_or(ends_at=now()-interval '10 days') and bool_or(ends_at is null) from private.enrollment_periods where enrollment_id=current_setting('er.exp')::uuid),
 'an enrollment that ended and was extended has two periods: the old end date closes the first, a second opens when it was extended');

-- ---------------------------------------------------------------------------------------------------------------------------------
-- 2. A8-01 + A3-04: suspend then reactivate through the function. f has history; its enrollment date and its report stay; f returns to its Group.
-- ---------------------------------------------------------------------------------------------------------------------------------
select set_config('er.f_before',pg_temp.rs('owner','f')::text,true);
select pg_temp.ok((current_setting('er.f_before')::jsonb->'homework'->>'given')='5' and (current_setting('er.f_before')::jsonb->'homework'->>'done')='1'
 and (current_setting('er.f_before')::jsonb->'homework'->>'missing')='3' and (current_setting('er.f_before')::jsonb->'attendance'->>'total')='2' and (current_setting('er.f_before')::jsonb->'attendance'->>'present')='1'
 and (current_setting('er.f_before')::jsonb->'exams'->>'absent')='1','before: f was given 5 homework (1 done, 3 missing; the one not due yet is given but not missing), attended 1 of 2 sessions and missed 1 exam');
select set_config('er.f_enrolled',pg_temp.enrolled_at('f')::text,true);
select pg_temp.sa('owner','suspend','f',0);
select pg_temp.ok((select status from public.enrollments where id=pg_temp.enr('f'))='suspended' and pg_temp.open_group('f') is null,'f is suspended and out of Group two');
select set_config('er.react',pg_temp.sa('owner','reactivate','f',1,jsonb_build_object('expiresAt',null))::text,true);
select pg_temp.ok(pg_temp.enrolled_at('f')=current_setting('er.f_enrolled')::timestamptz,'reactivating does not change the enrollment date (A3-04)');
select pg_temp.ok(current_setting('er.react')::jsonb->>'status'='active' and current_setting('er.react')::jsonb->'group'->>'status'='returned'
 and current_setting('er.react')::jsonb->'group'->>'groupName'='Group two' and (current_setting('er.react')::jsonb->'group'->>'groupId')::uuid=pg_temp.key('g2')
 and pg_temp.open_group('f')='Group two','reactivating answers which Group the student is back in, and puts them there');
select pg_temp.ok(exists(select 1 from private.group_audit where group_id=pg_temp.key('g2') and action='reactivate_return' and (after_data->>'userId')::uuid=pg_temp.uid('f')),'the return to the Group is written to the Group history');
select set_config('er.f_after',pg_temp.rs('owner','f')::text,true);
select pg_temp.ok(current_setting('er.f_after')::jsonb->'homework'=current_setting('er.f_before')::jsonb->'homework'
 and current_setting('er.f_after')::jsonb->'attendance'=current_setting('er.f_before')::jsonb->'attendance' and current_setting('er.f_after')::jsonb->'exams'=current_setting('er.f_before')::jsonb->'exams'
 and jsonb_array_length(current_setting('er.f_after')::jsonb->'homeworkList')=jsonb_array_length(current_setting('er.f_before')::jsonb->'homeworkList')
 and jsonb_array_length(current_setting('er.f_after')::jsonb->'examList')>=2,'A8-01: after suspend and reactivate the student page still lists the earlier homework, sessions and exams, with the same figures');
select pg_temp.ok(pg_temp.periods('f')='closed,open','the two periods are kept');

-- The other answers of a reactivation: Group full, Group archived, no Group (A3-04). And an answer the app asks for with softRefusal that is not a refusal.
select pg_temp.sa('owner','suspend','r1',0);
insert into public.group_memberships(group_id,offering_id,user_id,enrollment_id,starts_at,created_by) values(pg_temp.key('g4'),pg_temp.key('off'),pg_temp.uid('x1'),pg_temp.enr('x1'),now(),pg_temp.uid('owner'));
select set_config('er.r1',pg_temp.sa('owner','reactivate','r1',1,jsonb_build_object('expiresAt',null))::text,true);
select pg_temp.ok(current_setting('er.r1')::jsonb->>'status'='active' and current_setting('er.r1')::jsonb->'group'->>'status'='full' and current_setting('er.r1')::jsonb->'group'->>'groupName'='Group four'
 and pg_temp.open_group('r1') is null,'the former Group is full: the student comes back with no Group, and the answer says so');
select pg_temp.sa('owner','suspend','r2',0);
update public.study_groups set status='archived' where id=pg_temp.key('g5');
select set_config('er.r2',pg_temp.sa('owner','reactivate','r2',1,jsonb_build_object('expiresAt',null))::text,true);
select pg_temp.ok(current_setting('er.r2')::jsonb->'group'->>'status'='archived' and current_setting('er.r2')::jsonb->'group'->>'groupName'='Group five' and pg_temp.open_group('r2') is null,
 'the former Group is archived: no Group, and the answer says so');
select pg_temp.sa('owner','suspend','r3',0);
select set_config('er.r3',pg_temp.sa('owner','reactivate','r3',1,jsonb_build_object('expiresAt',null))::text,true);
select pg_temp.ok(current_setting('er.r3')::jsonb->'group'->>'status'='none' and pg_temp.open_group('r3') is null and current_setting('er.r3')::jsonb->>'status'='active','a student who had no Group comes back with none');
select pg_temp.ok(pg_temp.soft('owner','suspend','e',0)->>'status'='suspended','a successful command asked with softRefusal is answered as ever (not as a refusal)');

-- ---------------------------------------------------------------------------------------------------------------------------------
-- 3. A8-05: a removed student, a student suspended now, a student suspended for a stretch in the past.
-- ---------------------------------------------------------------------------------------------------------------------------------
-- g was removed ten days ago (its Group membership and period end then). d is suspended now. h was suspended from 40 days ago to 8 days ago.
update public.enrollments set status='cancelled' where id=pg_temp.enr('g');
update private.enrollment_periods set ends_at=now()-interval '10 days' where enrollment_id=pg_temp.enr('g');
update public.group_memberships set ends_at=now()-interval '10 days' where user_id=pg_temp.uid('g');
update public.enrollments set status='suspended' where id=pg_temp.enr('h');
update private.enrollment_periods set ends_at=now()-interval '40 days' where enrollment_id=pg_temp.enr('h');
update public.enrollments set status='active' where id=pg_temp.enr('h');
update private.enrollment_periods set starts_at=now()-interval '8 days' where enrollment_id=pg_temp.enr('h') and ends_at is null;
insert into private.exam_results(exam_id,user_id,paper_mark,absent,status,score,max_score) values(pg_temp.key('pe2'),pg_temp.uid('h'),null,true,'corrected',null,40);
update public.enrollments set status='suspended' where id=pg_temp.enr('d');
select set_config('er.g',pg_temp.rs('owner','g')::text,true);
select pg_temp.ok(current_setting('er.g')::jsonb->>'status'='removed','a removed student''s page says Removed');
select pg_temp.ok((current_setting('er.g')::jsonb->'homework'->>'given')='3' and (current_setting('er.g')::jsonb->'homework'->>'done')='2' and (current_setting('er.g')::jsonb->'homework'->>'missing')='1',
 'removed g: only the three homework from before the removal count (2 done, 1 missing); the later homework and the one still open are not given');
select pg_temp.ok((current_setting('er.g')::jsonb->'attendance'->>'total')='1' and (current_setting('er.g')::jsonb->'attendance'->>'present')='1','removed g: the session after the removal is not an absence (1 of 1)');
select pg_temp.ok((current_setting('er.g')::jsonb->'exams'->>'absent')='0' and (current_setting('er.g')::jsonb->'exams'->>'pct')='50','removed g: the exam marked Absent after the removal is not counted, the earlier mark stays (50%)');
select pg_temp.ok(pg_temp.rs('ta','g')->>'status'='removed','assistants of the run (staff who can support it) can open a removed student''s page, read only');
select pg_temp.denied($q$select pg_temp.rs('a','g')$q$,'42501 Student unavailable','a student cannot open a removed student''s page');
select pg_temp.denied($q$select pg_temp.rs('outsider','g')$q$,'42501 Student unavailable','another space''s owner cannot open it');
select set_config('er.g1',pg_temp.rg('owner','g1')::text,true);
select pg_temp.ok(pg_temp.row_in(current_setting('er.g1')::jsonb,'g')->>'status'='removed' and (pg_temp.row_in(current_setting('er.g1')::jsonb,'g')->'attendance'->>'total')='1'
 and (pg_temp.row_in(current_setting('er.g1')::jsonb,'g')->'homework'->>'given')='3','the Group page lists the removed student with the label Removed and the same figures');
select pg_temp.ok(not exists(select 1 from jsonb_array_elements(current_setting('er.g1')::jsonb->'attention') x where (x->>'userId')::uuid=pg_temp.uid('g')),'a removed student is not in the Group''s Needs attention');
select set_config('er.d',pg_temp.rs('owner','d')::text,true);
select pg_temp.ok(current_setting('er.d')::jsonb->>'status'='suspended' and (current_setting('er.d')::jsonb->'homework'->>'given')='4' and (current_setting('er.d')::jsonb->'homework'->>'missing')='4',
 'suspended d: nothing after the suspension counts: the homework due in ten days is not given (4 given, all missing)');
select pg_temp.ok(pg_temp.row_in(pg_temp.rg('owner','g3'),'d')->>'status'='suspended','the Group page labels a suspended student Suspended');
select set_config('er.h',pg_temp.rs('owner','h')::text,true);
select pg_temp.ok(current_setting('er.h')::jsonb->>'status'='active' and (current_setting('er.h')::jsonb->'homework'->>'given')='3' and (current_setting('er.h')::jsonb->'homework'->>'done')='1'
 and (current_setting('er.h')::jsonb->'homework'->>'missing')='1' and (current_setting('er.h')::jsonb->'exams'->>'absent')='0',
 'h, suspended from 40 to 8 days ago: homework and the Absent exam of those weeks are not counted; before and after they are (3 given, 1 done, 1 missing, 0 absent)');
select pg_temp.ok(not exists(select 1 from jsonb_array_elements(current_setting('er.h')::jsonb->'homeworkList') x where x->>'title' in ('Homework one','Homework two')),'the student page does not list the homework of the suspended weeks');

-- ---------------------------------------------------------------------------------------------------------------------------------
-- 4. A8-03: homework not yet due is given, never missing; missing starts after the deadline (and the grace for a draft in progress).
-- ---------------------------------------------------------------------------------------------------------------------------------
select set_config('er.g2',pg_temp.rg('owner','g2')::text,true);
select pg_temp.ok((current_setting('er.g2')::jsonb->'summary'->'homework'->>'given')='5','the Group page counts every homework it was given to, also the one not due yet (5)');
select pg_temp.ok((pg_temp.row_in(current_setting('er.g2')::jsonb,'c')->'homework'->>'given')='5' and (pg_temp.row_in(current_setting('er.g2')::jsonb,'c')->'homework'->>'missing')='4'
 and (pg_temp.row_in(current_setting('er.g2')::jsonb,'c')->'homework'->>'done')='0','a student who handed nothing in: 5 given, 4 missing (the open one is "not yet", not missing)');
select pg_temp.ok((select x->>'state' from jsonb_array_elements(pg_temp.rs('owner','c')->'homeworkList') x where x->>'title'='Homework open')='open','the student page lists it as Open');
-- A homework due a minute ago: a student with a draft started before the deadline is still Open (the grace), one with nothing is missing.
insert into public.homework_assignments(id,course_id,offering_id,lesson_id,title,status,family_id,created_by,deadline_at,uses_marks,workflow,mode,tries_mode,max_tries,solutions_open)
 select pg_temp.put('hw_grace',gen_random_uuid()),pg_temp.key('course'),pg_temp.key('off'),pg_temp.key('l1'),'Homework grace','published',pg_temp.key('hw_grace'),pg_temp.uid('owner'),now()-interval '1 minute',true,'questions','PLATFORM_QUESTIONS','one_time',1,'after_hand_in';
update public.homework_assignments set family_id=id where id=pg_temp.key('hw_grace');
insert into public.homework_questions(id,assignment_id,position,type,text,points,response_mode) values(gen_random_uuid(),pg_temp.key('hw_grace'),0,'essay','Explain',10,'text');
insert into public.homework_submissions(id,assignment_id,user_id,number,status,created_at) values(gen_random_uuid(),pg_temp.key('hw_grace'),pg_temp.uid('c'),1,'draft',now()-interval '1 hour');
select pg_temp.ok((select x->>'state' from jsonb_array_elements(pg_temp.rs('owner','c')->'homeworkList') x where x->>'title'='Homework grace')='open'
 and (select x->>'state' from jsonb_array_elements(pg_temp.rs('owner','b')->'homeworkList') x where x->>'title'='Homework grace')='missing','after the deadline: a draft in progress keeps it open for the grace; with nothing handed in it is missing');

-- ---------------------------------------------------------------------------------------------------------------------------------
-- 5. A8-06: "Missed N" on the Students screen is the sum of what the Group pages show, by Group; Track M's moved-out rule still holds.
-- ---------------------------------------------------------------------------------------------------------------------------------
select set_config('er.att',pg_temp.ra('owner')::text,true);
select set_config('er.m_row',(select x::text from jsonb_array_elements(current_setting('er.att')::jsonb->'rows') x where (x->>'userId')::uuid=pg_temp.uid('m')),true);
select set_config('er.m_n',(select (r->>'n') from jsonb_array_elements(current_setting('er.m_row')::jsonb->'reasons') r where r->>'code'='missed_sessions'),true);
select pg_temp.ok(current_setting('er.m_n')='3','Needs attention: m missed 3 sessions');
select pg_temp.ok((select sum((x->>'n')::int) from jsonb_array_elements(current_setting('er.m_row')::jsonb->'missedByGroup') x)=3
 and (select x->>'name' from jsonb_array_elements(current_setting('er.m_row')::jsonb->'missedByGroup') x where x->>'name'='Group one' limit 1)='Group one'
 and (select (x->>'n')::int from jsonb_array_elements(current_setting('er.m_row')::jsonb->'missedByGroup') x where x->>'name'='Group one')=2
 and (select (x->>'n')::int from jsonb_array_elements(current_setting('er.m_row')::jsonb->'missedByGroup') x where x->>'name'='Group two')=1,'the Students screen says which Group each miss belongs to: 2 in Group one, 1 in Group two');
select pg_temp.ok((select (m1->'attendance'->>'total')::int-(m1->'attendance'->>'present')::int+(m2->'attendance'->>'total')::int-(m2->'attendance'->>'present')::int
   from (select pg_temp.row_in(pg_temp.rg('owner','g1',null),'m') m1,pg_temp.row_in(pg_temp.rg('owner','g2',null),'m') m2) q)=current_setting('er.m_n')::int,
 'A8-06: the misses on the two Group pages add up to the Students screen''s Missed N');
select pg_temp.ok(not exists(select 1 from jsonb_array_elements(pg_temp.rg('owner','g1',null)->'attention') x where (x->>'userId')::uuid=pg_temp.uid('m'))
 and exists(select 1 from jsonb_array_elements(pg_temp.rg('owner','g2',null)->'attention') x where (x->>'userId')::uuid=pg_temp.uid('m'))
 and pg_temp.row_in(pg_temp.rg('owner','g1',null),'m') is not null,'Track M''s rule: a student who moved out of Group one is not in its Needs attention, is in Group two''s, and is still listed in Group one''s Everyone');

-- ---------------------------------------------------------------------------------------------------------------------------------
-- 6. A3-10: the database makes the link secret. A3-03, A3-11: a rejected student asks again; the reason stays with the teacher.
-- ---------------------------------------------------------------------------------------------------------------------------------
select set_config('er.link',pg_temp.sa('owner','link',null,null,jsonb_build_object('softRefusal',true,'kind','request','recipientId',null,'expiresAt',(now()+interval '7 days')::text,'enrollmentExpiresAt',null))::text,true);
select set_config('er.token',current_setting('er.link')::jsonb->>'token',true);
select pg_temp.ok(pg_temp.token() ~ '^[A-Za-z0-9_-]{43}$' and (select array_agg(k order by k) from jsonb_object_keys(current_setting('er.link')::jsonb) k)=array['id','token'],'the link answer is {id, token}: a 43 character secret made by the database');
select pg_temp.ok(exists(select 1 from private.student_access_links where id=(current_setting('er.link')::jsonb->>'id')::uuid and token_hash=encode(sha256(convert_to(pg_temp.token(),'UTF8')),'hex')),'only the hash of the secret is stored');
select pg_temp.ok(not exists(select 1 from private.student_admin_commands where result::text like '%'||pg_temp.token()||'%')
 and not exists(select 1 from private.student_admin_audit where coalesce(before_data::text,'')||coalesce(after_data::text,'') like '%'||pg_temp.token()||'%'),'neither the saved answer nor the audit holds the secret');
select set_config('er.rq',gen_random_uuid()::text,true);
create function pg_temp.link_rq() returns jsonb language plpgsql set search_path='' as $$declare r jsonb;begin
 perform pg_temp.claim('owner'); set local role authenticated;
 r:=public.student_administration('link',pg_temp.key('off'),null,null,current_setting('er.rq')::uuid,jsonb_build_object('kind','request','recipientId',null,'expiresAt',(now()+interval '5 days')::text,'enrollmentExpiresAt',null)); reset role; return r;end$$;
grant execute on function pg_temp.link_rq() to authenticated;
select set_config('er.l1',pg_temp.link_rq()::text,true);
select pg_temp.ok(current_setting('er.l1')::jsonb ? 'token' and pg_temp.link_rq()->>'id'=current_setting('er.l1')::jsonb->>'id' and not (pg_temp.link_rq() ? 'token'),'the secret is returned once: a replay of the same command returns the id only');
select pg_temp.ok((select count(*)=1 from private.student_access_links where id=(current_setting('er.l1')::jsonb->>'id')::uuid) and current_setting('er.l1')::jsonb->>'token'<>pg_temp.token(),'two links have two secrets');
select pg_temp.denied(format($q$select pg_temp.sa('owner','link',null,null,jsonb_build_object('token',%L,'kind','request','recipientId',null,'expiresAt',(now()+interval '5 days')::text,'enrollmentExpiresAt',null))$q$,repeat('A',43)),
 '23514 Invalid link','a link command that carries a secret is refused: the client no longer sends one');
select pg_temp.denied($q$select pg_temp.sa('owner','link',null,null,jsonb_build_object('kind','request','recipientId',null,'expiresAt',(now()+interval '5 days')::text,'enrollmentExpiresAt',null),'off_d')$q$,
 '23514 Course must be published','a link to a course that is not published is refused');
select pg_temp.denied($q$select pg_temp.sa('ta','link',null,null,jsonb_build_object('kind','request','recipientId',null,'expiresAt',(now()+interval '5 days')::text,'enrollmentExpiresAt',null))$q$,
 '42501 Instructor required','an assistant cannot make a link');
-- k asks, is rejected with a reason, asks again with the same link.
select pg_temp.ok(pg_temp.mine('k','request',jsonb_build_object('token',pg_temp.token()))->>'status'='pending','k asks to join');
select pg_temp.sa('owner','reject','k',(select version from public.enrollment_requests where user_id=pg_temp.uid('k') and offering_id=pg_temp.key('off')),jsonb_build_object('reason','Synthetic reason'));
select pg_temp.ok((select status='rejected' and reason='Synthetic reason' from public.enrollment_requests where user_id=pg_temp.uid('k') and offering_id=pg_temp.key('off')),'k is rejected, with a reason');
select pg_temp.ok(pg_temp.mine('k','request',jsonb_build_object('token',pg_temp.token()))->>'status'='pending','A3-03: k asks again with the same link and is back to pending');
select pg_temp.ok((select status='pending' and reason='' and reviewed_at is null and reviewed_by is null and asked_at is not null and version=2 from public.enrollment_requests where user_id=pg_temp.uid('k') and offering_id=pg_temp.key('off')),
 'the request is pending again with no decision on it, and the version moved (a stale approval of the old decision fails)');
select pg_temp.ok(pg_temp.mine('k','request',jsonb_build_object('token',pg_temp.token()))->>'status'='pending' and (select version=2 from public.enrollment_requests where user_id=pg_temp.uid('k') and offering_id=pg_temp.key('off')),
 'asking again while pending changes nothing');
select pg_temp.ok(pg_temp.sa('owner','approve','k',2,jsonb_build_object('expiresAt',null))->>'status'='active','the teacher approves it');
select pg_temp.ok(exists(select 1 from public.enrollments where offering_id=pg_temp.key('off') and user_id=pg_temp.uid('k') and status='active'),'and k is enrolled');
-- l: rejected, then approved from the rejected row.
select pg_temp.mine('l','request',jsonb_build_object('token',pg_temp.token()));
select pg_temp.sa('owner','reject','l',0,jsonb_build_object('reason','Not this term'));
select pg_temp.ok(pg_temp.sa('owner','approve','l',1,jsonb_build_object('expiresAt',null))->>'status'='active','A3-03: Approve works on a rejected request');
select pg_temp.ok((select status='approved' from public.enrollment_requests where user_id=pg_temp.uid('l') and offering_id=pg_temp.key('off')),'and the request is approved');
select pg_temp.denied($q$select pg_temp.sa('owner','reject','l',2,jsonb_build_object('reason','x'))$q$,'PT409 Request already decided','Reject still needs a pending request');
-- A3-11: n is rejected with a reason; the student reads none of it.
select pg_temp.mine('n','request',jsonb_build_object('token',pg_temp.token()));
select pg_temp.sa('owner','reject','n',0,jsonb_build_object('reason','Hidden reason'));
select set_config('er.n_mine',pg_temp.mine_read('n','mine',jsonb_build_object('page',0))::text,true);
select pg_temp.ok(jsonb_array_length(current_setting('er.n_mine')::jsonb->'rows')=1 and current_setting('er.n_mine')::jsonb->'rows'->0->>'status'='rejected'
 and not (current_setting('er.n_mine')::jsonb->'rows'->0 ? 'reason') and current_setting('er.n_mine')::jsonb::text not like '%Hidden reason%','A3-11: the student''s own request list shows the status and no reason');
select pg_temp.ok(pg_temp.mine_read('n','inspect',jsonb_build_object('token',pg_temp.token()))->>'requestStatus'='rejected' and pg_temp.mine_read('n','inspect',jsonb_build_object('token',pg_temp.token()))::text not like '%Hidden reason%','the link check says rejected and no reason');
select pg_temp.ok((select reason='Hidden reason' from public.enrollment_requests where user_id=pg_temp.uid('n')),'the reason is still stored for the teacher');
select pg_temp.ok(exists(select 1 from jsonb_array_elements(pg_temp.sa('owner','requests',null,null,jsonb_build_object('page',0,'search','','filter','rejected'))->'rows') x where x->>'reason'='Hidden reason'),'the teacher''s list of requests still has the reason');
select pg_temp.claim('n'); set local role authenticated;
select pg_temp.denied($q$select reason from public.enrollment_requests$q$,'42501 permission denied for table enrollment_requests','a signed-in person cannot read the reason column');
select pg_temp.denied($q$select * from public.enrollment_requests$q$,'42501 permission denied for table enrollment_requests','nor select every column');
select pg_temp.ok((select count(*)=1 and min(status)='rejected' from public.enrollment_requests),'but reads the status of their own request');
reset role;

-- ---------------------------------------------------------------------------------------------------------------------------------
-- 7. A3-08: a student by id, the roster by keyset.
-- ---------------------------------------------------------------------------------------------------------------------------------
select pg_temp.ok((pg_temp.sa('owner','student','b',null)->'row'->>'user_id')::uuid=pg_temp.uid('b') and pg_temp.sa('owner','student','b',null)->'row'->>'status'='active'
 and (pg_temp.sa('owner','student','b',null)->>'manage')='true' and (pg_temp.sa('ta','student','b',null)->>'manage')='false','a student is read by id (with whether the caller manages the run)');
select pg_temp.ok(pg_temp.sa('owner','student','outsider',null)->'row'='null'::jsonb,'a person with no enrollment in the run is a null row');
select pg_temp.denied($q$select pg_temp.sa('b','student','b',null)$q$,'42501 Offering unavailable','a student cannot read the roster');
insert into public.profiles(id,display_name,status) select md5('er-roster-'||i||current_setting('er.run'))::uuid,'Roster '||lpad(i::text,2,'0'),'active' from generate_series(1,40) i;
insert into public.enrollments(offering_id,user_id,status,enrolled_at) select pg_temp.key('off'),md5('er-roster-'||i||current_setting('er.run'))::uuid,'active',now()-interval '5 days' from generate_series(1,40) i;
create function pg_temp.walk() returns text language plpgsql set search_path='' as $$
declare r jsonb;rows jsonb;seen text[]:='{}';calls integer:=0;last jsonb;d jsonb:=jsonb_build_object('page',0,'search','','filter','all');
begin
 loop
  r:=pg_temp.sa('owner','roster',null,null,d); rows:=r->'rows'; calls:=calls+1;
  seen:=seen||array(select x->>'id' from jsonb_array_elements(rows) x);
  exit when jsonb_array_length(rows)<25;
  last:=rows->(jsonb_array_length(rows)-1);
  d:=jsonb_build_object('page',0,'search','','filter','all','afterName',coalesce(last->>'display_name',''),'afterId',last->>'id');
 end loop;
 return calls||'|'||cardinality(seen)||'|'||(select count(distinct s) from unnest(seen) s)||'|'||
  (seen=array(select e.id::text from public.enrollments e join public.profiles p on p.id=e.user_id where e.offering_id=pg_temp.key('off') order by coalesce(p.display_name,''),e.id))::text;
end$$;
grant execute on function pg_temp.walk() to authenticated;
select pg_temp.ok(split_part(pg_temp.walk(),'|',1)::int>=3,'keyset paging takes three or more pages for the run''s students');
select pg_temp.ok(split_part(pg_temp.walk(),'|',2)::int=(select count(*) from public.enrollments where offering_id=pg_temp.key('off')) and split_part(pg_temp.walk(),'|',2)=split_part(pg_temp.walk(),'|',3)
 and split_part(pg_temp.walk(),'|',4)='true','paging by the last row read lists every student once, in the roster''s order, with no cap');
select pg_temp.denied($q$select pg_temp.sa('owner','roster',null,null,jsonb_build_object('page',0,'search','','filter','all','afterId',gen_random_uuid()::text))$q$,'23514 Invalid input','a cursor needs both afterName and afterId');
select pg_temp.denied($q$select pg_temp.sa('owner','roster',null,null,jsonb_build_object('page',1,'search','','filter','all','afterName','Roster 01','afterId',gen_random_uuid()::text))$q$,'23514 Invalid input','a cursor is not mixed with a page number');

-- ---------------------------------------------------------------------------------------------------------------------------------
-- 8. A3-09: the refusals that need no lock are decided first, and are counted. Last: it fills the assistant's hourly allowance.
-- ---------------------------------------------------------------------------------------------------------------------------------
select pg_temp.denied($q$select pg_temp.sa('ta','suspend','b',0)$q$,'42501 Instructor required','asked directly, a refused command is still an error');
select pg_temp.denied($q$select pg_temp.sa('owner','dance','b',0)$q$,'23514 Unknown action','an unknown action is refused');
select set_config('er.soft',pg_temp.soft('ta','suspend','b',0)::text,true);
select pg_temp.ok(current_setting('er.soft')::jsonb->>'refused'='true' and current_setting('er.soft')::jsonb->>'code'='42501' and current_setting('er.soft')::jsonb->>'message'='Instructor required'
 and (select status from public.enrollments where id=pg_temp.enr('b'))='active','asked as the app asks, a refusal is an answer {refused, code, message}, and nothing changed');
select pg_temp.ok((select count(*)=1 from private.student_admin_refusals where actor_id=pg_temp.uid('ta')) and (select count(*)=0 from private.student_admin_commands where actor_id=pg_temp.uid('ta')),'the refusal is counted, and no command row was written');
create function pg_temp.fill() returns integer language plpgsql set search_path='' as $$declare i integer;c text;begin
 for i in 1..130 loop
  begin perform pg_temp.soft('ta','suspend','b',0);
  exception when others then get stacked diagnostics c=returned_sqlstate; if c='PT429' then return i; end if; raise; end;
 end loop; return -1;end$$;
select set_config('er.fill',pg_temp.fill()::text,true);
select pg_temp.ok(current_setting('er.fill')::int=100 and (select count(*)=100 from private.student_admin_refusals where actor_id=pg_temp.uid('ta')),'refused calls count toward the hourly limit: the 100 allowed for an assistant are used up by refusals, the next is PT429');
select pg_temp.ok(pg_temp.sa('owner','student','b',null)->'row'->>'status'='active','a manager has their own, larger allowance');

select count(*)::integer enrollment_reports_tests from er_results;
rollback;
