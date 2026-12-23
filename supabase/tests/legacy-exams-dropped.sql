-- Disposable local PostgreSQL only; every change rolls back. Migration 20261217120000_legacy_exams_drop.sql (FIX_LIST A6b-07, A6b-08, A6b-09; Track 10):
-- the legacy exam system is gone. Proves: the 10 legacy tables and the 77 legacy functions do not exist; nothing in public or private (function bodies, views)
-- and no policy names a legacy table; the nine shared pieces edited by the migration still do their job; and the exam_* functions of the new exam system are
-- byte-for-byte what they were before the drop (md5 of pg_get_functiondef, pinned from the database built from the migrations up to 20261216120000).
-- The pinned md5 list below is the new exam system as of that commit. A later migration that changes an exam_* function updates its line in the same commit.
begin;
create temp table lea_results(name text primary key);
grant select,insert on lea_results to authenticated,anon;
create function pg_temp.ok(v boolean,label text) returns void language plpgsql as $$begin if v is distinct from true then raise exception 'FAILED %',label; end if; insert into pg_temp.lea_results values(label); end$$;
create function pg_temp.denied(sql text,code text,label text) returns void language plpgsql as $$declare caught text;begin begin execute sql;exception when others then get stacked diagnostics caught=returned_sqlstate;end;
 if caught is distinct from code then raise exception 'FAILED % expected % got %',label,code,caught; end if; insert into pg_temp.lea_results values(label); end$$;
create function pg_temp.claim(n integer) returns void language sql as $$select set_config('request.jwt.claims',jsonb_build_object('iss','https://gmvouqgjbtbkbhrdruzu.supabase.co/auth/v1','aud','authenticated','role','authenticated','sub','10000000-0000-0000-0000-00000000000'||n)::text,true)$$;

-- ===== 1. The ten legacy tables are gone =====
create temp table lea_tables(name text primary key);
insert into lea_tables values('public.assessments'),('public.offering_assessments'),('public.assessment_questions'),('public.assessment_options'),('public.assessment_attempts'),('public.assessment_responses'),
 ('private.assessment_answer_keys'),('private.assessment_participations'),('private.assessment_question_outcomes'),('private.exam_grade_changes');
select pg_temp.ok((select count(*)=10 from lea_tables),'ten legacy tables are listed');
select pg_temp.ok((select bool_and(to_regclass(name) is null) from lea_tables),'none of the ten legacy tables exists');
select pg_temp.ok(not exists(select 1 from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname in ('public','private') and c.relkind in ('r','p','v','m','f','S','i') and (c.relname ~ 'assessment' or c.relname ~ '^exam_grade_change')),'no table, view, sequence or index in public or private carries a legacy name');
select pg_temp.ok(not exists(select 1 from pg_trigger t join pg_proc p on p.oid=t.tgfoid where not t.tgisinternal and p.proname in ('exam_integrity','validate_exam_settings','immutable_grade_change','preserve_assessment_history','require_completed_response_file','grade_on_submission')),'no trigger runs a legacy trigger function');

