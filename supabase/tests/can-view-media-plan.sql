-- private.can_view_media through the indexes (20261228120000_can_view_media_plan.sql): the same answers as before, and a plan that no longer runs
-- the lesson helpers over whole tables. The old function is kept here word for word (checked by its md5) as pg_temp.can_view_media_before.
--  1. structure: the function's text, settings and grants, and the old text;
--  2. the plan, by EXPLAIN: no SubPlan (hashed or per row) in the function, with the planner as it comes, without sequential scans, and without
--     index scans. The same look at can_view_lesson and can_view_segment;
--  3. the plan, by counting: copies of the function whose lesson helpers are a counter. One call asks exactly once per place that uses THIS file
--     (0 for a file nothing uses), again under the three planner settings;
--  4. the same answers: 36 callers x 24 synthetic files (every way a file can be used: item, cover, video, picture, attachment, in published and
--     draft lessons and parts, in a published, draft and archived course, a suspended and another space, in two places, in none), up to 5 files
--     that were there before, an unknown id and NULL; plus how many files each kind of user sees, counted by hand;
--  5. the callers: can_download_media and the Storage read policy, and the triggers on lesson_resources, lesson_segments and lesson_blocks.
--
-- HOW TO RUN. Apply the migration first; this file applies nothing. It needs no seed rows, makes its own synthetic people, spaces and courses,
-- and ends with ROLLBACK, so it leaves nothing behind. Plain SQL in one transaction, no psql commands. On dev, as the postgres role, with any
-- client. It passed if the last result is can_view_media_plan_tests with "passed": N. The first difference stops it with "FAILED <what>".
-- "STOPPED (too slow...)" is the time budget (85 s), not a difference. Both show the seconds of each step. Local runner: LMS_SQL_ONLY=can-view-media-plan.
--
-- HOW SECTION 4 ASKS. The first version called the real old and the real new function for every caller and file, and did not finish on dev in 85 s:
-- one can_view_lesson or can_view_segment resolves the caller dozens of times. The old and the new function call the same helpers, which depend
-- only on the caller and their argument. So now:
--  * each real helper is asked once per caller and argument, and its answer is kept (pg_temp.known);
--  * for every caller and file, the old text and the new text run with the helpers read from those answers, and must agree. The copies are made from
--    the functions themselves by replacing the helper names, and nothing else;
--  * the real new function is called for all 36 callers on 5 arguments (a file in two places, a draft lesson's cover, a file nothing uses, an unknown
--    id, NULL) and, through can_download_media, for 4 callers on the 22 ready files; the real old function for 6 callers on the same 5 arguments.
-- These calls run with enable_seqscan off: a planner setting changes the speed of an answer, never the answer. Two callers also ask the new function
-- with the planner as it comes. The cost of one call each way is in the result ("oneCallMs"), measured before section 4.
begin;
set local statement_timeout='10min';
set local jit=off; -- enable_seqscan=off gives some plans a huge cost, which would start the JIT compiler
select set_config('cv.start',clock_timestamp()::text,true),set_config('cv.lap',clock_timestamp()::text,true),set_config('cv.budget_seconds','85',true);
create temp table cv_notes(name text primary key,value jsonb);
create temp table cv_seconds(n int generated always as identity,step text primary key,s numeric not null);
create temp table cv_results(name text primary key);
-- Adds the time since the last call to a step, and stops with a readable message before a client's own limit does.
create function pg_temp.lap(p_step text) returns void language plpgsql as $$declare t timestamptz:=clock_timestamp(); total numeric; begin
 insert into pg_temp.cv_seconds as x(step,s) values(p_step,extract(epoch from t-current_setting('cv.lap')::timestamptz)) on conflict(step) do update set s=x.s+excluded.s;
 perform set_config('cv.lap',t::text,true);
 insert into pg_temp.cv_notes select 'secondsByStep',jsonb_object_agg(x.step,round(x.s,1)) from pg_temp.cv_seconds x on conflict(name) do update set value=excluded.value;
 total:=extract(epoch from t-current_setting('cv.start')::timestamptz);
 if total>current_setting('cv.budget_seconds')::numeric then
  raise exception 'STOPPED (too slow, not a difference) after % s at %, caller %; %',round(total,1),p_step,coalesce(current_setting('cv.caller',true),'-'),(select jsonb_object_agg(name,value) from pg_temp.cv_notes); end if; end$$;
create function pg_temp.ok(v boolean,label text) returns void language plpgsql as $$begin if v is distinct from true then raise exception 'FAILED %',label; end if; insert into pg_temp.cv_results values(label) on conflict do nothing; end$$;
-- The planner as it comes, without sequential scans, or without index scans.
create function pg_temp.planner(mode text) returns void language sql as $$
 select set_config('enable_seqscan',case when mode='no seqscan' then 'off' else 'on' end,true),set_config('enable_indexscan',case when mode='no index' then 'off' else 'on' end,true),
  set_config('enable_bitmapscan',case when mode='no index' then 'off' else 'on' end,true),set_config('enable_indexonlyscan',case when mode='no index' then 'off' else 'on' end,true)$$;

