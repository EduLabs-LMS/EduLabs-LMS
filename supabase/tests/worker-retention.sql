-- Disposable local PostgreSQL only; every change rolls back. Migration 20261222120000_worker_retention.sql (FIX_LIST A7-03, A7-04, A7-05, A7-08, A7-09, A7-10, A7-16; track G1).
-- Pins the new and replaced functions (md5, SET clauses, closed grants) and checks, with small synthetic data: a notice that opens nothing is not current and is not counted (A7-10, a lesson
-- unpublished, an enrollment suspended and reactivated), the count action and the list agree and carry the same link as notification_link, the stored "closed" flag (A7-03), the claim
-- takes up to 200 and a call with again=true skips the housekeeping (A7-04), release and finish for 401 and 403 (A7-08), the weekly retention (A7-09: what goes, what stays, bounded
-- batches, once a week, in more than one call when it is big), the storage cleanup list (A7-16: report mode changes nothing, apply mode claims, orphans are only counted, the exam list) and the
-- worker's counts. The timing is scripts/notification-bell-proof.cjs; two workers at once is scripts/worker-retention-concurrency.cjs.
begin;
create temp table wr_results(name text primary key);grant select,insert on wr_results to authenticated,anon,service_role;
create function pg_temp.ok(v boolean,label text) returns void language plpgsql as $$begin if v is distinct from true then raise exception 'FAILED %',label; end if; insert into pg_temp.wr_results values(label); end$$;
create function pg_temp.claim(n integer) returns void language sql as $$select set_config('request.jwt.claims',jsonb_build_object('iss','https://gmvouqgjbtbkbhrdruzu.supabase.co/auth/v1','aud','authenticated','role','authenticated','sub','10000000-0000-0000-0000-'||lpad(n::text,12,'0'))::text,true)$$;
create function pg_temp.denied(sql text,code text,label text) returns void language plpgsql as $$declare caught text;begin begin execute sql;exception when others then get stacked diagnostics caught=returned_sqlstate;end;perform pg_temp.ok(caught is not distinct from code,label||coalesce(' ['||caught||']',' [no error]'));end$$;

-- ===== 1. Pins: SET clauses, md5, closed grants =====
select pg_temp.ok((select count(*)=6 from pg_proc p where p.pronamespace='private'::regnamespace and p.proname in ('notification_command','notification_worker','notification_events_close','worker_retention','worker_storage','worker_task')
  and p.proconfig=array['search_path=""','lock_timeout=3s']),'the six functions that write carry exactly search_path and lock_timeout 3s (the two replaced ones had it before and have it again)');
select pg_temp.ok((select count(*)=7 from pg_proc p where p.pronamespace='private'::regnamespace and p.proname in ('notification_current','notification_visible','notification_link','notification_opens','notice_lesson_link','worker_stats','notification_announced')
  and p.proconfig=array['search_path=""']),'the read-only functions carry search_path only');
select pg_temp.ok((select proconfig=array['search_path=""'] from pg_proc where oid='public.worker_task(text,jsonb)'::regprocedure),'the public wrapper carries search_path only (the private function waits)');
select pg_temp.ok((select count(*)=0 from pg_proc p where p.pronamespace='public'::regnamespace and p.proconfig::text ~ 'lock_timeout'),'no public wrapper carries a lock_timeout');
-- 20261231160000 (R2 storage): private.worker_storage reads private.object_facts in place of storage.objects; nothing else in it changed.
create temp table wr_md5(sig text primary key,md5 text not null);
insert into wr_md5 values
  ('private.notice_lesson_link(uuid,uuid)','ca399ba72949d667c8f7d01d81f3680a'),
  ('private.notification_command(text,jsonb)','8777d10bdd5a29cfec0bc8bd2bd39955'),
  ('private.notification_current(uuid,uuid)','ad3aaed8ba31290ab91f95fb9109b149'),
  ('private.notification_events_close(integer)','82e292aab2c30579c2f71ce19f92bca7'),
  ('private.notification_link(uuid,uuid)','1185b299f13a3e4eb8c013725b525ec3'),
  ('private.notification_opens(uuid,uuid)','23f02e91ceec25941d774d8a3d38d04f'),
  ('private.notification_visible(uuid,uuid)','a2178500c099f6b012f27d520159b34e'),
  ('private.notification_worker(text,jsonb)','372d2ad72475166f66e19c9c6c25256f'),
  ('private.worker_retention(boolean)','6ccb7cea3e50cf8481a476782a438c41'), -- 20261231200000_rate_limits.sql: 20261231150000's body and the rate-limit step
  ('private.worker_stats()','bde006a2e3c06c17ff0b59bf9d92315b'),
  ('private.worker_storage(text,boolean)','7d4e577d1ef4813979be5ac7005f4a43'),
  ('private.worker_task(text,jsonb)','12584de73caf48b8ae32359e05db9eed');
-- Track G2 (20261223120000_support_push_email.sql) replaced notification_command, notification_link and notification_opens: their pins above are the G2 md5s (supabase/tests/support-push-email.sql pins them too); the G1 md5s were
-- notification_command 40709167642338a1483fb03df8465601, notification_link 8ff8fe4d1c7ea9de4731f69aae9e9d4c, notification_opens de177c3e0e49e16a0a7fce3dac212c5f.
select pg_temp.ok((select count(*)=12 from wr_md5 t where t.md5=(select md5(replace(pg_get_functiondef(to_regprocedure(t.sig)),chr(13),'')))),'the twelve new or replaced functions have exactly their pinned md5');
select pg_temp.ok((select relrowsecurity from pg_class where oid='private.worker_state'::regclass) and not has_table_privilege('authenticated','private.worker_state','select') and not has_table_privilege('service_role','private.worker_state','select')
  and not has_table_privilege('anon','private.worker_state','select') and (select count(*)=0 from pg_policy where polrelid='private.worker_state'::regclass),'the state table has RLS, no policy and no grant for any role');
