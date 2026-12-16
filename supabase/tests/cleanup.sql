-- Disposable local PostgreSQL only; every change rolls back; synthetic data only. Migration 20261226120000_cleanup.sql (FIX_LIST A9-13, A1-08, A2a-12, A4-06, A5-11, A3-12, the A3-09
-- refusal rows, and track C's leftovers: lms_trusted_identity and the offering_id media branches; audit track J). Every check is one line in cl_results: the label, what the database
-- answered (got) and what it must answer (want). The same file runs on the parent's migrations in "observe" mode (change the one cl.observe line below): that is the "before" column of
-- the write-up. In the normal run a difference stops the suite.
begin;
create temp table cl_results(label text primary key,got text,want text,passed boolean not null);
grant select,insert on cl_results to authenticated,anon;
select set_config('cl.observe','off',true);
create function pg_temp.eq(p_label text,got text,want text) returns void language plpgsql as $$begin
 insert into pg_temp.cl_results values(p_label,got,want,got is not distinct from want);
 if got is distinct from want and current_setting('cl.observe')<>'on' then raise exception 'FAILED % expected "%" got "%"',p_label,want,got; end if; end$$;
create function pg_temp.src(sig text) returns text language sql security definer as $$select regexp_replace(prosrc,'--[^\n]*','','g') from pg_proc where oid=to_regprocedure(sig)$$;
create function pg_temp.occ(txt text,pat text) returns integer language sql as $$select (length(coalesce(txt,''))-length(replace(coalesce(txt,''),pat,'')))/greatest(length(pat),1)$$;
create function pg_temp.md5of(sig text) returns text language sql security definer as $$select md5(replace(pg_get_functiondef(to_regprocedure(sig)),chr(13),''))$$;

-- ===== 1. The four replaced functions: the pinned md5 and the SET clauses (the create or replace must not drop lock_timeout) =====
select pg_temp.eq('group_command keeps search_path and lock_timeout 3s',(select proconfig::text from pg_proc where oid='private.group_command(uuid,text,integer,jsonb)'::regprocedure),'{"search_path=\"\"",lock_timeout=3s}');
select pg_temp.eq('worker_retention keeps search_path and lock_timeout 3s',(select proconfig::text from pg_proc where oid='private.worker_retention(boolean)'::regprocedure),'{"search_path=\"\"",lock_timeout=3s}');
select pg_temp.eq('can_view_media and check_lms_integrity carry search_path only',(select string_agg(proconfig::text,' ' order by proname) from pg_proc where oid in ('private.can_view_media(uuid)'::regprocedure,'private.check_lms_integrity()'::regprocedure)),'{"search_path=\"\""} {"search_path=\"\""}');
-- can_view_media was replaced again, for its plan only, by 20261228120000_can_view_media_plan.sql (it was 208dab0fa9572cf572d54ce3124e0f27 after 20261226120000).
select pg_temp.eq('the four replaced functions have exactly their pinned md5',(select string_agg(f||' '||pg_temp.md5of(f),' | ' order by f) from unnest(array['private.can_view_media(uuid)','private.check_lms_integrity()','private.group_command(uuid,text,integer,jsonb)','private.worker_retention(boolean)']) f),
 'private.can_view_media(uuid) 1b91b348d3aec0ef6c89314701b571dc | private.check_lms_integrity() 22d2ca59829502f41a0e867364a82e6f | private.group_command(uuid,text,integer,jsonb) c24e94c34c648788ffbda7ce7f9add78 | private.worker_retention(boolean) 25662bbdea520faa3d7e373e794c9c8f');

-- ===== 2. A4-06: one stream_label update in group_command, and it is the one after the branches =====
select pg_temp.eq('A4-06 group_command writes stream_label once',pg_temp.occ(pg_temp.src('private.group_command(uuid,text,integer,jsonb)'),'stream_label=case')::text,'1');
select pg_temp.eq('A4-06 and that one is not inside the transfer branch (it comes after "Unknown operation")',(position('stream_label=case' in pg_temp.src('private.group_command(uuid,text,integer,jsonb)'))>position('Unknown operation' in pg_temp.src('private.group_command(uuid,text,integer,jsonb)')))::text,'true');

-- ===== 3. Track C's leftovers: no submission branch, no lms-submissions in the policy =====
select pg_temp.eq('can_view_media has no offering_id branch',(pg_temp.src('private.can_view_media(uuid)') ~ 'offering_id')::text,'false');
select pg_temp.eq('can_view_media still reads the four lesson paths and the uploader',(pg_temp.src('private.can_view_media(uuid)') ~ 'lesson_blocks' and pg_temp.src('private.can_view_media(uuid)') ~ 'lesson_segments' and pg_temp.src('private.can_view_media(uuid)') ~ 'lesson_resources' and pg_temp.src('private.can_view_media(uuid)') ~ 'uploaded_by')::text,'true');
select pg_temp.eq('check_lms_integrity has no media_assets branch',(pg_temp.src('private.check_lms_integrity()') ~ 'media_assets'' and')::text,'false');
select pg_temp.eq('check_lms_integrity still checks lesson media',(pg_temp.src('private.check_lms_integrity()') ~ 'Lesson media must belong to its organization')::text,'true');
select pg_temp.eq('lms_trusted_identity names lms-course-media only',(select (qual like '%lms-course-media%' and qual not like '%lms-submissions%' and with_check like '%lms-course-media%' and with_check not like '%lms-submissions%')::text from pg_policies where schemaname='storage' and tablename='objects' and policyname='lms_trusted_identity'),'true');
select pg_temp.eq('lms_trusted_identity is still restrictive, for authenticated, on all commands',(select permissive||' '||roles::text||' '||cmd from pg_policies where schemaname='storage' and tablename='objects' and policyname='lms_trusted_identity'),'RESTRICTIVE {authenticated} ALL');
select pg_temp.eq('no storage policy and no function body in public or private names lms-submissions',((select count(*) from pg_policies where schemaname='storage' and (qual like '%lms-submissions%' or with_check like '%lms-submissions%'))
 +(select count(*) from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname in ('public','private') and p.prosrc like '%lms-submissions%'))::text,'0');

-- ===== 4. A5-11 and A1-08: the dead functions are gone =====
select pg_temp.eq('homework_inbox is gone (public and private)',(select count(*) from pg_proc where proname='homework_inbox')::text,'0');
select pg_temp.eq('create_organization is gone (public and private)',(select count(*) from pg_proc where proname='create_organization')::text,'0');
select pg_temp.eq('the live homework reads and the exam reads are still there',(select count(*) from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname in ('homework_history','homework_revisions','homework_work','get_homework','homework_lifecycle'))::text,'5');

-- ===== 5. A2a-12: the two tables the dead repository wrote have no write grant for any client role =====
select pg_temp.eq('lesson_progress and media_assets: no insert, update or delete for authenticated, anon or service_role',(select count(*) from information_schema.role_table_grants where table_schema='public' and table_name in ('lesson_progress','media_assets') and grantee in ('authenticated','anon','service_role') and privilege_type in ('INSERT','UPDATE','DELETE','TRUNCATE'))::text,'0');

-- ===== 6. A3-12 and A3-09: the weekly retention prunes both student-administration tables, only rows older than a day, and its answer keeps its shape =====
insert into private.student_admin_commands(actor_id,request_id,fingerprint,result,created_at) values
 ('10000000-0000-0000-0000-000000000005','c1000000-0000-0000-0000-000000000001','old','{}',clock_timestamp()-interval '2 days'),
 ('10000000-0000-0000-0000-000000000005','c1000000-0000-0000-0000-000000000002','recent','{}',clock_timestamp()-interval '2 hours'),
 ('10000000-0000-0000-0000-000000000005','c1000000-0000-0000-0000-000000000003','edge','{}',clock_timestamp()-interval '23 hours');
insert into private.student_admin_refusals(id,actor_id,created_at) overriding system value values
 (9000000001,'10000000-0000-0000-0000-000000000005',clock_timestamp()-interval '3 days'),
 (9000000002,'10000000-0000-0000-0000-000000000005',clock_timestamp()-interval '30 minutes'),
 (9000000003,'10000000-0000-0000-0000-000000000005',clock_timestamp()-interval '25 hours');
select pg_temp.eq('premise: three command rows and three refusal rows of ours',((select count(*) from private.student_admin_commands where request_id::text like 'c1000000%')||' '||(select count(*) from private.student_admin_refusals where id between 9000000001 and 9000000003)),'3 3');
select set_config('cl.retention',private.worker_retention(true)::text,true);
select pg_temp.eq('the retention ran and finished',(current_setting('cl.retention')::jsonb->>'ran')||' '||(current_setting('cl.retention')::jsonb->>'finished'),'true true');
select pg_temp.eq('its answer still has exactly the four counts',(select string_agg(k,',' order by k) from jsonb_object_keys(current_setting('cl.retention')::jsonb->'deleted') k),'deliveries,notices,subscriptions,supportRequests');
select pg_temp.eq('A3-12 command rows older than a day are gone, newer ones stay',(select string_agg(fingerprint,',' order by fingerprint) from private.student_admin_commands where request_id::text like 'c1000000%'),'edge,recent');
select pg_temp.eq('A3-09 refusal rows older than a day are gone, newer ones stay',(select string_agg(id::text,',' order by id) from private.student_admin_refusals where id between 9000000001 and 9000000003),'9000000002');
select pg_temp.eq('the student-administration rate limit still sees the recent refusal and command (last hour and day)',((select count(*) from private.student_admin_refusals where actor_id='10000000-0000-0000-0000-000000000005' and id=9000000002 and created_at>clock_timestamp()-interval '1 hour'))::text,'1');

select count(*)::integer cleanup_tests from cl_results where passed;
rollback;
