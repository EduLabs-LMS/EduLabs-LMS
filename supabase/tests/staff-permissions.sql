-- Staff permissions (20261231140000_staff_permissions.sql).
--  1. the tables are closed and nothing is backfilled;
--  2. each switch, alone, allows exactly its own actions and every other action is refused (all eight switches, the same probes);
--  3. the presets, the 'assigned' scope and the owner/admin rules;
--  4. invitations: the invited verified email, 7 days, one use, revoked, the sender's rights, removal.
-- "Today's access is unchanged" is proven separately, on a database before and after the migration: scripts/staff-permissions-landing.cjs
-- (it reuses the fixture between the two markers below).
--
-- Apply the migration first; this file applies nothing and ends with ROLLBACK. Local runner: LMS_SQL_ONLY=staff-permissions.
begin;
set local statement_timeout='5min';
-- fixture:begin
create function pg_temp.u(label text) returns uuid language sql immutable as $$select md5('staff-perm:person:'||label)::uuid$$;
create function pg_temp.k(label text) returns uuid language sql immutable as $$select md5('staff-perm:key:'||label)::uuid$$;
create function pg_temp.claims(label text) returns text language sql stable as $$
 select case when label='none' then '' else jsonb_build_object('iss','https://securetoken.google.com/diagonproduction','aud','diagonproduction','role','authenticated','email_verified',true,
  'email','staff-perm-'||label||'@example.test','sub','staff-perm-'||label,'auth_time',floor(extract(epoch from now()))::bigint)::text end$$;
create function pg_temp.as_(label text) returns void language sql as $$select set_config('request.jwt.claims',pg_temp.claims(label),true)$$;

-- adm, adm2: admins. teacher: instructor of C1. editor: editor of C1. ta: assistant of run O1 and of its Group G1. instr: instructor of run O2.
-- supp: a teacher who is in the support staff list. co, helper, p: staff with no assignment. invitee, late, wrong: profiles with no membership.
create temp table sf_people(label text primary key);
insert into sf_people select unnest(array['owner','adm','adm2','teacher','editor','ta','instr','supp','co','helper','p','invitee','late','wrong','student','student2','xowner']);
select pg_temp.as_('none');
insert into public.profiles(id,display_name) select pg_temp.u(label),'Staff permissions '||label from sf_people;
insert into private.external_identities(profile_id,provider,issuer,subject,verified_at)
 select pg_temp.u(label),'firebase','https://securetoken.google.com/diagonproduction','staff-perm-'||label,now() from sf_people;
insert into public.organizations(id,name,slug,status) values(pg_temp.k('R'),'Staff permissions space','staff-perm-r','active'),(pg_temp.k('X'),'Staff permissions other space','staff-perm-x','active');
insert into public.organization_memberships(organization_id,user_id,role,status,joined_at)
 select pg_temp.k(o),pg_temp.u(l),r,'active',now() from (values('R','owner','owner'),('R','adm','admin'),('R','adm2','admin'),('R','teacher','teacher'),('R','editor','teacher'),
  ('R','ta','assistant'),('R','instr','teacher'),('R','supp','teacher'),('R','co','teacher'),('R','helper','assistant'),('R','p','admin'),('X','xowner','owner')) v(o,l,r);
insert into private.organization_support_staff(organization_id,user_id,active) values(pg_temp.k('R'),pg_temp.u('supp'),true);
insert into public.courses(id,organization_id,title,slug,status) values(pg_temp.k('C1'),pg_temp.k('R'),'Course one','staff-perm-c1','published'),
 (pg_temp.k('C2'),pg_temp.k('R'),'Course two','staff-perm-c2','draft'),(pg_temp.k('X1'),pg_temp.k('X'),'Other course','staff-perm-x1','published');
insert into public.course_offerings(id,course_id,name,status) values(pg_temp.k('O1'),pg_temp.k('C1'),'Run one','active'),
 (pg_temp.k('O2'),pg_temp.k('C2'),'Run two','active'),(pg_temp.k('X1a'),pg_temp.k('X1'),'Other run','active');
