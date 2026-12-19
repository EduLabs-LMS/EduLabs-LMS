-- Disposable local PostgreSQL only; everything rolls back; synthetic people only. Covers migration 20261230120000_teacher_pages_speed.sql (run with every earlier
-- migration applied): public.current_viewer(), public.group_recent_sessions(uuid[]) and the offerings / metrics actions of private.student_administration, which now ask
-- private.my_supported_offerings() once instead of private.can_support_offering() for every run. Each is compared with what the app asked before, for the seed's teacher,
-- assistant, students and owners and a person with nothing, with a Supabase-style and a Firebase sign-in (the subject is not a UUID). The previous student_administration
-- is rebuilt from the new one by putting the two replaced lines back, so both run in the same database.
begin;
create temp table tps_results(name text primary key);
grant select,insert on tps_results to authenticated,anon;
create function pg_temp.ok(v boolean,label text) returns void language plpgsql as $$begin
 if v is distinct from true then raise exception 'FAILED %',label; end if;
 insert into pg_temp.tps_results values(label);end$$;
create function pg_temp.claim(u uuid) returns void language sql as $$select set_config('request.jwt.claims',jsonb_build_object('iss','https://gmvouqgjbtbkbhrdruzu.supabase.co/auth/v1','aud','authenticated','role','authenticated','sub',u::text)::text,true)::void$$;
create function pg_temp.fbclaim(u uuid) returns void language sql as $$select set_config('request.jwt.claims',jsonb_build_object('iss','https://securetoken.google.com/diagonproduction','aud','diagonproduction','role','authenticated','email_verified',true,'auth_time',floor(extract(epoch from now()))::bigint,'sub','tps-firebase-'||u::text)::text,true)::void$$;
create function pg_temp.sign(who uuid,fb boolean) returns void language plpgsql as $$begin
 if fb then perform pg_temp.fbclaim(who); else perform pg_temp.claim(who); end if;end$$;
create function pg_temp.u(n integer) returns uuid language sql as $$select ('10000000-0000-0000-0000-'||lpad(n::text,12,'0'))::uuid$$;
create function pg_temp.g(n integer) returns uuid language sql as $$select ('a1000000-0000-0000-0000-'||lpad(n::text,12,'0'))::uuid$$;
-- One call as the signed-in user: the JSON it returned, or ERR plus the SQLSTATE of the refusal.
create function pg_temp.call(stmt text,who uuid,fb boolean default false) returns text language plpgsql as $$declare r jsonb;begin
 perform pg_temp.sign(who,fb);
 begin execute stmt into r; return r::text; exception when others then return 'ERR '||sqlstate; end;end$$;
create function pg_temp.acall(fn text,who uuid,action text,data jsonb,fb boolean default false) returns text language plpgsql as $$declare r jsonb;begin
 perform pg_temp.sign(who,fb);
 begin execute format('select %s($1,null::uuid,null::uuid,null::bigint,null::uuid,$2)',fn) into r using action,data; return r::text;
 exception when others then return 'ERR '||sqlstate; end;end$$;

-- ---------------------------------------------------------------- the previous student_administration, rebuilt from the new one
do $$declare d text:=pg_get_functiondef('private.student_administration(text,uuid,uuid,bigint,uuid,jsonb)'::regprocedure);
 new_ text:='with sup as materialized (select private.my_supported_offerings() as id)';
 old_ text:='with sup as materialized (select o2.id from public.course_offerings o2 join public.courses c2 on c2.id=o2.course_id where c2.organization_id in (select m.organization_id from public.organization_memberships m where m.user_id=u and m.status=''active'') and private.can_support_offering(o2.id))';
begin
 if (length(d)-length(replace(d,new_,'')))/length(new_)<>2 then raise exception 'the new student_administration does not hold the new line twice'; end if;
 if position('private.can_support_offering(o2.id)' in d)>0 then raise exception 'the new student_administration still asks can_support_offering for every run'; end if;
 d:=replace(replace(d,new_,old_),'FUNCTION private.student_administration(','FUNCTION private.student_administration_before(');
 execute d;
 execute 'grant execute on function private.student_administration_before(text,uuid,uuid,bigint,uuid,jsonb) to authenticated';
end$$;
select pg_temp.ok((select pg_get_functiondef('private.student_administration_before(text,uuid,uuid,bigint,uuid,jsonb)'::regprocedure) like '%private.can_support_offering(o2.id)%'),'the previous student_administration is installed beside the new one');

