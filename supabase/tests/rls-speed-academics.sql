-- Disposable local PostgreSQL only. Synthetic people only; everything rolls back. Speed pass 3 (20261231120000_rls_speed_academics_reports.sql).
-- Proves that results are the same before and after, for allowed and refused callers:
--  1. structure: the two new functions and their grants, the nine policies with no per-row helper;
--  2. the nine tables: the rows each caller reads through the NEW policy are the rows the OLD expression accepts (the old helpers are
--     unchanged, so the old expression is still the old rule); anonymous is refused;
--  3. private.report_exams: the rows equal those of the old body (private.report_exams_before below, verbatim from
--     20261221120000_enrollment_reports.sql) for every run, range, Group, student and "active only", with exams whose unreleased marks show
--     (auto release, closed) and do not (still open, or no auto release);
--  4. Course Results as JSON for every caller, old against new, answered and refused alike.
-- The school builder is reports-scope.sql's. Local runner: LMS_SQL_ONLY=rls-speed-academics.
begin;
set local statement_timeout='5min';
set local jit=off;
create temp table rs_results(name text primary key);
create temp table rs_diff(kind text, caller text, item text, o text, n text);
create temp table rs_count(kind text primary key, n integer not null default 0);
grant select,insert,update on rs_results,rs_count,rs_diff to authenticated;
create function pg_temp.ok(v boolean,label text) returns void language plpgsql as $$begin
 if v is distinct from true then raise exception 'FAILED %',label; end if; insert into pg_temp.rs_results values(label);end$$;
create function pg_temp.nodiff(label text) returns void language plpgsql as $$begin
 if exists(select 1 from pg_temp.rs_diff) then raise exception 'FAILED % FIRST DIFFERENCE %',label,(select left(row_to_json(d)::text,3000) from pg_temp.rs_diff d limit 1); end if;
 insert into pg_temp.rs_results values(label);end$$;
create function pg_temp.cnt(k text) returns void language sql as $$insert into pg_temp.rs_count values(k,1) on conflict (kind) do update set n=pg_temp.rs_count.n+1$$;

-- ---------------------------------------------------------------------------------------- 1. structure
select pg_temp.ok((select count(*)=2 and bool_and(p.prosecdef and p.provolatile='s' and p.proconfig=array['search_path=""'])
 from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='private' and p.proname in ('caller_academic_organizations','caller_viewable_stages')),
 'the two new functions are stable security definer with an empty search_path (apply the migration first)');
select pg_temp.ok((select bool_and(has_function_privilege('authenticated',f,'execute') and not has_function_privilege('anon',f,'execute') and not has_function_privilege('service_role',f,'execute'))
 from unnest(array['private.caller_academic_organizations()','private.caller_viewable_stages()']) f),'only authenticated may execute them');
select pg_temp.ok((select count(*)=9 and bool_and(cmd='SELECT' and roles='{authenticated}' and permissive='PERMISSIVE'
 and qual !~ 'can_view_academic|is_org_member|can_view_course') from pg_policies where schemaname='public' and tablename=any(array['academic_programs','academic_subjects','academic_stages','course_stage_assignments','organization_website_domains','organization_websites','public_website_assets','website_catalog_entries','website_stage_selections']::text[])),
 'the nine tables keep one read policy each, with no per-row helper');
select pg_temp.ok(not has_function_privilege('authenticated','private.report_exams(uuid[],timestamptz,timestamptz,uuid[],uuid,boolean)','execute'),'report_exams stays internal');

-- ---------------------------------------------------------------------------------------- fixture
create function pg_temp.u(label text) returns uuid language sql immutable as $$select md5('my-scope:person:'||label)::uuid$$;
create function pg_temp.k(label text) returns uuid language sql immutable as $$select md5('my-scope:key:'||label)::uuid$$;
create function pg_temp.person(label text,profile_status text default 'active') returns void language sql as $$
 insert into public.profiles(id,display_name,status) values(pg_temp.u(label),'My scope '||label,profile_status);
 insert into private.external_identities(profile_id,provider,issuer,subject,verified_at) values(pg_temp.u(label),'firebase','https://securetoken.google.com/diagonproduction','my-scope-'||label,now());$$;
-- The token a Firebase user of the fixture presents ('none' = no token at all).
create function pg_temp.claims(label text) returns text language sql stable as $$
 select case when label='none' then '' else jsonb_build_object('iss','https://securetoken.google.com/diagonproduction','aud','diagonproduction','role','authenticated','email_verified',true,
  'sub','my-scope-'||label,'auth_time',floor(extract(epoch from now()))::bigint)::text end$$;
