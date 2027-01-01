-- Rate limits in the database (20261231200000_rate_limits.sql). Disposable local PostgreSQL only; every change rolls back; synthetic data only.
-- Who may call it, what it stores, the counting of one session, and the weekly clean-up. Two sessions at once and real time are scripts/rate-limits-concurrency.cjs.
begin;
create temp table rl_results(label text primary key);grant select,insert on rl_results to public;
create function pg_temp.ok(v boolean,label text) returns void language plpgsql as $$begin if v is distinct from true then raise exception 'FAILED %',label;end if;insert into pg_temp.rl_results values(label);end$$;
create function pg_temp.denied(sql text,code text,label text) returns void language plpgsql as $$declare caught text;begin begin execute sql;exception when others then get stacked diagnostics caught=returned_sqlstate;end;perform pg_temp.ok(caught is not distinct from code,label||coalesce(' ['||caught||']',' [no error]'));end$$;
create function pg_temp.h(t text) returns text language sql immutable as $$select encode(sha256(convert_to('rate-limits:'||t,'utf8')),'hex')$$;
-- As the app calls it. The body runs as the limiter role.
create function pg_temp.take(t text,lim integer default 3,ms bigint default 60000) returns integer language sql as $$select public.rate_limit_take(pg_temp.h(t),lim,ms)$$;

-- ===== 1. Closed to everybody but the limiter role =====
select pg_temp.ok((select bool_and(has_function_privilege('edulabs_limiter',f,'execute') and not has_function_privilege('anon',f,'execute') and not has_function_privilege('authenticated',f,'execute') and not has_function_privilege('service_role',f,'execute'))
 from unnest(array['private.rate_limit_take(text,integer,bigint)','public.rate_limit_take(text,integer,bigint)','private.rate_limit_release(text)','public.rate_limit_release(text)']) f),'only the limiter role runs the two functions');
select pg_temp.ok((select bool_and(not has_table_privilege(r,'private.rate_limit_buckets','select,insert,update,delete,truncate')) from unnest(array['anon','authenticated','service_role','edulabs_limiter']) r),'no role touches the table, the limiter included');
select pg_temp.ok((select relrowsecurity from pg_class where oid='private.rate_limit_buckets'::regclass),'row level security is on');
select pg_temp.ok((select not rolcanlogin and not rolsuper and not rolinherit and not rolbypassrls and not rolcreaterole and not rolcreatedb from pg_roles where rolname='edulabs_limiter') and not exists(select 1 from pg_auth_members where member='edulabs_limiter'::regrole),'the role cannot sign in by itself and is a member of nothing');
select pg_temp.ok((select count(*)=0 from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname in ('public','private') and c.relkind in ('r','v','m','p') and has_table_privilege('edulabs_limiter',c.oid,'select,insert,update,delete')),'it reads and writes no table or view');
select pg_temp.ok((select array_agg(p.oid::regprocedure::text order by p.oid::regprocedure::text collate "C")=array['private.rate_limit_release(text)','private.rate_limit_take(text,integer,bigint)','rate_limit_release(text)','rate_limit_take(text,integer,bigint)'] from pg_proc p where p.pronamespace in ('public'::regnamespace,'private'::regnamespace) and has_function_privilege('edulabs_limiter',p.oid,'execute')),'and runs these functions and nothing else');
select pg_temp.ok((select count(*)=2 and bool_and(prosecdef and proconfig=array['search_path=""','lock_timeout=3s']) from pg_proc where oid in ('private.rate_limit_take(text,integer,bigint)'::regprocedure,'private.rate_limit_release(text)'::regprocedure)),'definer, empty search path, lock_timeout 3 s');
do $$ declare r text;begin foreach r in array array['anon','authenticated','service_role'] loop
 execute 'set local role '||r;perform pg_temp.denied($q$select public.rate_limit_take(repeat('a',64),1,1000)$q$,'42501','taking is refused to '||r);perform pg_temp.denied($q$select public.rate_limit_release(repeat('a',64))$q$,'42501','giving back is refused to '||r);reset role;
end loop;end $$;