-- ---------------------------------------------------------------- fixtures: the seed's people, four groups, and four extra spaces owned by person 1
insert into auth.users(id,aud,role,email,encrypted_password,banned_until,raw_app_meta_data,raw_user_meta_data,created_at,updated_at)
 values(pg_temp.u(225),'authenticated','authenticated','tps-nobody@example.invalid','','infinity','{"provider":"email"}'::jsonb,'{"display_name":"TPS nobody"}'::jsonb,now(),now());
insert into public.enrollments(offering_id,user_id,status,enrolled_at) values
 ('60000000-0000-0000-0000-000000000001',pg_temp.u(4),'active',now()-interval '90 days'),
 ('60000000-0000-0000-0000-000000000001',pg_temp.u(6),'active',now()-interval '90 days'),
 ('60000000-0000-0000-0000-000000000002',pg_temp.u(2),'active',now()-interval '90 days'),
 ('60000000-0000-0000-0000-000000000002',pg_temp.u(5),'active',now()-interval '90 days') on conflict(offering_id,user_id) do nothing;
insert into public.study_groups(id,offering_id,name,mode,location,created_by) values
 (pg_temp.g(1),'60000000-0000-0000-0000-000000000001','TPS A','center','Room 1',pg_temp.u(2)),
 (pg_temp.g(2),'60000000-0000-0000-0000-000000000001','TPS B','center','Room 2',pg_temp.u(2)),
 (pg_temp.g(3),'60000000-0000-0000-0000-000000000002','TPS C','center','Room 3',pg_temp.u(2)),
 (pg_temp.g(4),'60000000-0000-0000-0000-000000000003','TPS X','center','Room 4',pg_temp.u(3));
insert into public.group_staff(group_id,user_id) values(pg_temp.g(1),pg_temp.u(4));
insert into public.group_memberships(group_id,offering_id,user_id,enrollment_id,starts_at,ends_at,created_by)
select v.g,e.offering_id,e.user_id,e.id,now()-interval '60 days',v.ends,pg_temp.u(2)
from (values (pg_temp.g(1),pg_temp.u(5),null::timestamptz),(pg_temp.g(3),pg_temp.u(5),null),(pg_temp.g(2),pg_temp.u(4),null),(pg_temp.g(3),pg_temp.u(6),null),(pg_temp.g(3),pg_temp.u(2),null),(pg_temp.g(4),pg_temp.u(7),null)) v(g,who,ends)
join public.study_groups sg on sg.id=v.g join public.enrollments e on e.offering_id=sg.offering_id and e.user_id=v.who;
-- Past (finalized and draft) and coming sessions in every group, one cancelled.
insert into public.group_sessions(group_id,title,starts_at,ends_at,original_starts_at,original_ends_at,mode,cancelled,attendance_state,created_by,updated_by)
select sg.id,'Lesson '||v.k,v.t,v.t+interval '1 hour',v.t,v.t+interval '1 hour','center',v.c,v.st,pg_temp.u(2),pg_temp.u(2)
from public.study_groups sg cross join (values (1,now()-interval '20 days','finalized',false),(2,now()-interval '3 days','draft',false),(3,now()-interval '2 days','draft',true),(4,now()+interval '2 days','draft',false),(5,now()+interval '9 days','draft',false)) v(k,t,st,c)
where sg.id in (pg_temp.g(1),pg_temp.g(2),pg_temp.g(3),pg_temp.g(4));
insert into public.group_schedules(group_id,weekday,local_time,duration_minutes) values(pg_temp.g(1),3,'17:00',90);
-- Four extra spaces owned by person 1: a course, a run with five enrolled learners and a waiting join request, and two Groups each. Nobody else belongs to them.
insert into auth.users(id,aud,role,email,encrypted_password,banned_until,raw_app_meta_data,raw_user_meta_data,created_at,updated_at)
 select ('b0000000-0000-0000-0000-'||lpad(n::text,12,'0'))::uuid,'authenticated','authenticated','tps-bulk-'||n||'@example.invalid','','infinity','{"provider":"email"}'::jsonb,jsonb_build_object('display_name','TPS bulk '||n),now(),now() from generate_series(1,6) n;