select pg_temp.ok((select count(*)=2 from private.worker_state where task in ('retention','storage')),'one state row for each job');
select pg_temp.ok((select bool_and(not has_function_privilege(r,p.oid,'execute')) from pg_proc p,unnest(array['anon','authenticated']) r where (p.pronamespace='private'::regnamespace and p.proname in ('notification_events_close','notice_lesson_link','notification_opens','worker_retention','worker_storage','worker_stats','worker_task'))
  or p.oid='public.worker_task(text,jsonb)'::regprocedure),'no client role can run any new function');
select pg_temp.ok(has_function_privilege('service_role','public.worker_task(text,jsonb)','execute') and has_function_privilege('service_role','private.worker_task(text,jsonb)','execute'),'service_role runs worker_task');
select pg_temp.ok(not has_function_privilege('service_role','private.notification_events_close(integer)','execute') and not has_function_privilege('service_role','private.notification_opens(uuid,uuid)','execute'),'service_role cannot call the internal functions directly');
select pg_temp.ok(not has_function_privilege('authenticated','public.notification_worker(text,jsonb)','execute') and has_function_privilege('service_role','public.notification_worker(text,jsonb)','execute'),'the notification worker entry stays server only');
select pg_temp.ok((select count(*)=0 from pg_indexes where indexname='notification_events_open_idx' and indexdef not like '%closed_at IS NULL%'),'the open-events index is partial on closed_at is null');

select set_config('wr.enr',(select id::text from public.enrollments where user_id='10000000-0000-0000-0000-000000000005' and offering_id='60000000-0000-0000-0000-000000000001'),true);
-- ===== 2. A7-10 and A7-03: a notice that opens nothing is not current; the count and the list agree; the link is the same =====
-- Student 5 is enrolled in the seed course (lesson 50000000-...01 is published and has one published part). Two notices: a lesson notice and an "account approved" notice.
insert into private.notification_events(id,event_key,event_type,organization_id,resource_id) values
 ('b1000000-0000-0000-0000-000000000001','wr-lesson-1','lesson_published','20000000-0000-0000-0000-000000000001','50000000-0000-0000-0000-000000000001'),
 ('b1000000-0000-0000-0000-000000000002','wr-approved-1','account_approved','20000000-0000-0000-0000-000000000001',current_setting('wr.enr')::uuid);
insert into public.notifications(event_id,recipient_id,event_type) values
 ('b1000000-0000-0000-0000-000000000001','10000000-0000-0000-0000-000000000005','lesson_published'),
 ('b1000000-0000-0000-0000-000000000002','10000000-0000-0000-0000-000000000005','account_approved');
select set_config('wr.link',(select '/courses/30000000-0000-0000-0000-000000000001/chapters/'||s.id||'?offering=60000000-0000-0000-0000-000000000001' from public.lesson_segments s where s.lesson_id='50000000-0000-0000-0000-000000000001' and s.status='published'),true);
select pg_temp.claim(5);set local role authenticated;
select pg_temp.ok((public.notification_command('count')->>'unread')::int=2,'count: both notices are counted while the lesson opens');
select pg_temp.ok((public.notification_command('list')->>'unread')::int=2 and jsonb_array_length(public.notification_command('list')->'rows')=2,'list: the same two, the same count');
select pg_temp.ok((select r->>'link' from jsonb_array_elements(public.notification_command('list')->'rows') r where r->>'event_type'='lesson_published')=current_setting('wr.link'),'the lesson notice carries the course, part and run link as before');
reset role;
select pg_temp.ok(private.notification_link('b1000000-0000-0000-0000-000000000001','10000000-0000-0000-0000-000000000005')=current_setting('wr.link'),'notification_link gives the same link');
set local role authenticated;
select pg_temp.ok((select r->>'link' from jsonb_array_elements(public.notification_command('list')->'rows') r where r->>'event_type'='account_approved') is null,'"account approved" has no link by design');
select pg_temp.ok((select count(*)=2 from public.notifications),'the table policy shows both');
reset role;
select pg_temp.ok(private.notification_opens('b1000000-0000-0000-0000-000000000001','10000000-0000-0000-0000-000000000005') and private.notification_opens('b1000000-0000-0000-0000-000000000002','10000000-0000-0000-0000-000000000005'),'both open (the informational one stays true)');
set local role authenticated;
reset role;
select pg_temp.ok(not private.notification_opens('b1000000-0000-0000-0000-000000000001','10000000-0000-0000-0000-000000000007'),'for another user the lesson does not open (not enrolled)');
set local role authenticated;
reset role;
select pg_temp.ok(private.notification_link('b1000000-0000-0000-0000-000000000001','10000000-0000-0000-0000-000000000007') is null,'and notification_link refuses another user (the caller must be the user)');
set local role authenticated;
reset role;
-- the lesson goes back to draft
update public.lessons set status='draft' where id='50000000-0000-0000-0000-000000000001';
select pg_temp.claim(5);set local role authenticated;
select pg_temp.ok((public.notification_command('count')->>'unread')::int=1,'lesson unpublished: the notice is not counted');
select pg_temp.ok(jsonb_array_length(public.notification_command('list')->'rows')=1 and (public.notification_command('list')->>'unread')::int=1,'and not listed');
select pg_temp.ok((select count(*)=1 from public.notifications),'and not visible in the table either');
reset role;
select pg_temp.ok(private.notification_link('b1000000-0000-0000-0000-000000000001','10000000-0000-0000-0000-000000000005') is null and not private.notification_opens('b1000000-0000-0000-0000-000000000001','10000000-0000-0000-0000-000000000005'),'opens is exactly "the link is not null"');
set local role authenticated;
reset role;
update public.lessons set status='published' where id='50000000-0000-0000-0000-000000000001';
select pg_temp.claim(5);set local role authenticated;
select pg_temp.ok((public.notification_command('count')->>'unread')::int=2,'published again: counted again (the notice was never closed)');
reset role;
-- the enrollment is suspended
update public.enrollments set status='suspended' where id=current_setting('wr.enr')::uuid;
select pg_temp.claim(5);set local role authenticated;
select pg_temp.ok((public.notification_command('count')->>'unread')::int=1,'enrollment suspended: the lesson notice is not counted');
reset role;
select pg_temp.ok(private.notification_link('b1000000-0000-0000-0000-000000000001','10000000-0000-0000-0000-000000000005') is null,'and has no link');
set local role authenticated;
reset role;
update public.enrollments set status='active' where id=current_setting('wr.enr')::uuid;
update public.enrollments set expires_at=enrolled_at where id=current_setting('wr.enr')::uuid;
select pg_temp.claim(5);set local role authenticated;
select pg_temp.ok((public.notification_command('count')->>'unread')::int=1,'enrollment expired: not counted');
reset role;
update public.enrollments set expires_at=null where id=current_setting('wr.enr')::uuid;
update public.lesson_segments set status='draft' where lesson_id='50000000-0000-0000-0000-000000000001';
select pg_temp.claim(5);set local role authenticated;
select pg_temp.ok((public.notification_command('count')->>'unread')::int=1,'no published part: the notice opens nothing and is not counted');
reset role;
update public.lesson_segments set status='published' where lesson_id='50000000-0000-0000-0000-000000000001';
select pg_temp.claim(5);set local role authenticated;
select pg_temp.ok((public.notification_command('count')->>'unread')::int=2,'back: counted (reactivated enrollment, published lesson and part)');
-- read notices are not counted; the count action refuses extra input shape like the others (data must be an object)
select public.notification_command('read',jsonb_build_object('id',(select n.id from public.notifications n where n.event_type='lesson_published')));
select pg_temp.ok((public.notification_command('count')->>'unread')::int=1,'a read notice is not counted');
select pg_temp.denied($q$select public.notification_command('count','[]'::jsonb)$q$,'23514','count: input that is not an object is refused');
reset role;
set local role anon;
select pg_temp.denied($q$select public.notification_command('count')$q$,'42501','anonymous count denied');
reset role;
select pg_temp.claim(7);set local role authenticated;
select pg_temp.ok((public.notification_command('count')->>'unread')::int=0,'another student counts none of these');
reset role;

