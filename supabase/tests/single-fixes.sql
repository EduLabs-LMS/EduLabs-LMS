-- Disposable local PostgreSQL only; every change rolls back; synthetic data only. Migration 20261224120000_single_fixes.sql (FIX_LIST A0-09, A0-14, A1-06, A1-07, A2a-06, A2a-10, A4-05,
-- A5-05, A5-06, A5-07, A6a-07, A6a-08, A6a-09; track H). Every check is one line in sf_results: the label, what the database answered (got), what it must answer (want).
-- A refusal is read as 'ERR <sqlstate> <message>', a value as itself. The same file runs on the parent's migrations in "observe" mode (the proof runner changes the one
-- sf.observe line below and prints every row instead of stopping at the first difference): that is the "before" column of the write-up. In the normal run a difference
-- stops the suite. The wait of a student's save behind a teacher's rename is scripts/single-fixes-proof.cjs.
begin;
create temp table sf_results(label text primary key,got text,want text,passed boolean not null,at timestamptz not null default clock_timestamp());
grant select,insert on sf_results to authenticated,anon;
create temp table sf_users(label text primary key,id uuid not null);
grant select,insert on sf_users to authenticated,anon;
select set_config('sf.observe','off',true);
select set_config('sf.run',gen_random_uuid()::text,true);
select set_config('sf.'||k,gen_random_uuid()::text,true) from unnest(array['org','org2','org3','course','off','ch','lesson','seg','hwcourse','hwoff','hwch','hwlesson','xcourse','xoff']) k;

-- A statement's answer as text: its first value, or 'ERR <sqlstate> <message>' (the work of a refused statement is rolled back). try_detail adds the detail.
create function pg_temp.try(q text) returns text language plpgsql as $$declare r text;c text;m text;begin
 begin execute q into r; return coalesce(r,'(null)'); exception when others then get stacked diagnostics c=returned_sqlstate,m=message_text; return 'ERR '||c||' '||m; end; end$$;
create function pg_temp.try_detail(q text) returns text language plpgsql as $$declare r text;c text;m text;d text;begin
 begin execute q into r; return coalesce(r,'(null)'); exception when others then get stacked diagnostics c=returned_sqlstate,m=message_text,d=pg_exception_detail; return 'ERR '||c||' '||m||' | '||coalesce(left(d,60),'(no detail)'); end; end$$;
-- probe: a statement's answer, always rolled back (what a refused statement must not have done, an accepted one must not leave behind); probe_after also reads a second expression
-- inside the same subtransaction before the rollback (what the accepted statement left behind), only when the statement was accepted.
create function pg_temp.probe_after(q text,after text) returns text language plpgsql as $$declare r text;a text;c text;m text;begin
 begin execute q into r; if after is not null then execute after into a; end if; r:=left(coalesce(r,'(null)'),40)||coalesce(' / '||a,''); raise exception 'rollback' using errcode='P0T01';
 exception when sqlstate 'P0T01' then return r; when others then get stacked diagnostics c=returned_sqlstate,m=message_text; return 'ERR '||c||' '||m; end; end$$;
create function pg_temp.probe(q text) returns text language sql as $$select pg_temp.probe_after(q,null)$$;
-- The same, as the database owner (to read private tables).
create function pg_temp.sd(q text) returns text language plpgsql security definer set search_path='' as $$declare r text;c text;m text;begin
 begin execute q into r; return coalesce(r,'(null)'); exception when others then get stacked diagnostics c=returned_sqlstate,m=message_text; return 'ERR '||c||' '||m; end; end$$;
create function pg_temp.eq(p_label text,got text,want text) returns void language plpgsql as $$begin
 insert into pg_temp.sf_results values(p_label,got,want,got is not distinct from want);
 if got is distinct from want and current_setting('sf.observe')<>'on' then raise exception 'FAILED % expected "%" got "%"',p_label,want,got; end if; end$$;
-- A value that is only recorded (a premise or a probe, no verdict).
create function pg_temp.note(p_label text,got text) returns void language sql as $$insert into pg_temp.sf_results values(p_label,got,'(note)',true)$$;
create function pg_temp.claim(label text) returns void language plpgsql set search_path='' as $$begin
 perform set_config('request.jwt.claims',jsonb_build_object('iss','https://securetoken.google.com/diagonproduction','aud','diagonproduction','role','authenticated','email_verified',true,
  'email',label||'.'||current_setting('sf.run')||'@example.test','auth_time',floor(extract(epoch from now()))::bigint,'sub','sf-'||current_setting('sf.run')||'-'||label)::text,true);end$$;
create function pg_temp.key(k text) returns uuid language sql as $$select current_setting('sf.'||k)::uuid$$;
create function pg_temp.uid(k text) returns uuid language sql as $$select id from pg_temp.sf_users where label=k$$;
create function pg_temp.ts(tbl text,i uuid) returns timestamptz language plpgsql security definer set search_path='' as $$declare r timestamptz;begin execute format('select updated_at from %s where id=%L',tbl,i) into r;return r;end$$;
create function pg_temp.src(sig text) returns text language sql security definer as $$select regexp_replace(prosrc,'--[^\n]*','','g') from pg_proc where oid=sig::regprocedure$$;
-- The row-lock statements of a function body, in order (as lock-set-run.sql reads them).
create function pg_temp.locks(sig text) returns text language sql security definer as $$
 select coalesce(string_agg(lower(m[1])||coalesce(lower(m[2]),'')||coalesce(lower(m[4]),''),' | '),'(none)') from pg_proc p,
  regexp_matches(regexp_replace(p.prosrc,'--[^\n]*','','g'),'\mfor (no key update|key share|update|share)\M( of [a-z_]+(, ?[a-z_]+)*)?( nowait| skip locked)?','gi') m where p.oid=sig::regprocedure$$;

-- Everyone signs in with Firebase first, so each has a profile.
set local role authenticated;
do $$ declare label text; begin
 foreach label in array array['adm','owner','own2','sus','s1','s2','s3','s4','xown'] loop
  perform pg_temp.claim(label); insert into pg_temp.sf_users values(label,public.onboard_firebase_profile());
 end loop;
end $$;
reset role;
insert into private.platform_admins(user_id,note) select id,'synthetic test admin' from pg_temp.sf_users where label='adm';
-- Space X: course with chapters, a run with students, groups for the homework and the exam; the owner is the teacher.
insert into public.organizations(id,name,slug) values(pg_temp.key('org'),'Synthetic single fixes','sf-'||current_setting('sf.run')),(pg_temp.key('org2'),'Synthetic two owners','sf2-'||current_setting('sf.run')),
 (pg_temp.key('org3'),'Synthetic other','sf3-'||current_setting('sf.run'));
