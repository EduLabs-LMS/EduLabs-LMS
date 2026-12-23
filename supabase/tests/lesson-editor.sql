-- Disposable local PostgreSQL only. Synthetic verified-gateway claims exercise database authorization, not token signatures. Every change rolls back; no real account exists.
-- Covers migration 20261212120000_lesson_editor.sql: delete_segment in edit_learning_content (a teacher deletes a part), who may, the version and archived checks,
-- every blocker with its reason, the attachments going with the part, the existing cleanup of an upload no longer referenced, and that every other action of the
-- function still behaves as before. EVERY identity is a Firebase identity (a non-UUID subject, created by onboard_firebase_profile). updated_at is the transaction's
-- time, so inside this one transaction a stale request sends an old stamp.
begin;
create temp table le_results(name text primary key);
create temp table le_users(label text primary key,id uuid not null);
grant select,insert on le_results,le_users to authenticated,anon;
select set_config('le.run',gen_random_uuid()::text,true);
select set_config('le.'||k,gen_random_uuid()::text,true) from unnest(array['org_a','org_b','course','course_b','arch','off','ch','ch_b','ch_arch','lesson','lesson_b','l_arch',
 'p_empty','p_file','p_progress','p_homework','p_work','p_b','p_arch','pdf','pdf2','video','hw','hw2','hw3']) k;
create function pg_temp.ok(v boolean,label text) returns void language plpgsql set search_path='' as $$begin
 if v is distinct from true then raise exception 'FAILED %',label; end if; insert into pg_temp.le_results values(label);end$$;
create function pg_temp.denied(statement text,code text,label text) returns void language plpgsql set search_path='' as $$declare caught text;begin
 begin execute statement; exception when others then get stacked diagnostics caught=returned_sqlstate; end;
 if caught is distinct from code then raise exception 'FAILED % expected % got %',label,code,caught; end if;
 insert into pg_temp.le_results values(label);end$$;
create function pg_temp.detail(statement text) returns jsonb language plpgsql set search_path='' as $$declare d text;begin
 begin execute statement; exception when others then get stacked diagnostics d=pg_exception_detail; return d::jsonb; end;
 raise exception 'FAILED nothing was refused: %',statement;end$$;
create function pg_temp.claim(label text) returns void language plpgsql set search_path='' as $$begin
 perform set_config('request.jwt.claims',jsonb_build_object('iss','https://securetoken.google.com/diagonproduction','aud','diagonproduction','role','authenticated','email_verified',true,
  'email',label||'.'||current_setting('le.run')||'@example.test','auth_time',floor(extract(epoch from now()))::bigint,'sub','le-'||current_setting('le.run')||'-'||label)::text,true);end$$;
create function pg_temp.key(k text) returns uuid language sql as $$select current_setting('le.'||k)::uuid$$;
create function pg_temp.uid(k text) returns uuid language sql as $$select id from pg_temp.le_users where label=k$$;
-- Read as the database owner, so a check can see what the signed-in person may not.
create function pg_temp.ss(k text) returns timestamptz language sql security definer set search_path='' as $$select updated_at from public.lesson_segments where id=pg_temp.key(k)$$;
create function pg_temp.sid(id uuid) returns timestamptz language sql security definer set search_path='' as $$select updated_at from public.lesson_segments where id=$1$$;
create function pg_temp.ls(k text) returns timestamptz language sql security definer set search_path='' as $$select updated_at from public.lessons where id=pg_temp.key(k)$$;
create function pg_temp.has_part(k text) returns boolean language sql security definer set search_path='' as $$select exists(select 1 from public.lesson_segments where id=pg_temp.key(k))$$;
create function pg_temp.files(k text) returns bigint language sql security definer set search_path='' as $$select count(*) from public.lesson_resources where segment_id=pg_temp.key(k)$$;
create function pg_temp.asset(k text) returns text language sql security definer set search_path='' as $$select status from public.media_assets where id=pg_temp.key(k)$$;
create function pg_temp.del(k text,stamp timestamptz,data jsonb default '{}',course text default 'course') returns uuid language sql as $$
 select public.edit_learning_content(pg_temp.key(course),'delete_segment',pg_temp.key(k),null,stamp,data)$$;
