-- Disposable local PostgreSQL only; every change rolls back; synthetic data only. Migration 20261223120000_support_push_email.sql (FIX_LIST A7-07, A7-12, A7-13, A7-14, A7-15; track G2).
-- Pins the replaced and new functions (md5, SET clauses, closed grants), the constraints, and the behaviour: a push endpoint is taken over by a different account and the old owner's unsent
-- deliveries are cancelled (A7-07); the ticket assignee list is the operators, the space's owners and admins and its support staff, the same set the old scan found (A7-12); the space's owners and
-- admins get a bell notice (and push, if they chose it) when a student opens a ticket or replies, once per message, with the preferences and the link (A7-13); staff reads of someone else's ticket
-- are audited, and the platform function that adds or removes a support operator is audited and refuses everybody who is not a platform administrator (A7-14); the provider reference accepts
-- Brevo's <id@host> (A7-15). The timing at 20,000 profiles is scripts/support-proof.cjs.
begin;
create temp table sp_results(name text primary key);grant select,insert on sp_results to authenticated,anon,service_role;
create function pg_temp.ok(v boolean,label text) returns void language plpgsql as $$begin if v is distinct from true then raise exception 'FAILED %',label;end if;insert into pg_temp.sp_results values(label);end$$;
create function pg_temp.denied(sql text,code text,label text) returns void language plpgsql as $$declare caught text;begin begin execute sql;exception when others then get stacked diagnostics caught=returned_sqlstate;end;perform pg_temp.ok(caught is not distinct from code,label||coalesce(' ['||caught||']',' [no error]'));end$$;
create function pg_temp.claim(n integer) returns void language sql as $$select set_config('request.jwt.claims',jsonb_build_object('iss','https://gmvouqgjbtbkbhrdruzu.supabase.co/auth/v1','aud','authenticated','role','authenticated','sub','10000000-0000-0000-0000-'||lpad(n::text,12,'0'))::text,true)$$;
create function pg_temp.uid(n integer) returns uuid language sql as $$select ('10000000-0000-0000-0000-'||lpad(n::text,12,'0'))::uuid$$;
-- seed: 1 owner of A, 2 teacher of A, 4 assistant of A, 5 and 6 students of A (5 is enrolled), 7 student of B
-- ===== 1. Pins =====
create temp table sp_md5(sig text primary key,md5 text not null);
insert into sp_md5 values
  ('private.emit_support_staff_notice(uuid,uuid,uuid,uuid)','bcea41e57ab03412391ce7603e4201aa'),
  ('private.notification_command(text,jsonb)','8777d10bdd5a29cfec0bc8bd2bd39955'),
  ('private.notification_link(uuid,uuid)','1185b299f13a3e4eb8c013725b525ec3'),
  ('private.notification_opens(uuid,uuid)','23f02e91ceec25941d774d8a3d38d04f'),
  ('private.platform_record_invitation_delivery(uuid,text,text,text)','e9599d06f5ef2494e1bc49250a0d9ac5'),
  ('private.platform_support_operator(uuid,boolean)','a0e464826e1002b927e2afdc07b2273a'),
  ('private.support_command(text,uuid,integer,uuid,jsonb)','aa81de76f59b35de2dbbacb00c71d9f1'),
  ('public.platform_support_operator(uuid,boolean)','3ea19d95bcf799be0d2b8d4420ad5270');
do $$ declare bad text;begin
 select string_agg(t.sig||' is '||md5(replace(pg_get_functiondef(to_regprocedure(t.sig)),chr(13),'')),'; ') into bad from sp_md5 t where t.md5<>md5(replace(pg_get_functiondef(to_regprocedure(t.sig)),chr(13),''));
 if bad is not null then raise exception 'FAILED the eight new or replaced functions have exactly their pinned md5: %',bad;end if;
 insert into pg_temp.sp_results values('the eight new or replaced functions have exactly their pinned md5');
