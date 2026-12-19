-- Benchmark, not part of the default suite (run: node scripts/speed/sql-pages.cjs). Disposable local PostgreSQL only; rolls back; synthetic people only.
-- (__M__ is the number of extra runs of the teacher's first course: 0 by default.)
-- (__K__ is the number of Groups per teacher space: 5 by default, replaced by the runner; the 100 learners of a space are split between them.)
-- Builds 60 decoy spaces of 25 Groups (1,500 Groups, 4,500 sessions) and a teacher (person 2) who owns two spaces of 5 Groups each (10 Groups, 28 sessions and 20 learners
-- per Group), then runs, as that teacher, the database calls that teacher Home, the Group page and the attendance page make, in the order the app makes them. Each call is
-- timed (best of 3, EXECUTE of the statement inside the database: no network, no hosting) and the functions it ran are counted with pg_stat_xact_user_functions.
-- It says nothing about network, Vercel or the connected Supabase project. The result is one JSON array in `tpb_bench_results`.
begin;
set local track_functions='all';
create temp table tpb_results(label text primary key, ms numeric, calls integer, detail jsonb);
grant select,insert on tpb_results to authenticated,anon;
create function pg_temp.claim(u uuid) returns void language sql as $$select set_config('request.jwt.claims',jsonb_build_object('iss','https://gmvouqgjbtbkbhrdruzu.supabase.co/auth/v1','aud','authenticated','role','authenticated','sub',u::text)::text,true)::void$$;
create function pg_temp.u(n integer) returns uuid language sql as $$select ('10000000-0000-0000-0000-'||lpad(n::text,12,'0'))::uuid$$;
create function pg_temp.fn_calls() returns jsonb language sql as $$select coalesce(jsonb_object_agg(schemaname||'.'||funcname,calls),'{}'::jsonb) from pg_stat_xact_user_functions where schemaname in ('public','private')$$;
grant execute on function pg_temp.fn_calls() to authenticated;
-- Runs `stmt` (a select) as person `who`, `reps` times; keeps the best time, and the functions the LAST run called (name -> calls).
create function pg_temp.measure(lbl text, stmt text, who uuid, reps integer default 3) returns void language plpgsql as $$
declare t timestamptz; best numeric; ms numeric; before_ jsonb; after_ jsonb; diff jsonb; i integer;
begin
 perform pg_temp.claim(who);
 for i in 1..reps loop
  before_:=pg_temp.fn_calls(); t:=clock_timestamp();
  execute stmt;
  ms:=extract(epoch from clock_timestamp()-t)*1000; after_:=pg_temp.fn_calls();
  if best is null or ms<best then best:=ms; end if;
 end loop;
 select coalesce(jsonb_object_agg(a.key,(a.value::text)::int-coalesce((before_->>a.key)::int,0)) filter (where (a.value::text)::int-coalesce((before_->>a.key)::int,0)>0),'{}'::jsonb) into diff from jsonb_each(after_) a;
 insert into tpb_results values(lbl,round(best,2),(select coalesce(sum(value::int),0) from jsonb_each_text(diff)),diff);
end$$;
grant execute on function pg_temp.measure(text,text,uuid,integer) to authenticated;
grant select,insert on tpb_results to authenticated;

-- Decoy spaces 1-60 belong to the owner of space 2 (person 3); spaces 61 and 62 are the teacher's (person 2).
insert into auth.users(id,aud,role,email,encrypted_password,banned_until,raw_app_meta_data,raw_user_meta_data,created_at,updated_at)
 select ('b0000000-0000-0000-0000-'||lpad(n::text,12,'0'))::uuid,'authenticated','authenticated','tpb-bulk-'||n||'@example.invalid','','infinity','{"provider":"email"}'::jsonb,jsonb_build_object('display_name','TPB learner '||n),now(),now() from generate_series(1,100) n;
insert into public.organizations(id,name,slug,created_by) select ('c0000000-0000-0000-0000-'||lpad(n::text,12,'0'))::uuid,'TPB space '||n,'tpb-space-'||n,pg_temp.u(3) from generate_series(1,62) n;
insert into public.organization_memberships(organization_id,user_id,role,status,joined_at) select ('c0000000-0000-0000-0000-'||lpad(n::text,12,'0'))::uuid,case when n<=60 then pg_temp.u(3) else pg_temp.u(2) end,'owner','active',now() from generate_series(1,62) n on conflict(organization_id,user_id) do nothing;
insert into public.courses(id,organization_id,title,slug,status,created_by) select ('d0000000-0000-0000-0000-'||lpad(n::text,12,'0'))::uuid,('c0000000-0000-0000-0000-'||lpad(n::text,12,'0'))::uuid,'TPB course '||n,'tpb-course-'||n,'published',case when n<=60 then pg_temp.u(3) else pg_temp.u(2) end from generate_series(1,62) n;
insert into public.course_offerings(id,course_id,name,delivery_mode,status,capacity) select ('f0000000-0000-0000-0000-'||lpad(n::text,12,'0'))::uuid,('d0000000-0000-0000-0000-'||lpad(n::text,12,'0'))::uuid,'TPB offering '||n,'blended','active',200 from generate_series(1,62) n;
insert into public.enrollments(offering_id,user_id,status,enrolled_at) select ('f0000000-0000-0000-0000-'||lpad(o::text,12,'0'))::uuid,('b0000000-0000-0000-0000-'||lpad(n::text,12,'0'))::uuid,'active',now()-interval '300 days' from generate_series(1,62) o cross join generate_series(1,case when o<=60 then 20 else 100 end) n;
insert into public.study_groups(id,offering_id,name,mode,location,created_by)
 select ('a2000000-0000-0000-0000-'||lpad((o*100+k)::text,12,'0'))::uuid,('f0000000-0000-0000-0000-'||lpad(o::text,12,'0'))::uuid,'TPB group '||o||'-'||k,'center','Room',case when o<=60 then pg_temp.u(3) else pg_temp.u(2) end
 from generate_series(1,62) o cross join generate_series(1,25) k where o<=60 or k<=__K__;
-- Decoy Groups: learner n is in Group n. The teacher's Groups: learners (k-1)*20+1 to k*20 are in Group k (20 learners each).
insert into public.group_memberships(group_id,offering_id,user_id,enrollment_id,starts_at,created_by)
 select sg.id,e.offering_id,e.user_id,e.id,now()-interval '200 days',sg.created_by
 from public.study_groups sg join public.enrollments e on e.offering_id=sg.offering_id and e.user_id::text like 'b0000000%'
 where sg.name like 'TPB group %' and ((split_part(sg.name,'-',1)='TPB group 61' or split_part(sg.name,'-',1)='TPB group 62') and (right(e.user_id::text,3)::int-1)/(100/__K__)+1=split_part(sg.name,'-',2)::int
  or split_part(sg.name,'-',1) not in ('TPB group 61','TPB group 62') and right(e.user_id::text,3)::int=split_part(sg.name,'-',2)::int);
-- Decoy Groups: 3 sessions. The teacher's Groups: 28 (12 finished, alternating finalized and draft; 16 to come).
insert into public.group_sessions(group_id,title,starts_at,ends_at,original_starts_at,original_ends_at,mode,cancelled,attendance_state,created_by,updated_by)
 select sg.id,'Bulk '||k,now()+((k-2)||' days')::interval,now()+((k-2)||' days')::interval+interval '1 hour',now()+((k-2)||' days')::interval,now()+((k-2)||' days')::interval+interval '1 hour','center',false,case when k<=2 then 'finalized' else 'draft' end,sg.created_by,sg.created_by
 from public.study_groups sg cross join generate_series(1,3) k where sg.name like 'TPB group %' and sg.name not like 'TPB group 61-%' and sg.name not like 'TPB group 62-%';
insert into public.group_sessions(group_id,title,starts_at,ends_at,original_starts_at,original_ends_at,mode,cancelled,attendance_state,created_by,updated_by)
 select sg.id,'Class '||k,now()+((k-13)||' days')::interval,now()+((k-13)||' days')::interval+interval '1 hour',now()+((k-13)||' days')::interval,now()+((k-13)||' days')::interval+interval '1 hour','center',false,case when k<=12 and k%2=0 then 'finalized' else 'draft' end,sg.created_by,sg.created_by
 from public.study_groups sg cross join generate_series(1,28) k where sg.name like 'TPB group 61-%' or sg.name like 'TPB group 62-%';
-- Extra runs (offerings) of the teacher's first course, each with five enrolled learners and one waiting join request: what Students and the Home count read.
insert into public.course_offerings(id,course_id,name,delivery_mode,status,capacity) select ('f1000000-0000-0000-0000-'||lpad(n::text,12,'0'))::uuid,'d0000000-0000-0000-0000-000000000061','TPB extra run '||n,'blended','active',100 from generate_series(1,__M__) n;
insert into public.enrollments(offering_id,user_id,status,enrolled_at) select ('f1000000-0000-0000-0000-'||lpad(n::text,12,'0'))::uuid,('b0000000-0000-0000-0000-'||lpad(l::text,12,'0'))::uuid,'active',now()-interval '30 days' from generate_series(1,__M__) n cross join generate_series(1,5) l;
insert into public.enrollment_requests(offering_id,user_id) select ('f1000000-0000-0000-0000-'||lpad(n::text,12,'0'))::uuid,('b0000000-0000-0000-0000-'||lpad(10::text,12,'0'))::uuid from generate_series(1,__M__) n;
analyze public.study_groups; analyze public.group_memberships; analyze public.group_sessions; analyze public.enrollments; analyze public.course_offerings; analyze public.organization_memberships; analyze public.courses; analyze public.profiles;
create temp table tpb_ids(label text primary key,id uuid);
grant select on tpb_ids to authenticated;
insert into tpb_ids select 'g'||o||'-'||k,('a2000000-0000-0000-0000-'||lpad((o*100+k)::text,12,'0'))::uuid from generate_series(61,62) o cross join generate_series(1,5) k;  -- the first five of each space are the ones measured
-- The Group and the class the Group page and the attendance page work on: Group 61-1, its first finished class that is still a draft (class 1).
insert into tpb_ids select 'class',s.id from public.group_sessions s where s.group_id=(select id from tpb_ids where label='g61-1') and s.title='Class 1';
insert into tpb_ids select 'class2',s.id from public.group_sessions s where s.group_id=(select id from tpb_ids where label='g61-1') and s.title='Class 3';

-- The benchmark reads the tables as their owner (the signed-in role may not read them directly).
create function pg_temp.sess_version(s uuid) returns integer language sql security definer as $$select version from public.group_sessions where id=s$$;
create function pg_temp.marks(g uuid,st text,n integer) returns jsonb language sql security definer as $$select jsonb_agg(jsonb_build_object('userId',user_id,'status',st)) from (select user_id from public.group_memberships where group_id=g and ends_at is null order by user_id limit n) m$$;
grant execute on function pg_temp.sess_version(uuid),pg_temp.marks(uuid,text,integer) to authenticated;
set local role authenticated;
do $$declare t uuid:=pg_temp.u(2); g uuid:=(select id from tpb_ids where label='g61-1'); c uuid:=(select id from tpb_ids where label='class'); v integer; r jsonb; i integer; ids text; marks jsonb; groups_ uuid[];
begin
 -- ---- every page: the context (my_scope and the four reads of the caller's own rows, all under row-level security)
 perform pg_temp.measure('ctx: current_profile_id','select public.current_profile_id()',t);
 perform pg_temp.measure('ctx: my_scope','select public.my_scope()',t);
 perform pg_temp.measure('ctx: profiles (own row)',format('select id,display_name,status from public.profiles where id=%L',t),t);
 perform pg_temp.measure('ctx: organization_memberships (own)',format('select organization_id,role,status from public.organization_memberships where user_id=%L order by organization_id limit 101',t),t);
 perform pg_temp.measure('ctx: course_staff (own)',format('select course_id,role from public.course_staff where user_id=%L order by course_id limit 101',t),t);
 perform pg_temp.measure('ctx: offering_staff (own)',format('select offering_id,role from public.offering_staff where user_id=%L order by offering_id limit 101',t),t);
 perform pg_temp.measure('ctx: course_offerings (RLS)','select id,course_id,name,status,delivery_mode,starts_at,ends_at,timezone from public.course_offerings where course_id in (select id from public.courses) order by id limit 101',t);
 -- ---- teacher Home, in the order the app reads (each of these is one HTTP call to the database)
 perform pg_temp.measure('home: groups overview',$q$select public.group_view(null,'sessions',0,'')$q$,t);
 perform pg_temp.measure('home: upcoming',$q$select public.group_view(null,'upcoming',0,'')$q$,t);
 for i in 1..10 loop
  perform pg_temp.measure('home: Group sessions page '||lpad(i::text,2,'0'),format($q$select public.group_view(%L,'sessions',0,'')$q$,(select id from tpb_ids where label=(array['g61-1','g61-2','g61-3','g61-4','g61-5','g62-1','g62-2','g62-3','g62-4','g62-5'])[i])),t);
 end loop;
 perform pg_temp.measure('home: next Group members',format($q$select public.group_view(%L,'members',0,'')$q$,g),t);
 perform pg_temp.measure('home: notifications list',$q$select public.notification_command('list','{"page":0,"filter":"unread"}')$q$,t);
 perform pg_temp.measure('home: student metrics',$q$select public.student_administration('metrics',null,null,null,null,'{"softRefusal":true}')$q$,t);
 perform pg_temp.measure('home: homework portal',$q$select public.homework_portal(null,'open',0)$q$,t);
 perform pg_temp.measure('home: exam portal',$q$select public.exam_portal(null,'open',0)$q$,t);
 perform pg_temp.measure('home: space_is_demo (1 of 2)',format('select public.space_is_demo(%L)','c0000000-0000-0000-0000-000000000061'),t);
 perform pg_temp.measure('home: first-run walkthrough row',format('select outcome from public.user_walkthroughs where user_id=%L',t),t);
 -- ---- a Group page
 perform pg_temp.measure('group: detail',format($q$select public.group_view(%L,'detail',0,'')$q$,g),t);
 perform pg_temp.measure('group: sessions',format($q$select public.group_view(%L,'sessions',0,'')$q$,g),t);
 perform pg_temp.measure('group: members',format($q$select public.group_view(%L,'members',0,'')$q$,g),t);
 -- ---- the attendance page
 perform pg_temp.measure('attendance: detail',format($q$select public.group_view(%L,'detail',0,'')$q$,g),t);
 perform pg_temp.measure('attendance: class roster (first read)',format($q$select public.group_view(%L,%L,0,'')$q$,g,c::text),t,1);
 perform pg_temp.measure('attendance: class roster (again)',format($q$select public.group_view(%L,%L,0,'')$q$,g,c::text),t);
 v:=pg_temp.sess_version(c);
 marks:=pg_temp.marks(g,'attended',100);
 perform pg_temp.measure('attendance: save 20 marks (first)',format($q$select public.group_command(%L,'attendance',null,%L::jsonb)$q$,g,jsonb_build_object('sessionId',c,'sessionVersion',v,'marks',marks)::text),t,1);
 v:=pg_temp.sess_version(c);
 marks:=pg_temp.marks(g,'absent',1);
 perform pg_temp.measure('attendance: save 1 mark',format($q$select public.group_command(%L,'attendance',null,%L::jsonb)$q$,g,jsonb_build_object('sessionId',c,'sessionVersion',v,'marks',marks)::text),t,1);
 v:=pg_temp.sess_version(c);
 perform pg_temp.measure('attendance: finalize',format($q$select public.group_command(%L,'finalize',null,%L::jsonb)$q$,g,jsonb_build_object('sessionId',c,'sessionVersion',v)::text),t,1);
end$$;
reset role;
select jsonb_agg(jsonb_build_object('label',label,'ms',ms,'calls',calls,'detail',detail) order by label) as tpb_bench_results from tpb_results;
rollback;
