-- Disposable local PostgreSQL only. Synthetic verified-gateway claims (Firebase identities, non-UUID subjects); every change rolls back; no real account.
-- Covers moving a student between Groups (group_command's unchanged 'transfer' action) and migration 20261214120000_student_move.sql:
-- the read "where can this student go?" (public.group_move_targets: who may call it, what it lists, the counts, its privileges), every refusal of a
-- move, the move itself (both versions, the history rows, the reason), a repeated move, what a move does to the student's other things (past
-- attendance, upcoming Sessions and Take attendance, a per-Group exam window and a try in progress, homework, the live class, reports, notices,
-- capacity), and demo seed 11 (Fill, Clear).
begin;
create temp table gm_results(name text primary key);
create temp table gm_users(label text primary key,id uuid not null);
create temp table gm_ids(label text primary key,id uuid not null);
grant select,insert,update on gm_results,gm_users,gm_ids to authenticated,anon,service_role;
select set_config('gm.run',gen_random_uuid()::text,true);
create function pg_temp.ok(v boolean,label text) returns void language plpgsql set search_path='' as $$begin
 if v is distinct from true then raise exception 'FAILED %',label; end if; insert into pg_temp.gm_results values(label);end$$;
create function pg_temp.refusal(statement text) returns text language plpgsql set search_path='' as $$declare c text;m text;begin
 begin execute statement; exception when others then get stacked diagnostics c=returned_sqlstate,m=message_text; return c||' '||m; end;
 raise exception 'FAILED nothing was refused: %',statement;end$$;
-- The SQLSTATE and the message together: the server maps the message to the reason the screen shows.
create function pg_temp.denied(statement text,expected text,label text) returns void language plpgsql set search_path='' as $$declare r text;begin
 r:=pg_temp.refusal(statement);
 if r is distinct from expected then raise exception 'FAILED % expected "%" got "%"',label,expected,r; end if;
 insert into pg_temp.gm_results values(label);end$$;
create function pg_temp.claim(label text) returns void language plpgsql set search_path='' as $$begin
 perform set_config('request.jwt.claims',jsonb_build_object('iss','https://securetoken.google.com/diagonproduction','aud','diagonproduction','role','authenticated','email_verified',true,
  'email',label||'.'||current_setting('gm.run')||'@example.test','auth_time',floor(extract(epoch from now()))::bigint,'sub','gm-'||current_setting('gm.run')||'-'||label)::text,true);end$$;
create function pg_temp.uid(k text) returns uuid language sql as $$select id from pg_temp.gm_users where label=k$$;
create function pg_temp.key(k text) returns uuid language sql as $$select id from pg_temp.gm_ids where label=k$$;
create function pg_temp.put(k text,v uuid) returns uuid language sql as $$insert into pg_temp.gm_ids values(k,v) on conflict(label) do update set id=excluded.id returning id$$;
create function pg_temp.ver(k text) returns integer language sql security definer set search_path='' as $$select version from public.study_groups where id=pg_temp.key(k)$$;
create function pg_temp.open_in(k text,who text) returns boolean language sql security definer set search_path='' as $$
 select exists(select 1 from public.group_memberships where group_id=pg_temp.key(k) and user_id=pg_temp.uid(who) and ends_at is null)$$;
create function pg_temp.members(k text) returns integer language sql security definer set search_path='' as $$
 select count(*)::integer from public.group_memberships where group_id=pg_temp.key(k) and ends_at is null$$;
create function pg_temp.on_roster(s text,who text) returns boolean language sql security definer set search_path='' as $$
 select exists(select 1 from public.session_attendance where session_id=pg_temp.key(s) and user_id=pg_temp.uid(who))$$;
create function pg_temp.notes(who text) returns integer language sql security definer set search_path='' as $$
 select count(*)::integer from public.notifications where recipient_id=pg_temp.uid(who)$$;
grant execute on function pg_temp.ok(boolean,text),pg_temp.refusal(text),pg_temp.denied(text,text,text),pg_temp.claim(text),pg_temp.uid(text),pg_temp.key(text),
 pg_temp.put(text,uuid),pg_temp.ver(text),pg_temp.open_in(text,text),pg_temp.members(text),pg_temp.on_roster(text,text),pg_temp.notes(text) to authenticated,anon,service_role;
create function pg_temp.erev() returns integer language sql security definer set search_path='' as $$select revision from private.exams where id=pg_temp.key('exam')$$;
create function pg_temp.try_of() returns private.exam_attempts language sql security definer set search_path='' as $$select * from private.exam_attempts where exam_id=pg_temp.key('exam') and user_id=pg_temp.uid('a')$$;
create function pg_temp.answer_one() returns jsonb language sql security definer set search_path='' as $$
 select jsonb_build_object('questionId',q.id,'optionIds',jsonb_build_array(o.id)) from private.exam_questions q join private.exam_options o on o.question_id=q.id
 where q.exam_id=pg_temp.key('exam') order by o.position desc limit 1$$;
grant execute on function pg_temp.erev(),pg_temp.try_of(),pg_temp.answer_one() to authenticated;
-- Who is in a Group report's Needs attention list and its Everyone list; the Groups list's Needs attention count.
create function pg_temp.report_lists(grp text) returns text language plpgsql set search_path='' as $$declare r jsonb;n integer;begin
 perform pg_temp.claim('owner'); set local role authenticated; r:=public.report_group(pg_temp.key(grp));
 n:=(public.report_groups(array[pg_temp.key(grp)])->'groups'->0->>'attention')::integer; reset role;
 return (select coalesce(string_agg(u.label,',' order by u.label),'') from jsonb_array_elements(r->'attention') x join pg_temp.gm_users u on u.id=(x->>'userId')::uuid)
  ||' | '||(select coalesce(string_agg(u.label,',' order by u.label),'') from jsonb_array_elements(r->'everyone') x join pg_temp.gm_users u on u.id=(x->>'userId')::uuid)
  ||' | '||(r->>'attentionTotal')||'/'||n;end$$;
