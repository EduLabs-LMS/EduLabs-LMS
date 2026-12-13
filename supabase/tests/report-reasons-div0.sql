-- Disposable local PostgreSQL only; every change rolls back. Migration 20261215120000_report_reasons_div0.sql: private.report_reasons never
-- divides by zero. Before it, on PostgreSQL 18 (the in-memory runner, PGlite 0.5.8) every call with ex_max=0 raised "division by zero"
-- (a SQL function's body is planned with its argument values as constants there); on PostgreSQL 17 it already passed. The results are the
-- same as before for every input.
begin;
create temp table rd_results(name text primary key);
create function pg_temp.ok(v boolean,label text) returns void language plpgsql set search_path='' as $$begin
 if v is distinct from true then raise exception 'FAILED %',label; end if; insert into pg_temp.rd_results values(label);end$$;

-- Called with constants (the planner evaluates an immutable function with constant arguments at plan time).
select pg_temp.ok(private.report_reasons(1,1,0,0,0,0,'{}')='[]'::jsonb,'no exam (ex_max 0), nothing missed: no reason, no error');
select pg_temp.ok(private.report_reasons(3,0,0,0::numeric,0::numeric,0,'{}'::text[])='[{"n":3,"code":"missed_sessions"}]'::jsonb,'no exam, three missed: only the missed sessions');
select pg_temp.ok(private.report_reasons(0,0,2,0,0,1,array['Quiz'])='[{"n":2,"code":"homework_missing"},{"code":"exam_absent","title":"Quiz"}]'::jsonb,'no marked exam, absent from one: no exam percentage');
select pg_temp.ok(private.report_reasons(1,1,0,10,2,0,'{}')='[{"pct":20,"code":"exams_low"}]'::jsonb,'a marked exam below half: its percentage, as before');
select pg_temp.ok(private.report_reasons(1,1,0,10,5,0,'{}')='[]'::jsonb,'exactly half is not low');

-- Called per row, as private.report_group and the other report reads call it.
create temp table rd_rows(n int,a int,b int,c int,d numeric,e numeric,f int,want jsonb);
insert into rd_rows values(1,1,1,0,0,0,0,'[]'),(2,3,0,0,0,0,0,'[{"n":3,"code":"missed_sessions"}]'),(3,1,1,0,10,2,0,'[{"pct":20,"code":"exams_low"}]'),(4,0,0,0,0,0,0,'[]');
select pg_temp.ok((select bool_and(private.report_reasons(a,b,c,d,e,f,'{}')=want) and count(*)=4 from rd_rows),'per row, ex_max 0 among them: every row as expected, no error');

select pg_temp.ok((select prosrc like '%/nullif(ex_max,0)%' and provolatile='i' and proconfig=array['search_path=""'] from pg_proc where oid='private.report_reasons(integer,integer,integer,numeric,numeric,integer,text[])'::regprocedure),
 'the divisor is nullif(ex_max,0); still immutable with the empty search path');
select pg_temp.ok(not has_function_privilege('anon','private.report_reasons(integer,integer,integer,numeric,numeric,integer,text[])','execute')
 and not has_function_privilege('authenticated','private.report_reasons(integer,integer,integer,numeric,numeric,integer,text[])','execute'),'privileges unchanged: no client may call it');

select count(*)::integer report_reasons_div0_tests from rd_results;
rollback;
