-- Plans and limits (migration 20261231180000): counting, hard caps, and who may read. Synthetic, rolled back.
begin;
create temp table pl_results(name text primary key);
grant select,insert on pl_results to authenticated,anon,service_role;
create function pg_temp.ok(value boolean,label text) returns void language plpgsql as $$ begin if value is distinct from true then raise exception 'FAILED %',label; end if;insert into pg_temp.pl_results values(label); end $$;
create function pg_temp.denied(statement text,code text,label text) returns void language plpgsql as $$ declare caught text;begin begin execute statement;exception when others then get stacked diagnostics caught=returned_sqlstate;end;if caught is distinct from code then raise exception 'FAILED % expected % got %',label,code,caught;end if;insert into pg_temp.pl_results values(label);end $$;
create function pg_temp.full(statement text,metric text,label text) returns void language plpgsql as $$ declare code text;info text;begin
 begin execute statement;exception when others then get stacked diagnostics code=returned_sqlstate,info=pg_exception_detail;end;
 if code is distinct from 'PT409' or info::jsonb->>'reason'<>'plan_limit' or info::jsonb->>'metric'<>metric then raise exception 'FAILED % got % %',label,code,info;end if;
 insert into pg_temp.pl_results values(label);end $$;
create function pg_temp.claim(n integer) returns void language sql as $$select set_config('request.jwt.claims',jsonb_build_object('iss','https://gmvouqgjbtbkbhrdruzu.supabase.co/auth/v1','aud','authenticated','role','authenticated','sub','10000000-0000-0000-0000-'||lpad(n::text,12,'0'))::text,true)::text::void$$;
select set_config('pl.org',gen_random_uuid()::text,true);
select set_config('pl.course',gen_random_uuid()::text,true);
select set_config('pl.run',gen_random_uuid()::text,true);
select set_config('pl.run2',gen_random_uuid()::text,true);
insert into public.organizations(id,name,slug,created_by) values(current_setting('pl.org')::uuid,'Plan space','plan-space-'||gen_random_uuid(),'10000000-0000-0000-0000-000000000001');
insert into public.organization_memberships(organization_id,user_id,role,status,joined_at) values(current_setting('pl.org')::uuid,'10000000-0000-0000-0000-000000000001','owner','active',now()),(current_setting('pl.org')::uuid,'10000000-0000-0000-0000-000000000002','teacher','active',now()),(current_setting('pl.org')::uuid,'10000000-0000-0000-0000-000000000004','assistant','active',now());
insert into public.courses(id,organization_id,title,slug,status,created_by) values(current_setting('pl.course')::uuid,current_setting('pl.org')::uuid,'Plan course','plan-course-'||gen_random_uuid(),'published','10000000-0000-0000-0000-000000000001');
insert into public.course_offerings(id,course_id,name,status) values(current_setting('pl.run')::uuid,current_setting('pl.course')::uuid,'Run A','active'),(current_setting('pl.run2')::uuid,current_setting('pl.course')::uuid,'Run B','active');