create function pg_temp.edit(action text,id uuid,parent uuid,stamp timestamptz,data jsonb) returns uuid language sql as $$
 select public.edit_learning_content(pg_temp.key('course'),action,id,parent,stamp,data)$$;

-- Everyone signs in with Firebase first, so each has a profile.
set local role authenticated;
do $$ declare label text; begin
 foreach label in array array['owner','instructor','editor','assistant','memberteacher','outsider','s1'] loop
  perform pg_temp.claim(label);
  insert into pg_temp.le_users values(label,public.onboard_firebase_profile());
 end loop;
end $$;
reset role;
-- The fixtures are written by the database owner with no signed-in person.
select set_config('request.jwt.claims','',true);
insert into public.organizations(id,name,slug) values(pg_temp.key('org_a'),'Synthetic editor A','le-a-'||current_setting('le.run')),(pg_temp.key('org_b'),'Synthetic editor B','le-b-'||current_setting('le.run'));
insert into public.organization_memberships(organization_id,user_id,role,status,joined_at)
 select pg_temp.key('org_a'),pg_temp.uid(l),r,'active',now() from (values('owner','owner'),('instructor','teacher'),('editor','teacher'),('assistant','assistant'),('memberteacher','teacher')) x(l,r)
 union all select pg_temp.key('org_b'),pg_temp.uid('outsider'),'owner','active',now();
insert into public.courses(id,organization_id,title,slug,status,visibility,created_by) values
 (pg_temp.key('course'),pg_temp.key('org_a'),'Synthetic Physics','le-physics','published','private',pg_temp.uid('owner')),
 (pg_temp.key('arch'),pg_temp.key('org_a'),'Synthetic archived','le-archived','published','private',pg_temp.uid('owner')),
 (pg_temp.key('course_b'),pg_temp.key('org_b'),'Foreign course','le-foreign','published','private',pg_temp.uid('outsider'));
insert into public.course_staff(course_id,user_id,role) values(pg_temp.key('course'),pg_temp.uid('instructor'),'instructor'),(pg_temp.key('course'),pg_temp.uid('editor'),'editor'),(pg_temp.key('course'),pg_temp.uid('assistant'),'assistant');
insert into public.course_offerings(id,course_id,name,delivery_mode,status) values(pg_temp.key('off'),pg_temp.key('course'),'Synthetic run','scheduled','active');
insert into public.offering_staff(offering_id,user_id,role) values(pg_temp.key('off'),pg_temp.uid('assistant'),'teaching_assistant');
insert into public.enrollments(offering_id,user_id,status,enrolled_at) values(pg_temp.key('off'),pg_temp.uid('s1'),'active',now()-interval '1 day');
insert into public.course_modules(id,course_id,title,position) values(pg_temp.key('ch'),pg_temp.key('course'),'Electric current',0),(pg_temp.key('ch_arch'),pg_temp.key('arch'),'Old chapter',0),(pg_temp.key('ch_b'),pg_temp.key('course_b'),'Foreign chapter',0);
insert into public.lessons(id,module_id,title,position,status) values(pg_temp.key('lesson'),pg_temp.key('ch'),'Ohm''s law',0,'published'),
 (pg_temp.key('l_arch'),pg_temp.key('ch_arch'),'Archived lesson',0,'draft'),(pg_temp.key('lesson_b'),pg_temp.key('ch_b'),'Foreign lesson',0,'draft');