insert into public.course_staff(course_id,user_id,role) values(pg_temp.k('C1'),pg_temp.u('teacher'),'instructor'),(pg_temp.k('C1'),pg_temp.u('editor'),'editor');
insert into public.offering_staff(offering_id,user_id,role) values(pg_temp.k('O1'),pg_temp.u('ta'),'teaching_assistant'),(pg_temp.k('O2'),pg_temp.u('instr'),'instructor');
insert into public.study_groups(id,offering_id,name,mode,capacity,created_by) values(pg_temp.k('G1'),pg_temp.k('O1'),'Group one','online',30,pg_temp.u('owner')),
 (pg_temp.k('G2'),pg_temp.k('O2'),'Group two','online',30,pg_temp.u('owner'));
insert into public.group_staff(group_id,user_id) values(pg_temp.k('G1'),pg_temp.u('ta'));
insert into public.group_sessions(id,group_id,title,starts_at,ends_at,original_starts_at,original_ends_at,mode,created_by,updated_by)
 values(pg_temp.k('SE'),pg_temp.k('G1'),'Session',now()-interval '2 hours',now()-interval '1 hour',now()-interval '2 hours',now()-interval '1 hour','online',pg_temp.u('owner'),pg_temp.u('owner'));
insert into public.enrollments(id,offering_id,user_id,status,enrolled_at) values(pg_temp.k('E1'),pg_temp.k('O1'),pg_temp.u('student'),'active',now()-interval '30 days'),
 (pg_temp.k('E2'),pg_temp.k('O2'),pg_temp.u('student2'),'active',now()-interval '30 days');
insert into public.course_modules(id,course_id,title,position) values(pg_temp.k('M1'),pg_temp.k('C1'),'Chapter',0);
insert into public.lessons(id,module_id,title,position,status) values(pg_temp.k('L1'),pg_temp.k('M1'),'Lesson',0,'published');
insert into public.homework_assignments(id,course_id,offering_id,lesson_id,title,status,family_id,created_by) values
 (pg_temp.k('H1'),pg_temp.k('C1'),pg_temp.k('O1'),pg_temp.k('L1'),'Homework','published',pg_temp.k('H1'),pg_temp.u('owner'));
insert into public.homework_submissions(id,assignment_id,user_id,number,status,submitted_at) values(pg_temp.k('S1'),pg_temp.k('H1'),pg_temp.u('student'),1,'submitted',now());
insert into private.exams(id,family_id,course_id,offering_id,kind,title,status,published_at,max_marks,held_on,created_by) values
 (pg_temp.k('X'),pg_temp.k('X'),pg_temp.k('C1'),pg_temp.k('O1'),'paper','Paper exam','published',now()-interval '2 days',40,(now() at time zone 'Africa/Cairo')::date,pg_temp.u('owner'));
insert into public.support_tickets(id,organization_id,requester_id,category,subject) values(pg_temp.k('T1'),pg_temp.k('R'),pg_temp.u('student'),'other','Synthetic question');
-- fixture:end

create temp table sf_results(label text primary key);
grant select,insert on sf_results to authenticated;
grant select on sf_people to authenticated;
create function pg_temp.ok(v boolean,label text) returns void language plpgsql as $$begin if v is distinct from true then raise exception 'FAILED %',label; end if; insert into pg_temp.sf_results values(label) on conflict do nothing; end$$;
-- The SQLSTATE of a statement run as that person ('ok' if it succeeds). Whatever it did is undone.
create function pg_temp.code(label text,stmt text) returns text language plpgsql as $$declare c text:='ok';begin
 perform pg_temp.as_(label);
 begin execute stmt; raise exception using errcode='SFOK1'; exception when sqlstate 'SFOK1' then c:='ok'; when others then c:=sqlstate; end;
 return c; end$$;
create function pg_temp.truth(label text,expr text) returns boolean language plpgsql as $$declare v boolean;begin perform pg_temp.as_(label); execute 'select '||expr into v; return coalesce(v,false); end$$;
-- A committed command of a person (kept until the ROLLBACK).
create function pg_temp.cmd(label text,action text,data jsonb,org text default 'R') returns jsonb language plpgsql as $$declare v jsonb;begin
 perform pg_temp.as_(label); select public.staff_command(action,pg_temp.k(org),data) into v; return v; end$$;