-- ===== 3. A7-03: the stored "closed" flag =====
-- A group of the seed course with one online session in 10 minutes; the sweep makes the "starts soon" notice; the session then starts; the close function closes the event.
insert into public.profiles(id,display_name,status) values('b2000000-0000-0000-0000-000000000001','WR group teacher','active');
set local session_replication_role=replica;
insert into public.study_groups(id,offering_id,name,mode,location,created_by) values('b2000000-0000-0000-0000-0000000000a1','60000000-0000-0000-0000-000000000001','WR group','online','','10000000-0000-0000-0000-000000000002');
insert into public.group_memberships(group_id,offering_id,user_id,enrollment_id,starts_at,created_by) values('b2000000-0000-0000-0000-0000000000a1','60000000-0000-0000-0000-000000000001','10000000-0000-0000-0000-000000000005',current_setting('wr.enr')::uuid,now()-interval '1 day','10000000-0000-0000-0000-000000000002');
insert into public.group_sessions(id,group_id,title,starts_at,ends_at,original_starts_at,original_ends_at,mode,created_by,updated_by) values
 ('b2000000-0000-0000-0000-0000000000b1','b2000000-0000-0000-0000-0000000000a1','WR soon',now()+interval '10 minutes',now()+interval '70 minutes',now()+interval '10 minutes',now()+interval '70 minutes','online','10000000-0000-0000-0000-000000000002','10000000-0000-0000-0000-000000000002');
set local session_replication_role=origin;
set local role service_role;
select pg_temp.ok((public.notification_worker('sweep')->>'ok')::boolean and public.notification_worker('sweep') ? 'more' and not (public.notification_worker('sweep')->>'more')::boolean,'the sweep answers ok and more=false when no job is waiting');
reset role;
select pg_temp.ok((select count(*)=1 from private.notification_events where event_type='session_starting' and session_id='b2000000-0000-0000-0000-0000000000b1' and closed_at is null),'the "starts soon" notice exists and is open');
select pg_temp.claim(5);set local role authenticated;
select pg_temp.ok((public.notification_command('count')->>'unread')::int=2,'it is counted while the session is ahead');
reset role;
select pg_temp.ok(private.notification_events_close()=0,'nothing is closed while the session is ahead');
set local session_replication_role=replica;
update public.group_sessions set starts_at=now()-interval '1 minute',ends_at=now()+interval '59 minutes' where id='b2000000-0000-0000-0000-0000000000b1';
set local session_replication_role=origin;
select pg_temp.claim(5);set local role authenticated;
select pg_temp.ok((public.notification_command('count')->>'unread')::int=1,'the session has started: not counted (live)');
reset role;
select pg_temp.ok(private.notification_events_close()=1,'the close function closes the one event whose session started');
select pg_temp.ok((select closed_at is not null from private.notification_events where event_type='session_starting' and session_id='b2000000-0000-0000-0000-0000000000b1'),'and the flag is stored');
select pg_temp.ok(private.notification_events_close()=0,'closing is done once');
select pg_temp.ok(not private.notification_current((select id from private.notification_events where event_type='session_starting' and session_id='b2000000-0000-0000-0000-0000000000b1'),'10000000-0000-0000-0000-000000000005'),'a closed event is not current for anyone');
select pg_temp.claim(5);set local role authenticated;
select pg_temp.ok((public.notification_command('count')->>'unread')::int=1 and (public.notification_command('list')->>'unread')::int=1,'the count and the list skip the closed event');
reset role;
-- a class-started notice is closed a day after the class ended, not before
insert into private.notification_events(id,event_key,event_type,organization_id,resource_id,session_id,created_at) values
 ('b3000000-0000-0000-0000-000000000001','wr-class-over','class_started','20000000-0000-0000-0000-000000000001','b2000000-0000-0000-0000-0000000000a1','b2000000-0000-0000-0000-0000000000b1',now()-interval '3 hours');