insert into public.organizations(id,name,slug,created_by) select ('c0000000-0000-0000-0000-'||lpad(n::text,12,'0'))::uuid,'TPS space '||n,'tps-space-'||n,pg_temp.u(1) from generate_series(1,4) n;
insert into public.organization_memberships(organization_id,user_id,role,status,joined_at) select ('c0000000-0000-0000-0000-'||lpad(n::text,12,'0'))::uuid,pg_temp.u(1),'owner','active',now() from generate_series(1,4) n on conflict(organization_id,user_id) do nothing;
insert into public.courses(id,organization_id,title,slug,status,created_by) select ('d0000000-0000-0000-0000-'||lpad(n::text,12,'0'))::uuid,('c0000000-0000-0000-0000-'||lpad(n::text,12,'0'))::uuid,'TPS course '||n,'tps-course-'||n,'published',pg_temp.u(1) from generate_series(1,4) n;
insert into public.course_offerings(id,course_id,name,delivery_mode,status,capacity) select ('f0000000-0000-0000-0000-'||lpad(n::text,12,'0'))::uuid,('d0000000-0000-0000-0000-'||lpad(n::text,12,'0'))::uuid,'TPS offering '||n,'blended','active',100 from generate_series(1,4) n;
insert into public.enrollments(offering_id,user_id,status,enrolled_at) select ('f0000000-0000-0000-0000-'||lpad(o::text,12,'0'))::uuid,('b0000000-0000-0000-0000-'||lpad(n::text,12,'0'))::uuid,'active',now()-interval '300 days' from generate_series(1,4) o cross join generate_series(1,5) n;
insert into public.enrollment_requests(offering_id,user_id) select ('f0000000-0000-0000-0000-'||lpad(o::text,12,'0'))::uuid,('b0000000-0000-0000-0000-'||lpad(6::text,12,'0'))::uuid from generate_series(1,4) o;
insert into public.study_groups(id,offering_id,name,mode,location,created_by)
 select ('a2000000-0000-0000-0000-'||lpad((o*10+k)::text,12,'0'))::uuid,('f0000000-0000-0000-0000-'||lpad(o::text,12,'0'))::uuid,'TPS bulk '||o||'-'||k,'center','Room',pg_temp.u(1) from generate_series(1,4) o cross join generate_series(1,2) k;
-- Every person also has a Firebase identity, stored as the onboarding function would have (as the database owner).
insert into private.external_identities(profile_id,provider,issuer,subject,verified_at)
select p.id,'firebase','https://securetoken.google.com/diagonproduction','tps-firebase-'||p.id::text,now()
from public.profiles p where p.id in (pg_temp.u(1),pg_temp.u(2),pg_temp.u(3),pg_temp.u(4),pg_temp.u(5),pg_temp.u(6),pg_temp.u(7),pg_temp.u(225));
create temp table tps_people(n integer primary key,who uuid);
grant all on tps_people to authenticated;
insert into tps_people values(1,pg_temp.u(1)),(2,pg_temp.u(2)),(3,pg_temp.u(3)),(4,pg_temp.u(4)),(5,pg_temp.u(5)),(6,pg_temp.u(6)),(7,pg_temp.u(7)),(8,pg_temp.u(225));
-- A person whose profile is suspended, and a Firebase subject nobody onboarded.
insert into auth.users(id,aud,role,email,encrypted_password,banned_until,raw_app_meta_data,raw_user_meta_data,created_at,updated_at)
 values(pg_temp.u(226),'authenticated','authenticated','tps-suspended@example.invalid','','infinity','{"provider":"email"}'::jsonb,'{"display_name":"TPS suspended"}'::jsonb,now(),now());
update public.profiles set status='suspended' where id=pg_temp.u(226);
select pg_temp.ok((select count(*) from public.study_groups where name like 'TPS %')=12 and (select count(*) from public.course_offerings where name like 'TPS offering %')=4,'the fixture has 12 groups across the seed spaces and 4 extra spaces');
analyze public.study_groups; analyze public.group_memberships; analyze public.group_sessions; analyze public.course_offerings; analyze public.enrollments; analyze public.organization_memberships;

select set_config('tps.owner_offerings',(select count(*) from public.course_offerings o join public.courses c on c.id=o.course_id where c.organization_id in (select organization_id from public.organization_memberships where user_id=pg_temp.u(1) and status='active' and role in ('owner','admin')))::text,true);
set local role authenticated;