-- ===== Counting and the student cap =====
select pg_temp.ok(private.plan_used(current_setting('pl.org')::uuid,'active_students')=0 and private.plan_used(current_setting('pl.org')::uuid,'storage_bytes')=0 and private.plan_used(current_setting('pl.org')::uuid,'video_seconds')=0 and private.plan_used(current_setting('pl.org')::uuid,'live_class_seconds')=0,'an empty space uses nothing');
insert into public.enrollments(offering_id,user_id,status) values(current_setting('pl.run')::uuid,'10000000-0000-0000-0000-000000000005','active'),(current_setting('pl.run2')::uuid,'10000000-0000-0000-0000-000000000005','active'),(current_setting('pl.run')::uuid,'10000000-0000-0000-0000-000000000006','suspended'),(current_setting('pl.run')::uuid,'10000000-0000-0000-0000-000000000007','active');
insert into public.enrollments(offering_id,user_id,status,expires_at) values(current_setting('pl.run2')::uuid,'10000000-0000-0000-0000-000000000003','active',now()-interval '1 day');
select pg_temp.ok(private.plan_used(current_setting('pl.org')::uuid,'active_students')=2,'two students: one in two runs counts once; suspended and expired do not count');
-- no plan: no limit
set local role service_role;
select public.upsert_plan('pl-test','Test plan','{"active_students":{"limit":2,"hard":true},"storage_bytes":{"limit":1000,"hard":true},"video_seconds":{"limit":600,"hard":true},"live_class_seconds":{"limit":5400,"hard":true}}');
select public.set_organization_plan(current_setting('pl.org')::uuid,'pl-test');
reset role;
select pg_temp.full($s$update public.enrollments set status='active' where offering_id=current_setting('pl.run')::uuid and user_id='10000000-0000-0000-0000-000000000006'$s$,'active_students','the cap refuses reactivating one student too many');
select pg_temp.full($s$update public.enrollments set expires_at=null where offering_id=current_setting('pl.run2')::uuid and user_id='10000000-0000-0000-0000-000000000003'$s$,'active_students','and renewing an expired one');
select pg_temp.full($s$insert into public.enrollments(offering_id,user_id,status) values(current_setting('pl.run2')::uuid,'10000000-0000-0000-0000-000000000002','active')$s$,'active_students','and a new one');
insert into public.enrollments(offering_id,user_id,status) values(current_setting('pl.run2')::uuid,'10000000-0000-0000-0000-000000000007','active');
select pg_temp.ok(private.plan_used(current_setting('pl.org')::uuid,'active_students')=2,'a student already counted joins another run at the cap');
update public.enrollments set status='cancelled' where offering_id=current_setting('pl.run')::uuid and user_id='10000000-0000-0000-0000-000000000005';
update public.enrollments set status='cancelled' where offering_id=current_setting('pl.run2')::uuid and user_id='10000000-0000-0000-0000-000000000005';
update public.enrollments set status='active' where offering_id=current_setting('pl.run')::uuid and user_id='10000000-0000-0000-0000-000000000006';
select pg_temp.ok(private.plan_used(current_setting('pl.org')::uuid,'active_students')=2,'removing a student frees the place for another');
set local role service_role;
select public.set_organization_limit(current_setting('pl.org')::uuid,'active_students',3,true);
reset role;
insert into public.enrollments(offering_id,user_id,status) values(current_setting('pl.run2')::uuid,'10000000-0000-0000-0000-000000000002','active');
select pg_temp.ok(private.plan_used(current_setting('pl.org')::uuid,'active_students')=3,'an exception for one space raises its cap');
set local role service_role;
select public.set_organization_limit(current_setting('pl.org')::uuid,'active_students',1,false);
reset role;
update public.enrollments set status='active' where offering_id=current_setting('pl.run')::uuid and user_id='10000000-0000-0000-0000-000000000005';
select pg_temp.ok(private.plan_used(current_setting('pl.org')::uuid,'active_students')=4,'a soft limit refuses nothing');
set local role service_role;
select public.set_organization_limit(current_setting('pl.org')::uuid,'active_students',null,null);
reset role;
select pg_temp.ok(private.plan_used(current_setting('pl.org')::uuid,'active_students')=4,'a cap lowered below what is used removes nobody');
select pg_temp.full($s$insert into public.enrollments(offering_id,user_id,status) values(current_setting('pl.run')::uuid,'10000000-0000-0000-0000-000000000001','active')$s$,'active_students','but takes no more');

-- ===== Storage =====
select set_config('pl.a1',gen_random_uuid()::text,true);
select set_config('pl.a2',gen_random_uuid()::text,true);
create function pg_temp.asset(id uuid,size bigint) returns void language sql as $$
 insert into public.media_assets(id,organization_id,uploaded_by,kind,mime_type,original_filename,bucket,object_path,size_bytes,status)
 values(id,current_setting('pl.org')::uuid,'10000000-0000-0000-0000-000000000001','pdf','application/pdf','x.pdf','lms-course-media',current_setting('pl.org')||'/'||id||'/x.pdf',size,'pending')$$;
select pg_temp.asset(current_setting('pl.a1')::uuid,600);
select pg_temp.asset(current_setting('pl.a2')::uuid,null);
select pg_temp.ok(private.plan_used(current_setting('pl.org')::uuid,'storage_bytes')=600,'bytes are the sum of the files that exist');
select pg_temp.full($s$update public.media_assets set size_bytes=401,status='ready' where id=current_setting('pl.a2')::uuid$s$,'storage_bytes','a size that would pass the limit is refused when it becomes known');
update public.media_assets set size_bytes=400,status='ready' where id=current_setting('pl.a2')::uuid;
select pg_temp.ok(private.plan_used(current_setting('pl.org')::uuid,'storage_bytes')=1000,'exactly the limit is allowed');
select pg_temp.full($s$select pg_temp.asset(gen_random_uuid(),null)$s$,'storage_bytes','a full space takes no new upload');
update public.media_assets set status='archived' where id=current_setting('pl.a1')::uuid;
select pg_temp.ok(private.plan_used(current_setting('pl.org')::uuid,'storage_bytes')=400,'an archived file no longer counts');
select pg_temp.asset(gen_random_uuid(),100);
select pg_temp.ok(private.plan_used(current_setting('pl.org')::uuid,'storage_bytes')=500,'and its room can be used again');

