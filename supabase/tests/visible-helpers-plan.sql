-- can_upload_media, exam_upload_visible, homework_upload_visible and can_view_lesson (20261229120000_visible_helpers_plan.sql): the same answers as
-- before, and plans that ask an access helper only about the rows of the one file or lesson. The old functions are kept here word for word (checked
-- by their md5) as pg_temp.<name>_before.
--  1. structure: the functions' text, settings and grants, and the old texts;
--  2. the plan, by EXPLAIN: no SubPlan (hashed or per row) in the four functions, with the planner as it comes, without sequential scans, and
--     without index scans. The same look at complete_media_upload and exam_window_freeze, which the migration does not touch;
--  3. the plan, by counting: copies whose helpers are a counter. One call asks once per place that uses THIS file, and can_view_lesson 3 questions at
--     most, under the three planner settings. Then the cost of one call, old and new;
--  4. the same answers: 36 callers x every synthetic upload and lesson (course files waiting for their upload, exam pictures and photo answers,
--     homework files, lessons; used in one place, in two, in none; draft, published, closed, pending, expired), up to 2 rows of each kind that were
--     there before, an unknown one and NULL; plus how many each caller may see or use, counted by hand for all 144 caller and function pairs;
--  5. the callers: exam_storage, homework_storage, complete_media_upload and the Storage policies.
--
-- HOW TO RUN. Apply the migration first; this file applies nothing. It needs no seed rows, makes its own synthetic people, spaces and courses,
-- and ends with ROLLBACK, so it leaves nothing behind. Plain SQL in one transaction, no psql commands. On dev, as the postgres role, with any
-- client. It passed if the last result is visible_helpers_plan_tests with "passed": N. The first difference stops it with "FAILED <what>".
-- "STOPPED (too slow...)" is the time budget (80 s), not a difference. Both show the seconds of each step. Local runner: LMS_SQL_ONLY=visible-helpers-plan.
--
-- HOW SECTION 4 ASKS (as in can-view-media-plan.sql). The old and the new functions call the same helpers, which depend only on the caller and their
-- arguments. So each real helper is asked once per caller and argument and its answer is kept (pg_temp.known); then the old and the new text run
-- for every caller and argument with the helpers read from those answers, and must agree. The copies are made from the functions themselves by
-- replacing the helper names, and nothing else. The real new functions are called for all 36 callers on 11 arguments, and through the Storage functions
-- for 4 callers on every exam and homework file; the real old functions for 6 callers on the same 11 arguments. These calls run with enable_seqscan
-- off: a planner setting changes the speed of an answer, never the answer. Two callers also ask the new functions with the planner as it comes.
begin;
set local statement_timeout='10min';
set local jit=off; -- enable_seqscan=off gives some plans a huge cost, which would start the JIT compiler
select set_config('vh.start',clock_timestamp()::text,true),set_config('vh.lap',clock_timestamp()::text,true),set_config('vh.budget_seconds','80',true);
create temp table vh_notes(name text primary key,value jsonb);
create temp table vh_seconds(n int generated always as identity,step text primary key,s numeric not null);
create temp table vh_results(name text primary key);
-- Adds the time since the last call to a step, and stops with a readable message before a client's own limit does.
create function pg_temp.lap(p_step text) returns void language plpgsql as $$declare t timestamptz:=clock_timestamp(); total numeric; begin
 insert into pg_temp.vh_seconds as x(step,s) values(p_step,extract(epoch from t-current_setting('vh.lap')::timestamptz)) on conflict(step) do update set s=x.s+excluded.s;
 perform set_config('vh.lap',t::text,true);
 total:=extract(epoch from t-current_setting('vh.start')::timestamptz);
 if total>current_setting('vh.budget_seconds')::numeric then
  raise exception 'STOPPED (too slow, not a difference) after % s at %, caller %; %',round(total,1),p_step,coalesce(current_setting('vh.caller',true),'-'),
   (select jsonb_object_agg(name,value) from pg_temp.vh_notes)||jsonb_build_object('secondsByStep',(select jsonb_object_agg(step,round(s,1)) from pg_temp.vh_seconds)); end if; end$$;
create function pg_temp.ok(v boolean,label text) returns void language plpgsql as $$begin if v is distinct from true then raise exception 'FAILED %',label; end if; insert into pg_temp.vh_results values(label) on conflict do nothing; end$$;
-- The planner as it comes, without sequential scans, or without index scans.
create function pg_temp.planner(mode text) returns void language sql as $$
 select set_config('enable_seqscan',case when mode='no seqscan' then 'off' else 'on' end,true),set_config('enable_indexscan',case when mode='no index' then 'off' else 'on' end,true),
  set_config('enable_bitmapscan',case when mode='no index' then 'off' else 'on' end,true),set_config('enable_indexonlyscan',case when mode='no index' then 'off' else 'on' end,true)$$;

-- ===== 1. Structure =====
create function pg_temp.can_upload_media_before(p_bucket text, p_path text) returns boolean language sql stable security definer set search_path to '' as $function$
 select exists(select 1 from public.media_assets m where m.bucket=p_bucket and m.object_path=p_path
 and m.storage_provider='supabase' and m.uploaded_by=(select private.current_app_user_id()) and m.status='pending' and m.upload_expires_at>now()
 and (not exists(select 1 from private.lesson_upload_scopes u where u.asset_id=m.id) or exists(select 1 from private.lesson_upload_scopes u where u.asset_id=m.id and private.can_edit_course(u.course_id)))
 and ((m.bucket='lms-course-media' and (private.has_org_role(m.organization_id,array['owner','admin','teacher'])
 or exists(select 1 from private.lesson_upload_scopes u where u.asset_id=m.id and private.can_edit_course(u.course_id))))))
$function$;
create function pg_temp.exam_upload_visible_before(p_upload uuid) returns boolean language sql stable security definer set search_path to '' as $function$
 select exists(select 1 from private.exam_uploads x where x.id=p_upload and x.status='ready' and (
  private.exam_staff(x.exam_id)
  or exists(select 1 from private.exam_questions q where q.image_id=x.id and private.exam_staff(q.exam_id))
  or exists(select 1 from private.exam_keys k join private.exam_questions q on q.id=k.question_id where k.model_image_id=x.id and private.exam_staff(q.exam_id))
  or (x.purpose='answer' and x.uploaded_by=(select private.current_app_user_id()) and private.exam_taker(x.exam_id))
  or (x.purpose='question' and exists(select 1 from private.exam_questions q join private.exam_attempt_items i on i.question_id=q.id join private.exam_attempts a on a.id=i.attempt_id
   where q.image_id=x.id and a.user_id=(select private.current_app_user_id()) and private.exam_taker(a.exam_id)))
  or (x.purpose='model' and exists(select 1 from private.exam_keys k join private.exam_questions q on q.id=k.question_id where k.model_image_id=x.id and private.exam_review_open(q.exam_id)))))