select pg_temp.ok(private.notification_events_close()=0,'a class-started notice is not closed while its session has not ended a day ago');
set local session_replication_role=replica;
update public.group_sessions set starts_at=now()-interval '3 days',ends_at=now()-interval '2 days' where id='b2000000-0000-0000-0000-0000000000b1';
set local session_replication_role=origin;
select pg_temp.ok(private.notification_events_close()=1,'two days after it ended: the class-started notice is closed');
select pg_temp.ok((select closed_at is not null from private.notification_events where id='b3000000-0000-0000-0000-000000000001'),'and the class-started flag is stored');
-- a revoked event is untouched by the close function (it has revoked_at already)
insert into private.notification_events(id,event_key,event_type,organization_id,resource_id,session_id,revoked_at) values
 ('b3000000-0000-0000-0000-000000000002','wr-revoked','session_details','20000000-0000-0000-0000-000000000001','b2000000-0000-0000-0000-0000000000a1','b2000000-0000-0000-0000-0000000000b1',now());
select pg_temp.ok(private.notification_events_close()=0,'a revoked event is not touched');

-- ===== 4. A7-04, A7-08: the claim, again, release, finish =====
create temp table wr_people as select gen_random_uuid() id,g n from generate_series(1,205) g;
alter table wr_people add primary key(id);
insert into public.profiles(id,display_name,status) select id,'WR person '||n,'active' from wr_people;
insert into private.notification_events(id,event_key,event_type,organization_id,resource_id) values('b4000000-0000-0000-0000-000000000001','wr-approved-many','account_approved','20000000-0000-0000-0000-000000000001',current_setting('wr.enr')::uuid);
insert into public.notifications(event_id,recipient_id,event_type) select 'b4000000-0000-0000-0000-000000000001',id,'account_approved' from wr_people;
insert into private.push_subscriptions(user_id,endpoint,p256dh,auth) select id,'https://fcm.googleapis.com/fcm/send/wr-'||n,'p','a' from wr_people;
insert into private.notification_deliveries(notification_id,subscription_id) select n.id,s.id from public.notifications n join private.push_subscriptions s on s.user_id=n.recipient_id where n.event_id='b4000000-0000-0000-0000-000000000001';
set local role service_role;
create temp table wr_claim1 as select public.notification_worker('claim') r;
reset role;
select pg_temp.ok((select jsonb_array_length(r)=200 from wr_claim1),'a claim without a limit takes 200 (the batch of A7-04)');
select pg_temp.ok((select count(*)=200 and min(attempts)=1 from private.notification_deliveries where status='leased'),'200 are leased, one attempt each');
-- the housekeeping: a delivery whose subscription went inactive is cancelled by a claim, and left alone by a claim with again=true
update private.push_subscriptions set active=false where endpoint='https://fcm.googleapis.com/fcm/send/wr-205';
set local role service_role;
create temp table wr_claim2 as select public.notification_worker('claim','{"limit":3,"again":true}') r;
reset role;
select pg_temp.ok((select jsonb_array_length(r)=3 from wr_claim2),'again=true with limit 3 takes 3 of the 5 left (one of them has an inactive subscription: it is claimed, the check at send time cancels it)') ;
select pg_temp.ok((select count(*)=0 from private.notification_deliveries d join private.push_subscriptions s on s.id=d.subscription_id where s.endpoint='https://fcm.googleapis.com/fcm/send/wr-205' and d.status='cancelled'),'again=true did no housekeeping: nothing was cancelled by it');
set local role service_role;
create temp table wr_claim3 as select public.notification_worker('claim','{"limit":500}') r;
reset role;
select pg_temp.ok((select jsonb_array_length(r)<=2 from wr_claim3),'the limit is capped at 200 and what is left is claimed');
select pg_temp.ok((select count(*)=1 from private.notification_deliveries d join private.push_subscriptions s on s.id=d.subscription_id where s.endpoint='https://fcm.googleapis.com/fcm/send/wr-205' and d.status='cancelled'),'a normal claim (no again) does the housekeeping: the delivery of the inactive subscription is cancelled');
-- release: give three leased deliveries back
create temp table wr_three as select d.id,d.lease_token from private.notification_deliveries d where d.status='leased' order by d.id limit 3;
grant select on wr_three to service_role;
set local role service_role;
create temp table wr_rel as select public.notification_worker('release',jsonb_build_object('seconds',120,'items',(select jsonb_agg(jsonb_build_object('id',id,'lease',lease_token)) from wr_three))) r;
reset role;
select pg_temp.ok((select (r->>'released')::int=3 from wr_rel),'release gives three deliveries back');
select pg_temp.ok((select count(*)=3 and min(d.attempts)=1 and max(d.attempts)=1 and bool_and(d.lease_token is null) and bool_and(d.status='pending') and bool_and(d.next_attempt_at>clock_timestamp()+interval '100 seconds' and d.next_attempt_at<clock_timestamp()+interval '140 seconds') from private.notification_deliveries d join wr_three t on t.id=d.id),'they are pending again, the attempt stays counted, due in 120 seconds');
set local role service_role;
select pg_temp.ok((public.notification_worker('release',jsonb_build_object('items',(select jsonb_agg(jsonb_build_object('id',id,'lease',lease_token)) from wr_three)))->>'released')::int=0,'a lease that was already given back releases nothing');
select pg_temp.denied($q$select public.notification_worker('release','{"items":"x"}')$q$,'23514','release: items must be a list');
reset role;
-- finish: 401 and 403 are not permanent failures, 400, 404, 410 and 413 are, 2xx is sent, 429 and 500 wait
create temp table wr_ten as select d.id,d.lease_token,row_number() over(order by d.id) rn from private.notification_deliveries d where d.status='leased' order by d.id limit 8;
grant select on wr_ten to service_role;
set local role service_role;
select public.notification_worker('finish',jsonb_build_object('id',t.id,'lease',t.lease_token,'status',(array[401,403,400,404,410,413,201,500])[t.rn])) from wr_ten t;
reset role;
select pg_temp.ok((select string_agg(d.status,',' order by t.rn)='pending,pending,failed,failed,failed,failed,sent,pending' from private.notification_deliveries d join wr_ten t on t.id=d.id),'finish: 401 and 403 and 500 stay pending; 400, 404, 410 and 413 are failed; 201 is sent');
select pg_temp.ok((select count(*)=2 from private.notification_deliveries d join wr_ten t on t.id=d.id join private.push_subscriptions s on s.id=d.subscription_id where t.rn in (4,5) and not s.active),'404 and 410 still switch the subscription off');
select pg_temp.ok((select count(*)=0 from private.notification_deliveries d join wr_ten t on t.id=d.id join private.push_subscriptions s on s.id=d.subscription_id where t.rn in (1,2) and not s.active),'401 and 403 do not');
set local role service_role;
select pg_temp.denied($q$select public.notification_worker('nothing','{}')$q$,'23514','an unknown action is still refused');
reset role;