create function pg_temp.cmd_code(label text,action text,data jsonb,org text default 'R') returns text language sql as $$
 select pg_temp.code(label,format('select public.staff_command(%L,%L,%L)',action,pg_temp.k(org),data)) $$;
-- Change a person as the owner, keeping the revision right.
create function pg_temp.setp(target text,data jsonb,actor text default 'owner') returns jsonb language plpgsql as $$begin
 return pg_temp.cmd(actor,'set',data||jsonb_build_object('userId',pg_temp.u(target),'revision',coalesce((select revision from private.staff_permissions where organization_id=pg_temp.k('R') and user_id=pg_temp.u(target)),0)));
end$$;
create function pg_temp.only(switch text) returns jsonb language sql as $$
 select jsonb_object_agg(n,n=switch) from unnest(private.staff_switch_names()) n $$;

-- ===== 1. Closed tables, nothing backfilled =====
select pg_temp.ok((select count(*)=0 from private.staff_permissions),'the migration backfills nothing');
select pg_temp.ok((select bool_and(relrowsecurity) from pg_class where oid in ('private.staff_permissions'::regclass,'private.staff_invitations'::regclass,'private.staff_audit'::regclass)),'row security is on');
select pg_temp.ok((select bool_and(not has_table_privilege(r,t,'select,insert,update,delete')) from unnest(array['anon','authenticated','service_role']) r,
 unnest(array['private.staff_permissions','private.staff_invitations','private.staff_audit']) t),'no API role touches the tables');
select pg_temp.ok((select bool_and(not has_function_privilege('anon',p.oid,'execute')) from pg_proc p where p.proname in ('staff_command','staff_invitation_preview','accept_staff_invitation','staff_course_rights')),'anon cannot call the entry points');
select pg_temp.ok((select bool_and(not has_function_privilege('authenticated',p.oid,'execute')) from pg_proc p join pg_namespace n on n.oid=p.pronamespace
 where n.nspname='private' and p.proname in ('staff_write','staff_assign','staff_missing_switch','staff_actor','staff_invitation_check','staff_grants','staff_has')),'the helpers are not callable');

-- ===== 2. One switch at a time =====
-- name, the switch(es) that allow it, the statement. 'view' = every record allows it.
create temp table sf_probes(name text primary key, needs text[] not null, stmt text not null);
insert into sf_probes values
 ('attendance','{takeAttendance}',format('select public.group_command(%L,''attendance'',(select version from public.study_groups where id=%L),%L)',pg_temp.k('G1'),pg_temp.k('G1'),jsonb_build_object('sessionId',pg_temp.k('SE'),'sessionVersion',0,'marks','[]'::jsonb))),
 ('grade homework','{correctHomework}',format('select public.homework_work(%L,''grade'',%L,1,''{}'')',pg_temp.k('H1'),pg_temp.k('S1'))),
 ('release homework','{releaseResults}',format('select public.homework_work(%L,''release'',%L,1,''{}'')',pg_temp.k('H1'),pg_temp.k('S1'))),
 ('create course','{editContent}',format('select public.create_teacher_course(%L,''New course'',''staff-perm-new'')',pg_temp.k('R'))),
 ('edit course','{editContent}',format('select public.course_update(%L,(select updated_at from public.courses where id=%L),''{"title":"Renamed"}'')',pg_temp.k('C1'),pg_temp.k('C1'))),
 ('edit academics','{editContent}',format('select public.academic_command(''program.create'',%L,null,null,''{"name":"Programme"}'')',pg_temp.k('R'))),
 ('edit group','{manageStudents}',format('select public.group_command(%L,''edit'',1,''{}'')',pg_temp.k('G1'))),
 ('invite link','{manageStudents}',format('select public.student_administration(''links'',%L)',pg_temp.k('O1'))),
 ('list staff','{manageStaff}',format('select public.staff_command(''list'',%L,''{}'')',pg_temp.k('R'))),
 ('support reply','{handleSupport}',format('select public.support_command(''reply'',%L,0,%L,''{"body":"Answer"}'')',pg_temp.k('T1'),pg_temp.k('req'))),
 ('course report','{seeReports}',format('select public.report_course(%L,null)',pg_temp.k('C1'))),
 ('group report','{seeReports}',format('select public.report_group(%L,null)',pg_temp.k('G1'))),
 ('student report','{seeReports}',format('select public.report_student(%L,%L,null)',pg_temp.u('student'),pg_temp.k('O1'))),
 ('attention report','{seeReports}',format('select public.report_attention(%L,0)',pg_temp.k('O1'))),
 ('groups report','{seeReports}',format('select public.report_groups(array[%L]::uuid[])',pg_temp.k('G1'))),
 ('view course','{view}',format('select public.course_structure(%L)',pg_temp.k('C1')));