-- ---------------------------------------------------------------- current_viewer: the same person and profile the two-step lookup found
do $$declare p record;fb boolean;a text;b text;n integer:=0;bad integer:=0;begin
 foreach fb in array array[false,true] loop
  for p in select * from tps_people order by n loop
   -- the old two steps: the id the database resolves, then that profile's own row
   perform pg_temp.sign(p.who,fb);
   a:=(select jsonb_build_object('id',x.id,'display_name',x.display_name,'status',x.status)::text from public.profiles x where x.id=public.current_profile_id());
   b:=pg_temp.call('select public.current_viewer()',p.who,fb); n:=n+1;
   if a is distinct from b then bad:=bad+1; raise warning 'VIEWER DIFFERENT person % firebase %: old % new %',p.n,fb,a,b; end if;
  end loop;
 end loop;
 perform set_config('tps.vcases',n::text,true);perform set_config('tps.vbad',bad::text,true);
end$$;
select pg_temp.ok(current_setting('tps.vbad')::int=0 and current_setting('tps.vcases')::int=16,'current_viewer: the id, name and status the two-step lookup found, for '||current_setting('tps.vcases')||' sign-ins (8 people, Supabase and Firebase)');
select pg_temp.ok(pg_temp.call('select public.current_viewer()',pg_temp.u(2))::jsonb->>'id'=pg_temp.u(2)::text and (pg_temp.call('select public.current_viewer()',pg_temp.u(2),true)::jsonb->>'id')=pg_temp.u(2)::text,'the teacher is the teacher with either sign-in');
select pg_temp.ok(pg_temp.call('select public.current_viewer()',pg_temp.u(226)) is null and (select public.current_profile_id()) is null,'a suspended profile gets no viewer, as it got no profile id');
select pg_temp.ok(pg_temp.call('select public.current_viewer()',pg_temp.u(226),true) is null,'... and nobody is let in by a Firebase subject that was never onboarded');
select set_config('request.jwt.claims',jsonb_build_object('iss','https://securetoken.google.com/diagonproduction','aud','diagonproduction','role','authenticated','email_verified',true,'auth_time',floor(extract(epoch from now()))::bigint,'sub','tps-never-onboarded')::text,true);
select pg_temp.ok((select public.current_viewer()) is null and (select public.current_profile_id()) is null,'a Firebase subject with no identity gets no viewer');
select pg_temp.ok((select public.current_viewer())::text is null,'... and the answer is a plain null');
select set_config('request.jwt.claims','',true);
select pg_temp.ok((select public.current_viewer()) is null,'no sign-in at all gets no viewer');

-- ---------------------------------------------------------------- group_recent_sessions: the single call, for each Group, in one call
-- Warm every Group once, so a session materialized by the first call is there for both.
select pg_temp.call(format('select public.group_view(%L,''sessions'',0,'''')',pg_temp.g(n)),pg_temp.u(2)) from generate_series(1,3) n;
create function pg_temp.single(who uuid,ids uuid[],fb boolean default false) returns jsonb language plpgsql as $$declare g uuid;out jsonb:='[]';r text;begin
 foreach g in array ids loop
  r:=pg_temp.call(format('select public.group_view(%L,''sessions'',0,'''')',g),who,fb);
  if r like 'ERR%' then return to_jsonb(r); end if;
  out:=out||jsonb_build_array(jsonb_build_object('groupId',g,'page',r::jsonb-'serverNow'));
 end loop;
 return out;end$$;
create function pg_temp.batch(who uuid,ids uuid[],fb boolean default false) returns jsonb language plpgsql as $$declare r text;begin
 r:=pg_temp.call(format('select public.group_recent_sessions(%L::uuid[])',ids::text),who,fb);
 if r like 'ERR%' then return to_jsonb(r); end if;
 return (select coalesce(jsonb_agg(jsonb_set(e,'{page}',(e->'page')-'serverNow') order by o),'[]') from jsonb_array_elements(r::jsonb) with ordinality t(e,o));end$$;