end $$;
select pg_temp.ok((select count(*)=5 from pg_proc p where p.oid in ('private.support_command(text,uuid,integer,uuid,jsonb)'::regprocedure,'private.notification_command(text,jsonb)'::regprocedure,'private.platform_record_invitation_delivery(uuid,text,text,text)'::regprocedure,
  'private.emit_support_staff_notice(uuid,uuid,uuid,uuid)'::regprocedure,'private.platform_support_operator(uuid,boolean)'::regprocedure) and p.proconfig=array['search_path=""','lock_timeout=3s']),'the five functions that write carry exactly search_path and lock_timeout 3s (the three replaced ones set again)');
select pg_temp.ok((select count(*)=2 from pg_proc p where p.oid in ('private.notification_link(uuid,uuid)'::regprocedure,'private.notification_opens(uuid,uuid)'::regprocedure) and p.proconfig=array['search_path=""']),'the two read-only functions carry search_path only');
select pg_temp.ok((select proconfig=array['search_path=""'] from pg_proc where oid='public.platform_support_operator(uuid,boolean)'::regprocedure and not prosecdef),'the public wrapper is security invoker with search_path only');
select pg_temp.ok(not has_function_privilege('authenticated','private.emit_support_staff_notice(uuid,uuid,uuid,uuid)','execute') and not has_function_privilege('anon','private.emit_support_staff_notice(uuid,uuid,uuid,uuid)','execute') and not has_function_privilege('service_role','private.emit_support_staff_notice(uuid,uuid,uuid,uuid)','execute'),'nobody can run the notice function but the owner role');
select pg_temp.ok(has_function_privilege('authenticated','public.platform_support_operator(uuid,boolean)','execute') and not has_function_privilege('anon','public.platform_support_operator(uuid,boolean)','execute') and not has_function_privilege('service_role','public.platform_support_operator(uuid,boolean)','execute'),'the operator function is for signed-in callers only, not anon or the service role');
select pg_temp.ok(pg_get_constraintdef((select oid from pg_constraint where conname='notification_preferences_event_type_check'))~'support_ticket' and pg_get_constraintdef((select oid from pg_constraint where conname='notification_events_event_type_check'))~'support_ticket','both type checks list support_ticket');
select pg_temp.ok((select count(*)=9 from regexp_matches(pg_get_constraintdef((select oid from pg_constraint where conname='notification_preferences_event_type_check')),'''[a-z_]+''','g')),'and nine types in all');