-- ===== Video and live classes =====
select set_config('pl.module',gen_random_uuid()::text,true);
select set_config('pl.lesson',gen_random_uuid()::text,true);
select set_config('pl.part',gen_random_uuid()::text,true);
select set_config('pl.part2',gen_random_uuid()::text,true);
insert into public.course_modules(id,course_id,title,position) values(current_setting('pl.module')::uuid,current_setting('pl.course')::uuid,'M',0);
insert into public.lessons(id,module_id,title,position) values(current_setting('pl.lesson')::uuid,current_setting('pl.module')::uuid,'L',0);
insert into public.lesson_segments(id,lesson_id,title,position) values(current_setting('pl.part')::uuid,current_setting('pl.lesson')::uuid,'P1',0),(current_setting('pl.part2')::uuid,current_setting('pl.lesson')::uuid,'P2',1);
set local role service_role;
select public.set_video_duration('v-plan000001',500);
select public.set_segment_video(current_setting('pl.part')::uuid,'v-plan000001');
select public.set_segment_video(current_setting('pl.part2')::uuid,'v-plan000001');
reset role;
select pg_temp.ok(private.plan_used(current_setting('pl.org')::uuid,'video_seconds')=500,'one video used in two parts counts once');
set local role service_role;
select public.set_video_duration('v-plan000002',200);
select pg_temp.full($s$select public.set_segment_video(current_setting('pl.part2')::uuid,'v-plan000002')$s$,'video_seconds','linking another video past the limit is refused');
select public.set_video_duration('v-plan000002',100);
select public.set_segment_video(current_setting('pl.part2')::uuid,'v-plan000002');
reset role;
select pg_temp.ok(private.plan_used(current_setting('pl.org')::uuid,'video_seconds')=600,'two videos, to the limit');
set local role service_role;
select public.set_video_duration('v-plan000001',900);
reset role;
select pg_temp.ok(private.plan_used(current_setting('pl.org')::uuid,'video_seconds')=1000,'a real length is recorded even past the limit');
set local role service_role;
select pg_temp.full($s$select public.set_segment_video(current_setting('pl.part2')::uuid,'v-plan000003')$s$,'video_seconds','past the limit no new video is linked, even one of unknown length');
select public.set_segment_video(current_setting('pl.part2')::uuid,'v-plan000001');
reset role;
select pg_temp.ok(private.plan_used(current_setting('pl.org')::uuid,'video_seconds')=900,'a video the space already has can still be linked, and an unlinked one stops counting');
set local role service_role;
select public.set_video_duration('v-plan000001',500);
select public.set_segment_video(current_setting('pl.part2')::uuid,'v-plan000002');
reset role;

select set_config('pl.group',gen_random_uuid()::text,true);
insert into public.study_groups(id,offering_id,name,mode,created_by) values(current_setting('pl.group')::uuid,current_setting('pl.run')::uuid,'G','online','10000000-0000-0000-0000-000000000001');
create function pg_temp.session(minutes integer) returns uuid language sql as $$
 insert into public.group_sessions(group_id,title,starts_at,ends_at,original_starts_at,original_ends_at,mode,created_by,updated_by)
 select current_setting('pl.group')::uuid,'S',now(),now()+make_interval(mins=>minutes),now(),now()+make_interval(mins=>minutes),'online',
  '10000000-0000-0000-0000-000000000001','10000000-0000-0000-0000-000000000001' returning id$$;
create function pg_temp.open(session uuid) returns void language sql as $$
 insert into private.live_class_rooms(session_id,room,started_by) values(session,md5(session::text)||md5(session::text),'10000000-0000-0000-0000-000000000001')$$;
select set_config('pl.s1',pg_temp.session(60)::text,true);
select set_config('pl.s2',pg_temp.session(60)::text,true);
select pg_temp.ok(private.plan_used(current_setting('pl.org')::uuid,'live_class_seconds')=0,'a planned class costs nothing');
select pg_temp.open(current_setting('pl.s1')::uuid);
select pg_temp.ok(private.plan_used(current_setting('pl.org')::uuid,'live_class_seconds')=3600,'an opened class counts its planned length');
select pg_temp.full($s$select pg_temp.open(current_setting('pl.s2')::uuid)$s$,'live_class_seconds','a class that would pass the month''s hours does not open');
update public.group_sessions set ends_at=starts_at+interval '2 hours' where id=current_setting('pl.s1')::uuid;
select pg_temp.ok(private.plan_used(current_setting('pl.org')::uuid,'live_class_seconds')=7200,'a class made longer counts the longer length');
delete from private.live_class_rooms where session_id=current_setting('pl.s1')::uuid;
delete from public.group_sessions where id=current_setting('pl.s1')::uuid;
select pg_temp.ok(private.plan_used(current_setting('pl.org')::uuid,'live_class_seconds')=7200,'deleting the Session gives no time back');
select pg_temp.ok(private.plan_used(current_setting('pl.org')::uuid,'live_class_seconds',(private.cairo_month(now())+interval '1 month')::date)=0,'the next month starts at nothing');

