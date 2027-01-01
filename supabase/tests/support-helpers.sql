-- Support helpers (20261231190000_support_helpers.sql). Disposable local PostgreSQL only; every change rolls back; synthetic data only.
--  1. the six functions are closed to anon and the service role, read-only, and fix an empty search path;
--  2. the list and the account look-up refuse everybody who is not a platform administrator, and find only accounts of the administrator's own issuer;
--  3. a helper added through platform_support_operator is in the list and in support_command('get') assignees, and leaves both when removed;
--  4. receives_support_tickets agrees with support_staff_for for every person of a space: owner, full and narrowed admins, teachers, assistants, students, helpers.
begin;
create temp table sh_results(label text primary key);grant select,insert on sh_results to authenticated,anon;
create function pg_temp.ok(v boolean,label text) returns void language plpgsql as $$begin if v is distinct from true then raise exception 'FAILED %',label;end if;insert into pg_temp.sh_results values(label);end$$;
create function pg_temp.denied(sql text,code text,label text) returns void language plpgsql as $$declare caught text;begin begin execute sql;exception when others then get stacked diagnostics caught=returned_sqlstate;end;perform pg_temp.ok(caught is not distinct from code,label||coalesce(' ['||caught||']',' [no error]'));end$$;
create function pg_temp.u(label text) returns uuid language sql immutable as $$select md5('support-helpers:person:'||label)::uuid$$;
create function pg_temp.k(label text) returns uuid language sql immutable as $$select md5('support-helpers:key:'||label)::uuid$$;
create function pg_temp.as_(label text) returns void language sql as $$select set_config('request.jwt.claims',case when label='none' then '' else
 jsonb_build_object('iss','https://securetoken.google.com/diagonproduction','aud','diagonproduction','role','authenticated','email_verified',true,
 'email','sh-'||label||'@example.test','sub','sh-'||label,'auth_time',floor(extract(epoch from now()))::bigint)::text end,true)$$;

create temp table sh_people(label text primary key);grant select on sh_people to authenticated;
insert into sh_people select unnest(array['platform','formeradmin','owner','admin','narrowadmin','teacher','supportteacher','oldsupport','assistant','supportassistant','suspendedowner','student','helper','sleeper','native']);
insert into public.profiles(id,display_name) select pg_temp.u(label),'Support '||label from sh_people;
insert into private.external_identities(profile_id,provider,issuer,subject,verified_at)
 select pg_temp.u(label),'firebase','https://securetoken.google.com/diagonproduction','sh-'||label,now() from sh_people where label<>'native';
insert into private.external_identities(profile_id,provider,issuer,subject,verified_at) values(pg_temp.u('native'),'supabase','https://gmvouqgjbtbkbhrdruzu.supabase.co/auth/v1','sh-native',now());
insert into private.platform_admins(user_id,active,note) values(pg_temp.u('platform'),true,'synthetic'),(pg_temp.u('formeradmin'),false,'synthetic');
insert into public.organizations(id,name,slug) values(pg_temp.k('R'),'Support helpers space','support-helpers-r');
insert into public.organization_memberships(organization_id,user_id,role,status,joined_at)
 select pg_temp.k('R'),pg_temp.u(l),r,s,now() from (values('owner','owner','active'),('admin','admin','active'),('narrowadmin','admin','active'),('teacher','teacher','active'),('supportteacher','teacher','active'),
  ('oldsupport','teacher','active'),('assistant','assistant','active'),('supportassistant','assistant','active'),('suspendedowner','admin','suspended')) v(l,r,s);
insert into private.organization_support_staff(organization_id,user_id,active) values(pg_temp.k('R'),pg_temp.u('oldsupport'),true);
insert into public.courses(id,organization_id,title,slug,status) values(pg_temp.k('C'),pg_temp.k('R'),'Course','support-helpers-c','published');
insert into public.course_offerings(id,course_id,name,status) values(pg_temp.k('O'),pg_temp.k('C'),'Run','active');
insert into public.enrollments(offering_id,user_id,status) values(pg_temp.k('O'),pg_temp.u('student'),'active');

-- ===== 1. Shape =====
select pg_temp.ok((select bool_and(has_function_privilege('authenticated',f,'execute') and not has_function_privilege('anon',f,'execute') and not has_function_privilege('service_role',f,'execute')) from unnest(array[
 'private.platform_support_helpers()','public.platform_support_helpers()','private.platform_support_candidate(text)','public.platform_support_candidate(text)','private.receives_support_tickets()','public.receives_support_tickets()']) f),'the six functions are for signed-in callers only');
select pg_temp.ok((select count(*)=6 and bool_and(provolatile='s' and proconfig=array['search_path=""'] and prosecdef=(pronamespace='private'::regnamespace)) from pg_proc
 where proname in ('platform_support_helpers','platform_support_candidate','receives_support_tickets')),'they are read-only, fix an empty search path, and only the private ones are definer');

-- ===== 2. Platform administrators only =====
set local role authenticated;
do $$ declare l text;begin
 foreach l in array array['formeradmin','owner','admin','teacher','assistant','student','helper','none'] loop
  perform pg_temp.as_(l);
  perform pg_temp.denied('select public.platform_support_helpers()','42501','the list is refused to '||l);
  perform pg_temp.denied($q$select public.platform_support_candidate('sh-helper')$q$,'42501','the look-up is refused to '||l);
  perform pg_temp.denied($q$select public.platform_support_operator(pg_temp.u('helper'),true)$q$,'42501','adding is refused to '||l);
 end loop;