insert into public.organization_memberships(organization_id,user_id,role,status,joined_at) values
 (pg_temp.key('org'),pg_temp.uid('owner'),'owner','active',now()),(pg_temp.key('org2'),pg_temp.uid('own2'),'owner','active',now()),(pg_temp.key('org2'),pg_temp.uid('sus'),'owner','active',now()),
 (pg_temp.key('org3'),pg_temp.uid('xown'),'owner','active',now());
insert into public.courses(id,organization_id,title,slug,status,visibility,created_by) values(pg_temp.key('course'),pg_temp.key('org'),'Synthetic content','sf-content','published','private',pg_temp.uid('owner')),
 (pg_temp.key('hwcourse'),pg_temp.key('org'),'Synthetic homework course','sf-hw','published','private',pg_temp.uid('owner'));
insert into public.course_offerings(id,course_id,name,delivery_mode,status) values(pg_temp.key('off'),pg_temp.key('course'),'Content run','scheduled','active'),(pg_temp.key('hwoff'),pg_temp.key('hwcourse'),'Homework run','scheduled','active');
insert into public.enrollments(offering_id,user_id,status,enrolled_at) select pg_temp.key('off'),pg_temp.uid(l),'active',now()-interval '1 day' from unnest(array['s1','s2']) l;
insert into public.enrollments(offering_id,user_id,status,enrolled_at) select pg_temp.key('hwoff'),pg_temp.uid(l),'active',now()-interval '1 day' from unnest(array['s1','s2','s3','s4']) l;
insert into public.course_modules(id,course_id,title,position) values(pg_temp.key('hwch'),pg_temp.key('hwcourse'),'Electricity',0);
insert into public.lessons(id,module_id,title,position,status) values(pg_temp.key('hwlesson'),pg_temp.key('hwch'),'Ohm',0,'published');

-- ===== A0-14: is_enrolled reads the clock like the other checks =====
select pg_temp.eq('A0-14 is_enrolled reads clock_timestamp(), not now()',(pg_temp.src('private.is_enrolled(uuid)') ~ 'clock_timestamp\(\)' and pg_temp.src('private.is_enrolled(uuid)') !~ '\mnow\(\)')::text,'true');
select pg_temp.claim('s1');
update public.enrollments set expires_at=clock_timestamp()+interval '300 milliseconds' where offering_id=pg_temp.key('off') and user_id=pg_temp.uid('s1');
select pg_temp.eq('A0-14 a student is enrolled just before the enrollment ends',pg_temp.sd(format('select private.is_enrolled(%L)::text',pg_temp.key('off'))),'true');
select pg_sleep(0.6);
select pg_temp.eq('A0-14 the same transaction 0.6 s later: not enrolled (now() would still say yes)',pg_temp.sd(format('select private.is_enrolled(%L)::text',pg_temp.key('off'))),'false');
update public.enrollments set expires_at=null where offering_id=pg_temp.key('off') and user_id=pg_temp.uid('s1');

-- ===== A1-06: the last-owner rule counts owners who can sign in =====
update public.profiles set status='suspended' where id=pg_temp.uid('sus');
select pg_temp.eq('A1-06 the only owner who can sign in may not leave (the other owner is suspended)',
 pg_temp.probe(format('with d as (delete from public.organization_memberships where organization_id=%L and user_id=%L returning 1) select count(*)::text from d',pg_temp.key('org2'),pg_temp.uid('own2'))),'ERR 23514 Organization requires an active owner');
select pg_temp.eq('A1-06 nor may that owner become an admin',
 pg_temp.probe(format($q$with d as (update public.organization_memberships set role='admin' where organization_id=%L and user_id=%L returning 1) select count(*)::text from d$q$,pg_temp.key('org2'),pg_temp.uid('own2'))),'ERR 23514 Organization requires an active owner');
select pg_temp.eq('A1-06 the space still has its owner',(select count(*)::text from public.organization_memberships where organization_id=pg_temp.key('org2') and role='owner' and status='active'),'2');
update public.profiles set status='active' where id=pg_temp.uid('sus');
select pg_temp.eq('A1-06 with the second owner active again the first may leave',
 pg_temp.try(format('with d as (delete from public.organization_memberships where organization_id=%L and user_id=%L returning 1) select count(*)::text from d',pg_temp.key('org2'),pg_temp.uid('own2'))),'1');
select pg_temp.eq('A1-06 the last-owner trigger carries the 3 s lock limit (unchanged)',(select (proconfig @> array['lock_timeout=3s'])::text from pg_proc where oid='private.protect_last_owner()'::regprocedure),'true');

-- ===== A1-07: a new provisioning is refused while the same email has an expired, never-accepted space =====
create function pg_temp.req(email text) returns jsonb language sql as $$
 select jsonb_build_object('teacherEmail',email,'spaceName','Synthetic space','systems',jsonb_build_array(jsonb_build_object('label','Egyptian National','grades',jsonb_build_array(jsonb_build_object('key','g3','label','Third Secondary')))),
  'subjects',jsonb_build_array(jsonb_build_object('key','phy','label','Physics')),'course',jsonb_build_object('title','Physics','gradeKey','g3','subjectKey','phy'))$$;
create function pg_temp.hash(secret text) returns text language sql as $$select encode(sha256(convert_to(secret||current_setting('sf.run'),'utf8')),'hex')$$;
create function pg_temp.inv_org(email text,p_status text) returns uuid language sql security definer set search_path='' as $$select organization_id from private.teacher_invitations where email=lower($1) and status=$2 order by created_at desc limit 1$$;
create function pg_temp.spaces(email text) returns text language sql security definer set search_path='' as $$select count(distinct organization_id)::text from private.teacher_invitations where email=lower($1)$$;
set local role authenticated; select pg_temp.claim('adm');
select pg_temp.eq('A1-07 a first provisioning works',left(pg_temp.try(format('select public.platform_provision_teacher(%L::jsonb,%L)::text',pg_temp.req('late.'||current_setting('sf.run')||'@example.test'),pg_temp.hash('one'))),1),'{');
reset role;
update private.teacher_invitations set created_at=now()-interval '3 days',expires_at=now()-interval '1 day' where email='late.'||current_setting('sf.run')||'@example.test';
set local role authenticated; select pg_temp.claim('adm');
select pg_temp.eq('A1-07 the same email again, the first invitation expired: refused, with the way out',
 pg_temp.probe_after(format('select public.platform_provision_teacher(%L::jsonb,%L)::text',pg_temp.req('late.'||current_setting('sf.run')||'@example.test'),pg_temp.hash('two')),format('select pg_temp.spaces(%L)','late.'||current_setting('sf.run')||'@example.test')),
 'ERR 23505 An expired invitation already exists for this email. Reissue it instead.');