grant select on sf_probes to authenticated;
create temp table sf_seen(switch text, name text, code text, primary key(switch,name));
do $$ declare s text; pr record; begin
 foreach s in array array_append(private.staff_switch_names(),'view') loop
  perform pg_temp.setp('p',jsonb_build_object('preset','admin','switches',pg_temp.only(s)));
  for pr in select * from pg_temp.sf_probes loop
   insert into pg_temp.sf_seen values(s,pr.name,pg_temp.code('p',pr.stmt));
  end loop;
 end loop;
end $$;
-- A refusal is 42501 ('support reply' answers PT404 to someone who may not see the ticket). Anything else passed the permission check.
do $$ declare r record; refused boolean; allowed boolean; begin
 for r in select s.switch,s.name,s.code,p.needs from pg_temp.sf_seen s join pg_temp.sf_probes p using(name) loop
  refused:=r.code in ('42501','PT404','PT403');
  allowed:=r.needs='{view}' or r.switch=any(r.needs);
  if refused=allowed then raise exception 'FAILED switch % on "%": code %, expected %',r.switch,r.name,r.code,case when allowed then 'allowed' else 'refused' end; end if;
  perform pg_temp.ok(true,'switch '||r.switch||': '||r.name||case when allowed then ' allowed' else ' refused' end);
 end loop;
end $$;
-- The same switches as the database functions the screens read.
select pg_temp.setp('p',jsonb_build_object('preset','admin','switches',pg_temp.only('correctHomework')));
select pg_temp.ok(pg_temp.truth('p',format('private.homework_staff(%L,''correct'')',pg_temp.k('H1'))) and not pg_temp.truth('p',format('private.homework_staff(%L,''release'')',pg_temp.k('H1')))
 and pg_temp.truth('p',format('private.exam_staff(%L,''correct'')',pg_temp.k('X'))) and not pg_temp.truth('p',format('private.exam_staff(%L,''release'')',pg_temp.k('X'))),'correct: homework and exams, not release');
select pg_temp.setp('p',jsonb_build_object('preset','admin','switches',pg_temp.only('releaseResults')));
select pg_temp.ok(pg_temp.truth('p',format('private.homework_staff(%L,''release'')',pg_temp.k('H1'))) and not pg_temp.truth('p',format('private.homework_staff(%L,''correct'')',pg_temp.k('H1')))
 and pg_temp.truth('p',format('private.exam_staff(%L,''release'')',pg_temp.k('X'))) and not pg_temp.truth('p',format('private.exam_staff(%L,''correct'')',pg_temp.k('X'))),'release: homework and exams, not correct');
-- Row security: the group audit and course rows follow the record.
select pg_temp.setp('p',jsonb_build_object('preset','admin','switches',pg_temp.only('view')));
select pg_temp.as_('p'); set local role authenticated;
select pg_temp.ok((select count(*)=2 from public.courses where id in (pg_temp.k('C1'),pg_temp.k('C2'))) and (select count(*)=2 from public.enrollments where id in (pg_temp.k('E1'),pg_temp.k('E2'))),'view only, whole space: every course and enrollment is readable');
select pg_temp.ok((select count(*)=1 from public.organization_memberships where organization_id=pg_temp.k('R')),'a narrower admin reads only their own membership row');
reset role;
select pg_temp.setp('p','{"preset":"admin"}');
select pg_temp.as_('p'); set local role authenticated;
select pg_temp.ok((select count(*)>5 from public.organization_memberships where organization_id=pg_temp.k('R')),'an admin with every switch is still an admin');
reset role;