-- As someone, through the browser role: a command, the read, the student's own reads.
create function pg_temp.move(who text,src text,dst text,v integer,why text default '') returns jsonb language plpgsql set search_path='' as $$declare r jsonb;begin
 perform pg_temp.claim(who); set local role authenticated;
 r:=public.group_command(pg_temp.key(src),'transfer',v,jsonb_build_object('userId',pg_temp.uid('a'),'targetGroupId',pg_temp.key(dst),'reason',why)); reset role; return r;end$$;
create function pg_temp.targets(who text,src text,student text default 'a') returns jsonb language plpgsql set search_path='' as $$declare r jsonb;begin
 perform pg_temp.claim(who); set local role authenticated; r:=public.group_move_targets(pg_temp.key(src),pg_temp.uid(student)); reset role; return r;end$$;
create function pg_temp.row_of(r jsonb,k text) returns jsonb language sql set search_path='' as $$select x from jsonb_array_elements(r->'rows') x where (x->>'id')::uuid=pg_temp.key(k)$$;

-- ---------------------------------------------------------------------------------------------------------------------------------
-- Privileges of the new read.
-- ---------------------------------------------------------------------------------------------------------------------------------
select pg_temp.ok(has_function_privilege('authenticated','public.group_move_targets(uuid,uuid)','execute') and not has_function_privilege('anon','public.group_move_targets(uuid,uuid)','execute')
 and not has_function_privilege('anon','private.group_move_targets(uuid,uuid)','execute'),'the read: signed-in only; anon has no EXECUTE on either function');
select pg_temp.ok((select prosecdef and provolatile='s' and proconfig=array['search_path=""'] from pg_proc where oid='private.group_move_targets(uuid,uuid)'::regprocedure)
 and (select not prosecdef and proconfig=array['search_path=""'] from pg_proc where oid='public.group_move_targets(uuid,uuid)'::regprocedure),
 'a stable private definer with the empty search path, behind a public invoker wrapper');
select pg_temp.ok(pg_get_functiondef('private.group_move_targets(uuid,uuid)'::regprocedure) like '%private.current_app_user_id()%'
 and pg_get_functiondef('private.group_move_targets(uuid,uuid)'::regprocedure) not like '%auth.uid()%','the caller is private.current_app_user_id(), never auth.uid()');
select pg_temp.ok(pg_get_functiondef('private.group_move_targets(uuid,uuid)'::regprocedure) !~* '(insert|update|delete)\s|materialize_group','the read writes nothing (no Session is materialized)');

-- ---------------------------------------------------------------------------------------------------------------------------------
-- Fixture: one space, one course with two runs. Run 1: Source (an EduLabs class), Target (capacity 3), Linked (an online Group with its own link),
-- Full (capacity 1, taken), Archived. Run 2: Other. The assistant manages Source only. Another space's owner.
-- ---------------------------------------------------------------------------------------------------------------------------------
set local role authenticated;
do $$ declare label text; begin
 foreach label in array array['owner','ta','a','b','c','d','outsider'] loop
  perform pg_temp.claim(label); insert into pg_temp.gm_users values(label,public.onboard_firebase_profile());
 end loop;
end $$;
reset role;
update public.profiles p set display_name=initcap(u.label)||' Student' from pg_temp.gm_users u where u.id=p.id and u.label in ('a','b','c','d');
select pg_temp.put(k,gen_random_uuid()) from unnest(array['org','org_b','course','off','off2','src','dst','lnk','full','arch','other','ch']) k;
insert into public.organizations(id,name,slug) values(pg_temp.key('org'),'Synthetic move','gm-'||current_setting('gm.run')),(pg_temp.key('org_b'),'Synthetic other','gm-b-'||current_setting('gm.run'));
insert into public.organization_memberships(organization_id,user_id,role,status,joined_at) values
 (pg_temp.key('org'),pg_temp.uid('owner'),'owner','active',now()),(pg_temp.key('org'),pg_temp.uid('ta'),'assistant','active',now()),(pg_temp.key('org_b'),pg_temp.uid('outsider'),'owner','active',now());
insert into public.courses(id,organization_id,title,slug,status,visibility,created_by) values(pg_temp.key('course'),pg_temp.key('org'),'Synthetic Physics','gm-physics','published','private',pg_temp.uid('owner'));
insert into public.course_offerings(id,course_id,name,delivery_mode,status) values(pg_temp.key('off'),pg_temp.key('course'),'Synthetic run','scheduled','active'),
 (pg_temp.key('off2'),pg_temp.key('course'),'Synthetic second run','scheduled','active');