create temp table tps_sets(n integer primary key,ids uuid[]);
grant all on tps_sets to authenticated;
insert into tps_sets values(1,array[pg_temp.g(1)]),(2,array[pg_temp.g(1),pg_temp.g(3)]),(3,array[pg_temp.g(3),pg_temp.g(1),pg_temp.g(3)]),(4,array[pg_temp.g(2)]),(5,array[pg_temp.g(4)]),(6,array[pg_temp.g(1),pg_temp.g(4)]),(7,array[pg_temp.g(4),pg_temp.g(1)]),(8,array[]::uuid[]);
do $$declare p record;fb boolean;ids uuid[];n integer:=0;bad integer:=0;real integer:=0;errs integer:=0;a jsonb;b jsonb;begin
 foreach fb in array array[false,true] loop
  for p in select * from tps_people order by n loop
   for ids in select t.ids from tps_sets t order by t.n loop
    a:=pg_temp.single(p.who,ids,fb); b:=pg_temp.batch(p.who,ids,fb); n:=n+1;
    if a is distinct from b then bad:=bad+1; raise warning 'RECENT DIFFERENT person % firebase % ids %: single % batch %',p.n,fb,ids,a,b; end if;
    if jsonb_typeof(b)='string' then errs:=errs+1; elsif jsonb_array_length(b)>0 and (b->0->'page'->'rows') <> '[]'::jsonb then real:=real+1; end if;
   end loop;
  end loop;
 end loop;
 perform set_config('tps.rcases',n::text,true);perform set_config('tps.rbad',bad::text,true);perform set_config('tps.rreal',real::text,true);perform set_config('tps.rerrs',errs::text,true);
end$$;
select pg_temp.ok(current_setting('tps.rbad')::int=0 and current_setting('tps.rcases')::int=2*8*8 and current_setting('tps.rreal')::int>=20 and current_setting('tps.rerrs')::int>=20,'group_recent_sessions: one call answers exactly what the single calls answered in all '||current_setting('tps.rcases')||' cases ('||current_setting('tps.rreal')||' with sessions, '||current_setting('tps.rerrs')||' refused alike)');
select pg_temp.ok(pg_temp.batch(pg_temp.u(5),array[pg_temp.g(4)])='"ERR 42501"' and pg_temp.batch(pg_temp.u(5),array[pg_temp.g(1),pg_temp.g(4)])='"ERR 42501"' and pg_temp.batch(pg_temp.u(5),array[pg_temp.g(4),pg_temp.g(1)])='"ERR 42501"','a Group the caller may not see refuses the whole call, wherever it is in the list');
select pg_temp.ok(jsonb_array_length(pg_temp.batch(pg_temp.u(2),array[pg_temp.g(1),pg_temp.g(2),pg_temp.g(3)]))=3 and (pg_temp.batch(pg_temp.u(2),array[pg_temp.g(1),pg_temp.g(2),pg_temp.g(3)])->1->>'groupId')=pg_temp.g(2)::text,'one answer per Group, in the order asked');
select pg_temp.ok((select bool_or(s->>'attendance_state'='draft' and not (s->>'cancelled')::boolean and (s->>'ends_at')::timestamptz<now()) from jsonb_array_elements(pg_temp.batch(pg_temp.u(2),array[pg_temp.g(1)])->0->'page'->'rows') s),'it carries the finished draft class Home looks for, with the fields it reads');
select pg_temp.ok(pg_temp.call('select public.group_recent_sessions(null::uuid[])',pg_temp.u(2))='ERR 23514' and pg_temp.call('select public.group_recent_sessions(array[null::uuid])',pg_temp.u(2))='ERR 23514' and pg_temp.call(format('select public.group_recent_sessions(%L::uuid[])',(select array_agg(gen_random_uuid()) from generate_series(1,11))::text),pg_temp.u(2))='ERR 23514','a missing list, a missing id and more than 10 Groups are refused (a missing id would ask for the list of every Group)');
select pg_temp.ok(pg_temp.call('select public.group_recent_sessions(array[gen_random_uuid()])',pg_temp.u(2))='ERR 42501','a Group that does not exist is refused like one the caller may not see');
select pg_temp.ok(pg_temp.call(format('select public.group_recent_sessions(array[%L::uuid])',pg_temp.g(1)),pg_temp.u(226))='ERR 42501' and pg_temp.call(format('select public.group_recent_sessions(array[%L::uuid])',pg_temp.g(1)),pg_temp.u(2),true) is not null,'a suspended person is refused; a Firebase sign-in works');
select set_config('request.jwt.claims','',true);
do $$declare r text;begin begin perform public.group_recent_sessions(array[pg_temp.g(1)]); r:='no error'; exception when others then r:=sqlstate; end; perform set_config('tps.unsigned',r,true);end$$;
select pg_temp.ok(current_setting('tps.unsigned')='42501','with no sign-in the call is refused');