-- ===== 3. Presets, scope, owner and admin rules =====
select pg_temp.setp('co','{"preset":"co_teacher"}');
select pg_temp.ok((select preset='co_teacher' and scope='space' and take_attendance and correct_homework and release_results and edit_content and manage_students and not manage_staff and handle_support and see_reports
 from private.staff_permissions where user_id=pg_temp.u('co')),'the co-teacher preset');
select pg_temp.setp('helper','{"preset":"helper"}');
select pg_temp.ok((select preset='helper' and take_attendance and correct_homework and not (release_results or edit_content or manage_students or manage_staff or handle_support or see_reports)
 from private.staff_permissions where user_id=pg_temp.u('helper')),'the helper preset');
select pg_temp.setp('helper','{"switches":{"releaseResults":true}}');
select pg_temp.ok((select preset='custom' and release_results and take_attendance from private.staff_permissions where user_id=pg_temp.u('helper')),'the owner changes one switch of one person');
select pg_temp.ok(pg_temp.truth('helper',format('private.homework_staff(%L,''release'')',pg_temp.k('H1'))) and not pg_temp.truth('ta',format('private.can_manage_offering(%L)',pg_temp.k('O1'))),'and it counts at once, for that person only');
-- A record replaces the old per-course assistant flags.
select pg_temp.setp('ta','{"preset":"helper","scope":"assigned","switches":{"correctHomework":false}}');
select pg_temp.ok(not pg_temp.truth('ta',format('private.homework_staff(%L,''correct'')',pg_temp.k('H1'))) and not pg_temp.truth('ta',format('private.course_assistant_right(%L,%L,''correct'')',pg_temp.k('O1'),pg_temp.k('C1')))
 and pg_temp.truth('ta',format('private.can_manage_group(%L)',pg_temp.k('G1'))),'the assigned assistant loses correction and keeps attendance');
select pg_temp.ok(pg_temp.truth('ta',format('private.can_support_offering(%L)',pg_temp.k('O1'))) and not pg_temp.truth('ta',format('private.can_support_offering(%L)',pg_temp.k('O2'))),'assigned scope: their run only');
select pg_temp.setp('teacher','{"preset":"co_teacher","scope":"assigned","switches":{"seeReports":false}}');
select pg_temp.ok(pg_temp.truth('teacher',format('private.can_edit_course(%L)',pg_temp.k('C1'))) and not pg_temp.truth('teacher',format('private.can_edit_course(%L)',pg_temp.k('C2')))
 and pg_temp.code('teacher',format('select public.report_course(%L,null)',pg_temp.k('C1')))='42501','a course instructor under a record: own course, and no reports');