end $$;
select pg_temp.as_('platform');
select pg_temp.ok(public.platform_support_helpers()='[]'::jsonb or not public.platform_support_helpers() @> jsonb_build_array(jsonb_build_object('userId',pg_temp.u('helper'))),'the person is not a helper yet');
select pg_temp.ok(public.platform_support_candidate('sh-helper')=pg_temp.u('helper'),'the administrator finds the account by its subject');
select pg_temp.denied($q$select public.platform_support_candidate('sh-nobody')$q$,'PT404','an account that never signed in is not found');
select pg_temp.denied($q$select public.platform_support_candidate('sh-native')$q$,'PT404','an account of another issuer is not found');
select pg_temp.denied($q$select public.platform_support_candidate('')$q$,'22023','an empty subject is refused');
select pg_temp.denied($q$select public.platform_support_candidate(null)$q$,'22023','a missing subject is refused');
select pg_temp.denied(format('select public.platform_support_candidate(%L)',repeat('x',129)),'22023','an overlong subject is refused');
reset role;update public.profiles set status='suspended' where id=pg_temp.u('sleeper');set local role authenticated;
select pg_temp.denied($q$select public.platform_support_candidate('sh-sleeper')$q$,'PT404','a suspended person is not found');

-- ===== 3. Added, assignable, removed =====
select pg_temp.as_('student');
select set_config('sh.ticket',public.support_command('create',null,null,gen_random_uuid(),jsonb_build_object('organizationId',pg_temp.k('R'),'category','video','subject','Synthetic','body','Help'))->>'id',true);
create function pg_temp.assignees() returns uuid[] language sql as $$select array(select (x->>'id')::uuid from jsonb_array_elements(public.support_command('get',current_setting('sh.ticket')::uuid,null,null,'{}')->'assignees') x)$$;
select pg_temp.as_('owner');
select pg_temp.ok(not pg_temp.u('helper')=any(pg_temp.assignees()),'not an assignee before');
select pg_temp.as_('helper');
select pg_temp.ok(not public.receives_support_tickets(),'no tickets before');
select pg_temp.as_('platform');
select pg_temp.ok((public.platform_support_operator(pg_temp.u('helper'),true)->>'changed')::boolean,'added');
select pg_temp.ok(public.platform_support_helpers() @> jsonb_build_array(jsonb_build_object('userId',pg_temp.u('helper'),'name','Support helper','accountActive',true,'subject','sh-helper')),'the list shows the helper');
select pg_temp.as_('owner');
select pg_temp.ok(pg_temp.u('helper')=any(pg_temp.assignees()),'the owner can assign the helper');
select pg_temp.as_('helper');
select pg_temp.ok(public.receives_support_tickets(),'the helper receives tickets');
select pg_temp.ok(pg_temp.u('helper')=any(pg_temp.assignees()),'and opens a ticket of a space they are not in');
reset role;update public.profiles set status='suspended' where id=pg_temp.u('helper');set local role authenticated;
select pg_temp.as_('platform');
select pg_temp.ok(public.platform_support_helpers() @> jsonb_build_array(jsonb_build_object('userId',pg_temp.u('helper'),'accountActive',false)),'a suspended helper stays listed, marked, so it can be removed');
select pg_temp.ok((public.platform_support_operator(pg_temp.u('helper'),false)->>'changed')::boolean,'and is removed');
select pg_temp.ok(not public.platform_support_helpers() @> jsonb_build_array(jsonb_build_object('userId',pg_temp.u('helper'))),'the list no longer shows the helper');
reset role;update public.profiles set status='active' where id=pg_temp.u('helper');set local role authenticated;
select pg_temp.as_('owner');
select pg_temp.ok(not pg_temp.u('helper')=any(pg_temp.assignees()),'nor do the assignees');
select pg_temp.as_('helper');
select pg_temp.ok(not public.receives_support_tickets(),'and no tickets after');
reset role;
select pg_temp.ok((select array_agg(action order by id)=array['support.operator_add','support.operator_remove'] from private.platform_audit where target_id=pg_temp.u('helper')),'both changes are in the audit');

-- ===== 4. Who is offered the ticket switch =====
set local role authenticated;
select pg_temp.as_('owner');
-- "Answer support tickets" is one switch of the staff permissions: off for an admin, on for a teacher and an assistant.
select public.staff_command('set',pg_temp.k('R'),jsonb_build_object('userId',pg_temp.u('narrowadmin'),'revision',0,'preset','admin','switches','{"handleSupport":false}'::jsonb));
select public.staff_command('set',pg_temp.k('R'),jsonb_build_object('userId',pg_temp.u('supportteacher'),'revision',0,'preset','co_teacher'));
select public.staff_command('set',pg_temp.k('R'),jsonb_build_object('userId',pg_temp.u('supportassistant'),'revision',0,'preset','helper','switches','{"handleSupport":true}'::jsonb));
do $$ declare r record;answer boolean;begin
 for r in select * from (values('owner',true),('admin',true),('narrowadmin',false),('teacher',false),('supportteacher',true),('oldsupport',true),('assistant',false),('supportassistant',true),
  ('suspendedowner',false),('student',false),('helper',false),('platform',false)) v(l,expected) loop
  perform pg_temp.as_(r.l);answer:=public.receives_support_tickets();
  perform pg_temp.ok(answer=r.expected,'the ticket switch for '||r.l||' is '||r.expected);
 end loop;
end $$;
reset role;
select pg_temp.ok((select bool_and(private.support_staff_for(pg_temp.k('R'),pg_temp.u(l))=e) from (values('owner',true),('narrowadmin',false),('supportassistant',true),('assistant',false),('student',false)) v(l,e)),'the same answers as the rule support_command uses');
set local role authenticated;
select pg_temp.as_('none');
select pg_temp.denied('select public.receives_support_tickets()','42501','a caller with no identity is refused');
reset role;
select count(*) support_helpers_tests from sh_results;
rollback;
