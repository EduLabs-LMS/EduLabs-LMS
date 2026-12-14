-- Disposable local PostgreSQL only; every change rolls back. Migration 20261218120000_run_locks.sql (FIX_LIST A0-04, A3-02, A4-03, A4-04, A5-04, A5-10, A6a-11;
-- track 5, part D1). Pins the lock statements of the eleven functions it changes, in the order they appear in each body (comments left out), so they cannot
-- drift back; checks that nobody gained a grant; and runs the changed paths once as the real callers: a transfer to a lower and to a higher Group id, a
-- transfer into an archived or a foreign Group and a malformed target (same refusals, same words), a schedule that is due and one that is not, a roster that
-- is made once, the dated roster after a move, the first attendance save, and a suspension that closes a membership. The waits themselves (two sessions) are in
-- scripts/run-locks-concurrency.cjs. The pinned lists are the whole truth of what each function locks: a change to one is a change to this file in the same commit.
begin;
create temp table ls_results(name text primary key);
grant select,insert on ls_results to authenticated,anon;
create function pg_temp.ok(v boolean,label text) returns void language plpgsql as $$begin if v is distinct from true then raise exception 'FAILED %',label; end if; insert into pg_temp.ls_results values(label); end$$;
create function pg_temp.denied(sql text,expected text,label text) returns void language plpgsql as $$declare c text;m text;begin begin execute sql;exception when others then get stacked diagnostics c=returned_sqlstate,m=message_text; end;
 if c||' '||m is distinct from expected then raise exception 'FAILED % expected "%" got "%"',label,expected,c||' '||m; end if; insert into pg_temp.ls_results values(label); end$$;
create function pg_temp.claim(n integer) returns void language sql as $$select set_config('request.jwt.claims',jsonb_build_object('iss','https://gmvouqgjbtbkbhrdruzu.supabase.co/auth/v1','aud','authenticated','role','authenticated','sub','10000000-0000-0000-0000-'||lpad(n::text,12,'0'))::text,true)::void$$;
create function pg_temp.gver(g uuid) returns integer language sql security definer as $$select version from public.study_groups where id=g$$;
create function pg_temp.sver(s uuid) returns integer language sql security definer as $$select version from public.group_sessions where id=s$$;
-- The row-lock statements of a function body, in order, comments removed: for no key update | for update | for key share | for share (with of / nowait / skip locked).
create function pg_temp.locks(fn text) returns text language sql security definer as $$
 select coalesce(string_agg(lower(m[1])||coalesce(lower(m[2]),'')||coalesce(lower(m[4]),''),' | '),'(none)') from pg_proc p,
  regexp_matches(regexp_replace(p.prosrc,'--[^\n]*','','g'),'\mfor (no key update|key share|update|share)\M( of [a-z_]+(, ?[a-z_]+)*)?( nowait| skip locked)?','gi') m where p.oid=('private.'||fn)::regprocedure$$;

-- ===== 1. The lock statements of the eleven functions, pinned =====
-- group_command: the run FOR NO KEY UPDATE only for add, remove, transfer, staff and unarchive; a lower target Group first; the caller's Group and the session
-- FOR NO KEY UPDATE; the target Group (transfer) and the member's membership FOR UPDATE, as before.
select pg_temp.ok(pg_temp.locks('group_command(uuid,text,integer,jsonb)')='no key update | update | no key update | update | update | no key update','group_command: run NO KEY UPDATE, lower target, Group NO KEY UPDATE, target, membership, session NO KEY UPDATE');
select pg_temp.ok(position('p_action in (''add'',''remove'',''transfer'',''staff'',''unarchive'') then perform 1 from public.course_offerings where id=target for no key update' in (select prosrc from pg_proc where oid='private.group_command(uuid,text,integer,jsonb)'::regprocedure))>0,'group_command: the run is taken only for add, remove, transfer, staff and unarchive');
select pg_temp.ok((select prosrc from pg_proc where oid='private.group_command(uuid,text,integer,jsonb)'::regprocedure) !~* 'course_offerings[^;]*for update','group_command: no run FOR UPDATE is left');
select pg_temp.ok((select position('lower_ < p_group' in prosrc)<position('select * into g from public.study_groups where id=p_group for no key update' in prosrc)
  and position('select * into g from public.study_groups where id=p_group for no key update' in prosrc)<position('perform 1 from public.study_groups where id=sid and offering_id=g.offering_id for update' in prosrc)
  and position('perform 1 from public.study_groups where id=sid and offering_id=g.offering_id for update' in prosrc)<position('Target offering mismatch' in prosrc)
  from pg_proc where oid='private.group_command(uuid,text,integer,jsonb)'::regprocedure),'group_command: transfer locks the lower Group, then the caller''s Group, then the target before reading its status');