-- ===== 1. Structure =====
create function pg_temp.can_view_media_before(asset_id uuid) returns boolean language sql stable security definer set search_path to '' as $function$
 select exists(select 1 from public.media_assets a where a.id=$1 and
 (a.uploaded_by=(select private.current_app_user_id()) and private.is_active_user() or private.has_org_role(a.organization_id,array['owner','admin'])
 or exists(select 1 from public.lesson_blocks b where b.media_asset_id=a.id and private.can_view_lesson(b.lesson_id))
 or exists(select 1 from public.lesson_segments s where (s.video_asset_id=a.id or s.thumbnail_asset_id=a.id) and private.can_view_segment(s.id))
 or exists(select 1 from public.lessons l where l.cover_asset_id=a.id and private.can_view_lesson(l.id))
 or exists(select 1 from public.lesson_resources r where r.media_asset_id=a.id and private.can_view_segment(r.segment_id))))
$function$;
create function pg_temp.md5of(f regprocedure) returns text language sql as $$
 select md5(regexp_replace(replace(pg_get_functiondef(f),chr(13),''),'FUNCTION \S+\.can_view_media(_before)?\(','FUNCTION private.can_view_media('))$$;
select pg_temp.ok(pg_temp.md5of('private.can_view_media(uuid)'::regprocedure)<>'208dab0fa9572cf572d54ce3124e0f27','the migration 20261228120000_can_view_media_plan.sql is applied (apply it first)');
select pg_temp.ok(pg_temp.md5of('private.can_view_media(uuid)'::regprocedure)='1b91b348d3aec0ef6c89314701b571dc','can_view_media is the function of the migration');
select pg_temp.ok(pg_temp.md5of('pg_temp.can_view_media_before(uuid)'::regprocedure)='208dab0fa9572cf572d54ce3124e0f27','the old function kept here is exactly the one of 20261226120000_cleanup.sql');
select pg_temp.ok((select p.prosecdef and p.provolatile='s' and p.proconfig=array['search_path=""'] from pg_proc p where p.oid='private.can_view_media(uuid)'::regprocedure),
 'it is still stable security definer with an empty search_path');
select pg_temp.ok(has_function_privilege('authenticated','private.can_view_media(uuid)','execute') and not has_function_privilege('anon','private.can_view_media(uuid)','execute'),
 'authenticated may execute it, anonymous may not');

select pg_temp.lap('1 structure');

-- Files that were there before the test: at most 5. n keeps the order; places is filled after the fixture.
create temp table cv_files(n int generated always as identity primary key, label text, id uuid, mine boolean not null, places int);
insert into cv_files(label,id,mine) select 'existing',m.id,false from (select id from public.media_assets order by id limit 5) m;
insert into cv_notes select 'existingAsked',to_jsonb((select count(*) from cv_files)||'/'||(select count(*) from public.media_assets));

-- ===== Fixture (the people, spaces, courses and files of my-scope-policies.sql, without progress) =====
create function pg_temp.u(label text) returns uuid language sql immutable as $$select md5('media-plan:person:'||label)::uuid$$;
create function pg_temp.k(label text) returns uuid language sql immutable as $$select md5('media-plan:key:'||label)::uuid$$;
-- The token a Firebase user of the fixture presents ('none' = no token at all, 'unmapped' = a valid token nobody owns).
create function pg_temp.claims(label text) returns text language sql stable as $$
 select case when label='none' then '' else jsonb_build_object('iss','https://securetoken.google.com/diagonproduction','aud','diagonproduction','role','authenticated','email_verified',true,
  'sub','media-plan-'||label,'auth_time',floor(extract(epoch from now()))::bigint)::text end$$;
create function pg_temp.as_(label text) returns void language sql as $$select set_config('request.jwt.claims',pg_temp.claims(label),true)$$;

create temp table cv_callers(label text primary key);
insert into cv_callers select unnest(array['owner','admin','teacher','asst_run','asst_norun','run_instr','cs_owner','cs_instructor','cs_editor','cs_assistant','ta_nomember',
 'st_active','st_suspended','st_cancelled','st_expired','st_future','st_invited','st_completed','st_archived_run','st_draft_course','st_other','st_two','staff_student',
 'nospace','padmin','prof_suspended','mem_suspended','mem_invited','s2_teacher','s2_student','revoked','xowner','xteacher','dual','unmapped','none']);
select pg_temp.as_('none');
insert into public.profiles(id,display_name,status) select pg_temp.u(label),'Media plan '||label,case when label='prof_suspended' then 'suspended' else 'active' end
 from cv_callers where label not in ('unmapped','none');
insert into private.external_identities(profile_id,provider,issuer,subject,verified_at)
 select pg_temp.u(label),'firebase','https://securetoken.google.com/diagonproduction','media-plan-'||label,now() from cv_callers where label not in ('unmapped','none');
