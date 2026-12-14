// Only called by the localhost disposable database harness. No development access.
// Track G2 (migration 20261223120000_support_push_email.sql; FIX_LIST A7-07, A7-12, A7-13, A7-14): the Part 7 support and push proofs, run again. Synthetic data only.
// One space with an owner, an admin and a teacher who is support staff, one student with an enrollment, a second student on the same browser. Every call is a real
// function with a Firebase identity, role authenticated, the platform's 8 s statement timeout. Printed:
//   SUP <id> [<finding>] <what>: <result>
// LMS_SUP_MEASURE=1 prints the lines and asserts nothing: this is how the "before" column of docs/ai/fixes/TRACK-08b-support-push-email.md was taken, on the parent commit.
// LMS_SUP_PROFILES=<n> sets the number of extra profiles of the assignee timing (20,000 by default; 2,000 with LMS_SUP_SMALL=1).
const assert = require('node:assert/strict'), { randomUUID } = require('node:crypto');
module.exports = async function (makeClient, admin) {
  const MEASURE = process.env.LMS_SUP_MEASURE === '1', N = Number(process.env.LMS_SUP_PROFILES || (process.env.LMS_SUP_SMALL === '1' ? 2000 : 20000)), clients = [], run = randomUUID();
  const claims = label => JSON.stringify({ iss: 'https://securetoken.google.com/diagonproduction', aud: 'diagonproduction', role: 'authenticated', email_verified: true,
    email: `sup-${label}-${run}@example.test`, auth_time: Math.floor(Date.now() / 1000), sub: `sup-${run}-${label}` });
  const lines = [];
  const say = (id, finding, what, result) => { const line = `SUP ${id} [${finding}] ${what}: ${result}`; lines.push(line); console.log(line); };
  const one = async (sql, args) => (await admin.query(sql, args)).rows[0];
  async function as(c, who) { await c.query('begin'); await c.query("set local lock_timeout='8s'"); await c.query("set local statement_timeout='8s'"); await c.query('set local role authenticated'); await c.query("select set_config('request.jwt.claims',$1,true)", [claims(who)]); }
  async function call(c, who, sql, args) { await as(c, who); try { const r = await c.query(sql, args); await c.query('commit'); return { ok: true, rows: r.rows }; } catch (e) { await c.query('rollback'); return { ok: false, code: e.code, message: e.message }; } }
  async function timed(c, who, sql, args, runs = 3) {
    const times = []; let last;
    for (let i = 0; i < runs; i++) { await as(c, who); const t0 = performance.now(); last = await c.query(sql, args); times.push(performance.now() - t0); await c.query('rollback'); }
    times.sort((a, b) => a - b); return { ms: times[Math.floor(times.length / 2)], last };
  }
  const key = () => 'A'.repeat(87);
  const sub = tag => ({ endpoint: `https://fcm.googleapis.com/fcm/send/proof-${run}-${tag}`, p256dh: key(), auth: 'B'.repeat(22) });
  const c = await makeClient(); clients.push(c);
  try {
    const ids = {};
    for (const who of ['student', 'student2', 'owner', 'admin', 'staff']) { await as(c, who); ids[who] = (await c.query('select public.onboard_firebase_profile() id')).rows[0].id; await c.query('commit'); }
    const org = randomUUID(), course = randomUUID(), off = randomUUID();
    await admin.query("insert into public.organizations(id,name,slug) values($1,'Synthetic support proof',$2)", [org, 'sup-' + run]);
    for (const [who, role] of [['owner', 'owner'], ['admin', 'admin'], ['staff', 'teacher']]) await admin.query("insert into public.organization_memberships(organization_id,user_id,role,status,joined_at) values($1,$2,$3,'active',now())", [org, ids[who], role]);
    await admin.query("insert into private.organization_support_staff(organization_id,user_id) values($1,$2)", [org, ids.staff]);
    await admin.query("insert into public.courses(id,organization_id,title,slug,status,visibility,created_by) values($1,$2,'Synthetic support course',$3,'published','private',$4)", [course, org, 'sup-' + course, ids.owner]);
    await admin.query("insert into public.course_offerings(id,course_id,name,delivery_mode,status) values($1,$2,'Run','scheduled','active')", [off, course]);
    for (const who of ['student', 'student2']) await admin.query("insert into public.enrollments(offering_id,user_id,status,enrolled_at) values($1,$2,'active',now())", [off, ids[who]]);
    const unread = async who => Number((await one("select count(*)::int n from public.notifications where recipient_id=$1 and event_type not in ('support_reply') and read_at is null", [ids[who]])).n);
    const audit = async (action, ticket) => Number((await one('select count(*)::int n from private.support_audit where action=$1 and ticket_id=$2', [action, ticket])).n);

    // ---- A7-07: a second account on the same browser
    const s1 = sub('one');
    const first = await call(c, 'student', "select public.notification_command('subscribe',$1::jsonb) v", [JSON.stringify(s1)]);
    const off1 = await call(c, 'student', "select public.notification_command('unsubscribe',$1::jsonb) v", [JSON.stringify({ endpoint: s1.endpoint })]);
    const second = await call(c, 'student2', "select public.notification_command('subscribe',$1::jsonb) v", [JSON.stringify(s1)]);
    say('A7-07.1', 'A7-07', 'student subscribes, then unsubscribes; student2 on the same browser subscribes', `first ${first.ok}, unsubscribe ${off1.ok}, second ${second.ok ? 'accepted' : 'refused ' + second.code + ' ' + second.message}`);
    // a delivery of the first owner that is pending when the second takes over
    const s2 = sub('two');
    await call(c, 'student', "select public.notification_command('subscribe',$1::jsonb) v", [JSON.stringify(s2)]);
    const sid = (await one('select id from private.push_subscriptions where endpoint=$1', [s2.endpoint])).id;
    const ev = (await one("insert into private.notification_events(event_key,event_type,organization_id,resource_id) values($1,'lesson_published',$2,$3) returning id", [`sup:${run}:push`, org, randomUUID()])).id;
    const nid = (await one("insert into public.notifications(event_id,recipient_id,event_type) values($1,$2,'lesson_published') returning id", [ev, ids.student])).id;
    await admin.query("insert into private.notification_deliveries(notification_id,subscription_id) values($1,$2)", [nid, sid]);
    const takeover = await call(c, 'student2', "select public.notification_command('subscribe',$1::jsonb) v", [JSON.stringify(s2)]);
    const row = await one('select user_id,active from private.push_subscriptions where endpoint=$1', [s2.endpoint]);
    const del = await one('select status from private.notification_deliveries where notification_id=$1 and subscription_id=$2', [nid, sid]);
    say('A7-07.2', 'A7-07', 'student2 subscribes with an endpoint student still owns (a delivery of student is pending)', `${takeover.ok ? 'accepted' : 'refused ' + takeover.code}; owner ${row.user_id === ids.student2 ? 'student2' : 'student'}, active ${row.active}; student's delivery ${del.status}`);
    if (!MEASURE) {
      assert.ok(second.ok && takeover.ok, 'a different user takes the endpoint over');
      assert.equal(row.user_id, ids.student2); assert.equal(row.active, true); assert.equal(del.status, 'cancelled', "the old owner's pending delivery is deactivated");
    }

    // ---- A7-13: the space's owner and admins are told
    const o0 = await unread('owner'), a0 = await unread('admin'), t0 = await unread('staff');
    const made = await call(c, 'student', "select public.support_command('create',null,null,$1,$2::jsonb) v", [randomUUID(), JSON.stringify({ organizationId: org, category: 'video', subject: 'Synthetic proof ticket', body: 'It does not play.' })]);
    const ticket = made.rows[0].v.id;
    const o1 = await unread('owner'), a1 = await unread('admin'), t1 = await unread('staff');
    const rep = await call(c, 'student', "select public.support_command('reply',$1,$2,$3,$4::jsonb) v", [ticket, made.rows[0].v.version, randomUUID(), JSON.stringify({ body: 'Still the same.' })]);
    const o2 = await unread('owner'), a2 = await unread('admin'), t2 = await unread('staff');
    say('A7-13.1', 'A7-13', 'unread staff notices (owner, admin, support staff) at the start, after the ticket, after the student replies', `owner ${o0}/${o1}/${o2}, admin ${a0}/${a1}/${a2}, staff ${t0}/${t1}/${t2}`);
    if (!MEASURE) { assert.deepEqual([o1 - o0, a1 - a0, t1 - t0], [1, 1, 0]); assert.deepEqual([o2 - o1, a2 - a1, t2 - t1], [1, 1, 0]); assert.ok(rep.ok); }

    // ---- A7-14: staff reads are audited
    await call(c, 'owner', "select public.support_command('get',$1) v", [ticket]);
    await call(c, 'staff', "select public.support_command('get',$1) v", [ticket]);
    const listed = await call(c, 'owner', "select public.support_command('list') v");
    say('A7-14.0', 'A7-14', 'the staff list of tickets (support_command list)', listed.ok ? `${listed.rows[0].v.rows.length} ticket(s) listed` : `ERROR ${listed.code} ${listed.message}`);
    if (!MEASURE) assert.ok(listed.ok && listed.rows[0].v.rows.length === 1, 'the staff list works and shows the ticket');
    await call(c, 'student', "select public.support_command('get',$1) v", [ticket]);
    const g = await audit('get', ticket), l = await audit('list', ticket);
    say('A7-14.1', 'A7-14', 'audit rows after two staff reads, one staff list and the requester\'s own read of the ticket', `get ${g}, list ${l}`);
    if (!MEASURE) { assert.equal(g, 2, "the requester's own read is not audited"); assert.equal(l, 1); }

    // ---- A7-12: the assignee list at N profiles
    await admin.query("insert into public.profiles(id,display_name,status) select gen_random_uuid(),'Synthetic filler '||g,'active' from generate_series(1,$1) g", [N]);
    await admin.query('analyze public.profiles');
    const staffGet = await timed(c, 'owner', "select public.support_command('get',$1) v", [ticket]);
    const studentGet = await timed(c, 'student', "select public.support_command('get',$1) v", [ticket]);
    const names = staffGet.last.rows[0].v.assignees.map(x => x.id).sort();
    say('A7-12.1', 'A7-12', `staff opens a ticket at ${N + 7} profiles (get)`, `${staffGet.ms.toFixed(1)} ms, ${names.length} assignees; the requester's get ${studentGet.ms.toFixed(1)} ms`);
    if (!MEASURE) {
      assert.deepEqual(names, [ids.owner, ids.admin, ids.staff].sort(), 'the assignees are the owner, the admin and the support staff');
      assert.ok(staffGet.ms < 60, `the staff get no longer scans every profile (${staffGet.ms.toFixed(1)} ms)`);
    }
    console.log(`All ${lines.length} support measurements ${MEASURE ? 'taken (nothing asserted)' : 'passed'}.`);
  } finally {
    for (const cl of clients) { try { await cl.query('rollback'); } catch { /* closed */ } try { await cl.end(); } catch { /* closed */ } }
  }
};