insert into public.media_assets(id,organization_id,uploaded_by,kind,mime_type,original_filename,bucket,object_path,status,size_bytes) values
 (pg_temp.key('pdf'),pg_temp.key('org_a'),pg_temp.uid('editor'),'pdf','application/pdf','Notes.pdf','lms-course-media',pg_temp.key('org_a')::text||'/'||pg_temp.key('pdf')::text||'/notes.pdf','ready',100),
 (pg_temp.key('pdf2'),pg_temp.key('org_a'),pg_temp.uid('editor'),'pdf','application/pdf','Sheet.pdf','lms-course-media',pg_temp.key('org_a')::text||'/'||pg_temp.key('pdf2')::text||'/sheet.pdf','ready',100),
 (pg_temp.key('video'),pg_temp.key('org_a'),pg_temp.uid('editor'),'video','video/mp4','Clip.mp4','lms-course-media',pg_temp.key('org_a')::text||'/'||pg_temp.key('video')::text||'/clip.mp4','ready',1000);
insert into public.lesson_segments(id,lesson_id,title,description,position,status,video_asset_id) values
 (pg_temp.key('p_empty'),pg_temp.key('lesson'),'Empty part','',0,'draft',null),
 (pg_temp.key('p_file'),pg_temp.key('lesson'),'Part with a file','Notes',1,'published',pg_temp.key('video')),
 (pg_temp.key('p_progress'),pg_temp.key('lesson'),'Started part','Notes',2,'published',null),
 (pg_temp.key('p_homework'),pg_temp.key('lesson'),'Part with homework','Notes',3,'published',null),
 (pg_temp.key('p_work'),pg_temp.key('lesson'),'Part with handed-in work','Notes',4,'published',null),
 (pg_temp.key('p_arch'),pg_temp.key('l_arch'),'Archived part','',0,'draft',null),
 (pg_temp.key('p_b'),pg_temp.key('lesson_b'),'Foreign part','',0,'draft',null);
insert into public.lesson_resources(segment_id,name,media_asset_id) values(pg_temp.key('p_file'),'Notes.pdf',pg_temp.key('pdf'));
insert into public.lesson_segment_progress(offering_id,user_id,segment_id,lesson_id,status) values(pg_temp.key('off'),pg_temp.uid('s1'),pg_temp.key('p_progress'),pg_temp.key('lesson'),'in_progress');
-- A draft homework on one part (no student work), and a homework with two versions and a submission on another: it counts once, by its family.
insert into public.homework_assignments(id,course_id,offering_id,lesson_id,segment_id,title,status,family_id,created_by) values
 (pg_temp.key('hw'),pg_temp.key('course'),pg_temp.key('off'),pg_temp.key('lesson'),pg_temp.key('p_homework'),'Draft homework','draft',pg_temp.key('hw'),pg_temp.uid('owner')),
 (pg_temp.key('hw2'),pg_temp.key('course'),pg_temp.key('off'),pg_temp.key('lesson'),pg_temp.key('p_work'),'Homework v1','published',pg_temp.key('hw2'),pg_temp.uid('owner'));
insert into public.homework_assignments(id,course_id,offering_id,lesson_id,segment_id,title,status,family_id,version,supersedes_id,created_by) values
 (pg_temp.key('hw3'),pg_temp.key('course'),pg_temp.key('off'),pg_temp.key('lesson'),pg_temp.key('p_work'),'Homework v2','published',pg_temp.key('hw2'),2,pg_temp.key('hw2'),pg_temp.uid('owner'));
insert into public.homework_submissions(assignment_id,user_id,number,status) values(pg_temp.key('hw3'),pg_temp.uid('s1'),1,'draft');
update public.courses set status='archived' where id=pg_temp.key('arch');

-- ---------------------------------------------------------------- 1. Every foreign key to a part is handled
select pg_temp.ok((select array_agg(conrelid::regclass::text order by conrelid::regclass::text) from pg_constraint where contype='f' and confrelid='public.lesson_segments'::regclass)
 =array['homework_assignments','lesson_resources','lesson_segment_progress','private.segment_videos'],'exactly four foreign keys reference a part: files and the video link (deleted with it), progress and homework (blockers)');
select pg_temp.ok(not has_table_privilege('authenticated','public.lesson_segments','delete') and not has_table_privilege('authenticated','public.lesson_resources','delete'),'a client still cannot delete a part or a file directly');