update private.external_identities set tokens_valid_after=now()+interval '1 day' where profile_id=pg_temp.u('revoked');
insert into private.platform_admins(user_id,note) values(pg_temp.u('padmin'),'media-plan synthetic admin');

-- R: the main space. R2: suspended below. X: another active space. 'dual' administers X and is a bare assistant in R.
insert into public.organizations(id,name,slug,status) values(pg_temp.k('R'),'Media plan space','media-plan-r','active'),
 (pg_temp.k('R2'),'Media plan suspended space','media-plan-r2','active'),(pg_temp.k('X'),'Media plan other space','media-plan-x','active');
insert into public.organization_memberships(organization_id,user_id,role,status,joined_at)
 select pg_temp.k(o),pg_temp.u(l),r,'active',now() from (values('R','owner','owner'),('R','admin','admin'),('R','teacher','teacher'),('R','asst_run','assistant'),
  ('R','asst_norun','assistant'),('R','run_instr','teacher'),('R','cs_owner','teacher'),('R','cs_instructor','teacher'),('R','cs_editor','assistant'),('R','cs_assistant','assistant'),
  ('R','prof_suspended','teacher'),('R','mem_suspended','admin'),('R','mem_invited','teacher'),('R','staff_student','assistant'),('R','revoked','owner'),('R','ta_nomember','teacher'),
  ('R','dual','assistant'),('R2','s2_teacher','owner'),('X','xowner','owner'),('X','xteacher','teacher'),('X','dual','admin')) v(o,l,r);

insert into public.courses(id,organization_id,title,slug,status) values
 (pg_temp.k('C1'),pg_temp.k('R'),'Published course','media-plan-c1','published'),(pg_temp.k('C2'),pg_temp.k('R'),'Draft course','media-plan-c2','draft'),
 (pg_temp.k('C3'),pg_temp.k('R'),'Archived course','media-plan-c3','published'),(pg_temp.k('S1'),pg_temp.k('R2'),'Course of the suspended space','media-plan-s1','published'),
 (pg_temp.k('X1'),pg_temp.k('X'),'Course of the other space','media-plan-x1','published');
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
-- One file used in two places: an item of the draft course C2 and an attachment of a published part of C1. And files nothing uses: their
-- uploader sees them (also without a membership), and the space's owner and admin.
do $$ begin
 perform pg_temp.file('two-places',pg_temp.k('R'),pg_temp.u('owner'),'pdf','application/pdf');
 insert into public.lesson_blocks(lesson_id,block_type,position,content,media_asset_id) values(pg_temp.k('C2-l0'),'pdf',2,'{}',pg_temp.k('two-places'));
 insert into public.lesson_resources(segment_id,name,media_asset_id) values(pg_temp.k('C1-l0-p0'),'In two places',pg_temp.k('two-places'));
 perform pg_temp.file('loose-teacher',pg_temp.k('R'),pg_temp.u('teacher'),'image','image/png','pending');
 perform pg_temp.file('loose-nomember',pg_temp.k('R'),pg_temp.u('ta_nomember'),'pdf','application/pdf','archived');
 perform pg_temp.file('loose-profsusp',pg_temp.k('R'),pg_temp.u('prof_suspended'),'pdf','application/pdf');
 perform pg_temp.file('loose-other',pg_temp.k('X'),pg_temp.u('xteacher'),'pdf','application/pdf');
end $$;
-- What changes later in real life: a suspended and an invited membership, a removed one, an archived course, a suspended space.
update public.organization_memberships set status='suspended' where user_id=pg_temp.u('mem_suspended');
update public.organization_memberships set status='invited' where user_id=pg_temp.u('mem_invited');
delete from public.organization_memberships where user_id=pg_temp.u('ta_nomember');
update public.courses set status='archived' where id=pg_temp.k('C3');
update public.organizations set status='suspended' where id=pg_temp.k('R2');

-- The 24 files asked about, an id nobody has, and NULL. l0 is the published lesson, l1 the draft one; p0 the published part, p1 the draft one.
insert into cv_files(label,id,mine) select x,pg_temp.k(x),true from unnest(array[
 'C1-l0-cover','C1-l0-item','C1-l0-p0-video','C1-l0-p0-thumb','C1-l0-p0-notes','C1-l0-p1-video','C1-l0-p1-notes','C1-l1-cover','C1-l1-item','C1-l1-p0-video',
 'C2-l0-item','C2-l0-p0-notes','C3-l0-item','C3-l0-p0-notes','S1-l0-item','S1-l0-p0-notes','X1-l0-item','X1-l0-p0-notes','X1-l1-item',
 'two-places','loose-teacher','loose-nomember','loose-profsusp','loose-other']) x;
insert into cv_files(label,id,mine) values('unknown id',pg_temp.k('nobody has this one'),false),('null',null,false);
update cv_files f set places=(select count(*) from public.lesson_blocks b where b.media_asset_id=f.id)+(select count(*) from public.lesson_segments s where s.video_asset_id=f.id or s.thumbnail_asset_id=f.id)
 +(select count(*) from public.lessons l where l.cover_asset_id=f.id)+(select count(*) from public.lesson_resources r where r.media_asset_id=f.id);