$function$;
create function pg_temp.homework_upload_visible_before(p_upload uuid) returns boolean language sql stable security definer set search_path to '' as $function$
 select exists(select 1 from private.homework_uploads u where u.id=p_upload and private.is_active_user() and
 ((u.purpose<>'submission' and private.homework_staff(u.assignment_id)) or
 (u.purpose='submission' and private.homework_staff(u.assignment_id,'grade') and exists(select 1 from public.homework_submissions s where s.id=u.submission_id and s.status='submitted')) or
 (u.purpose='submission' and u.uploaded_by=(select private.current_app_user_id()) and private.homework_enrolled(u.assignment_id)) or
 (u.status='ready' and u.purpose='question' and exists(select 1 from public.homework_questions q where q.image_id=u.id and private.homework_enrolled(q.assignment_id))) or
 (u.status='ready' and u.purpose='reference' and exists(select 1 from private.homework_materials m where m.upload_id=u.id and m.purpose='reference' and private.homework_enrolled(m.assignment_id))) or
 (u.status='ready' and u.purpose='solution' and (exists(select 1 from private.homework_materials m where m.upload_id=u.id and m.purpose='solution' and private.homework_unlocked(m.assignment_id)) or exists(select 1 from private.homework_solutions s where s.video_id=u.id and private.homework_unlocked(s.assignment_id))
  or exists(select 1 from private.homework_keys k join public.homework_questions q on q.id=k.question_id where k.model_image_id=u.id and private.homework_unlocked(q.assignment_id))))))
$function$;
create function pg_temp.can_view_lesson_before(lesson_id uuid) returns boolean language sql stable security definer set search_path to '' as $function$ select exists(select 1 from public.lessons l join public.course_modules m on m.id=l.module_id where l.id=$1 and ((private.can_edit_course(m.course_id) or private.is_course_staff(m.course_id)) or (l.status='published' and private.can_view_course(m.course_id)))) $function$;
-- call: how the function is called for one argument x.a (a text); few: the arguments of the real calls; cost: the argument whose call is timed.
create temp table vh_fn(pos int primary key,fn text unique,sig text,call text,old_md5 text,new_md5 text,direct boolean,few text[],cost text);
insert into vh_fn values
 (1,'can_upload_media','(text,text)','(''lms-course-media'',x.a)','91419828e5ab461f23395eea49c7b7ee','cbe144ac5b1207d5d646a3f8130158f7',true,array['sc-cs_editor','un-teacher','sc-owner','null'],'sc-st_active'),
 (2,'exam_upload_visible','(uuid)','(x.a::uuid)','e73a7f4276448d95bd3d122c32b5c931','c217c1b26dad3d183a76a704172aa827',false,array['em-two','null'],'eq-loose'),
 (3,'homework_upload_visible','(uuid)','(x.a::uuid)','fb812692efb6c69b88fe8cf16ff9e771','19391c7791f46e46c4b7e851b06985ef',true,array['hs-two','hu-sent','null'],'hs-loose'),
 (4,'can_view_lesson','(uuid)','(x.a::uuid)','7ae792eb596c8336b19fe3dbd8d36dad','2112d175b9dd254d316af2ac14ce3656',true,array['C1-l0','null'],'C1-l1');
create function pg_temp.new_(p_fn text) returns regprocedure language sql stable as $$select ('private.'||f.fn||f.sig)::regprocedure from pg_temp.vh_fn f where f.fn=p_fn$$;
create function pg_temp.old_(p_fn text) returns regprocedure language sql stable as $$select ('pg_temp.'||f.fn||'_before'||f.sig)::regprocedure from pg_temp.vh_fn f where f.fn=p_fn$$;
create function pg_temp.md5of(f regprocedure) returns text language sql as $$
 select md5(regexp_replace(replace(pg_get_functiondef(f),chr(13),''),'FUNCTION \S+\.(can_upload_media|exam_upload_visible|homework_upload_visible|can_view_lesson)(_before)?\(','FUNCTION private.\1('))$$;
select pg_temp.ok(not exists(select 1 from vh_fn where pg_temp.md5of(pg_temp.new_(fn))=old_md5),'the migration 20261229120000_visible_helpers_plan.sql is applied (apply it first)');
select pg_temp.ok(not exists(select 1 from vh_fn where pg_temp.md5of(pg_temp.new_(fn))<>new_md5),'the four functions are those of the migration: '
 ||coalesce((select string_agg(fn,', ') from vh_fn where pg_temp.md5of(pg_temp.new_(fn))<>new_md5),'all'));
select pg_temp.ok(not exists(select 1 from vh_fn where pg_temp.md5of(pg_temp.old_(fn))<>old_md5),'the old functions kept here are exactly those before it: '
 ||coalesce((select string_agg(fn,', ') from vh_fn where pg_temp.md5of(pg_temp.old_(fn))<>old_md5),'all'));
select pg_temp.ok((select bool_and(p.prosecdef and p.provolatile='s' and p.proconfig=array['search_path=""']) from vh_fn join pg_proc p on p.oid=pg_temp.new_(fn)),
 'they are still stable security definer with an empty search_path');
select pg_temp.ok((select bool_and(has_function_privilege('authenticated',pg_temp.new_(fn)::oid,'execute')=direct and not has_function_privilege('anon',pg_temp.new_(fn)::oid,'execute')) from vh_fn),
 'authenticated may execute the same three as before (exam_upload_visible only through exam_storage), anonymous none');
select pg_temp.ok(md5(replace(pg_get_functiondef('private.exam_window_freeze()'::regprocedure),chr(13),''))='e084389249d872ef0628d3b9f580c201','exam_window_freeze is not touched');
select pg_temp.lap('1 structure');

-- What is asked. a: the id or the path. places: how many questions one call may ask when 'st_active' calls, filled after the fixture.
create temp table vh_args(n int generated always as identity primary key,fn text,label text,a text,places int not null default 0,unique(fn,label));
insert into vh_args(fn,label,a) select 'can_upload_media','existing '||row_number() over(),x.object_path from (select object_path from public.media_assets where bucket='lms-course-media' order by id limit 2) x;
insert into vh_args(fn,label,a) select 'exam_upload_visible','existing '||row_number() over(),x.id::text from (select id from private.exam_uploads order by id limit 2) x;
insert into vh_args(fn,label,a) select 'homework_upload_visible','existing '||row_number() over(),x.id::text from (select id from private.homework_uploads order by id limit 2) x;
insert into vh_args(fn,label,a) select 'can_view_lesson','existing '||row_number() over(),x.id::text from (select id from public.lessons order by id limit 2) x;
insert into vh_notes select 'rowsBefore',jsonb_build_object('mediaAssets',(select count(*) from public.media_assets),'examUploads',(select count(*) from private.exam_uploads),
 'homeworkUploads',(select count(*) from private.homework_uploads),'lessons',(select count(*) from public.lessons),'courses',(select count(*) from public.courses));

-- ===== Fixture (the people, spaces and courses of can-view-media-plan.sql, with exams and homework) =====
create function pg_temp.u(label text) returns uuid language sql immutable as $$select md5('helpers-plan:person:'||label)::uuid$$;
create function pg_temp.k(label text) returns uuid language sql immutable as $$select md5('helpers-plan:key:'||label)::uuid$$;
-- The token a Firebase user of the fixture presents ('none' = no token at all, 'unmapped' = a valid token nobody owns).
create function pg_temp.claims(label text) returns text language sql stable as $$
 select case when label='none' then '' else jsonb_build_object('iss','https://securetoken.google.com/diagonproduction','aud','diagonproduction','role','authenticated','email_verified',true,
  'sub','helpers-plan-'||label,'auth_time',floor(extract(epoch from now()))::bigint)::text end$$;
