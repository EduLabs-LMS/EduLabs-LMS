-- Disposable local PostgreSQL only; every change rolls back. Migration 20261220120000_time_limits_fanout.sql (FIX_LIST A0-06, A6a-12, A7-01, A7-02, A7-11, A7-18; track 6).
-- Pins the 70 functions that carry lock_timeout = 3 s (exactly search_path and lock_timeout, nothing else, and nobody else carries one), the md5 of the eleven new or replaced
-- functions, the closed grants of the job table and of every new function, and the behaviour of the fan-out with small synthetic data: a course publish at or below 200 students
-- is written inline (one notice per student), above 200 it is one job row and the drain fills it 200 at a time (twice is safe), a lesson is announced once, an enrollment is
-- approved once. The timing (62 lessons x 300 and 3,000 students, 3,000 members) is scripts/fanout-proof.cjs; the waits (a lock held for more than 3 s) are scripts/time-limits-concurrency.cjs.
begin;
create temp table tl_results(name text primary key);
create function pg_temp.ok(v boolean,label text) returns void language plpgsql as $$begin if v is distinct from true then raise exception 'FAILED %',label; end if; insert into pg_temp.tl_results values(label); end$$;
create temp table tl_listed(sig text primary key);
insert into tl_listed values
  ('private.abandon_media_upload(uuid)'),
  ('private.academic_command(text,uuid,uuid,bigint,jsonb)'),
  ('private.accept_teacher_invitation(text)'),
  ('private.account_profile(text,bigint,jsonb)'),
  ('private.archive_unused_lesson_upload(uuid)'),
  ('private.check_lesson_cover()'),
  ('private.check_segment_media()'),
  ('private.close_chapter_gaps(uuid)'),
  ('private.complete_media_upload(uuid)'),
  ('private.course_run(uuid)'),
  ('private.course_update(uuid,timestamp with time zone,jsonb)'),
  ('private.demo_clear_core(uuid,uuid)'),
  ('private.demo_fill_core(uuid,uuid)'),
  ('private.edit_course_structure(uuid,text,uuid,uuid,timestamp with time zone,jsonb)'),
  ('private.edit_learning_content(uuid,text,uuid,uuid,timestamp with time zone,jsonb)'),
  ('private.emit_class_started(uuid)'),
  ('private.emit_group_joining_notice(uuid,uuid)'),
  ('private.emit_notification(text,text,uuid,uuid,uuid[])'),
  ('private.emit_session_notice(text,text,uuid,uuid,uuid[])'),
  ('private.enforce_capacity()'),
  ('private.exam_finish(uuid,boolean)'),
  ('private.exam_lifecycle(uuid,text,bigint,jsonb)'),
  ('private.exam_link_group()'),
  ('private.exam_mark_try(uuid)'),
  ('private.exam_paper_mark(uuid,jsonb)'),
  ('private.exam_release_many(uuid,jsonb)'),
  ('private.exam_save(uuid,uuid,bigint,jsonb)'),
  ('private.exam_settle(uuid,uuid)'),
  ('private.exam_set_window(uuid,uuid,bigint,jsonb)'),
  ('private.exam_storage(text,text,text)'),
  ('private.exam_upload(uuid,text,uuid,jsonb)'),
  ('private.exam_work(uuid,text,bigint,jsonb)'),
  ('private.group_command(uuid,text,integer,jsonb)'),
  ('private.group_enrollment_interval()'),
  ('private.homework_asset(uuid,uuid,text,uuid)'),
  ('private.homework_delete_images(uuid)'),
  ('private.homework_lifecycle(uuid,text,bigint,jsonb)'),
  ('private.homework_release_many(uuid,jsonb)'),
  ('private.homework_storage(text,text,text)'),
  ('private.homework_upload(uuid,text,uuid,uuid,jsonb)'),
  ('private.homework_work(uuid,text,uuid,bigint,jsonb)'),
  ('private.lesson_opened(uuid,uuid)'),
  ('private.live_class_open(uuid,boolean)'),
  ('private.materialize_group(uuid)'),
  ('private.notification_business_event()'),
  ('private.notification_command(text,jsonb)'),
  ('private.notification_worker(text,jsonb)'),
  ('private.onboard_firebase_profile()'),
  ('private.platform_provision_teacher(jsonb,text)'),
  ('private.platform_record_invitation_delivery(uuid,text,text,text)'),
  ('private.platform_reissue_teacher_invitation(uuid,text,integer,text)'),
  ('private.platform_rename_teaching_space(uuid,text)'),
  ('private.platform_revoke_teacher_invitation(uuid)'),
  ('private.platform_set_demo_space(uuid,boolean)'),
  ('private.platform_store_invitation_salt(uuid,text)'),
  ('private.protect_last_owner()'),
  ('private.refuse_archived_structure()'),
  ('private.register_lesson_upload(uuid,text,text)'),
  ('private.rename_my_teaching_space(uuid,text)'),
  ('private.require_ready_lesson_media()'),
  ('private.revoke_session_notices(uuid,uuid)'),
  ('private.save_homework(uuid,uuid,uuid,uuid,bigint,jsonb,boolean)'),
  ('private.save_segment_progress(uuid,uuid,integer,boolean,bigint)'),
  ('private.set_homework_assistant(uuid,uuid,boolean,boolean,timestamp with time zone)'),
  ('private.snapshot_group_roster(uuid)'),
  ('private.student_administration(text,uuid,uuid,bigint,uuid,jsonb)'),
  ('private.support_command(text,uuid,integer,uuid,jsonb)'),
  ('private.notification_fanout_enqueue(text,text,text,uuid,uuid,text,uuid,uuid,bigint)'),
  ('private.notification_fanout_drain(integer,numeric)'),
  ('private.notification_release_pushes(integer)');