select pg_temp.setp('teacher','{"courseIds":[]}');
select pg_temp.ok(not pg_temp.truth('teacher',format('private.can_edit_course(%L)',pg_temp.k('C1'))),'taking the assignment away takes the course away');
select pg_temp.setp('teacher',jsonb_build_object('courseIds',jsonb_build_array(pg_temp.k('C2'))));
select pg_temp.ok(pg_temp.truth('teacher',format('private.can_edit_course(%L)',pg_temp.k('C2'))) and pg_temp.truth('teacher',format('private.can_manage_offering(%L)',pg_temp.k('O2'))),'assigning another course gives it');
select pg_temp.ok((select count(*)=2 and count(*) filter (where can_edit)=1 from public.staff_course_rights(array[pg_temp.k('C1'),pg_temp.k('C2')]) where pg_temp.truth('teacher','true')),'the server rights call answers per course, from the database rule');
select pg_temp.ok(pg_temp.cmd_code('owner','set',jsonb_build_object('userId',pg_temp.u('teacher'),'revision',99,'preset','helper'))='PT409','a stale revision is refused');
select pg_temp.ok(pg_temp.cmd_code('owner','set',jsonb_build_object('userId',pg_temp.u('instr'),'switches',pg_temp.only('takeAttendance')))='22023','a first record starts from a preset');
select pg_temp.ok(pg_temp.cmd_code('owner','set',jsonb_build_object('userId',pg_temp.u('instr'),'preset','co_teacher','switches','{"manageStaff":true}'::jsonb))='22023','manage staff is for admins only');
select pg_temp.ok(pg_temp.cmd_code('owner','set',jsonb_build_object('userId',pg_temp.u('instr'),'preset','co_teacher','role','owner'))='42501','the owner cannot make another owner');
select pg_temp.ok(pg_temp.cmd_code('owner','invite',jsonb_build_object('email','o@example.test','preset','custom','role','owner','scope','space','switches','{}'::jsonb,'tokenHash',repeat('a',64))) in ('42501','22023'),'nobody invites an owner');
select pg_temp.ok(pg_temp.cmd_code('adm','set',jsonb_build_object('userId',pg_temp.u('owner'),'preset','helper'))='42501' and pg_temp.cmd_code('adm','remove',jsonb_build_object('userId',pg_temp.u('owner')))='42501','the owner cannot be changed or removed');
select pg_temp.ok(pg_temp.cmd_code('owner','remove',jsonb_build_object('userId',pg_temp.u('owner')))='42501' and pg_temp.cmd_code('adm','set',jsonb_build_object('userId',pg_temp.u('adm'),'preset','admin'))='42501','nobody changes their own access');
select pg_temp.ok(pg_temp.cmd_code('adm','set',jsonb_build_object('userId',pg_temp.u('instr'),'preset','co_teacher'))='ok','an admin changes a teacher');
select pg_temp.ok(pg_temp.cmd_code('adm','remove',jsonb_build_object('userId',pg_temp.u('instr')))='ok','an admin removes a teacher');
select pg_temp.ok(pg_temp.cmd_code('adm','set',jsonb_build_object('userId',pg_temp.u('instr'),'preset','admin'))='42501','an admin cannot make an admin');
select pg_temp.ok(pg_temp.cmd_code('adm','set',jsonb_build_object('userId',pg_temp.u('adm2'),'preset','helper'))='42501' and pg_temp.cmd_code('adm','remove',jsonb_build_object('userId',pg_temp.u('adm2')))='42501','an admin cannot change or remove an admin');
select pg_temp.ok(pg_temp.cmd_code('adm','invite',jsonb_build_object('email','n@example.test','preset','admin','tokenHash',repeat('b',64)))='42501','an admin cannot invite an admin');
select pg_temp.ok(pg_temp.cmd_code('adm','invite',jsonb_build_object('email','n@example.test','preset','helper','tokenHash',repeat('b',64)))='ok','an admin invites an assistant');
select pg_temp.ok(pg_temp.cmd_code('owner','set',jsonb_build_object('userId',pg_temp.u('adm2'),'preset','helper'))='ok','the owner changes an admin');
select pg_temp.ok(pg_temp.cmd_code('owner','remove',jsonb_build_object('userId',pg_temp.u('adm2')))='ok','the owner removes an admin');
select pg_temp.ok(pg_temp.cmd_code('co','list','{}')='42501' and pg_temp.cmd_code('supp','list','{}')='42501' and pg_temp.cmd_code('student','list','{}')='42501'
 and pg_temp.cmd_code('xowner','list','{}')='42501','teachers, students and other spaces cannot manage staff');
-- An admin cannot give what they do not have.
select pg_temp.setp('adm','{"preset":"admin","switches":{"releaseResults":false}}');
select pg_temp.ok(pg_temp.cmd_code('adm','set',jsonb_build_object('userId',pg_temp.u('co'),'revision',1,'switches','{"handleSupport":false}'::jsonb))='ok','an admin turns off what someone has');
select pg_temp.ok(pg_temp.cmd_code('adm','set',jsonb_build_object('userId',pg_temp.u('instr'),'preset','co_teacher'))='42501'
 and pg_temp.cmd_code('adm','invite',jsonb_build_object('email','r@example.test','preset','co_teacher','tokenHash',repeat('c',64)))='42501','an admin cannot give a switch they lack');
