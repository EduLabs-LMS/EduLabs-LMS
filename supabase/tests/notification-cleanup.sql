-- The age rules of the weekly clean-up (migration 20261231150000): read notices after 90 days, unread after 365, nothing newer. Rolled back.
begin;
create temp table nc_results(name text primary key);
grant select,insert on nc_results to authenticated,anon,service_role;
create function pg_temp.ok(value boolean,label text) returns void language plpgsql as $$ begin if value is distinct from true then raise exception 'FAILED %',label; end if;insert into pg_temp.nc_results values(label); end $$;
create function pg_temp.denied(statement text,code text,label text) returns void language plpgsql as $$ declare caught text;begin begin execute statement;exception when others then get stacked diagnostics caught=returned_sqlstate;end;if caught is distinct from code then raise exception 'FAILED % expected % got %',label,code,caught;end if;insert into pg_temp.nc_results values(label);end $$;
insert into private.notification_events(event_key,event_type,organization_id,resource_id,revoked_at,closed_at) values
 ('nc-r-89d','account_approved','20000000-0000-0000-0000-000000000001',gen_random_uuid(),null,null),
 ('nc-r-90d','account_approved','20000000-0000-0000-0000-000000000001',gen_random_uuid(),null,null),
 ('nc-r-2y','account_approved','20000000-0000-0000-0000-000000000001',gen_random_uuid(),null,null),
 ('nc-r-new','account_approved','20000000-0000-0000-0000-000000000001',gen_random_uuid(),null,null),
 ('nc-u-100d','account_approved','20000000-0000-0000-0000-000000000001',gen_random_uuid(),null,null),
 ('nc-u-364d','account_approved','20000000-0000-0000-0000-000000000001',gen_random_uuid(),null,null),
 ('nc-u-365d','account_approved','20000000-0000-0000-0000-000000000001',gen_random_uuid(),null,null),
 ('nc-u-new','account_approved','20000000-0000-0000-0000-000000000001',gen_random_uuid(),null,null),
 ('nc-u-revoked','account_approved','20000000-0000-0000-0000-000000000001',gen_random_uuid(),now()-interval '20 days',null),
 ('nc-r-closed','account_approved','20000000-0000-0000-0000-000000000001',gen_random_uuid(),null,now()-interval '20 days'),
 ('nc-held','account_approved','20000000-0000-0000-0000-000000000001',gen_random_uuid(),null,null);
create temp table nc_cases(label text primary key,age interval,was_read boolean,stays boolean);
insert into nc_cases values
 ('r-89d',interval '89 days 23 hours',true,true),
 ('r-90d',interval '90 days 1 hour',true,false),
 ('r-2y',interval '700 days',true,false),
 ('r-new',interval '1 hour',true,true),
 ('u-100d',interval '100 days',false,true),
 ('u-364d',interval '364 days 23 hours',false,true),
 ('u-365d',interval '365 days 1 hour',false,false),
 ('u-new',interval '1 minute',false,true),
 ('u-revoked',interval '30 days',false,true),
 ('r-closed',interval '30 days',true,true),
 ('held',interval '400 days',false,true);
insert into public.notifications(event_id,recipient_id,event_type,created_at,read_at)
 select e.id,'10000000-0000-0000-0000-000000000006','account_approved',now()-c.age,case when c.was_read then now()-c.age end from nc_cases c join private.notification_events e on e.event_key='nc-'||c.label;
insert into private.push_subscriptions(id,user_id,endpoint,p256dh,auth,active) values('bc000000-0000-0000-0000-000000000001','10000000-0000-0000-0000-000000000006','https://fcm.googleapis.com/fcm/send/nc','p','a',true);
insert into private.notification_deliveries(notification_id,subscription_id,status)
 select n.id,'bc000000-0000-0000-0000-000000000001','pending' from public.notifications n join private.notification_events e on e.id=n.event_id where e.event_key='nc-held';
create temp table nc_before as select to_jsonb(n) row_ from public.notifications n;
select set_config('nc.events',(select count(*) from private.notification_events)::text,true);

set local role authenticated;
select pg_temp.denied($q$select public.worker_retention_preview()$q$,'42501','a signed-in client cannot see the counts');
reset role;
set local role anon;
select pg_temp.denied($q$select public.worker_retention_preview()$q$,'42501','anonymous cannot see the counts');
reset role;
set local role service_role;
create temp table nc_dry as select public.worker_retention_preview() r;
reset role;
select pg_temp.ok((select (r->>'notices')::int=3 and (r->>'readNotices')::int=2 and (r->>'unreadNotices')::int=1 and (r->>'waitingOnDelivery')::int=1 from nc_dry),'the dry run counts 2 read, 1 unread and 1 waiting');
select pg_temp.ok((select count(*) from public.notifications n)=(select count(*) from nc_before) and not exists(select to_jsonb(n) from public.notifications n except select row_ from nc_before),'the dry run changes nothing');

set local role service_role;
create temp table nc_run as select public.worker_task('retention','{"force":true}') r;
reset role;
select pg_temp.ok((select (r#>>'{deleted,notices}')::int=3 and (r#>>'{due,notices}')::int=3 and (r->>'finished')::boolean from nc_run),'the run deletes what the dry run counted');
select pg_temp.ok((select bool_and(c.stays=exists(select 1 from public.notifications n join private.notification_events e on e.id=n.event_id where e.event_key='nc-'||c.label)) from nc_cases c),
 'each case stays or goes by its age and whether it was read');
select pg_temp.ok(not exists(select 1 from nc_before b where (b.row_->>'created_at')::timestamptz>now()-interval '90 days'
 and not exists(select 1 from public.notifications n where to_jsonb(n)=b.row_)),'no notice newer than 90 days was deleted or changed');
select pg_temp.ok(not exists(select 1 from nc_before b where b.row_->>'read_at' is null and (b.row_->>'created_at')::timestamptz>now()-interval '365 days'
 and not exists(select 1 from public.notifications n where to_jsonb(n)=b.row_)),'no unread notice newer than 365 days was deleted or changed');
select pg_temp.ok((select count(*)::text=current_setting('nc.events') from private.notification_events),'no event was deleted');
set local role service_role;
select pg_temp.ok((public.worker_task('retention','{}')->>'reason')='not_due','and it runs once a week');
reset role;
select count(*)::integer as notification_cleanup_tests from nc_results;
rollback;