-- ===== 1. The time limit: exactly these 70 carry lock_timeout 3s, each with the empty search path and nothing else =====
select pg_temp.ok((select count(*)=70 from tl_listed),'70 functions are listed');
select pg_temp.ok((select count(*)=70 from tl_listed l join pg_proc p on p.oid=to_regprocedure(l.sig) where p.proconfig=array['search_path=""','lock_timeout=3s']),'all 70 exist with proconfig {search_path="",lock_timeout=3s}');
-- Track G1 (worker-retention) adds exactly four functions that write, each with the same 3 s: nothing else carries one.
create temp table tl_g1(sig text primary key);
insert into tl_g1 values('private.notification_events_close(integer)'),('private.worker_retention(boolean)'),('private.worker_storage(text,boolean)'),('private.worker_task(text,jsonb)');
select pg_temp.ok((select count(*)=4 from tl_g1 l join pg_proc p on p.oid=to_regprocedure(l.sig) where p.proconfig=array['search_path=""','lock_timeout=3s']),'the four functions of track G1 that write carry search_path and lock_timeout 3s');
-- Track G2 (support-push-email) adds exactly two functions that write, each with the same 3 s (its three replaced functions are in the list above and have it again).
create temp table tl_g2(sig text primary key);
insert into tl_g2 values('private.emit_support_staff_notice(uuid,uuid,uuid,uuid)'),('private.platform_support_operator(uuid,boolean)');
select pg_temp.ok((select count(*)=2 from tl_g2 l join pg_proc p on p.oid=to_regprocedure(l.sig) where p.proconfig=array['search_path=""','lock_timeout=3s']),'the two functions of track G2 that write carry search_path and lock_timeout 3s');
-- Staff permissions (20261231140000) adds exactly three functions that write, each with the same 3 s.
create temp table tl_staff(sig text primary key);
insert into tl_staff values('private.staff_command(text,uuid,jsonb)'),('private.staff_invitation_preview(text)'),('private.accept_staff_invitation(text)');
select pg_temp.ok((select count(*)=3 from tl_staff l join pg_proc p on p.oid=to_regprocedure(l.sig) where p.proconfig=array['search_path=""','lock_timeout=3s']),'the three staff functions that write carry search_path and lock_timeout 3s');
select pg_temp.ok((select count(*)=85 from pg_proc p where p.proconfig::text ~ 'lock_timeout') and not exists(select 1 from pg_proc p where p.proconfig::text ~ 'lock_timeout' and p.oid not in (select to_regprocedure(sig) from tl_listed union all select to_regprocedure(sig) from tl_g1 union all select to_regprocedure(sig) from tl_g2 union all select to_regprocedure(sig) from tl_staff union all select unnest(array['private.rate_limit_take(text,integer,bigint)','private.rate_limit_release(text)','private.lesson_video_begin(uuid,uuid)','private.lesson_video_link(uuid,uuid)','private.lesson_video_progress()','private.lesson_video_remove(uuid,uuid)'])::regprocedure)),'no other function in the database carries a lock_timeout: the 70 of this track, the 4 of track G1, the 2 of track G2, the 3 staff functions, the 2 rate-limit functions and the 4 lesson-video functions that write');
select pg_temp.ok((select bool_and(p.prosecdef) from tl_listed l join pg_proc p on p.oid=to_regprocedure(l.sig)),'all 70 are security definer');
select pg_temp.ok((select count(*)=0 from pg_proc p where p.proname in ('set_student_stage_preference','website_command','review_website_resource') and p.proconfig::text ~ 'lock_timeout'),'the three closed stage and website functions are left for the stage feature');
select pg_temp.ok((select count(*)=0 from pg_proc p where p.pronamespace='public'::regnamespace and p.proconfig::text ~ 'lock_timeout'),'no public wrapper carries it: the private function it calls does the waiting');
select pg_temp.ok(private.notification_fanout_limit()=200,'the one named constant is 200');
select pg_temp.ok(not exists(select 1 from pg_roles r where r.rolconfig::text ~ 'timeout' and r.rolname in ('service_role','authenticated','anon','authenticator')),'no role setting was changed by the migration (the worker bound is in the worker)');