insert into public.offering_staff(offering_id,user_id,role) values(pg_temp.key('off'),pg_temp.uid('ta'),'teaching_assistant');
insert into public.enrollments(offering_id,user_id,status,enrolled_at) select pg_temp.key('off'),pg_temp.uid(l),'active',now()-interval '30 days' from unnest(array['a','b','c']) l;
-- d's access ended yesterday; d is still listed in Source (the membership was never closed).
insert into public.enrollments(offering_id,user_id,status,enrolled_at,expires_at) values(pg_temp.key('off'),pg_temp.uid('d'),'active',now()-interval '30 days',now()-interval '1 day');
insert into public.study_groups(id,offering_id,name,mode,location,join_url,capacity,status,created_by) values
 (pg_temp.key('src'),pg_temp.key('off'),'Source group','online','','',null,'active',pg_temp.uid('owner')),
 (pg_temp.key('dst'),pg_temp.key('off'),'Target group','online','','',3,'active',pg_temp.uid('owner')),
 (pg_temp.key('lnk'),pg_temp.key('off'),'Linked group','online','','https://meet.example.com/linked-room',null,'active',pg_temp.uid('owner')),
 (pg_temp.key('full'),pg_temp.key('off'),'Full group','center','Room 2','',1,'active',pg_temp.uid('owner')),
 (pg_temp.key('arch'),pg_temp.key('off'),'Archived group','center','Room 3','',null,'archived',pg_temp.uid('owner')),
 (pg_temp.key('other'),pg_temp.key('off2'),'Other run group','online','','',null,'active',pg_temp.uid('owner'));
insert into public.group_staff(group_id,user_id) values(pg_temp.key('src'),pg_temp.uid('ta'));
insert into public.group_memberships(group_id,offering_id,user_id,enrollment_id,starts_at,created_by)
 select pg_temp.key(v.gk),e.offering_id,e.user_id,e.id,now()-interval '30 days',pg_temp.uid('owner')
 from (values('a','src'),('c','src'),('d','src'),('b','full')) v(l,gk) join public.enrollments e on e.user_id=pg_temp.uid(v.l) and e.offering_id=pg_temp.key('off');
-- Sessions, added the way a one-off is. Past (finished, marked), now (started 10 minutes ago), next (in two days).
create function pg_temp.session(k text,grp text,starts interval,minutes integer) returns uuid language sql set search_path='' as $$
 insert into public.group_sessions(id,group_id,title,starts_at,ends_at,original_starts_at,original_ends_at,mode,location,join_url,exception,created_by,updated_by)
 select pg_temp.put(k,gen_random_uuid()),g.id,'Synthetic '||k,now()+starts,now()+starts+make_interval(mins=>minutes),now()+starts,now()+starts+make_interval(mins=>minutes),
  g.mode,g.location,g.join_url,true,g.created_by,g.created_by from public.study_groups g where g.id=pg_temp.key(grp)
 returning id$$;
select pg_temp.session('src_past','src',interval '-3 hours',60), pg_temp.session('src_now','src',interval '-10 minutes',90), pg_temp.session('src_next','src',interval '2 days',60),
 pg_temp.session('dst_now','dst',interval '-10 minutes',90), pg_temp.session('dst_next','dst',interval '2 days',60), pg_temp.session('lnk_next','lnk',interval '3 days',60);
-- Source's past Session: its list of students is saved and a is marked Present.
select private.snapshot_group_roster(pg_temp.key('src_past'));
update public.session_attendance set status='attended' where session_id=pg_temp.key('src_past');
update public.group_sessions set attendance_state='finalized' where id=pg_temp.key('src_past');
-- Two earlier Sessions of Source, both finalized, a and c absent at both: two missed Sessions make each "needs attention" in Source's report.
select pg_temp.session('src_miss1','src',interval '-2 days',60), pg_temp.session('src_miss2','src',interval '-1 day',60);
select private.snapshot_group_roster(pg_temp.key(k)) from unnest(array['src_miss1','src_miss2']) k;
update public.session_attendance set status='absent' where session_id in (pg_temp.key('src_miss1'),pg_temp.key('src_miss2')) and user_id in (pg_temp.uid('a'),pg_temp.uid('c'));
update public.group_sessions set attendance_state='finalized' where id in (pg_temp.key('src_miss1'),pg_temp.key('src_miss2'));

-- ---------------------------------------------------------------------------------------------------------------------------------
-- An exam with a window per Group: Source's is open now, Target's opens in five days. a starts a try before the move.
-- ---------------------------------------------------------------------------------------------------------------------------------
set local role authenticated; select pg_temp.claim('owner');
select pg_temp.put('exam',(public.exam_save(null,pg_temp.key('off'),null,jsonb_build_object('kind','online','title','Synthetic quiz','timeLimitMinutes',30,
 'startingFrom',((now() at time zone 'Africa/Cairo')::date-1)::text,'questions',jsonb_build_array(jsonb_build_object('type','choice','text','Unit of current?','points',2,
  'options',jsonb_build_array('Volt','Ampere'),'correct',jsonb_build_array(1)))))->>'id')::uuid);
select public.exam_lifecycle(pg_temp.key('exam'),'publish',pg_temp.erev());
reset role;
-- Source's window is open now (until three hours from now); Target's opens in five days. Written directly, as the demo Fill writes its windows.
delete from private.exam_group_windows where exam_id=pg_temp.key('exam') and group_id in (pg_temp.key('src'),pg_temp.key('dst'));
insert into private.exam_group_windows(exam_id,group_id,source,custom_opens_at,custom_closes_at,updated_by) values
 (pg_temp.key('exam'),pg_temp.key('src'),'custom',now()-interval '1 hour',now()+interval '3 hours',pg_temp.uid('owner')),
 (pg_temp.key('exam'),pg_temp.key('dst'),'custom',now()+interval '5 days',now()+interval '5 days 1 hour',pg_temp.uid('owner'));
set local role authenticated;
select pg_temp.claim('a'); select public.exam_work(pg_temp.key('exam'),'start',null,'{}');
reset role;
select pg_temp.ok((select a.status='in_progress' and a.window_group_id=pg_temp.key('src') from private.exam_attempts a where a.exam_id=pg_temp.key('exam') and a.user_id=pg_temp.uid('a')),
 'before the move: a''s try runs in Source''s window');
