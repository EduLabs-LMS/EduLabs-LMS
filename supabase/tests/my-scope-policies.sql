-- "My scope" for the last five per-row read policies (20261227120000_my_scope_policies.sql): lesson_progress, lesson_segment_progress,
-- course_staff, organization_memberships and media_assets. Third suite of the my-scope family (my-scope.sql, my-scope-2b.sql), same method:
-- the rows each caller really reads through the NEW policy are compared with the rows the OLD policy expression accepts. The old helpers
-- (can_support_offering, can_view_course, has_org_role, can_view_media) are unchanged, so the old expression is still the old rule.
--  1. structure: the two new functions, their grants, the five policies;
--  2. 36 callers x 5 tables: the same rows before and after, and the expected rows for each kind of user (owner, admin, teacher, assistant,
--     course staff, run staff, students in every enrollment state, a student of another space, an outsider, a platform admin, a person with
--     roles in two spaces, suspended and revoked people, an unknown token, no token); anonymous is refused;
--  3. caller_course_access() equals can_view_course, and its staff flag can_edit_course or is_course_staff, on every course;
--  4. no cache: an enrollment that ends, a suspension and a revoked token count at the next statement, inside one transaction;
--  5. the plan: each policy evaluates its sets once (hashed SubPlan), with no per-row helper.
--
-- HOW TO RUN. Apply the migration first; this file applies nothing. It needs no seed rows, makes its own synthetic people, spaces and courses,
-- and ends with ROLLBACK, so it leaves nothing behind. Plain SQL in one transaction, no psql commands. On dev, as the postgres role, with any
-- client. It passed if the last result is my_scope_policies_tests with "passed": N. The first difference stops it with "FAILED <what>".
-- "STOPPED (too slow...)" is the time budget below, not a difference. Local runner: LMS_SQL_ONLY=my-scope-policies.
--
-- WHY THE OLD RULE IS EVALUATED THE WAY IT IS (section 2). The first version ran each old expression row by row and took over 10 minutes on dev.
--  * can_support_offering, can_view_course and has_org_role depend only on the caller and their argument, so each is called once per caller and
--    run, course or space, and its answer is used for every row that names it. Same helpers, same arguments, same rows. The expressions are
--    also run word for word, row by row, for four callers, and must give the same rows.
--  * can_view_media is still called for every file, but planned with enable_seqscan off. Its branches `exists(... where x.media_asset_id=a.id and
--    can_view_lesson(...))` may otherwise become hashed subplans: then EVERY call runs can_view_lesson / can_view_segment for every item, cover and
--    attachment of the database, not only for the file's own. A planner setting changes the speed of an answer, never the answer. The last
--    result shows which plan this database picks by default ("canViewMedia").
--  * Rows that were there before the test: every row of the five tables is in the new side. The old helpers are asked about at most 10 existing runs
--    with progress, 10 courses, 10 spaces and 5 files, so the time does not grow with the database ("existingAsked" shows asked / all). An
--    existing row beyond those counts as not accepted by the old rule, so the test fails if the new policy shows it to anyone.
begin;
set local statement_timeout='10min';
set local jit=off; -- enable_seqscan=off gives some plans a huge cost, which would start the JIT compiler
select set_config('sp.start',clock_timestamp()::text,true),set_config('sp.budget_seconds','85',true);
-- Stops with a readable message before a client's own limit does.
create function pg_temp.in_time(step text) returns void language plpgsql as $$declare s numeric:=extract(epoch from clock_timestamp()-current_setting('sp.start')::timestamptz); begin
 if s>current_setting('sp.budget_seconds')::numeric then raise exception 'STOPPED (too slow, not a difference) after % s at %; %',round(s,1),step,(select jsonb_object_agg(name,value) from pg_temp.sp_notes); end if; end$$;
create temp table sp_notes(name text primary key,value jsonb);
create temp table sp_results(name text primary key);
grant select,insert on sp_results to authenticated,anon;
create function pg_temp.ok(v boolean,label text) returns void language plpgsql as $$begin if v is distinct from true then raise exception 'FAILED %',label; end if; insert into pg_temp.sp_results values(label) on conflict do nothing; end$$;