select pg_temp.ok((select count(*)=24 from cv_files f join public.media_assets m on m.id=f.id where f.mine),'the 24 synthetic files exist');
select pg_temp.ok((select string_agg(distinct places::text,',' order by places::text)='0,1,2' from cv_files where mine),'they are used in no place, in one and in two');
select pg_temp.lap('the fixture');

-- ===== 2. The plan, by EXPLAIN =====
create function pg_temp.plan(q text) returns text language plpgsql as $$declare line text; result text:=''; begin
 for line in execute 'explain (costs off) '||q loop result:=result||line||E'\n'; end loop; return result; end$$;
-- The body of a function with an id in place of its parameter ($1 or a name).
create function pg_temp.body(f regprocedure,param text,id uuid) returns text language sql stable as $$select replace(p.prosrc,param,quote_literal(id)||'::uuid') from pg_proc p where p.oid=f$$;
select pg_temp.as_('nospace');
do $$ declare mode text; p text; f uuid:=pg_temp.k('C1-l0-item'); begin
 foreach mode in array array['default','no seqscan','no index'] loop
  perform pg_temp.planner(mode);
  p:=pg_temp.plan(pg_temp.body('private.can_view_media(uuid)','$1',f));
  perform pg_temp.ok(p !~ 'SubPlan' and p ~ 'can_view_lesson' and p ~ 'can_view_segment' and regexp_count(p,'\mInitPlan \d+\s*(\(returns [^)]*\))?\n')>=5,'can_view_media has one-time InitPlans and no SubPlan, planner: '||mode);
  perform pg_temp.ok(pg_temp.plan(pg_temp.body('private.can_view_lesson(uuid)','$1',pg_temp.k('C1-l0'))) !~ 'SubPlan','can_view_lesson has no SubPlan, planner: '||mode);
  perform pg_temp.ok(pg_temp.plan(pg_temp.body('private.can_view_segment(uuid)','p_id',pg_temp.k('C1-l0-p0'))) !~ 'SubPlan','can_view_segment has no SubPlan, planner: '||mode);
 end loop;
 perform pg_temp.planner('default');
 insert into pg_temp.cv_notes values('hashedSubplansByDefault',jsonb_build_object('old',regexp_count(pg_temp.plan(pg_temp.body('pg_temp.can_view_media_before(uuid)','$1',f)),'hashed SubPlan'),
  'new',regexp_count(pg_temp.plan(pg_temp.body('private.can_view_media(uuid)','$1',f)),'hashed SubPlan')));
end $$;

select pg_temp.lap('2 explain');

-- ===== 3. The plan, by counting the helper calls of one call =====
-- A helper that counts, and answers what it is told. Same declared cost as the real ones, so the planner decides the same way.
create function pg_temp.asked(answer boolean,id uuid) returns boolean language plpgsql stable as $$begin perform set_config('cv.asked',(current_setting('cv.asked')::int+1)::text,true); return answer; end$$;
create function pg_temp.asked(answer boolean,id uuid,roles text[]) returns boolean language plpgsql stable as $$begin perform set_config('cv.asked',(current_setting('cv.asked')::int+1)::text,true); return answer; end$$;
select pg_temp.ok((select count(*)=5 and count(distinct procost)=1 from pg_proc where oid in ('private.can_view_lesson(uuid)'::regprocedure,'private.can_view_segment(uuid)'::regprocedure,
 'private.can_edit_course(uuid)'::regprocedure,'private.can_view_course(uuid)'::regprocedure,'pg_temp.asked(boolean,uuid)'::regprocedure)),'the counter has the cost of the real helpers');