-- Take attendance was opened on Source's Session in progress before the move: its list of students is saved with a on it.
set local role authenticated; select pg_temp.claim('owner'); select public.group_view(pg_temp.key('src'),pg_temp.key('src_now')::text); reset role;
select pg_temp.ok(pg_temp.on_roster('src_now','a'),'before the move: a is on the saved list of Source''s Session in progress');

select pg_temp.ok(pg_temp.report_lists('src')='a,c | d | 2/2','before the move: a and c need attention in Source (two missed Sessions each); the Groups list counts 2');

-- ---------------------------------------------------------------------------------------------------------------------------------
-- 1. The read: where can a go?
-- ---------------------------------------------------------------------------------------------------------------------------------
select set_config('gm.t',pg_temp.targets('owner','src')::text,true);
select pg_temp.ok((select array_agg((x->>'id')::uuid order by ord) from jsonb_array_elements(current_setting('gm.t')::jsonb->'rows') with ordinality t(x,ord))
 =array[pg_temp.key('full'),pg_temp.key('lnk'),pg_temp.key('dst'),pg_temp.key('arch')],'the owner sees the run''s other Groups: active first, by name; not Source, not another run''s');
select pg_temp.ok((select x->>'canMove'='true' and x->>'reason' is null and (x->>'members')::int=0 and (x->>'capacity')::int=3 and x->>'mode'='online'
  and (x->>'nextSessionAt')::timestamptz=(select starts_at from public.group_sessions where id=pg_temp.key('dst_now')) and x->>'catchingUp'='false'
 from pg_temp.row_of(current_setting('gm.t')::jsonb,'dst') x),'Target: can move, 0 of 3, its next Session is the one in progress');
-- The exam warning (owner, 2026-12-13): Source's quiz window is open and a's try is in progress; no target's window is open.
select pg_temp.ok(current_setting('gm.t')::jsonb->'exams'=jsonb_build_array(jsonb_build_object('id',pg_temp.key('exam'),'title','Synthetic quiz','sourceOpen',true,'tryInProgress',true)),
 'the read lists the exam to warn about: open in Source, a''s try in progress');
select pg_temp.ok((select bool_and(not (x->>'examOpen')::boolean) from jsonb_array_elements(current_setting('gm.t')::jsonb->'rows') x),'no target''s exam window is open now (Target''s opens in five days)');
select pg_temp.ok(jsonb_array_length(pg_temp.targets('owner','src','c')->'exams')=1 and (pg_temp.targets('owner','src','c')->'exams'->0->>'tryInProgress')::boolean=false,
 'for c (no try) the same open window is listed, with no try in progress');
select pg_temp.ok((select x->>'canMove'='false' and x->>'reason'='full' and (x->>'members')::int=1 and x->>'location'='Room 2' from pg_temp.row_of(current_setting('gm.t')::jsonb,'full') x),'Full: cannot move, reason full, 1 of 1');
select pg_temp.ok((select x->>'canMove'='false' and x->>'reason'='archived' and x->>'catchingUp'='false' from pg_temp.row_of(current_setting('gm.t')::jsonb,'arch') x),'Archived: cannot move, reason archived');
select pg_temp.ok((select (x->>'nextSessionAt')::timestamptz=(select starts_at from public.group_sessions where id=pg_temp.key('lnk_next')) and x->>'canMove'='true' from pg_temp.row_of(current_setting('gm.t')::jsonb,'lnk') x),
 'Linked: its next Session');
select pg_temp.ok((current_setting('gm.t')::jsonb->'group'->>'version')::int=pg_temp.ver('src') and (current_setting('gm.t')::jsonb->'student'->>'access')::boolean
 and current_setting('gm.t')::jsonb->'student'->>'name'='A Student','the read gives Source''s version (the move needs it), the student''s name and access');
select pg_temp.ok(not (pg_temp.targets('owner','src','d')->'student'->>'access')::boolean,'a student whose access ended is said to have none (the move would be refused)');
select pg_temp.ok(jsonb_array_length(pg_temp.targets('ta','src')->'rows')=0,'the assistant manages Source only: no other Group is listed (nothing they cannot see is revealed)');
select pg_temp.denied($s$select pg_temp.targets('owner','src','b')$s$,'PT409 Membership changed','a student who is not in Source: the same answer a move gives');
select pg_temp.denied($s$select pg_temp.targets('a','src')$s$,'42501 Group unavailable','a student cannot read it');
select pg_temp.denied($s$select pg_temp.targets('outsider','src')$s$,'42501 Group unavailable','another space''s owner cannot read it');
select pg_temp.denied(format('select pg_temp.targets(%L,%L)','owner','nope'),'42501 Group unavailable','an unknown Group gives the same refusal');
select pg_temp.ok((select count(*)=0 from public.group_sessions where group_id=pg_temp.key('src') and schedule_id is not null),'the read materialized nothing');

