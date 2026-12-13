-- Reports: private.report_reasons never divides by zero (fix, 2026-12-13). DRAFT: not applied anywhere; the owner's chat reviews it and applies
-- it on dev. Applied after the latest migration on its branch; no earlier migration is edited.
--
-- private.report_reasons (20261118120000_reports_last_4_weeks.sql) computes the exam percentage in a UNION branch guarded only by
-- "where ex_max>0". It is an immutable SQL function; PostgreSQL 18 plans a SQL function's body with the argument values as constants and
-- folds round(100.0*ex_score/ex_max) before the WHERE is applied, so every student with no marked exam (ex_max=0) raises "division by zero"
-- and private.report_group, report_students and the Reports reads fail. PostgreSQL 17 plans it with parameters and is not affected.
-- The body below is the 20261118120000 body byte for byte with one change: the divisor is nullif(ex_max,0). The WHERE still drops the branch
-- when ex_max is 0, so every result is the same; create or replace keeps the existing owner and grants.
begin;

create or replace function private.report_reasons(att_total integer,att_present integer,hw_missing integer,ex_max numeric,ex_score numeric,ex_absent integer,titles text[]) returns jsonb language sql immutable set search_path='' as $$
 select coalesce(jsonb_agg(q.r order by q.o),'[]'::jsonb) from (
  select 1 o,jsonb_build_object('code','missed_sessions','n',att_total-att_present) r where att_total-att_present>=2
  union all select 2,jsonb_build_object('code','homework_missing','n',hw_missing) where hw_missing>=2
  union all select 3,jsonb_build_object('code','exams_low','pct',round(100.0*ex_score/nullif(ex_max,0))) where ex_max>0 and ex_score*2<ex_max
  union all select 3+x.i::integer,jsonb_build_object('code','exam_absent','title',x.t) from unnest(titles) with ordinality x(t,i) where ex_absent>0 and x.i<=3
 ) q
$$;

notify pgrst,'reload schema';

commit;