-- ===== 5. A7-09: retention =====
-- The suite's own notices so far are young; the tables were empty in the seed. Eight notices of user 6, built to cover every rule:
--   n1 read, 100 days: goes (with its sent delivery d1, and then the inactive subscription s1 that only d1 held)
--   n2 unread, 100 days: stays (only read notices go at 90 days); its failed delivery d4 goes at 14 days, and then the inactive subscription s4 that only d4 held
--   n3 unread, 400 days: goes (the 365-day bound)
--   n4 event closed 2 days ago, notice 3 days old, with a delivery d5 still pending: waits
--   n5 event revoked 2 days ago, notice 3 days old: stays (20261231150000: notices go by age alone)
--   n6 event closed 1 hour ago: stays (a day of grace)
--   n7 read, 10 days, with a sent delivery d2: stays (the delivery is under 14 days old)
--   n8 unread, 3 days, with a pending delivery d3 on an inactive 10-day subscription s2: stays, and s2 stays
insert into private.notification_events(id,event_key,event_type,organization_id,resource_id,revoked_at,closed_at) values
 ('b5000000-0000-0000-0000-000000000001','wr-r-oldread','account_approved','20000000-0000-0000-0000-000000000001',current_setting('wr.enr')::uuid,null,null),
 ('b5000000-0000-0000-0000-000000000002','wr-r-oldunread','account_approved','20000000-0000-0000-0000-000000000001','b5100000-0000-0000-0000-000000000002',null,null),
 ('b5000000-0000-0000-0000-000000000003','wr-r-ancient','account_approved','20000000-0000-0000-0000-000000000001','b5100000-0000-0000-0000-000000000003',null,null),
 ('b5000000-0000-0000-0000-000000000004','wr-r-closed','session_starting','20000000-0000-0000-0000-000000000001','b2000000-0000-0000-0000-0000000000a1',null,now()-interval '2 days'),
 ('b5000000-0000-0000-0000-000000000005','wr-r-revoked','session_details','20000000-0000-0000-0000-000000000001','b2000000-0000-0000-0000-0000000000a1',now()-interval '2 days',null),
 ('b5000000-0000-0000-0000-000000000006','wr-r-closed-new','session_starting','20000000-0000-0000-0000-000000000001','b2000000-0000-0000-0000-0000000000a1',null,now()-interval '1 hour'),
 ('b5000000-0000-0000-0000-000000000007','wr-r-youngread','account_approved','20000000-0000-0000-0000-000000000001','b5100000-0000-0000-0000-000000000007',null,null),
 ('b5000000-0000-0000-0000-000000000008','wr-r-pending','account_approved','20000000-0000-0000-0000-000000000001','b5100000-0000-0000-0000-000000000008',null,null);
insert into public.notifications(id,event_id,recipient_id,event_type,created_at,read_at) values
 ('b6000000-0000-0000-0000-000000000001','b5000000-0000-0000-0000-000000000001','10000000-0000-0000-0000-000000000006','account_approved',now()-interval '100 days',now()-interval '99 days'),
 ('b6000000-0000-0000-0000-000000000002','b5000000-0000-0000-0000-000000000002','10000000-0000-0000-0000-000000000006','account_approved',now()-interval '100 days',null),
 ('b6000000-0000-0000-0000-000000000003','b5000000-0000-0000-0000-000000000003','10000000-0000-0000-0000-000000000006','account_approved',now()-interval '400 days',null),
 ('b6000000-0000-0000-0000-000000000004','b5000000-0000-0000-0000-000000000004','10000000-0000-0000-0000-000000000006','session_starting',now()-interval '3 days',null),
 ('b6000000-0000-0000-0000-000000000005','b5000000-0000-0000-0000-000000000005','10000000-0000-0000-0000-000000000006','session_details',now()-interval '3 days',null),
 ('b6000000-0000-0000-0000-000000000006','b5000000-0000-0000-0000-000000000006','10000000-0000-0000-0000-000000000006','session_starting',now()-interval '3 days',null),
 ('b6000000-0000-0000-0000-000000000007','b5000000-0000-0000-0000-000000000007','10000000-0000-0000-0000-000000000006','account_approved',now()-interval '10 days',now()-interval '9 days'),
 ('b6000000-0000-0000-0000-000000000008','b5000000-0000-0000-0000-000000000008','10000000-0000-0000-0000-000000000006','account_approved',now()-interval '3 days',null);