-- ---------------------------------------------------------------------------------------------------------------------------------
-- 2. Every refusal (SQLSTATE and message: the server maps each to a reason), nothing changed by any of them.
-- ---------------------------------------------------------------------------------------------------------------------------------
select set_config('gm.v',pg_temp.ver('src')::text,true);
select pg_temp.denied(format('select pg_temp.move(%L,%L,%L,%s)','ta','src','dst',pg_temp.ver('src')),'42501 Target permission denied','target_not_allowed: the assistant may not manage Target');
select pg_temp.denied(format('select pg_temp.move(%L,%L,%L,%s)','owner','src','src',pg_temp.ver('src')),'42501 Target permission denied','target_not_allowed: the same Group');
select pg_temp.denied(format('select pg_temp.move(%L,%L,%L,%s)','owner','src','other',pg_temp.ver('src')),'23514 Target offering mismatch','target_unavailable: another run''s Group');
select pg_temp.denied(format('select pg_temp.move(%L,%L,%L,%s)','owner','src','arch',pg_temp.ver('src')),'23514 Target offering mismatch','target_unavailable: an archived Group');
select pg_temp.denied(format('select pg_temp.move(%L,%L,%L,%s)','owner','src','full',pg_temp.ver('src')),'23514 Group is full','full: no room in Full');
select pg_temp.denied(format('select pg_temp.move(%L,%L,%L,%s)','owner','dst','lnk',pg_temp.ver('dst')),'PT409 Membership changed','changed: a is not in Target');
select pg_temp.denied(format('select pg_temp.move(%L,%L,%L,%s)','owner','src','dst',pg_temp.ver('src')-1),'PT409 Stale group','changed: Source changed since it was read');
select pg_temp.claim('owner');
select pg_temp.denied(format($s$select public.group_command(%L,'transfer',%s,jsonb_build_object('userId',%L,'targetGroupId',%L))$s$,pg_temp.key('src'),pg_temp.ver('src'),pg_temp.uid('d'),pg_temp.key('dst')),
 '23514 Active eligible enrollment required','no_access: d''s access ended');
select pg_temp.denied(format('select pg_temp.move(%L,%L,%L,%s)','outsider','src','dst',pg_temp.ver('src')),'42501 Permission denied','another space''s owner cannot move anyone here');
select pg_temp.ok(pg_temp.ver('src')=current_setting('gm.v')::int and pg_temp.open_in('src','a') and pg_temp.members('dst')=0,'no refusal changed anything');

-- ---------------------------------------------------------------------------------------------------------------------------------
-- 3. The move.
-- ---------------------------------------------------------------------------------------------------------------------------------
select set_config('gm.vd',pg_temp.ver('dst')::text,true);
select set_config('gm.notes',pg_temp.notes('a')::text,true);
select set_config('gm.r',pg_temp.move('owner','src','dst',pg_temp.ver('src'),'Evening timetable')::text,true);
select pg_temp.ok((current_setting('gm.r')::jsonb->>'id')::uuid=pg_temp.key('src') and (current_setting('gm.r')::jsonb->>'version')::int=current_setting('gm.v')::int+1,'the move answers Source''s id and new version');
select pg_temp.ok(not pg_temp.open_in('src','a') and pg_temp.open_in('dst','a'),'a is in Target now, not in Source');
select pg_temp.ok((select ends_at is not null from public.group_memberships where group_id=pg_temp.key('src') and user_id=pg_temp.uid('a'))
 and (select count(*)=1 from public.group_memberships where offering_id=pg_temp.key('off') and user_id=pg_temp.uid('a') and ends_at is null),'Source''s membership is ended (kept as history), one open membership');
select pg_temp.ok(pg_temp.ver('src')=current_setting('gm.v')::int+1 and pg_temp.ver('dst')=current_setting('gm.vd')::int+1,'both Groups'' version goes up by one');
select pg_temp.ok((select count(*)=1 from private.group_audit where group_id=pg_temp.key('src') and action='transfer' and reason='Evening timetable'
  and (after_data->'input'->>'targetGroupId')::uuid=pg_temp.key('dst') and (after_data->'input'->>'userId')::uuid=pg_temp.uid('a'))
 and (select count(*)=1 from private.group_audit where group_id=pg_temp.key('dst') and action='transfer_in' and reason='Evening timetable'
  and (after_data->>'from')::uuid=pg_temp.key('src') and (after_data->>'userId')::uuid=pg_temp.uid('a')),
 'history: "transfer" in Source and "transfer_in" in Target, each with the reason (kept like add and remove keep theirs)');
set local role authenticated; select pg_temp.claim('owner');
select pg_temp.ok((select count(*)=1 from jsonb_array_elements(public.group_view(pg_temp.key('src'),'audit')->'rows') x where x->>'action'='transfer' and x->>'reason'='Evening timetable')
 and (select count(*)=1 from jsonb_array_elements(public.group_view(pg_temp.key('dst'),'audit')->'rows') x where x->>'action'='transfer_in'),'both Groups'' history shows it');
reset role;

-- A repeated move (a double tap, or a second teacher): refused as changed. The server re-reads and answers "already moved" because a is now in
-- Target, which is what this read says (the read from Target succeeds; from Source it does not).
select pg_temp.denied(format('select pg_temp.move(%L,%L,%L,%s)','owner','src','dst',current_setting('gm.v')::int),'PT409 Stale group','the same move again with the version it was sent with: changed');
select pg_temp.denied(format('select pg_temp.move(%L,%L,%L,%s)','owner','src','dst',pg_temp.ver('src')),'PT409 Membership changed','the same move again with a fresh version: changed');
select pg_temp.ok((pg_temp.targets('owner','dst')->'group'->>'id')::uuid=pg_temp.key('dst'),'the read from Target succeeds: a is there (the server''s "already moved" check)');
select pg_temp.denied($s$select pg_temp.targets('owner','src')$s$,'PT409 Membership changed','the read from Source refuses: a has left it');
select pg_temp.ok(pg_temp.members('dst')=1 and (select count(*)=1 from private.group_audit where group_id=pg_temp.key('dst') and action='transfer_in'),'the repeat changed nothing');