-- ===== 1. Structure =====
select pg_temp.ok(to_regprocedure('private.caller_course_access()') is not null and to_regprocedure('private.caller_lesson_media()') is not null,
 'the migration 20261227120000_my_scope_policies.sql is applied (apply it first)');
select pg_temp.ok((select count(*)=2 and bool_and(p.prosecdef and p.provolatile='s' and p.proconfig=array['search_path=""'])
 from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='private' and p.proname in ('caller_course_access','caller_lesson_media')),
 'the two new functions are stable security definer with an empty search_path');
select pg_temp.ok((select bool_and(has_function_privilege('authenticated',f,'execute') and not has_function_privilege('anon',f,'execute') and not has_function_privilege('service_role',f,'execute'))
 from unnest(array['private.caller_course_access()','private.caller_lesson_media()']) f),'only authenticated may execute them');
select pg_temp.ok((select count(*)=5 from pg_policies where schemaname='public' and cmd='SELECT' and roles='{authenticated}' and permissive='PERMISSIVE' and (tablename,policyname) in (
 ('lesson_progress','lesson_progress_select'),('lesson_segment_progress','segment_progress_read'),('course_staff','course_staff_select'),
 ('organization_memberships','organization_memberships_select'),('media_assets','media_assets_select'))),'the five policies keep their name, table, command and role');
select pg_temp.ok((select count(*)=5 from pg_policies where schemaname='public' and cmd in ('SELECT','ALL') and permissive='PERMISSIVE' and tablename in
 ('lesson_progress','lesson_segment_progress','course_staff','organization_memberships','media_assets')),'no other policy opens one of the five tables');
select pg_temp.ok((select bool_and(qual !~ 'can_support_offering|can_view_course|has_org_role|can_view_media|is_active_user') from pg_policies where schemaname='public'
 and policyname in ('lesson_progress_select','segment_progress_read','course_staff_select','organization_memberships_select','media_assets_select')),'none of the five calls a per-row helper');
select pg_temp.ok((select count(*)=4 from pg_policies where schemaname='public' and policyname='trusted_identity' and permissive='RESTRICTIVE' and tablename in
 ('lesson_progress','course_staff','organization_memberships','media_assets')),'the restrictive trusted_identity policies stay');

-- The old expressions (pg_policies before the migration). The restrictive trusted_identity policy (a resolved caller) applies to the four
-- original tables, not to lesson_segment_progress.
create temp table sp_old(tbl text primary key, expr text not null);
insert into sp_old values
 ('lesson_progress','(select private.current_app_user_id()) is not null and ((user_id=(select private.current_app_user_id()) and private.is_active_user()) or private.can_support_offering(offering_id))'),
 ('lesson_segment_progress','(user_id=(select private.current_app_user_id()) and private.is_active_user()) or private.can_support_offering(offering_id)'),
 ('course_staff','(select private.current_app_user_id()) is not null and private.can_view_course(course_id)'),
 ('organization_memberships','(select private.current_app_user_id()) is not null and (user_id=(select private.current_app_user_id()) or private.has_org_role(organization_id,array[''owner'',''admin'']))'),
 ('media_assets','(select private.current_app_user_id()) is not null and private.can_view_media(id)');
-- What the old helpers are asked about: here the existing runs, courses, spaces and files; the fixture's own are added after the fixture.
create temp table sp_ask(kind text, id uuid, primary key(kind,id));
insert into sp_ask select 'run',x.offering_id from (select offering_id from public.lesson_progress union select offering_id from public.lesson_segment_progress) x order by x.offering_id limit 10;
insert into sp_ask select 'course',c.id from public.courses c order by exists(select 1 from public.course_staff s where s.course_id=c.id) desc,c.id limit 10;
insert into sp_ask select 'space',o.id from public.organizations o order by o.id limit 10;
insert into sp_ask select 'file',m.id from public.media_assets m order by m.id limit 5;
insert into sp_notes select 'existingAsked',jsonb_build_object(
 'runs',(select count(*) from sp_ask where kind='run')||'/'||(select count(*) from (select offering_id from public.lesson_progress union select offering_id from public.lesson_segment_progress) x),
 'courses',(select count(*) from sp_ask where kind='course')||'/'||(select count(*) from public.courses),
 'spaces',(select count(*) from sp_ask where kind='space')||'/'||(select count(*) from public.organizations),
 'files',(select count(*) from sp_ask where kind='file')||'/'||(select count(*) from public.media_assets));