do $$ declare d text:=' returns boolean language sql stable security definer set search_path='''' as '; f text; begin
 foreach f in array array['private.can_view_media','pg_temp.can_view_media_before'] loop
  execute 'create function pg_temp.counted_'||case f when 'private.can_view_media' then 'new' else 'old' end||'(asset_id uuid)'||d
   ||quote_literal((select regexp_replace(prosrc,'private\.can_view_(lesson|segment)\(','pg_temp.asked(false,','g') from pg_proc where oid=(f||'(uuid)')::regprocedure));
 end loop;
 -- can_view_lesson and can_view_segment, where only the last helper says yes.
 execute 'create function pg_temp.counted_lesson(lesson_id uuid)'||d||quote_literal((select replace(regexp_replace(prosrc,'private\.(can_edit_course|is_course_staff)\(','pg_temp.asked(false,','g'),
  'private.can_view_course(','pg_temp.asked(true,') from pg_proc where oid='private.can_view_lesson(uuid)'::regprocedure));
 execute 'create function pg_temp.counted_segment(p_id uuid)'||d||quote_literal((select replace(regexp_replace(prosrc,'private\.(can_edit_course|is_course_staff)\(','pg_temp.asked(false,','g'),
  'private.can_view_lesson(','pg_temp.asked(true,') from pg_proc where oid='private.can_view_segment(uuid)'::regprocedure));
 execute 'create function pg_temp.counted_manage(offering_id uuid)'||d||quote_literal((select regexp_replace(prosrc,'private\.(has_org_role|is_org_member)\(','pg_temp.asked(false,','g')
  from pg_proc where oid='private.can_manage_offering(uuid)'::regprocedure));
end $$;
select pg_temp.ok((select bool_and(prosrc !~ 'private\.can_view_(lesson|segment)' and regexp_count(prosrc,'pg_temp\.asked\(')=4) from pg_proc
 where oid in ('pg_temp.counted_new(uuid)'::regprocedure,'pg_temp.counted_old(uuid)'::regprocedure)),'the counted copies replace the four helper calls and nothing else');
create function pg_temp.calls(f text,id uuid) returns int language plpgsql as $$declare answer boolean; begin
 perform set_config('cv.asked','0',true); execute 'select pg_temp.'||f||'($1)' into answer using id; return current_setting('cv.asked')::int; end$$;
-- 'nospace' has no right to any file, and the counter says no, so every branch is tried to its end: the most work one call can do.
do $$ declare mode text; wrong text; begin
 foreach mode in array array['default','no seqscan','no index'] loop
  perform pg_temp.planner(mode);
  select string_agg(x.label||' '||x.got||' instead of '||x.places,', ') into wrong from (select f.label,f.places,pg_temp.calls('counted_new',f.id) got from pg_temp.cv_files f where f.mine or f.label in ('unknown id','null')) x
   where x.got<>x.places;
  perform pg_temp.ok(wrong is null,'one call asks a lesson helper once per place that uses the file, planner: '||mode||coalesce(': '||wrong,''));
 end loop;
 perform pg_temp.planner('default');
 insert into pg_temp.cv_notes values('helperCallsForAFileNothingUses',jsonb_build_object('old',pg_temp.calls('counted_old',pg_temp.k('loose-other')),'new',pg_temp.calls('counted_new',pg_temp.k('loose-other')))),
  -- Not a check: 3 is the least possible for each.
  ('helperCallsOfOneCall',jsonb_build_object('can_view_lesson',pg_temp.calls('counted_lesson',pg_temp.k('C1-l0')),'can_view_segment',pg_temp.calls('counted_segment',pg_temp.k('C1-l0-p0')),
   'chaptersInDatabase',(select count(*) from public.course_modules)));
 -- Not a check: how often can_manage_offering asks about a membership for ONE run. 2 is the least possible; about 2 per course means that its
 -- condition was applied to the whole courses table.
 insert into pg_temp.cv_notes select 'membershipQuestionsOfOneCanManageOffering',jsonb_build_object('plannerAsItComes',pg_temp.calls('counted_manage',pg_temp.k('C1a')),'coursesInDatabase',(select count(*) from public.courses));
 perform pg_temp.planner('no seqscan');
 update pg_temp.cv_notes set value=value||jsonb_build_object('withoutSeqscan',pg_temp.calls('counted_manage',pg_temp.k('C1a'))) where name='membershipQuestionsOfOneCanManageOffering';
 perform pg_temp.planner('default');
end $$;
select pg_temp.lap('3 counting');

-- Not a check: what one real call costs, in ms (the second of two). 'nospace' sees nothing, so every branch runs to its end.
create function pg_temp.ms(f text,id uuid) returns numeric language plpgsql as $$declare t0 timestamptz; r boolean; begin
 execute 'select '||f||'($1)' into r using id; t0:=clock_timestamp(); execute 'select '||f||'($1)' into r using id; return round(extract(epoch from clock_timestamp()-t0)*1000,1); end$$;
do $$ declare loose uuid:=pg_temp.k('loose-other'); video uuid:=pg_temp.k('C1-l0-p0-video'); asis jsonb; noseq jsonb; begin
 asis:=jsonb_build_object('newVideo',pg_temp.ms('private.can_view_media',video),'newLoose',pg_temp.ms('private.can_view_media',loose),'oldLoose',pg_temp.ms('pg_temp.can_view_media_before',loose),
  'can_view_segment',pg_temp.ms('private.can_view_segment',pg_temp.k('C1-l0-p0')),'can_view_lesson',pg_temp.ms('private.can_view_lesson',pg_temp.k('C1-l0')),
  'can_view_course',pg_temp.ms('private.can_view_course',pg_temp.k('C1')),'can_manage_offering',pg_temp.ms('private.can_manage_offering',pg_temp.k('C1a')),'is_org_member',pg_temp.ms('private.is_org_member',pg_temp.k('R')));
 perform pg_temp.planner('no seqscan');
 noseq:=jsonb_build_object('newVideo',pg_temp.ms('private.can_view_media',video),'newLoose',pg_temp.ms('private.can_view_media',loose),'oldLoose',pg_temp.ms('pg_temp.can_view_media_before',loose),
  'can_view_segment',pg_temp.ms('private.can_view_segment',pg_temp.k('C1-l0-p0')),'can_view_lesson',pg_temp.ms('private.can_view_lesson',pg_temp.k('C1-l0')),
  'can_view_course',pg_temp.ms('private.can_view_course',pg_temp.k('C1')),'can_manage_offering',pg_temp.ms('private.can_manage_offering',pg_temp.k('C1a')),'is_org_member',pg_temp.ms('private.is_org_member',pg_temp.k('R')));
 perform pg_temp.planner('default');
 insert into pg_temp.cv_notes values('oneCallMs',jsonb_build_object('plannerAsItComes',asis,'withoutSeqscan',noseq));
end $$;
select pg_temp.lap('3 cost of one call');

-- ===== 4. The same answers, for every caller and file =====
-- What a real helper says to a caller, asked once.
create temp table cv_known(caller text, kind text, id uuid, answer boolean not null, primary key(caller,kind,id));
create function pg_temp.known(p_kind text,p_id uuid) returns boolean language plpgsql volatile as $$declare said boolean; begin
 select k.answer into said from pg_temp.cv_known k where k.caller=current_setting('cv.caller') and k.kind=p_kind and k.id=p_id;
 if not found then
  said:=case p_kind when 'lesson' then private.can_view_lesson(p_id) when 'segment' then private.can_view_segment(p_id) when 'space' then private.has_org_role(p_id,array['owner','admin']) end;
  insert into pg_temp.cv_known values(current_setting('cv.caller'),p_kind,p_id,said) on conflict do nothing;
 end if;
 return said; end$$;
create function pg_temp.known_role(org uuid,roles text[]) returns boolean language plpgsql volatile as $$begin
 if roles is distinct from array['owner','admin'] then raise exception 'FAILED unexpected roles %',roles; end if; return pg_temp.known('space',org); end$$;
create function pg_temp.known_me() returns uuid language sql stable as $$select nullif(current_setting('cv.me'),'')::uuid$$;
create function pg_temp.known_active() returns boolean language sql stable as $$select current_setting('cv.active')::boolean$$;
do $$ declare f text; begin
 foreach f in array array['private.can_view_media','pg_temp.can_view_media_before'] loop
  execute 'create function pg_temp.known_'||case f when 'private.can_view_media' then 'new' else 'old' end||'(asset_id uuid) returns boolean language sql volatile security definer set search_path='''' as '
   ||quote_literal((select replace(replace(replace(regexp_replace(prosrc,'private\.can_view_(lesson|segment)\(','pg_temp.known(''\1'',','g'),'private.has_org_role(','pg_temp.known_role('),
    'private.current_app_user_id()','pg_temp.known_me()'),'private.is_active_user()','pg_temp.known_active()') from pg_proc where oid=(f||'(uuid)')::regprocedure));
 end loop;