-- ===== 2. The 77 legacy functions are gone, and no function in public or private has a legacy name =====
create temp table lea_functions(sig text primary key);
insert into lea_functions values
 ('public.clone_assessment(uuid,text)'),
 ('public.clone_exam_schedule(uuid)'),
 ('public.decide_exam_retry(uuid,text,bigint)'),
 ('public.finalize_assessment_grade(uuid)'),
 ('public.get_assessment_answer_keys(uuid)'),
 ('public.get_assessment_results(uuid)'),
 ('public.get_exam_attempt_content(uuid)'),
 ('public.get_exam_definition(uuid)'),
 ('public.get_exam_definition_v2(uuid)'),
 ('public.get_exam_grade_changes(uuid)'),
 ('public.get_exam_grading_detail(uuid)'),
 ('public.get_exam_review(uuid)'),
 ('public.get_exam_submission_page(uuid,uuid,integer)'),
 ('public.get_exam_summaries(uuid[])'),
 ('public.grade_assessment_response(uuid,numeric,text)'),
 ('public.grade_exam_paper(uuid,bigint,jsonb,text,text,uuid)'),
 ('public.release_exam_result(uuid,uuid,bigint)'),
 ('public.release_exam_review(uuid,uuid,bigint)'),
 ('public.save_assessment_response(uuid,uuid,jsonb,uuid)'),
 ('public.save_exam_answers(uuid,bigint,jsonb)'),
 ('public.save_exam_definition(uuid,uuid,timestamp with time zone,jsonb)'),
 ('public.save_exam_definition_v2(uuid,uuid,timestamp with time zone,jsonb)'),
 ('public.save_exam_response(uuid,uuid,jsonb,uuid,bigint)'),
 ('public.set_assessment_answer_key(uuid,jsonb)'),
 ('public.start_assessment_attempt(uuid)'),
 ('public.submit_assessment_attempt(uuid)'),
 ('public.sync_exam_participation(uuid)'),
 ('private.assessment_response_uses_media(uuid)'),
 ('private.auto_grade_attempt(uuid)'),
 ('private.auto_grade_attempt_v17(uuid)'),
 ('private.can_grade_assessment(uuid)'),
 ('private.can_view_assessment(uuid)'),
 ('private.clone_assessment(uuid,text)'),
 ('private.clone_exam_schedule(uuid)'),
 ('private.decide_exam_retry(uuid,text,bigint)'),
 ('private.exam_enrolled(uuid)'),
 ('private.exam_integrity()'),
 ('private.exam_state(uuid,uuid)'),
 ('private.finalize_assessment_grade(uuid)'),
 ('private.finalize_assessment_grade_v17(uuid)'),
 ('private.finish_exam_attempt(uuid)'),
 ('private.get_assessment_answer_keys(uuid)'),
 ('private.get_assessment_results(uuid)'),
 ('private.get_exam_attempt_content(uuid)'),
 ('private.get_exam_definition(uuid)'),
 ('private.get_exam_definition_v2(uuid)'),
 ('private.get_exam_grade_changes(uuid)'),
 ('private.get_exam_grading_detail(uuid)'),
 ('private.get_exam_review(uuid)'),
 ('private.get_exam_submission_page(uuid,uuid,integer)'),
 ('private.get_exam_summaries(uuid[])'),
 ('private.grade_assessment_response(uuid,numeric,text)'),
 ('private.grade_assessment_response_v17(uuid,numeric,text)'),
 ('private.grade_exam_paper(uuid,bigint,jsonb,text,text,uuid)'),
 ('private.grade_on_submission()'),
 ('private.immutable_grade_change()'),
 ('private.lock_exam(uuid,uuid)'),
 ('private.preserve_assessment_history()'),
 ('private.reconcile_exam(uuid)'),
 ('private.refresh_exam_grade(uuid)'),
 ('private.release_exam_result(uuid,uuid,bigint)'),
 ('private.release_exam_review(uuid,uuid,bigint)'),
 ('private.require_completed_response_file()'),
 ('private.save_assessment_response(uuid,uuid,jsonb,uuid)'),
 ('private.save_assessment_response_v17(uuid,uuid,jsonb,uuid)'),
 ('private.save_exam_answers(uuid,bigint,jsonb)'),
 ('private.save_exam_definition(uuid,uuid,timestamp with time zone,jsonb)'),
 ('private.save_exam_definition_v2(uuid,uuid,timestamp with time zone,jsonb)'),
 ('private.save_exam_response(uuid,uuid,jsonb,uuid,bigint)'),
 ('private.set_assessment_answer_key(uuid,jsonb)'),
 ('private.start_assessment_attempt(uuid)'),
 ('private.start_assessment_attempt_v17(uuid)'),
 ('private.submit_assessment_attempt(uuid)'),
 ('private.submit_assessment_attempt_v17(uuid)'),
 ('private.sync_exam_participation(uuid)'),
 ('private.valid_objective_key(uuid)'),
 ('private.validate_exam_settings()');