create function pg_temp.as_(label text) returns void language sql as $$select set_config('request.jwt.claims',pg_temp.claims(label),true)$$;

create temp table vh_callers(label text primary key);
insert into vh_callers select unnest(array['owner','admin','teacher','asst_run','asst_norun','run_instr','cs_owner','cs_instructor','cs_editor','cs_assistant','ta_nomember',
 'st_active','st_suspended','st_cancelled','st_expired','st_future','st_invited','st_completed','st_archived_run','st_draft_course','st_other','st_two','staff_student',
 'nospace','padmin','prof_suspended','mem_suspended','mem_invited','s2_teacher','s2_student','revoked','xowner','xteacher','dual','unmapped','none']);
select pg_temp.as_('none');
insert into public.profiles(id,display_name,status) select pg_temp.u(label),'Helpers plan '||label,case when label='prof_suspended' then 'suspended' else 'active' end
 from vh_callers where label not in ('unmapped','none');
insert into private.external_identities(profile_id,provider,issuer,subject,verified_at)
 select pg_temp.u(label),'firebase','https://securetoken.google.com/diagonproduction','helpers-plan-'||label,now() from vh_callers where label not in ('unmapped','none');
update private.external_identities set tokens_valid_after=now()+interval '1 day' where profile_id=pg_temp.u('revoked');
insert into private.platform_admins(user_id,note) values(pg_temp.u('padmin'),'helpers-plan synthetic admin');

-- R: the main space. R2: suspended below. X: another active space. 'dual' administers X and is a bare assistant in R.
insert into public.organizations(id,name,slug,status) values(pg_temp.k('R'),'Helpers plan space','helpers-plan-r','active'),
 (pg_temp.k('R2'),'Helpers plan suspended space','helpers-plan-r2','active'),(pg_temp.k('X'),'Helpers plan other space','helpers-plan-x','active');
insert into public.organization_memberships(organization_id,user_id,role,status,joined_at)
 select pg_temp.k(o),pg_temp.u(l),r,'active',now() from (values('R','owner','owner'),('R','admin','admin'),('R','teacher','teacher'),('R','asst_run','assistant'),
  ('R','asst_norun','assistant'),('R','run_instr','teacher'),('R','cs_owner','teacher'),('R','cs_instructor','teacher'),('R','cs_editor','assistant'),('R','cs_assistant','assistant'),
  ('R','prof_suspended','teacher'),('R','mem_suspended','admin'),('R','mem_invited','teacher'),('R','staff_student','assistant'),('R','revoked','owner'),('R','ta_nomember','teacher'),
  ('R','dual','assistant'),('R2','s2_teacher','owner'),('X','xowner','owner'),('X','xteacher','teacher'),('X','dual','admin')) v(o,l,r);

insert into public.courses(id,organization_id,title,slug,status) values
 (pg_temp.k('C1'),pg_temp.k('R'),'Published course','helpers-plan-c1','published'),(pg_temp.k('C2'),pg_temp.k('R'),'Draft course','helpers-plan-c2','draft'),
 (pg_temp.k('C3'),pg_temp.k('R'),'Archived course','helpers-plan-c3','published'),(pg_temp.k('S1'),pg_temp.k('R2'),'Course of the suspended space','helpers-plan-s1','published'),
 (pg_temp.k('X1'),pg_temp.k('X'),'Course of the other space','helpers-plan-x1','published');
insert into public.course_offerings(id,course_id,name,status) values
 (pg_temp.k('C1a'),pg_temp.k('C1'),'Active run','active'),(pg_temp.k('C1b'),pg_temp.k('C1'),'Archived run','archived'),
 (pg_temp.k('C2a'),pg_temp.k('C2'),'Run of the draft course','active'),(pg_temp.k('C3a'),pg_temp.k('C3'),'Run of the archived course','active'),
 (pg_temp.k('S1a'),pg_temp.k('S1'),'Run in the suspended space','active'),(pg_temp.k('X1a'),pg_temp.k('X1'),'Run in the other space','active');
insert into public.course_staff(course_id,user_id,role) select pg_temp.k(c),pg_temp.u(l),r from (values('C1','cs_owner','owner'),('C1','cs_instructor','instructor'),
 ('C1','cs_editor','editor'),('C1','cs_assistant','assistant'),('C1','prof_suspended','owner'),('C1','mem_suspended','editor'),('C1','mem_invited','instructor'),
 ('C1','staff_student','editor'),('C2','cs_editor','editor'),('S1','s2_teacher','owner'),('C1','ta_nomember','instructor'),('X1','xteacher','instructor')) v(c,l,r);
insert into public.offering_staff(offering_id,user_id,role) values(pg_temp.k('C1a'),pg_temp.u('asst_run'),'teaching_assistant'),(pg_temp.k('C1a'),pg_temp.u('ta_nomember'),'instructor'),
 (pg_temp.k('C1a'),pg_temp.u('run_instr'),'instructor'),(pg_temp.k('C3a'),pg_temp.u('asst_run'),'teaching_assistant');
insert into public.enrollments(offering_id,user_id,status,enrolled_at,expires_at,completed_at) values
 (pg_temp.k('C1a'),pg_temp.u('st_active'),'active',now()-interval '30 days',null,null),
 (pg_temp.k('C1a'),pg_temp.u('st_suspended'),'suspended',now()-interval '30 days',null,null),
 (pg_temp.k('C1a'),pg_temp.u('st_cancelled'),'cancelled',now()-interval '30 days',null,null),
 (pg_temp.k('C1a'),pg_temp.u('st_expired'),'active',now()-interval '30 days',now()-interval '1 day',null),
 (pg_temp.k('C1a'),pg_temp.u('st_future'),'active',now()+interval '2 days',null,null),
 (pg_temp.k('C1a'),pg_temp.u('st_invited'),'invited',null,null,null),
 (pg_temp.k('C1a'),pg_temp.u('st_completed'),'completed',now()-interval '30 days',null,now()-interval '1 day'),
 (pg_temp.k('C1b'),pg_temp.u('st_archived_run'),'active',now()-interval '30 days',null,null),
 (pg_temp.k('C2a'),pg_temp.u('st_draft_course'),'active',now()-interval '30 days',null,null),
 (pg_temp.k('C3a'),pg_temp.u('st_draft_course'),'active',now()-interval '30 days',null,null),
 (pg_temp.k('S1a'),pg_temp.u('s2_student'),'active',now()-interval '30 days',null,null),
 (pg_temp.k('X1a'),pg_temp.u('st_other'),'active',now()-interval '30 days',null,null),
 (pg_temp.k('X1a'),pg_temp.u('st_two'),'active',now()-interval '30 days',null,null),
 (pg_temp.k('C1a'),pg_temp.u('st_two'),'active',now()-interval '30 days',null,null),
 (pg_temp.k('C1a'),pg_temp.u('staff_student'),'active',now()-interval '30 days',null,null),
 (pg_temp.k('C1a'),pg_temp.u('prof_suspended'),'active',now()-interval '30 days',null,null);