select pg_temp.eq('A1-07 no second space was made',pg_temp.spaces('late.'||current_setting('sf.run')||'@example.test'),'1');
select pg_temp.eq('A1-07 another email is not affected',left(pg_temp.try(format('select public.platform_provision_teacher(%L::jsonb,%L)::text',pg_temp.req('other.'||current_setting('sf.run')||'@example.test'),pg_temp.hash('three'))),1),'{');
select pg_temp.eq('A1-07 Reissue still works for the expired space',
 left(pg_temp.try(format('select public.platform_reissue_teacher_invitation(%L,%L,7)::text',pg_temp.inv_org('late.'||current_setting('sf.run')||'@example.test','pending'),pg_temp.hash('four'))),1),'{');
select pg_temp.eq('A1-07 with a live invitation the old refusal stands',
 pg_temp.try(format('select public.platform_provision_teacher(%L::jsonb,%L)::text',pg_temp.req('late.'||current_setting('sf.run')||'@example.test'),pg_temp.hash('five'))),'ERR 23505 A pending invitation already exists for this email');
select pg_temp.eq('A1-07 after a revoke (not expired, not accepted) a new provisioning is allowed',
 (select left(pg_temp.try(format('select public.platform_revoke_teacher_invitation(%L)::text',pg_temp.inv_org('late.'||current_setting('sf.run')||'@example.test','pending'))),1)||
  left(pg_temp.try(format('select public.platform_provision_teacher(%L::jsonb,%L)::text',pg_temp.req('late.'||current_setting('sf.run')||'@example.test'),pg_temp.hash('six'))),1)),'{{');
reset role;

-- ===== A2a-06 and A2a-10: an archived course refuses content edits; chapter details are the name, the summary and the description =====
set local role authenticated; select pg_temp.claim('owner');
select set_config('sf.m1',public.edit_learning_content(pg_temp.key('course'),'create_module',null,null,null,'{"title":"Chapter one"}')::text,true);
select set_config('sf.l1',public.edit_learning_content(pg_temp.key('course'),'create_lesson',null,current_setting('sf.m1')::uuid,null,'{"title":"Lesson one"}')::text,true);
select set_config('sf.s1',public.edit_learning_content(pg_temp.key('course'),'create_segment',null,current_setting('sf.l1')::uuid,null,'{"title":"Part one"}')::text,true);
reset role;
insert into public.lesson_blocks(id,lesson_id,block_type,position,content) values('f0000000-0000-0000-0000-0000000000c1',current_setting('sf.l1')::uuid,'text',0,'{"text":"one"}');
update public.courses set status='archived' where id=pg_temp.key('course');
set local role authenticated; select pg_temp.claim('owner');
select pg_temp.eq('A2a-06 edit_lesson on an archived course is refused',pg_temp.probe(format($q$select public.edit_learning_content(%L,'edit_lesson',%L,null,%L,'{"title":"Lesson one","description":"x","status":"draft"}')::text$q$,pg_temp.key('course'),current_setting('sf.l1'),pg_temp.ts('public.lessons',current_setting('sf.l1')::uuid))),'ERR PT409 Course archived');
select pg_temp.eq('A2a-06 edit_segment (publish a part) is refused',pg_temp.probe(format($q$select public.edit_learning_content(%L,'edit_segment',%L,null,%L,'{"title":"Part one","description":"x","status":"published"}')::text$q$,pg_temp.key('course'),current_setting('sf.s1'),pg_temp.ts('public.lesson_segments',current_setting('sf.s1')::uuid))),'ERR PT409 Course archived');
select pg_temp.eq('A2a-06 edit_block is refused',pg_temp.probe(format($q$select public.edit_learning_content(%L,'edit_block','f0000000-0000-0000-0000-0000000000c1',null,%L,'{"text":"two"}')::text$q$,pg_temp.key('course'),pg_temp.ts('public.lesson_blocks','f0000000-0000-0000-0000-0000000000c1'))),'ERR PT409 Course archived');
select pg_temp.eq('A2a-06 edit_module_details is refused',pg_temp.probe(format($q$select public.edit_learning_content(%L,'edit_module_details',%L,null,%L,'{"title":"Renamed","summary":"s","description":"d"}')::text$q$,pg_temp.key('course'),current_setting('sf.m1'),pg_temp.ts('public.course_modules',current_setting('sf.m1')::uuid))),'ERR PT409 Course archived');
select pg_temp.eq('A2a-06 edit_course_structure refuses too (the model)',pg_temp.try(format($q$select public.edit_course_structure(%L,'rename_lesson',%L,null,%L,'{"title":"x"}')::text$q$,pg_temp.key('course'),current_setting('sf.l1'),pg_temp.ts('public.lessons',current_setting('sf.l1')::uuid))),'ERR PT409 Course archived');
select pg_temp.eq('A2a-06 nothing changed in the archived course',(select (title='Lesson one' and coalesce(description,'')<>'x')::text from public.lessons where id=current_setting('sf.l1')::uuid),'true');
select pg_temp.claim('s1');
select pg_temp.eq('A2a-06 a caller who may not edit the course is still told so first (42501)',pg_temp.try(format($q$select public.edit_learning_content(%L,'edit_lesson',%L,null,now(),'{"title":"x","description":"","status":"draft"}')::text$q$,pg_temp.key('course'),current_setting('sf.l1'))),'ERR 42501 Content editing denied');
reset role;
update public.courses set status='published' where id=pg_temp.key('course');
set local role authenticated; select pg_temp.claim('owner');
select pg_temp.eq('A2a-06 a published course edits as before',pg_temp.try(format($q$select (public.edit_learning_content(%L,'edit_lesson',%L,null,%L,'{"title":"Lesson one","description":"x","status":"draft"}') is not null)::text$q$,pg_temp.key('course'),current_setting('sf.l1'),pg_temp.ts('public.lessons',current_setting('sf.l1')::uuid))),'true');
select pg_temp.eq('A2a-10 chapter details take a name, a summary and a description only',pg_temp.try(format($q$select (public.edit_learning_content(%L,'edit_module_details',%L,null,%L,'{"title":"Renamed","summary":"Short","description":"Long"}') is not null)::text$q$,pg_temp.key('course'),current_setting('sf.m1'),pg_temp.ts('public.course_modules',current_setting('sf.m1')::uuid))),'true');
select pg_temp.eq('A2a-10 the chapter is still a Chapter, numbered by its position',(select (title='Renamed' and summary='Short' and description='Long' and group_type='Chapter' and chapter_number=position+1)::text from public.course_modules where id=current_setting('sf.m1')::uuid),'true');
select pg_temp.eq('A2a-10 a chapter type and number are refused, not silently discarded',pg_temp.try(format($q$select public.edit_learning_content(%L,'edit_module_details',%L,null,%L,'{"title":"Renamed","group_type":"Unit","chapter_number":7}')::text$q$,pg_temp.key('course'),current_setting('sf.m1'),pg_temp.ts('public.course_modules',current_setting('sf.m1')::uuid))),'ERR 23514 Invalid chapter details');
select pg_temp.eq('A2a-10 a chapter type alone is refused',pg_temp.try(format($q$select public.edit_learning_content(%L,'edit_module_details',%L,null,%L,'{"title":"Renamed","group_type":"Unit"}')::text$q$,pg_temp.key('course'),current_setting('sf.m1'),pg_temp.ts('public.course_modules',current_setting('sf.m1')::uuid))),'ERR 23514 Invalid chapter details');
select pg_temp.eq('A2a-10 a name is still needed',pg_temp.try(format($q$select public.edit_learning_content(%L,'edit_module_details',%L,null,%L,'{"summary":"x"}')::text$q$,pg_temp.key('course'),current_setting('sf.m1'),pg_temp.ts('public.course_modules',current_setting('sf.m1')::uuid))),'ERR 23514 Invalid chapter details');
reset role;