-- ===== 2. The md5 of the eleven new or replaced functions (as pg_get_functiondef prints them, with the lock_timeout line where they have it) =====
create temp table tl_md5(sig text primary key,md5 text not null);
insert into tl_md5 values
  ('private.emit_class_started(uuid)','dd051a551016e98466cd363a22cba51d'),
  ('private.emit_group_joining_notice(uuid,uuid)','02737f61610e65e872bc584c459dab69'),
  ('private.emit_notification(text,text,uuid,uuid,uuid[])','7281c13d8ab81c247885135970503c03'),
  ('private.notification_announced(text,text,uuid)','ecbe1f0bce626e8218126591cebbd19b'),
  ('private.notification_business_event()','341eed6edc6ca04d29794d22a4ac2702'),
  ('private.notification_fanout_drain(integer,numeric)','67ff757abc356e4f5101df2fbf8ae873'),
  ('private.notification_fanout_enqueue(text,text,text,uuid,uuid,text,uuid,uuid,bigint)','3eb48d121cc84ac2d92deabe2300fc68'),
  ('private.notification_fanout_large(text,uuid)','1ecf414856be6a9c61c719e8b9e537d1'),
  ('private.notification_fanout_limit()','fa4a3889248a06a13f3146862482d217'),
  ('private.notification_release_pushes(integer)','afb337edc641ef3695b4336d9ac2560a'),
  ('private.notification_worker(text,jsonb)','372d2ad72475166f66e19c9c6c25256f'); -- replaced by track G1 (20261222120000_worker_retention.sql; supabase/tests/worker-retention.sql pins it too); this track's own md5 was 77b117040b625955d3f011197418bea0
select pg_temp.ok((select count(*)=11 from tl_md5 t where t.md5=(select md5(replace(pg_get_functiondef(to_regprocedure(t.sig)),chr(13),'')))),'the eleven new or replaced functions have exactly their pinned md5');

-- ===== 3. Closed: the job table, the new functions =====
select pg_temp.ok((select relrowsecurity from pg_class where oid='private.notification_fanout_jobs'::regclass),'the job table has row level security');
select pg_temp.ok(not has_table_privilege('authenticated','private.notification_fanout_jobs','select') and not has_table_privilege('anon','private.notification_fanout_jobs','select') and not has_table_privilege('authenticated','private.notification_fanout_jobs','insert'),'no client role can read or write the job table');
select pg_temp.ok((select count(*)=0 from pg_policy where polrelid='private.notification_fanout_jobs'::regclass),'the job table has no policy');
select pg_temp.ok((select bool_and(not has_function_privilege(r,p.oid,'execute')) from pg_proc p,unnest(array['anon','authenticated']) r where p.pronamespace='private'::regnamespace and p.proname in ('notification_fanout_limit','notification_fanout_large','notification_announced','notification_fanout_enqueue','notification_fanout_drain','notification_release_pushes')),'no client role can run any of the six new functions');
select pg_temp.ok(not has_function_privilege('authenticated','public.notification_worker(text,jsonb)','execute') and has_function_privilege('service_role','public.notification_worker(text,jsonb)','execute'),'the worker entry stays server only');