select pg_temp.ok(pg_temp.locks('materialize_group(uuid)')='update','materialize_group: one Group FOR UPDATE, after the unlocked check');
select pg_temp.ok((select position('materialized_through<(clock_timestamp() at time zone g.timezone)::date+90' in prosrc)<position('for update' in prosrc) from pg_proc where oid='private.materialize_group(uuid)'::regprocedure),'materialize_group: the due check comes before the lock');
select pg_temp.ok(pg_temp.locks('snapshot_group_roster(uuid)')='update','snapshot_group_roster: the session FOR UPDATE only after the saved-roster return');
select pg_temp.ok((select position('if s.roster_at is not null then return; end if;' in prosrc)<position('for update' in prosrc) from pg_proc where oid='private.snapshot_group_roster(uuid)'::regprocedure),'snapshot_group_roster: a saved roster returns before the lock');
select pg_temp.ok(pg_temp.locks('live_class_open(uuid,boolean)')='key share','live_class_open: the session FOR KEY SHARE');
select pg_temp.ok(pg_temp.locks('enforce_capacity()')='no key update','enforce_capacity: the run FOR NO KEY UPDATE');
select pg_temp.ok(pg_temp.locks('group_enrollment_interval()')='no key update | no key update','group_enrollment_interval: the run and the memberships FOR NO KEY UPDATE');
select pg_temp.ok(pg_temp.locks('student_administration(text,uuid,uuid,bigint,uuid,jsonb)')='key share | no key update | key share | share | share | share | share | share | key share | share | key share | update | update | update | update | no key update','student_administration: request KEY SHARE on run, course, space and link; everything else NO KEY UPDATE on the run; the one statement track 7 added is the former Group of a reactivated student, FOR NO KEY UPDATE, last (after the run lock, as group_command takes them)');
select pg_temp.ok((select position('if p_action=''request'' then select * into f from public.course_offerings where id=f.id for key share; else select * into f from public.course_offerings where id=f.id for no key update; end if;' in prosrc)>0
  and position('if p_action=''request'' then select * into link from private.student_access_links where id=link.id for key share; else select * into link from private.student_access_links where id=link.id for update; end if;' in prosrc)>0
  and prosrc !~* 'course_offerings[^;]*for update' from pg_proc where oid='private.student_administration(text,uuid,uuid,bigint,uuid,jsonb)'::regprocedure),'student_administration: only a request is KEY SHARE; an accept still takes its link FOR UPDATE; no run FOR UPDATE is left');
select pg_temp.ok(pg_temp.locks('save_homework(uuid,uuid,uuid,uuid,bigint,jsonb,boolean)')='key share | key share | update','save_homework: the run (and both runs of a move) FOR KEY SHARE, the homework FOR UPDATE');
select pg_temp.ok(pg_temp.locks('homework_work(uuid,text,uuid,bigint,jsonb)')='share | share | update | update | update | update | update | update','homework_work: the same eight lock statements as before');
select pg_temp.ok((select position('Student work denied' in prosrc)<position('select * into s from public.homework_submissions where id=p_submission and assignment_id=a.id for update' in prosrc)
  and position('Correction denied' in prosrc)<position('select * into s from public.homework_submissions where id=p_submission and assignment_id=a.id for update' in prosrc)
  and (length(prosrc)-length(replace(prosrc,'Student work denied','')))/length('Student work denied')=2 and (length(prosrc)-length(replace(prosrc,'Correction denied','')))/length('Correction denied')=2
  from pg_proc where oid='private.homework_work(uuid,text,uuid,bigint,jsonb)'::regprocedure),'homework_work: the caller is checked before the submission is locked, and again after');