end $$;
select pg_temp.ok((select count(*)=2 and bool_and(prosrc !~ 'private\.' and regexp_count(prosrc,'pg_temp\.known\(''(lesson|segment)'',')=4 and regexp_count(prosrc,'pg_temp\.known_role\(')=1
 and regexp_count(prosrc,'pg_temp\.known_me\(\)')=1 and regexp_count(prosrc,'pg_temp\.known_active\(\)')=1) from pg_proc
 where oid in ('pg_temp.known_new(uuid)'::regprocedure,'pg_temp.known_old(uuid)'::regprocedure)),'both copies read every helper from the kept answers');
-- The lessons, parts and spaces the files lead to.
create temp table cv_ids as
 select 'lesson' kind,b.lesson_id id from public.lesson_blocks b where b.media_asset_id in (select id from cv_files) union select 'lesson',l.id from public.lessons l where l.cover_asset_id in (select id from cv_files)
 union select 'segment',s.id from public.lesson_segments s where s.video_asset_id in (select id from cv_files) or s.thumbnail_asset_id in (select id from cv_files)
 union select 'segment',r.segment_id from public.lesson_resources r where r.media_asset_id in (select id from cv_files)
 union select 'space',m.organization_id from public.media_assets m where m.id in (select id from cv_files);
insert into cv_notes select 'helperQuestionsPerCaller',to_jsonb(count(*)) from cv_ids;
create temp table cv_answers(caller text, n int, now_ boolean, before_ boolean, primary key(caller,n));
create temp table cv_real(caller text, n int, how text, answer boolean, primary key(caller,n,how));
do $$ declare c text; ids uuid[]:=array(select f.id from pg_temp.cv_files f order by f.n); ns int[]:=array(select f.n from pg_temp.cv_files f order by f.n); a boolean[]; b boolean[];
 few int[]:=array(select f.n from pg_temp.cv_files f where f.label in ('two-places','C1-l1-cover','loose-teacher','unknown id','null') order by f.n); few_ids uuid[]; begin
 few_ids:=array(select f.id from pg_temp.cv_files f where f.n=any(few) order by f.n);
 perform pg_temp.planner('no seqscan');
 for c in select label from pg_temp.cv_callers loop
  perform pg_temp.as_(c);
  perform set_config('cv.caller',c,true),set_config('cv.me',coalesce(private.current_app_user_id()::text,''),true),set_config('cv.active',private.is_active_user()::text,true);
  perform pg_temp.known(k.kind,k.id) from pg_temp.cv_ids k;
  perform pg_temp.lap('4 real helpers, once each');
  execute 'select array(select pg_temp.known_new(x.id) from unnest($1) with ordinality x(id,i) order by x.i)' into a using ids;
  execute 'select array(select pg_temp.known_old(x.id) from unnest($1) with ordinality x(id,i) order by x.i)' into b using ids;
  insert into pg_temp.cv_answers select c,x.n,x.a,x.b from unnest(ns,a,b) x(n,a,b);
  perform pg_temp.lap('4 old and new text compared');
  execute 'set local role authenticated';
  execute 'select array(select private.can_view_media(x.id) from unnest($1) with ordinality x(id,i) order by x.i)' into a using few_ids;
  execute 'reset role';
  insert into pg_temp.cv_real select c,x.n,'new',x.a from unnest(few,a) x(n,a);
  perform pg_temp.lap('4 real new function');
  if c in ('owner','cs_editor','st_two','xteacher','ta_nomember','nospace') then
   execute 'select array(select pg_temp.can_view_media_before(x.id) from unnest($1) with ordinality x(id,i) order by x.i)' into b using few_ids;
   insert into pg_temp.cv_real select c,x.n,'old',x.a from unnest(few,b) x(n,a);
   perform pg_temp.lap('4 real old function');
  end if;
  if c in ('st_two','nospace') then
   perform pg_temp.planner('default');
   execute 'set local role authenticated';
   execute 'select array(select private.can_view_media(x.id) from unnest($1) with ordinality x(id,i) order by x.i)' into a using few_ids;
   execute 'reset role';
   insert into pg_temp.cv_real select c,x.n,'new, planner as it comes',x.a from unnest(few,a) x(n,a);
   perform pg_temp.planner('no seqscan');
   perform pg_temp.lap('4 real new function, planner as it comes');
  end if;
 end loop;
 perform pg_temp.planner('default');