-- A demo fill (the demo makers need a demo space), a platform administrator and a signed-in person with no space.
select pg_temp.person('demo_admin'); select pg_temp.person('demo_owner'); select pg_temp.person('padmin'); select pg_temp.person('nospace');
insert into private.platform_admins(user_id,note) values(pg_temp.u('demo_admin'),'reports-scope demo admin'),(pg_temp.u('padmin'),'reports-scope admin');
insert into public.organizations(id,name,slug) values(pg_temp.k('DEMO'),'Reports scope demo','reports-scope-demo');
insert into public.organization_memberships(organization_id,user_id,role,status,joined_at) values(pg_temp.k('DEMO'),pg_temp.u('demo_owner'),'owner','active',now());
insert into private.demo_spaces(organization_id,marked_by) values(pg_temp.k('DEMO'),pg_temp.u('demo_admin'));
select private.demo_fill_core(pg_temp.k('DEMO'),pg_temp.u('demo_admin'));
-- A synthetic school: one space, p_runs course runs (teacher i instructs run i), p_groups Groups of p_per students in each run, p_sessions
-- sessions per Group and p_hw homework and p_ex exams per run, spread over the last p_days days (the last two homework, the last exam and two
-- sessions per Group are still ahead). Inserted with triggers off (as Part 8's audit did), deterministic ids, states from hashes.
-- People who sign in (pg_temp.person): <tag>_owner, _admin, _t1.._tN, _asst (assistant of run 1 and staff of its Group 1), _asst2 (assistant
-- of run 1, no Group), _cse (course editor of course 1), _csa (course assistant of course 1), _student (a student of run 1, Group 1).
-- In run 1: a suspended student, a reactivated one (as student_administration('reactivate') writes it: active, enrolled_at = now), one
-- transferred from Group 1 to Group 2 half way, one who joined half way, and three enrolled students in no Group.
create function pg_temp.school(tag text,p_runs integer,p_groups integer,p_per integer,p_sessions integer,p_hw integer,p_ex integer,p_days integer) returns void language plpgsql as $$
#variable_conflict use_column
declare b timestamptz:=now(); span interval:=make_interval(days=>p_days); org uuid:=md5('rp2c:'||tag||':org')::uuid; ow uuid; r integer; i integer; j integer;
 crs uuid; off uuid; m1 uuid; m2 uuid; l1 uuid; l2 uuid; l3 uuid; hw uuid; ex uuid; ref timestamptz; kind_ text; mid timestamptz:=now()-make_interval(days=>p_days/2);
 k text:='rp2c:'||tag||':';
begin
 perform pg_temp.person(tag||'_owner'); perform pg_temp.person(tag||'_admin'); perform pg_temp.person(tag||'_asst'); perform pg_temp.person(tag||'_asst2');
 perform pg_temp.person(tag||'_cse'); perform pg_temp.person(tag||'_csa'); perform pg_temp.person(tag||'_student');
 for r in 1..p_runs loop perform pg_temp.person(tag||'_t'||r); end loop;
 ow:=pg_temp.u(tag||'_owner');
 set local session_replication_role=replica;
 insert into public.organizations(id,name,slug,status) values(org,'School '||tag,'rp2c-'||lower(tag),'active');
 insert into public.organization_memberships(organization_id,user_id,role,status,joined_at)
  select org,pg_temp.u(tag||x.l),x.r,'active',b-span-interval '30 days' from (values('_owner','owner'),('_admin','admin'),('_asst','assistant'),('_asst2','assistant'),('_cse','teacher'),('_csa','assistant')) x(l,r)
  union all select org,pg_temp.u(tag||'_t'||n),'teacher','active',b-span-interval '30 days' from generate_series(1,p_runs) n;
 for r in 1..p_runs loop
  crs:=md5(k||'c'||r)::uuid; off:=md5(k||'o'||r)::uuid; m1:=md5(k||'m1:'||r)::uuid; m2:=md5(k||'m2:'||r)::uuid; l1:=md5(k||'l1:'||r)::uuid; l2:=md5(k||'l2:'||r)::uuid; l3:=md5(k||'l3:'||r)::uuid;
  insert into public.courses(id,organization_id,title,slug,status,visibility,created_by,created_at) values(crs,org,tag||' course '||r,'rp2c-'||lower(tag)||'-'||r,'published','private',ow,b-span-interval '20 days');
  insert into public.course_offerings(id,course_id,name,delivery_mode,status,created_at) values(off,crs,tag||' run '||r,'scheduled','active',b-span-interval '20 days');
  insert into public.offering_staff(offering_id,user_id,role) values(off,pg_temp.u(tag||'_t'||r),'instructor');
  if r=1 then
   insert into public.offering_staff(offering_id,user_id,role) values(off,pg_temp.u(tag||'_asst'),'teaching_assistant'),(off,pg_temp.u(tag||'_asst2'),'teaching_assistant');
   insert into public.course_staff(course_id,user_id,role) values(crs,pg_temp.u(tag||'_cse'),'editor'),(crs,pg_temp.u(tag||'_csa'),'assistant');
  end if;
  insert into public.course_modules(id,course_id,title,position,chapter_number) values(m1,crs,'Chapter one',0,1),(m2,crs,'Chapter two',1,2);
  insert into public.lessons(id,module_id,title,position,status) values(l1,m1,'Lesson one',0,'published'),(l2,m1,'Lesson draft',1,'draft'),(l3,m2,'Lesson three',0,'published');
  -- students: p_groups*p_per in Groups, then 3 in no Group; in run 1 the first student of Group 1 is the signed-in <tag>_student
  insert into public.profiles(id,display_name) select md5(k||'s'||r||':'||n)::uuid,tag||' student '||r||'-'||lpad(n::text,5,'0') from generate_series(case when r=1 then 2 else 1 end,p_groups*p_per+3) n;
  insert into public.enrollments(id,offering_id,user_id,status,enrolled_at)
   select md5(k||'e'||r||':'||n)::uuid,off,case when r=1 and n=1 then pg_temp.u(tag||'_student') else md5(k||'s'||r||':'||n)::uuid end,'active',b-span-interval '10 days' from generate_series(1,p_groups*p_per+3) n;
  for i in 1..p_groups loop
   insert into public.study_groups(id,offering_id,name,mode,location,created_by,created_at) values(md5(k||'g'||r||':'||i)::uuid,off,tag||' group '||r||'-'||lpad(i::text,2,'0'),'center','Room',ow,b-span-interval '10 days');
  end loop;
  if r=1 then insert into public.group_staff(group_id,user_id) values(md5(k||'g1:1')::uuid,pg_temp.u(tag||'_asst')); end if;
  insert into public.group_memberships(id,group_id,offering_id,user_id,enrollment_id,starts_at,created_by)
   select md5(k||'gm'||r||':'||n)::uuid,md5(k||'g'||r||':'||((n-1)/p_per+1))::uuid,off,e.user_id,e.id,b-span-interval '9 days',ow
   from generate_series(1,p_groups*p_per) n join public.enrollments e on e.id=md5(k||'e'||r||':'||n)::uuid;
  if r=1 then
   -- student 2 suspended, 3 reactivated, 4 transferred from Group 1 to Group 2 half way, 5 joined half way (enrollment and membership)
   update public.enrollments set status='suspended' where id=md5(k||'e1:2')::uuid;
   update public.enrollments set status='active',enrolled_at=b-interval '2 days' where id=md5(k||'e1:3')::uuid;
   update public.group_memberships set ends_at=mid where id=md5(k||'gm1:4')::uuid;
   insert into public.group_memberships(id,group_id,offering_id,user_id,enrollment_id,starts_at,created_by) select md5(k||'gm1:4b')::uuid,md5(k||'g1:2')::uuid,off,e.user_id,e.id,mid,ow from public.enrollments e where e.id=md5(k||'e1:4')::uuid;
   update public.enrollments set enrolled_at=mid-interval '1 day' where id=md5(k||'e1:5')::uuid;
   update public.group_memberships set starts_at=mid-interval '1 day' where id=md5(k||'gm1:5')::uuid;
  end if;
  -- sessions: past ones finalized (every 29th left as draft, every 37th cancelled), two ahead per Group
  insert into public.group_sessions(id,group_id,title,starts_at,ends_at,original_starts_at,original_ends_at,mode,attendance_state,cancelled,created_by,updated_by,created_at)
   select md5(k||'ss'||r||':'||i||':'||n)::uuid,md5(k||'g'||r||':'||i)::uuid,'Session '||n,t,t+interval '1 hour',t,t+interval '1 hour','center',
    case when n>p_sessions then 'draft' when n%29=0 then 'draft' else 'finalized' end,n%37=0,ow,ow,t-interval '7 days'
   from generate_series(1,p_groups) i cross join generate_series(1,p_sessions+2) n
   cross join lateral (select case when n<=p_sessions then b-span+(n-0.5)*span/p_sessions else b+(n-p_sessions)*interval '1 day' end t) x;
  insert into public.session_attendance(session_id,user_id,membership_id,status)
   select s.id,m.user_id,m.id,case when h<8 then 'not_marked' when h<25 then 'absent' else 'attended' end
   from public.group_sessions s join public.study_groups g on g.id=s.group_id and g.offering_id=off
   join public.group_memberships m on m.group_id=s.group_id and m.starts_at<=s.starts_at and (m.ends_at is null or m.ends_at>s.starts_at)
   cross join lateral (select abs(hashtext(m.user_id::text||s.id::text))%100 h) x
   where s.attendance_state='finalized' or s.starts_at<b;
  -- homework: one essay question of 10 points; kinds by j: 3 on a draft lesson, 4 a draft, 5 has a version 2; j%5=0 no marks
  for j in 1..p_hw loop
   hw:=md5(k||'h'||r||':'||j)::uuid;
   ref:=case when j<=p_hw-2 then b-span+(j-0.5)*span/p_hw else b+(j-p_hw+2)*interval '1 day' end;
   insert into public.homework_assignments(id,course_id,offering_id,lesson_id,title,status,family_id,created_by,created_at,deadline_at,uses_marks,workflow,mode,tries_mode,max_tries,solutions_open)
    values(hw,crs,off,case when j=3 then l2 when j%2=0 then l1 else l3 end,'Homework '||r||'-'||j,case when j=4 then 'draft' else 'published' end,hw,ow,ref-interval '7 days',ref,j%5<>0,'questions','PLATFORM_QUESTIONS','one_time',1,'after_hand_in');
   insert into public.homework_questions(id,assignment_id,position,type,text,points,response_mode) values(md5(k||'hq'||r||':'||j)::uuid,hw,0,'essay','Explain',10,'text');
   if j=5 then
    insert into public.homework_assignments(id,course_id,offering_id,lesson_id,title,status,family_id,version,supersedes_id,created_by,created_at,deadline_at,uses_marks,workflow,mode,tries_mode,max_tries,solutions_open)
     values(md5(k||'h'||r||':5v2')::uuid,crs,off,l3,'Homework '||r||'-5 v2','published',hw,2,hw,ow,ref-interval '6 days',ref,true,'questions','PLATFORM_QUESTIONS','one_time',1,'after_hand_in');
    insert into public.homework_questions(id,assignment_id,position,type,text,points,response_mode) values(md5(k||'hq'||r||':5v2')::uuid,md5(k||'h'||r||':5v2')::uuid,0,'essay','Explain',12,'text');
   end if;
   insert into public.homework_submissions(id,assignment_id,user_id,number,status,submitted_at)
    select md5(k||'hs'||r||':'||j||':'||e.user_id)::uuid,case when j=5 and h%2=0 then md5(k||'h'||r||':5v2')::uuid else hw end,e.user_id,1,'submitted',
     case when ref<b then ref-interval '1 day' else b-interval '1 hour' end
    from public.enrollments e cross join lateral (select abs(hashtext(e.user_id::text||j::text))%100 h) x
    where e.offering_id=off and ((ref<b and h<80) or (ref>=b and h<30));
   insert into private.homework_corrections(submission_id,status,score,released_at,released_by)
    select s.id,'corrected',abs(hashtext(s.id::text))%11,case when j%4=1 then s.submitted_at when j%4=2 then s.submitted_at+interval '1 day' end,case when j%4=2 then ow end
    from public.homework_submissions s where (s.assignment_id=hw or (j=5 and s.assignment_id=md5(k||'h'||r||':5v2')::uuid)) and j%4<>0 and j%5<>0;
  end loop;
  -- exams: by j%4 paper, same time, per Group, per Group with auto release; every 7th archived; the last one ahead (same time, not open yet)
  for j in 1..p_ex loop
   ex:=md5(k||'x'||r||':'||j)::uuid;
   ref:=case when j<p_ex then b-span+(j-0.5)*span/p_ex else b+interval '3 days' end;
   kind_:=case when j=p_ex then 'same' when j%4=0 then 'paper' when j%4=1 then 'same' when j%4=2 then 'group' else 'auto' end;
   if kind_='paper' then
    insert into private.exams(id,family_id,course_id,offering_id,kind,title,status,published_at,max_marks,held_on,covers_all_chapters,created_by)
     values(ex,ex,crs,off,'paper','Exam '||r||'-'||j,case when j%7=6 then 'archived' else 'published' end,ref-interval '7 days',40,(ref at time zone 'Africa/Cairo')::date,j%2=0,ow);
    insert into private.exam_results(exam_id,user_id,paper_mark,absent,status,score,max_score,released_at,released_by)
     select ex,e.user_id,case when h%20=0 then null else (h%81)/2.0 end,h%20=0,'corrected',case when h%20=0 then null else (h%81)/2.0 end,40,case when j%8<>0 then ref+interval '1 day' end,case when j%8<>0 then ow end
     from public.enrollments e cross join lateral (select abs(hashtext(e.user_id::text||'x'||j))%1000 h) x where e.offering_id=off and h%10<>9;
   else
    insert into private.exams(id,family_id,course_id,offering_id,kind,title,status,published_at,timing,starting_from,opens_at,closes_at,time_limit_minutes,tries_mode,auto_release,covers_all_chapters,created_by)
     values(ex,ex,crs,off,'online','Exam '||r||'-'||j,case when j%7=6 then 'archived' else 'published' end,ref-interval '7 days',case when kind_='same' then 'same_time' else 'per_group' end,
      case when kind_<>'same' then (ref at time zone 'Africa/Cairo')::date-1 end,case when kind_='same' then ref-interval '2 hours' end,case when kind_='same' then ref end,60,'one_time',kind_='auto',j%2=0,ow);
    if kind_<>'same' then
     insert into private.exam_group_windows(exam_id,group_id,source,custom_opens_at,custom_closes_at,updated_by)
      select ex,g.id,'custom',ref-interval '2 hours'-(i-1)*interval '1 hour',ref-(i-1)*interval '1 hour',ow from generate_series(1,p_groups) i join public.study_groups g on g.id=md5(k||'g'||r||':'||i)::uuid;
    end if;
    if ref<b then
     insert into private.exam_attempts(id,exam_id,user_id,number,window_group_id,started_at,deadline_at,submitted_at,status)
      select md5(k||'xa'||r||':'||j||':'||e.user_id)::uuid,ex,e.user_id,1,gm.group_id,ref-interval '100 minutes',ref-interval '40 minutes',ref-interval '50 minutes','submitted'
      from public.enrollments e cross join lateral (select abs(hashtext(e.user_id::text||'x'||j))%1000 h) x
      left join lateral (select m.group_id from public.group_memberships m where kind_<>'same' and m.offering_id=off and m.user_id=e.user_id and m.starts_at<=ref and (m.ends_at is null or m.ends_at>ref) order by m.starts_at desc limit 1) gm on true
      where e.offering_id=off and h%100<85;
     insert into private.exam_results(exam_id,user_id,final_attempt_id,status,score,max_score,released_at,released_by)
      select ex,a.user_id,a.id,case when h%13=0 then 'waiting' else 'corrected' end,case when h%13=0 then null else h%21 end,20,
       case when kind_<>'auto' and h%13<>0 and ref+interval '1 day'<b then ref+interval '1 day' end,case when kind_<>'auto' and h%13<>0 and ref+interval '1 day'<b then ow end
      from private.exam_attempts a cross join lateral (select abs(hashtext(a.user_id::text||'r'||j))%1000 h) x where a.exam_id=ex;
    end if;
   end if;
   if not (j%2=0) then insert into private.exam_chapters(exam_id,module_id) values(ex,m1); end if;
  end loop;
 end loop;
 set local session_replication_role=origin;
end $$;
select pg_temp.school('S',2,3,8,14,9,6,120);
select pg_temp.school('S2',1,2,5,6,6,4,60);
select pg_temp.school('S3',2,2,2,4,3,2,60);
insert into private.enrollment_periods(enrollment_id,starts_at,ends_at)
 select e.id,coalesce(e.enrolled_at,'-infinity'),case when e.status='suspended' then now()+interval '100 years' end from public.enrollments e
 where not exists(select 1 from private.enrollment_periods p where p.enrollment_id=e.id);

-- People in the states the rules care about, in space S; a suspended space; a student of two spaces.
create function pg_temp.org(tag text) returns uuid language sql immutable as $$select md5('rp2c:'||tag||':org')::uuid$$;
select pg_temp.person(x) from unnest(array['x_mem_suspended','x_mem_invited','x_st_expired','x_st_suspended','x_st_two','x_revoked','x_ss_owner','x_ss_student']) x;
select pg_temp.person('x_prof_suspended','suspended');
update private.external_identities set tokens_valid_after=now()+interval '1 day' where profile_id=pg_temp.u('x_revoked');
insert into public.organization_memberships(organization_id,user_id,role,status,joined_at)
 select pg_temp.org('S'),pg_temp.u(l),r,s,now() from (values('x_mem_suspended','admin','suspended'),('x_mem_invited','teacher','invited'),
  ('x_prof_suspended','teacher','active'),('x_revoked','owner','active')) v(l,r,s);
insert into public.organizations(id,name,slug,status) values(pg_temp.org('SS'),'Speed 3 suspended space','speed3-suspended','active');
insert into public.organization_memberships(organization_id,user_id,role,status,joined_at) values(pg_temp.org('SS'),pg_temp.u('x_ss_owner'),'owner','active',now());
insert into public.courses(id,organization_id,title,slug,status) values(pg_temp.k('SSc'),pg_temp.org('SS'),'Suspended space course','speed3-ss','published'),
 (pg_temp.k('Sdraft'),pg_temp.org('S'),'Draft course of S','speed3-draft','draft');
insert into public.course_offerings(id,course_id,name,status) values(pg_temp.k('SSo'),pg_temp.k('SSc'),'Run','active'),(pg_temp.k('Sdrafto'),pg_temp.k('Sdraft'),'Run','active');
insert into public.enrollments(offering_id,user_id,status,enrolled_at,expires_at)
 select o,pg_temp.u(l),s,now()-interval '30 days',e from (values
  (md5('rp2c:S:o1')::uuid,'x_st_expired','active',now()-interval '1 day'),(md5('rp2c:S:o1')::uuid,'x_st_suspended','suspended',null),
  (md5('rp2c:S:o1')::uuid,'x_st_two','active',null),(md5('rp2c:S2:o1')::uuid,'x_st_two','active',null),
  (pg_temp.k('Sdrafto'),'x_st_two','active',null),(pg_temp.k('SSo'),'x_ss_student','active',null)) v(o,l,s,e);
-- Academic structure and website rows in every space: an active and an archived program, each with an active and an archived stage.
do $$ declare org uuid; z text; p text; s text; w uuid; a uuid; c uuid; begin
 for org,z in select o.id,o.slug from public.organizations o where o.id in (pg_temp.org('S'),pg_temp.org('S2'),pg_temp.org('S3'),pg_temp.org('SS'),pg_temp.k('DEMO')) loop
  foreach p in array array['active','archived'] loop
   insert into public.academic_programs(id,organization_id,slug,label,status) values(md5(z||p)::uuid,org,'speed3-'||p,'Program',p);
   foreach s in array array['active','archived'] loop
    insert into public.academic_stages(id,organization_id,program_id,slug,label,status) values(md5(z||p||s)::uuid,org,md5(z||p)::uuid,'speed3-'||s,'Stage',s);
   end loop;
  end loop;
  foreach s in array array['active','archived'] loop
   insert into public.academic_subjects(organization_id,slug,label,status) values(org,'speed3-'||s,'Speed 3 '||s,s);
  end loop;
  for c in select id from public.courses where organization_id=org loop
   insert into public.course_stage_assignments(course_id,stage_id,organization_id) values(c,md5(z||'activeactive')::uuid,org),(c,md5(z||'activearchived')::uuid,org),(c,md5(z||'archivedactive')::uuid,org)
    on conflict do nothing;
  end loop;
  w:=md5(z||'web')::uuid; a:=md5(z||'asset')::uuid;
  delete from public.website_stage_selections where organization_id=org; delete from public.website_catalog_entries where organization_id=org;
  if not exists(select 1 from public.organization_websites where organization_id=org) then
   insert into public.organization_websites(id,organization_id,slug,draft_config) values(w,org,'speed3-'||z,
    '{"displayName":"Site","heroTitle":"Title","heroSubtitle":"","about":"","ctaLabel":"Go","locale":"en","theme":"green","accent":"green","ctaTarget":"sign-in","sections":["hero"]}');
  end if;
  select id into w from public.organization_websites where organization_id=org;
  insert into public.organization_website_domains(organization_id,website_id,hostname,challenge,challenge_expires_at) values(org,w,z||'.speed3-example.com',repeat('a',64),now()+interval '1 day');
  insert into public.public_website_assets(id,organization_id,website_id,kind,status,object_path) values(a,org,w,'logo','pending',w||'/'||a||'.image');
  insert into public.website_catalog_entries(website_id,organization_id,course_id,title,summary) select w,org,id,'Course','' from public.courses where organization_id=org order by id limit 1;
  insert into public.website_stage_selections(website_id,organization_id,stage_id) values(w,org,md5(z||'activeactive')::uuid);
 end loop;
end $$;
update public.organizations set status='suspended' where id=pg_temp.org('SS');
-- Exams that stay open: an auto-release exam with an attempt still running, so its unreleased marks must stay hidden.
create temp table rs_open as select e.id from private.exams e where e.auto_release and e.offering_id=md5('rp2c:S:o1')::uuid
 and exists(select 1 from private.exam_results r where r.exam_id=e.id and r.status='corrected' and r.released_at is null) order by e.id limit 1;
set local session_replication_role=replica;
insert into private.exam_attempts(exam_id,user_id,number,started_at,deadline_at,status)
 select o.id,pg_temp.u('x_st_two'),1,now(),now()+interval '1 day','in_progress' from pg_temp.rs_open o;
set local session_replication_role=origin;
analyze;
select pg_temp.ok((select count(*)=1 from pg_temp.rs_open) and not private.exam_closed((select id from pg_temp.rs_open)),'one auto-release exam with unreleased marks is still open');
select pg_temp.ok(exists(select 1 from private.exam_results r join private.exams e on e.id=r.exam_id where r.status='corrected' and r.released_at is null and e.auto_release and private.exam_closed(e.id))
 and exists(select 1 from private.exam_results r join private.exams e on e.id=r.exam_id where r.status='corrected' and r.released_at is null and not e.auto_release),
 'the fixture also has unreleased marks of closed auto-release exams and of exams without auto release');

-- ---------------------------------------------------------------------------------------- 2. the nine tables, as each caller
create temp table rs_callers(label text primary key);
insert into rs_callers values('S_owner'),('S_admin'),('S_t1'),('S_t2'),('S_asst'),('S_asst2'),('S_cse'),('S_csa'),('S_student'),('S2_owner'),('S2_t1'),('S2_student'),('S3_owner'),('S3_t2'),
 ('demo_owner'),('padmin'),('nospace'),('none'),('x_mem_suspended'),('x_mem_invited'),('x_prof_suspended'),('x_st_expired'),('x_st_suspended'),('x_st_two'),('x_revoked'),('x_ss_owner'),('x_ss_student');
grant select on rs_callers to authenticated;
create temp table sp_old(tbl text primary key, expr text not null);
insert into sp_old values
 ('academic_programs',$q$private.can_view_academic_organization(organization_id) and (status='active' or private.is_org_member(organization_id))$q$),
 ('academic_subjects',$q$private.can_view_academic_organization(organization_id) and (status='active' or private.is_org_member(organization_id))$q$),
 ('academic_stages',$q$private.can_view_academic_stage(id)$q$),
 ('course_stage_assignments',$q$private.can_view_course(course_id) and private.can_view_academic_stage(stage_id)$q$),
 ('organization_website_domains',$q$private.is_org_member(organization_id)$q$),
 ('organization_websites',$q$private.is_org_member(organization_id)$q$),
 ('public_website_assets',$q$private.is_org_member(organization_id)$q$),
 ('website_catalog_entries',$q$private.is_org_member(organization_id)$q$),
 ('website_stage_selections',$q$private.is_org_member(organization_id)$q$);
create temp table rs_seen(caller text, tbl text, new_rows text[], old_rows text[]);
do $$ declare c text; t record; n text[]; o text[]; begin
 for c in select label from pg_temp.rs_callers order by label loop
  perform set_config('request.jwt.claims',pg_temp.claims(c),true);
  for t in select * from pg_temp.sp_old loop
   execute 'set local role authenticated';
   execute format('select coalesce(array(select x::text from public.%I x order by 1),''{}'')',t.tbl) into n;
   execute 'reset role';
   execute format('select coalesce(array(select x::text from public.%I x where %s order by 1),''{}'')',t.tbl,t.expr) into o;
   insert into pg_temp.rs_seen values(c,t.tbl,n,o);
  end loop;
 end loop;
end $$;
select pg_temp.ok((select count(*)=27*9 from rs_seen) and not exists(select 1 from rs_seen where new_rows is distinct from old_rows),
 'every caller reads exactly the rows of the old policies: '||coalesce((select string_agg(caller||'/'||tbl,', ') from rs_seen where new_rows is distinct from old_rows),'no difference'));
-- Not empty against empty: who reads something, who reads nothing.
select pg_temp.ok((select bool_and(cardinality(new_rows)>0) from rs_seen where caller in ('S_owner','S_t1','S_asst','x_st_two') and tbl like 'academic%')
 and (select bool_and(cardinality(new_rows)>0) from rs_seen where caller in ('S_owner','S_admin','S_t1') and tbl not like 'academic%'),'staff and an enrolled student read rows');
select pg_temp.ok((select bool_and(cardinality(new_rows)=0) from rs_seen where caller in ('none','nospace','padmin','x_mem_suspended','x_mem_invited','x_prof_suspended','x_st_expired','x_st_suspended','x_revoked','x_ss_owner','x_ss_student')),
 'refused callers read nothing');
select pg_temp.ok((select bool_and(case when tbl like 'academic%' then cardinality(new_rows)>0 else cardinality(new_rows)=0 end) from rs_seen
 where caller='S_student' and (tbl like 'academic%' or tbl like '%website%')),'a student reads the academic structure and no website row');
select pg_temp.ok((select cardinality(s.new_rows)<cardinality(o.new_rows) from rs_seen s join rs_seen o using(tbl) where s.caller='S_student' and o.caller='S_owner' and tbl='academic_stages'),
 'a student reads fewer stages than the owner (no archived ones)');
set local role anon;
do $$ declare t text; caught text; begin
 foreach t in array array['academic_programs','academic_subjects','academic_stages','course_stage_assignments','organization_website_domains','organization_websites','public_website_assets','website_catalog_entries','website_stage_selections'] loop
  caught:=null; begin execute format('select 1 from public.%I limit 1',t); exception when others then caught:=sqlstate; end;
  if caught is distinct from '42501' then raise exception 'FAILED anonymous read of % gave %',t,caught; end if;
 end loop;
end $$;
reset role;
select pg_temp.ok(true,'anonymous reads none of the nine tables (42501)');

-- ---------------------------------------------------------------------------------------- 3. the exam facts
CREATE OR REPLACE FUNCTION private.report_exams_before(p_offerings uuid[], p_lo timestamp with time zone, p_hi timestamp with time zone, p_groups uuid[], p_user uuid, p_active_only boolean)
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
     when r.status='corrected' and r.score is not null and (r.released_at is not null or private.exam_released(r.rid)) then 'marked'
     else 'waiting' end state
   from one o join ex x on x.id=o.exam_id left join res r on r.exam_id=o.exam_id and r.user_id=o.user_id)
 select 'exam'::text,s.offering_id,s.gid,s.user_id,s.exam_id,s.title,s.ref,s.state,case when s.state='marked' then s.score end,case when s.state='marked' then s.max_score end,s.kind,null::uuid
 from st s
 where (p_groups is null or s.gid=any(p_groups))
  -- A8-05: Absent counts only inside an active period (a mark made earlier of a result that exists stays, as it was).
  and (s.state<>'absent' or exists(select 1 from public.enrollments e where e.offering_id=s.offering_id and e.user_id=s.user_id and exists(select 1 from private.enrollment_periods ep where ep.enrollment_id=e.id and ep.starts_at<=s.ref and s.ref<coalesce(ep.ends_at,e.expires_at,'infinity'::timestamptz))))
 ) x(kind,offering_id,group_id,user_id,item_id,title,ref_at,state,score,maxv,detail,lesson_id);