select pg_temp.ok((select count(*)=77 from lea_functions),'77 legacy functions are listed');
select pg_temp.ok((select count(*) filter(where sig like 'public.%')=27 and count(*) filter(where sig like 'private.%')=50 from lea_functions),'27 public wrappers and 50 private definers');
select pg_temp.ok((select bool_and(to_regprocedure(sig) is null) from lea_functions),'none of the 77 legacy functions exists');
select pg_temp.ok(not exists(select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname in ('public','private')
 and (p.proname ~ 'assessment' or p.proname ~ '_v17$' or p.proname in ('exam_state','exam_enrolled','exam_integrity','get_exam_summaries','get_exam_review','get_exam_definition','get_exam_definition_v2','get_exam_grade_changes','get_exam_grading_detail','get_exam_attempt_content','get_exam_submission_page',
  'save_exam_answers','save_exam_response','save_exam_definition','save_exam_definition_v2','clone_exam_schedule','decide_exam_retry','sync_exam_participation','grade_exam_paper','release_exam_result','release_exam_review','finish_exam_attempt','lock_exam','reconcile_exam','refresh_exam_grade',
  'auto_grade_attempt','grade_on_submission','immutable_grade_change','preserve_assessment_history','require_completed_response_file','validate_exam_settings','valid_objective_key','can_grade_assessment','can_view_assessment'))),'no function in public or private has a legacy name');

-- ===== 3. Nothing names a legacy table =====
create temp table lea_words(re text);
insert into lea_words values('\m(assessments|offering_assessments|assessment_questions|assessment_options|assessment_attempts|assessment_responses|assessment_answer_keys|assessment_participations|assessment_question_outcomes|exam_grade_changes)\M');
select pg_temp.ok(not exists(select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace,lea_words w where n.nspname in ('public','private') and p.prokind in ('f','p') and p.prosrc ~ w.re),'no function body in public or private mentions a legacy table');
select pg_temp.ok(not exists(select 1 from pg_class c join pg_namespace n on n.oid=c.relnamespace,lea_words w where n.nspname in ('public','private') and c.relkind in ('v','m') and pg_get_viewdef(c.oid) ~ w.re),'no view in public or private mentions a legacy table');
select pg_temp.ok(not exists(select 1 from pg_policies p,lea_words w where coalesce(p.qual,'')||' '||coalesce(p.with_check,'') ~ w.re or p.tablename ~ 'assessment'),'no policy in any schema names a legacy table');
select pg_temp.ok(not exists(select 1 from pg_constraint k,lea_words w where k.contype='c' and pg_get_constraintdef(k.oid) ~ w.re),'no check constraint names a legacy table');
select pg_temp.ok(not exists(select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname in ('public','private') and p.prosrc like '%lms-submissions%' and p.proname not in ('can_download_media','can_view_media')),'no function in public or private is left with an lms-submissions branch (the download and view helpers keep their generic bucket test)');

