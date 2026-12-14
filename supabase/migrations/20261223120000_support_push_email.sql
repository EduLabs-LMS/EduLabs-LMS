-- DRAFT migration (audit track G, part G2: FIX_LIST A7-07, A7-12, A7-13, A7-14, A7-15). Apply nothing from this file anywhere but the disposable local test database.
-- Frozen: every earlier migration. This one starts each replaced function from its LATEST definition (found by git grep over all migrations):
--   private.support_command(text,uuid,integer,uuid,jsonb)       20261015185510 (the only definition; track E added lock_timeout with alter function)
--   private.notification_command(text,jsonb)                    20261222120000 (track G1)
--   private.notification_link(uuid,uuid), private.notification_opens(uuid,uuid)   20261222120000 (track G1)
--   private.platform_record_invitation_delivery(uuid,text,text,text)   20261025100000 (track E added lock_timeout with alter function)
-- A create or replace drops the SET clause of a function: lock_timeout = 3 s is set again at the end on the three replaced functions that had it, and on the two new ones that write.
-- supabase/tests/time-limits-fanout.sql pins the list (76 functions now). docs/ai/fixes/TRACK-08b-support-push-email.md has the proofs and the md5 of every changed function.
--
--  A7-07  a different account that shows the endpoint takes the push row over; the old owner's pending and leased deliveries for it are cancelled.
--  A7-12  the assignee list is built from the active operators, the space's active owners and admins and its active support staff (no scan of public.profiles).
--  A7-13  a new notification type 'support_ticket' (staff): the space's owners and admins get a bell notice when a student opens a ticket or replies to one. It is written by
--         private.emit_support_staff_notice through private.emit_notification (track E's path: the same event key rule, opt-outs, push release and retention). Its link is the support page.
--  A7-14  a staff member's 'get' and 'list' of another person's ticket leave audit rows; private.platform_support_operator (and public.platform_support_operator) adds or removes a
--         support operator and writes private.platform_audit.
--  A7-15  the provider reference of an invitation e-mail may be Brevo's documented message id shape <id@host> (the check constraint and the recording function).
begin;

-- ---------------------------------------------------------------------------------------
-- 1. The new notification type, in the three places that list the types (20261119120000 listed eight; this is the ninth)
-- ---------------------------------------------------------------------------------------
alter table public.notification_preferences drop constraint notification_preferences_event_type_check;
alter table public.notification_preferences add constraint notification_preferences_event_type_check check(event_type in
 ('account_approved','lesson_published','session_details','session_starting','exam_released','homework_released','support_reply','class_started','support_ticket'));
alter table private.notification_events drop constraint notification_events_event_type_check;
alter table private.notification_events add constraint notification_events_event_type_check check(event_type in
 ('account_approved','lesson_published','session_details','session_starting','exam_released','homework_released','support_reply','class_started','support_ticket'));

-- The audit table accepts the two operator actions and a person as a target.
alter table private.platform_audit drop constraint platform_audit_action_check;
alter table private.platform_audit add constraint platform_audit_action_check check (action in
 ('portal.provision','invitation.revoke','invitation.reissue','invitation.accept','demo.mark','demo.unmark','demo.fill','demo.clear','portal.rename','support.operator_add','support.operator_remove'));
alter table private.platform_audit drop constraint platform_audit_target_type_check;
alter table private.platform_audit add constraint platform_audit_target_type_check check (target_type in ('organization','invitation','user'));

-- A7-15: the provider reference of a sent invitation (the old rule stays valid inside the new one, so no stored value changes).
alter table private.teacher_invitations drop constraint teacher_invitations_delivery_provider_ref_check;
alter table private.teacher_invitations add constraint teacher_invitations_delivery_provider_ref_check check (delivery_provider_ref is null or delivery_provider_ref ~ '^(?:[A-Za-z0-9_.:-]{1,100}|<[A-Za-z0-9_.+=-]{1,35}@[A-Za-z0-9-]{1,20}(?:\.[A-Za-z0-9-]{1,20}){1,2}>)$');

-- ---------------------------------------------------------------------------------------
-- 2. A7-13: who is told, and the notice
-- ---------------------------------------------------------------------------------------
-- The space's active owners and admins, never the person who wrote the message, at most the fan-out limit (200: far above any real space; a space with no owner or admin tells nobody).
-- One event per message (the key), so a repeated request (the same request id) or a retried call never tells twice.
create or replace function private.emit_support_staff_notice(p_ticket uuid,p_org uuid,p_actor uuid,p_message uuid) returns void language plpgsql security definer set search_path='' as $$
declare users uuid[];
begin
 if p_org is null or p_message is null then return;end if;
 select array_agg(x.user_id order by x.user_id) into users from (select m.user_id from public.organization_memberships m where m.organization_id=p_org and m.status='active' and m.role in ('owner','admin') and m.user_id<>p_actor order by m.user_id limit private.notification_fanout_limit())x;
 perform private.emit_notification('support-staff:'||p_message,'support_ticket',p_org,p_ticket,users);
end $$;

-- notification_link (A7-13: the staff notice opens the ticket, while the reader may still see it) and notification_opens (a staff notice counts only while it opens something), from the track G1 bodies.
create or replace function private.notification_link(p_event uuid,p_user uuid) returns text language plpgsql stable security definer set search_path='' as $$
declare e private.notification_events; l public.lessons; course uuid; part uuid; off uuid; exam_ uuid;
begin
 if p_user is distinct from private.current_app_user_id() then return null;end if;
 select * into e from private.notification_events where id=p_event;
 if e.event_type='account_approved' then return null;
 elsif e.event_type in ('support_reply','support_ticket') then if private.support_access(e.resource_id) then return '/support?ticket='||e.resource_id;end if;
 elsif e.event_type in ('session_starting','session_details','class_started') then
  -- live class: "starts soon" and "has started" for an EduLabs class open the class page; everything else opens Groups as before.
  if private.notification_current(e.id,p_user) then
   if e.event_type in ('session_starting','class_started') and exists(select 1 from public.group_sessions s where s.id=e.session_id and s.mode='online' and s.join_url='') then return '/class/'||e.session_id;end if;
   return '/groups';
  end if;
 elsif e.event_type='exam_released' then
  -- A result of the new exams (20261114120000): the resource is the result; the link opens that exam once the student may see the result.
  select r.exam_id into exam_ from private.exam_results r where r.id=e.resource_id and r.user_id=p_user and private.exam_released(r.id);
  if exam_ is not null then return '/exams/'||exam_;end if;
 elsif e.event_type='homework_released' then
  select a.lesson_id,a.offering_id,a.segment_id into l.id,off,part from public.homework_submissions s join public.homework_assignments a on a.id=s.assignment_id join private.homework_corrections c on c.submission_id=s.id where s.id=e.resource_id and s.user_id=p_user and c.released_at is not null and private.homework_enrolled(a.id);
 elsif e.event_type='lesson_published' then
  return private.notice_lesson_link(e.resource_id,p_user); -- A7-03: one set-based statement (the part and the run the user is enrolled in), the same link as before
 end if;
 if l.id is not null then
  select m.course_id into course from public.course_modules m join public.lessons x on x.module_id=m.id where x.id=l.id;
  if part is null then select s.id into part from public.lesson_segments s where s.lesson_id=l.id and s.status='published' order by s.position limit 1;
  elsif not exists(select 1 from public.lesson_segments s where s.id=part and s.lesson_id=l.id and s.status='published') then return null;end if;
  if off is null then select o.id into off from public.course_offerings o where o.course_id=course and private.is_enrolled(o.id) order by o.id limit 1;end if;
  if part is not null and off is not null then return '/courses/'||course||'/chapters/'||part||'?offering='||off;end if;
  -- (b) NEW: homework in a lesson with no published part opens the lesson page by its id (a published lesson only: the page refuses any other).
  if part is null and off is not null and e.event_type='homework_released' and exists(select 1 from public.lessons x where x.id=l.id and x.status='published') then
   return '/courses/'||course||'/lessons/'||l.id||'?offering='||off;end if;
 end if;return null;
end $$;

create or replace function private.notification_opens(p_event uuid,p_user uuid) returns boolean language plpgsql stable security definer set search_path='' as $$
declare t text;r uuid;k text;
begin
 select e.event_type,e.resource_id,e.event_key into t,r,k from private.notification_events e where e.id=p_event;
 if t is null then return false;end if;
 -- The demo seed (keys 'demo:<space>:...', written directly by demo_fill_core) has notices whose resource matches nothing (Part 8, fixed with the demo in track I); they stay listed as they were.
 if k like 'demo:%' then return true;end if;
 if t='lesson_published' then return private.notice_lesson_link(r,p_user) is not null;end if;
 if t in ('homework_released','exam_released','support_reply','support_ticket') then return private.notification_link(p_event,p_user) is not null;end if;
 return true;
end $$;

-- ---------------------------------------------------------------------------------------
-- 3. support_command (A7-12, A7-13, A7-14) and notification_command (A7-07)
-- ---------------------------------------------------------------------------------------
create or replace function private.support_command(p_action text,p_ticket uuid,p_version integer,p_request uuid,p_data jsonb) returns jsonb language plpgsql security definer set search_path='' as $$
declare u uuid:=private.current_app_user_id();t public.support_tickets;previous jsonb;result jsonb;fingerprint text;saved private.support_requests;staff boolean;org uuid;target uuid;msg uuid;page integer:=coalesce((p_data->>'page')::int,0);search text:=coalesce(p_data->>'search','');filter text:=coalesce(p_data->>'filter','ALL');
begin
 if u is null then raise exception 'Sign in required' using errcode='42501';end if;
 if p_data is null or jsonb_typeof(p_data)<>'object' or octet_length(p_data::text)>12000 or page not between 0 and 100000 or length(search)>120 or filter not in ('ALL','OPEN','IN_PROGRESS','RESOLVED') then raise exception 'Invalid input' using errcode='23514';end if;
 if p_action='organizations' then return coalesce((select jsonb_agg(jsonb_build_object('id',id,'name',name)) from public.organizations o where private.support_contact_org(o.id)),'[]'::jsonb);end if;
 if p_action='list' then
  -- A7-14: a staff member listing tickets that belong to somebody else leaves one 'list' audit row for each such ticket on the page (at most one per ticket, actor and 10 minutes,
  -- so a screen that reloads does not fill the table). The requester's own list is not audited.
  insert into private.support_audit(ticket_id,actor_id,action,before_data,after_data)
  select x.id,u,'list','{}'::jsonb,'{}'::jsonb from (select k.id,k.requester_id from public.support_tickets k where private.support_access(k.id) and (filter='ALL' or k.status=filter) and (position(lower(search) in lower(k.subject))>0 or search='') order by k.updated_at desc,k.id limit 25 offset page*25)x
  where x.requester_id<>u and not exists(select 1 from private.support_audit a where a.ticket_id=x.id and a.actor_id=u and a.action='list' and a.created_at>clock_timestamp()-interval '10 minutes');
  return jsonb_build_object('page',page,'rows',coalesce((select jsonb_agg(to_jsonb(x)) from (select k.*,private.support_staff_for(k.organization_id,u) staff from public.support_tickets k where private.support_access(k.id) and (filter='ALL' or k.status=filter) and (position(lower(search) in lower(k.subject))>0 or search='') order by k.updated_at desc,k.id limit 25 offset page*25)x),'[]'::jsonb));
 end if;
 if p_action='get' then
  if not private.support_access(p_ticket) then raise exception 'Ticket unavailable' using errcode='42501';end if;
  select * into t from public.support_tickets where id=p_ticket;
  -- A7-14: a staff member opening somebody else's ticket is recorded (every read, a page of messages included).
  if t.requester_id<>u then insert into private.support_audit(ticket_id,actor_id,action,before_data,after_data) values(t.id,u,'get','{}'::jsonb,'{}'::jsonb);end if;
  return jsonb_build_object('ticket',to_jsonb(t),'staff',private.support_staff_for(t.organization_id,u),'messages',coalesce((select jsonb_agg(to_jsonb(x)) from (select m.id,m.body,m.created_at,m.staff,m.sender_id=u mine,coalesce(p.display_name,'Learner') sender_name from public.support_messages m join public.profiles p on p.id=m.sender_id where m.ticket_id=t.id order by m.created_at desc,m.id limit 25 offset page*25)x),'[]'::jsonb),'page',page,'assignees',case when private.support_staff_for(t.organization_id,u) then coalesce((select jsonb_agg(jsonb_build_object('id',p.id,'name',p.display_name)) from public.profiles p where p.status='active' and p.id in (
   select o.user_id from private.support_operators o where o.active
   union select m.user_id from public.organization_memberships m where m.organization_id=t.organization_id and m.status='active'
    and (m.role in ('owner','admin') or exists(select 1 from private.organization_support_staff s where s.organization_id=m.organization_id and s.user_id=m.user_id and s.active)))),'[]'::jsonb) else '[]'::jsonb end);
 end if;
 if p_request is null then raise exception 'Request ID required' using errcode='23514';end if;
 -- Serialize per actor before locking a ticket, including the rate-limit check.
 perform pg_advisory_xact_lock(hashtextextended('support-actor:'||u,0));
 perform pg_advisory_xact_lock(hashtextextended(u||':'||p_request,0));
 fingerprint:=encode(sha256(convert_to(jsonb_build_array(p_action,p_ticket,p_version,p_data)::text,'UTF8')),'hex');
 select * into saved from private.support_requests where actor_id=u and request_id=p_request;
 if found then if saved.fingerprint<>fingerprint then raise exception 'Request ID reused' using errcode='23514';end if;return saved.result;end if;
 if p_action='create' then
  perform pg_advisory_xact_lock(hashtextextended('support:'||u,0));
  if (select count(*) from public.support_tickets where requester_id=u and created_at>clock_timestamp()-interval '1 hour')>=5 then raise exception 'Ticket rate limit' using errcode='PT429';end if;
  org:=(p_data->>'organizationId')::uuid;if not private.support_contact_org(org) then raise exception 'Organization unavailable' using errcode='42501';end if;
  insert into public.support_tickets(organization_id,requester_id,category,subject,response_due_at) values(org,u,p_data->>'category',btrim(p_data->>'subject'),clock_timestamp()+interval '48 hours') returning * into t;
  insert into public.support_messages(ticket_id,sender_id,staff,body) values(t.id,u,false,btrim(p_data->>'body')) returning id into msg;
  perform private.emit_support_staff_notice(t.id,t.organization_id,u,msg); -- A7-13
  previous:='{}';
 else
  if not private.support_access(p_ticket) then raise exception 'Ticket unavailable' using errcode='42501';end if;
  select * into t from public.support_tickets where id=p_ticket for update;
  if not private.support_access(t.id) then raise exception 'Permission changed' using errcode='42501';end if;
  if p_version is distinct from t.version then raise exception 'Stale ticket' using errcode='PT409';end if;
  previous:=to_jsonb(t);staff:=private.support_staff_for(t.organization_id,u) and t.requester_id<>u;
  if p_action='reply' then
   if (select count(*) from public.support_messages where sender_id=u and created_at>clock_timestamp()-interval '1 hour')>=60 then raise exception 'Message rate limit' using errcode='PT429';end if;
   insert into public.support_messages(ticket_id,sender_id,staff,body) values(t.id,u,staff,btrim(p_data->>'body')) returning id into msg;
   update public.support_tickets set last_message_at=clock_timestamp(),status=case when staff then 'IN_PROGRESS' when status='RESOLVED' then 'OPEN' else status end,response_due_at=case when staff then null else clock_timestamp()+interval '48 hours' end,first_staff_response_at=case when staff then coalesce(first_staff_response_at,clock_timestamp()) else first_staff_response_at end where id=t.id;
   if staff then perform private.emit_notification('support:'||msg,'support_reply',t.organization_id,t.id,array[t.requester_id]);
   else perform private.emit_support_staff_notice(t.id,t.organization_id,u,msg);end if; -- A7-13: the requester's own reply tells the space's owners and admins
  elsif p_action='status' then
   if not staff and p_data->>'status' not in ('OPEN','RESOLVED') then raise exception 'Staff required' using errcode='42501';end if;
   update public.support_tickets set status=p_data->>'status',response_due_at=case when p_data->>'status'='OPEN' then clock_timestamp()+interval '48 hours' when p_data->>'status'='RESOLVED' then null else response_due_at end where id=t.id;
  elsif p_action='assign' then
   target:=(p_data->>'userId')::uuid;
   if not staff or (target is not null and not private.support_staff_for(t.organization_id,target)) then raise exception 'Assignment denied' using errcode='42501';end if;
   update public.support_tickets set assigned_to=target where id=t.id;
  else raise exception 'Unknown action' using errcode='23514';end if;
  update public.support_tickets set version=version+1,updated_at=clock_timestamp() where id=t.id returning * into t;
 end if;
 insert into private.support_audit(ticket_id,actor_id,action,before_data,after_data) values(t.id,u,p_action,previous,to_jsonb(t));
 result:=jsonb_build_object('id',t.id,'version',t.version);
 insert into private.support_requests(actor_id,request_id,fingerprint,result) values(u,p_request,fingerprint,result);return result;
end $$;

create or replace function private.notification_command(p_action text,p_data jsonb) returns jsonb language plpgsql security definer set search_path='' as $$
declare u uuid:=private.current_app_user_id();kind text;sub private.push_subscriptions;n integer;item record;page integer:=coalesce((p_data->>'page')::int,0);filter text:=coalesce(p_data->>'filter','all');
begin
 if u is null then raise exception 'Sign in required' using errcode='42501';end if;
 if p_data is null or jsonb_typeof(p_data)<>'object' or octet_length(p_data::text)>12000 then raise exception 'Invalid input' using errcode='23514';end if;
 if p_action='list' then
  if page not between 0 and 100000 or filter not in ('all','read','unread') then raise exception 'Invalid filter' using errcode='23514';end if;
  -- A7-03 / A7-10: only notices of events that are not revoked or closed (the stored flags, an index lookup) are looked at, and of those only the ones that are current and open something.
  -- The 25 rows are chosen first and only those get a link (the link is the one expensive part).
  return jsonb_build_object('unread',(select count(*) from public.notifications n join private.notification_events e on e.id=n.event_id where n.recipient_id=u and n.in_app and n.read_at is null and e.revoked_at is null and e.closed_at is null and private.notification_current(n.event_id,u) and private.notification_opens(n.event_id,u)),
   'rows',coalesce((select jsonb_agg(to_jsonb(y) order by y.created_at desc,y.id) from (select x.id,x.event_type,x.created_at,x.read_at,private.notification_link(x.event_id,u) link from (select n.id,n.event_id,n.event_type,n.created_at,n.read_at from public.notifications n join private.notification_events e on e.id=n.event_id where n.recipient_id=u and n.in_app and e.revoked_at is null and e.closed_at is null and private.notification_current(n.event_id,u) and private.notification_opens(n.event_id,u) and (filter='all' or (n.read_at is null)=(filter='unread')) order by n.created_at desc,n.id limit 25 offset page*25) x) y),'[]'::jsonb),'page',page);
 -- A7-03: the 30-second poll asks for the number only: no rows, no links.
 elsif p_action='count' then
  return jsonb_build_object('unread',(select count(*) from public.notifications n join private.notification_events e on e.id=n.event_id where n.recipient_id=u and n.in_app and n.read_at is null and e.revoked_at is null and e.closed_at is null and private.notification_current(n.event_id,u) and private.notification_opens(n.event_id,u)));
 elsif p_action in ('read','unread','read-all') then
  update public.notifications set read_at=case when p_action='unread' then null else clock_timestamp() end where recipient_id=u and (p_action='read-all' or id=(p_data->>'id')::uuid);return jsonb_build_object('ok',true);
 elsif p_action='preferences' then
  return coalesce((select jsonb_agg(to_jsonb(p)-'user_id') from public.notification_preferences p where user_id=u),'[]'::jsonb);
 elsif p_action='preference' then
  insert into public.notification_preferences(user_id,event_type,in_app,push) values(u,p_data->>'event',(p_data->>'inApp')::boolean,(p_data->>'push')::boolean) on conflict(user_id,event_type) do update set in_app=excluded.in_app,push=excluded.push,updated_at=clock_timestamp();
  update private.notification_deliveries d set status='cancelled',lease_token=null where d.status in ('pending','leased') and exists(select 1 from public.notifications n where n.id=d.notification_id and n.recipient_id=u and n.event_type=p_data->>'event') and not (p_data->>'push')::boolean;return jsonb_build_object('ok',true);
 elsif p_action='subscribe' then
  -- Fixed provider suffixes prevent arbitrary endpoint SSRF. No credentials, fragments, ports or controls.
  if coalesce(p_data->>'endpoint','') !~ '^https://(fcm\.googleapis\.com|updates\.push\.services\.mozilla\.com|updates\.push\.services\.mozilla\.org|[a-z0-9-]+\.notify\.windows\.com|web\.push\.apple\.com)/[A-Za-z0-9_/:?=&%+.~-]+$' or length(p_data->>'endpoint')>2048
   or coalesce(p_data->>'p256dh','') !~ '^[A-Za-z0-9_-]{87}=?$' or coalesce(p_data->>'auth','') !~ '^[A-Za-z0-9_-]{22}={0,2}$' then raise exception 'Unsupported push endpoint or keys' using errcode='23514';end if;
  perform pg_advisory_xact_lock(hashtextextended('push:'||u,0));
  if (select count(*) from private.push_subscriptions where user_id=u and active)>=10 and not exists(select 1 from private.push_subscriptions where user_id=u and endpoint=p_data->>'endpoint') then raise exception 'Subscription limit' using errcode='23514';end if;
  select * into sub from private.push_subscriptions where endpoint=p_data->>'endpoint' for update;
  -- A7-07: an endpoint is a secret only the browser has, so whoever shows it is on that browser: a different account takes the row over (the new owner, active) and the old owner's
  -- deliveries that have not been sent are cancelled, so the old owner is not sent anything through a browser that is now somebody else's.
  if sub.id is not null and sub.user_id<>u then
   update private.notification_deliveries d set status='cancelled',lease_token=null where d.subscription_id=sub.id and d.status in ('pending','leased');
  end if;
  insert into private.push_subscriptions(user_id,endpoint,p256dh,auth) values(u,p_data->>'endpoint',p_data->>'p256dh',p_data->>'auth') on conflict(endpoint) do update set user_id=excluded.user_id,p256dh=excluded.p256dh,auth=excluded.auth,active=true,updated_at=clock_timestamp();return jsonb_build_object('ok',true);
 elsif p_action='unsubscribe' then
  update private.push_subscriptions set active=false,updated_at=clock_timestamp() where user_id=u and endpoint=p_data->>'endpoint';return jsonb_build_object('ok',true);
 else raise exception 'Unknown action' using errcode='23514';end if;
end $$;

-- ---------------------------------------------------------------------------------------
-- 4. A7-15: the recording function accepts the widened reference
-- ---------------------------------------------------------------------------------------
create or replace function private.platform_record_invitation_delivery(p_invitation_id uuid,p_status text,p_provider_ref text,p_failure text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare u uuid := private.current_app_user_id(); inv private.teacher_invitations; ref text := nullif(btrim(coalesce(p_provider_ref,'')),'');
begin
 if u is null or not private.is_platform_admin() then raise exception 'Platform administration denied' using errcode='42501'; end if;
 if p_status is null or p_status not in ('sending','sent','failed') then raise exception 'Delivery status is not allowed' using errcode='22023'; end if;
 if ref is not null and ref !~ '^(?:[A-Za-z0-9_.:-]{1,100}|<[A-Za-z0-9_.+=-]{1,35}@[A-Za-z0-9-]{1,20}(?:\.[A-Za-z0-9-]{1,20}){1,2}>)$' then raise exception 'Provider reference is not valid' using errcode='22023'; end if;
 select * into inv from private.teacher_invitations where id=p_invitation_id for update;
 if inv.id is null then raise exception 'Invitation not found' using errcode='PT404'; end if;
 if inv.status <> 'pending' or inv.expires_at <= clock_timestamp() then raise exception 'The invitation is no longer valid' using errcode='PT410'; end if;
 if p_status = 'sending' then
  -- An attempt that never recorded a verdict (timeout, crash) may be sent again deliberately, but only once it can no longer be running.
  if inv.delivery_status = 'sending' and inv.delivery_attempted_at > clock_timestamp() - interval '60 seconds' then raise exception 'A delivery attempt is already in progress' using errcode='PT409'; end if;
  if inv.delivery_attempts >= 5 then raise exception 'Delivery attempt limit reached; replace the invitation' using errcode='PT409'; end if;
  update private.teacher_invitations set delivery_status='sending',delivery_attempted_at=clock_timestamp(),delivery_provider_ref=null,delivery_failure=null,
   delivery_attempts=inv.delivery_attempts+1 where id=inv.id;
  return jsonb_build_object('invitationId',inv.id,'deliveryStatus','sending','attempt',inv.delivery_attempts+1);
 else
  if inv.delivery_status <> 'sending' then raise exception 'No delivery attempt is in progress' using errcode='PT409'; end if;
  if p_status = 'sent' then
   update private.teacher_invitations set delivery_status='sent',delivery_provider_ref=ref where id=inv.id;
  else
   if p_failure is distinct from 'rejected' then raise exception 'Failure reason is not allowed' using errcode='22023'; end if;
   update private.teacher_invitations set delivery_status='failed',delivery_failure=p_failure where id=inv.id;
  end if;
 end if;
 return jsonb_build_object('invitationId',inv.id,'deliveryStatus',p_status);
end $$;

-- ---------------------------------------------------------------------------------------
-- 5. A7-14: an audited platform function to add or remove a support operator
-- ---------------------------------------------------------------------------------------
-- Platform administrators only (private.is_platform_admin); the person must exist, and be active to be added. Idempotent: a call that changes nothing writes no audit row. The audit row
-- (private.platform_audit, append only) names the actor, the person and the new state; a removal keeps the operator row with active=false (the history stays).
create or replace function private.platform_support_operator(p_user uuid,p_active boolean) returns jsonb language plpgsql security definer set search_path='' as $$
declare u uuid:=private.current_app_user_id();cur private.support_operators;changed boolean:=false;
begin
 if u is null or not private.is_platform_admin() then raise exception 'Platform administration denied' using errcode='42501';end if;
 if p_user is null or p_active is null then raise exception 'Invalid input' using errcode='23514';end if;
 perform pg_advisory_xact_lock(hashtextextended('support-operator:'||p_user,0));
 if not exists(select 1 from public.profiles p where p.id=p_user and (p.status='active' or not p_active)) then raise exception 'Person not found or not active' using errcode='PT404';end if;
 select * into cur from private.support_operators where user_id=p_user for update;
 if p_active then
  if cur.user_id is null then insert into private.support_operators(user_id,active) values(p_user,true);changed:=true;
  elsif not cur.active then update private.support_operators set active=true where user_id=p_user;changed:=true;end if;
 elsif cur.user_id is not null and cur.active then update private.support_operators set active=false where user_id=p_user;changed:=true;end if;
 if changed then perform private.write_platform_audit(u,case when p_active then 'support.operator_add' else 'support.operator_remove' end,'user',p_user,null,jsonb_build_object('active',p_active));end if;
 return jsonb_build_object('userId',p_user,'active',p_active,'changed',changed);
end $$;
create or replace function public.platform_support_operator(p_user uuid,p_active boolean) returns jsonb language sql security invoker set search_path='' as $$select private.platform_support_operator(p_user,p_active)$$;

-- ---------------------------------------------------------------------------------------
-- 6. Grants: the new private function is closed, the operator function is for signed-in callers (it refuses everybody who is not a platform administrator)
-- ---------------------------------------------------------------------------------------
revoke all on function private.emit_support_staff_notice(uuid,uuid,uuid,uuid),private.platform_support_operator(uuid,boolean),public.platform_support_operator(uuid,boolean) from public,anon,authenticated,service_role;
grant execute on function private.platform_support_operator(uuid,boolean),public.platform_support_operator(uuid,boolean) to authenticated;

-- ---------------------------------------------------------------------------------------
-- 7. Time limits: the SET clause comes back on the three replaced functions that had it, and the two new ones that write take it too (76 functions now).
-- ---------------------------------------------------------------------------------------
alter function private.support_command(text,uuid,integer,uuid,jsonb) set lock_timeout = '3s';
alter function private.notification_command(text,jsonb) set lock_timeout = '3s';
alter function private.platform_record_invitation_delivery(uuid,text,text,text) set lock_timeout = '3s';
alter function private.emit_support_staff_notice(uuid,uuid,uuid,uuid) set lock_timeout = '3s';
alter function private.platform_support_operator(uuid,boolean) set lock_timeout = '3s';

notify pgrst,'reload schema';

commit;