-- ---------------------------------------------------------------- student_administration: before and after, person by person, both sign-ins
do $$declare p record;fb boolean;a text;b text;n integer:=0;bad integer:=0;real integer:=0;org text;pg integer;begin
 foreach fb in array array[false,true] loop
  for p in select * from tps_people order by n loop
   foreach org in array array[null,'c0000000-0000-0000-0000-000000000001','c0000000-0000-0000-0000-000000000002','00000000-0000-0000-0000-00000000dead'] loop
    a:=pg_temp.acall('private.student_administration_before',p.who,'metrics',case when org is null then '{}'::jsonb else jsonb_build_object('organizationId',org) end,fb);
    b:=pg_temp.acall('private.student_administration',p.who,'metrics',case when org is null then '{}'::jsonb else jsonb_build_object('organizationId',org) end,fb); n:=n+1;
    if a is distinct from b then bad:=bad+1; raise warning 'ADMIN DIFFERENT person % metrics org %: before % after %',p.n,org,a,b; end if;
    if b not like 'ERR%' and b not like '%"totalStudents": 0%"activeGroupsCount": 0%' then real:=real+1; end if;
   end loop;
   for pg in 0..2 loop
    a:=pg_temp.acall('private.student_administration_before',p.who,'offerings',jsonb_build_object('page',pg),fb);
    b:=pg_temp.acall('private.student_administration',p.who,'offerings',jsonb_build_object('page',pg),fb); n:=n+1;
    if a is distinct from b then bad:=bad+1; raise warning 'ADMIN DIFFERENT person % offerings page %: before % after %',p.n,pg,a,b; end if;
    if b not like 'ERR%' and b not like '%"rows": []%' then real:=real+1; end if;
   end loop;
  end loop;
 end loop;
 perform set_config('tps.acases',n::text,true);perform set_config('tps.abad',bad::text,true);perform set_config('tps.areal',real::text,true);
end$$;
select pg_temp.ok(current_setting('tps.abad')::int=0 and current_setting('tps.acases')::int=2*8*7 and current_setting('tps.areal')::int>=20,'student_administration: before and after agree in all '||current_setting('tps.acases')||' cases ('||current_setting('tps.areal')||' with real data)');
create function pg_temp.a(who uuid,action text,data jsonb default '{}',fb boolean default false) returns jsonb language sql as $$select case when t like 'ERR%' then jsonb_build_object('err',t,'rows','[]'::jsonb) else t::jsonb end from (select pg_temp.acall('private.student_administration',who,action,data,fb) t) z$$;
select pg_temp.ok(least(25,current_setting('tps.owner_offerings')::int)=jsonb_array_length(pg_temp.a(pg_temp.u(1),'offerings')->'rows') and current_setting('tps.owner_offerings')::int>=4 and (pg_temp.a(pg_temp.u(5),'offerings')->'rows')='[]'::jsonb and jsonb_array_length(pg_temp.a(pg_temp.u(2),'offerings')->'rows')>=2,'offerings: all of the owner''s ('||current_setting('tps.owner_offerings')||'), none for a student, the teacher''s own');
select pg_temp.ok((select bool_and((pg_temp.a(pg_temp.u(1),'metrics',jsonb_build_object('organizationId','c0000000-0000-0000-0000-'||lpad(n::text,12,'0')))->>'totalStudents')::int=5 and (pg_temp.a(pg_temp.u(1),'metrics',jsonb_build_object('organizationId','c0000000-0000-0000-0000-'||lpad(n::text,12,'0')))->>'pendingWaitlistCount')::int=1 and (pg_temp.a(pg_temp.u(1),'metrics',jsonb_build_object('organizationId','c0000000-0000-0000-0000-'||lpad(n::text,12,'0')))->>'activeGroupsCount')::int=2) from generate_series(1,4) n),'metrics of each extra space for its owner: 5 students, 1 waiting request, 2 active Groups (what the fixture holds)');
select pg_temp.ok((pg_temp.a(pg_temp.u(2),'metrics')->>'totalStudents')::int>=1 and (pg_temp.a(pg_temp.u(5),'metrics')->>'totalStudents')::int=0 and (pg_temp.a(pg_temp.u(5),'metrics')->>'activeGroupsCount')::int=0 and (pg_temp.a(pg_temp.u(2),'metrics')->>'activeGroupsCount')::int<=4,'metrics: the teacher counts their own, a student none, and nobody counts the extra spaces');
select pg_temp.ok(pg_temp.acall('private.student_administration',pg_temp.u(2),'metrics',jsonb_build_object('organizationId','c0000000-0000-0000-0000-000000000001'))='ERR 42501','the metrics of a space the caller does not belong to are still refused');
select pg_temp.ok(pg_temp.a(pg_temp.u(2),'offerings','{"page":0}',true)=pg_temp.a(pg_temp.u(2),'offerings') and pg_temp.a(pg_temp.u(2),'metrics','{}',true)=pg_temp.a(pg_temp.u(2),'metrics'),'Firebase and Supabase sign-ins get the same offerings and metrics');