-- ===== 4. Fan-out: a course publish at or below the limit is inline; above it, one job and the drain =====
insert into public.organizations(id,name,slug) values('a0000000-0000-0000-0000-000000000001','Synthetic fan-out','tl-fanout');
insert into public.organization_memberships(organization_id,user_id,role,status,joined_at) values('a0000000-0000-0000-0000-000000000001','10000000-0000-0000-0000-000000000001','owner','active',now());
create temp table tl_students as select gen_random_uuid() id,g n from generate_series(1,212) g;
alter table tl_students add primary key(id);
insert into public.profiles(id,display_name,status) select id,'TL student '||n,'active' from tl_students;
-- a small course (3 students) and a large one (212 students); each has 2 lessons, so that "one notice per student, not per lesson" is visible
insert into public.courses(id,organization_id,title,slug,status,visibility,created_by) values
 ('a0000000-0000-0000-0000-0000000000a1','a0000000-0000-0000-0000-000000000001','TL small','tl-small','draft','private','10000000-0000-0000-0000-000000000001'),
 ('a0000000-0000-0000-0000-0000000000a2','a0000000-0000-0000-0000-000000000001','TL large','tl-large','draft','private','10000000-0000-0000-0000-000000000001');
insert into public.course_modules(id,course_id,title,position) values
 ('a0000000-0000-0000-0000-0000000000b1','a0000000-0000-0000-0000-0000000000a1','M',0),('a0000000-0000-0000-0000-0000000000b2','a0000000-0000-0000-0000-0000000000a2','M',0);
insert into public.lessons(id,module_id,title,position,status) values
 ('a0000000-0000-0000-0000-0000000000c1','a0000000-0000-0000-0000-0000000000b1','L1',0,'published'),('a0000000-0000-0000-0000-0000000000c2','a0000000-0000-0000-0000-0000000000b1','L2',1,'published'),
 ('a0000000-0000-0000-0000-0000000000c3','a0000000-0000-0000-0000-0000000000b2','L1',0,'published'),('a0000000-0000-0000-0000-0000000000c4','a0000000-0000-0000-0000-0000000000b2','L2',1,'published');
insert into public.course_offerings(id,course_id,name,delivery_mode,status) values
 ('a0000000-0000-0000-0000-0000000000d1','a0000000-0000-0000-0000-0000000000a1','R','scheduled','active'),('a0000000-0000-0000-0000-0000000000d2','a0000000-0000-0000-0000-0000000000a2','R','scheduled','active');
alter table public.enrollments disable trigger user;
insert into public.enrollments(offering_id,user_id,status,enrolled_at) select 'a0000000-0000-0000-0000-0000000000d1',id,'active',now()-interval '1 day' from tl_students where n<=3;
insert into public.enrollments(offering_id,user_id,status,enrolled_at) select 'a0000000-0000-0000-0000-0000000000d2',id,'active',now()-interval '1 day' from tl_students;
alter table public.enrollments enable trigger user;
select pg_temp.ok(not private.notification_fanout_large('course','a0000000-0000-0000-0000-0000000000a1') and private.notification_fanout_large('course','a0000000-0000-0000-0000-0000000000a2'),'3 students are inline, 212 are large');

update public.courses set status='published' where id='a0000000-0000-0000-0000-0000000000a1';
select pg_temp.ok((select count(*)=1 from private.notification_events where event_key='course-publish:a0000000-0000-0000-0000-0000000000a1'),'inline: one event for the course publish, not one per lesson');
select pg_temp.ok((select count(*)=3 and count(distinct n.recipient_id)=3 from public.notifications n join private.notification_events e on e.id=n.event_id where e.event_key='course-publish:a0000000-0000-0000-0000-0000000000a1'),'inline: one notice per student (3 students, 2 lessons, 3 notices)');
select pg_temp.ok((select count(*)=0 from private.notification_fanout_jobs where source_id='a0000000-0000-0000-0000-0000000000a1'),'inline: no job row');