-- ---------------------------------------------------------------- 2. Refused: who, version, options, archived
set local role authenticated;
select pg_temp.claim('assistant');
select pg_temp.denied($s$select pg_temp.del('p_empty',pg_temp.ss('p_empty'))$s$,'42501','a course assistant cannot delete a part');
select pg_temp.claim('memberteacher');
select pg_temp.denied($s$select pg_temp.del('p_empty',pg_temp.ss('p_empty'))$s$,'42501','a teacher of the space who does not teach the course cannot delete a part');
select pg_temp.claim('outsider');
select pg_temp.denied($s$select pg_temp.del('p_empty',pg_temp.ss('p_empty'))$s$,'42501','another school''s teacher cannot delete a part');
select pg_temp.denied($s$select public.edit_learning_content(pg_temp.key('course_b'),'delete_segment',pg_temp.key('p_empty'),null,pg_temp.ss('p_empty'),'{}')$s$,'42501','another school''s teacher naming their own course cannot reach this part');
select pg_temp.claim('s1');
select pg_temp.denied($s$select pg_temp.del('p_empty',pg_temp.ss('p_empty'))$s$,'42501','a student cannot delete a part');
reset role;
select pg_temp.claim('anon-nobody');
set local role anon;
select pg_temp.denied($s$select public.edit_learning_content(current_setting('le.course')::uuid,'delete_segment',current_setting('le.p_empty')::uuid,null,now(),'{}')$s$,'42501','anonymous cannot call the function');
reset role;
set local role authenticated;
select pg_temp.claim('editor');
select pg_temp.denied($s$select pg_temp.del('p_empty',pg_temp.ss('p_empty')-interval '1 second')$s$,'PT409','a stale version is refused');
select pg_temp.denied($s$select pg_temp.del('p_empty',null)$s$,'PT409','no version is refused');
select pg_temp.denied($s$select pg_temp.del('p_empty',pg_temp.ss('p_empty'),'{"force":true}')$s$,'23514','options are refused: nothing can be forced');
select pg_temp.denied($s$select pg_temp.del('p_b',pg_temp.ss('p_b'))$s$,'42501','a part of another course, named under this course, is unavailable');
select pg_temp.denied($s$select public.edit_learning_content(pg_temp.key('course'),'delete_segment',gen_random_uuid(),null,now(),'{}')$s$,'42501','a part that is gone is unavailable (the screen says it changed elsewhere)');
select pg_temp.claim('owner');
select pg_temp.denied($s$select pg_temp.del('p_arch',pg_temp.ss('p_arch'),'{}','arch')$s$,'PT409','an archived course is refused');
select pg_temp.ok(pg_temp.detail($s$select pg_temp.del('p_arch',pg_temp.ss('p_arch'),'{}','arch')$s$)='{"reasons":["archived"]}'::jsonb,'with the reason archived');
select pg_temp.ok(pg_temp.detail($s$select pg_temp.del('p_arch',pg_temp.ss('p_arch')-interval '1 second','{}','arch')$s$)='{"reasons":["archived"]}'::jsonb,'archived is said before a stale version');
reset role;
select pg_temp.ok(pg_temp.has_part('p_empty') and pg_temp.has_part('p_arch') and pg_temp.has_part('p_b'),'nothing was deleted by a refused request');

-- ---------------------------------------------------------------- 3. Every blocker, with its reason, and nothing changes
set local role authenticated;
select pg_temp.claim('editor');
select pg_temp.denied($s$select pg_temp.del('p_progress',pg_temp.ss('p_progress'))$s$,'23503','a part a student started is refused with 23503');
select pg_temp.ok(pg_temp.detail($s$select pg_temp.del('p_progress',pg_temp.ss('p_progress'))$s$)=jsonb_build_object('reasons',jsonb_build_array('student_progress'),'segmentIds',jsonb_build_array(pg_temp.key('p_progress')),'homework',0),
 'reason student_progress, the part named, no homework');