-- One chapter per course with a published and a draft lesson.
insert into public.course_modules(id,course_id,title,position) select pg_temp.k(c||'-m'),pg_temp.k(c),'Chapter',0 from unnest(array['C1','C2','C3','S1','X1']) c;
insert into public.lessons(id,module_id,title,position,status) select pg_temp.k(c||'-l'||l),pg_temp.k(c||'-m'),'Lesson '||l,l,case l when 0 then 'published' else 'draft' end
 from unnest(array['C1','C2','C3','S1','X1']) c cross join generate_series(0,1) l;

-- Course files waiting for their upload: sc-<person> was registered for the course C1 (X1 for xteacher), un-<person> for no course.
create temp table vh_media(label text primary key,who text,space text,course text,status text,expires timestamptz);
insert into vh_media select p||'-'||who,who,case who when 'xteacher' then 'X' else 'R' end,case when p='sc' then case who when 'xteacher' then 'X1' else 'C1' end end,'pending',now()+interval '1 hour'
 from unnest(array['sc','un']) p cross join unnest(array['owner','admin','teacher','asst_norun','cs_owner','cs_editor','cs_assistant','ta_nomember','st_active','staff_student','dual','prof_suspended','mem_suspended','revoked','xteacher']) who;
insert into vh_media values('c2-cs_editor','cs_editor','R','C2','pending',now()+interval '1 hour'),('c2-cs_owner','cs_owner','R','C2','pending',now()+interval '1 hour'),
 ('old-owner','owner','R',null,'pending',now()-interval '1 hour'),('done-owner','owner','R',null,'ready',now()+interval '1 hour');
insert into public.media_assets(id,organization_id,uploaded_by,kind,mime_type,original_filename,storage_provider,bucket,object_path,size_bytes,status,upload_expires_at)
 select pg_temp.k(label),pg_temp.k(space),pg_temp.u(who),'pdf','application/pdf','file','supabase','lms-course-media',pg_temp.k(space)||'/'||pg_temp.k(label)||'/file',10,status,expires from vh_media;
insert into private.lesson_upload_scopes(asset_id,course_id) select pg_temp.k(label),pg_temp.k(course) from vh_media where course is not null;

-- Exams. E1: open. E2: a draft. E4: closed two days ago. E3: an open exam of the other space.
insert into private.exams(id,family_id,course_id,offering_id,kind,title,status,published_at,timing,opens_at,closes_at,tries_mode,created_by)
 select pg_temp.k(e),pg_temp.k(e),pg_temp.k(c),pg_temp.k(c||'a'),'online','Exam '||e,s,case when s='published' then now()-interval '4 days' end,'same_time',o,z,'one_time',pg_temp.u(w)
 from (values('E1','C1','published',now()-interval '1 day',now()+interval '1 day','owner'),('E2','C1','draft',now()-interval '1 day',now()+interval '1 day','owner'),
  ('E4','C1','published',now()-interval '3 days',now()-interval '2 days','owner'),('E3','X1','published',now()-interval '1 day',now()+interval '1 day','xowner')) v(e,c,s,o,z,w);
insert into private.exam_uploads(id,exam_id,uploaded_by,purpose,mime,path,status,size_bytes)
 select pg_temp.k(l),pg_temp.k(e),pg_temp.u(case e when 'E3' then 'xowner' else 'owner' end),p,'image/png','helpers-plan/'||l,s,case s when 'ready' then 10 end
 from (values('eq-e1','E1','question','ready'),('eq-draft','E2','question','ready'),('eq-two','E2','question','ready'),('em-e1','E1','model','ready'),('em-closed','E4','model','ready'),
  ('em-two','E1','model','ready'),('eq-loose','E1','question','ready'),('eq-pending','E1','question','pending'),('xq','E3','question','ready'),('xm','E3','model','ready')) v(l,e,p,s);
-- Questions and their pictures; eq-two is in a draft and in an open exam, em-two answers a question of the open and one of the closed exam.
insert into private.exam_questions(id,exam_id,position,type,points,image_id) select pg_temp.k(e||'-q'||n),pg_temp.k(e),n,'essay',1,case when i is not null then pg_temp.k(i) end
 from (values('E1',0,'eq-e1'),('E1',1,'eq-two'),('E1',2,'eq-pending'),('E2',0,'eq-draft'),('E2',1,'eq-two'),('E4',0,null),('E4',1,null),('E3',0,'xq')) v(e,n,i);
insert into private.exam_keys(question_id,model_image_id) select pg_temp.k(q),pg_temp.k(i) from (values('E1-q0','em-e1'),('E1-q1','em-two'),('E4-q0','em-closed'),('E4-q1','em-two'),('E3-q0','xm')) v(q,i);
insert into private.exam_attempts(id,exam_id,user_id,number,started_at,deadline_at,submitted_at,status)
 select pg_temp.k('try-'||w||'-'||e),pg_temp.k(e),pg_temp.u(w),1,case e when 'E4' then now()-interval '3 days' else now()-interval '1 hour' end,case e when 'E4' then now()-interval '2 days' else now()+interval '1 hour' end,
  case when s='submitted' then case e when 'E4' then now()-interval '2 days' else now()-interval '10 minutes' end end,s
 from (values('st_active','E1','in_progress'),('st_active','E4','submitted'),('st_two','E4','submitted'),('st_two','E3','in_progress'),('st_expired','E1','submitted'),('st_other','E3','submitted')) v(w,e,s);
insert into private.exam_attempt_items(attempt_id,question_id,position) select t.id,q.id,q.position from private.exam_attempts t join private.exam_questions q on q.exam_id=t.exam_id
 where t.exam_id in (pg_temp.k('E1'),pg_temp.k('E3'),pg_temp.k('E4'));
insert into private.exam_uploads(id,exam_id,uploaded_by,attempt_id,purpose,mime,path,status,size_bytes)
 values(pg_temp.k('ea-active'),pg_temp.k('E1'),pg_temp.u('st_active'),pg_temp.k('try-st_active-E1'),'answer','image/png','helpers-plan/ea-active','ready',10);

-- Homework on the published lessons. H1 and H4: published. H2: a draft. H3: published in the other space.
insert into public.homework_assignments(id,family_id,course_id,offering_id,lesson_id,title,status,created_by)
 select pg_temp.k(h),pg_temp.k(h),pg_temp.k(c),pg_temp.k(c||'a'),pg_temp.k(c||'-l0'),'Homework '||h,s,pg_temp.u(w)
 from (values('H1','C1','published','owner'),('H2','C1','draft','owner'),('H4','C1','published','owner'),('H3','X1','published','xowner')) v(h,c,s,w);
insert into public.homework_submissions(id,assignment_id,user_id,number,status,submitted_at) select pg_temp.k('sub-'||w||'-'||h),pg_temp.k(h),pg_temp.u(w),1,s,case s when 'submitted' then now() end
 from (values('st_active','H1','submitted'),('st_two','H1','draft'),('st_other','H3','submitted')) v(w,h,s);
