-- Disposable local PostgreSQL only; every change rolls back. Migration 20261216120000_website_off.sql (FIX_LIST A2b-10): teacher websites,
-- custom domains and the student stage selector are off in V1. No browser role may call their functions or use the website_public schema;
-- service_role and postgres keep theirs; the restore list in the migration's header brings the old grants back exactly.
begin;
create temp table wo_results(name text primary key);
create function pg_temp.ok(v boolean,label text) returns void language plpgsql set search_path='' as $$begin
 if v is distinct from true then raise exception 'FAILED %',label; end if; insert into pg_temp.wo_results values(label);end$$;
create function pg_temp.denied(sql text,code text,label text) returns void language plpgsql set search_path='' as $$declare caught text;begin
 begin execute sql;exception when others then get stacked diagnostics caught=returned_sqlstate;end;
 if caught is distinct from code then raise exception 'FAILED % expected % got %',label,code,caught;end if;
 insert into pg_temp.wo_results values(label);end$$;
grant select,insert on wo_results to anon,authenticated,service_role;

-- Every revoked function, with a call that would run its body if the caller were allowed.
create temp table wo_fn(sig text primary key,call text,client_had_it boolean,service_keeps boolean);
insert into wo_fn values
 ('website_public.catalog(text,uuid,uuid,integer,uuid)',$$select website_public.catalog('x')$$,true,false),
 ('website_public.domain_lookup(text)',$$select website_public.domain_lookup('x.org')$$,true,false),
 ('website_public.asset(text,uuid)',$$select website_public.asset('x',gen_random_uuid())$$,true,false),
 ('public.public_teacher_catalog(text,uuid,uuid,integer,uuid)',$$select public.public_teacher_catalog('x')$$,true,true),
 ('public.resolve_teacher_website(text)',$$select public.resolve_teacher_website('x.org')$$,true,true),
 ('public.public_teacher_asset(text,uuid)',$$select public.public_teacher_asset('x',gen_random_uuid())$$,true,true),
 ('public.teacher_website_command(text,uuid,bigint,jsonb)',$$select public.teacher_website_command('draft',gen_random_uuid(),0,'{}')$$,true,true),
 ('public.set_student_stage_preference(uuid,uuid,bigint)',$$select public.set_student_stage_preference(gen_random_uuid(),gen_random_uuid(),0)$$,true,true),
 ('private.website_command(text,uuid,bigint,jsonb)',$$select private.website_command('draft',gen_random_uuid(),0,'{}')$$,true,false),
 ('private.set_student_stage_preference(uuid,uuid,bigint)',$$select private.set_student_stage_preference(gen_random_uuid(),gen_random_uuid(),0)$$,true,false);

-- Catalog state: nobody but the owner and service_role holds any of them; PUBLIC (grantee 0) holds none.
select pg_temp.ok((select count(*)=10 from wo_fn),'ten functions are listed');
select pg_temp.ok((select bool_and(not has_function_privilege('anon',sig,'execute') and not has_function_privilege('authenticated',sig,'execute')) from wo_fn),'anon and authenticated hold EXECUTE on none of the ten');
select pg_temp.ok((select bool_and(not exists(select 1 from pg_proc p,aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a where p.oid=sig::regprocedure and a.grantee=0 and a.privilege_type='EXECUTE')) from wo_fn),'PUBLIC holds EXECUTE on none of the ten');
select pg_temp.ok((select bool_and(has_function_privilege('postgres',sig,'execute')) from wo_fn),'postgres keeps EXECUTE on all ten');
select pg_temp.ok((select bool_and(has_function_privilege('service_role',sig,'execute')) from wo_fn where service_keeps),'service_role keeps EXECUTE where it had it (the five public functions)');
select pg_temp.ok((select bool_and(not has_function_privilege('service_role',sig,'execute')) from wo_fn where not service_keeps),'no grant was added: service_role still has none on the website_public and private ones');
select pg_temp.ok(not has_schema_privilege('anon','website_public','usage') and not has_schema_privilege('authenticated','website_public','usage'),'anon and authenticated have no USAGE on website_public');
select pg_temp.ok(not exists(select 1 from pg_namespace n,aclexplode(n.nspacl) a where n.nspname='website_public' and a.grantee=0),'PUBLIC has no USAGE on website_public');
select pg_temp.ok(has_schema_privilege('postgres','website_public','usage'),'postgres keeps USAGE on website_public');
select pg_temp.ok(not has_function_privilege('authenticated','public.review_website_resource(text,uuid,bigint,boolean,text,jsonb)','execute') and has_function_privilege('service_role','public.review_website_resource(text,uuid,bigint,boolean,text,jsonb)','execute'),'the review function is untouched: service_role only');

-- Untouched neighbours: the teacher academics that stay on.
select pg_temp.ok(has_function_privilege('authenticated','public.academic_command(text,uuid,uuid,bigint,jsonb)','execute') and has_function_privilege('authenticated','public.course_stage_classification(uuid)','execute')
 and has_function_privilege('authenticated','private.academic_command(text,uuid,uuid,bigint,jsonb)','execute'),'academic_command and course_stage_classification still callable by authenticated');

-- Calls: 42501 for the client roles, on each function.
do $$declare r record;begin
 for r in select * from pg_temp.wo_fn order by sig loop
  set local role anon;perform pg_temp.denied(r.call,'42501','anon: '||r.sig);reset role;
  set local role authenticated;perform pg_temp.denied(r.call,'42501','authenticated: '||r.sig);reset role;
 end loop;end$$;

-- service_role keeps its EXECUTE on the five public functions (checked above). It never had USAGE on website_public or EXECUTE on the private
-- definers, so a call through those wrappers failed for it before this migration as well; nothing was added.

-- Restore: the migration header's list, run inside this transaction, brings the callers back (the bodies are tested by the other suites).
grant usage on schema website_public to anon,authenticated;
grant execute on function website_public.catalog(text,uuid,uuid,integer,uuid),website_public.domain_lookup(text),website_public.asset(text,uuid) to anon,authenticated;
grant execute on function public.public_teacher_catalog(text,uuid,uuid,integer,uuid),public.resolve_teacher_website(text),public.public_teacher_asset(text,uuid) to anon,authenticated;
grant execute on function private.website_command(text,uuid,bigint,jsonb),private.set_student_stage_preference(uuid,uuid,bigint) to authenticated;
grant execute on function public.teacher_website_command(text,uuid,bigint,jsonb),public.set_student_stage_preference(uuid,uuid,bigint) to authenticated;
select pg_temp.ok(has_function_privilege('anon','public.public_teacher_catalog(text,uuid,uuid,integer,uuid)','execute') and has_function_privilege('anon','public.resolve_teacher_website(text)','execute') and has_function_privilege('anon','public.public_teacher_asset(text,uuid)','execute')
 and has_function_privilege('authenticated','public.teacher_website_command(text,uuid,bigint,jsonb)','execute') and has_function_privilege('authenticated','public.set_student_stage_preference(uuid,uuid,bigint)','execute')
 and has_schema_privilege('anon','website_public','usage') and not has_function_privilege('anon','public.teacher_website_command(text,uuid,bigint,jsonb)','execute'),'the restore list brings back exactly the old grants (anon: three reads, no commands)');
set local role anon;select pg_temp.ok(public.public_teacher_catalog('no-such-site') is null and public.resolve_teacher_website('no-such.org') is null,'after the restore the public reads work again');reset role;

select count(*)::integer website_off_tests from wo_results;
rollback;