-- ===== 4. The exam_* functions of the new exam system are untouched =====
-- 20261231120000 (R2 storage): private.exam_upload reads private.object_facts in place of storage.objects; nothing else in it changed.
create temp table lea_exam_md5(sig text primary key,md5 text not null);
insert into lea_exam_md5 values
 ('public.exam_get(uuid,uuid)','f07881e35afa461c43462277eac36a39'),
 ('public.exam_lifecycle(uuid,text,bigint,jsonb)','2a7f477e6b41670e3df2bde8fc026f65'),
 ('public.exam_paper_mark(uuid,jsonb)','e803e5f97a843c66859012093645e2a7'),
 ('public.exam_paper_sheet(uuid,text,integer)','a1b04bcaf7646c0a80619b0156cc734e'),
 ('public.exam_portal(uuid,text,integer)','1cdc2d5f043d65c782c8ca5759d0a35f'),
 ('public.exam_queue(uuid,text,integer)','2def2553ae7f8000530a6a59de8cd574'),
 ('public.exam_release_many(uuid,jsonb)','03e3ba3ca8ff4e095d2e6e6382d5996f'),
 ('public.exam_save(uuid,uuid,bigint,jsonb)','a34b6c4dd55759449f6433f97eec5a21'),
 ('public.exam_set_window(uuid,uuid,bigint,jsonb)','cee7da0163d6b0ce22981395052c0e7c'),
 ('public.exam_storage_usage(uuid)','5226e2ee31d3e193200cb2bd50716039'),
 ('public.exam_student_list()','b630d7f8df6138f939713adcf8bbc5f4'),
 ('public.exam_upload(uuid,text,uuid,jsonb)','44b9063ae70ea91ed11016a222d78a6f'),
 ('public.exam_work(uuid,text,bigint,jsonb)','c3174bed48e76b567ccc1921764b90dc'),
 ('private.exam_apply_timing(uuid,jsonb)','bf2f86d53ab2f426e572b5904623a7dd'),
 ('private.exam_attempt_json(uuid)','116674d01be2d256454e57b537533692'),
 ('private.exam_audit_write(uuid,text,uuid,text,jsonb,jsonb)','7d802d977f3b01a4d7aca115c969e2e6'),
 ('private.exam_check(uuid)','2a7342bda548b4c5b74bad9b791a4460'),
 ('private.exam_closed(uuid)','a6c0f84e75318369ae3d8cc8b6b994b8'),
 ('private.exam_day_start(date)','100cd6a2392b4a6863b50626862227ff'),
 ('private.exam_enrolled_user(uuid,uuid)','2c7e2f734e64f5cb38d05884f8d11ae4'),
 ('private.exam_finish(uuid,boolean)','d7a907f4ec2f20498de0235a37c92be3'),
 ('private.exam_get(uuid,uuid)','22f18090670e8ccc563d5ee2f162ef04'),
 ('private.exam_iso(jsonb)','6300d2f4c52e4f3c10ad35cf441e5e1e'),
 ('private.exam_items(uuid,uuid,boolean)','f14343398b3d4aa212b55fbf78f665ee'),
 ('private.exam_last_close(uuid)','9eb9e8e5b85e4cfbb22c239bc8868206'),
 ('private.exam_lifecycle(uuid,text,bigint,jsonb)','3030fd9cb8927d3562c1a46b9883185c'),
 ('private.exam_link_group()','9bd32e4749b16421bd6d71b4e2dc68ad'),
 ('private.exam_link(uuid)','a3063cfdde0b2b9af5394cbe25cbac98'),
 ('private.exam_mark_try(uuid)','ed6e3153ba5786ba85acd44b340a5120'),
 ('private.exam_materialize(uuid)','abf2a0f578c9ed6a29b23b288dd11c75'),
 ('private.exam_over_at(uuid)','b30c6cae1960bffdeb89a62187831b3b'),
 ('private.exam_paper_mark(uuid,jsonb)','c10eba858926a77d82647e8045dd27f3'),
 ('private.exam_paper_sheet(uuid,text,integer)','bb56a76ddbc29cf6a8604fa66e473503'),
 ('private.exam_portal(uuid,text,integer)','f24506779641e75723d21382ecf9f1df'),
 ('private.exam_question_json(uuid,boolean,uuid[])','0bc56d77e132f9325029dd94fa0f9b8a'),
 ('private.exam_queue(uuid,text,integer)','095a7822eebbbf32484d95bd7fbf166c'),
 ('private.exam_release_check(uuid,uuid)','8dca40211f310bf554c4a8e76185c737'),
 ('private.exam_released(uuid)','287869b13c7ea842308eaac204aa6a6e'),
 ('private.exam_release_many(uuid,jsonb)','53611edcf8ed9d6a9cedf2065f805505'),
 ('private.exam_result_notice()','50239997f0fdbefb325bd395b8e1426d'),
 ('private.exam_review_open(uuid)','8e343ae9f65620b91c6be3d8c7b33caf'),
 ('private.exam_row_integrity()','ae09554d9089910878ce14c11213da28'),
 ('private.exam_save(uuid,uuid,bigint,jsonb)','44463f9917d98924d66f35fb79fee960'),
 ('private.exam_settings_json(uuid)','ab2b8a4b44356f326a0613f9d20957b7'),
 ('private.exam_settle(uuid,uuid)','2d75a83eae907232cae97229aec5285f'),
 ('private.exam_set_window(uuid,uuid,bigint,jsonb)','7f270eae62f7e0ee774792993cb7f661'),
 ('private.exam_staff(uuid,text)','907b9a54e076d1f5af4c39a76f676b06'),
 ('private.exam_storage(text,text,text)','3e4965d22e04d4fdc68fe3751d3b8b18'),
 ('private.exam_storage_usage(uuid)','8af512426d7190cd6a5250e9df6008b8'),
 ('private.exam_student_list()','535d961e35a59e759a484b3e1e67fdc2'),
 ('private.exam_student_window(uuid,uuid)','4db8e4d660d9052dcb7cab4aa80b6994'),
 ('private.exam_taker(uuid)','6fc1d176dbeeaf04c05b937d302fd9bd'),
 ('private.exam_upload(uuid,text,uuid,jsonb)','83d7ceaa0a5f03394df85c079d079901'),
 -- exam_upload_visible was replaced again, for its plan only, by 20261229120000_visible_helpers_plan.sql (it was e73a7f4276448d95bd3d122c32b5c931).
 ('private.exam_upload_visible(uuid)','c217c1b26dad3d183a76a704172aa827'),
 ('private.exam_user_windows(uuid)','cadb09dc47a6928ee25680d9312f235d'),
 ('private.exam_window_freeze()','e084389249d872ef0628d3b9f580c201'),
 ('private.exam_windows(uuid)','c19f2ab950ebaa314c0dc94459852c65'),
 ('private.exam_work(uuid,text,bigint,jsonb)','66428b74b52f94a4ba28fd7b90dafe71'),
 ('private.exam_writing(uuid)','30c3cf31332011be8de4cc9b6f622e6c');
