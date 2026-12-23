-- Appended to lessons.sql by scripts/r2-sql.cjs (it uses that suite's course, people and helpers): who may record, complete
-- and drop a file that exists only on R2. Rolled back with the suite.
reset role;
set local role authenticated;
select pg_temp.claim(2);
select set_config('r2.upload',public.register_lesson_upload(current_setting('lessons.course')::uuid,'image/png','R2 only.png')::text,true);
select set_config('r2.path',current_setting('r2.upload')::jsonb->>'path',true);
select set_config('r2.proof',jsonb_build_object('bucket','lms-course-media','name',current_setting('r2.path'),'size',100,'mime','image/png','sha256',repeat('a',64))::text,true);
create function pg_temp.prove(extra jsonb default '{}') returns void language sql as $$select set_config('request.jwt.claims',
  (current_setting('request.jwt.claims')::jsonb || jsonb_build_object('r2_object', current_setting('r2.proof')::jsonb || extra))::text, true)$$;

select pg_temp.ok(public.storage_access('lms-course-media',current_setting('r2.path'),'insert'),'r2: the uploader may add the pending file');
select pg_temp.denied($s$select public.complete_media_upload((current_setting('r2.upload')::jsonb->>'id')::uuid)$s$,'23514','r2: a file that is nowhere cannot be completed');
select pg_temp.denied($s$select public.storage_record('lms-course-media',current_setting('r2.path'))$s$,'42501','r2: the browser cannot record a file without the server proof');
select pg_temp.prove('{"name":"20000000-0000-0000-0000-000000000001/other/x.png"}');
select pg_temp.denied($s$select public.storage_record('lms-course-media',current_setting('r2.path'))$s$,'42501','r2: a proof for another path is refused');
select pg_temp.prove('{"size":"0"}');
select pg_temp.denied($s$select public.storage_record('lms-course-media',current_setting('r2.path'))$s$,'42501','r2: an empty file is refused');
select pg_temp.claim(3);
select pg_temp.prove();
select pg_temp.denied($s$select public.storage_record('lms-course-media',current_setting('r2.path'))$s$,'42501','r2: another person cannot record it, even with a proof');
select pg_temp.ok(not public.storage_access('lms-course-media',current_setting('r2.path'),'insert'),'r2: another person may not add it');
select pg_temp.claim(2);
select pg_temp.prove();
select pg_temp.ok(public.storage_record('lms-course-media',current_setting('r2.path')),'r2: the uploader records it with the proof');
select pg_temp.ok(public.storage_record('lms-course-media',current_setting('r2.path')),'r2: recording the same file again is fine');
select pg_temp.prove('{"size":101}');
select pg_temp.denied($s$select public.storage_record('lms-course-media',current_setting('r2.path'))$s$,'23514','r2: a different file cannot replace the record');
select pg_temp.claim(2);
select public.complete_media_upload((current_setting('r2.upload')::jsonb->>'id')::uuid);
select pg_temp.ok((select status='ready' from public.media_assets where id=(current_setting('r2.upload')::jsonb->>'id')::uuid),'r2: completed with no Supabase object at all');
select pg_temp.denied($s$select public.storage_record('lms-course-media',current_setting('r2.path'))$s$,'42501','r2: nothing is recorded for a finished upload');
select pg_temp.ok(not public.storage_forget('lms-course-media',current_setting('r2.path')),'r2: a file in use cannot be dropped');
select pg_temp.claim(5);
select pg_temp.ok(not public.storage_access('lms-course-media',current_setting('r2.path'),'read'),'r2: a student cannot read an unattached file');
select pg_temp.denied($s$select public.storage_register('lms-course-media',current_setting('r2.path'),repeat('a',64))$s$,'42501','r2: the operator functions are closed to people');
select pg_temp.denied($s$select * from public.storage_registered('lms-course-media')$s$,'42501','r2: nobody signed in can list the files');
select pg_temp.denied($s$select public.storage_forget_service('lms-course-media',array['x'])$s$,'42501','r2: nobody signed in can drop records in bulk');
select pg_temp.denied($s$select * from private.stored_objects$s$,'42501','r2: the record itself is closed');
select pg_temp.denied($s$select * from private.object_facts$s$,'42501','r2: the combined view is closed');
select pg_temp.claim(2);
select public.archive_unused_lesson_upload((current_setting('r2.upload')::jsonb->>'id')::uuid);
select pg_temp.ok(public.storage_forget('lms-course-media',current_setting('r2.path')),'r2: the owner drops an archived, unused file');
reset role;
select pg_temp.ok(not exists(select 1 from private.stored_objects where name=current_setting('r2.path')),'r2: its record is gone');
-- The operator's side: a file still in Supabase is recorded with its own facts, and stays known once Supabase is emptied.
insert into storage.objects(bucket_id,name,owner_id,metadata) values('lms-homework','legacy/one.pdf','someone','{"size":7,"mimetype":"application/pdf"}');
-- (service_role cannot write the suite's results table, so each answer is kept and checked afterwards)
set local role service_role;
select set_config('r2.registered',public.storage_register('lms-homework','legacy/one.pdf',repeat('b',64))::text,true);
select set_config('r2.absent',public.storage_register('lms-homework','legacy/absent.pdf',repeat('b',64))::text,true);
reset role;
select pg_temp.ok(current_setting('r2.registered')='true','r2: the operator records a legacy file');
select pg_temp.ok(current_setting('r2.absent')='false','r2: a file that does not exist is not recorded');
delete from storage.objects where bucket_id='lms-homework' and name='legacy/one.pdf';
select pg_temp.ok(exists(select 1 from private.object_facts where name='legacy/one.pdf' and metadata->>'size'='7' and owner_id='someone'),'r2: still known after the Supabase object is gone');
set local role service_role;
select set_config('r2.listed',(select name||':'||size from public.storage_registered('lms-homework')),true);
select set_config('r2.dropped',public.storage_forget_service('lms-homework',array['legacy/one.pdf'])::text,true);
reset role;
select pg_temp.ok(current_setting('r2.listed')='legacy/one.pdf:7','r2: the operator lists it');
select pg_temp.ok(current_setting('r2.dropped')='1','r2: the worker drops it');
select count(*)::integer r2_checks from pg_temp.lesson_results where name like 'r2:%';
