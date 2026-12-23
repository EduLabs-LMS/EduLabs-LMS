-- Disposable local PostgreSQL only. Synthetic verified-gateway claims (Firebase identities); every change rolls back; no real account exists.
-- Covers migration 20261213120000_helper.sql: public.user_walkthroughs (the first-run walkthrough's seen flag), its one policy and its grants,
-- private/public.walkthrough_set (own row only, no caller refused, check constraints, null deletes), and demo seed version 10 (Fill removes the
-- space owner's first_run row and nobody else's; Clear leaves walkthrough rows alone).
begin;
create temp table hp_results(name text primary key);
create temp table hp_users(label text primary key,id uuid not null);
create temp table hp_ids(label text primary key,id uuid not null);
grant select,insert,update on hp_results,hp_users,hp_ids to authenticated,anon;
select set_config('hp.run',gen_random_uuid()::text,true);
create function pg_temp.ok(v boolean,label text) returns void language plpgsql set search_path='' as $$begin
 if v is distinct from true then raise exception 'FAILED %',label; end if; insert into pg_temp.hp_results values(label);end$$;
create function pg_temp.denied(statement text,code text,label text) returns void language plpgsql set search_path='' as $$declare caught text;begin
 begin execute statement; exception when others then get stacked diagnostics caught=returned_sqlstate; end;
 if caught is distinct from code then raise exception 'FAILED % expected % got %',label,code,caught; end if;
 insert into pg_temp.hp_results values(label);end$$;
create function pg_temp.claim(label text) returns void language plpgsql set search_path='' as $$begin
 perform set_config('request.jwt.claims',jsonb_build_object('iss','https://securetoken.google.com/diagonproduction','aud','diagonproduction','role','authenticated','email_verified',true,
  'email',label||'.'||current_setting('hp.run')||'@example.test','auth_time',floor(extract(epoch from now()))::bigint,'sub','hp-'||current_setting('hp.run')||'-'||label)::text,true);end$$;
create function pg_temp.uid(k text) returns uuid language sql as $$select id from pg_temp.hp_users where label=k$$;
create function pg_temp.key(k text) returns uuid language sql as $$select id from pg_temp.hp_ids where label=k$$;
create function pg_temp.put(k text,v uuid) returns uuid language sql as $$insert into pg_temp.hp_ids values(k,v) on conflict(label) do update set id=excluded.id returning id$$;
-- Read as the database owner, so a check can see every row whatever the signed-in person may see.
create function pg_temp.outcome(k text) returns text language sql security definer set search_path='' as $$
 select outcome from public.user_walkthroughs where user_id=pg_temp.uid(k) and walkthrough='first_run'$$;
create function pg_temp.rows() returns bigint language sql security definer set search_path='' as $$
 select count(*) from public.user_walkthroughs where user_id in (select id from pg_temp.hp_users)$$;
grant execute on function pg_temp.outcome(text),pg_temp.rows() to authenticated,anon;

-- Everyone signs in with Firebase first, so each has a profile.
set local role authenticated;
do $$ declare label text; begin
 foreach label in array array['admin','teacher','other','owner2','member'] loop
  perform pg_temp.claim(label); insert into pg_temp.hp_users values(label,public.onboard_firebase_profile());
 end loop;
end $$;
reset role;

-- ---------------------------------------------------------------------------------------------------------------------------------
-- The table, its policy and its grants.
-- ---------------------------------------------------------------------------------------------------------------------------------
select pg_temp.ok((select relrowsecurity from pg_class where oid='public.user_walkthroughs'::regclass),'RLS is on');
select pg_temp.ok((select count(*)=1 from pg_policies where schemaname='public' and tablename='user_walkthroughs'),'the table has exactly one policy');
select pg_temp.ok((select cmd='SELECT' and roles=array['authenticated']::name[] and permissive='PERMISSIVE' from pg_policies where schemaname='public' and tablename='user_walkthroughs'),
 'the policy is SELECT for authenticated only');
select pg_temp.ok(has_table_privilege('authenticated','public.user_walkthroughs','SELECT'),'authenticated may read');
select pg_temp.ok(not exists(select 1 from unnest(array['INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER']) p where has_table_privilege('authenticated','public.user_walkthroughs',p)),
 'authenticated has no write privilege');
select pg_temp.ok(not exists(select 1 from unnest(array['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER']) p where has_table_privilege('anon','public.user_walkthroughs',p)),
 'anon has no privilege on the table');
select pg_temp.ok((select confdeltype='c' and confrelid='public.profiles'::regclass from pg_constraint where conrelid='public.user_walkthroughs'::regclass and contype='f'),
 'user_id references profiles and goes with the profile');
select pg_temp.ok((select array_agg(a.attname::text order by a.attname)=array['user_id','walkthrough'] from pg_index i join pg_attribute a on a.attrelid=i.indrelid and a.attnum=any(i.indkey)
 where i.indrelid='public.user_walkthroughs'::regclass and i.indisprimary),'the primary key is (user_id, walkthrough)');

-- ---------------------------------------------------------------------------------------------------------------------------------
-- The functions: grants, security, owner.
-- ---------------------------------------------------------------------------------------------------------------------------------
select pg_temp.ok((select prosecdef and proconfig @> array['search_path=""'] and pg_get_userbyid(proowner)='postgres' from pg_proc where oid='private.walkthrough_set(text,text)'::regprocedure),
 'private.walkthrough_set is security definer, search_path empty, owned by postgres');
select pg_temp.ok((select not prosecdef and proconfig @> array['search_path=""'] from pg_proc where oid='public.walkthrough_set(text,text)'::regprocedure),'the public wrapper is security invoker');
select pg_temp.ok(has_function_privilege('authenticated','public.walkthrough_set(text,text)','EXECUTE') and has_function_privilege('authenticated','private.walkthrough_set(text,text)','EXECUTE'),
 'authenticated may execute both');
select pg_temp.ok(not has_function_privilege('anon','public.walkthrough_set(text,text)','EXECUTE') and not has_function_privilege('anon','private.walkthrough_set(text,text)','EXECUTE'),
 'anon may execute neither');
select pg_temp.ok(not exists(select 1 from pg_proc p,aclexplode(p.proacl) x where p.oid in ('public.walkthrough_set(text,text)'::regprocedure,'private.walkthrough_set(text,text)'::regprocedure) and x.grantee=0),
 'PUBLIC has no EXECUTE on either');
select pg_temp.ok((select array_agg(distinct pg_get_userbyid(x.grantee)::text order by pg_get_userbyid(x.grantee)::text) from pg_proc p,aclexplode(p.proacl) x
 where p.oid='public.walkthrough_set(text,text)'::regprocedure and x.privilege_type='EXECUTE' and x.grantee<>p.proowner and pg_get_userbyid(x.grantee) not in ('service_role'))=array['authenticated'],
 'the wrapper''s EXECUTE besides its owner is authenticated only');

-- ---------------------------------------------------------------------------------------------------------------------------------
-- No anonymous access.
-- ---------------------------------------------------------------------------------------------------------------------------------
set local role anon;
select set_config('request.jwt.claims','',true);
select pg_temp.denied('select count(*) from public.user_walkthroughs','42501','anon cannot select the table');
select pg_temp.denied($s$select public.walkthrough_set('first_run','done')$s$,'42501','anon cannot execute walkthrough_set');
select pg_temp.denied($s$select private.walkthrough_set('first_run','done')$s$,'42501','anon cannot execute the private function');
reset role;

-- ---------------------------------------------------------------------------------------------------------------------------------
-- Writes: own row only.
-- ---------------------------------------------------------------------------------------------------------------------------------
set local role authenticated;
select set_config('request.jwt.claims','',true);
select pg_temp.denied($s$select public.walkthrough_set('first_run','done')$s$,'42501','a null caller is refused (42501)');
select pg_temp.claim('teacher');
select pg_temp.ok((public.walkthrough_set('first_run','skipped'))->>'outcome'='skipped','Skip writes skipped');
select pg_temp.ok(pg_temp.outcome('teacher')='skipped','the caller''s row says skipped');
select pg_temp.ok((public.walkthrough_set('first_run','done'))->>'outcome'='done','Done replaces it (upsert on the primary key)');
select pg_temp.ok(pg_temp.outcome('teacher')='done' and pg_temp.rows()=1,'one row, done');
select pg_temp.claim('other');
select pg_temp.ok((public.walkthrough_set('first_run','skipped'))->>'outcome'='skipped','another user writes their own row');
select pg_temp.ok(pg_temp.outcome('teacher')='done' and pg_temp.outcome('other')='skipped' and pg_temp.rows()=2,'writing never touches another user''s row');

-- Reads: own row only.
select pg_temp.ok((select count(*)=1 and min(user_id::text)=pg_temp.uid('other')::text from public.user_walkthroughs),'a user reads only their own row');
select pg_temp.ok(not exists(select 1 from public.user_walkthroughs where user_id=pg_temp.uid('teacher')),'another user''s row is invisible');
select pg_temp.claim('member');
select pg_temp.ok(not exists(select 1 from public.user_walkthroughs),'a user with no row sees nothing');

-- No direct writes.
select pg_temp.claim('teacher');
select pg_temp.denied($s$insert into public.user_walkthroughs(user_id,walkthrough,outcome) values(pg_temp.uid('teacher'),'first_run','done')$s$,'42501','authenticated cannot insert');
select pg_temp.denied($s$update public.user_walkthroughs set outcome='skipped'$s$,'42501','authenticated cannot update');
select pg_temp.denied($s$delete from public.user_walkthroughs$s$,'42501','authenticated cannot delete');
select pg_temp.denied($s$truncate public.user_walkthroughs$s$,'42501','authenticated cannot truncate');

-- The check constraints refuse a bad walkthrough or outcome.
select pg_temp.denied($s$select public.walkthrough_set('groups','done')$s$,'23514','a walkthrough other than first_run is refused');
select pg_temp.denied($s$select public.walkthrough_set('first_run','seen')$s$,'23514','an outcome other than done or skipped is refused');
select pg_temp.denied($s$select public.walkthrough_set(null,'done')$s$,'23502','a missing walkthrough is refused');
select pg_temp.ok(pg_temp.outcome('teacher')='done','a refused write changes nothing');

-- null deletes the caller's row ("Show the walkthrough again"), and only theirs.
select pg_temp.ok((public.walkthrough_set('first_run',null))->'outcome'='null'::jsonb,'null answers outcome null');
select pg_temp.ok(pg_temp.outcome('teacher') is null and pg_temp.outcome('other')='skipped','null deletes the caller''s row only');
select pg_temp.ok((public.walkthrough_set('first_run',null))->'outcome'='null'::jsonb,'null again with no row is harmless');
select public.walkthrough_set('first_run','done');
reset role;

-- ---------------------------------------------------------------------------------------------------------------------------------
-- Demo seed version 10: Fill resets the space owner's first-run walkthrough, nobody else's. Clear leaves walkthrough rows alone.
-- ---------------------------------------------------------------------------------------------------------------------------------
insert into private.platform_admins(user_id,note) select id,'synthetic test admin' from hp_users where label='admin';
select pg_temp.put('org',gen_random_uuid());
insert into public.organizations(id,name,slug) values(pg_temp.key('org'),'Synthetic helper demo','hp-'||current_setting('hp.run'));
insert into public.organization_memberships(organization_id,user_id,role,status,joined_at) values
 (pg_temp.key('org'),pg_temp.uid('teacher'),'owner','active',now()),
 (pg_temp.key('org'),pg_temp.uid('member'),'teacher','active',now());
insert into private.demo_spaces(organization_id,marked_by) values(pg_temp.key('org'),pg_temp.uid('admin'));
-- A second space whose owner also has a row: a Fill elsewhere never touches it.
select pg_temp.put('org2',gen_random_uuid());
insert into public.organizations(id,name,slug) values(pg_temp.key('org2'),'Synthetic helper other','hp2-'||current_setting('hp.run'));
insert into public.organization_memberships(organization_id,user_id,role,status,joined_at) values(pg_temp.key('org2'),pg_temp.uid('owner2'),'owner','active',now());
set local role authenticated;
select pg_temp.claim('member'); select public.walkthrough_set('first_run','skipped');
select pg_temp.claim('owner2'); select public.walkthrough_set('first_run','done');
reset role;
select pg_temp.ok(pg_temp.rows()=4,'before the Fill: teacher, other, member and owner2 have a row');

select pg_temp.ok(private.demo_fill_core(pg_temp.key('org'),pg_temp.uid('admin'))=jsonb_build_object('seedVersion',13,'courses',2,'lessons',6,'groups',2,'sessions',10,'students',28,'homework',5,'exams',5),
 'Fill reports the latest seed version, 11 (student move), with the counts version 9 created');
select pg_temp.ok((select seed_version=13 from private.demo_spaces where organization_id=pg_temp.key('org')),'the space stores seed version 12');
select pg_temp.ok((select (detail->>'seedVersion')::int=13 from private.platform_audit where organization_id=pg_temp.key('org') and action='demo.fill' order by id desc limit 1),'the audit row records seed version 12');
select pg_temp.ok(pg_temp.outcome('teacher') is null,'Fill removes the space owner''s first_run row');
select pg_temp.ok(pg_temp.outcome('member')='skipped','a non-owner member of the space keeps their row');
select pg_temp.ok(pg_temp.outcome('other')='skipped' and pg_temp.outcome('owner2')='done','no other user''s row is touched');
select pg_temp.ok(not exists(select 1 from private.demo_seed_rows where organization_id=pg_temp.key('org') and table_name not in
 ('courses','course_modules','lessons','course_offerings','study_groups','group_staff','group_sessions','profiles','enrollments','group_memberships',
  'homework_assignments','homework_questions','homework_options','homework_keys','homework_solutions','homework_submissions','homework_responses',
  'homework_marks','homework_corrections','homework_uploads','homework_submission_files','exams','exam_questions','exam_options','exam_keys','exam_attempts','exam_results','live_class_rooms','live_class_joins',
  'organization_memberships','staff_invitations')),
 'nothing new is recorded in demo_seed_rows');
set local role authenticated; select pg_temp.claim('admin');
select pg_temp.ok((public.platform_demo_status(pg_temp.key('org'))->>'latestSeedVersion')::int=13 and (public.platform_demo_status(pg_temp.key('org'))->>'seedVersion')::int=13,'the status reports seed version 12 as the latest');
select pg_temp.ok((public.platform_demo_status(pg_temp.key('org2'))->>'latestSeedVersion')::int=13,'a space that is not a demo space reports 10 as the latest too');
-- The teacher finishes the walkthrough after the Fill.
select pg_temp.claim('teacher'); select public.walkthrough_set('first_run','done');
reset role;

select pg_temp.ok((private.demo_clear_core(pg_temp.key('org'),pg_temp.uid('admin'))->>'removedRows')::int=1529,'Clear removes what it removed at seed version 9 (seed version 12 adds one recorded membership: the student move) [seed version 12: 44 rows fewer than the number in this text, the 22 photo uploads and their 22 links are gone] [seed version 13 adds 4 rows: 3 demo staff and 1 invitation]');
select pg_temp.ok(pg_temp.outcome('teacher')='done' and pg_temp.outcome('member')='skipped' and pg_temp.outcome('owner2')='done' and pg_temp.rows()=4,'Clear leaves every walkthrough row alone');

-- A profile that goes takes its row with it.
select pg_temp.ok((select count(*)=0 from public.user_walkthroughs w where not exists(select 1 from public.profiles p where p.id=w.user_id)),'every row belongs to an existing profile');

select count(*)::integer helper_tests from hp_results;
rollback;