end $$;
select pg_temp.ok((select count(*)=36*(select count(*) from cv_files) and count(distinct caller)=36 from cv_answers),'every caller was asked about every file');
select pg_temp.ok((select count(*)=36*(select count(*) from cv_ids) from cv_known),'every helper was asked exactly once per caller and argument, and about nothing else');
select pg_temp.ok(not exists(select 1 from cv_answers where now_ is null or before_ is null or now_<>before_),'every caller gets the old answer for every file: '
 ||coalesce((select string_agg(a.caller||'/'||f.label,', ') from cv_answers a join cv_files f using(n) where a.now_ is distinct from a.before_),'no difference'));
select pg_temp.ok((select count(*) from cv_real where how='new')=36*5 and (select count(*) from cv_real where how='old')=6*5 and (select count(*) from cv_real where how like 'new,%')=2*5,'220 real calls were compared');
select pg_temp.ok(not exists(select 1 from cv_real r join cv_answers a using(caller,n) where r.answer is distinct from a.before_),'the real functions give the same answers: '
 ||coalesce((select string_agg(r.caller||'/'||f.label||' ('||r.how||')',', ') from cv_real r join cv_answers a using(caller,n) join cv_files f using(n) where r.answer is distinct from a.before_),'no difference'));
select pg_temp.ok(not exists(select 1 from cv_answers a join cv_files f using(n) where f.label in ('unknown id','null') and a.now_),'nobody sees an unknown id or NULL');
-- Not no-against-no: the number of the 24 files each kind of user sees, counted by hand from the fixture.
create function pg_temp.sees(who text,want int) returns void language plpgsql as $$declare got int; begin
 select count(*) into got from pg_temp.cv_answers a join pg_temp.cv_files f using(n) where a.caller=who and f.mine and a.now_;
 perform pg_temp.ok(got=want,who||' sees '||want||' of the 24 files, got '||got); end$$;