update public.courses set status='published' where id='a0000000-0000-0000-0000-0000000000a2';
select pg_temp.ok((select count(*)=1 and min(status)='pending' from private.notification_fanout_jobs where source_id='a0000000-0000-0000-0000-0000000000a2'),'large: the teacher''s transaction wrote one pending job row');
select pg_temp.ok((select count(*)=0 from private.notification_events where event_key='course-publish:a0000000-0000-0000-0000-0000000000a2'),'large: and no notice and no event yet');
create temp table tl_d1 as select private.notification_fanout_drain(1,5) r;
select pg_temp.ok((select (r->>'batches')::integer=1 from tl_d1) and (select count(*)=200 from public.notifications n join private.notification_events e on e.id=n.event_id where e.event_key='course-publish:a0000000-0000-0000-0000-0000000000a2'),'the first drain batch writes 200 notices');
select pg_temp.ok((select status='pending' and batches=1 from private.notification_fanout_jobs where source_id='a0000000-0000-0000-0000-0000000000a2'),'the job is still pending after a full batch');
create temp table tl_d2 as select private.notification_fanout_drain() r;
select pg_temp.ok((select (r->>'finished')::integer=1 from tl_d2) and (select count(*)=212 and count(distinct n.recipient_id)=212 from public.notifications n join private.notification_events e on e.id=n.event_id where e.event_key='course-publish:a0000000-0000-0000-0000-0000000000a2'),'the second batch finishes the job: 212 notices, 212 different students');
select pg_temp.ok((select status='done' and batches=2 from private.notification_fanout_jobs where source_id='a0000000-0000-0000-0000-0000000000a2'),'the job is done after two batches');
create temp table tl_d3 as select private.notification_fanout_drain() r;
select pg_temp.ok((select (r->>'batches')::integer=0 from tl_d3) and (select count(*)=212 from public.notifications n join private.notification_events e on e.id=n.event_id where e.event_key='course-publish:a0000000-0000-0000-0000-0000000000a2'),'draining again adds nothing');
-- safe to drain twice even when a batch is replayed: put the job back and run it again; the notice key makes every write a no-op
update private.notification_fanout_jobs set status='pending',after_user=null,finished_at=null where source_id='a0000000-0000-0000-0000-0000000000a2';
select private.notification_fanout_drain(10,5);
select pg_temp.ok((select count(*)=212 from public.notifications n join private.notification_events e on e.id=n.event_id where e.event_key='course-publish:a0000000-0000-0000-0000-0000000000a2'),'a replayed job duplicates nothing (on conflict do nothing on the notice key)');

-- ===== 5. A lesson is announced once, and so is a course =====
update public.lessons set status='draft' where id in ('a0000000-0000-0000-0000-0000000000c1','a0000000-0000-0000-0000-0000000000c2');
update public.lessons set status='published' where id in ('a0000000-0000-0000-0000-0000000000c1','a0000000-0000-0000-0000-0000000000c2');
update public.lessons set status='draft' where id in ('a0000000-0000-0000-0000-0000000000c1','a0000000-0000-0000-0000-0000000000c2');
update public.lessons set status='published' where id in ('a0000000-0000-0000-0000-0000000000c1','a0000000-0000-0000-0000-0000000000c2');
update public.courses set status='draft' where id='a0000000-0000-0000-0000-0000000000a1';
update public.courses set status='published' where id='a0000000-0000-0000-0000-0000000000a1';
-- The course publish announced lesson 1 (the first published lesson, once for all students); lesson 2 is announced by its own first publish after that: two events, each student has
-- two notices, and no further toggle adds one (before: every toggle added one per student).
select pg_temp.ok((select count(*)=6 and count(distinct e.id)=2 from public.notifications n join private.notification_events e on e.id=n.event_id where e.event_type='lesson_published' and e.organization_id='a0000000-0000-0000-0000-000000000001' and n.recipient_id in (select id from tl_students where n<=3) and e.resource_id in ('a0000000-0000-0000-0000-0000000000c1','a0000000-0000-0000-0000-0000000000c2')),'unpublish and publish again, twice, and a course re-publish: no notice is added (it was one per student each time)');
select pg_temp.ok((select count(*)=1 from private.notification_events where event_key='course-publish:a0000000-0000-0000-0000-0000000000a1'),'a course publish after an unpublish does not announce again');

-- ===== 6. One "account approved" per enrollment, on its first approval only =====
insert into public.profiles(id,display_name,status) values('a0000000-0000-0000-0000-0000000000e1','TL approved','active');
insert into public.enrollments(id,offering_id,user_id,status,enrolled_at) values('a0000000-0000-0000-0000-0000000000f1','a0000000-0000-0000-0000-0000000000d1','a0000000-0000-0000-0000-0000000000e1','invited',now()-interval '1 day');
update public.enrollments set status='active' where id='a0000000-0000-0000-0000-0000000000f1';
update public.enrollments set status='suspended' where id='a0000000-0000-0000-0000-0000000000f1';
update public.enrollments set status='active' where id='a0000000-0000-0000-0000-0000000000f1';
update public.enrollments set status='suspended' where id='a0000000-0000-0000-0000-0000000000f1';
update public.enrollments set status='active' where id='a0000000-0000-0000-0000-0000000000f1';
select pg_temp.ok((select count(*)=1 from private.notification_events where event_type='account_approved' and resource_id='a0000000-0000-0000-0000-0000000000f1'),'approved, suspended, reactivated twice: one "account approved" event');
select pg_temp.ok((select count(*)=1 from public.notifications n join private.notification_events e on e.id=n.event_id where e.event_type='account_approved' and e.resource_id='a0000000-0000-0000-0000-0000000000f1'),'and one notice');

select count(*)::integer time_limits_fanout_tests from tl_results;
rollback;
