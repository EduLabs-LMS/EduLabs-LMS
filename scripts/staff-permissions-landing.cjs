// Only called by the localhost disposable database harness. No development access.
// "Existing staff keep exactly today's access on the day 20261231140000_staff_permissions.sql lands": a database of its own is built from every
// migration BEFORE that file, the fixture of supabase/tests/staff-permissions.sql is loaded, everything each person can do and read is recorded,
// the migration file is applied to that same data, and the record is taken again. The two must be identical.
const assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path'), { randomUUID } = require('node:crypto');
const TARGET = '20261231140000_staff_permissions.sql';

// What one person may do, asked of the database functions the policies and commands use.
const RIGHTS = `
with c as (select id, organization_id from public.courses where organization_id in (pg_temp.k('R'),pg_temp.k('X'))),
o as (select o.id, o.course_id from public.course_offerings o join c on c.id=o.course_id), g as (select id from public.study_groups where offering_id in (select id from o)),
orgs as (select id from public.organizations where id in (pg_temp.k('R'),pg_temp.k('X'))), people as (select pg_temp.u(label) id, label from sf_people),
caps(cap) as (values ('author'),('grade'),('manage'),('correct'),('release'),('view'))
select 'org_role '||orgs.id||' '||r.role k, private.has_org_role(orgs.id,array[r.role])::text v from orgs, (values ('owner'),('admin'),('teacher'),('assistant')) r(role)
union all select 'spaces', coalesce((select jsonb_agg(to_jsonb(s) order by s.organization_id)::text from private.my_space_roles() s),'')
union all select 'course '||c.id, concat_ws(',',private.can_edit_course(c.id),private.is_course_staff(c.id),private.can_view_course(c.id),private.can_manage_course_staff(c.id),private.homework_course_manager(c.id),private.caller_course_edit(c.id)) from c
union all select 'run '||o.id, concat_ws(',',private.can_manage_offering(o.id),private.can_support_offering(o.id),private.course_assistant_right(o.id,o.course_id,'correct'),private.course_assistant_right(o.id,o.course_id,'release'),
  (select concat_ws('/',r.manage,r.support) from private.caller_offering_rights(o.id) r)) from o
union all select 'group '||g.id, concat_ws(',',private.can_manage_group(g.id),private.can_view_group(g.id)) from g
union all select 'homework '||h.id||' '||caps.cap, private.homework_staff(h.id,caps.cap)::text from public.homework_assignments h, caps where h.course_id in (select id from c)
union all select 'exam '||e.id||' '||caps.cap, private.exam_staff(e.id,caps.cap)::text from private.exams e, caps where e.course_id in (select id from c)
union all select 'editable', coalesce(array_to_string(array(select x::text from private.caller_editable_courses() x order by 1),','),'')
union all select 'managed runs', coalesce(array_to_string(array(select x::text from private.caller_managed_offerings() x order by 1),','),'')
union all select 'supported runs', coalesce(array_to_string(array(select x::text from private.my_supported_offerings() x order by 1),','),'')
union all select 'managed groups', coalesce(array_to_string(array(select x::text from private.caller_managed_groups() x order by 1),','),'')
union all select 'course access', coalesce((select jsonb_agg(to_jsonb(a) order by a.course_id)::text from private.my_course_access() a),'')
union all select 'course access 2', coalesce((select jsonb_agg(to_jsonb(a) order by a.course_id)::text from private.caller_course_access() a),'')
union all select 'profiles seen', coalesce(array_to_string(array(select x::text from private.my_visible_profiles() x order by 1),','),'')
union all select 'profile '||p.label, private.can_view_profile(p.id)::text from people p
union all select 'support '||p.label, private.support_staff_for(pg_temp.k('R'),p.id)::text from people p
union all select 'link issuer '||o.id||' '||p.label, private.student_link_issuer(o.id,p.id)::text from o, people p`;

// Commands whose own bodies changed: the SQLSTATE each answers (nothing is kept).
const COMMANDS = [
  `select public.create_teacher_course(pg_temp.k('R'),'Landing','staff-perm-landing')`,
  `select public.course_update(pg_temp.k('C1'),(select updated_at from public.courses where id=pg_temp.k('C1')),'{"title":"Renamed"}')`,
  `select public.course_update(pg_temp.k('C1'),(select updated_at from public.courses where id=pg_temp.k('C1')),'{"status":"archived"}')`,
  `select public.course_run(pg_temp.k('C1'))`, `select public.course_run(pg_temp.k('C2'))`,
  `select public.academic_command('program.create',pg_temp.k('R'),null,null,'{"name":"Programme"}')`,
  `select public.group_command(pg_temp.k('G1'),'edit',(select version from public.study_groups where id=pg_temp.k('G1')),'{}')`,
  `select public.group_command(pg_temp.k('G1'),'attendance',(select version from public.study_groups where id=pg_temp.k('G1')),jsonb_build_object('sessionId',pg_temp.k('SE'),'sessionVersion',0,'marks','[]'::jsonb))`,
  `select public.report_course(pg_temp.k('C1'),null)`, `select public.report_course(pg_temp.k('C2'),null)`,
  `select public.report_group(pg_temp.k('G1'),null)`, `select public.report_student(pg_temp.u('student'),pg_temp.k('O1'),null)`,
  `select public.report_attention(pg_temp.k('O1'),0)`, `select public.report_attention(null,0)`, `select public.report_groups(array[pg_temp.k('G1')])`,
  `select public.student_administration('links',pg_temp.k('O1'))`, `select public.support_command('get',pg_temp.k('T1'))`,
];
// Row security, as the signed-in role: every public table it may read.
const TABLES = ['courses', 'course_modules', 'lessons', 'course_offerings', 'course_staff', 'offering_staff', 'study_groups', 'group_staff', 'group_sessions', 'group_memberships',
  'enrollments', 'enrollment_requests', 'homework_assignments', 'homework_submissions', 'lesson_progress', 'organization_memberships', 'organizations', 'profiles',
  'support_tickets', 'media_assets', 'session_attendance', 'academic_programs'];