end $function$;
revoke all on function private.report_exams_before(uuid[],timestamptz,timestamptz,uuid[],uuid,boolean) from public;
create temp table rs_rng as select m,(private.report_bounds(m)).lo lo,(private.report_bounds(m)).hi hi from (values(null::text),('all'),
 (to_char(now() at time zone 'Africa/Cairo','YYYY-MM')),(to_char((now()-interval '35 days') at time zone 'Africa/Cairo','YYYY-MM'))) v(m);
create temp table rs_off as select o.id from public.course_offerings o;
create function pg_temp.h(q text) returns text language plpgsql as $$declare r text; begin execute 'select md5(coalesce(string_agg(x::text,''|'' order by x::text),'''')) from ('||q||') x' into r; return r; end$$;
create function pg_temp.same(k text,args text) returns void language plpgsql as $$begin
 perform pg_temp.cnt(k);
 if pg_temp.h('select * from private.report_exams_before('||args||')') is distinct from pg_temp.h('select * from private.report_exams('||args||')') then insert into pg_temp.rs_diff values(k,'',args,null,null); end if; end$$;
do $$ declare o uuid; r record; a text; g uuid; e record; begin
 for o in select id from pg_temp.rs_off loop for r in select * from pg_temp.rs_rng loop
  a:=format('array[%L]::uuid[],%L::timestamptz,%L::timestamptz',o,r.lo,r.hi);
  perform pg_temp.same('run',a||',null,null,false');
  perform pg_temp.same('active students',a||',null,null,true');
  perform pg_temp.same('all Groups',a||format(',array(select id from public.study_groups where offering_id=%L),null,false',o));
  for g in select id from public.study_groups where offering_id=o loop perform pg_temp.same('one Group',a||format(',array[%L]::uuid[],null,false',g)); end loop;
  for e in select user_id from public.enrollments where offering_id=o order by user_id limit 30 loop perform pg_temp.same('one student',a||format(',null,%L,false',e.user_id)); end loop;
 end loop; end loop;
end $$;
select pg_temp.nodiff('report_exams returns the old rows for every run, range, Group, student and "active only"');
select pg_temp.ok((select count(distinct state)=4 from private.report_exams(array(select id from pg_temp.rs_off),'-infinity','infinity',null,null,false)),'the rows cover marked, waiting, absent and pending');
select pg_temp.ok((select bool_and(state<>'marked') from private.report_exams(array(select id from pg_temp.rs_off),'-infinity','infinity',null,null,false) f
  where f.item_id=(select id from pg_temp.rs_open) and exists(select 1 from private.exam_results r where r.exam_id=f.item_id and r.user_id=f.user_id and r.released_at is null)),
 'no unreleased mark of the still-open exam is shown');

-- ---------------------------------------------------------------------------------------- 4. Course Results, as each caller
-- The old Course Results: the same function over the old exam facts.
do $$ declare d text; begin
 d:=pg_get_functiondef('private.report_course(uuid,text)'::regprocedure);
 d:=replace(replace(d,'private.report_course(','private.report_course_before('),'private.report_exams(','private.report_exams_before(');
 if d !~ 'report_exams_before' then raise exception 'FAILED report_course no longer calls report_exams'; end if;
 execute d;
end $$;
grant execute on function private.report_course_before(uuid,text) to authenticated;
create temp table rs_crs as select id from public.courses;
grant select on rs_crs,rs_rng to authenticated;
create function pg_temp.try(q text) returns jsonb language plpgsql as $$declare r jsonb; begin execute q into r; return r; exception when others then return jsonb_build_object('error',sqlstate); end$$;
do $$ declare c text; k uuid; r record; o jsonb; n jsonb; begin
 for c in select label from pg_temp.rs_callers order by label loop
  perform set_config('request.jwt.claims',pg_temp.claims(c),true);
  execute 'set local role authenticated';
  for k in select id from pg_temp.rs_crs loop for r in select * from pg_temp.rs_rng loop
   o:=pg_temp.try(format('select private.report_course_before(%L,%L)',k,r.m)); n:=pg_temp.try(format('select private.report_course(%L,%L)',k,r.m));
   perform pg_temp.cnt(case when n ? 'error' then 'results refused' else 'results answered' end);
   if o is distinct from n then insert into pg_temp.rs_diff values('report_course',c,k||' '||coalesce(r.m,'4w'),o::text,n::text); end if;
  end loop; end loop;
  execute 'reset role';
 end loop;
end $$;
select pg_temp.nodiff('Course Results are the same for every caller, course and range, answered or refused');
select pg_temp.ok((select n>0 from pg_temp.rs_count where kind='results answered') and (select n>0 from pg_temp.rs_count where kind='results refused'),'some reads were answered and some refused');

select jsonb_build_object('passed',(select count(*) from pg_temp.rs_results),'compared',(select jsonb_object_agg(kind,n) from pg_temp.rs_count),
 'rowsReadByCallers',(select sum(cardinality(new_rows)) from pg_temp.rs_seen)) as rls_speed_academics_tests;
rollback;
