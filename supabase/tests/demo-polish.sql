-- Disposable local PostgreSQL only (same convention as demo-notifications.sql). Everything rolls back; synthetic users only. Never run this
-- against a connected database except inside a transaction that is rolled back.
-- Covers migration 20261225120000_demo_polish.sql (audit track I, demo seed version 12): A8-10 (the demo notices go to a demo student and open real rows,
-- the owner's bell gets none), A8-11 (no ready photo row without a file; student 1's deleted photo row stays), A8-12 (filledDaysAgo in the status;
-- Refresh = Clear then Fill in one transaction, platform administrators only, refused like Clear and Fill) and the functions' settings.
begin;
create temp table dn_results(name text primary key);
create temp table dn_users(label text primary key,id uuid not null);
create temp table dn_ids(label text primary key,id uuid not null);
grant select,insert on dn_results,dn_users,dn_ids to authenticated,anon;
select set_config('dn.run',gen_random_uuid()::text,true);
create function pg_temp.ok(v boolean,label text) returns void language plpgsql set search_path='' as $$begin
 if v is distinct from true then raise exception 'FAILED %',label; end if;
 insert into pg_temp.dn_results values(label);end$$;
create function pg_temp.denied(statement text,code text,label text) returns void language plpgsql set search_path='' as $$declare caught text;begin
 begin execute statement; exception when others then get stacked diagnostics caught=returned_sqlstate; end;
 if caught is distinct from code then raise exception 'FAILED % expected % got %',label,code,caught; end if;
 insert into pg_temp.dn_results values(label);end$$;
-- The message of a refusal, so a test can check that it names what blocked.
create function pg_temp.refusal(statement text) returns text language plpgsql set search_path='' as $$declare msg text;begin
 begin execute statement; exception when others then msg:=sqlerrm; end; return msg; end$$;
create function pg_temp.claim(label text) returns void language plpgsql set search_path='' as $$begin
 perform set_config('request.jwt.claims',jsonb_build_object('iss','https://securetoken.google.com/diagonproduction','aud','diagonproduction','role','authenticated','email_verified',true,
  'email',label||'.'||current_setting('dn.run')||'@example.test','auth_time',floor(extract(epoch from now()))::bigint,'sub','dn-'||current_setting('dn.run')||'-'||label)::text,true);end$$;
create function pg_temp.id(k text) returns uuid language sql as $$select id from pg_temp.dn_ids where label=k$$;
create function pg_temp.user(k text) returns uuid language sql as $$select id from pg_temp.dn_users where label=k$$;
-- Everything the seed creates in a space, as one string, so "nothing left" is a single comparison.
-- courses/chapters/lessons/offerings/Groups/Sessions/weekly times/staff/enrollments/Group memberships/attendance/registry
create function pg_temp.leftover(org uuid) returns text language sql as $$
 select (select count(*) from public.courses where organization_id=org)||'/'||
  (select count(*) from public.course_modules m join public.courses c on c.id=m.course_id where c.organization_id=org)||'/'||
  (select count(*) from public.lessons l join public.course_modules m on m.id=l.module_id join public.courses c on c.id=m.course_id where c.organization_id=org)||'/'||
  (select count(*) from public.course_offerings o join public.courses c on c.id=o.course_id where c.organization_id=org)||'/'||
  (select count(*) from public.study_groups g join public.course_offerings o on o.id=g.offering_id join public.courses c on c.id=o.course_id where c.organization_id=org)||'/'||
  (select count(*) from public.group_sessions s join public.study_groups g on g.id=s.group_id join public.course_offerings o on o.id=g.offering_id join public.courses c on c.id=o.course_id where c.organization_id=org)||'/'||
  (select count(*) from public.group_schedules s join public.study_groups g on g.id=s.group_id join public.course_offerings o on o.id=g.offering_id join public.courses c on c.id=o.course_id where c.organization_id=org)||'/'||
  (select count(*) from public.group_staff s join public.study_groups g on g.id=s.group_id join public.course_offerings o on o.id=g.offering_id join public.courses c on c.id=o.course_id where c.organization_id=org)||'/'||
  (select count(*) from public.enrollments e join public.course_offerings o on o.id=e.offering_id join public.courses c on c.id=o.course_id where c.organization_id=org)||'/'||
  (select count(*) from public.group_memberships m join public.course_offerings o on o.id=m.offering_id join public.courses c on c.id=o.course_id where c.organization_id=org)||'/'||
  (select count(*) from public.session_attendance a join public.group_sessions s on s.id=a.session_id join public.study_groups g on g.id=s.group_id join public.course_offerings o on o.id=g.offering_id join public.courses c on c.id=o.course_id where c.organization_id=org)||'/'||
  (select count(*) from private.demo_seed_rows where organization_id=org)