module.exports = async function (makeClient, db) {
  const first = await makeClient(), { host, port, user, options } = first.connectionParameters || first, Client = first.constructor;
  const name = 'staff_landing_' + randomUUID().replaceAll('-', '');
  await first.query(`create database ${name} template template0`);
  const c = new Client({ host, port, user, options, database: name });
  try {
    await c.connect();
    await c.query(fs.readFileSync('supabase/tests/local-bootstrap.sql', 'utf8').replace(/create role (\w+) ([^;]+);/g,
      (_, role, flags) => `do $$ begin if not exists(select 1 from pg_roles where rolname='${role}') then create role ${role} ${flags}; end if; end $$;`));
    const files = fs.readdirSync('supabase/migrations').filter(n => n.endsWith('.sql')).sort();
    assert.ok(files.includes(TARGET));
    for (const file of files.filter(n => n < TARGET)) {
      if (file.endsWith('_complete_lesson_workflows.sql')) await c.query(fs.readFileSync('supabase/seed.sql', 'utf8'));
      await c.query(fs.readFileSync(path.join('supabase/migrations', file), 'utf8'));
    }
    const suite = fs.readFileSync('supabase/tests/staff-permissions.sql', 'utf8');
    const fixture = suite.slice(suite.indexOf('-- fixture:begin'), suite.indexOf('-- fixture:end'));
    assert.ok(fixture.includes('sf_people') && !fixture.includes('staff_command'), 'the fixture uses nothing of the new migration');
    await c.query(fixture);
    // Flags the owner already set for an assistant, a suspended and an invited member: today's special cases.
    await c.query(`insert into private.homework_assistant_permissions(course_id,user_id,can_correct,can_release,updated_by,updated_at) values(pg_temp.k('C1'),pg_temp.u('ta'),false,true,pg_temp.u('owner'),now());
      update public.organization_memberships set status='suspended' where user_id=pg_temp.u('co'); update public.organization_memberships set status='invited' where user_id=pg_temp.u('helper');
      insert into public.course_staff(course_id,user_id,role) values(pg_temp.k('C2'),pg_temp.u('p'),'assistant');`);
    await c.query('grant select on sf_people to authenticated');
    const labels = [...(await c.query('select label from sf_people order by label')).rows.map(r => r.label), 'none'];
    const record = async () => {
      const seen = {};
      for (const label of labels) {
        await c.query('begin');
        await c.query('select pg_temp.as_($1)', [label]);
        if (label !== 'none') for (const r of (await c.query(RIGHTS)).rows) seen[`${label} | ${r.k}`] = r.v;
        for (const [i, command] of COMMANDS.entries()) {
          await c.query('savepoint one');
          let code = 'ok';
          try { await c.query(command); } catch (e) { code = e.code; }
          await c.query('rollback to savepoint one');
          seen[`${label} | command ${i}`] = code;
        }
        await c.query('set local role authenticated');
        for (const t of TABLES) {
          await c.query('savepoint one');
          let v;
          try { v = (await c.query(`select count(*)||' '||coalesce(md5(string_agg(to_jsonb(x)::text,'|' order by to_jsonb(x)::text)),'-') v from public.${t} x`)).rows[0].v; } catch (e) { v = e.code; }
          await c.query('rollback to savepoint one');
          seen[`${label} | rows ${t}`] = v;
        }
        await c.query('rollback');
      }
      return seen;
    };
    const before = await record();
    await c.query(fs.readFileSync(path.join('supabase/migrations', TARGET), 'utf8'));
    const after = await record();
    const different = Object.keys({ ...before, ...after }).filter(k => before[k] !== after[k]);
    assert.deepEqual(different.map(k => `${k}: ${before[k]} -> ${after[k]}`), [], 'today\'s access changed');
    assert.equal((await c.query('select count(*)::int n from private.staff_permissions')).rows[0].n, 0, 'nothing is backfilled');
    // The record must be able to tell: it holds both answers, succeeded and refused commands, and row sets of several sizes.
    const values = Object.values(before);
    for (const v of ['true', 'false', 'ok', '42501']) assert.ok(values.filter(x => x === v).length > 20, `the record holds ${v}`);
    assert.ok(new Set(Object.entries(before).filter(([k]) => k.includes('| rows courses')).map(([, v]) => v)).size > 2, 'people read different courses');
    console.log(`PASS staff-permissions-landing: ${Object.keys(before).length} answers of ${labels.length} callers are identical before and after ${TARGET}`);
  } finally {
    await c.end().catch(() => {});
    await first.query(`drop database if exists ${name} with (force)`);
    await first.end();
  }
};