select pg_temp.denied($s$select pg_temp.del('p_homework',pg_temp.ss('p_homework'))$s$,'23503','a part with homework is refused');
select pg_temp.ok(pg_temp.detail($s$select pg_temp.del('p_homework',pg_temp.ss('p_homework'))$s$)=jsonb_build_object('reasons',jsonb_build_array('homework'),'segmentIds',jsonb_build_array(pg_temp.key('p_homework')),'homework',1),
 'reason homework, one homework (a draft counts too)');
select pg_temp.ok(pg_temp.detail($s$select pg_temp.del('p_work',pg_temp.ss('p_work'))$s$)=jsonb_build_object('reasons',jsonb_build_array('student_work','homework'),'segmentIds',jsonb_build_array(pg_temp.key('p_work')),'homework',1),
 'a part whose homework a student handed in: reasons student_work and homework, the homework counted once across its two versions');
reset role;
select pg_temp.ok(pg_temp.has_part('p_progress') and pg_temp.has_part('p_homework') and pg_temp.has_part('p_work')
 and (select count(*)=1 from public.lesson_segment_progress where segment_id=pg_temp.key('p_progress'))
 and (select count(*)=3 from public.homework_assignments where lesson_id=pg_temp.key('lesson')) and (select count(*)=1 from public.homework_submissions where assignment_id=pg_temp.key('hw3')),
 'a refusal keeps the part, the progress, the homework and the submission exactly');
-- Both blockers together on one part.
insert into public.lesson_segment_progress(offering_id,user_id,segment_id,lesson_id,status) values(pg_temp.key('off'),pg_temp.uid('s1'),pg_temp.key('p_homework'),pg_temp.key('lesson'),'in_progress');
set local role authenticated;
select pg_temp.claim('editor');
select pg_temp.ok((pg_temp.detail($s$select pg_temp.del('p_homework',pg_temp.ss('p_homework'))$s$)->'reasons')='["homework","student_progress"]'::jsonb,'two blockers are both named');

-- ---------------------------------------------------------------- 4. A teacher deletes a part
select pg_temp.ok(pg_temp.del('p_empty',pg_temp.ss('p_empty'))=pg_temp.key('p_empty'),'a course editor deletes an empty part (the function returns its id)');
reset role;
select pg_temp.ok(not pg_temp.has_part('p_empty'),'the empty part is gone');
-- The cleanup of an upload: refused while the part still uses it, done once nothing references it.
set local role authenticated;
select pg_temp.claim('editor');
select pg_temp.denied($s$select public.archive_unused_lesson_upload(pg_temp.key('pdf'))$s$,'23514','an attached file is not archived by the cleanup');
select pg_temp.denied($s$select public.archive_unused_lesson_upload(pg_temp.key('video'))$s$,'23514','nor is a part''s uploaded video');
select pg_temp.claim('instructor');
select pg_temp.ok(pg_temp.del('p_file',pg_temp.ss('p_file'))=pg_temp.key('p_file'),'the course instructor deletes a published part with a video and a file');
reset role;
select pg_temp.ok(not pg_temp.has_part('p_file') and pg_temp.files('p_file')=0,'its files went with it in the same transaction');
select pg_temp.ok(pg_temp.asset('pdf')='ready' and pg_temp.asset('video')='ready','the uploads themselves are left for the cleanup');
set local role authenticated;
select pg_temp.claim('instructor');
select pg_temp.denied($s$select public.archive_unused_lesson_upload(pg_temp.key('pdf'))$s$,'42501','only the person who uploaded a file may archive it');
select pg_temp.claim('editor');
select public.archive_unused_lesson_upload(pg_temp.key('pdf'));
select public.archive_unused_lesson_upload(pg_temp.key('video'));
reset role;
select pg_temp.ok(pg_temp.asset('pdf')='archived' and pg_temp.asset('video')='archived','once nothing references them the uploader''s cleanup archives the file and the video');
set local role authenticated;
select pg_temp.claim('owner');
select pg_temp.denied($s$select pg_temp.del('p_homework',pg_temp.ss('p_homework'))$s$,'23503','the space owner is refused for the same reasons');