-- ===== Fixture (2a's role matrix, without its seed rows, plus a second active space) =====
create function pg_temp.u(label text) returns uuid language sql immutable as $$select md5('scope-policies:person:'||label)::uuid$$;
create function pg_temp.k(label text) returns uuid language sql immutable as $$select md5('scope-policies:key:'||label)::uuid$$;
-- The token a Firebase user of the fixture presents ('none' = no token at all, 'unmapped' = a valid token nobody owns).
create function pg_temp.claims(label text) returns text language sql stable as $$
 select case when label='none' then '' else jsonb_build_object('iss','https://securetoken.google.com/diagonproduction','aud','diagonproduction','role','authenticated','email_verified',true,
  'sub','scope-policies-'||label,'auth_time',floor(extract(epoch from now()))::bigint)::text end$$;
create function pg_temp.as_(label text) returns void language sql as $$select set_config('request.jwt.claims',pg_temp.claims(label),true)$$;

create temp table sp_callers(label text primary key);
insert into sp_callers select unnest(array['owner','admin','teacher','asst_run','asst_norun','run_instr','cs_owner','cs_instructor','cs_editor','cs_assistant','ta_nomember',
 'st_active','st_suspended','st_cancelled','st_expired','st_future','st_invited','st_completed','st_archived_run','st_draft_course','st_other','st_two','staff_student',
 'nospace','padmin','prof_suspended','mem_suspended','mem_invited','s2_teacher','s2_student','revoked','xowner','xteacher','dual','unmapped','none']);
select pg_temp.as_('none');
insert into public.profiles(id,display_name,status) select pg_temp.u(label),'Scope policies '||label,case when label='prof_suspended' then 'suspended' else 'active' end
 from sp_callers where label not in ('unmapped','none');
insert into private.external_identities(profile_id,provider,issuer,subject,verified_at)
 select pg_temp.u(label),'firebase','https://securetoken.google.com/diagonproduction','scope-policies-'||label,now() from sp_callers where label not in ('unmapped','none');
update private.external_identities set tokens_valid_after=now()+interval '1 day' where profile_id=pg_temp.u('revoked');
insert into private.platform_admins(user_id,note) values(pg_temp.u('padmin'),'scope-policies synthetic admin');

-- R: the main space. R2: suspended below. X: another active space. 'dual' administers X and is a bare assistant in R.
insert into public.organizations(id,name,slug,status) values(pg_temp.k('R'),'Scope policies space','scope-policies-r','active'),
 (pg_temp.k('R2'),'Scope policies suspended space','scope-policies-r2','active'),(pg_temp.k('X'),'Scope policies other space','scope-policies-x','active');
insert into public.organization_memberships(organization_id,user_id,role,status,joined_at)
 select pg_temp.k(o),pg_temp.u(l),r,'active',now() from (values('R','owner','owner'),('R','admin','admin'),('R','teacher','teacher'),('R','asst_run','assistant'),
  ('R','asst_norun','assistant'),('R','run_instr','teacher'),('R','cs_owner','teacher'),('R','cs_instructor','teacher'),('R','cs_editor','assistant'),('R','cs_assistant','assistant'),
  ('R','prof_suspended','teacher'),('R','mem_suspended','admin'),('R','mem_invited','teacher'),('R','staff_student','assistant'),('R','revoked','owner'),('R','ta_nomember','teacher'),
  ('R','dual','assistant'),('R2','s2_teacher','owner'),('X','xowner','owner'),('X','xteacher','teacher'),('X','dual','admin')) v(o,l,r);

insert into public.courses(id,organization_id,title,slug,status) values
 (pg_temp.k('C1'),pg_temp.k('R'),'Published course','scope-policies-c1','published'),(pg_temp.k('C2'),pg_temp.k('R'),'Draft course','scope-policies-c2','draft'),
 (pg_temp.k('C3'),pg_temp.k('R'),'Archived course','scope-policies-c3','published'),(pg_temp.k('S1'),pg_temp.k('R2'),'Course of the suspended space','scope-policies-s1','published'),
 (pg_temp.k('X1'),pg_temp.k('X'),'Course of the other space','scope-policies-x1','published');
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

-- A ready file of a space. Returns its id, pg_temp.k(label).
create function pg_temp.file(label text,org uuid,uploader uuid,p_kind text,p_mime text,p_status text default 'ready') returns uuid language sql as $$
 insert into public.media_assets(id,organization_id,uploaded_by,kind,mime_type,original_filename,storage_provider,bucket,object_path,size_bytes,status,upload_expires_at)
 values(pg_temp.k(label),org,uploader,p_kind,p_mime,'file','supabase','lms-course-media',org||'/'||pg_temp.k(label)||'/file',10,p_status,now()+interval '1 hour') returning id$$;
-- Content: per course one chapter with a published and a draft lesson; per lesson a cover and an item with a file; per lesson a published and
-- a draft part, each with a video, a picture and an attachment.
do $$ declare c text; org uuid; l int; p int; lk text; pk text; lesson uuid; part uuid; by_ uuid; begin
 foreach c in array array['C1','C2','C3','S1','X1'] loop
  select organization_id into org from public.courses where id=pg_temp.k(c);
  by_:=pg_temp.u(case c when 'S1' then 's2_teacher' when 'X1' then 'xowner' else 'owner' end);
  insert into public.course_modules(id,course_id,title,position) values(pg_temp.k(c||'-m'),pg_temp.k(c),'Chapter',0);
  for l in 0..1 loop
   lk:=c||'-l'||l; lesson:=pg_temp.k(lk);
   perform pg_temp.file(lk||'-cover',org,by_,'image','image/png');
   perform pg_temp.file(lk||'-item',org,by_,'pdf','application/pdf');
   insert into private.lesson_upload_scopes(asset_id,course_id) values(pg_temp.k(lk||'-cover'),pg_temp.k(c)); -- a cover must be uploaded for its course
   insert into public.lessons(id,module_id,title,position,status,cover_asset_id) values(lesson,pg_temp.k(c||'-m'),'Lesson '||l,l,case when l=0 then 'published' else 'draft' end,pg_temp.k(lk||'-cover'));
   insert into public.lesson_blocks(lesson_id,block_type,position,content,media_asset_id) values(lesson,'pdf',0,'{}',pg_temp.k(lk||'-item')),
    (lesson,'text',1,jsonb_build_object('text','No file'),null);
   for p in 0..1 loop
    pk:=lk||'-p'||p; part:=pg_temp.k(pk);
    perform pg_temp.file(pk||'-video',org,by_,'video','video/mp4');
    perform pg_temp.file(pk||'-thumb',org,by_,'image','image/png');
    perform pg_temp.file(pk||'-notes',org,by_,'pdf','application/pdf');
    insert into public.lesson_segments(id,lesson_id,title,position,status,video_asset_id,thumbnail_asset_id)
     values(part,lesson,'Part '||p,p,case when p=0 then 'published' else 'draft' end,pg_temp.k(pk||'-video'),pg_temp.k(pk||'-thumb'));
    insert into public.lesson_resources(segment_id,name,media_asset_id) values(part,'Notes',pg_temp.k(pk||'-notes'));
   end loop;
  end loop;
 end loop;
 -- One file attached to a draft part and to a published one: seen through the published one.
 insert into public.lesson_resources(segment_id,name,media_asset_id) values(pg_temp.k('C1-l0-p1'),'Shared notes',pg_temp.k('C1-l0-p0-notes'));
end $$;
-- Files no lesson uses: their uploader sees them (also without a membership), and the space's owner and admin.
do $$ begin
 perform pg_temp.file('loose-teacher',pg_temp.k('R'),pg_temp.u('teacher'),'image','image/png','pending');
 perform pg_temp.file('loose-nomember',pg_temp.k('R'),pg_temp.u('ta_nomember'),'pdf','application/pdf','archived');
 perform pg_temp.file('loose-profsusp',pg_temp.k('R'),pg_temp.u('prof_suspended'),'pdf','application/pdf');
 perform pg_temp.file('loose-other',pg_temp.k('X'),pg_temp.u('xteacher'),'pdf','application/pdf');
end $$;
-- Progress: every enrollment, whatever its state, has the published lesson and its published part started.
insert into public.lesson_progress(offering_id,lesson_id,user_id,status,started_at)
 select e.offering_id,l.id,e.user_id,'in_progress',now() from public.enrollments e join public.course_offerings o on o.id=e.offering_id join public.course_modules m on m.course_id=o.course_id
  join public.lessons l on l.module_id=m.id where l.status='published' and e.user_id in (select pg_temp.u(label) from sp_callers);
insert into public.lesson_segment_progress(offering_id,user_id,segment_id,lesson_id,status)
 select x.offering_id,x.user_id,s.id,x.lesson_id,'in_progress' from public.lesson_progress x join public.lesson_segments s on s.lesson_id=x.lesson_id
 where s.status='published' and x.user_id in (select pg_temp.u(label) from sp_callers);
-- What changes later in real life: a suspended and an invited membership, a removed one, an archived course, a suspended space.
update public.organization_memberships set status='suspended' where user_id=pg_temp.u('mem_suspended');
update public.organization_memberships set status='invited' where user_id=pg_temp.u('mem_invited');
delete from public.organization_memberships where user_id=pg_temp.u('ta_nomember');
update public.courses set status='archived' where id=pg_temp.k('C3');
update public.organizations set status='suspended' where id=pg_temp.k('R2');

-- The fixture's runs, courses, spaces and files: all of them.
create temp table sp_mine(id uuid primary key);
insert into sp_mine select pg_temp.k(x) from unnest(array['R','R2','X','C1','C2','C3','S1','X1','C1a','C1b','C2a','C3a','S1a','X1a']) x;
insert into sp_ask select 'course',c.id from public.courses c where c.organization_id in (pg_temp.k('R'),pg_temp.k('R2'),pg_temp.k('X'));
insert into sp_ask select 'run',o.id from public.course_offerings o where o.course_id in (select pg_temp.k(x) from unnest(array['C1','C2','C3','S1','X1']) x);
insert into sp_ask select 'space',pg_temp.k(x) from unnest(array['R','R2','X']) x;
insert into sp_ask select 'file',m.id from public.media_assets m where m.organization_id in (pg_temp.k('R'),pg_temp.k('R2'),pg_temp.k('X'));
select pg_temp.in_time('the fixture');

-- ===== Not a check: how this database plans can_view_media by default, and what one call costs with that plan and with the indexes =====
do $$ declare body text; line text; hashed int:=0; t0 timestamptz; by_index numeric; by_default numeric; f uuid:=pg_temp.k('loose-other'); begin
 perform pg_temp.as_('teacher'); -- may not see the file, so every branch is tried
 select replace(prosrc,'$1',quote_literal(f)||'::uuid') into body from pg_proc where oid='private.can_view_media(uuid)'::regprocedure;
 for line in execute 'explain (costs off) '||body loop hashed:=hashed+regexp_count(line,'hashed SubPlan'); end loop;
 perform set_config('enable_seqscan','off',true);
 perform private.can_view_media(f); t0:=clock_timestamp(); perform private.can_view_media(f); by_index:=extract(epoch from clock_timestamp()-t0)*1000;
 perform set_config('enable_seqscan','on',true);
 t0:=clock_timestamp(); perform private.can_view_media(f); by_default:=extract(epoch from clock_timestamp()-t0)*1000;
 insert into pg_temp.sp_notes values('canViewMedia',jsonb_build_object('hashedSubplansByDefault',hashed,'oneCallMsByDefault',round(by_default,1),'oneCallMsByIndex',round(by_index,1)));
end $$;

-- ===== 2. Every caller: the new policies return exactly the rows the old expressions accept =====
create temp table sp_seen(caller text, tbl text, new_ids uuid[], old_ids uuid[], primary key(caller,tbl));
create temp table sp_sets(caller text primary key, new_set text[], old_set text[]);
do $$ declare c text; t text; n uuid[]; me uuid; act boolean;
 runs uuid[]:=array(select id from pg_temp.sp_ask where kind='run'); courses uuid[]:=array(select id from pg_temp.sp_ask where kind='course');
 spaces uuid[]:=array(select id from pg_temp.sp_ask where kind='space'); files uuid[]:=array(select id from pg_temp.sp_ask where kind='file');
 ok_runs uuid[]; ok_courses uuid[]; ok_spaces uuid[]; ok_files uuid[]; old_set_ text[]; begin
 for c in select label from pg_temp.sp_callers loop
  perform pg_temp.as_(c);
  -- New: what the caller really reads, whole tables, the planner as it comes.
  execute 'set local role authenticated';
  foreach t in array array['lesson_progress','lesson_segment_progress','course_staff','organization_memberships','media_assets'] loop
   execute format('select array(select id from public.%I order by id)',t) into n;
   execute 'reset role'; insert into pg_temp.sp_seen values(c,t,n,null); execute 'set local role authenticated';
  end loop;
  execute 'reset role';
  -- Old: the old helpers, each asked once per argument, as the table owner under the caller's token.
  perform set_config('enable_seqscan','off',true);
  me:=private.current_app_user_id(); act:=private.is_active_user();
  ok_runs:=array(select x from unnest(runs) x where private.can_support_offering(x));
  ok_courses:=array(select x from unnest(courses) x where private.can_view_course(x));
  ok_spaces:=array(select x from unnest(spaces) x where private.has_org_role(x,array['owner','admin']));
  ok_files:=case when me is null then '{}'::uuid[] else array(select x from unnest(files) x where private.can_view_media(x)) end;
  old_set_:=array(select x||':'||(private.can_edit_course(x) or private.is_course_staff(x)) from unnest(ok_courses) x order by x);
  perform set_config('enable_seqscan','on',true);
  update pg_temp.sp_seen s set old_ids=case s.tbl
   when 'lesson_progress' then array(select x.id from public.lesson_progress x where me is not null and ((x.user_id=me and act) or x.offering_id=any(ok_runs)) order by x.id)
   when 'lesson_segment_progress' then array(select x.id from public.lesson_segment_progress x where (x.user_id=me and act) or x.offering_id=any(ok_runs) order by x.id)
   when 'course_staff' then array(select x.id from public.course_staff x where me is not null and x.course_id=any(ok_courses) order by x.id)
   when 'organization_memberships' then array(select x.id from public.organization_memberships x where me is not null and (x.user_id=me or x.organization_id=any(ok_spaces)) order by x.id)
   when 'media_assets' then array(select x.id from public.media_assets x where me is not null and x.id=any(ok_files) order by x.id) end
   where s.caller=c;
  insert into pg_temp.sp_sets values(c,array(select a.course_id||':'||a.staff from private.caller_course_access() a order by a.course_id),old_set_);
  perform pg_temp.in_time('section 2, caller '||c);
 end loop;
end $$;
-- The old expressions word for word, row by row, over the fixture's rows, for four callers: the same rows as above. (media_assets is not here:
-- above, can_view_media is already called for every file.)
do $$ declare c text; t record; o uuid[]; begin
 perform set_config('enable_seqscan','off',true);
 foreach c in array array['asst_run','cs_instructor','st_two','dual'] loop
  perform pg_temp.as_(c);
  for t in select q.tbl,q.expr,case q.tbl when 'course_staff' then 'x.course_id in (select id from pg_temp.sp_mine)' when 'organization_memberships' then 'x.organization_id in (select id from pg_temp.sp_mine)'
    else 'x.offering_id in (select id from pg_temp.sp_mine)' end mine from pg_temp.sp_old q where q.tbl<>'media_assets' loop
   execute format('with t as materialized (select * from public.%I x where %s) select array(select id from t where %s order by id)',t.tbl,t.mine,t.expr) into o;
   perform pg_temp.ok((select s.old_ids=o from pg_temp.sp_seen s where s.caller=c and s.tbl=t.tbl),'the old '||t.tbl||' expression, row by row, gives the same rows for '||c);
  end loop;
 end loop;
 perform set_config('enable_seqscan','on',true);
