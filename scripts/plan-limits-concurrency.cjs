// Two people at the last free place (migration 20261231180000): the second writer waits for the first and is then refused.
// Run by the SQL runner (--postgres) in its own database; nothing connected.
const assert = require('node:assert/strict'), { randomUUID } = require('node:crypto');
module.exports = async function (makeClient, admin) {
  const owner = '10000000-0000-0000-0000-000000000001', org = randomUUID(), course = randomUUID(), run = randomUUID();
  await admin.query("insert into public.organizations(id,name,slug,created_by) values($1,'Cap race',$2,$3)", [org, 'cap-race-' + org, owner]);
  await admin.query("insert into public.organization_memberships(organization_id,user_id,role,status,joined_at) values($1,$2,'owner','active',now())", [org, owner]);
  await admin.query("insert into public.courses(id,organization_id,title,slug,status,created_by) values($1,$2,'Cap race',$3,'published',$4)", [course, org, 'cap-race-' + course, owner]);
  await admin.query("insert into public.course_offerings(id,course_id,name,status) values($1,$2,'Run','active')", [run, course]);
  await admin.query("select public.upsert_plan('cap-race','Cap race','{\"active_students\":{\"limit\":1,\"hard\":true}}')");
  await admin.query("select public.set_organization_plan($1,'cap-race')", [org]);
  const a = await makeClient(), b = await makeClient();
  const enrol = (client, n) => client.query("insert into public.enrollments(offering_id,user_id,status) values($1,$2,'active')", [run, `10000000-0000-0000-0000-00000000000${n}`]);
  try {
    await a.query('begin'); await b.query('begin'); await b.query("set local lock_timeout='10s'");
    await enrol(a, 5);
    let settled = false;
    const second = enrol(b, 6).then(() => null, e => e).finally(() => { settled = true; });
    await new Promise(r => setTimeout(r, 300));
    assert.equal(settled, false, 'the second writer waits for the first');
    await a.query('commit');
    const error = await second;
    assert.equal(error?.code, 'PT409', 'and is refused once the place is taken');
    await b.query('rollback');
    assert.equal((await admin.query('select count(*)::int n from public.enrollments where offering_id=$1', [run])).rows[0].n, 1);
    console.log('PASS plan limits concurrency: one place, two students at once, one gets it');
  } finally { for (const c of [a, b]) { await c.query('rollback').catch(() => {}); await c.end(); } }
};