-- ---------------------------------------------------------------- 5. The rest of edit_learning_content is unchanged
select pg_temp.claim('editor');
select set_config('le.new',pg_temp.edit('create_segment',null,pg_temp.key('lesson'),null,'{"title":"New part"}')::text,true);
reset role;
select pg_temp.ok((select status='draft' and position=5 and description='' from public.lesson_segments where id=current_setting('le.new')::uuid),'create_segment still adds a draft part after the highest position (gaps left by a delete are kept)');
set local role authenticated;
select pg_temp.claim('editor');
select pg_temp.denied($s$select pg_temp.edit('edit_segment',current_setting('le.new')::uuid,null,pg_temp.sid(current_setting('le.new')::uuid),'{"title":"New part","description":"","status":"published"}')$s$,'23514','edit_segment still refuses to publish a part with no video, notes or file');
select pg_temp.edit('edit_segment',current_setting('le.new')::uuid,null,pg_temp.sid(current_setting('le.new')::uuid),'{"title":"Renamed","description":"Read page 4.","status":"published","video_url":"https://youtu.be/dQw4w9WgXcQ"}');
reset role;
select pg_temp.ok((select title='Renamed' and status='published' and description='Read page 4.' and video_url='https://youtu.be/dQw4w9WgXcQ' from public.lesson_segments where id=current_setting('le.new')::uuid),'edit_segment still saves title, notes, status and a link');
set local role authenticated;
select pg_temp.claim('editor');
select set_config('le.res',pg_temp.edit('attach_resource',current_setting('le.new')::uuid,null,pg_temp.sid(current_setting('le.new')::uuid),jsonb_build_object('name','Sheet.pdf','asset_id',pg_temp.key('pdf2')))::text,true);
reset role;
select pg_temp.ok((select count(*)=1 from public.lesson_resources where id=current_setting('le.res')::uuid and segment_id=current_setting('le.new')::uuid),'attach_resource still attaches a file');
set local role authenticated;
select pg_temp.claim('editor');
select pg_temp.edit('remove_resource',current_setting('le.new')::uuid,null,pg_temp.sid(current_setting('le.new')::uuid),jsonb_build_object('resource_id',current_setting('le.res')::uuid));
select public.archive_unused_lesson_upload(pg_temp.key('pdf2'));
reset role;
select pg_temp.ok((select count(*)=0 from public.lesson_resources where segment_id=current_setting('le.new')::uuid) and pg_temp.asset('pdf2')='archived','remove_resource still removes it, and leaves the upload for the same cleanup');
set local role authenticated;
select pg_temp.claim('editor');
select pg_temp.edit('reorder_segments',null,pg_temp.key('lesson'),null,jsonb_build_object('items',(select jsonb_agg(jsonb_build_object('id',id,'updated_at',pg_temp.sid(id)) order by position desc) from public.lesson_segments where lesson_id=pg_temp.key('lesson'))));
reset role;
select pg_temp.ok((select array_agg(position order by position)=array[0,1,2,3] from public.lesson_segments where lesson_id=pg_temp.key('lesson')) and (select position=0 from public.lesson_segments where id=current_setting('le.new')::uuid),
 'reorder_segments still renumbers from 0 after a delete');
set local role authenticated;
select pg_temp.claim('editor');
select pg_temp.edit('edit_lesson',pg_temp.key('lesson'),null,pg_temp.ls('lesson'),'{"title":"Ohm''s law","description":"About resistance","status":"published"}');
select pg_temp.denied($s$select pg_temp.edit('archive_segment',current_setting('le.new')::uuid,null,now(),'{}')$s$,'23514','an unknown action is still refused');
select pg_temp.claim('assistant');
select pg_temp.denied($s$select pg_temp.edit('create_segment',null,pg_temp.key('lesson'),null,'{"title":"No"}')$s$,'42501','an assistant still cannot create a part');
reset role;
select pg_temp.ok((select description='About resistance' from public.lessons where id=pg_temp.key('lesson')),'edit_lesson still saves the description');

select count(*)::integer lesson_editor_tests from le_results;
rollback;