select pg_temp.setp('adm','{"switches":{"manageStaff":false}}');
select pg_temp.ok(pg_temp.cmd_code('adm','list','{}')='42501','an admin without "manage staff" manages nobody');
select pg_temp.setp('adm','{"preset":"admin"}');
-- A teacher without "edit course content" can no longer create a course; with it, again.
select pg_temp.setp('instr','{"preset":"co_teacher","switches":{"editContent":false}}');
select pg_temp.ok((select role='teacher' from public.organization_memberships where organization_id=pg_temp.k('R') and user_id=pg_temp.u('instr'))
 and pg_temp.code('instr',format('select public.create_teacher_course(%L,''Another'',''staff-perm-another'')',pg_temp.k('R')))='42501','no edit switch, no new course');
select pg_temp.setp('instr','{"switches":{"editContent":true}}');
select pg_temp.ok(pg_temp.code('instr',format('select public.create_teacher_course(%L,''Another'',''staff-perm-another'')',pg_temp.k('R')))='ok','with the switch, a new course');
-- Support staff list and assignees follow the switch.
select pg_temp.ok(private.support_staff_for(pg_temp.k('R'),pg_temp.u('adm')) and private.support_staff_for(pg_temp.k('R'),pg_temp.u('supp')) and not private.support_staff_for(pg_temp.k('R'),pg_temp.u('helper')),'support staff: admin with the switch and the listed teacher');
select pg_temp.setp('supp','{"preset":"helper"}');
select pg_temp.ok(not private.support_staff_for(pg_temp.k('R'),pg_temp.u('supp')),'a record replaces the old support list');

-- Removal takes everything away at once.
select pg_temp.ok((pg_temp.cmd('owner','remove',jsonb_build_object('userId',pg_temp.u('editor')))->>'removed')::boolean,'remove');
select pg_temp.ok(not pg_temp.truth('editor',format('private.can_edit_course(%L)',pg_temp.k('C1'))) and not pg_temp.truth('editor',format('private.can_view_course(%L)',pg_temp.k('C1')))
 and (select status='suspended' from public.organization_memberships where user_id=pg_temp.u('editor')),'a removed person sees nothing');

-- ===== 4. Invitations =====
create function pg_temp.invite(email text,hash text,extra jsonb default '{}',actor text default 'owner') returns uuid language sql as $$
 select (pg_temp.cmd(actor,'invite',jsonb_build_object('email',email,'preset','helper','tokenHash',hash)||extra)->>'invitationId')::uuid $$;
create function pg_temp.accept(label text,hash text) returns text language sql as $$ select pg_temp.code(label,format('select public.accept_staff_invitation(%L)',hash)) $$;
select pg_temp.invite('Staff-Perm-Invitee@Example.test',repeat('1',64),jsonb_build_object('scope','assigned','courseIds',jsonb_build_array(pg_temp.k('C1'))));
select pg_temp.ok((select email='staff-perm-invitee@example.test' and expires_at>now()+interval '6 days 23 hours' and expires_at<=clock_timestamp()+interval '7 days' and status='pending'
 from private.staff_invitations where token_hash=decode(repeat('1',64),'hex')),'an invitation: lowercased email, 7 days');
select pg_temp.ok(pg_temp.accept('wrong',repeat('1',64))='42501','another email cannot accept');
select pg_temp.ok(pg_temp.code('wrong',format('select public.staff_invitation_preview(%L)',repeat('1',64)))='42501','nor read it');
select pg_temp.as_('invitee');
select set_config('request.jwt.claims',(pg_temp.claims('invitee')::jsonb||'{"email_verified":false}')::text,true);
do $$ begin perform public.accept_staff_invitation(repeat('1',64)); raise exception 'FAILED an unverified email accepted'; exception when sqlstate '42501' then null; end $$;
select pg_temp.ok(pg_temp.code('invitee',format('select public.staff_invitation_preview(%L)',repeat('1',64)))='ok','the invited person reads it');
select pg_temp.ok(pg_temp.accept('invitee',repeat('9',64))='PT404','an unknown link');
select pg_temp.as_('invitee'); select public.accept_staff_invitation(repeat('1',64));
select pg_temp.ok((select role='assistant' and status='active' from public.organization_memberships where user_id=pg_temp.u('invitee'))
 and (select preset='custom' and scope='assigned' and take_attendance and correct_homework and not release_results from private.staff_permissions where user_id=pg_temp.u('invitee'))
 and (select array_agg(course_id)=array[pg_temp.k('C1')] from public.course_staff where user_id=pg_temp.u('invitee')),'accepting gives the role, the switches and the courses');