-- ---------------------------------------------------------------------------------------------------------------------------------
-- 4. What the move does to a's other things.
-- ---------------------------------------------------------------------------------------------------------------------------------
-- Capacity.
select pg_temp.ok((select (x->>'members')::int=1 from pg_temp.row_of(pg_temp.targets('owner','dst'),'dst') x) is null
 and (select (x->>'members')::int=2 and x->>'canMove'='true' from pg_temp.row_of(pg_temp.targets('owner','dst'),'src') x),'capacity: Source counts 2 now (c and d)');
select pg_temp.ok(pg_temp.members('src')=2 and pg_temp.members('dst')=1,'capacity: Source down by one, Target up by one');
-- Past attendance stays with Source's Sessions.
select pg_temp.ok((select status='attended' from public.session_attendance where session_id=pg_temp.key('src_past') and user_id=pg_temp.uid('a')),'past attendance: a''s Present on Source''s finished Session stays');
set local role authenticated; select pg_temp.claim('owner');
select pg_temp.ok((select count(*)=1 from jsonb_array_elements(public.group_view(pg_temp.key('src'),'history')->'rows') x where (x->>'user_id')::uuid=pg_temp.uid('a') and x->>'status'='attended'),
 'past attendance: Source''s attendance history still lists a''s Present');
select pg_temp.claim('a');
select pg_temp.ok((select count(*)=1 from jsonb_array_elements(public.group_view(null,'history')->'rows') x where (x->>'session_id')::uuid=pg_temp.key('src_past') and x->>'status'='attended'),
 'past attendance: a''s own history keeps it');
-- Upcoming Sessions: a sees Target's, not Source's.
select pg_temp.ok((select bool_or((x->>'id')::uuid=pg_temp.key('dst_next')) and not bool_or((x->>'group_id')::uuid=pg_temp.key('src')) from jsonb_array_elements(public.group_view(null,'upcoming')->'rows') x),
 'upcoming Sessions: a sees Target''s and none of Source''s');
reset role;
-- Sessions in progress at the moment of the move follow the dated list (who was in the Group when the Session started): Source's keeps a
-- (saved before), Target's does not list a (a joined after it started).
set local role authenticated; select pg_temp.claim('owner'); select public.group_view(pg_temp.key('dst'),pg_temp.key('dst_now')::text); reset role;
select pg_temp.ok(pg_temp.on_roster('src_now','a') and not pg_temp.on_roster('dst_now','a'),'a Session in progress at the move: a stays on Source''s list, is not on Target''s');
-- The live class: a may open Target's class, not Source's.
select pg_temp.claim('a'); set local role authenticated;
select pg_temp.denied(format('select public.live_class_open(%L::uuid,false)',pg_temp.key('src_now')),'42501 Session unavailable','live class: a can no longer open Source''s class');
select pg_temp.ok(public.live_class_open(pg_temp.key('dst_now'),false)->>'state'='waiting','live class: a may open Target''s class (and waits for the teacher to start it)');
reset role;
-- Take attendance after the move: the move is placed two hours back (as if it happened then), and a Session that started an hour ago in each
-- Group lists a in Target's only.
update public.group_memberships set ends_at=ends_at-interval '2 hours' where group_id=pg_temp.key('src') and user_id=pg_temp.uid('a');
update public.group_memberships set starts_at=starts_at-interval '2 hours' where group_id=pg_temp.key('dst') and user_id=pg_temp.uid('a');
select pg_temp.session('src_after','src',interval '-1 hour',120), pg_temp.session('dst_after','dst',interval '-1 hour',120);
set local role authenticated; select pg_temp.claim('owner');
select public.group_view(pg_temp.key('src'),pg_temp.key('src_after')::text), public.group_view(pg_temp.key('dst'),pg_temp.key('dst_after')::text);
reset role;
select pg_temp.ok(not pg_temp.on_roster('src_after','a') and pg_temp.on_roster('dst_after','a') and pg_temp.on_roster('src_after','c'),'Take attendance after the move: a is listed in Target only');
-- The exam: the try in progress continues to its own deadline (a saves and hands in); a's window is now Target's.
select pg_temp.ok((select group_id=pg_temp.key('dst') and opens_at>now()+interval '4 days' from private.exam_student_window(pg_temp.key('exam'),pg_temp.uid('a'))),'exam: a''s window is Target''s now (it opens in five days)');
select pg_temp.ok((select status='in_progress' and deadline_at>now() and window_group_id=pg_temp.key('src') from private.exam_attempts where exam_id=pg_temp.key('exam') and user_id=pg_temp.uid('a')),
 'exam: the try in progress is untouched (its Group and deadline stay)');
select pg_temp.claim('a'); set local role authenticated;
select public.exam_work(pg_temp.key('exam'),'save',(pg_temp.try_of()).revision,pg_temp.answer_one()||jsonb_build_object('attemptId',(pg_temp.try_of()).id));
select public.exam_work(pg_temp.key('exam'),'submit',(pg_temp.try_of()).revision,jsonb_build_object('attemptId',(pg_temp.try_of()).id));
reset role;
select pg_temp.ok((select status='submitted' from private.exam_attempts where exam_id=pg_temp.key('exam') and user_id=pg_temp.uid('a')),'exam: after the move a still saves and hands in the try (nothing is lost)');
select pg_temp.ok(pg_temp.targets('owner','dst')->'exams'='[]'::jsonb and (pg_temp.row_of(pg_temp.targets('owner','dst'),'src')->>'examOpen')::boolean,
 'from Target: nothing to warn about for a (Target''s window not open, the try handed in); Source''s row says its window is open');