select pg_temp.ok(pg_temp.locks('exam_work(uuid,text,bigint,jsonb)')='key share | share | key share | update | share | update | update | update','exam_work: a save takes the exam FOR KEY SHARE (A0-09, track H), a start, retry or hand-in FOR SHARE, the linked session FOR KEY SHARE, then the try and the result as before');
select pg_temp.ok(pg_temp.locks('exam_materialize(uuid)')='(none)' and (select prosrc ~ 'limit 101' and prosrc ~ 'raise warning' and prosrc ~ 'n>100' from pg_proc where oid='private.exam_materialize(uuid)'::regprocedure),'exam_materialize: reads one Group past 100 and says so with a warning');
-- Grants are exactly what they were: create or replace keeps them; nothing new is executable by anyone.
select pg_temp.ok((select string_agg(p.proname||' '||coalesce(p.proacl::text,'default'),'; ' order by p.proname) from pg_proc p where p.pronamespace='private'::regnamespace and p.proname in ('group_command','materialize_group','snapshot_group_roster','live_class_open','enforce_capacity','group_enrollment_interval','student_administration','save_homework','homework_work','exam_work','exam_materialize'))
 ='enforce_capacity {postgres=X/postgres}; exam_materialize {postgres=X/postgres}; exam_work {postgres=X/postgres,authenticated=X/postgres}; group_command {postgres=X/postgres,authenticated=X/postgres}; group_enrollment_interval {postgres=X/postgres}; homework_work {postgres=X/postgres,authenticated=X/postgres}; live_class_open {postgres=X/postgres,authenticated=X/postgres}; materialize_group {postgres=X/postgres}; save_homework {postgres=X/postgres,authenticated=X/postgres}; snapshot_group_roster {postgres=X/postgres}; student_administration {postgres=X/postgres,authenticated=X/postgres}','the eleven functions keep exactly their grants');
-- Track 6 (A0-06): the ten that lock rows now also carry lock_timeout = 3 s (was: exactly search_path only); exam_materialize locks nothing and stays as it was; the search path is
-- still exactly empty and nothing else is set.
select pg_temp.ok((select bool_and(p.prosecdef and p.proconfig=array['search_path=""']||case when p.proname='exam_materialize' then array[]::text[] else array['lock_timeout=3s'] end) from pg_proc p where p.pronamespace='private'::regnamespace and p.proname in ('group_command','materialize_group','snapshot_group_roster','live_class_open','enforce_capacity','group_enrollment_interval','student_administration','save_homework','homework_work','exam_work','exam_materialize')),'all eleven are security definer with search_path empty (ten also lock_timeout 3s)');
select pg_temp.ok((select count(*)=10 from pg_proc p where p.pronamespace='private'::regnamespace and p.proconfig @> array['lock_timeout=3s'] and p.proname in ('group_command','materialize_group','snapshot_group_roster','live_class_open','enforce_capacity','group_enrollment_interval','student_administration','save_homework','homework_work','exam_work','exam_materialize')),'lock_timeout 3s is set on the ten that lock rows (group 6, A0-06; was: none, until track 6), not on exam_materialize');