insert into private.push_subscriptions(id,user_id,endpoint,p256dh,auth,active,updated_at) values
 ('b7000000-0000-0000-0000-000000000001','10000000-0000-0000-0000-000000000006','https://fcm.googleapis.com/fcm/send/wr-r-s1','p','a',false,now()-interval '40 days'),
 ('b7000000-0000-0000-0000-000000000002','10000000-0000-0000-0000-000000000006','https://fcm.googleapis.com/fcm/send/wr-r-s2','p','a',false,now()-interval '10 days'),
 ('b7000000-0000-0000-0000-000000000003','10000000-0000-0000-0000-000000000006','https://fcm.googleapis.com/fcm/send/wr-r-s3','p','a',true,now()-interval '40 days'),
 ('b7000000-0000-0000-0000-000000000004','10000000-0000-0000-0000-000000000006','https://fcm.googleapis.com/fcm/send/wr-r-s4','p','a',false,now()-interval '40 days');
insert into private.notification_deliveries(id,notification_id,subscription_id,status) values
 ('b8000000-0000-0000-0000-000000000001','b6000000-0000-0000-0000-000000000001','b7000000-0000-0000-0000-000000000001','sent'),
 ('b8000000-0000-0000-0000-000000000002','b6000000-0000-0000-0000-000000000007','b7000000-0000-0000-0000-000000000003','sent'),
 ('b8000000-0000-0000-0000-000000000003','b6000000-0000-0000-0000-000000000008','b7000000-0000-0000-0000-000000000002','pending'),
 ('b8000000-0000-0000-0000-000000000004','b6000000-0000-0000-0000-000000000002','b7000000-0000-0000-0000-000000000004','failed'),
 ('b8000000-0000-0000-0000-000000000005','b6000000-0000-0000-0000-000000000004','b7000000-0000-0000-0000-000000000003','pending');
insert into private.support_requests(actor_id,request_id,fingerprint,result,created_at) values
 ('10000000-0000-0000-0000-000000000005','b9000000-0000-0000-0000-000000000001','x','{}'::jsonb,now()-interval '2 days'),
 ('10000000-0000-0000-0000-000000000005','b9000000-0000-0000-0000-000000000002','x','{}'::jsonb,now()-interval '1 hour');