end $$;
select pg_temp.ok((select count(*)=36*5 from sp_seen),'180 caller and table pairs compared');
select pg_temp.ok(not exists(select 1 from sp_seen where old_ids is null or new_ids is distinct from old_ids),
 'every caller sees exactly the rows of the old policies: '||coalesce((select string_agg(caller||'/'||tbl,', ') from sp_seen where new_ids is distinct from old_ids),'no difference'));
-- The comparison is not empty against empty: how many rows each kind of user sees, counted by hand from the fixture.
create function pg_temp.sees(who text,progress int,parts int,staff int,members int,media int) returns void language plpgsql as $$
declare got text; want text:=progress||' '||parts||' '||staff||' '||members||' '||media; begin
 select string_agg(cardinality(s.new_ids)::text,' ' order by array_position(array['lesson_progress','lesson_segment_progress','course_staff','organization_memberships','media_assets'],s.tbl))
  into got from pg_temp.sp_seen s where s.caller=who;
 perform pg_temp.ok(got=want,who||' sees progress, part progress, course staff, memberships, files: want '||want||', got '||coalesce(got,'nothing')); end$$;
-- R has 13 enrollments with progress (10 in C1a, 1 in C1b, 1 in C2a, 1 in C3a), 10 course staff rows (9 on C1, 1 on C2), 16 memberships and
-- 51 files (16 for each of three courses, 3 loose). X has 2 enrollments, 1 course staff row, 3 memberships and 17 files.
select pg_temp.sees('owner',13,13,10,16,51);
select pg_temp.sees('admin',13,13,10,16,51);
select pg_temp.sees('teacher',0,0,0,1,1);            -- a bare member: the own membership and the own upload
select pg_temp.sees('asst_norun',0,0,0,1,0);
select pg_temp.sees('asst_run',11,11,9,1,10);        -- assistant of C1a and C3a: their students, C1's staff (C3 has none), the 5 published files of each course
select pg_temp.sees('run_instr',10,10,9,1,5);
select pg_temp.sees('cs_owner',11,11,9,1,16);        -- course owner of C1: both runs, every file of the course
select pg_temp.sees('cs_instructor',11,11,9,1,16);
select pg_temp.sees('cs_editor',0,0,10,1,32);        -- edits C1 and C2, supports no run
select pg_temp.sees('cs_assistant',0,0,9,1,16);
select pg_temp.sees('ta_nomember',0,0,0,0,1);        -- no membership left: only the own upload
select pg_temp.sees('st_active',1,1,9,0,5);          -- own progress, the course's staff, the published files
select pg_temp.sees('st_two',2,2,10,0,10);           -- enrolled in two spaces
select pg_temp.sees('staff_student',1,1,9,1,16);
select pg_temp.sees('st_other',1,1,1,0,5);           -- a student of another space: nothing of R
select pg_temp.sees('st_expired',1,1,0,0,0);         -- an ended enrollment keeps the own progress only
select pg_temp.sees('st_suspended',1,1,0,0,0);
select pg_temp.sees('st_cancelled',1,1,0,0,0);
select pg_temp.sees('st_future',1,1,0,0,0);
select pg_temp.sees('st_invited',1,1,0,0,0);
select pg_temp.sees('st_completed',1,1,0,0,0);
select pg_temp.sees('st_archived_run',1,1,0,0,0);
select pg_temp.sees('st_draft_course',2,2,0,0,0);
select pg_temp.sees('nospace',0,0,0,0,0);            -- an outsider
select pg_temp.sees('padmin',0,0,0,0,0);
select pg_temp.sees('mem_suspended',0,0,0,1,0);      -- an admin whose membership is suspended: only that membership
select pg_temp.sees('mem_invited',0,0,0,1,0);
select pg_temp.sees('s2_teacher',0,0,0,1,16);        -- owner of a suspended space: the own membership and the own uploads
select pg_temp.sees('s2_student',1,1,0,0,0);
select pg_temp.sees('xowner',2,2,1,3,17);
select pg_temp.sees('xteacher',2,2,1,1,17);          -- the course's 16 files and the own upload
select pg_temp.sees('dual',2,2,1,4,17);              -- admin of X, bare assistant of R: X's 3 memberships and the own one in R, nothing else of R
select pg_temp.sees('prof_suspended',0,0,0,0,0);
select pg_temp.sees('revoked',0,0,0,0,0);
select pg_temp.sees('unmapped',0,0,0,0,0);
select pg_temp.sees('none',0,0,0,0,0);