-- ===== A4-05: a weekly slot in the skipped hour is created at the first valid time after =====
select pg_temp.note('A4-05 premise: 2027-04-30 00:30 does not exist in Cairo (the old rule skipped it)',(((date '2027-04-30'+time '00:30') at time zone 'Africa/Cairo') at time zone 'Africa/Cairo' <> date '2027-04-30'+time '00:30')::text);
select pg_temp.eq('A4-05 Friday 2027-04-30 00:00 is created at 01:00 (22:00 UTC the day before)',pg_temp.try($q$select private.group_slot_time(date '2027-04-30',time '00:00','Africa/Cairo')::text$q$),'2027-04-29 22:00:00+00');
select pg_temp.eq('A4-05 Friday 2027-04-30 00:30 is created at 01:00',pg_temp.try($q$select private.group_slot_time(date '2027-04-30',time '00:30','Africa/Cairo')::text$q$),'2027-04-29 22:00:00+00');
select pg_temp.eq('A4-05 Friday 2027-04-30 01:00 is kept',pg_temp.try($q$select private.group_slot_time(date '2027-04-30',time '01:00','Africa/Cairo')::text$q$),'2027-04-29 22:00:00+00');
select pg_temp.eq('A4-05 Friday 2027-04-30 01:30 is kept',pg_temp.try($q$select private.group_slot_time(date '2027-04-30',time '01:30','Africa/Cairo')::text$q$),'2027-04-29 22:30:00+00');
select pg_temp.eq('A4-05 Thursday 2027-04-29 23:30 is kept',pg_temp.try($q$select private.group_slot_time(date '2027-04-29',time '23:30','Africa/Cairo')::text$q$),'2027-04-29 21:30:00+00');
select pg_temp.eq('A4-05 Thursday 2027-10-28 23:30 (the hour that happens twice) is kept once, at the standard-time instant',pg_temp.try($q$select private.group_slot_time(date '2027-10-28',time '23:30','Africa/Cairo')::text$q$),'2027-10-28 21:30:00+00');
select pg_temp.eq('A4-05 an ordinary day is unchanged',pg_temp.try($q$select private.group_slot_time(date '2026-12-17',time '18:00','Africa/Cairo')::text$q$),'2026-12-17 16:00:00+00');
select pg_temp.eq('A4-05 materialize_group creates every slot through the helper',(pg_temp.src('private.materialize_group(uuid)') ~ 'private\.group_slot_time\(d,r\.local_time,g\.timezone\)')::text,'true');
-- A real schedule: Mondays 18:00, materialized for a window that is already past, then topped up by materialize_group.
select set_config('sf.grp',gen_random_uuid()::text,true);
insert into public.study_groups(id,offering_id,name,mode,location,created_by) values(current_setting('sf.grp')::uuid,pg_temp.key('off'),'Synthetic weekly','center','Room 1',pg_temp.uid('owner'));
insert into public.group_schedules(group_id,weekday,local_time,duration_minutes,materialized_through,created_at) values(current_setting('sf.grp')::uuid,1,'18:00',60,((clock_timestamp() at time zone 'Africa/Cairo')::date)-1,now()-interval '30 days');
select private.materialize_group(current_setting('sf.grp')::uuid);
select pg_temp.eq('A4-05 a weekly slot of an ordinary day lands at its local time',(select (count(*)>=10 and bool_and((starts_at at time zone 'Africa/Cairo')::time='18:00' and extract(dow from starts_at at time zone 'Africa/Cairo')=1 and ends_at=starts_at+interval '60 minutes'))::text from public.group_sessions where group_id=current_setting('sf.grp')::uuid),'true');

-- ===== Homework fixtures: a published homework with a choice question, an essay and a choice =====
create temp table sf_q(k text primary key,id uuid not null); grant select,insert on sf_q to authenticated,anon;
insert into sf_q select k,gen_random_uuid() from unnest(array['q1','A','B','q2','q3','x','y']) k;
create function pg_temp.q(k text) returns uuid language sql as $$select id from pg_temp.sf_q where k=$1$$;
create function pg_temp.def(p_title text,p_deadline text) returns jsonb language sql as $$
 select jsonb_build_object('title',p_title,'instructions','','mode','PLATFORM_QUESTIONS','published',true,'usesMarks',true,'filePoints',10,'modelAnswer','Private worked answer','solutionVideo','','solutionVideoId',null,
  'referenceIds','[]'::jsonb,'solutionIds','[]'::jsonb,'rules',jsonb_build_object('deadline',p_deadline),
  'questions',jsonb_build_array(
   jsonb_build_object('id',pg_temp.q('q1'),'type','single_choice','text','','imageId',null,'points',2,'responseMode','text','modelAnswer','',
    'options',jsonb_build_array(jsonb_build_object('id',pg_temp.q('A'),'text',''),jsonb_build_object('id',pg_temp.q('B'),'text','')),'correctIds',jsonb_build_array(pg_temp.q('B'))),
   jsonb_build_object('id',pg_temp.q('q2'),'type','essay','text','Explain','imageId',null,'points',6,'responseMode','text','modelAnswer','Model','options','[]'::jsonb,'correctIds','[]'::jsonb),
   jsonb_build_object('id',pg_temp.q('q3'),'type','single_choice','text','Pick','imageId',null,'points',2,'responseMode','text','modelAnswer','',
    'options',jsonb_build_array(jsonb_build_object('id',pg_temp.q('x'),'text','Yes'),jsonb_build_object('id',pg_temp.q('y'),'text','No')),'correctIds',jsonb_build_array(pg_temp.q('x')))))$$;