insert into private.homework_uploads(id,assignment_id,uploaded_by,submission_id,purpose,name,mime,path,status)
 select pg_temp.k(l),pg_temp.k(h),pg_temp.u(w),case when p='submission' then pg_temp.k('sub-'||w||'-'||h) end,p,'file',case l when 'hs-video' then 'video/mp4' else 'image/png' end,pg_temp.k(h)||'/'||pg_temp.k(l)||'/file',s
 from (values('hq-h1','H1','owner','question','ready'),('hq-draft','H2','owner','question','ready'),('hq-two','H2','owner','question','ready'),('hq-pending','H1','owner','question','pending'),
  ('hr-h1','H1','owner','reference','ready'),('hr-draft','H2','owner','reference','ready'),('hs-mat','H1','owner','solution','ready'),('hs-video','H1','owner','solution','ready'),
  ('hs-key','H1','owner','solution','ready'),('hs-two','H2','owner','solution','ready'),('hs-loose','H1','owner','solution','ready'),('hu-sent','H1','st_active','submission','ready'),
  ('hu-draft','H1','st_two','submission','ready'),('hxq','H3','xowner','question','ready'),('hxs','H3','xowner','solution','ready')) v(l,h,w,p,s);
insert into public.homework_questions(id,assignment_id,position,type,points,response_mode,image_id) select pg_temp.k(h||'-q'||n),pg_temp.k(h),n,'essay',1,'text',pg_temp.k(i)
 from (values('H1',0,'hq-h1'),('H1',1,'hq-two'),('H1',2,'hq-pending'),('H2',0,'hq-draft'),('H2',1,'hq-two'),('H3',0,'hxq')) v(h,n,i);
insert into private.homework_keys(question_id,model_image_id) values(pg_temp.k('H1-q0'),pg_temp.k('hs-key'));
insert into private.homework_solutions(assignment_id,video_id) values(pg_temp.k('H1'),pg_temp.k('hs-video'));
insert into private.homework_materials(assignment_id,upload_id,purpose) select pg_temp.k(h),pg_temp.k(l),p
 from (values('H1','hr-h1','reference'),('H2','hr-draft','reference'),('H1','hs-mat','solution'),('H2','hs-two','solution'),('H4','hs-two','solution'),('H3','hxs','solution')) v(h,l,p);
-- What changes later in real life: a suspended and an invited membership, a removed one, an archived course, a suspended space.
update public.organization_memberships set status='suspended' where user_id=pg_temp.u('mem_suspended');
update public.organization_memberships set status='invited' where user_id=pg_temp.u('mem_invited');
delete from public.organization_memberships where user_id=pg_temp.u('ta_nomember');
update public.courses set status='archived' where id=pg_temp.k('C3');
update public.organizations set status='suspended' where id=pg_temp.k('R2');
-- Every synthetic row, one nobody has, and NULL.
insert into vh_args(fn,label,a) select 'can_upload_media',v.label,m.object_path from vh_media v join public.media_assets m on m.id=pg_temp.k(v.label);
insert into vh_args(fn,label,a) select 'exam_upload_visible',l,pg_temp.k(l)::text from unnest(array['eq-e1','eq-draft','eq-two','em-e1','em-closed','em-two','eq-loose','eq-pending','xq','xm','ea-active']) l;
insert into vh_args(fn,label,a) select 'homework_upload_visible',l,pg_temp.k(l)::text from unnest(array['hq-h1','hq-draft','hq-two','hq-pending','hr-h1','hr-draft','hs-mat','hs-video','hs-key','hs-two','hs-loose','hu-sent','hu-draft','hxq','hxs']) l;
insert into vh_args(fn,label,a) select 'can_view_lesson',l,pg_temp.k(l)::text from unnest(array['C1-l0','C1-l1','C2-l0','C3-l0','S1-l0','X1-l0','X1-l1']) l;
insert into vh_args(fn,label,a) select fn,'unknown',case fn when 'can_upload_media' then 'nobody/has/this' else pg_temp.k('nobody has this one')::text end from vh_fn;
insert into vh_args(fn,label,a) select fn,'null',null from vh_fn;
select pg_temp.ok((select string_agg(c::text,' ' order by fn) from (select fn,count(*) c from vh_args where label !~ '^existing' group by fn) x)='36 9 13 17','the synthetic arguments are all there (36 files to upload, 9 lessons, 13 exam and 17 homework files, the unknown and NULL included)');
-- The questions one call may ask for 'st_active' if every answer is no: one about the file's own exam, homework or course, and one per place that uses the file.
update vh_args x set places=1 from vh_media v where x.fn='can_upload_media' and x.label=v.label and v.who='st_active' and v.course is not null;
update vh_args x set places=1+(select count(*) from private.exam_questions q where q.image_id=f.id)+(select count(*) from private.exam_keys k where k.model_image_id=f.id)*(case f.purpose when 'model' then 2 else 1 end)
 +(case when f.purpose='answer' and f.uploaded_by=pg_temp.u('st_active') then 1 else 0 end)
 +(case f.purpose when 'question' then (select count(*) from private.exam_questions q join private.exam_attempt_items i on i.question_id=q.id join private.exam_attempts t on t.id=i.attempt_id where q.image_id=f.id and t.user_id=pg_temp.u('st_active')) else 0 end)
 from private.exam_uploads f where x.fn='exam_upload_visible' and x.label !~ '^existing' and x.a=f.id::text and f.status='ready';
update vh_args x set places=1+case when f.purpose='submission' then case when f.uploaded_by=pg_temp.u('st_active') then 1 else 0 end when f.status<>'ready' then 0
  when f.purpose='question' then (select count(*) from public.homework_questions q where q.image_id=f.id) when f.purpose='reference' then (select count(*) from private.homework_materials m where m.upload_id=f.id and m.purpose='reference')
  else (select count(*) from private.homework_materials m where m.upload_id=f.id and m.purpose='solution')+(select count(*) from private.homework_solutions s where s.video_id=f.id)+(select count(*) from private.homework_keys k where k.model_image_id=f.id) end
 from private.homework_uploads f where x.fn='homework_upload_visible' and x.label !~ '^existing' and x.a=f.id::text;
update vh_args x set places=case l.status when 'published' then 3 else 2 end from public.lessons l where x.fn='can_view_lesson' and x.label !~ '^existing' and x.a=l.id::text;
select pg_temp.lap('the fixture');

-- ===== 2. The plan, by EXPLAIN =====
create function pg_temp.plan(q text) returns text language plpgsql as $$declare line text; result text:=''; begin
 for line in execute 'explain (costs off) '||q loop result:=result||line||E'\n'; end loop; return result; end$$;