-- Anonymous: no table grant before or after.
set local role anon;
do $$ declare t text; caught text; begin
 foreach t in array array['lesson_progress','lesson_segment_progress','course_staff','organization_memberships','media_assets'] loop
  caught:=null; begin execute format('select 1 from public.%I limit 1',t); exception when others then caught:=sqlstate; end;
  if caught is distinct from '42501' then raise exception 'FAILED anonymous read of % gave %',t,caught; end if;
 end loop;
end $$;
reset role;
select pg_temp.ok(true,'anonymous reads none of the five tables (42501)');

-- ===== 3. The course set equals its old helpers =====
select pg_temp.ok((select count(*)=36 from sp_sets) and not exists(select 1 from sp_sets where new_set is distinct from old_set),
 'caller_course_access() equals can_view_course, staff flag included, for every caller: '||coalesce((select string_agg(caller,', ') from sp_sets where new_set is distinct from old_set),'no difference'));
select pg_temp.in_time('section 3');

-- ===== 4. The caller and the clock are read per statement =====
-- An enrollment that ends inside the transaction: is_enrolled (clock_timestamp(), A0-14) says no from then on, and so does the new set.
update public.enrollments set expires_at=clock_timestamp()+interval '2 seconds' where offering_id=pg_temp.k('C1a') and user_id=pg_temp.u('st_active');
select pg_temp.as_('st_active');
set local role authenticated;
select pg_temp.ok((select count(*)=9 from public.course_staff) and (select count(*)=5 from public.media_assets),'a student reads the course''s staff and files until the enrollment ends');
select pg_sleep(2.2);
select pg_temp.ok((select count(*)=0 from public.course_staff) and (select count(*)=0 from public.media_assets) and not private.can_view_course(pg_temp.k('C1'))
 and (select count(*)=1 from public.lesson_progress),'after it ends, in the same transaction: neither (as can_view_course says), and still the own progress');