select pg_temp.sees('owner',18);            -- every file of R: 10 of C1, 2 of C2, 2 of C3, the one in two places, 3 loose
select pg_temp.sees('admin',18);
select pg_temp.sees('teacher',1);           -- a bare member: the own upload
select pg_temp.sees('asst_norun',0);
select pg_temp.sees('asst_run',8);          -- assistant of runs of C1 and C3: the published files of both (5 + 2) and the one in two places
select pg_temp.sees('run_instr',6);
select pg_temp.sees('cs_owner',11);         -- course staff of C1: its 10 files, drafts too, and the one in two places
select pg_temp.sees('cs_instructor',11);
select pg_temp.sees('cs_assistant',11);
select pg_temp.sees('cs_editor',13);        -- edits C1 and C2
select pg_temp.sees('ta_nomember',1);       -- no membership left: only the own upload
select pg_temp.sees('st_active',6);         -- the published files of C1, and the one in two places through C1
select pg_temp.sees('st_two',8);            -- enrolled in two spaces
select pg_temp.sees('staff_student',11);
select pg_temp.sees('st_other',2);
select pg_temp.sees('s2_teacher',2);        -- owner of a suspended space: the own uploads
select pg_temp.sees('xowner',4);
select pg_temp.sees('xteacher',4);
select pg_temp.sees('dual',4);              -- admin of X, bare assistant of R
select pg_temp.ok((select count(*)=17 and bool_and(seen=0) from (select a.caller,count(*) filter(where a.now_) seen from cv_answers a join cv_files f using(n) where f.mine and a.caller in
 ('asst_norun','st_suspended','st_cancelled','st_expired','st_future','st_invited','st_completed','st_archived_run','st_draft_course','nospace','padmin','prof_suspended','mem_suspended',
  'mem_invited','s2_student','revoked','unmapped') group by a.caller) x),'17 callers without a right see none of them');
select pg_temp.sees('none',0);
-- The answer follows the enrollment at the next statement, as before.
update public.enrollments set expires_at=now()-interval '1 second' where offering_id=pg_temp.k('C1a') and user_id=pg_temp.u('st_active');
select pg_temp.as_('st_active');
select pg_temp.ok(not private.can_view_media(pg_temp.k('C1-l0-cover')),'a student whose enrollment has just ended no longer sees the cover');
select pg_temp.lap('4 the rest');

-- ===== 5. The callers =====
-- can_download_media (Storage reads): a ready file the caller may view, by the old answers of section 4.
do $$ declare c text; wrong text; begin
 perform pg_temp.planner('no seqscan');
 foreach c in array array['teacher','cs_editor','st_two','xowner'] loop
  perform pg_temp.as_(c);
  select string_agg(f.label,', ') into wrong from pg_temp.cv_files f join public.media_assets m on m.id=f.id join pg_temp.cv_answers a on a.n=f.n and a.caller=c
   where f.mine and private.can_download_media(m.bucket,m.object_path) is distinct from (m.status='ready' and a.before_);
  perform pg_temp.ok(wrong is null,'can_download_media gives '||c||' the ready files of the old rule'||coalesce(': '||wrong,''));
 end loop;
 perform pg_temp.planner('default');
end $$;
select pg_temp.lap('5 can_download_media');
select pg_temp.ok((select count(*)=1 and bool_and(qual ~ 'lms-course-media' and qual ~ 'private\.can_download_media\(bucket_id, name\)') from pg_policies
 where schemaname='storage' and tablename='objects' and policyname='lms_objects_select' and cmd='SELECT'),'the Storage read policy still asks can_download_media');
-- The triggers. cs_editor edits C1 and C2, so may put a C2 file in C1; cs_instructor works on C1 only. Every accepted write is undone at once.
create function pg_temp.tries(who text,q text) returns text language plpgsql as $$begin
 perform pg_temp.as_(who);
 begin execute q; raise exception 'undo' using errcode='ZZ001';
 exception when sqlstate 'ZZ001' then return 'accepted'; when others then return sqlstate||' '||sqlerrm; end; end$$;
create temp table cv_writes(name text primary key,file text,q text);
insert into cv_writes values
 ('attachment','C2-l0-p0-notes',format('insert into public.lesson_resources(segment_id,name,media_asset_id) values(%L,%L,%L)',pg_temp.k('C1-l0-p0'),'From C2',pg_temp.k('C2-l0-p0-notes'))),
 ('video of a part','C2-l0-p0-video',format('update public.lesson_segments set video_asset_id=%L where id=%L',pg_temp.k('C2-l0-p0-video'),pg_temp.k('C1-l0-p1'))),
 ('item','C2-l0-item',format('insert into public.lesson_blocks(lesson_id,block_type,position,content,media_asset_id) values(%L,%L,9,%L,%L)',pg_temp.k('C1-l0'),'pdf','{}',pg_temp.k('C2-l0-item')));
do $$ declare w record; who text; got text; old_rule boolean; begin
 for w in select * from pg_temp.cv_writes loop
  foreach who in array array['cs_editor','cs_instructor'] loop
   perform pg_temp.planner('no seqscan'); got:=pg_temp.tries(who,w.q); execute 'select pg_temp.can_view_media_before($1)' into old_rule using pg_temp.k(w.file); perform pg_temp.planner('default');
   perform pg_temp.ok(old_rule=(who='cs_editor') and got=case when old_rule then 'accepted' else '23514 Invalid lesson media' end,'a C2 file as '||w.name||' in C1, by '||who||': as the old rule says, got '||got);
  end loop;
 end loop;
end $$;

select pg_temp.lap('5 triggers');

select jsonb_build_object('passed',(select count(*) from cv_results),'seconds',round(extract(epoch from clock_timestamp()-current_setting('cv.start')::timestamptz),1))
 ||(select jsonb_object_agg(name,value) from cv_notes) as can_view_media_plan_tests;
rollback;