-- ===== 2. What it accepts and stores =====
set local role edulabs_limiter;
select pg_temp.denied($q$select public.rate_limit_take('person@example.test',3,60000)$q$,'22023','a readable email is not a key');
select pg_temp.denied($q$select public.rate_limit_take('203.0.113.9',3,60000)$q$,'22023','nor an address');
select pg_temp.denied($q$select public.rate_limit_take(upper(repeat('a',64)),3,60000)$q$,'22023','nor another spelling of a hash');
select pg_temp.denied($q$select public.rate_limit_take(null,3,60000)$q$,'22023','a key is required');
select pg_temp.denied($q$select public.rate_limit_take(repeat('a',64),0,60000)$q$,'22023','a limit of nothing is refused');
select pg_temp.denied($q$select public.rate_limit_take(repeat('a',64),null,60000)$q$,'22023','a limit is required');
select pg_temp.denied($q$select public.rate_limit_take(repeat('a',64),3,999)$q$,'22023','a window under a second is refused');
select pg_temp.denied($q$select public.rate_limit_take(repeat('a',64),3,null)$q$,'22023','a window is required');
select pg_temp.denied($q$select public.rate_limit_release('x')$q$,'22023','giving back needs a key too');

-- ===== 3. Counting =====
select pg_temp.ok(array[pg_temp.take('one'),pg_temp.take('one'),pg_temp.take('one')]=array[0,0,0],'three are allowed');
select pg_temp.ok(pg_temp.take('one') between 59 and 60,'the fourth is told how long to wait');
select pg_temp.ok(pg_temp.take('two')=0,'another key is separate');
reset role;
select pg_temp.ok((select taken=3 from private.rate_limit_buckets where key=decode(pg_temp.h('one'),'hex')),'a refusal is not counted');
update private.rate_limit_buckets set expires_at=expires_at-interval '30 seconds' where key=decode(pg_temp.h('one'),'hex');
set local role edulabs_limiter;
select pg_temp.ok(pg_temp.take('one') between 29 and 30,'the window does not move with refusals');
select public.rate_limit_release(pg_temp.h('one'));
select pg_temp.ok(pg_temp.take('one')=0 and pg_temp.take('one')>0,'one given back is one more, once');
select public.rate_limit_release(pg_temp.h('never'));
reset role;
select pg_temp.ok(not exists(select 1 from private.rate_limit_buckets where key=decode(pg_temp.h('never'),'hex')),'giving back a key nobody took writes nothing');
update private.rate_limit_buckets set expires_at=clock_timestamp()-interval '1 millisecond' where key=decode(pg_temp.h('one'),'hex');
set local role edulabs_limiter;
select public.rate_limit_release(pg_temp.h('one'));
select pg_temp.ok(array[pg_temp.take('one'),pg_temp.take('one'),pg_temp.take('one')]=array[0,0,0] and pg_temp.take('one')>0,'a finished window starts again with the whole limit, and a late give-back does not add to it');
reset role;

-- ===== 4. The weekly clean-up =====
update private.rate_limit_buckets set expires_at=clock_timestamp()-interval '1 second' where key=decode(pg_temp.h('two'),'hex');
insert into private.rate_limit_buckets(key,taken,expires_at) select sha256(convert_to('rl-old-'||n,'utf8')),1,now()-interval '1 day' from generate_series(1,1500) n;
update private.worker_state set in_progress=false,last_finished_at=null where task='retention';
select set_config('rl.first',private.worker_retention(true)::text,true);
select pg_temp.ok(not (current_setting('rl.first')::jsonb->>'finished')::boolean and (select count(*)=501 from private.rate_limit_buckets where expires_at<=clock_timestamp()),'one call deletes one batch of 1,000 and keeps the pass open');
select set_config('rl.second',private.worker_retention(true)::text,true); -- its own statement: the check below must see what it deleted
select pg_temp.ok((current_setting('rl.second')::jsonb->>'finished')::boolean and not exists(select 1 from private.rate_limit_buckets where expires_at<=clock_timestamp()),'the next one finishes');
select pg_temp.ok((select taken=3 from private.rate_limit_buckets where key=decode(pg_temp.h('one'),'hex')),'a running window is kept');
select count(*) rate_limits_tests from rl_results;
rollback;