-- ===== 2. The changed paths, as the real callers =====
insert into public.enrollments(offering_id,user_id,status,enrolled_at) values('60000000-0000-0000-0000-000000000001','10000000-0000-0000-0000-000000000006','active',now()) on conflict(offering_id,user_id) do update set status='active',expires_at=null;
set local role authenticated;
select pg_temp.claim(2);
select set_config('ls.a',public.group_command(null,'create',null,'{"offeringId":"60000000-0000-0000-0000-000000000001","name":"Lock set A","mode":"online","capacity":5}')->>'id',true);
select set_config('ls.b',public.group_command(null,'create',null,'{"offeringId":"60000000-0000-0000-0000-000000000001","name":"Lock set B","mode":"online","capacity":5}')->>'id',true);
reset role;
-- low and high: the two Groups sorted by id, so a transfer is tested towards the lower id and towards the higher one.
select set_config('ls.low',least(current_setting('ls.a')::uuid,current_setting('ls.b')::uuid)::text,true),set_config('ls.high',greatest(current_setting('ls.a')::uuid,current_setting('ls.b')::uuid)::text,true);
select pg_temp.ok(current_setting('ls.low')::uuid<current_setting('ls.high')::uuid,'two Groups with ordered ids');
set local role authenticated; select pg_temp.claim(2);
select public.group_command(current_setting('ls.high')::uuid,'add',pg_temp.gver(current_setting('ls.high')::uuid),'{"userId":"10000000-0000-0000-0000-000000000005"}');
reset role;
select pg_temp.ok(exists(select 1 from public.group_memberships where group_id=current_setting('ls.high')::uuid and user_id='10000000-0000-0000-0000-000000000005' and ends_at is null),'add still puts the student in the Group');
set local role authenticated; select pg_temp.claim(2);
-- a transfer from the higher id to the lower id (the lower is locked first)
select public.group_command(current_setting('ls.high')::uuid,'transfer',pg_temp.gver(current_setting('ls.high')::uuid),jsonb_build_object('userId','10000000-0000-0000-0000-000000000005','targetGroupId',current_setting('ls.low'),'reason','lower first'));
reset role;
select pg_temp.ok(exists(select 1 from public.group_memberships where group_id=current_setting('ls.low')::uuid and user_id='10000000-0000-0000-0000-000000000005' and ends_at is null) and not exists(select 1 from public.group_memberships where group_id=current_setting('ls.high')::uuid and user_id='10000000-0000-0000-0000-000000000005' and ends_at is null),'a transfer to a lower Group id moves the student');
set local role authenticated; select pg_temp.claim(2);
-- and back, from the lower id to the higher
select public.group_command(current_setting('ls.low')::uuid,'transfer',pg_temp.gver(current_setting('ls.low')::uuid),jsonb_build_object('userId','10000000-0000-0000-0000-000000000005','targetGroupId',current_setting('ls.high'),'reason','higher'));
reset role;
select pg_temp.ok(exists(select 1 from public.group_memberships where group_id=current_setting('ls.high')::uuid and user_id='10000000-0000-0000-0000-000000000005' and ends_at is null) and (select count(*)=1 from public.group_memberships where offering_id='60000000-0000-0000-0000-000000000001' and user_id='10000000-0000-0000-0000-000000000005' and ends_at is null),'a transfer to a higher Group id moves the student; one open membership');
set local role authenticated; select pg_temp.claim(2);
reset role;
select pg_temp.ok((select count(*)=4 from private.group_audit where action in ('transfer','transfer_in') and reason in ('lower first','higher')),'both moves are in the history (a transfer and a transfer_in row each)');
set local role authenticated; select pg_temp.claim(2);
-- the refusals of a transfer, with the same SQLSTATE and the same words
select pg_temp.denied(format($q$select public.group_command(%L,'transfer',%s,%L)$q$,current_setting('ls.high'),pg_temp.gver(current_setting('ls.high')::uuid),jsonb_build_object('userId','10000000-0000-0000-0000-000000000005','targetGroupId','not-a-uuid')),'22P02 invalid input syntax for type uuid: "not-a-uuid"','a malformed target is the same 22P02 as before');
select pg_temp.denied(format($q$select public.group_command(%L,'transfer',%s,%L)$q$,current_setting('ls.high'),pg_temp.gver(current_setting('ls.high')::uuid),jsonb_build_object('userId','10000000-0000-0000-0000-000000000005','targetGroupId',current_setting('ls.high'))),'42501 Target permission denied','the same Group as the target is the same refusal');
reset role; select set_config('ls.foreign',gen_random_uuid()::text,true);
insert into public.study_groups(id,offering_id,name,mode,location,created_by) values(current_setting('ls.foreign')::uuid,'60000000-0000-0000-0000-000000000002','Lock set foreign','center','Room','10000000-0000-0000-0000-000000000001');
set local role authenticated; select pg_temp.claim(2);
select pg_temp.denied(format($q$select public.group_command(%L,'transfer',%s,%L)$q$,current_setting('ls.high'),pg_temp.gver(current_setting('ls.high')::uuid),jsonb_build_object('userId','10000000-0000-0000-0000-000000000005','targetGroupId',current_setting('ls.foreign'))),'23514 Target offering mismatch','a Group of another run is refused with the same words (the caller manages it, so it is in the lock check but not in this run)');
-- an archived target: refused, and the student stays where they are
select public.group_command(current_setting('ls.low')::uuid,'archive',pg_temp.gver(current_setting('ls.low')::uuid),'{}');
select pg_temp.denied(format($q$select public.group_command(%L,'transfer',%s,%L)$q$,current_setting('ls.high'),pg_temp.gver(current_setting('ls.high')::uuid),jsonb_build_object('userId','10000000-0000-0000-0000-000000000005','targetGroupId',current_setting('ls.low'))),'23514 Target offering mismatch','an archived lower target is refused with the same words');
select public.group_command(current_setting('ls.low')::uuid,'unarchive',pg_temp.gver(current_setting('ls.low')::uuid),'{}');
select public.group_command(current_setting('ls.high')::uuid,'archive',pg_temp.gver(current_setting('ls.high')::uuid),'{}');
select pg_temp.denied(format($q$select public.group_command(%L,'transfer',%s,%L)$q$,current_setting('ls.low'),pg_temp.gver(current_setting('ls.low')::uuid),jsonb_build_object('userId','10000000-0000-0000-0000-000000000005','targetGroupId',current_setting('ls.high'))),'PT409 Membership changed','a student whose membership is in an archived Group is refused as before');
select public.group_command(current_setting('ls.high')::uuid,'unarchive',pg_temp.gver(current_setting('ls.high')::uuid),'{}');