-- Homework is per course run: the student's homework access never reads Groups.
select pg_temp.ok(pg_get_functiondef('private.homework_enrolled(uuid)'::regprocedure) !~ 'group_memberships','homework: decided by the course run, not the Group (unchanged by a move)');
-- Reports: the student report names Target; this month both Groups' reports list a, Source with a's Present.
set local role authenticated; select pg_temp.claim('owner');
select pg_temp.ok((select count(*)=1 from jsonb_array_elements(public.report_student(pg_temp.uid('a'),pg_temp.key('off'))->'sessions') x where (x->>'groupId')::uuid=pg_temp.key('src') and x->>'state'='present'),
 'reports: the student''s month keeps the Present under Source (history stays)');
select set_config('gm.rs',public.report_group(pg_temp.key('src'))::text,true);
select set_config('gm.rd',public.report_group(pg_temp.key('dst'))::text,true);
reset role;
select pg_temp.ok((select count(*)=1 from jsonb_array_elements((current_setting('gm.rs')::jsonb->'everyone')||(current_setting('gm.rs')::jsonb->'attention')) x
  where (x->>'userId')::uuid=pg_temp.uid('a') and (x->'attendance'->>'present')::int=1),'reports: Source''s month keeps a with the Present (history stays)');
select pg_temp.ok((select count(*)=1 from jsonb_array_elements((current_setting('gm.rd')::jsonb->'everyone')||(current_setting('gm.rd')::jsonb->'attention')) x
  where (x->>'userId')::uuid=pg_temp.uid('a')),'reports: Target''s month lists a');
-- Needs attention (owner, 2026-12-13): a moved out of Source, so a leaves Source's Needs attention list and its count but stays in its
-- history (Everyone, with the Present and the two absences); c, still in Source, stays in the list. Target does not inherit Source's misses.
select pg_temp.ok(pg_temp.report_lists('src')='c | a,d | 1/1','reports: a left Source''s Needs attention and the Groups list''s count, and stays in its Everyone list; c stays');
select pg_temp.ok((select (x->'attendance'->>'present')::int=1 and (x->'attendance'->>'total')::int=3 from jsonb_array_elements(current_setting('gm.rs')::jsonb->'everyone') x where (x->>'userId')::uuid=pg_temp.uid('a')),
 'reports: Source''s history of a is whole (1 present of 3)');
select pg_temp.ok(pg_temp.report_lists('dst')=' | a | 0/0','reports: in Target a needs no attention (Source''s misses stay with Source)');
select pg_temp.ok((select not private.report_moved_out(pg_temp.key('src'),pg_temp.uid('c')) and private.report_moved_out(pg_temp.key('src'),pg_temp.uid('a'))
  and not private.report_moved_out(pg_temp.key('dst'),pg_temp.uid('a'))),'moved out: a of Source only; c is still in Source');
select pg_temp.ok(not has_function_privilege('authenticated','private.report_moved_out(uuid,uuid)','execute') and not has_function_privilege('anon','private.report_moved_out(uuid,uuid)','execute'),
 'no client may call report_moved_out');
-- A student removed from Source with no other Group is not "moved out": the existing rule applies (c is removed, then c is still listed).
set local role authenticated; select pg_temp.claim('owner');
select public.group_command(pg_temp.key('src'),'remove',pg_temp.ver('src'),jsonb_build_object('userId',pg_temp.uid('c')));
reset role;
select pg_temp.ok(not private.report_moved_out(pg_temp.key('src'),pg_temp.uid('c')) and pg_temp.report_lists('src')='c | a,d | 1/1','a removed student (no other Group) keeps the rule as before');

-- Notices: moving into an EduLabs class Group (no link) sent nothing. Moving into a Group with its own link and an online Session in the
-- next 14 days sends that Group's joining details, as adding a student there does (the existing membership notice).
select pg_temp.ok(pg_temp.notes('a')=current_setting('gm.notes')::int,'notices: the move into Target (an EduLabs class) sent nothing');
select pg_temp.move('owner','dst','lnk',pg_temp.ver('dst'),'');
select pg_temp.ok(pg_temp.notes('a')=current_setting('gm.notes')::int+1 and (select count(*)=1 from public.notifications n join private.notification_events e on e.id=n.event_id
  where n.recipient_id=pg_temp.uid('a') and e.event_type='session_details' and e.event_key like 'group-details:'||pg_temp.key('lnk')||':%'),
 'notices: the move into Linked (its own link, a Session in 3 days) sent a its joining details, like adding a student does');

-- ---------------------------------------------------------------------------------------------------------------------------------
-- 5. Demo seed 11: Fill records one move the way a real one is; Clear removes it.
-- ---------------------------------------------------------------------------------------------------------------------------------
do $$ declare label text; begin
 foreach label in array array['admin','teacher'] loop
  perform pg_temp.claim(label); insert into pg_temp.gm_users values(label,public.onboard_firebase_profile());
 end loop;
end $$;
insert into private.platform_admins(user_id,note) values(pg_temp.uid('admin'),'synthetic test admin');
select pg_temp.put('demo',gen_random_uuid());
insert into public.organizations(id,name,slug) values(pg_temp.key('demo'),'Synthetic move demo','gmd-'||current_setting('gm.run'));
insert into public.organization_memberships(organization_id,user_id,role,status,joined_at) values(pg_temp.key('demo'),pg_temp.uid('teacher'),'owner','active',now());
insert into private.demo_spaces(organization_id,marked_by) values(pg_temp.key('demo'),pg_temp.uid('admin'));
select pg_temp.ok(private.demo_fill_core(pg_temp.key('demo'),pg_temp.uid('admin'))=jsonb_build_object('seedVersion',12,'courses',2,'lessons',6,'groups',2,'sessions',10,'students',28,'homework',5,'exams',5),
 'Fill reports seed version 12 with the same counts (the move adds no student)');