-- ===== Who may read =====
set local role authenticated;
select pg_temp.claim(1);
select pg_temp.ok(public.plan_usage(current_setting('pl.org')::uuid)->'plan'->>'code'='pl-test' and jsonb_array_length(public.plan_usage(current_setting('pl.org')::uuid)->'limits')=4,'the owner sees the plan and all four limits');
select pg_temp.ok((select (x->>'used')::bigint from jsonb_array_elements(public.plan_usage(current_setting('pl.org')::uuid)->'limits') x where x->>'metric'='active_students')=4 and (select (x->>'used')::bigint from jsonb_array_elements(public.plan_usage(current_setting('pl.org')::uuid)->'limits') x where x->>'metric'='storage_bytes')=500 and (select (x->>'used')::bigint from jsonb_array_elements(public.plan_usage(current_setting('pl.org')::uuid)->'limits') x where x->>'metric'='video_seconds')=600 and (select (x->>'used')::bigint from jsonb_array_elements(public.plan_usage(current_setting('pl.org')::uuid)->'limits') x where x->>'metric'='live_class_seconds')=7200,'with what is used of each');
select pg_temp.claim(2);
select pg_temp.ok(public.plan_usage(current_setting('pl.org')::uuid)->>'organizationId'=current_setting('pl.org')::uuid::text,'a teacher of the space sees it');
select pg_temp.claim(4);
select pg_temp.denied($s$select public.plan_usage(current_setting('pl.org')::uuid)$s$,'42501','an assistant does not');
select pg_temp.claim(3);
select pg_temp.denied($s$select public.plan_usage(current_setting('pl.org')::uuid)$s$,'42501','the owner of another space does not');
select pg_temp.denied($s$select public.plan_usage('20000000-0000-0000-0000-000000000001')$s$,'42501','and cannot read a third one');
select pg_temp.claim(5);
select pg_temp.denied($s$select public.plan_usage(current_setting('pl.org')::uuid)$s$,'42501','a student does not');
select pg_temp.claim(1);
select pg_temp.denied($s$select public.set_organization_plan(current_setting('pl.org')::uuid,null)$s$,'42501','an owner cannot change their plan');
select pg_temp.denied($s$select public.set_organization_limit(current_setting('pl.org')::uuid,'active_students',999,true)$s$,'42501','nor their limits');
select pg_temp.denied($s$select public.upsert_plan('pl-test','x','{}')$s$,'42501','nor a plan');
select pg_temp.denied($s$select public.set_video_duration('v-plan000001',1)$s$,'42501','nor a video length');
select pg_temp.denied($s$select * from private.organization_plans$s$,'42501','no client reads the tables');
select pg_temp.denied($s$select private.plan_used('20000000-0000-0000-0000-000000000001','active_students')$s$,'42501','nor counts another space');
reset role;
set local role anon;
select pg_temp.denied($s$select public.plan_usage(current_setting('pl.org')::uuid)$s$,'42501','anonymous is refused');
reset role;

-- ===== The demo space =====
insert into private.demo_spaces(organization_id,marked_by) values(current_setting('pl.org')::uuid,'10000000-0000-0000-0000-000000000001');
set local role service_role;
select public.set_organization_plan(current_setting('pl.org')::uuid,null);
reset role;
update private.demo_spaces set seed_version=12,filled_at=now() where organization_id=current_setting('pl.org')::uuid;
select pg_temp.ok((select p.code='demo' from private.organization_plans a join private.plans p on p.id=a.plan_id where a.organization_id=current_setting('pl.org')::uuid),'a filled demo space has the demo plan');
update private.demo_spaces set seed_version=null,filled_at=null where organization_id=current_setting('pl.org')::uuid;
select pg_temp.ok(not exists(select 1 from private.organization_plans where organization_id=current_setting('pl.org')::uuid) and private.plan_used(current_setting('pl.org')::uuid,'live_class_seconds')=0,'Clear takes the plan and the counted class time away');
set local role service_role;
select public.set_organization_plan(current_setting('pl.org')::uuid,'pl-test');
reset role;
update private.demo_spaces set seed_version=12,filled_at=now() where organization_id=current_setting('pl.org')::uuid;
update private.demo_spaces set seed_version=null,filled_at=null where organization_id=current_setting('pl.org')::uuid;
select pg_temp.ok((select p.code='pl-test' from private.organization_plans a join private.plans p on p.id=a.plan_id where a.organization_id=current_setting('pl.org')::uuid),'a plan the owner gave survives Fill and Clear');
select count(*)::integer as plan_limit_tests from pl_results;
rollback;