select set_config('wr.events',(select count(*) from private.notification_events)::text,true);
select set_config('wr.notices',(select count(*) from public.notifications)::text,true);
select set_config('wr.tickets',(select count(*) from public.support_tickets)::text,true);
set local role authenticated;
select pg_temp.denied($q$select public.worker_task('retention','{}')$q$,'42501','a client role cannot run the worker task');
reset role;
set local role service_role;
create temp table wr_ret1 as select public.worker_task('retention','{}') r;
reset role;
select pg_temp.ok((select (r->>'ran')::boolean and (r->>'finished')::boolean from wr_ret1),'retention ran and finished in one call');
select pg_temp.ok((select (r#>>'{deleted,deliveries}')::int=2 and (r#>>'{deleted,notices}')::int=2 and (r#>>'{deleted,supportRequests}')::int=1 and (r#>>'{deleted,subscriptions}')::int=2 from wr_ret1),'the answer counts 2 deliveries, 2 notices, 1 support request and 2 subscriptions');
select pg_temp.ok((select count(*)=0 from public.notifications where id in ('b6000000-0000-0000-0000-000000000001','b6000000-0000-0000-0000-000000000003')),'gone: the read notice over 90 days and the one over 365 days');
select pg_temp.ok((select count(*)=6 from public.notifications where id in ('b6000000-0000-0000-0000-000000000005','b6000000-0000-0000-0000-000000000002','b6000000-0000-0000-0000-000000000004','b6000000-0000-0000-0000-000000000006','b6000000-0000-0000-0000-000000000007','b6000000-0000-0000-0000-000000000008')),'kept: the unread one under 365 days, the one with a pending delivery, the closed-an-hour-ago one, the young read one, the young unread one');
select pg_temp.ok((select count(*)=3 from private.notification_deliveries where id in ('b8000000-0000-0000-0000-000000000002','b8000000-0000-0000-0000-000000000003','b8000000-0000-0000-0000-000000000005')) and (select count(*)=0 from private.notification_deliveries where id in ('b8000000-0000-0000-0000-000000000001','b8000000-0000-0000-0000-000000000004')),'deliveries: the two finished ones over 14 days went; the young and the pending ones stayed');
select pg_temp.ok((select count(*)=2 from private.push_subscriptions where id in ('b7000000-0000-0000-0000-000000000002','b7000000-0000-0000-0000-000000000003')) and (select count(*)=0 from private.push_subscriptions where id in ('b7000000-0000-0000-0000-000000000001','b7000000-0000-0000-0000-000000000004')),'subscriptions: the two inactive ones over 30 days with nothing left went; the 10-day inactive one with a pending delivery and the active one stayed');
select pg_temp.ok((select count(*)=1 from private.support_requests where request_id='b9000000-0000-0000-0000-000000000002') and (select count(*)=0 from private.support_requests where request_id='b9000000-0000-0000-0000-000000000001'),'support_requests: the one over a day went');
select pg_temp.ok((select count(*)::text=current_setting('wr.events') from private.notification_events),'no event was deleted (they are the announced-once memory)');
select pg_temp.ok((select count(*)::text=current_setting('wr.tickets') from public.support_tickets),'no ticket was touched');
select pg_temp.ok((select last_finished_at is not null and not in_progress and (result->>'notices')::int=2 from private.worker_state where task='retention'),'the state row says the pass finished, with its counts');
set local role service_role;
select pg_temp.ok((public.worker_task('retention','{}')->>'reason')='not_due' and not (public.worker_task('retention','{}')->>'ran')::boolean,'once a week: a second call the same day does nothing');
select pg_temp.ok((public.worker_task('retention','{"force":true}')->>'ran')::boolean,'unless forced');
reset role;
update private.worker_state set last_finished_at=now()-interval '8 days' where task='retention';
set local role service_role;
select pg_temp.ok((public.worker_task('retention','{}')->>'ran')::boolean,'after a week it is due again');
reset role;
-- a big pass: 2,500 old read notices take three calls of one batch each (20261231150000: a call is one short transaction) and are all counted
insert into private.notification_events(event_key,event_type,organization_id,resource_id) select 'wr-big-'||g,'account_approved','20000000-0000-0000-0000-000000000001',gen_random_uuid() from generate_series(1,2500) g;
insert into public.notifications(event_id,recipient_id,event_type,created_at,read_at) select e.id,'10000000-0000-0000-0000-000000000006','account_approved',now()-interval '200 days',now()-interval '199 days' from private.notification_events e where e.event_key like 'wr-big-%';
set local role service_role;
create temp table wr_big as select 1 n,public.worker_task('retention','{"force":true}') r;
insert into wr_big select 2,public.worker_task('retention','{}');
insert into wr_big select 3,public.worker_task('retention','{}');
reset role;
select pg_temp.ok((select array_agg((r#>>'{deleted,notices}')::int order by n)=array[1000,1000,500] and array_agg((r->>'finished')::boolean order by n)=array[false,false,true]
 and max((r#>>'{passTotal,notices}')::int)=2500 and count(r->'due')=1 and max((r#>>'{due,notices}')::int)=2500 from wr_big),'2,500 old notices go in three calls of one batch each; the first says how many were due');
select pg_temp.ok((select count(*)=0 from public.notifications n join private.notification_events e on e.id=n.event_id where e.event_key like 'wr-big-%'),'none of them is left');
-- an unfinished pass goes on at the next call: a full batch is the only reason; here a pass is marked open by hand and the next call continues without being "due"
update private.worker_state set in_progress=true,last_finished_at=now(),pass='{"deliveries":5,"notices":7,"supportRequests":0,"subscriptions":0}'::jsonb where task='retention';
set local role service_role;
create temp table wr_cont as select public.worker_task('retention','{}') r;
reset role;
select pg_temp.ok((select (r->>'ran')::boolean and (r->>'finished')::boolean and (r#>>'{passTotal,notices}')::int=7 and (r#>>'{passTotal,deliveries}')::int=5 from wr_cont),'an open pass continues even when the last finish was today, and adds to its own totals');

-- ===== 6. A7-16: the storage cleanup list =====
-- Course media: one expired pending upload with a file, one pending but not expired, one ready, one expired but referenced by a lesson cover. Homework: one deleted upload with a file.
-- Exams: one pending expired upload with a file, one ready unreferenced older than a day. Files with no row: orphans.
set local session_replication_role=replica;
insert into public.media_assets(id,organization_id,uploaded_by,kind,mime_type,original_filename,storage_provider,bucket,object_path,size_bytes,status,upload_expires_at) values
 ('c1000000-0000-0000-0000-000000000001','20000000-0000-0000-0000-000000000001','10000000-0000-0000-0000-000000000002','image','image/png','a.png','supabase','lms-course-media','20000000-0000-0000-0000-000000000001/c1000000-0000-0000-0000-000000000001/a.png',10,'pending',now()-interval '2 hours'),
 ('c1000000-0000-0000-0000-000000000002','20000000-0000-0000-0000-000000000001','10000000-0000-0000-0000-000000000002','image','image/png','b.png','supabase','lms-course-media','20000000-0000-0000-0000-000000000001/c1000000-0000-0000-0000-000000000002/b.png',10,'pending',now()+interval '2 hours'),
 ('c1000000-0000-0000-0000-000000000003','20000000-0000-0000-0000-000000000001','10000000-0000-0000-0000-000000000002','image','image/png','c.png','supabase','lms-course-media','20000000-0000-0000-0000-000000000001/c1000000-0000-0000-0000-000000000003/c.png',10,'ready',now()-interval '2 hours'),
 ('c1000000-0000-0000-0000-000000000004','20000000-0000-0000-0000-000000000001','10000000-0000-0000-0000-000000000002','image','image/png','d.png','supabase','lms-course-media','20000000-0000-0000-0000-000000000001/c1000000-0000-0000-0000-000000000004/d.png',10,'archived',now()-interval '2 hours');
update public.lessons set cover_asset_id='c1000000-0000-0000-0000-000000000004' where id='50000000-0000-0000-0000-000000000003';
insert into private.homework_uploads(id,assignment_id,uploaded_by,purpose,name,mime,path,status,expires_at,deleted_at) values
 ('c2000000-0000-0000-0000-000000000001','c2000000-0000-0000-0000-0000000000a1','10000000-0000-0000-0000-000000000002','reference','h.pdf','application/pdf','c2000000-0000-0000-0000-0000000000a1/c2000000-0000-0000-0000-000000000001/h.pdf','deleted',now(),now()-interval '1 hour');
insert into private.exam_uploads(id,exam_id,uploaded_by,purpose,name,mime,path,status,expires_at,created_at,size_bytes,sha256) values
 ('c3000000-0000-0000-0000-000000000001','c3000000-0000-0000-0000-0000000000a1','10000000-0000-0000-0000-000000000002','question','q1.png','image/png','c3000000-0000-0000-0000-0000000000a1/q1.png','pending',now()-interval '2 hours',now()-interval '3 hours',null,null),
 ('c3000000-0000-0000-0000-000000000002','c3000000-0000-0000-0000-0000000000a1','10000000-0000-0000-0000-000000000002','question','q2.png','image/png','c3000000-0000-0000-0000-0000000000a1/q2.png','ready',now()-interval '2 days',now()-interval '2 days',5,repeat('a',64));
set local session_replication_role=origin;
insert into storage.objects(bucket_id,name) values
 ('lms-course-media','20000000-0000-0000-0000-000000000001/c1000000-0000-0000-0000-000000000001/a.png'),
 ('lms-course-media','20000000-0000-0000-0000-000000000001/c1000000-0000-0000-0000-000000000002/b.png'),
 ('lms-course-media','20000000-0000-0000-0000-000000000001/c1000000-0000-0000-0000-000000000003/c.png'),
 ('lms-course-media','20000000-0000-0000-0000-000000000001/c1000000-0000-0000-0000-000000000004/d.png'),
 ('lms-course-media','nobody/has/this-file.png'),
 ('lms-homework','c2000000-0000-0000-0000-0000000000a1/c2000000-0000-0000-0000-000000000001/h.pdf'),
 ('lms-homework','orphan/one.pdf'),('lms-homework','orphan/two.pdf'),
 ('lms-exams','c3000000-0000-0000-0000-0000000000a1/q1.png'),
 ('lms-exams','c3000000-0000-0000-0000-0000000000a1/q2.png'),
 ('lms-avatars','orphan/avatar.webp');
set local role service_role;
create temp table wr_st1 as select public.worker_task('storage','{"mode":"report"}') r;
reset role;
select pg_temp.ok((select (r->>'ran')::boolean and r->>'mode'='report' and not (r ? 'remove') from wr_st1),'report mode answers counts only, no paths');
select pg_temp.ok((select (r#>>'{counts,media}')::int=1 and (r#>>'{counts,homework}')::int=1 and (r#>>'{counts,exams}')::int=1 and (r#>>'{counts,readyUnreferencedExams}')::int=1 from wr_st1),'the list: one expired media upload (the pending-not-expired, ready and cover-referenced ones are not on it), one deleted homework file, one pending expired exam file; the ready unreferenced exam file is only counted');
select pg_temp.ok((select (r#>>'{orphans,lms-course-media}')::int=1 and (r#>>'{orphans,lms-homework}')::int=2 and (r#>>'{orphans,lms-exams}')::int=0 and (r#>>'{orphans,lms-avatars}')::int=1 from wr_st1),'orphans are counted per bucket (a file with no row), never listed for removal');
select pg_temp.ok((select status='pending' from public.media_assets where id='c1000000-0000-0000-0000-000000000001'),'report mode changed nothing');
select pg_temp.ok((select last_finished_at is not null from private.worker_state where task='storage'),'the state row records the run');
set local role service_role;
select pg_temp.ok((public.worker_task('storage','{"mode":"apply"}')->>'reason')='not_due','once a day');
create temp table wr_st2 as select public.worker_task('storage','{"mode":"apply","force":true}') r;
reset role;
select pg_temp.ok((select jsonb_array_length(r#>'{remove,media}')=1 and r#>>'{remove,media,0,bucket}'='lms-course-media' and r#>>'{remove,media,0,path}' like '%/c1000000-0000-0000-0000-000000000001/a.png' and jsonb_array_length(r#>'{remove,homework}')=1 and jsonb_array_length(r#>'{remove,exams}')=1 and r#>>'{remove,exams,0}'='c3000000-0000-0000-0000-0000000000a1/q1.png' from wr_st2),'apply mode returns the paths to remove: the media file, the homework file, the pending exam file (not the ready one, not the orphans)');
select pg_temp.ok((select status='archived' from public.media_assets where id='c1000000-0000-0000-0000-000000000001') and (select status='pending' from public.media_assets where id='c1000000-0000-0000-0000-000000000002') and (select status='ready' from public.media_assets where id='c1000000-0000-0000-0000-000000000003'),'apply claimed only the expired asset (archived); the others are as they were');
select pg_temp.ok((select count(*)=1 from private.exam_uploads where id='c3000000-0000-0000-0000-000000000001' and status='pending') and (select count(*)=1 from private.homework_uploads where id='c2000000-0000-0000-0000-000000000001' and status='deleted'),'no exam or homework row was changed (the files go, the rows stay)');
-- the worker removes the files; a failure leaves them in Storage, so the next list has the media file again; once removed it is gone from the list
set local role service_role;
create temp table wr_st3 as select public.worker_task('storage','{"mode":"apply","force":true}') r;
reset role;
select pg_temp.ok((select jsonb_array_length(r#>'{remove,media}')=1 from wr_st3),'a file still in Storage is listed again (the archived asset is a candidate)');
delete from storage.objects where name like '%/c1000000-0000-0000-0000-000000000001/a.png' or name like 'c2000000-0000-0000-0000-0000000000a1/%' or name='c3000000-0000-0000-0000-0000000000a1/q1.png';
set local role service_role;
create temp table wr_st4 as select public.worker_task('storage','{"mode":"apply","force":true}') r;
reset role;
select pg_temp.ok((select jsonb_array_length(r#>'{remove,media}')=0 and jsonb_array_length(r#>'{remove,homework}')=0 and jsonb_array_length(r#>'{remove,exams}')=0 from wr_st4),'once the files are gone the lists are empty (no endless re-listing)');
set local role service_role;
select pg_temp.denied($q$select public.worker_task('storage','{"mode":"delete"}')$q$,'23514','an unknown mode is refused');
select pg_temp.denied($q$select public.worker_task('nothing','{}')$q$,'23514','an unknown task is refused');
reset role;

-- ===== 7. The worker's counts for the monitor =====
set local role service_role;
create temp table wr_stats as select public.worker_task('stats','{}') r;
reset role;
select pg_temp.ok((select r ? 'at' and r->'deliveries' ? 'failed' and r->'deliveries' ? 'pendingOlderThanHour' and r->'fanout' ? 'pending' and r->'retention' ? 'lastFinishedAt' and r->'storage' ? 'lastFinishedAt' and r->'estimates' ? 'notices' from wr_stats),'stats: the counts the monitor shows');
select pg_temp.ok((select (r#>>'{deliveries,failed}')::int>=4 from wr_stats),'stats: failed deliveries are counted');

select count(*)::integer worker_retention_tests from wr_results;
rollback;