create function pg_temp.ans(essay text,withfiles boolean default true) returns jsonb language sql as $$
 select jsonb_build_object('answers',jsonb_build_array(
  jsonb_build_object('questionId',pg_temp.q('q1'),'optionIds',jsonb_build_array(pg_temp.q('B')),'text','','fileIds','[]'::jsonb),
  jsonb_build_object('questionId',pg_temp.q('q2'),'optionIds','[]'::jsonb,'text',essay,'fileIds','[]'::jsonb),
  jsonb_build_object('questionId',pg_temp.q('q3'),'optionIds',jsonb_build_array(pg_temp.q('x')),'text','','fileIds','[]'::jsonb)))||case when withfiles then jsonb_build_object('fileIds','[]'::jsonb) else '{}'::jsonb end$$;
create function pg_temp.rev(s uuid) returns bigint language sql security definer set search_path='' as $$select revision from public.homework_submissions where id=s$$;
create function pg_temp.nresp(s uuid) returns text language sql security definer set search_path='' as $$select count(*)::text from public.homework_responses where submission_id=s$$;
set local role authenticated; select pg_temp.claim('owner');
select set_config('sf.h1',public.save_homework(null,pg_temp.key('hwoff'),pg_temp.key('hwlesson'),null,null,pg_temp.def('Synthetic homework',to_jsonb(clock_timestamp()+interval '30 days')#>>'{}'))::text,true);

-- ===== A5-05: a null or incomplete save never deletes draft answers =====
select pg_temp.claim('s1');
select set_config('sf.sub1',(public.homework_work(current_setting('sf.h1')::uuid,'start')->>'id'),true);
select pg_temp.eq('A5-05 a complete save is stored (3 answers)',pg_temp.try(format($q$select (public.homework_work(%L,'save',%L,%s,%L::jsonb)->>'id')$q$,current_setting('sf.h1'),current_setting('sf.sub1'),pg_temp.rev(current_setting('sf.sub1')::uuid),pg_temp.ans('An answer')))||' '||pg_temp.nresp(current_setting('sf.sub1')::uuid),current_setting('sf.sub1')||' 3');
select pg_temp.eq('A5-05 a save with no payload (null) is refused, and deletes nothing',pg_temp.probe_after(format($q$select (public.homework_work(%L,'save',%L,%s,null)->>'id')$q$,current_setting('sf.h1'),current_setting('sf.sub1'),pg_temp.rev(current_setting('sf.sub1')::uuid)),format('select pg_temp.nresp(%L)',current_setting('sf.sub1'))),'ERR 23514 Invalid answer snapshot');
select pg_temp.eq('A5-05 a save with an empty object is refused, and deletes nothing',pg_temp.probe_after(format($q$select (public.homework_work(%L,'save',%L,%s,'{}')->>'id')$q$,current_setting('sf.h1'),current_setting('sf.sub1'),pg_temp.rev(current_setting('sf.sub1')::uuid)),format('select pg_temp.nresp(%L)',current_setting('sf.sub1'))),'ERR 23514 Invalid answer snapshot');
select pg_temp.eq('A5-05 a save without the files list is refused',pg_temp.probe(format($q$select (public.homework_work(%L,'save',%L,%s,%L::jsonb)->>'id')$q$,current_setting('sf.h1'),current_setting('sf.sub1'),pg_temp.rev(current_setting('sf.sub1')::uuid),pg_temp.ans('x',false))),'ERR 23514 Invalid answer snapshot');
select pg_temp.eq('A5-05 a save without the answers list is refused',pg_temp.probe(format($q$select (public.homework_work(%L,'save',%L,%s,'{"fileIds":[]}')->>'id')$q$,current_setting('sf.h1'),current_setting('sf.sub1'),pg_temp.rev(current_setting('sf.sub1')::uuid))),'ERR 23514 Invalid answer snapshot');
select pg_temp.eq('A5-05 the draft still has its 3 answers',pg_temp.nresp(current_setting('sf.sub1')::uuid),'3');

-- ===== A5-06: an Arabic essay has the same length as an English one =====
select pg_temp.eq('A5-06 20,000 English letters are stored',pg_temp.try(format($q$select (public.homework_work(%L,'save',%L,%s,%L::jsonb)->>'id')$q$,current_setting('sf.h1'),current_setting('sf.sub1'),pg_temp.rev(current_setting('sf.sub1')::uuid),pg_temp.ans(repeat('a',20000)))),current_setting('sf.sub1'));
select pg_temp.eq('A5-06 20,000 Arabic letters (40,000 bytes) are stored',pg_temp.try(format($q$select (public.homework_work(%L,'save',%L,%s,%L::jsonb)->>'id')$q$,current_setting('sf.h1'),current_setting('sf.sub1'),pg_temp.rev(current_setting('sf.sub1')::uuid),pg_temp.ans(repeat('ع',20000)))),current_setting('sf.sub1'));
select pg_temp.eq('A5-06 20,001 Arabic letters are refused by the function, not by the table',pg_temp.try(format($q$select (public.homework_work(%L,'save',%L,%s,%L::jsonb)->>'id')$q$,current_setting('sf.h1'),current_setting('sf.sub1'),pg_temp.rev(current_setting('sf.sub1')::uuid),pg_temp.ans(repeat('ع',20001)))),'ERR 23514 Invalid question answer');
select pg_temp.eq('A5-06 20,000 four-byte characters (80,000 bytes and more) get the same clear refusal, never the raw table error',pg_temp.try(format($q$select (public.homework_work(%L,'save',%L,%s,%L::jsonb)->>'id')$q$,current_setting('sf.h1'),current_setting('sf.sub1'),pg_temp.rev(current_setting('sf.sub1')::uuid),pg_temp.ans(repeat(chr(128512),20000)))),'ERR 23514 Invalid question answer');
select pg_temp.eq('A5-06 the longest Arabic answer is kept',pg_temp.sd(format($q$select (length(response->>'text')=20000 and replace(response->>'text','ع','')='')::text from public.homework_responses where submission_id=%L and question_id=%L$q$,current_setting('sf.sub1'),pg_temp.q('q2'))),'true');
select pg_temp.eq('A5-06 the table limit is 80,000 bytes',(select pg_get_constraintdef(oid) from pg_constraint where conrelid='public.homework_responses'::regclass and conname='homework_responses_response_check'),'CHECK ((octet_length((response)::text) <= 80000))');

-- ===== A5-07: students who have not started see only the newest version =====
reset role;
select pg_temp.note('A5-07 premise: the first version is published',(select status from public.homework_assignments where id=current_setting('sf.h1')::uuid));
set local role authenticated; select pg_temp.claim('owner');
select set_config('sf.h2',public.homework_lifecycle(current_setting('sf.h1')::uuid,'clone',(select revision from public.homework_assignments where id=current_setting('sf.h1')::uuid))::text,true);
select pg_temp.eq('A5-07 the corrected version is a draft at first',(select status from public.homework_assignments where id=current_setting('sf.h2')::uuid),'draft');
reset role;
update public.homework_assignments set deadline_at=clock_timestamp()+interval '30 days' where id=current_setting('sf.h2')::uuid;
set local role authenticated; select pg_temp.claim('owner');
select pg_temp.eq('A5-07 the corrected version is published',pg_temp.try(format($q$select public.homework_lifecycle(%L,'publish',%s)::text$q$,current_setting('sf.h2'),(select revision from public.homework_assignments where id=current_setting('sf.h2')::uuid))),current_setting('sf.h2'));
select pg_temp.eq('A5-07 the teacher sees both versions',(select count(*)::text from public.homework_assignments where lesson_id=pg_temp.key('hwlesson')),'2');
select pg_temp.claim('s2');
select pg_temp.eq('A5-07 a student with no work sees only the newest version',(select string_agg(version::text,',' order by version) from public.homework_assignments where lesson_id=pg_temp.key('hwlesson')),'2');
select pg_temp.eq('A5-07 and cannot start the old version',pg_temp.probe(format($q$select (public.homework_work(%L,'start')->>'id')$q$,current_setting('sf.h1'))),'ERR 42501 Active enrollment required');
select pg_temp.claim('s1');
select pg_temp.eq('A5-07 a student with work on the old version keeps seeing both',(select string_agg(version::text,',' order by version) from public.homework_assignments where lesson_id=pg_temp.key('hwlesson')),'1,2');
select pg_temp.eq('A5-07 and keeps saving the old version',pg_temp.try(format($q$select (public.homework_work(%L,'save',%L,%s,%L::jsonb)->>'id')$q$,current_setting('sf.h1'),current_setting('sf.sub1'),pg_temp.rev(current_setting('sf.sub1')::uuid),pg_temp.ans('Still mine'))),current_setting('sf.sub1'));
select pg_temp.eq('A5-07 and hands it in',pg_temp.try(format($q$select (public.homework_work(%L,'submit',%L,%s)->>'status')$q$,current_setting('sf.h1'),current_setting('sf.sub1'),pg_temp.rev(current_setting('sf.sub1')::uuid))),'submitted');
select pg_temp.claim('s2');
select pg_temp.eq('A5-07 the new version starts as before',pg_temp.try(format($q$select ((public.homework_work(%L,'start')->>'id') is not null)::text$q$,current_setting('sf.h2'))),'true');
reset role;
update public.homework_assignments set status='draft' where id=current_setting('sf.h2')::uuid;
set local role authenticated;
select pg_temp.claim('s3');
select pg_temp.eq('A5-07 with no newer published version the old one is open to a new student again',(select string_agg(version::text,',' order by version) from public.homework_assignments where lesson_id=pg_temp.key('hwlesson')),'1');
reset role;

-- ===== Exam fixtures: a same-time online exam that opened 10 minutes ago, with a try started by s1 =====
insert into public.courses(id,organization_id,title,slug,status,visibility,created_by) values(pg_temp.key('xcourse'),pg_temp.key('org'),'Synthetic exams course','sf-exams','published','private',pg_temp.uid('owner'));
insert into public.course_offerings(id,course_id,name,delivery_mode,status) values(pg_temp.key('xoff'),pg_temp.key('xcourse'),'Exam run','scheduled','active');
insert into public.enrollments(offering_id,user_id,status,enrolled_at) select pg_temp.key('xoff'),pg_temp.uid(l),'active',now()-interval '1 day' from unnest(array['s1','s2','s3']) l;
create function pg_temp.iso(i interval) returns text language sql as $$select to_char(now()+i,'YYYY-MM-DD"T"HH24:MI:SSTZH:TZM')$$;
create function pg_temp.questions() returns jsonb language sql as $$
 select jsonb_build_array(
  jsonb_build_object('type','choice','text','Unit of current?','points',2,'options',jsonb_build_array('Volt','Ampere','Ohm'),'correct',jsonb_build_array(1)),
  jsonb_build_object('type','number','text','g in m/s2','points',2,'numberValue',9.81,'tolerance',0.05),
  jsonb_build_object('type','essay','text','Explain Ohm''s law','points',5,'responseMode','text'))$$;
create function pg_temp.exrev(e uuid) returns bigint language sql security definer set search_path='' as $$select revision from private.exams where id=e$$;
create function pg_temp.extitle(e uuid) returns text language sql security definer set search_path='' as $$select title from private.exams where id=e$$;
create function pg_temp.exday(e uuid) returns text language sql security definer set search_path='' as $$select starting_from::text from private.exams where id=e$$;
create function pg_temp.exq(e uuid,pos integer) returns uuid language sql security definer set search_path='' as $$select id from private.exam_questions where exam_id=e and position=pos$$;
create function pg_temp.extry(e uuid,u text) returns private.exam_attempts language sql security definer set search_path='' as $$select * from private.exam_attempts where exam_id=e and user_id=pg_temp.uid(u) order by number desc limit 1$$;
set local role authenticated; select pg_temp.claim('owner');
select set_config('sf.e1',(public.exam_save(null,pg_temp.key('xoff'),null,jsonb_build_object('kind','online','title','Synthetic same-time exam','timing','same_time','opensAt',pg_temp.iso('-10 minutes'),'closesAt',pg_temp.iso('2 hours'),
 'timeLimitMinutes',30,'questions',pg_temp.questions()))->>'id'),true);
select pg_temp.eq('A6a premise: the owner publishes the exam',(public.exam_lifecycle(current_setting('sf.e1')::uuid,'publish',pg_temp.exrev(current_setting('sf.e1')::uuid))->>'status'),'published');
select pg_temp.claim('s1');
select pg_temp.eq('A6a premise: s1 starts a try',(public.exam_work(current_setting('sf.e1')::uuid,'start',null,'{}')->>'status'),'in_progress');
select pg_temp.eq('A6a premise: s1 saves an answer',pg_temp.try(format($q$select (public.exam_work(%L,'save',%s,%L::jsonb)->>'questionId')$q$,current_setting('sf.e1'),(pg_temp.extry(current_setting('sf.e1')::uuid,'s1')).revision,
 jsonb_build_object('attemptId',(pg_temp.extry(current_setting('sf.e1')::uuid,'s1')).id,'questionId',pg_temp.exq(current_setting('sf.e1')::uuid,1),'numberValue',9.8))),pg_temp.exq(current_setting('sf.e1')::uuid,1)::text);

-- ===== A0-09: a rename takes the exam FOR NO KEY UPDATE; a student's answer save takes it FOR KEY SHARE =====
select pg_temp.eq('A0-09 exam_save locks the exam row: detail-only FOR NO KEY UPDATE, anything else FOR UPDATE',pg_temp.locks('private.exam_save(uuid,uuid,bigint,jsonb)'),'no key update | update');
select pg_temp.eq('A0-09 exam_work: a save FOR KEY SHARE; a start, retry or hand-in FOR SHARE (the release check relies on it); the rest as before',pg_temp.locks('private.exam_work(uuid,text,bigint,jsonb)'),'key share | share | key share | update | share | update | update | update');
select pg_temp.claim('owner');
select set_config('sf.r0',pg_temp.exrev(current_setting('sf.e1')::uuid)::text,true);
select pg_temp.eq('A0-09 a rename of a live exam still works (the revision moves up by one)',pg_temp.try(format($q$select (public.exam_save(%L,null,%s,'{"title":"Renamed live exam","description":"Notes"}')->>'revision')$q$,current_setting('sf.e1'),pg_temp.exrev(current_setting('sf.e1')::uuid))),(current_setting('sf.r0')::integer+1)::text);
select pg_temp.eq('A0-09 the new title is stored',pg_temp.extitle(current_setting('sf.e1')::uuid),'Renamed live exam');
select pg_temp.eq('A0-09 a stale rename is refused as before',pg_temp.try(format($q$select (public.exam_save(%L,null,0,'{"title":"x"}')->>'id')$q$,current_setting('sf.e1'))),'ERR PT409 The exam changed; reload');
select pg_temp.eq('A0-09 changing the questions of a started exam is refused as before',pg_temp.try(format($q$select (public.exam_save(%L,null,%s,%L::jsonb)->>'id')$q$,current_setting('sf.e1'),pg_temp.exrev(current_setting('sf.e1')::uuid),jsonb_build_object('questions',pg_temp.questions()))),'ERR PT409 Students have started; only the details can change');

-- ===== A6a-08: an over-long text is refused with a plain message and the field =====
select pg_temp.eq('A6a-08 a title of 201 characters',pg_temp.try_detail(format($q$select (public.exam_save(null,%L,null,%L::jsonb)->>'id')$q$,pg_temp.key('xoff'),jsonb_build_object('kind','paper','title',repeat('t',201)))),'ERR 23514 The title is too long | {"reason":"too_long","field":"title","max":200}');
select pg_temp.eq('A6a-08 a title of 200 characters is stored',pg_temp.try(format($q$select (public.exam_save(null,%L,null,%L::jsonb)->>'status')$q$,pg_temp.key('xoff'),jsonb_build_object('kind','paper','title',repeat('t',200)))),'draft');
select pg_temp.eq('A6a-08 a description of 8,001 characters',pg_temp.try_detail(format($q$select (public.exam_save(null,%L,null,%L::jsonb)->>'id')$q$,pg_temp.key('xoff'),jsonb_build_object('kind','paper','title','x','description',repeat('d',8001)))),'ERR 23514 The notes are too long | {"reason":"too_long","field":"description","max":8000}');
select pg_temp.eq('A6a-08 a description of 8,000 characters is stored',pg_temp.try(format($q$select (public.exam_save(null,%L,null,%L::jsonb)->>'status')$q$,pg_temp.key('xoff'),jsonb_build_object('kind','paper','title','x','description',repeat('d',8000)))),'draft');
select pg_temp.eq('A6a-08 a question text of 10,001 characters names the question',pg_temp.try_detail(format($q$select (public.exam_save(null,%L,null,%L::jsonb)->>'id')$q$,pg_temp.key('xoff'),jsonb_build_object('kind','online','title','x','questions',jsonb_build_array(
 jsonb_build_object('type','essay','text','ok','points',1),jsonb_build_object('type','essay','text',repeat('q',10001),'points',1))))),'ERR 23514 Question 2 is too long | {"reason":"too_long","field":"question","max":10000}');
select pg_temp.eq('A6a-08 an option of 501 characters',pg_temp.try_detail(format($q$select (public.exam_save(null,%L,null,%L::jsonb)->>'id')$q$,pg_temp.key('xoff'),jsonb_build_object('kind','online','title','x','questions',jsonb_build_array(
 jsonb_build_object('type','choice','text','q','points',1,'options',jsonb_build_array('a',repeat('o',501)),'correct',jsonb_build_array(0)))))),'ERR 23514 An option of question 1 is too long | {"reason":"too_long","field":"option","max":500}');
select pg_temp.eq('A6a-08 a model answer of 10,001 characters',pg_temp.try_detail(format($q$select (public.exam_save(null,%L,null,%L::jsonb)->>'id')$q$,pg_temp.key('xoff'),jsonb_build_object('kind','online','title','x','questions',jsonb_build_array(
 jsonb_build_object('type','essay','text','q','points',1,'modelText',repeat('m',10001)))))),'ERR 23514 The model answer of question 1 is too long | {"reason":"too_long","field":"model_answer","max":10000}');
select pg_temp.eq('A6a-08 a title of 201 characters on an existing exam (a rename) is refused the same way',pg_temp.try_detail(format($q$select (public.exam_save(%L,null,%s,%L::jsonb)->>'id')$q$,current_setting('sf.e1'),pg_temp.exrev(current_setting('sf.e1')::uuid),jsonb_build_object('title',repeat('t',201)))),'ERR 23514 The title is too long | {"reason":"too_long","field":"title","max":200}');

-- ===== A6a-07: rescheduling a published exam to a day before today is refused =====
select set_config('sf.e2',(public.exam_save(null,pg_temp.key('xoff'),null,jsonb_build_object('kind','online','title','Synthetic per-group exam','startingFrom',((now() at time zone 'Africa/Cairo')::date+3)::text,'timeLimitMinutes',30,'questions',pg_temp.questions()))->>'id'),true);
select pg_temp.eq('A6a-07 premise: the per-Group exam is published',(public.exam_lifecycle(current_setting('sf.e2')::uuid,'publish',pg_temp.exrev(current_setting('sf.e2')::uuid))->>'status'),'published');
select pg_temp.note('A6a-07 probe: exam_save of a published, unstarted exam to a past starting day answers',pg_temp.try(format($q$select (public.exam_save(%L,null,%s,'{"startingFrom":"2020-01-01"}')->>'status')$q$,current_setting('sf.e2'),pg_temp.exrev(current_setting('sf.e2')::uuid))));
select pg_temp.eq('A6a-07 a reschedule to 2020-01-01 is refused',pg_temp.probe(format($q$select (public.exam_lifecycle(%L,'reschedule',%s,'{"startingFrom":"2020-01-01"}')->>'status')$q$,current_setting('sf.e2'),pg_temp.exrev(current_setting('sf.e2')::uuid))),'ERR 23514 The new day has passed');
select pg_temp.eq('A6a-07 yesterday (Cairo) is refused',pg_temp.probe(format($q$select (public.exam_lifecycle(%L,'reschedule',%s,%L::jsonb)->>'status')$q$,current_setting('sf.e2'),pg_temp.exrev(current_setting('sf.e2')::uuid),jsonb_build_object('startingFrom',((now() at time zone 'Africa/Cairo')::date-1)::text))),'ERR 23514 The new day has passed');
select pg_temp.eq('A6a-07 today (Cairo) is allowed',pg_temp.try(format($q$select (public.exam_lifecycle(%L,'reschedule',%s,%L::jsonb)->>'status')$q$,current_setting('sf.e2'),pg_temp.exrev(current_setting('sf.e2')::uuid),jsonb_build_object('startingFrom',((now() at time zone 'Africa/Cairo')::date)::text))),'published');
select pg_temp.eq('A6a-07 a coming day is allowed',pg_temp.try(format($q$select (public.exam_lifecycle(%L,'reschedule',%s,%L::jsonb)->>'status')$q$,current_setting('sf.e2'),pg_temp.exrev(current_setting('sf.e2')::uuid),jsonb_build_object('startingFrom',((now() at time zone 'Africa/Cairo')::date+30)::text))),'published');
select pg_temp.eq('A6a-07 the stored day is the last allowed one',pg_temp.exday(current_setting('sf.e2')::uuid),((now() at time zone 'Africa/Cairo')::date+30)::text);
select pg_temp.eq('A6a-07 the same-time rule (a closing time that has passed) is as before',pg_temp.try(format($q$select (public.exam_lifecycle(%L,'reschedule',%s,%L::jsonb)->>'status')$q$,current_setting('sf.e1'),pg_temp.exrev(current_setting('sf.e1')::uuid),jsonb_build_object('opensAt',pg_temp.iso('-3 hours'),'closesAt',pg_temp.iso('-2 hours')))),'ERR PT409 The exam has opened; its times are kept');

-- ===== A6a-09: a refused late save returns the refusal; the auto-submit stays =====
reset role;
update private.exam_attempts set started_at=now()-interval '40 minutes',deadline_at=clock_timestamp()-interval '1 second' where id=(pg_temp.extry(current_setting('sf.e1')::uuid,'s1')).id;
set local role authenticated; select pg_temp.claim('s1');
select pg_temp.eq('A6a-09 a save after the deadline answers "time is up"',pg_temp.try(format($q$select (public.exam_work(%L,'save',%s,%L::jsonb)->>'message')$q$,current_setting('sf.e1'),(pg_temp.extry(current_setting('sf.e1')::uuid,'s1')).revision,
 jsonb_build_object('attemptId',(pg_temp.extry(current_setting('sf.e1')::uuid,'s1')).id,'questionId',pg_temp.exq(current_setting('sf.e1')::uuid,1),'numberValue',9.81))),'Time is up');
select pg_temp.eq('A6a-09 the answer says it is a refusal for the deadline',pg_temp.try(format($q$select (public.exam_work(%L,'save',%s,%L::jsonb)->>'refused')||' '||(public.exam_work(%L,'save',%s,%L::jsonb)->>'reason')$q$,current_setting('sf.e1'),(pg_temp.extry(current_setting('sf.e1')::uuid,'s1')).revision,
 jsonb_build_object('attemptId',(pg_temp.extry(current_setting('sf.e1')::uuid,'s1')).id,'questionId',pg_temp.exq(current_setting('sf.e1')::uuid,1),'numberValue',9.81),current_setting('sf.e1'),(pg_temp.extry(current_setting('sf.e1')::uuid,'s1')).revision,
 jsonb_build_object('attemptId',(pg_temp.extry(current_setting('sf.e1')::uuid,'s1')).id,'questionId',pg_temp.exq(current_setting('sf.e1')::uuid,1),'numberValue',9.81))),'true deadline_passed');
reset role;
select pg_temp.eq('A6a-09 the try was handed in at its deadline, by the refused call itself (not by the next read)',(select (status='submitted' and auto_submitted and submitted_at=deadline_at)::text from pg_temp.extry(current_setting('sf.e1')::uuid,'s1')),'true');
select pg_temp.eq('A6a-09 only the answer saved before the deadline counts',(select (count(*)=1 and bool_and(number_value=9.8))::text from private.exam_responses where attempt_id=(pg_temp.extry(current_setting('sf.e1')::uuid,'s1')).id),'true');
set local role authenticated; select pg_temp.claim('s1');
select pg_temp.eq('A6a-09 a hand-in after the deadline gets the same answer',pg_temp.try(format($q$select (public.exam_work(%L,'submit',%s,%L::jsonb)->>'reason')$q$,current_setting('sf.e1'),(pg_temp.extry(current_setting('sf.e1')::uuid,'s1')).revision,jsonb_build_object('attemptId',(pg_temp.extry(current_setting('sf.e1')::uuid,'s1')).id))),'deadline_passed');
-- A try handed in by the student (not by the clock) still answers as before.
select pg_temp.claim('s2');
select pg_temp.eq('A6a-09 premise: s2 starts and hands in',pg_temp.try(format($q$select (public.exam_work(%L,'start',null,'{}')->>'status')$q$,current_setting('sf.e1')))||' '||pg_temp.try(format($q$select (public.exam_work(%L,'submit',%s,%L::jsonb)->>'status')$q$,current_setting('sf.e1'),(pg_temp.extry(current_setting('sf.e1')::uuid,'s2')).revision,jsonb_build_object('attemptId',(pg_temp.extry(current_setting('sf.e1')::uuid,'s2')).id))),'in_progress submitted');
select pg_temp.eq('A6a-09 a save after the student handed in is refused as before (stale)',pg_temp.try_detail(format($q$select (public.exam_work(%L,'save',%s,%L::jsonb)->>'id')$q$,current_setting('sf.e1'),(pg_temp.extry(current_setting('sf.e1')::uuid,'s2')).revision,
 jsonb_build_object('attemptId',(pg_temp.extry(current_setting('sf.e1')::uuid,'s2')).id,'questionId',pg_temp.exq(current_setting('sf.e1')::uuid,1),'numberValue',9.81))),'ERR PT409 This try was handed in | {"reason": "stale"}');
reset role;

select count(*)::integer single_fixes_tests from sf_results where passed;
rollback;