select pg_temp.ok(pg_temp.accept('invitee',repeat('1',64))='PT409','a link works once');
select pg_temp.invite('staff-perm-late@example.test',repeat('2',64));
update private.staff_invitations set expires_at=clock_timestamp()-interval '1 second' where token_hash=decode(repeat('2',64),'hex');
select pg_temp.ok(pg_temp.accept('late',repeat('2',64))='PT410' and not exists(select 1 from public.organization_memberships where user_id=pg_temp.u('late')),'an expired link gives nothing');
select pg_temp.invite('staff-perm-late@example.test',repeat('3',64));
select pg_temp.invite('staff-perm-late@example.test',repeat('4',64));
select pg_temp.ok(pg_temp.accept('late',repeat('3',64))='PT410','a newer invitation replaces the older one');
select pg_temp.cmd('owner','revoke_invite',jsonb_build_object('invitationId',(select id from private.staff_invitations where token_hash=decode(repeat('4',64),'hex'))));
select pg_temp.ok(pg_temp.accept('late',repeat('4',64))='PT410','a revoked link');
select pg_temp.invite('staff-perm-late@example.test',repeat('5',64),'{}','adm');
select pg_temp.setp('adm','{"switches":{"manageStaff":false}}');
select pg_temp.ok(pg_temp.accept('late',repeat('5',64))='PT410','a link dies with its sender''s right to invite');
select pg_temp.invite('staff-perm-teacher@example.test',repeat('6',64));
select pg_temp.ok(pg_temp.accept('teacher',repeat('6',64))='PT409','an invitation never changes a current staff member');
select pg_temp.invite('staff-perm-editor@example.test',repeat('7',64),'{"preset":"co_teacher"}');
select pg_temp.ok(pg_temp.accept('editor',repeat('7',64))='ok','a removed person can be invited again');
select pg_temp.as_('editor'); select public.accept_staff_invitation(repeat('7',64));
select pg_temp.ok((select role='teacher' and status='active' from public.organization_memberships where user_id=pg_temp.u('editor'))
 and not exists(select 1 from public.course_staff where user_id=pg_temp.u('editor')),'and starts clean: the old assignments are gone');
select pg_temp.ok((select count(*)>=10 from private.staff_audit where organization_id=pg_temp.k('R')),'staff changes are audited');

-- ===== 5. The entry points as the signed-in role the app uses (not as the test's owner role) =====
select pg_temp.invite('staff-perm-wrong@example.test',repeat('8',64));
select pg_temp.as_('owner'); set local role authenticated;
select pg_temp.ok((public.staff_command('list',pg_temp.k('R'),'{}')->>'canManageAdmins')::boolean,'authenticated: the owner lists the staff');
select pg_temp.ok((select count(*)=2 and bool_and(can_edit) from public.staff_course_rights(array[pg_temp.k('C1'),pg_temp.k('C2')])),'authenticated: the course rights call');
select pg_temp.as_('wrong');
select pg_temp.ok(public.staff_invitation_preview(repeat('8',64))->>'role'='assistant','authenticated: preview');
select pg_temp.ok(public.accept_staff_invitation(repeat('8',64))->>'role'='assistant','authenticated: accept');
select pg_temp.ok((select count(*)>0 from public.courses where organization_id=pg_temp.k('R')),'authenticated: row security lets the new helper read the courses');
do $$ begin perform private.staff_write(pg_temp.k('R'),pg_temp.u('wrong'),'{}',null); raise exception 'FAILED a helper function was callable'; exception when insufficient_privilege then null; end $$;
do $$ begin perform 1 from private.staff_permissions; raise exception 'FAILED the table was readable'; exception when insufficient_privilege then null; end $$;
reset role;

select count(*)::int as staff_permissions_tests from sf_results;
rollback;