select pg_temp.as_('owner');
select pg_temp.ok((select count(*)=16 from public.organization_memberships) and (select count(*)=51 from public.media_assets),'the owner, next in the same transaction, gets the owner''s rows');
-- Settings a client might hope to use: none is read.
select pg_temp.as_('st_two');
select set_config('request.jwt.claim.sub','scope-policies-owner',true),set_config('lms.caller',pg_temp.u('owner')::text,true),set_config('app.current_user_id',pg_temp.u('owner')::text,true);
select pg_temp.ok((select count(*)=0 from public.organization_memberships) and (select count(*)=2 from public.lesson_progress),'forged caller settings change nothing');
reset role;
update public.organization_memberships set status='suspended' where user_id=pg_temp.u('admin');
select pg_temp.as_('admin');
set local role authenticated;
select pg_temp.ok((select count(*)=1 from public.organization_memberships) and (select count(*)=0 from public.lesson_progress) and (select count(*)=0 from public.lesson_segment_progress)
 and (select count(*)=0 from public.course_staff) and (select count(*)=0 from public.media_assets),'an admin whose membership is suspended keeps only that membership, at the next statement');
reset role;
update private.external_identities set tokens_valid_after=now()+interval '1 hour' where profile_id=pg_temp.u('owner');
select pg_temp.as_('owner');
set local role authenticated;
select pg_temp.ok((select count(*)=0 from public.organization_memberships) and (select count(*)=0 from public.lesson_progress) and (select count(*)=0 from public.lesson_segment_progress)
 and (select count(*)=0 from public.course_staff) and (select count(*)=0 from public.media_assets),'a revoked token reads nothing at the next statement');
reset role;

-- ===== 5. The plan: every set once per statement =====
create function pg_temp.plan(q text) returns text language plpgsql as $$declare line text; result text:=''; begin
 for line in execute 'explain (costs off) '||q loop result:=result||line||E'\n'; end loop; return result; end$$;
select pg_temp.as_('st_two');
set local role authenticated;
select pg_temp.ok((select bool_and(p ~ 'hashed SubPlan' and p !~ 'can_support_offering|can_view_course|has_org_role|can_view_media|is_active_user') from (select pg_temp.plan(q) p from unnest(array[
 'select count(*) from public.lesson_progress','select count(*) from public.lesson_segment_progress','select count(*) from public.course_staff',
 'select count(*) from public.organization_memberships','select count(*) from public.media_assets']) q) x),'each of the five policies checks hashed sets, with no per-row helper');
reset role;

select jsonb_build_object('passed',(select count(*) from sp_results),'seconds',round(extract(epoch from clock_timestamp()-current_setting('sp.start')::timestamptz),1))
 ||(select jsonb_object_agg(name,value) from sp_notes) as my_scope_policies_tests;
rollback;