-- ---------------------------------------------------------------- the new functions' own shape and grants
reset role;
select pg_temp.ok((select p.prosecdef and p.proconfig=array['search_path=""'] and l.lanname='sql' and p.provolatile='s' from pg_proc p join pg_language l on l.oid=p.prolang where p.oid='private.current_viewer()'::regprocedure) and (select not p.prosecdef and p.proconfig=array['search_path=""'] and p.provolatile='s' from pg_proc p where p.oid='public.current_viewer()'::regprocedure),'current_viewer: a stable definer function behind a stable invoker wrapper, both with an empty search_path');
select pg_temp.ok((select p.prosecdef and p.proconfig=array['search_path=""'] and l.lanname='plpgsql' and p.provolatile='v' from pg_proc p join pg_language l on l.oid=p.prolang where p.oid='private.group_recent_sessions(uuid[])'::regprocedure) and (select not p.prosecdef and p.proconfig=array['search_path=""'] and p.provolatile='v' from pg_proc p where p.oid='public.group_recent_sessions(uuid[])'::regprocedure),'group_recent_sessions: a volatile definer function (it materializes dates, like the single call) behind an invoker wrapper, both with an empty search_path');
select pg_temp.ok(has_function_privilege('authenticated','public.current_viewer()','execute') and has_function_privilege('authenticated','private.current_viewer()','execute') and not has_function_privilege('anon','public.current_viewer()','execute') and not has_function_privilege('anon','private.current_viewer()','execute') and not has_function_privilege('public','public.current_viewer()','execute'),'current_viewer: signed-in users only');
select pg_temp.ok(has_function_privilege('authenticated','public.group_recent_sessions(uuid[])','execute') and has_function_privilege('authenticated','private.group_recent_sessions(uuid[])','execute') and not has_function_privilege('anon','public.group_recent_sessions(uuid[])','execute') and not has_function_privilege('anon','private.group_recent_sessions(uuid[])','execute') and not has_function_privilege('public','public.group_recent_sessions(uuid[])','execute'),'group_recent_sessions: signed-in users only');
select pg_temp.ok((select p.prosecdef and p.proconfig=array['search_path=""','lock_timeout=3s'] and l.lanname='plpgsql' from pg_proc p join pg_language l on l.oid=p.prolang where p.oid='private.student_administration(text,uuid,uuid,bigint,uuid,jsonb)'::regprocedure),'student_administration keeps its language, SECURITY DEFINER, empty search_path and the 3 s lock_timeout of track E (20261220120000)');
select pg_temp.ok(has_function_privilege('authenticated','private.student_administration(text,uuid,uuid,bigint,uuid,jsonb)','execute') and not has_function_privilege('anon','private.student_administration(text,uuid,uuid,bigint,uuid,jsonb)','execute'),'student_administration: execute is still granted to signed-in users only');
select pg_temp.ok((select bool_and(pg_get_functiondef(f::regprocedure) not like '%auth.uid()%') from unnest(array['private.current_viewer()','private.group_recent_sessions(uuid[])','private.student_administration(text,uuid,uuid,bigint,uuid,jsonb)']) f),'none of them calls auth.uid() (a Firebase subject is not a UUID)');
select pg_temp.ok((select count(*) from information_schema.table_privileges where table_schema='public' and grantee in ('anon','authenticated') and privilege_type='INSERT' and table_name in ('study_groups','group_sessions','group_memberships'))=0,'no table gained a direct write grant');
select jsonb_build_object('teacher_pages_speed_tests',(select count(*) from tps_results)) as tps_tests;
rollback;