-- ===== 2. A7-15: the provider reference =====
create temp table sp_rx as select substring(pg_get_constraintdef(oid) from '~ ''(.*)''::text') rx from pg_constraint where conname='teacher_invitations_delivery_provider_ref_check';
select pg_temp.ok((select '<201798300811.5787683@relay.domain.com>' ~ rx and 'msg_123' ~ rx and '3f2b8a52-aaaa-bbbb-cccc-1234567890ab' ~ rx and 'abc123' ~ rx from sp_rx),'the stored reference accepts Brevo''s documented message id and every old shape');
select pg_temp.ok((select not ('bad id with spaces' ~ rx) and not ('<no-host>' ~ rx) and not ('<abc@x>' ~ rx) and not ('<a@b>c>' ~ rx) and not ('<a b@c.d>' ~ rx) and not ('<>' ~ rx) and not ('<@x.y>' ~ rx) and not ('<a@>' ~ rx) and not (repeat('a',101) ~ rx) and not ('<'||repeat('a',36)||'@x.y>' ~ rx) and ('<'||repeat('a',35)||'@'||repeat('b',20)||'.'||repeat('c',20)||'.'||repeat('d',20)||'>' ~ rx) and (length('<'||repeat('a',35)||'@'||repeat('b',20)||'.'||repeat('c',20)||'.'||repeat('d',20)||'>')<=100) and not ('a@b.c' ~ rx) from sp_rx),'and still refuses spaces, a missing host, a bad bracket, an empty part and anything too long');
select pg_temp.ok((select position(('ref !~ '''||(select rx from sp_rx)||'''') in p.prosrc)>0 from pg_proc p where p.oid='private.platform_record_invitation_delivery(uuid,text,text,text)'::regprocedure),'the recording function checks the same pattern');

-- ===== 3. A7-07: a different account takes the push endpoint over =====
select pg_temp.claim(5);set local role authenticated;
select public.notification_command('subscribe',jsonb_build_object('endpoint','https://fcm.googleapis.com/fcm/send/sp-one','p256dh',repeat('a',87),'auth',repeat('b',22)));
select public.notification_command('subscribe',jsonb_build_object('endpoint','https://fcm.googleapis.com/fcm/send/sp-two','p256dh',repeat('a',87),'auth',repeat('b',22)));
reset role;
insert into private.notification_events(id,event_key,event_type,organization_id,resource_id) values('c1000000-0000-0000-0000-000000000001','sp:push:1','lesson_published','20000000-0000-0000-0000-000000000001',gen_random_uuid());
insert into private.notification_events(id,event_key,event_type,organization_id,resource_id) values('c1000000-0000-0000-0000-000000000002','sp:push:2','lesson_published','20000000-0000-0000-0000-000000000001',gen_random_uuid());
insert into public.notifications(id,event_id,recipient_id,event_type) values('c1000000-0000-0000-0000-0000000000a1','c1000000-0000-0000-0000-000000000001',pg_temp.uid(5),'lesson_published'),('c1000000-0000-0000-0000-0000000000a2','c1000000-0000-0000-0000-000000000002',pg_temp.uid(5),'lesson_published');
insert into private.notification_deliveries(notification_id,subscription_id,status,lease_token,lease_until) select 'c1000000-0000-0000-0000-0000000000a1',s.id,'pending',null,null from private.push_subscriptions s where s.endpoint like '%sp-one';
insert into private.notification_deliveries(notification_id,subscription_id,status,lease_token,lease_until) select 'c1000000-0000-0000-0000-0000000000a2',s.id,'leased',gen_random_uuid(),now()+interval '5 minutes' from private.push_subscriptions s where s.endpoint like '%sp-one';
insert into private.notification_deliveries(notification_id,subscription_id,status,sent_at) select 'c1000000-0000-0000-0000-0000000000a1',s.id,'sent',now() from private.push_subscriptions s where s.endpoint like '%sp-two';
select pg_temp.claim(6);set local role authenticated;
select pg_temp.ok((public.notification_command('subscribe',jsonb_build_object('endpoint','https://fcm.googleapis.com/fcm/send/sp-one','p256dh',repeat('c',87),'auth',repeat('d',22)))->>'ok')::boolean,'a different account takes an endpoint over');
reset role;
select pg_temp.ok((select user_id=pg_temp.uid(6) and active and p256dh=repeat('c',87) and auth=repeat('d',22) from private.push_subscriptions where endpoint like '%sp-one'),'the new owner holds it, active, with the new keys');
select pg_temp.ok((select count(*)=2 and bool_and(status='cancelled' and lease_token is null) from private.notification_deliveries d join private.push_subscriptions s on s.id=d.subscription_id where s.endpoint like '%sp-one'),'the old owner''s pending and leased deliveries for it are cancelled (lease cleared)');
select pg_temp.ok((select status='sent' from private.notification_deliveries d join private.push_subscriptions s on s.id=d.subscription_id where s.endpoint like '%sp-two'),'a delivery of another endpoint, and anything already sent, is untouched');
select pg_temp.ok((select user_id=pg_temp.uid(5) from private.push_subscriptions where endpoint like '%sp-two'),'the old owner''s other endpoint is still hers');
select pg_temp.claim(5);set local role authenticated;
select public.notification_command('unsubscribe',jsonb_build_object('endpoint','https://fcm.googleapis.com/fcm/send/sp-one'));
reset role;
select pg_temp.ok((select user_id=pg_temp.uid(6) and active from private.push_subscriptions where endpoint like '%sp-one'),'the old owner cannot switch the new owner''s endpoint off');
select pg_temp.claim(5);set local role authenticated;
select pg_temp.ok((public.notification_command('subscribe',jsonb_build_object('endpoint','https://fcm.googleapis.com/fcm/send/sp-one','p256dh',repeat('a',87),'auth',repeat('b',22)))->>'ok')::boolean,'and the first account can take it back');
select pg_temp.denied($q$select public.notification_command('subscribe','{"endpoint":"https://localhost/private","p256dh":"bad","auth":"bad"}')$q$,'23514','a bad endpoint is still refused');
reset role;
select pg_temp.ok((select count(*)=1 from private.push_subscriptions where endpoint like '%sp-one'),'one row for an endpoint, whoever owns it');

-- ===== 4. A7-12: the assignee list =====
insert into private.organization_support_staff(organization_id,user_id) values('20000000-0000-0000-0000-000000000001',pg_temp.uid(2));
insert into private.support_operators(user_id,active) values(pg_temp.uid(4),true),(pg_temp.uid(7),false);
update public.organization_memberships set role='admin' where organization_id='20000000-0000-0000-0000-000000000001' and user_id=pg_temp.uid(4);
insert into public.organization_memberships(organization_id,user_id,role,status,joined_at) values('20000000-0000-0000-0000-000000000001',pg_temp.uid(6),'admin','suspended',now());
select pg_temp.claim(5);set local role authenticated;
select set_config('sp.ticket',(public.support_command('create',null,null,gen_random_uuid(),'{"organizationId":"20000000-0000-0000-0000-000000000001","category":"video","subject":"Synthetic G2 ticket","body":"Does not play"}')->>'id'),true);
select pg_temp.claim(1);
select set_config('sp.assignees',(select array_agg((a->>'id')::uuid order by (a->>'id')::uuid)::text from jsonb_array_elements(public.support_command('get',current_setting('sp.ticket')::uuid)->'assignees') a),true);
reset role;
select pg_temp.ok(current_setting('sp.assignees')=(select array_agg(p.id order by p.id)::text from public.profiles p where private.support_staff_for('20000000-0000-0000-0000-000000000001',p.id)),'the assignee list is exactly the set the old scan of every profile found');
select pg_temp.ok(current_setting('sp.assignees')=array[pg_temp.uid(1),pg_temp.uid(2),pg_temp.uid(4)]::text,'owner 1, support staff 2 and operator 4 (also an admin); not the suspended admin 6, not the inactive operator 7, not a student');
select pg_temp.claim(5);set local role authenticated;
select pg_temp.ok(jsonb_array_length(public.support_command('get',current_setting('sp.ticket')::uuid)->'assignees')=0,'the requester gets no assignee list');
select pg_temp.ok(not exists(select 1 from pg_proc p where p.oid='private.support_command(text,uuid,integer,uuid,jsonb)'::regprocedure and p.prosrc ~ 'from public.profiles p where private.support_staff_for'),'the function no longer scans every profile');
select pg_temp.ok((select count(*)=1 from jsonb_array_elements(public.support_command('list')->'rows') r where r->>'id'=current_setting('sp.ticket')),'the ticket list works (the parent''s list failed with 42702 for everybody)');

-- ===== 5. A7-13: the space's owners and admins are told =====
reset role;
select pg_temp.ok((select count(*)=1 and min(recipient_id::text)=pg_temp.uid(1)::text from public.notifications where event_type='support_ticket' and recipient_id=pg_temp.uid(1)) and (select count(*)=1 from public.notifications where event_type='support_ticket' and recipient_id=pg_temp.uid(4)),'a new ticket tells the space''s owner and its admin, once each');
select pg_temp.ok(not exists(select 1 from public.notifications where event_type='support_ticket' and recipient_id in (pg_temp.uid(2),pg_temp.uid(5),pg_temp.uid(6),pg_temp.uid(7),pg_temp.uid(3))),'not support staff who are not owners or admins, not the requester, not a suspended admin, not the other space''s owner');
select pg_temp.ok((select count(*)=1 from private.notification_events where event_type='support_ticket' and resource_id=current_setting('sp.ticket')::uuid and organization_id='20000000-0000-0000-0000-000000000001'),'one event, naming the ticket and the space');
select pg_temp.claim(1);set local role authenticated;
select pg_temp.ok((public.notification_command('count')->>'unread')::int>=1 and exists(select 1 from jsonb_array_elements(public.notification_command('list')->'rows') n where n->>'event_type'='support_ticket' and n->>'link'='/support?ticket='||current_setting('sp.ticket')),'the owner sees it in the bell, counted, linking to the ticket');
select pg_temp.claim(5);
select public.support_command('reply',current_setting('sp.ticket')::uuid,0,gen_random_uuid(),'{"body":"Still the same"}');
reset role;
select pg_temp.ok((select count(*)=2 from public.notifications where event_type='support_ticket' and recipient_id=pg_temp.uid(1)),'a reply by the student tells them again (one notice per message)');
select pg_temp.claim(1);set local role authenticated;
select set_config('sp.version',(public.support_command('get',current_setting('sp.ticket')::uuid)#>>'{ticket,version}'),true);
select public.support_command('reply',current_setting('sp.ticket')::uuid,current_setting('sp.version')::int,gen_random_uuid(),'{"body":"We are looking"}');
reset role;
select pg_temp.ok((select count(*)=2 from public.notifications where event_type='support_ticket' and recipient_id=pg_temp.uid(1)) and (select count(*)=0 from public.notifications where event_type='support_ticket' and recipient_id=pg_temp.uid(5)),'a staff reply tells no staff notice; the student gets the usual support_reply');
select pg_temp.ok((select count(*)=1 from public.notifications where event_type='support_reply' and recipient_id=pg_temp.uid(5)),'the support_reply notice of the requester is unchanged');
-- the same request id again changes nothing (the idempotent replay returns before any notice)
select pg_temp.claim(5);set local role authenticated;
select set_config('sp.request',gen_random_uuid()::text,true);
select set_config('sp.version2',(public.support_command('get',current_setting('sp.ticket')::uuid)#>>'{ticket,version}'),true);
select public.support_command('reply',current_setting('sp.ticket')::uuid,current_setting('sp.version2')::int,current_setting('sp.request')::uuid,'{"body":"Third message"}');
select public.support_command('reply',current_setting('sp.ticket')::uuid,current_setting('sp.version2')::int,current_setting('sp.request')::uuid,'{"body":"Third message"}');
reset role;
select pg_temp.ok((select count(*)=3 from public.notifications where event_type='support_ticket' and recipient_id=pg_temp.uid(1)) and (select count(*)=3 from public.notifications where event_type='support_ticket' and recipient_id=pg_temp.uid(4)),'a repeated request id tells nobody twice');
-- preferences: a staff member can turn the type off, and push works like every other type
select pg_temp.claim(1);set local role authenticated;
select public.notification_command('preference','{"event":"support_ticket","inApp":false,"push":false}');
select pg_temp.claim(4);
select public.notification_command('preference','{"event":"support_ticket","inApp":true,"push":true}');
select public.notification_command('subscribe',jsonb_build_object('endpoint','https://fcm.googleapis.com/fcm/send/sp-staff','p256dh',repeat('a',87),'auth',repeat('b',22)));
select pg_temp.denied($q$select public.notification_command('preference','{"event":"support_nope","inApp":true,"push":false}')$q$,'23514','an unknown type is still refused');
select pg_temp.claim(5);
select set_config('sp.version3',(public.support_command('get',current_setting('sp.ticket')::uuid)#>>'{ticket,version}'),true);
select public.support_command('reply',current_setting('sp.ticket')::uuid,current_setting('sp.version3')::int,gen_random_uuid(),'{"body":"Fourth message"}');
reset role;
select pg_temp.ok((select count(*)=3 from public.notifications where event_type='support_ticket' and recipient_id=pg_temp.uid(1)),'an owner who turned the type off gets no more notices (no row)');
select pg_temp.ok((select count(*)=4 from public.notifications where event_type='support_ticket' and recipient_id=pg_temp.uid(4)) and (select count(*)=1 from private.notification_deliveries d join public.notifications n on n.id=d.notification_id join private.push_subscriptions s on s.id=d.subscription_id where n.event_type='support_ticket' and n.recipient_id=pg_temp.uid(4) and s.endpoint like '%sp-staff'),'an admin who chose push gets the in-app notice and a pending delivery (push stays off in the worker everywhere)');
select pg_temp.claim(1);set local role authenticated;
select pg_temp.ok((select count(*)=3 from jsonb_array_elements(public.notification_command('list')->'rows') n where n->>'event_type'='support_ticket'),'the three notices from before the owner turned the type off stay listed (a preference is for the future)');
reset role;
-- the link follows access: a notice of a ticket the reader may no longer open is hidden
update public.organization_memberships set status='suspended' where organization_id='20000000-0000-0000-0000-000000000001' and user_id=pg_temp.uid(4);
update private.support_operators set active=false where user_id=pg_temp.uid(4);
select pg_temp.claim(4);set local role authenticated;
select pg_temp.ok(not exists(select 1 from jsonb_array_elements(public.notification_command('list')->'rows') n where n->>'event_type'='support_ticket') and (public.notification_command('count')->>'unread')::int=0,'when an admin loses access the notice opens nothing and is not listed or counted');
reset role;
-- the student of another space cannot open a ticket there, so nobody is told for it
select pg_temp.claim(7);set local role authenticated;
select pg_temp.denied($q$select public.support_command('create',null,null,gen_random_uuid(),'{"organizationId":"20000000-0000-0000-0000-000000000001","category":"video","subject":"No","body":"No"}')$q$,'42501','a student of another space cannot open a ticket here');
reset role;
select pg_temp.ok((select count(*)=1 from public.support_tickets),'and no ticket or notice was made');
-- a ticket with no space (organizationId null) tells nobody
select pg_temp.claim(5);set local role authenticated;
select public.support_command('create',null,null,gen_random_uuid(),'{"organizationId":null,"category":"other","subject":"General","body":"General"}');
reset role;
select pg_temp.ok((select count(*)=0 from private.notification_events where event_type='support_ticket' and organization_id is null) and (select count(*)=4 from private.notification_events where event_type='support_ticket'),'a ticket with no space tells nobody (the four events are the four messages of the first ticket)');

-- ===== 6. A7-14: staff reads are audited =====
update public.organization_memberships set status='active' where organization_id='20000000-0000-0000-0000-000000000001' and user_id=pg_temp.uid(4);
update private.support_operators set active=true where user_id=pg_temp.uid(4);
select pg_temp.claim(5);set local role authenticated;
select public.support_command('get',current_setting('sp.ticket')::uuid);select public.support_command('list');
reset role;
select pg_temp.ok((select count(*)=0 from private.support_audit where action in ('get','list') and actor_id=pg_temp.uid(5)),'the requester''s own reads are not audited');
select set_config('sp.gets',(select count(*)::text from private.support_audit where action='get' and actor_id=pg_temp.uid(1)),true);
select pg_temp.claim(1);set local role authenticated;
select public.support_command('get',current_setting('sp.ticket')::uuid);select public.support_command('get',current_setting('sp.ticket')::uuid,null,null,'{"page":0}');
select pg_temp.ok(jsonb_array_length(public.support_command('list')->'rows')>=1,'the list answers');select public.support_command('list');select public.support_command('list');
reset role;
select pg_temp.ok((select count(*)=current_setting('sp.gets')::int+2 from private.support_audit where action='get' and actor_id=pg_temp.uid(1) and ticket_id=current_setting('sp.ticket')::uuid),'each staff open of another person''s ticket is a row (two opens, two rows)');
select pg_temp.ok((select count(*)=1 from private.support_audit where action='list' and actor_id=pg_temp.uid(1) and ticket_id=current_setting('sp.ticket')::uuid),'three lists in a row leave one row for the ticket (one per ticket, actor and 10 minutes)');
select pg_temp.ok((select count(*)=0 from private.support_audit a join public.support_tickets t on t.id=a.ticket_id where a.action in ('get','list') and t.requester_id=a.actor_id),'a row never names the reader''s own ticket');
select pg_temp.ok((select bool_and(before_data='{}'::jsonb and after_data='{}'::jsonb) from private.support_audit where action in ('get','list')),'a read row carries no ticket text');
update private.support_audit set created_at=now()-interval '11 minutes' where action='list' and actor_id=pg_temp.uid(1);
select pg_temp.claim(1);set local role authenticated;select public.support_command('list');reset role;
select pg_temp.ok((select count(*)=2 from private.support_audit where action='list' and actor_id=pg_temp.uid(1)),'a list 10 minutes later is recorded again');
-- operators
select pg_temp.claim(1);set local role authenticated;
select pg_temp.denied($q$select public.platform_support_operator(pg_temp.uid(7),true)$q$,'42501','an owner is not a platform administrator');
reset role;
insert into private.platform_admins(user_id,note) values(pg_temp.uid(3),'synthetic test admin');
select pg_temp.claim(3);set local role authenticated;
select pg_temp.denied($q$select public.platform_support_operator(null,true)$q$,'23514','a person is required');
select pg_temp.denied($q$select public.platform_support_operator(gen_random_uuid(),true)$q$,'PT404','an unknown person is refused');
select pg_temp.ok((public.platform_support_operator(pg_temp.uid(6),true)->>'changed')::boolean,'a platform administrator adds an operator');
select pg_temp.ok(not (public.platform_support_operator(pg_temp.uid(6),true)->>'changed')::boolean,'adding again changes nothing');
select pg_temp.ok((public.platform_support_operator(pg_temp.uid(7),true)->>'changed')::boolean,'a removed operator can be added again (the row is kept)');
reset role;
select pg_temp.ok((select active from private.support_operators where user_id=pg_temp.uid(6)) and (select active from private.support_operators where user_id=pg_temp.uid(7)),'the operator rows are active');
select pg_temp.ok(private.support_staff_for('20000000-0000-0000-0000-000000000002',pg_temp.uid(6)),'an operator is staff of any space');
select pg_temp.claim(3);set local role authenticated;
select pg_temp.ok((public.platform_support_operator(pg_temp.uid(6),false)->>'changed')::boolean,'a platform administrator removes one');
select pg_temp.ok(not (public.platform_support_operator(pg_temp.uid(6),false)->>'changed')::boolean,'removing twice changes nothing');
reset role;
select pg_temp.ok(not (select active from private.support_operators where user_id=pg_temp.uid(6)) and not private.support_staff_for('20000000-0000-0000-0000-000000000002',pg_temp.uid(6)),'the removed operator is no longer staff (the row stays, inactive)');
select pg_temp.ok((select count(*)=3 from private.platform_audit where action in ('support.operator_add','support.operator_remove')) and (select count(*)=2 from private.platform_audit where action='support.operator_add') and (select count(*)=1 from private.platform_audit where action='support.operator_remove'),'three changes, three audit rows (the calls that changed nothing wrote none)');
select pg_temp.ok((select bool_and(actor_id=pg_temp.uid(3) and target_type='user' and organization_id is null and detail ? 'active') from private.platform_audit where action in ('support.operator_add','support.operator_remove')),'each row names the administrator, the person (target_type user) and the new state');
select pg_temp.ok((select count(*)=1 from private.platform_audit where action='support.operator_remove' and target_id=pg_temp.uid(6) and detail->>'active'='false'),'the removal row names the person and says false');
update public.profiles set status='suspended' where id=pg_temp.uid(2);
select pg_temp.claim(3);set local role authenticated;
select pg_temp.denied($q$select public.platform_support_operator(pg_temp.uid(2),true)$q$,'PT404','a person who is not active cannot be added');
select pg_temp.ok(not (public.platform_support_operator(pg_temp.uid(2),false)->>'changed')::boolean,'but can be removed (nothing to remove here)');
reset role;
set local role anon;
select pg_temp.denied($q$select public.platform_support_operator(pg_temp.uid(7),true)$q$,'42501','anonymous cannot call the operator function');
reset role;
select count(*) support_push_email_tests from pg_temp.sp_results;
rollback;