select pg_temp.ok((select count(*)=59 from lea_exam_md5),'59 exam_* functions are pinned');
select pg_temp.ok((select count(*)=59 from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname in ('public','private') and p.proname like 'exam\_%'),'59 exam_* functions exist in public and private (the three with legacy roots, exam_state, exam_integrity and exam_enrolled, are gone)');
select pg_temp.ok(not exists(select 1 from (select (case when n.nspname='public' then 'public.' else '' end)||p.oid::regprocedure::text sig,md5(pg_get_functiondef(p.oid)) m from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname in ('public','private') and p.proname like 'exam\_%') x
 full join lea_exam_md5 y on y.sig=replace(x.sig,'public.public.','public.') where x.m is distinct from y.md5),'every exam_* function has exactly its pinned md5 (none missing, none added, none changed)');

-- ===== 5. The shared pieces still do their job =====
-- private.check_lms_integrity: an offering with an unknown timezone is still refused (the trigger on course_offerings runs the function).
select pg_temp.denied($q$update public.course_offerings set timezone='Nowhere/Land' where id='60000000-0000-0000-0000-000000000001'$q$,'23514','check_lms_integrity still refuses an unknown timezone');
-- private.can_upload_media and private.complete_media_upload: a teacher's registered course upload completes; a student's pending lms-submissions row never can.
set local role authenticated; select pg_temp.claim(1);
select set_config('lea.upload',public.register_lesson_upload('30000000-0000-0000-0000-000000000001','image/png','Thumbnail.png')::text,true);
select pg_temp.ok(private.can_upload_media('lms-course-media',current_setting('lea.upload')::jsonb->>'path'),'can_upload_media: a teacher may upload what the function registered');
insert into storage.objects(bucket_id,name,owner_id,metadata) values('lms-course-media',current_setting('lea.upload')::jsonb->>'path',auth.jwt()->>'sub','{"size":100,"mimetype":"image/png"}');
select public.complete_media_upload((current_setting('lea.upload')::jsonb->>'id')::uuid);
select pg_temp.ok((select status='ready' from public.media_assets where id=(current_setting('lea.upload')::jsonb->>'id')::uuid),'complete_media_upload: the registered upload completes');
reset role;
insert into public.media_assets(id,organization_id,uploaded_by,offering_id,kind,mime_type,original_filename,bucket,object_path) values('b6000000-0000-0000-0000-000000000001','20000000-0000-0000-0000-000000000001','10000000-0000-0000-0000-000000000005','60000000-0000-0000-0000-000000000001','submission','application/pdf','old.pdf','lms-submissions','20000000-0000-0000-0000-000000000001/b6000000-0000-0000-0000-000000000001/old.pdf');
set local role authenticated; select pg_temp.claim(5);
select pg_temp.ok(not private.can_upload_media('lms-submissions','20000000-0000-0000-0000-000000000001/b6000000-0000-0000-0000-000000000001/old.pdf'),'can_upload_media: an enrolled student can no longer upload to lms-submissions');
select pg_temp.denied($q$select public.complete_media_upload('b6000000-0000-0000-0000-000000000001')$q$,'42501','complete_media_upload: a student cannot complete an lms-submissions upload');
-- private.can_remove_lesson_upload and private.archive_unused_lesson_upload: an unreferenced upload is archived and removable; a referenced one is protected.
select pg_temp.claim(1);
select public.archive_unused_lesson_upload((current_setting('lea.upload')::jsonb->>'id')::uuid);
select pg_temp.ok((select status='archived' from public.media_assets where id=(current_setting('lea.upload')::jsonb->>'id')::uuid),'archive_unused_lesson_upload: an unreferenced upload is archived');
select pg_temp.ok(private.can_remove_lesson_upload('lms-course-media',current_setting('lea.upload')::jsonb->>'path'),'can_remove_lesson_upload: an archived unreferenced upload may be removed');
select pg_temp.ok(not private.can_remove_lesson_upload('lms-submissions','20000000-0000-0000-0000-000000000001/b6000000-0000-0000-0000-000000000001/old.pdf'),'can_remove_lesson_upload: nothing outside lms-course-media');
-- view private.expired_media_uploads: the archived, unreferenced upload is queued for cleanup, a pending unexpired one is not.
reset role;
select pg_temp.ok((select count(*)=1 from private.expired_media_uploads where id=(current_setting('lea.upload')::jsonb->>'id')::uuid),'expired_media_uploads: the archived unreferenced upload is queued');
set local role authenticated; select pg_temp.claim(1);
select set_config('lea.pending',public.register_lesson_upload('30000000-0000-0000-0000-000000000001','image/png','Pending.png')::text,true);
reset role;
select pg_temp.ok((select count(*)=0 from private.expired_media_uploads where id=(current_setting('lea.pending')::jsonb->>'id')::uuid),'expired_media_uploads: a pending unexpired upload is not queued');
set local role authenticated; select pg_temp.claim(1);
select set_config('lea.used',public.register_lesson_upload('30000000-0000-0000-0000-000000000001','application/pdf','Used.pdf')::text,true);
insert into storage.objects(bucket_id,name,owner_id,metadata) values('lms-course-media',current_setting('lea.used')::jsonb->>'path',auth.jwt()->>'sub','{"size":100,"mimetype":"application/pdf"}');
select public.complete_media_upload((current_setting('lea.used')::jsonb->>'id')::uuid);
reset role;
insert into public.lesson_blocks(lesson_id,block_type,position,media_asset_id) values('50000000-0000-0000-0000-000000000001','pdf',77,(current_setting('lea.used')::jsonb->>'id')::uuid);
set local role authenticated; select pg_temp.claim(1);
select pg_temp.denied($q$select public.archive_unused_lesson_upload((current_setting('lea.used')::jsonb->>'id')::uuid)$q$,'23514','archive_unused_lesson_upload: an upload a lesson block uses is protected');
reset role;
-- private.notification_business_event: an enrollment that becomes active still emits its notice.
select set_config('lea.enrollment',gen_random_uuid()::text,true);
insert into public.enrollments(id,offering_id,user_id,status) values(current_setting('lea.enrollment')::uuid,'60000000-0000-0000-0000-000000000002','10000000-0000-0000-0000-000000000005','active');
select pg_temp.ok((select count(*)=1 from private.notification_events e where e.event_type='account_approved' and e.resource_id=current_setting('lea.enrollment')::uuid),'notification_business_event: an activated enrollment still emits account_approved');
-- private.notification_link: an exam_released notice whose resource is no exam result gives no link, and does not fail on the dropped tables.
select private.emit_notification('lea-legacy-notice','exam_released','20000000-0000-0000-0000-000000000001',gen_random_uuid(),array['10000000-0000-0000-0000-000000000005'::uuid]);
select pg_temp.claim(5);
select pg_temp.ok((select private.notification_link(e.id,'10000000-0000-0000-0000-000000000005') is null from private.notification_events e where e.event_key='lea-legacy-notice'),'notification_link: an exam_released notice for no exam result has no link and no error');
-- private.demo_clear_core: it still runs its checks and refuses a space whose records do not match.
select pg_temp.denied($q$select private.demo_clear_core('20000000-0000-0000-0000-000000000001','10000000-0000-0000-0000-000000000001')$q$,'PT409','demo_clear_core: a space that is not a demo space is refused');

select count(*)::integer legacy_exams_dropped_tests from lea_results;
rollback;