select pg_temp.ok((select seed_version=12 from private.demo_spaces where organization_id=pg_temp.key('demo'))
 and (select (detail->>'seedVersion')::int=12 from private.platform_audit where organization_id=pg_temp.key('demo') and action='demo.fill' order by id desc limit 1),'the space and the audit row say 11');
select pg_temp.put('dg1',(select id from public.study_groups g where g.name='Demo Group 1' and g.offering_id in (select o.id from public.course_offerings o join public.courses c on c.id=o.course_id where c.organization_id=pg_temp.key('demo'))));
select pg_temp.put('dg2',(select id from public.study_groups g where g.name='Demo Group 2' and g.offering_id in (select o.id from public.course_offerings o join public.courses c on c.id=o.course_id where c.organization_id=pg_temp.key('demo'))));
select pg_temp.put('s14',(select id from public.profiles where display_name='Demo Student 14' and id in (select row_id from private.demo_seed_rows where organization_id=pg_temp.key('demo') and table_name='profiles')));
select pg_temp.ok((select count(*)=1 from public.group_memberships where group_id=pg_temp.key('dg1') and user_id=pg_temp.key('s14') and ends_at between now()-interval '15 days' and now()-interval '13 days')
 and (select count(*)=1 from public.group_memberships where group_id=pg_temp.key('dg2') and user_id=pg_temp.key('s14') and ends_at is null and starts_at=(select ends_at from public.group_memberships where group_id=pg_temp.key('dg1') and user_id=pg_temp.key('s14'))),
 'Demo Student 14 left Group 1 fourteen days ago and joined Group 2 at the same moment');
select pg_temp.ok((select count(*)=13 from public.group_memberships where group_id=pg_temp.key('dg1') and ends_at is null) and (select count(*)=15 from public.group_memberships where group_id=pg_temp.key('dg2') and ends_at is null),
 'Group 1 has 13 students now, Group 2 has 15');
select pg_temp.ok((select count(*)=1 from private.demo_seed_rows d join public.group_memberships m on m.id=d.row_id where d.organization_id=pg_temp.key('demo') and d.module='student_move' and m.group_id=pg_temp.key('dg2')),
 'the new membership is recorded in demo_seed_rows');
select pg_temp.ok((select count(*)=1 from private.group_audit where group_id=pg_temp.key('dg1') and action='transfer' and reason<>'' and (after_data->'input'->>'userId')::uuid=pg_temp.key('s14'))
 and (select count(*)=1 from private.group_audit where group_id=pg_temp.key('dg2') and action='transfer_in' and reason<>'' and (after_data->>'from')::uuid=pg_temp.key('dg1')),
 'Group 1''s history shows the move out, Group 2''s the move in, with the reason');
select pg_temp.ok((select count(*)=0 from public.session_attendance a join public.group_sessions s on s.id=a.session_id where s.group_id=pg_temp.key('dg1') and a.user_id=pg_temp.key('s14'))
 and (select count(*)=2 from public.session_attendance a join public.group_sessions s on s.id=a.session_id join public.group_memberships m on m.id=a.membership_id
  where s.group_id=pg_temp.key('dg2') and a.user_id=pg_temp.key('s14') and m.group_id=pg_temp.key('dg2') and s.starts_at>=m.starts_at),
 'the dated history agrees: no mark in Group 1 after the move, two in Group 2 on its membership');
select pg_temp.ok((select count(*)=0 from private.exam_attempts where user_id=pg_temp.key('s14') and window_group_id=pg_temp.key('dg1')),'no try of Demo Student 14 counts for Group 1 after the move');
select pg_temp.ok((select count(*)=0 from public.session_attendance a join public.group_memberships m on m.id=a.membership_id join public.group_sessions s on s.id=a.session_id
  where s.group_id in (pg_temp.key('dg1'),pg_temp.key('dg2')) and (m.group_id<>s.group_id or s.starts_at<m.starts_at or (m.ends_at is not null and s.starts_at>=m.ends_at))),
 'every saved mark of the demo sits inside its membership''s dates');
set local role authenticated; select pg_temp.claim('admin');
select pg_temp.ok((public.platform_demo_status(pg_temp.key('demo'))->>'latestSeedVersion')::int=12 and (public.platform_demo_status(pg_temp.key('demo'))->>'seedVersion')::int=12,'the status reports 11 as the latest');
reset role;
select set_config('gm.clear',private.demo_clear_core(pg_temp.key('demo'),pg_temp.uid('admin'))::text,true);
select pg_temp.ok((select count(*)=0 from public.study_groups g join public.course_offerings o on o.id=g.offering_id join public.courses c on c.id=o.course_id where c.organization_id=pg_temp.key('demo'))
 and (select count(*)=0 from private.demo_seed_rows where organization_id=pg_temp.key('demo'))
 and (select count(*)=0 from public.group_memberships where user_id=pg_temp.key('s14'))
 and (select count(*)=0 from private.group_audit where group_id in (pg_temp.key('dg1'),pg_temp.key('dg2'))),'Clear removes the Groups, both memberships of the move and its history rows');
select pg_temp.ok((private.demo_fill_core(pg_temp.key('demo'),pg_temp.uid('admin'))->>'seedVersion')::int=12,'a cleared space can be filled again');

select count(*)::integer group_move_tests from gm_results;
rollback;
