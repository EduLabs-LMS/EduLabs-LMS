// Independent PostgreSQL sessions, only in the randomized disposable harness database. Track G1 (A7-04, A7-09, A7-16): two workers at once.
//  - two workers claim 200 each from 450 queued deliveries at the same time: no delivery goes to both (FOR UPDATE SKIP LOCKED), the second does not wait;
//  - two workers start the weekly retention at once: the second answers "busy" at once instead of waiting or doing the work twice; the same for the storage list;
//  - a student marking a notice read while retention is deleting: retention skips the locked row (no wait, no error), and the next pass takes it.
const assert = require('node:assert/strict'), { randomUUID } = require('node:crypto');
module.exports = async (makeClient, admin) => {
  const clients = []; let passed = 0;
  async function worker() { const c = await makeClient(); clients.push(c); await c.query('begin'); await c.query("set local lock_timeout='5s'"); await c.query('set local role service_role'); return c; }
  const call = async (c, name, ...args) => (await c.query(`select public.${name}(${args.map((_, i) => '$' + (i + 1)).join(',')}) v`, args)).rows[0].v;
  try {
    // ---- two workers claim at once
    const run = randomUUID();
    await admin.query("insert into public.profiles(id,display_name,status) select gen_random_uuid(),'Race person '||g,'active' from generate_series(1,450) g");
    const org = (await admin.query('select id from public.organizations limit 1')).rows[0].id;
    const event = (await admin.query("insert into private.notification_events(event_key,event_type,organization_id,resource_id) values($1,'account_approved',$2,gen_random_uuid()) returning id", ['race-' + run, org])).rows[0].id;
    const people = (await admin.query("select id from public.profiles where display_name like 'Race person %'")).rows.map(r => r.id);
    await admin.query("insert into public.notifications(event_id,recipient_id,event_type) select $1,id,'account_approved' from unnest($2::uuid[]) id", [event, people]);
    await admin.query("insert into private.push_subscriptions(user_id,endpoint,p256dh,auth) select id,'https://fcm.googleapis.com/fcm/send/race-'||id,'p','a' from unnest($1::uuid[]) id", [people]);
    await admin.query("insert into private.notification_deliveries(notification_id,subscription_id) select n.id,s.id from public.notifications n join private.push_subscriptions s on s.user_id=n.recipient_id where n.event_id=$1", [event]);
    const w1 = await worker(), w2 = await worker();
    const t0 = Date.now();
    const [a, b] = await Promise.all([call(w1, 'notification_worker', 'claim'), call(w2, 'notification_worker', 'claim', { limit: 200, again: true })]);
    assert.equal(a.length, 200); assert.equal(b.length, 200);
    assert.equal(new Set([...a, ...b].map(x => x.id)).size, 400, 'no delivery went to both workers');
    assert.ok(Date.now() - t0 < 4000, 'the second worker did not wait for the first (skip locked)');
    await w1.query('commit'); await w2.query('commit'); passed++;
    // a third worker, afterwards, gets what is left and nothing that is leased
    const w3 = await worker(); const c = await call(w3, 'notification_worker', 'claim', { limit: 200, again: true }); await w3.query('commit');
    assert.equal(c.length, 50); assert.equal(new Set([...a, ...b, ...c].map(x => x.id)).size, 450); passed++;

    // ---- retention: the second worker is told "busy" at once
    const r1 = await worker(), r2 = await worker();
    const first = await call(r1, 'worker_task', 'retention', { force: true });
    assert.equal(first.ran, true);
    const t1 = Date.now(); const second = await call(r2, 'worker_task', 'retention', { force: true });
    assert.equal(second.ran, false); assert.equal(second.reason, 'busy'); assert.ok(Date.now() - t1 < 1500, 'busy is answered at once, not after a wait');
    const s1 = await call(r1, 'worker_task', 'storage', { mode: 'report', force: true }); assert.equal(s1.ran, true);
    const s2 = await call(r2, 'worker_task', 'storage', { mode: 'report', force: true }); assert.equal(s2.ran, false); assert.equal(s2.reason, 'busy');
    await r1.query('commit'); await r2.query('commit'); passed++;
    const again = await worker(); const notDue = await call(again, 'worker_task', 'retention', {}); await again.query('commit');
    assert.equal(notDue.reason, 'not_due'); passed++;

    // ---- a student reading a notice that retention would delete: skipped, not waited for, not an error
    const keep = people[0], old = (await admin.query("insert into private.notification_events(event_key,event_type,organization_id,resource_id) values($1,'account_approved',$2,gen_random_uuid()) returning id", ['race-old-' + run, org])).rows[0].id;
    const notice = (await admin.query("insert into public.notifications(event_id,recipient_id,event_type,created_at,read_at) values($1,$2,'account_approved',now()-interval '200 days',now()-interval '199 days') returning id", [old, keep])).rows[0].id;
    const reader = await makeClient(); clients.push(reader); await reader.query('begin'); await reader.query('update public.notifications set read_at=read_at where id=$1', [notice]);
    const pass = await worker(); const t2 = Date.now();
    const during = await call(pass, 'worker_task', 'retention', { force: true }); await pass.query('commit');
    assert.ok(Date.now() - t2 < 2500, 'retention did not wait for the row the reader holds');
    assert.equal(during.ran, true);
    assert.equal((await admin.query('select count(*)::int n from public.notifications where id=$1', [notice])).rows[0].n, 1, 'the locked notice was skipped');
    await reader.query('commit');
    const next = await worker(); const after = await call(next, 'worker_task', 'retention', { force: true }); await next.query('commit');
    assert.equal(after.deleted.notices, 1); assert.equal((await admin.query('select count(*)::int n from public.notifications where id=$1', [notice])).rows[0].n, 0, 'the next pass took it'); passed++;
    console.log(`PASS worker retention concurrency: ${passed} cases`);
  } finally { for (const c of clients) { await c.query('rollback').catch(() => {}); await c.end(); } }
};
