// Only called by the localhost disposable database harness. No development access.
// Track 7 (migration 20261221120000_enrollment_reports.sql; FIX_LIST A3-09, A3-04): two connections with Firebase identities, every proof a held lock.
// A calls the real function and stays open; B starts 0 ms later and either finishes (no wait) or is still waiting after HOLD ms, when A commits. The line is
//   PROOF <id> [<finding>] <what>: WAITED <ms> | no wait <ms> [result <sqlstate>]
// LMS_ENROLL_MEASURE=1 prints the lines and asserts nothing about waits: it is how the "before" numbers of docs/ai/fixes/TRACK-07-enrollment-reports.md were taken
// (the same script on the parent commit). Without it every wait is asserted.
//   ER.1  A3-09  a refused command (an assistant asks to suspend) must not wait behind a held run lock: it is decided before the first lock.
//   ER.2  A3-09  control: the same command by a teacher who may do it still queues.
//   ER.3  A3-04  a reactivation (run lock, then the student's former Group) and a Group edit, both orders: no deadlock, both finish.
const assert = require('node:assert/strict'), { randomUUID } = require('node:crypto');
module.exports = async function (makeClient, admin) {
  const MEASURE = process.env.LMS_ENROLL_MEASURE === '1', HOLD = 700, clients = [], run = randomUUID();
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const claims = label => JSON.stringify({ iss: 'https://securetoken.google.com/diagonproduction', aud: 'diagonproduction', role: 'authenticated', email_verified: true,
    email: `er-${label}-${run}@example.test`, auth_time: Math.floor(Date.now() / 1000), sub: `er-${run}-${label}` });
  async function tab() {
    const c = await makeClient(); clients.push(c);
    c.pid = (await c.query('select pg_backend_pid() pid')).rows[0].pid;
    c.as = async who => { await c.query('begin'); await c.query("set local lock_timeout='10s'"); await c.query('set local role authenticated'); await c.query("select set_config('request.jwt.claims',$1,true)", [claims(who)]); };
    return c;
  }
  const one = async (sql, args) => (await admin.query(sql, args)).rows[0];
  const a = await tab(), b = await tab();
  const lines = [];
  try {
    const names = ['teacher', 'teacher2', 'ta', 's1', 's2', 's3', 's4'], ids = {};
    for (const who of names) { await a.as(who); ids[who] = (await a.query('select public.onboard_firebase_profile() id')).rows[0].id; await a.query('commit'); }
    const org = randomUUID(), course = randomUUID(), off = randomUUID(), g1 = randomUUID();
    await admin.query("insert into public.organizations(id,name,slug) values($1,'Synthetic enrollment races',$2)", [org, 'er-' + run]);
    await admin.query("insert into public.organization_memberships(organization_id,user_id,role,status,joined_at) values($1,$2,'owner','active',now())", [org, ids.teacher]);
    await admin.query("insert into public.organization_memberships(organization_id,user_id,role,status,joined_at) values($1,$2,'assistant','active',now())", [org, ids.ta]);
    await admin.query("insert into public.organization_memberships(organization_id,user_id,role,status,joined_at) values($1,$2,'admin','active',now())", [org, ids.teacher2]);
    await admin.query("insert into public.courses(id,organization_id,title,slug,status,visibility,created_by) values($1,$2,'Synthetic enrollment races','er-races','published','private',$3)", [course, org, ids.teacher]);
    await admin.query("insert into public.course_offerings(id,course_id,name,delivery_mode,status) values($1,$2,'Run','scheduled','active')", [off, course]);
    await admin.query("insert into public.offering_staff(offering_id,user_id,role) values($1,$2,'teaching_assistant')", [off, ids.ta]);
    await admin.query("insert into public.enrollments(offering_id,user_id,status,enrolled_at) select $1,id,'active',now()-interval '10 days' from unnest($2::uuid[]) id", [off, ['s1', 's2', 's3', 's4'].map(n => ids[n])]);
    await admin.query("insert into public.study_groups(id,offering_id,name,mode,location,created_by) values($1,$2,'Race group','center','Room',$3)", [g1, off, ids.teacher]);
    await admin.query("insert into public.group_memberships(group_id,offering_id,user_id,enrollment_id,starts_at,created_by) select $1,$2,e.user_id,e.id,now()-interval '9 days',$4 from public.enrollments e where e.offering_id=$2 and e.user_id=$3", [g1, off, ids.s3, ids.teacher]);
    const version = async who => Number((await one('select coalesce((select v.version from private.enrollment_admin_versions v join public.enrollments e on e.id=v.enrollment_id where e.offering_id=$1 and e.user_id=$2),0) v', [off, ids[who]])).v);
    const gver = async () => Number((await one('select version from public.study_groups where id=$1', [g1])).version);
    const sa = (c, action, who, v, data = {}) => c.query('select public.student_administration($1,$2,$3,$4,$5,$6) value', [action, off, ids[who], v, randomUUID(), data]);

    async function proof(id, finding, what, hold, probe, { blocked: expected, code, end = 'commit', holdMs = HOLD } = {}) {
      await hold();
      const t0 = Date.now(); let outcome = null;
      const p = probe().then(() => { outcome = { ok: true }; }, e => { outcome = { code: e.code, message: e.message }; });
      while (!outcome && Date.now() - t0 < holdMs) await sleep(5);
      const waiting = !outcome;
      let on = '';
      if (waiting) {
        assert.ok((await admin.query('select cardinality(pg_blocking_pids($1)) n', [b.pid])).rows[0].n > 0, id + ': B is waiting on a lock');
        const l = (await admin.query("select l.locktype,l.mode,coalesce(c.relname,'') rel from pg_locks l left join pg_class c on c.oid=l.relation where l.pid=$1 and not l.granted limit 1", [b.pid])).rows[0];
        if (l) on = ` (on ${l.locktype}${l.rel ? ' of ' + l.rel : ''}, wants ${l.mode})`;
      }
      await a.query(end); await p;
      const ms = Date.now() - t0;
      await b.query('rollback');
      const line = `PROOF ${id} [${finding}] ${what}: ${waiting ? 'WAITED ' + ms + ' ms' + on : 'no wait ' + ms + ' ms'}${outcome.code ? ' result ' + outcome.code : ''}`;
      lines.push(line); console.log(line);
      if (!MEASURE) {
        assert.equal(waiting, expected, `${id} ${what}: ${expected ? 'must wait' : 'must not wait'}`);
        if (code !== undefined) assert.equal(outcome.code || null, code, `${id} ${what}: result`);
      }
      return outcome;
    }

    // ===== A3-09: the cheap refusal comes before the first lock =====
    const holdSuspend = async () => { await a.as('teacher'); await sa(a, 'suspend', 's1', await version('s1')); };
    // "softRefusal" is how the app asks (an answer for a refusal that is counted); the parent ignores it and raises 42501 after the wait.
    await proof('ER.1', 'A3-09', 'a suspension held open (run lock), then an assistant (who may not suspend) asks to suspend another student', holdSuspend,
      async () => { await b.as('ta'); await sa(b, 'suspend', 's2', await version('s2'), { softRefusal: true }); await b.query('commit'); }, { blocked: false });
    await proof('ER.2', 'A3-09', 'control: a suspension held open, then another teacher suspends another student (allowed, so it still queues on the run row)', holdSuspend,
      async () => { await b.as('teacher2'); await sa(b, 'suspend', 's2', await version('s2')); await b.query('commit'); }, { blocked: true });

    // ===== A3-04: the reactivation takes the student's former Group after the run; so does a Group edit =====
    const suspendDirect = async who => { await admin.query("update public.enrollments set status='suspended' where offering_id=$1 and user_id=$2", [off, ids[who]]); };
    const expiresNull = { expiresAt: null };
    await suspendDirect('s3');
    let out = await proof('ER.3a', 'A3-04', 'a reactivation held open (run, then the former Group), then a Group edit', async () => { await a.as('teacher'); await sa(a, 'reactivate', 's3', await version('s3'), expiresNull); },
      async () => { await b.as('teacher'); await b.query("select public.group_command($1,'edit',$2,$3)", [g1, await gver(), { name: 'Race group (edited)' }]); await b.query('commit'); }, { blocked: true });
    assert.ok(!out.code || out.code === '40001' || out.code === 'PT409', 'ER.3a: no deadlock (got ' + out.code + ')');
    assert.notEqual(out.code, '40P01', 'ER.3a: no deadlock');
    assert.equal((await one("select count(*)::int n from public.group_memberships where group_id=$1 and user_id=$2 and ends_at is null", [g1, ids.s3])).n, 1, 'ER.3a: the student is back in the Group');
    await suspendDirect('s3');
    out = await proof('ER.3b', 'A3-04', 'a Group edit held open (run, then the Group), then a reactivation of a student of that Group', async () => { await a.as('teacher'); await a.query("select public.group_command($1,'edit',$2,$3)", [g1, await gver(), { name: 'Race group (again)' }]); },
      async () => { await b.as('teacher'); await sa(b, 'reactivate', 's3', await version('s3'), expiresNull); await b.query('commit'); }, { blocked: true });
    assert.notEqual(out.code, '40P01', 'ER.3b: no deadlock');
    assert.equal((await one("select count(*)::int n from public.enrollments where offering_id=$1 and user_id=$2 and status='active'", [off, ids.s3])).n, 1, 'ER.3b: the student is active again');

    console.log(`All ${lines.length} enrollment proofs ${MEASURE ? 'measured (nothing asserted)' : 'passed'}.`);
  } finally {
    for (const c of clients) { try { await c.query('rollback'); } catch {} try { await c.end(); } catch {} }
  }
};