-- The body of a function with values in place of its parameters.
create function pg_temp.body(f regprocedure) returns text language sql stable as $$
 select replace(replace(replace(replace(p.prosrc,'p_upload',i),'$1',i),'p_bucket','''lms-course-media''::text'),'p_path','''a/b/file''::text') from pg_proc p,(select quote_literal(pg_temp.k('eq-loose'))||'::uuid' i) v where p.oid=f$$;
select pg_temp.as_('st_active');
do $$ declare mode text; r record; hashed jsonb:='{}'; begin
 foreach mode in array array['default','no seqscan','no index'] loop
  perform pg_temp.planner(mode);
  for r in select f.fn,pg_temp.plan(pg_temp.body(pg_temp.new_(f.fn))) p from pg_temp.vh_fn f loop
   perform pg_temp.ok(r.p !~ 'SubPlan' and r.p ~ 'can_edit_course|exam_staff|homework_staff',r.fn||' has no SubPlan, hashed or per row, planner: '||mode);
  end loop;
  -- complete_media_upload: m.id is a variable there, a value for the planner.
  perform pg_temp.ok(pg_temp.plan(format('select exists(select 1 from private.lesson_upload_scopes u where u.asset_id=%L::uuid and private.can_edit_course(u.course_id))',pg_temp.k('sc-owner'))) !~ 'SubPlan',
   'complete_media_upload''s own check has no SubPlan, planner: '||mode);
  -- exam_window_freeze: its insert's select, with values for new and old.
  perform pg_temp.ok(pg_temp.plan(format('select e.id,g.id from public.study_groups g join private.exams e on e.offering_id=g.offering_id
   where g.id=%1$L::uuid and g.status=''active'' and e.status=''published'' and e.kind=''online'' and e.timing=''per_group'' and e.starting_from is not null and now()>=private.exam_day_start(e.starting_from)
   and not exists(select 1 from private.exam_group_windows w where w.exam_id=e.id and w.group_id=g.id)
   and not exists(select 1 from public.group_sessions x where x.group_id=g.id and x.id<>%2$L::uuid and not x.cancelled and x.starts_at>=private.exam_day_start(e.starting_from) and (x.starts_at,x.id)<(now(),%2$L::uuid))',
   pg_temp.k('a group'),pg_temp.k('a session'))) !~ 'hashed SubPlan','exam_window_freeze has no hashed SubPlan, planner: '||mode);
 end loop;
 perform pg_temp.planner('default');
 select jsonb_object_agg(f.fn,jsonb_build_object('old',regexp_count(pg_temp.plan(pg_temp.body(pg_temp.old_(f.fn))),'hashed SubPlan'),'new',regexp_count(pg_temp.plan(pg_temp.body(pg_temp.new_(f.fn))),'hashed SubPlan')))
  into hashed from pg_temp.vh_fn f;
 insert into pg_temp.vh_notes values('hashedSubplansByDefault',hashed);
end $$;
select pg_temp.lap('2 explain');

-- ===== 3. The plan, by counting the questions of one call =====
-- A helper that counts, and answers what it is told. Same declared cost as the real ones, and volatile where the real one is, so the planner decides the same way.
create function pg_temp.asked(answer boolean,id uuid,capability text default null) returns boolean language plpgsql stable as $$begin
 perform set_config('vh.asked',(current_setting('vh.asked')::int+1)::text,true); return answer; end$$;
create function pg_temp.asked_volatile(answer boolean,id uuid) returns boolean language plpgsql volatile as $$begin
 perform set_config('vh.asked',(current_setting('vh.asked')::int+1)::text,true); return answer; end$$;
-- What a real helper says to a caller, asked once (section 4).
create temp table vh_known(caller text,question text,id uuid,answer boolean not null,primary key(caller,question,id));
create function pg_temp.known(p_call text,p_id uuid,p_arg text default null) returns boolean language plpgsql volatile as $$declare said boolean; q text:=p_call||coalesce('/'||p_arg,''); begin
 select k.answer into said from pg_temp.vh_known k where k.caller=current_setting('vh.caller') and k.question=q and k.id=p_id;
 if not found then
  execute 'select private.'||quote_ident(p_call)||'($1'||coalesce(','||quote_literal(p_arg),'')||')' into said using p_id;
  insert into pg_temp.vh_known values(current_setting('vh.caller'),q,p_id,said) on conflict do nothing;
 end if;
 return said; end$$;
create function pg_temp.known_role(p_org uuid,p_roles text[]) returns boolean language plpgsql volatile as $$declare said boolean; q text:='has_org_role/'||array_to_string(p_roles,','); begin
 select k.answer into said from pg_temp.vh_known k where k.caller=current_setting('vh.caller') and k.question=q and k.id=p_org;
 if not found then said:=private.has_org_role(p_org,p_roles); insert into pg_temp.vh_known values(current_setting('vh.caller'),q,p_org,said) on conflict do nothing; end if;
 return said; end$$;
create function pg_temp.known_me() returns uuid language sql stable as $$select nullif(current_setting('vh.me'),'')::uuid$$;
create function pg_temp.known_active() returns boolean language sql stable as $$select current_setting('vh.active')::boolean$$;
-- The copies, old and new: <name>_counted with the counter, <name>_known with the kept answers. Only the names of the helpers are replaced.
create function pg_temp.helpers() returns text language sql immutable as $$select 'private\.(can_edit_course|is_course_staff|can_view_course|exam_staff|exam_taker|exam_review_open|homework_staff|homework_enrolled|homework_unlocked)\('$$;
do $$ declare r record; v text; o regprocedure; src text; begin
 for r in select * from pg_temp.vh_fn order by pos loop
  foreach v in array array['','_before'] loop
   o:=case v when '' then pg_temp.new_(r.fn) else pg_temp.old_(r.fn) end;
   select p.prosrc into src from pg_proc p where p.oid=o;
   execute format('create function pg_temp.%I(%s) returns boolean language sql stable security definer set search_path='''' as %L',r.fn||v||'_counted',pg_get_function_arguments(o),
    regexp_replace(replace(replace(src,'private.homework_enrolled(','pg_temp.asked_volatile(false,'),'private.can_view_course(','pg_temp.asked(true,'),pg_temp.helpers(),'pg_temp.asked(false,','g'));
   execute format('create function pg_temp.%I(%s) returns boolean language sql volatile security definer set search_path='''' as %L',r.fn||v||'_known',pg_get_function_arguments(o),
    replace(replace(replace(regexp_replace(src,pg_temp.helpers(),'pg_temp.known(''\1'',','g'),'private.has_org_role(','pg_temp.known_role('),'private.current_app_user_id()','pg_temp.known_me()'),'private.is_active_user()','pg_temp.known_active()'));
  end loop;
 end loop;
end $$;
select pg_temp.ok((select count(*)=16 and bool_and(c.prosrc !~ pg_temp.helpers() and regexp_count(c.prosrc,'pg_temp\.(asked|asked_volatile|known)\(')=regexp_count(s.prosrc,pg_temp.helpers())
  and (k.kind='_counted' or c.prosrc !~ 'private\.\w+\('))
 from vh_fn f cross join unnest(array['','_before']) v cross join unnest(array['_counted','_known']) k(kind)
 join pg_proc s on s.oid=case v when '' then pg_temp.new_(f.fn) else pg_temp.old_(f.fn) end
 join pg_proc c on c.oid=('pg_temp.'||f.fn||v||k.kind||f.sig)::regprocedure),'the 16 copies replace every helper call and nothing else');
select pg_temp.ok((select count(distinct p.procost)=1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace where (n.nspname='private' and 'private.'||p.proname||'(' ~ pg_temp.helpers())
 or p.oid in ('pg_temp.asked(boolean,uuid,text)'::regprocedure,'pg_temp.asked_volatile(boolean,uuid)'::regprocedure)),'the counter has the cost of the real helpers');
create function pg_temp.one(p_function text,p_call text,p_a text) returns boolean language plpgsql as $$declare answer boolean; begin
 execute 'select '||p_function||replace(p_call,'x.a','$1') into answer using p_a; return answer; end$$;
create function pg_temp.questions(p_function text,p_call text,p_a text) returns int language plpgsql as $$begin
 perform set_config('vh.asked','0',true); perform pg_temp.one(p_function,p_call,p_a); return current_setting('vh.asked')::int; end$$;
do $$ declare mode text; wrong text; r record; begin
 foreach mode in array array['default','no seqscan','no index'] loop
  perform pg_temp.planner(mode);
  for r in select * from pg_temp.vh_fn order by pos loop
   select string_agg(x.label||' '||x.got||' instead of '||x.places,', ') into wrong
    from (select a.label,a.places,pg_temp.questions('pg_temp.'||r.fn||'_counted',r.call,a.a) got from pg_temp.vh_args a where a.fn=r.fn and a.label !~ '^existing') x where x.got<>x.places;
   perform pg_temp.ok(wrong is null,'one call of '||r.fn||' asks once per place, planner: '||mode||coalesce(': '||wrong,''));
  end loop;
 end loop;
 perform pg_temp.planner('default');
 insert into pg_temp.vh_notes select 'questionsOfOneCall',jsonb_object_agg(f.fn,jsonb_build_object('about',f.cost,'old',pg_temp.questions('pg_temp.'||f.fn||'_before_counted',f.call,a.a),'new',pg_temp.questions('pg_temp.'||f.fn||'_counted',f.call,a.a)))
  from pg_temp.vh_fn f join pg_temp.vh_args a on a.fn=f.fn and a.label=f.cost;
 -- can_view_lesson on a published lesson: 6 on dev before, 3 now.
 insert into pg_temp.vh_notes select 'questionsOfCanViewLessonPublished',jsonb_build_object('old',pg_temp.questions('pg_temp.can_view_lesson_before_counted','(x.a::uuid)',a.a),'new',pg_temp.questions('pg_temp.can_view_lesson_counted','(x.a::uuid)',a.a))
  from pg_temp.vh_args a where a.fn='can_view_lesson' and a.label='C1-l0';
end $$;
select pg_temp.lap('3 counting');

-- Not a check: what one real call costs, in ms (the second of two), for a student: a file waiting for upload, an exam picture and a solution nothing uses, a draft lesson.
create function pg_temp.ms(p_function text,p_call text,p_a text) returns numeric language plpgsql as $$declare t0 timestamptz; begin
 perform pg_temp.one(p_function,p_call,p_a); t0:=clock_timestamp(); perform pg_temp.one(p_function,p_call,p_a); return round(extract(epoch from clock_timestamp()-t0)*1000,1); end$$;
do $$ declare mode text; begin
 foreach mode in array array['no seqscan','default'] loop
  perform pg_temp.planner(mode);
  insert into pg_temp.vh_notes select 'oneCallMs '||case mode when 'default' then 'plannerAsItComes' else 'withoutSeqscan' end,
   jsonb_object_agg(f.fn,jsonb_build_object('old',pg_temp.ms('pg_temp.'||f.fn||'_before',f.call,a.a),'new',pg_temp.ms('private.'||f.fn,f.call,a.a))) from pg_temp.vh_fn f join pg_temp.vh_args a on a.fn=f.fn and a.label=f.cost;
 end loop;
end $$;
select pg_temp.lap('3 cost of one call');

-- ===== 4. The same answers, for every caller and argument =====
create temp table vh_answers(caller text,n int,now_ boolean,before_ boolean,primary key(caller,n));
create temp table vh_real(caller text,n int,how text,answer boolean,primary key(caller,n,how));
create function pg_temp.all_of(p_function text,p_call text,p_args text[]) returns boolean[] language plpgsql as $$declare answers boolean[]; begin
 execute 'select array(select '||p_function||p_call||' from unnest($1) with ordinality x(a,i) order by x.i)' into answers using p_args; return answers; end$$;
grant execute on function pg_temp.all_of(text,text,text[]) to authenticated;
do $$ declare c text; r record; a boolean[]; b boolean[]; begin
 perform pg_temp.planner('no seqscan');
 for c in select label from pg_temp.vh_callers loop
  perform pg_temp.as_(c);
  perform set_config('vh.caller',c,true),set_config('vh.me',coalesce(private.current_app_user_id()::text,''),true),set_config('vh.active',private.is_active_user()::text,true);
  for r in select f.*,array(select x.a from pg_temp.vh_args x where x.fn=f.fn order by x.n) args,array(select x.n from pg_temp.vh_args x where x.fn=f.fn order by x.n) ns,
    array(select x.a from pg_temp.vh_args x where x.fn=f.fn and x.label=any(f.few) order by x.n) few_args,array(select x.n from pg_temp.vh_args x where x.fn=f.fn and x.label=any(f.few) order by x.n) few_ns
   from pg_temp.vh_fn f order by f.pos loop
   b:=pg_temp.all_of('pg_temp.'||r.fn||'_before_known',r.call,r.args);
   perform pg_temp.lap('4 '||r.fn||': old text, real helpers asked once');
   a:=pg_temp.all_of('pg_temp.'||r.fn||'_known',r.call,r.args);
   insert into pg_temp.vh_answers select c,x.n,x.a,x.b from unnest(r.ns,a,b) x(n,a,b);
   perform pg_temp.lap('4 new text');
   if r.direct then execute 'set local role authenticated'; end if;
   a:=pg_temp.all_of('private.'||r.fn,r.call,r.few_args);
   if r.direct then execute 'reset role'; end if;
   insert into pg_temp.vh_real select c,x.n,'new',x.a from unnest(r.few_ns,a) x(n,a);
   perform pg_temp.lap('4 real new functions');
   if c in ('owner','cs_editor','st_active','st_two','xteacher','nospace') then
    b:=pg_temp.all_of('pg_temp.'||r.fn||'_before',r.call,r.few_args);
    insert into pg_temp.vh_real select c,x.n,'old',x.a from unnest(r.few_ns,b) x(n,a);
    perform pg_temp.lap('4 real old functions');
   end if;
   if c in ('st_two','nospace') then
    perform pg_temp.planner('default');
    a:=pg_temp.all_of('private.'||r.fn,r.call,r.few_args);
    insert into pg_temp.vh_real select c,x.n,'new, planner as it comes',x.a from unnest(r.few_ns,a) x(n,a);
    perform pg_temp.planner('no seqscan');
    perform pg_temp.lap('4 real new functions, planner as it comes');
   end if;
  end loop;
 end loop;
 perform pg_temp.planner('default');
end $$;
insert into vh_notes select 'helperQuestions',to_jsonb(count(*)) from vh_known;
select pg_temp.ok((select count(*)=36*(select count(*) from vh_args) and count(distinct caller)=36 from vh_answers),'every caller was asked about every argument');
select pg_temp.ok(not exists(select 1 from vh_answers where now_ is null or before_ is null or now_<>before_),'every caller gets the old answer for every argument: '
 ||coalesce((select string_agg(a.caller||'/'||x.fn||'/'||x.label,', ') from vh_answers a join vh_args x using(n) where a.now_ is distinct from a.before_),'no difference'));
select pg_temp.ok((select count(*) from vh_real where how='new')=36*11 and (select count(*) from vh_real where how='old')=6*11 and (select count(*) from vh_real where how like 'new,%')=2*11,'484 real calls were compared');
select pg_temp.ok(not exists(select 1 from vh_real r join vh_answers a using(caller,n) where r.answer is distinct from a.before_),'the real functions give the same answers: '
 ||coalesce((select string_agg(r.caller||'/'||x.fn||'/'||x.label||' ('||r.how||')',', ') from vh_real r join vh_answers a using(caller,n) join vh_args x using(n) where r.answer is distinct from a.before_),'no difference'));
select pg_temp.ok(not exists(select 1 from vh_answers a join vh_args x using(n) where x.label in ('unknown','null') and a.now_),'nobody gets a yes for an unknown row or NULL');
-- Not no-against-no: how many synthetic rows each caller may use or see, counted by hand from the fixture. A caller who is not here gets none.
create temp table vh_want(caller text primary key,upload int,exam int,homework int,lesson int);
insert into vh_want values
 ('owner',2,8,12,4),('admin',2,8,12,4),                        -- R: 8 ready exam files, 11 homework files and the one handed in, 4 lessons
 ('teacher',1,0,0,0),                                          -- a teacher of the space may upload what is bound to no course
 ('asst_run',0,8,12,2),('run_instr',0,8,12,1),                 -- staff of the run C1a (asst_run also of C3a)
 ('cs_owner',2,8,12,2),('cs_instructor',0,8,12,2),
 ('cs_editor',2,8,11,3),                                       -- edits C1 and C2, marks nothing: not the handed-in file
 ('cs_assistant',0,0,0,2),('staff_student',1,8,11,2),
 ('st_active',0,5,7,1),                                        -- two pictures of the open try, the own photo, two model answers of the closed exam; homework solutions after the hand-in
 ('st_two',0,3,5,2),                                           -- the closed exam's model answers and the other space's picture; no solution, the homework is still a draft
 ('st_other',0,1,2,1),('xowner',0,2,2,2),('xteacher',2,2,2,2),('dual',0,2,2,2);
select pg_temp.ok(not exists(select 1 from pg_temp.vh_callers c cross join vh_fn f left join vh_want w on w.caller=c.label
  where (select count(*) from vh_answers a join vh_args x using(n) where a.caller=c.label and x.fn=f.fn and x.label !~ '^existing' and a.now_)<>coalesce(case f.pos when 1 then w.upload when 2 then w.exam when 3 then w.homework else w.lesson end,0)),
 'the 144 counts are those counted by hand: '||coalesce((select string_agg(c.label||'/'||f.fn||' got '||(select count(*) from vh_answers a join vh_args x using(n) where a.caller=c.label and x.fn=f.fn and x.label !~ '^existing' and a.now_)
   ||' ('||coalesce((select string_agg(x.label,' ' order by x.n) from vh_answers a join vh_args x using(n) where a.caller=c.label and x.fn=f.fn and x.label !~ '^existing' and a.now_),'none')||')',', ')
  from pg_temp.vh_callers c cross join vh_fn f left join vh_want w on w.caller=c.label
  where (select count(*) from vh_answers a join vh_args x using(n) where a.caller=c.label and x.fn=f.fn and x.label !~ '^existing' and a.now_)<>coalesce(case f.pos when 1 then w.upload when 2 then w.exam when 3 then w.homework else w.lesson end,0)),'no difference'));
select pg_temp.lap('4 the rest');

-- ===== 5. The callers =====
-- The Storage read functions: a ready file the caller may see, by the old answers of section 4. (The pending files are the owner's, who is not asked.)
do $$ declare c text; wrong text; begin
 perform pg_temp.planner('no seqscan');
 foreach c in array array['cs_editor','st_active','st_two','xowner'] loop
  perform pg_temp.as_(c);
  select string_agg(x.label,', ') into wrong from pg_temp.vh_args x join private.exam_uploads f on f.id::text=x.a join pg_temp.vh_answers a on a.n=x.n and a.caller=c
   where x.fn='exam_upload_visible' and x.label !~ '^existing' and private.exam_storage('lms-exams',f.path,'read') is distinct from (f.status='ready' and a.before_);
  perform pg_temp.ok(wrong is null,'exam_storage lets '||c||' read the ready files of the old rule'||coalesce(': '||wrong,''));
  select string_agg(x.label,', ') into wrong from pg_temp.vh_args x join private.homework_uploads f on f.id::text=x.a join pg_temp.vh_answers a on a.n=x.n and a.caller=c
   where x.fn='homework_upload_visible' and x.label !~ '^existing' and private.homework_storage('lms-homework',f.path,'read') is distinct from (f.status='ready' and a.before_);
  perform pg_temp.ok(wrong is null,'homework_storage lets '||c||' read the ready files of the old rule'||coalesce(': '||wrong,''));
 end loop;
 perform pg_temp.planner('default');
end $$;
select pg_temp.lap('5 storage functions');
select pg_temp.ok((select count(*)=3 from pg_policies where schemaname='storage' and tablename='objects' and ((policyname='lms_objects_insert' and with_check ~ 'private\.can_upload_media\(bucket_id, name\)')
 or (policyname='exam_objects_read' and qual ~ 'private\.exam_storage\(bucket_id, name, ''read''') or (policyname='homework_objects_read' and qual ~ 'private\.homework_storage\(bucket_id, name, ''read'''))),
 'the Storage policies still ask the same functions');
-- complete_media_upload: no object was uploaded, so a permitted caller gets as far as "Storage object does not exist". Nothing is written.
create function pg_temp.completes(who text,p_label text) returns text language plpgsql as $$begin
 perform pg_temp.as_(who);
 begin execute 'select private.complete_media_upload($1)' using pg_temp.k(p_label); return 'completed';
 exception when others then return sqlstate||' '||sqlerrm; end; end$$;
do $$ declare r record; got text; begin
 perform pg_temp.planner('no seqscan');
 for r in select * from (values('cs_editor','sc-cs_editor','23514 Storage object does not exist'),('teacher','un-teacher','23514 Storage object does not exist'),('teacher','sc-teacher','42501 Course upload permission was revoked'),
   ('owner','old-owner','42501 Upload expired or unavailable'),('asst_norun','un-asst_norun','42501 Upload completion not permitted'),('admin','sc-owner','42501 Upload completion not permitted')) v(who,label,want) loop
  got:=pg_temp.completes(r.who,r.label);
  perform pg_temp.ok(got=r.want,'complete_media_upload of '||r.label||' by '||r.who||': want "'||r.want||'", got "'||got||'"');
 end loop;
 perform pg_temp.planner('default');
end $$;
-- The answers follow the enrollment at the next statement, as before.
select pg_temp.as_('st_active');
select pg_temp.ok(private.can_view_lesson(pg_temp.k('C1-l0')) and private.exam_upload_visible(pg_temp.k('eq-e1')) and private.homework_upload_visible(pg_temp.k('hq-h1')),'a student sees the lesson, the exam picture and the homework picture');
update public.enrollments set expires_at=now()-interval '1 second' where offering_id=pg_temp.k('C1a') and user_id=pg_temp.u('st_active');
select pg_temp.ok(not private.can_view_lesson(pg_temp.k('C1-l0')) and not private.exam_upload_visible(pg_temp.k('eq-e1')) and not private.homework_upload_visible(pg_temp.k('hq-h1')),'and none of them once the enrollment has ended');
select pg_temp.lap('5 the rest');

select jsonb_build_object('passed',(select count(*) from vh_results),'seconds',round(extract(epoch from clock_timestamp()-current_setting('vh.start')::timestamptz),1),
 'secondsByStep',(select jsonb_object_agg(step,round(s,1)) from vh_seconds))||(select jsonb_object_agg(name,value) from vh_notes) as visible_helpers_plan_tests;
rollback;