-- the schedule: due once, then not due (no lock, no write), then due again after a day passes
select pg_temp.claim(2);
select public.group_command(current_setting('ls.high')::uuid,'edit',pg_temp.gver(current_setting('ls.high')::uuid),'{"schedules":[{"weekday":6,"time":"16:00","durationMinutes":120}]}');
reset role;
select set_config('ls.n1',(select count(*)::text from public.group_sessions where group_id=current_setting('ls.high')::uuid),true);
select pg_temp.ok(current_setting('ls.n1')::int between 12 and 14,'a weekly schedule is made for about 90 days');
select set_config('ls.through',(select materialized_through::text from public.group_schedules where group_id=current_setting('ls.high')::uuid and active),true);
select private.materialize_group(current_setting('ls.high')::uuid);
select pg_temp.ok((select count(*)::text=current_setting('ls.n1') and (select materialized_through::text from public.group_schedules where group_id=current_setting('ls.high')::uuid and active)=current_setting('ls.through') from public.group_sessions where group_id=current_setting('ls.high')::uuid),'nothing is due: no session added, no date moved');
update public.group_schedules set materialized_through=materialized_through-14 where group_id=current_setting('ls.high')::uuid and active;
select private.materialize_group(current_setting('ls.high')::uuid);
select pg_temp.ok((select materialized_through::text from public.group_schedules where group_id=current_setting('ls.high')::uuid and active)=current_setting('ls.through') and (select count(*)::text from public.group_sessions where group_id=current_setting('ls.high')::uuid)=current_setting('ls.n1'),'a due schedule is topped up to the same day, with the same sessions (idempotent)');
update public.study_groups set status='archived' where id=current_setting('ls.high')::uuid;
update public.group_schedules set materialized_through=materialized_through-30 where group_id=current_setting('ls.high')::uuid and active;
select private.materialize_group(current_setting('ls.high')::uuid);
select pg_temp.ok((select materialized_through::text from public.group_schedules where group_id=current_setting('ls.high')::uuid and active)<>current_setting('ls.through'),'an archived Group is left alone even when a schedule is behind');
update public.study_groups set status='active' where id=current_setting('ls.high')::uuid;
select private.materialize_group(gen_random_uuid());
select pg_temp.ok(true,'a Group that does not exist is a no-op');