$$;
create function pg_temp.demo_profiles(org uuid) returns uuid[] language sql as $$
 select coalesce(array_agg(row_id),'{}') from private.demo_seed_rows where organization_id=org and table_name='profiles' $$;

-- Synthetic people: a platform administrator, two teachers, a real student, and the teacher of a space that already has a real student.
set local role authenticated;
do $$ declare label text; begin
 foreach label in array array['admin','teacher','teacher2','student','realteacher'] loop
  perform pg_temp.claim(label);
  insert into pg_temp.dn_users values(label,public.onboard_firebase_profile());
 end loop;
end $$;
reset role;
insert into private.platform_admins(user_id,note) select id,'synthetic test admin' from dn_users where label='admin';

-- Space A: a demo space with an accepted teacher. Space B: a different demo space (its notifications must be untouched by A's Clear).
do $$ declare k text; begin
 foreach k in array array['org_a','org_b','org_c'] loop insert into pg_temp.dn_ids values(k,gen_random_uuid()); end loop;
end $$;
insert into public.organizations(id,name,slug) select pg_temp.id(k),'Synthetic '||k,'dn-'||replace(k,'_','-')||'-'||current_setting('dn.run') from unnest(array['org_a','org_b','org_c']) k;
insert into public.organization_memberships(organization_id,user_id,role,status,joined_at)
 select pg_temp.id('org_a'),id,'owner','active',now() from dn_users where label='teacher'
 union all select pg_temp.id('org_b'),id,'owner','active',now() from dn_users where label='teacher2'
 union all select pg_temp.id('org_c'),id,'owner','active',now() from dn_users where label='realteacher';
insert into private.teacher_invitations(organization_id,email,token_hash,status,expires_at,created_by)
 select pg_temp.id(k),k||'.'||current_setting('dn.run')||'@example.test',sha256(convert_to(k||current_setting('dn.run'),'UTF8')),'pending',now()+interval '7 days',(select id from dn_users where label='admin')
 from unnest(array['org_a','org_b']) k;
set local role authenticated; select pg_temp.claim('admin');
select pg_temp.ok((public.platform_set_demo_space(pg_temp.id('org_a'),true)->>'demo')::boolean,'space A is marked');
select pg_temp.ok((public.platform_set_demo_space(pg_temp.id('org_b'),true)->>'demo')::boolean,'space B is marked');
select pg_temp.ok((public.platform_demo_status(pg_temp.id('org_a'))->>'latestSeedVersion')::int=12,'the status reports seed version 12 as the latest');
reset role;


-- A. Before any Fill: the status carries the age field and the version.
set local role authenticated; select pg_temp.claim('admin');
select pg_temp.ok((public.platform_demo_status(pg_temp.id('org_a'))->>'latestSeedVersion')::int=12 and (public.platform_demo_status(pg_temp.id('org_a'))->>'filledDaysAgo') is null,'an empty demo space: latest 12 and no age');
select pg_temp.ok((public.platform_demo_status(pg_temp.id('org_c'))->>'latestSeedVersion')::int=12,'a space that is not a demo space reports 12 as the latest too');
reset role;

-- 1. Fill: version 12, the same counts as before (the notices and photos are not in the reply's counts).
select set_config('dn.a_fill',private.demo_fill_core(pg_temp.id('org_a'),(select id from dn_users where label='admin'))::text,true);
select private.demo_fill_core(pg_temp.id('org_b'),(select id from dn_users where label='admin'));
select pg_temp.ok(current_setting('dn.a_fill')::jsonb=jsonb_build_object('seedVersion',12,'courses',2,'lessons',6,'groups',2,'sessions',10,'students',28,'homework',5,'exams',5),'Fill reports seed version 12 with the old counts');
select pg_temp.ok((select seed_version=12 from private.demo_spaces where organization_id=pg_temp.id('org_a')) and (select (detail->>'seedVersion')::int=12 and (detail->>'notifications')::int=3 from private.platform_audit where organization_id=pg_temp.id('org_a') and action='demo.fill' order by id desc limit 1),'the space and the audit row say 12, with 3 notifications');

-- 2. A8-10: the notices.
select pg_temp.ok((select count(*)=0 from public.notifications where recipient_id=pg_temp.user('teacher')),'the real owner''s bell has no demo notice');
select pg_temp.ok(not exists(select 1 from public.notifications n where n.recipient_id in (pg_temp.user('teacher'),pg_temp.user('teacher2'),pg_temp.user('student'),pg_temp.user('realteacher'),pg_temp.user('admin')) and n.event_id in (select id from private.notification_events where organization_id in (pg_temp.id('org_a'),pg_temp.id('org_b')))),'no real user receives any notice of a demo space');
select pg_temp.ok((select count(*)=3 and bool_and(n.recipient_id=(select (array_agg(row_id order by (select p.display_name from public.profiles p where p.id=row_id)))[1] from private.demo_seed_rows where organization_id=pg_temp.id('org_a') and table_name='profiles' and (select p.display_name from public.profiles p where p.id=row_id)='Demo Student 1') and n.read_at is null)
 from public.notifications n join private.notification_events e on e.id=n.event_id where e.organization_id=pg_temp.id('org_a') and e.event_key like 'demo:%'),'three demo notices, all for Demo Student 1, unread');
select pg_temp.ok((select array_agg(e.event_type order by e.event_key) from private.notification_events e where e.organization_id=pg_temp.id('org_a') and e.event_key like 'demo:%')=array['lesson_published','exam_released','homework_released'],'a lesson, a result and a correction; no support_reply, no account_approved');
select pg_temp.ok((select count(*)=3 from private.notification_events e where e.event_key like 'demo:'||pg_temp.id('org_a')::text||':notification:%'),'the keys are demo:<org id>:notification:1 to 3');
select pg_temp.ok((select count(*)=1 from private.notification_events e join private.demo_seed_rows r on r.row_id=e.resource_id and r.table_name='lessons' join public.lessons l on l.id=e.resource_id and l.status='published' where e.event_type='lesson_published' and e.event_key like 'demo:%' and e.organization_id=pg_temp.id('org_a')),'the lesson notice points at a published demo lesson');
select pg_temp.ok((select count(*)=1 from private.notification_events e join private.exam_results r on r.id=e.resource_id join public.notifications n on n.event_id=e.id and n.recipient_id=r.user_id where e.event_type='exam_released' and e.event_key like 'demo:%' and e.organization_id=pg_temp.id('org_a') and private.exam_released(r.id)),'the exam notice points at the recipient''s own released result');
select pg_temp.ok((select count(*)=1 from private.notification_events e join public.homework_submissions s on s.id=e.resource_id join public.notifications n on n.event_id=e.id and n.recipient_id=s.user_id join private.homework_corrections c on c.submission_id=s.id and c.released_at is not null where e.event_type='homework_released' and e.event_key like 'demo:%' and e.organization_id=pg_temp.id('org_a')),'the homework notice points at the recipient''s own released correction');
select pg_temp.ok(not exists(select 1 from private.notification_events e where e.event_key like 'demo:%' and e.organization_id=pg_temp.id('org_a') and e.resource_id in (select row_id from private.demo_seed_rows where table_name='study_groups') or e.resource_id=pg_temp.id('org_a') and e.event_key like 'demo:%'),'no demo notice points at a Group or the space');
select pg_temp.ok(not exists(select 1 from private.notification_deliveries d join public.notifications n on n.id=d.notification_id join private.notification_events e on e.id=n.event_id where e.event_key like 'demo:%'),'no push delivery is queued for a demo notice');
select pg_temp.ok((select bool_and(private.notification_opens(e.id,n.recipient_id)) from private.notification_events e join public.notifications n on n.event_id=e.id where e.event_key like 'demo:%'),'notification_opens still lists demo notices');

-- 3. A8-11: text-only demo answers.
select pg_temp.ok((select count(*)=0 from private.homework_uploads u where u.status='ready' and u.assignment_id in (select a.id from public.homework_assignments a join public.courses c on c.id=a.course_id where c.organization_id in (pg_temp.id('org_a'),pg_temp.id('org_b')))),'no ready photo row without a file in the demo spaces');
select pg_temp.ok((select count(*)=1 and bool_and(status='deleted' and deleted_at is not null) from private.homework_uploads u where u.assignment_id in (select a.id from public.homework_assignments a join public.courses c on c.id=a.course_id where c.organization_id=pg_temp.id('org_a'))),'one upload row per space remains: student 1''s deleted photo');
select pg_temp.ok((select count(*)=1 from public.homework_submission_files f join private.homework_uploads u on u.id=f.upload_id where u.assignment_id in (select a.id from public.homework_assignments a join public.courses c on c.id=a.course_id where c.organization_id=pg_temp.id('org_a'))),'its answer link remains, so the deleted photo reads as deleted');
select pg_temp.ok((select count(*)=72 from public.homework_submissions s join public.homework_assignments a on a.id=s.assignment_id join public.courses c on c.id=a.course_id where c.organization_id=pg_temp.id('org_a')) and (select count(*)=0 from storage.objects where bucket_id='lms-homework'),'the 72 tries are all still there; the storage holds no object');
select pg_temp.ok((select count(*)=2 from private.demo_seed_rows where organization_id=pg_temp.id('org_a') and table_name in ('homework_uploads','homework_submission_files')),'two seed rows for the photo: the deleted upload and its link');

-- 4. A8-12: the age.
update private.demo_spaces set filled_at=clock_timestamp()-interval '3 days 5 hours' where organization_id=pg_temp.id('org_a');
set local role authenticated; select pg_temp.claim('admin');
select pg_temp.ok((public.platform_demo_status(pg_temp.id('org_a'))->>'filledDaysAgo')::int=3,'filled three days and five hours ago: 3');
select pg_temp.ok((public.platform_demo_status(pg_temp.id('org_b'))->>'filledDaysAgo')::int=0,'filled just now: 0');
reset role;
update private.demo_spaces set filled_at=clock_timestamp()+interval '1 hour' where organization_id=pg_temp.id('org_b');
set local role authenticated; select pg_temp.claim('admin');
select pg_temp.ok((public.platform_demo_status(pg_temp.id('org_b'))->>'filledDaysAgo')::int=0,'a clock that ran ahead never gives a negative age');
reset role;
set local role authenticated; select pg_temp.claim('teacher');
select pg_temp.denied(format('select public.platform_demo_status(%L)',pg_temp.id('org_a')),'42501','a teacher cannot read the demo status');
reset role;

-- 5. Refresh.
select set_config('dn.old_students',(select array_agg(row_id order by row_id)::text from private.demo_seed_rows where organization_id=pg_temp.id('org_a') and table_name='profiles'),true);
select set_config('dn.old_fill',(select filled_at::text from private.demo_spaces where organization_id=pg_temp.id('org_a')),true);
select set_config('dn.audit0',(select count(*)::text from private.platform_audit where organization_id=pg_temp.id('org_a') and action in ('demo.clear','demo.fill')),true);
set local role authenticated; select pg_temp.claim('teacher');
select pg_temp.denied(format('select public.platform_demo_refresh(%L)',pg_temp.id('org_a')),'42501','the space''s own teacher cannot refresh');
select pg_temp.claim('student');
select pg_temp.denied(format('select public.platform_demo_refresh(%L)',pg_temp.id('org_a')),'42501','a student cannot refresh');
reset role;
set local role anon;
select pg_temp.denied(format('select public.platform_demo_refresh(%L)',pg_temp.id('org_a')),'42501','anon cannot call it');
reset role;
select pg_temp.ok(count(*)=0,'a refused Refresh changed nothing (the same demo students)') from private.demo_seed_rows where organization_id=pg_temp.id('org_a') and table_name='profiles' and row_id::text<>all(string_to_array(trim(both '{}' from current_setting('dn.old_students')),','));
set local role authenticated; select pg_temp.claim('admin');
select set_config('dn.refresh',public.platform_demo_refresh(pg_temp.id('org_a'))::text,true);
reset role;
select pg_temp.ok(current_setting('dn.refresh')::jsonb=jsonb_build_object('seedVersion',12,'courses',2,'lessons',6,'groups',2,'sessions',10,'students',28,'homework',5,'exams',5,'removedRows',(current_setting('dn.refresh')::jsonb->>'removedRows')::int) and (current_setting('dn.refresh')::jsonb->>'removedRows')::int>0,'Refresh answers with the Fill counts and the rows removed');
select pg_temp.ok((select count(*)=28 and bool_and(row_id::text<>all(string_to_array(trim(both '{}' from current_setting('dn.old_students')),','))) from private.demo_seed_rows where organization_id=pg_temp.id('org_a') and table_name='profiles'),'28 new demo students: the old ones are gone');
select pg_temp.ok((select filled_at>current_setting('dn.old_fill')::timestamptz and seed_version=12 from private.demo_spaces where organization_id=pg_temp.id('org_a')),'the fill time moved on');
select pg_temp.ok((select count(*)=current_setting('dn.audit0')::int+2 from private.platform_audit where organization_id=pg_temp.id('org_a') and action in ('demo.clear','demo.fill')),'one Clear row and one Fill row were audited');
set local role authenticated; select pg_temp.claim('admin');
select pg_temp.ok((public.platform_demo_status(pg_temp.id('org_a'))->>'filledDaysAgo')::int=0,'after Refresh the age is 0 again');
reset role;
select pg_temp.ok((select count(*)=3 from public.notifications n join private.notification_events e on e.id=n.event_id where e.organization_id=pg_temp.id('org_a') and e.event_key like 'demo:%'),'the three notices were rebuilt, not doubled');
select pg_temp.ok((select count(*)=3 from private.notification_events e where e.organization_id=pg_temp.id('org_b') and e.event_key like 'demo:%'),'space B was not touched by A''s Refresh');

-- 6. Refusals: nothing changes. A space that is not a demo space; a real student; a teacher who left.
set local role authenticated; select pg_temp.claim('admin');
select pg_temp.denied(format('select public.platform_demo_refresh(%L)',pg_temp.id('org_c')),'PT409','a space that is not a demo space is refused');
select pg_temp.denied(format('select public.platform_demo_refresh(%L)',gen_random_uuid()),'PT409','an unknown space is refused');
reset role;
select set_config('dn.snap',pg_temp.leftover(pg_temp.id('org_a')),true);
insert into public.enrollments(offering_id,user_id,status) select (select o.id from public.course_offerings o join public.courses c on c.id=o.course_id where c.organization_id=pg_temp.id('org_a') limit 1),id,'active' from dn_users where label='student';
select set_config('dn.snap2',pg_temp.leftover(pg_temp.id('org_a')),true);
set local role authenticated; select pg_temp.claim('admin');
select pg_temp.ok(pg_temp.refusal(format('select public.platform_demo_refresh(%L)',pg_temp.id('org_a'))) ilike '%enrolled students%','a real enrolled student blocks Refresh and the refusal names it');
select pg_temp.denied(format('select public.platform_demo_refresh(%L)',pg_temp.id('org_a')),'PT409','the same refusal is PT409');
reset role;
select pg_temp.ok(pg_temp.leftover(pg_temp.id('org_a'))=current_setting('dn.snap2'),'nothing was removed or added');
delete from public.enrollments where user_id=pg_temp.user('student') and offering_id in (select o.id from public.course_offerings o join public.courses c on c.id=o.course_id where c.organization_id=pg_temp.id('org_a'));
select pg_temp.ok(pg_temp.leftover(pg_temp.id('org_a'))=current_setting('dn.snap'),'back to the filled state');
-- A Fill that fails after the Clear half has run (a test trigger refuses the seed's first course insert): the whole call rolls back, the demo is as it was.
create function public.dp_boom() returns trigger language plpgsql as $f$ begin if current_setting('dp.boom',true)='1' then raise exception 'boom' using errcode='55000'; end if; return new; end $f$;
create trigger dp_boom before insert on public.courses for each row execute function public.dp_boom();
select set_config('dn.snap3',pg_temp.leftover(pg_temp.id('org_a')),true);
select set_config('dp.boom','1',true);
set local role authenticated; select pg_temp.claim('admin');
select pg_temp.denied(format('select public.platform_demo_refresh(%L)',pg_temp.id('org_a')),'55000','a Fill that breaks after the Clear half refuses the whole Refresh');
reset role;
select set_config('dp.boom','0',true);
select pg_temp.ok(pg_temp.leftover(pg_temp.id('org_a'))=current_setting('dn.snap3'),'the Clear half was rolled back with it: the demo is as it was');
drop trigger dp_boom on public.courses; drop function public.dp_boom();

-- 7. Clear removes the new notices and the deleted photo row; Fill after Clear works.
select pg_temp.ok((private.demo_clear_core(pg_temp.id('org_a'),(select id from dn_users where label='admin'))->>'removedRows')::int>0,'Clear A succeeds');
select pg_temp.ok(not exists(select 1 from private.notification_events where event_key like 'demo:'||pg_temp.id('org_a')::text||':%') and not exists(select 1 from public.notifications n where n.recipient_id=any(pg_temp.demo_profiles(pg_temp.id('org_a'))))
 and pg_temp.leftover(pg_temp.id('org_a'))='0/0/0/0/0/0/0/0/0/0/0/0','every notice, photo row and seed row of space A is gone');
select pg_temp.ok((select count(*)=3 from private.notification_events where event_key like 'demo:'||pg_temp.id('org_b')::text||':%'),'space B keeps its three');
select pg_temp.ok((private.demo_fill_core(pg_temp.id('org_a'),(select id from dn_users where label='admin'))->>'seedVersion')::int=12,'a cleared space fills again at 12');

-- 8. The functions: grants, settings.
select pg_temp.ok(has_function_privilege('authenticated','public.platform_demo_refresh(uuid)','execute') and has_function_privilege('authenticated','private.platform_demo_refresh(uuid)','execute')
 and not has_function_privilege('anon','public.platform_demo_refresh(uuid)','execute') and not has_function_privilege('anon','private.platform_demo_refresh(uuid)','execute')
 and not has_function_privilege('public','public.platform_demo_refresh(uuid)','execute'),'Refresh: EXECUTE for authenticated only');
select pg_temp.ok((select p.prosecdef and p.proconfig @> array['search_path=""'] from pg_proc p where p.oid='private.platform_demo_refresh(uuid)'::regprocedure)
 and (select not p.prosecdef and p.proconfig @> array['search_path=""'] from pg_proc p where p.oid='public.platform_demo_refresh(uuid)'::regprocedure),'private is security definer, public is security invoker, both with search_path empty');
select pg_temp.ok((select p.proconfig @> array['lock_timeout=3s'] from pg_proc p where p.oid='private.demo_fill_core(uuid,uuid)'::regprocedure),'demo_fill_core keeps lock_timeout 3s after its replace');
select pg_temp.ok(not has_function_privilege('authenticated','private.demo_fill_core(uuid,uuid)','execute') and not has_function_privilege('authenticated','private.demo_homework_try(uuid,uuid,uuid[],uuid,integer,timestamptz,boolean,text,integer,boolean)','execute'),'the seed functions are still closed to the API roles');
select pg_temp.ok((select position('p_photo' in pg_get_functiondef('private.demo_homework_try(uuid,uuid,uuid[],uuid,integer,timestamptz,boolean,text,integer,boolean)'::regprocedure))>0 and position('resource.jpg' in pg_get_functiondef('private.demo_homework_try(uuid,uuid,uuid[],uuid,integer,timestamptz,boolean,text,integer,boolean)'::regprocedure))=0),'demo_homework_try creates no photo row');

select count(*)||' checks passed' from dn_results;
rollback;