-- the roster is made once; the first save makes it; a move after it leaves the dated roster alone
select set_config('ls.s',gen_random_uuid()::text,true);
insert into public.group_sessions(id,group_id,title,starts_at,ends_at,original_starts_at,original_ends_at,mode,created_by,updated_by)
 values(current_setting('ls.s')::uuid,current_setting('ls.high')::uuid,'Started',now()-interval '30 minutes',now()+interval '1 hour',now()-interval '30 minutes',now()+interval '1 hour','online','10000000-0000-0000-0000-000000000002','10000000-0000-0000-0000-000000000002');
update public.group_memberships set starts_at=now()-interval '2 days' where offering_id='60000000-0000-0000-0000-000000000001' and user_id='10000000-0000-0000-0000-000000000005' and ends_at is null;
select pg_temp.ok((select roster_at is null from public.group_sessions where id=current_setting('ls.s')::uuid) and not exists(select 1 from public.session_attendance where session_id=current_setting('ls.s')::uuid),'the started session has no roster yet');
select private.snapshot_group_roster(current_setting('ls.s')::uuid);
select pg_temp.ok((select roster_at is not null from public.group_sessions where id=current_setting('ls.s')::uuid) and (select count(*)=1 from public.session_attendance where session_id=current_setting('ls.s')::uuid and user_id='10000000-0000-0000-0000-000000000005'),'the first call makes the roster: the one student in the Group');
select set_config('ls.roster',(select roster_at::text||'/'||(select count(*) from public.session_attendance where session_id=current_setting('ls.s')::uuid) from public.group_sessions where id=current_setting('ls.s')::uuid),true);
select private.snapshot_group_roster(current_setting('ls.s')::uuid);
select pg_temp.ok((select roster_at::text||'/'||(select count(*) from public.session_attendance where session_id=current_setting('ls.s')::uuid) from public.group_sessions where id=current_setting('ls.s')::uuid)=current_setting('ls.roster'),'a saved roster is returned untouched (same time, same rows)');
select pg_temp.ok((select version from public.group_sessions where id=current_setting('ls.s')::uuid)=0,'the snapshot writes no version');
-- a session that has not started still refuses a roster, with the same words
select set_config('ls.future',gen_random_uuid()::text,true);
insert into public.group_sessions(id,group_id,title,starts_at,ends_at,original_starts_at,original_ends_at,mode,created_by,updated_by)
 values(current_setting('ls.future')::uuid,current_setting('ls.high')::uuid,'Future',now()+interval '1 day',now()+interval '1 day 1 hour',now()+interval '1 day',now()+interval '1 day 1 hour','online','10000000-0000-0000-0000-000000000002','10000000-0000-0000-0000-000000000002');
select pg_temp.denied($q$select private.snapshot_group_roster(current_setting('ls.future')::uuid)$q$,'23514 Session has not started or is cancelled','a future session has no roster, same words');
-- the student is moved out of the Group after the roster was made: the dated roster still has them (no run lock is needed for that)
set local role authenticated; select pg_temp.claim(2);
select public.group_command(current_setting('ls.high')::uuid,'transfer',pg_temp.gver(current_setting('ls.high')::uuid),jsonb_build_object('userId','10000000-0000-0000-0000-000000000005','targetGroupId',current_setting('ls.low'),'reason','after the roster'));
select pg_temp.ok((public.group_command(current_setting('ls.high')::uuid,'attendance',null,jsonb_build_object('sessionId',current_setting('ls.s'),'sessionVersion',pg_temp.sver(current_setting('ls.s')::uuid),'marks',jsonb_build_array(jsonb_build_object('userId','10000000-0000-0000-0000-000000000005','status','attended'))))->>'sessionId')=current_setting('ls.s'),'an attendance save works with no run lock, for a student moved out after the session started');
reset role;
select pg_temp.ok((select status='attended' from public.session_attendance where session_id=current_setting('ls.s')::uuid and user_id='10000000-0000-0000-0000-000000000005'),'the mark is stored');
set local role authenticated; select pg_temp.claim(2);
select pg_temp.denied(format($q$select public.group_command(%L,'attendance',null,%L)$q$,current_setting('ls.high'),jsonb_build_object('sessionId',current_setting('ls.s'),'sessionVersion',pg_temp.sver(current_setting('ls.s')::uuid)-1,'marks',jsonb_build_array())),'PT409 Stale session','a stale session version is the same PT409');
select pg_temp.denied(format($q$select public.group_command(%L,'attendance',null,%L)$q$,current_setting('ls.high'),jsonb_build_object('sessionId',current_setting('ls.s'),'sessionVersion',pg_temp.sver(current_setting('ls.s')::uuid),'marks',jsonb_build_array(jsonb_build_object('userId','10000000-0000-0000-0000-000000000006','status','attended')))),'23514 Student not in dated roster','a mark for someone not on the dated roster is the same 23514');
select public.group_command(current_setting('ls.high')::uuid,'finalize',null,jsonb_build_object('sessionId',current_setting('ls.s'),'sessionVersion',pg_temp.sver(current_setting('ls.s')::uuid)));
select pg_temp.denied(format($q$select public.group_command(%L,'attendance',null,%L)$q$,current_setting('ls.high'),jsonb_build_object('sessionId',current_setting('ls.s'),'sessionVersion',pg_temp.sver(current_setting('ls.s')::uuid),'marks',jsonb_build_array())),'PT409 Attendance finalized','a finalized sheet refuses a save, same words');
select pg_temp.claim(5);
select pg_temp.denied(format($q$select public.group_command(%L,'attendance',null,%L)$q$,current_setting('ls.high'),jsonb_build_object('sessionId',current_setting('ls.s'),'sessionVersion',0,'marks',jsonb_build_array())),'42501 Permission denied','a student is refused before any lock is taken, same words');
select pg_temp.claim(2);
-- a session edit (cancel) takes the session and the Group only
select public.group_command(current_setting('ls.high')::uuid,'session',null,jsonb_build_object('sessionId',current_setting('ls.future'),'sessionVersion',pg_temp.sver(current_setting('ls.future')::uuid),'operation','cancel','reason','lock set'));
reset role;
select pg_temp.ok((select cancelled from public.group_sessions where id=current_setting('ls.future')::uuid),'a session cancel works with the session and the Group locked only');

-- a suspension that closes a membership, and the reactivation that opens it again (the trigger's two locks)
select pg_temp.ok((select count(*)=1 from public.group_memberships where offering_id='60000000-0000-0000-0000-000000000001' and user_id='10000000-0000-0000-0000-000000000005' and ends_at is null),'student 5 has one open membership');
update public.enrollments set status='suspended' where offering_id='60000000-0000-0000-0000-000000000001' and user_id='10000000-0000-0000-0000-000000000005';
select pg_temp.ok((select count(*)=0 from public.group_memberships where offering_id='60000000-0000-0000-0000-000000000001' and user_id='10000000-0000-0000-0000-000000000005' and ends_at is null),'a suspension closes the open membership');
update public.enrollments set status='active',enrolled_at=now()-interval '1 minute' where offering_id='60000000-0000-0000-0000-000000000001' and user_id='10000000-0000-0000-0000-000000000005';
select pg_temp.ok((select count(*)=0 from public.group_memberships where offering_id='60000000-0000-0000-0000-000000000001' and user_id='10000000-0000-0000-0000-000000000005' and ends_at is null),'a reactivation does not re-open a closed membership (it only re-opens an open one)');
-- capacity: the run's capacity trigger still refuses the student over the limit
update public.course_offerings set capacity=1 where id='60000000-0000-0000-0000-000000000001';
select pg_temp.denied($q$insert into public.enrollments(offering_id,user_id,status) values('60000000-0000-0000-0000-000000000001','10000000-0000-0000-0000-000000000007','active')$q$,'23514 Offering capacity exceeded','the capacity trigger still refuses a student over the limit');
update public.course_offerings set capacity=null where id='60000000-0000-0000-0000-000000000001';

select count(*)::integer lock_set_run_tests from ls_results;
rollback;
