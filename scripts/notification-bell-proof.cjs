// Only called by the localhost disposable database harness. No development access.
// Track G1 (migration 20261222120000_worker_retention.sql; FIX_LIST A7-03, A7-10): the Part 7 bell timing proof, run again. One synthetic student of one Group, one school
// year of notices: 72 "starts soon" + 72 "class started" notices of sessions that are over, and 148 lesson notices that are still current (the audit's 292 rows, 148 current;
// its homework and exam notices are lesson notices here because the cost class is the same and their fixtures are far larger). 4 school years are 4 times that. Every number is
// the student's own call (a real function, Firebase identity, role authenticated, the platform's 8 s statement timeout, the call's own transaction), the median of 3 runs. Printed:
//   BELL <id> [<finding>] <what>: <ms> ms; <detail>
// LMS_BELL_MEASURE=1 prints the lines and asserts nothing: this is how the "before" numbers of docs/ai/fixes/TRACK-08a-worker-retention.md were taken, on the parent commit.
// LMS_BELL_SMALL=1 uses 30/60 rows instead of 292/1168 (a quick look while working).
const assert = require('node:assert/strict'), { randomUUID } = require('node:crypto');
module.exports = async function (makeClient, admin) {
  const MEASURE = process.env.LMS_BELL_MEASURE === '1', SMALL = process.env.LMS_BELL_SMALL === '1', clients = [], run = randomUUID();
  const YEARS = SMALL ? [{ label: '30 rows', k: 0.1 }, { label: '120 rows', k: 0.4 }] : [{ label: '292 rows (1 year)', k: 1 }, { label: '1,168 rows (4 years)', k: 4 }];
  const claims = label => JSON.stringify({ iss: 'https://securetoken.google.com/diagonproduction', aud: 'diagonproduction', role: 'authenticated', email_verified: true,
    email: `bell-${label}-${run}@example.test`, auth_time: Math.floor(Date.now() / 1000), sub: `bell-${run}-${label}` });
  const lines = [];
  const one = async (sql, args) => (await admin.query(sql, args)).rows[0];
  const hasCount = (await one("select exists(select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='private' and p.proname='notification_command' and pg_get_functiondef(p.oid) like '%''count''%') as yes")).yes;
  const say = (id, finding, what, ms, detail) => { const line = `BELL ${id} [${finding}] ${what}: ${ms === null ? '-' : ms.toFixed(1)} ms; ${detail}`; lines.push(line); console.log(line); };
  async function as(c, who) { await c.query('begin'); await c.query("set local lock_timeout='8s'"); await c.query("set local statement_timeout='8s'"); await c.query('set local role authenticated'); await c.query("select set_config('request.jwt.claims',$1,true)", [claims(who)]); }
  async function timed(c, who, sql, args, runs = 3) {
    const times = []; let last;
    for (let i = 0; i < runs; i++) { await as(c, who); const t0 = performance.now(); last = await c.query(sql, args); times.push(performance.now() - t0); await c.query('rollback'); }
    times.sort((a, b) => a - b); return { ms: times[Math.floor(times.length / 2)], last };
  }
  const c = await makeClient(); clients.push(c);
  try {
    await as(c, 'student'); const studentId = (await c.query('select public.onboard_firebase_profile() id')).rows[0].id; await c.query('commit');
    const teacherId = (await admin.query("insert into public.profiles(id,display_name,status) values(gen_random_uuid(),'Synthetic bell teacher','active') returning id")).rows[0].id;
    const org = randomUUID(), course = randomUUID(), mod = randomUUID(), off = randomUUID(), group = randomUUID();
    await admin.query("insert into public.organizations(id,name,slug) values($1,'Synthetic bell proof',$2)", [org, 'bell-' + run]);
    await admin.query("insert into public.organization_memberships(organization_id,user_id,role,status,joined_at) values($1,$2,'owner','active',now())", [org, teacherId]);
    await admin.query("insert into public.courses(id,organization_id,title,slug,status,visibility,created_by) values($1,$2,'Synthetic bell course',$3,'published','private',$4)", [course, org, 'bell-' + course, teacherId]);
    await admin.query("insert into public.course_modules(id,course_id,title,position) values($1,$2,'One',0)", [mod, course]);
    await admin.query("insert into public.course_offerings(id,course_id,name,delivery_mode,status) values($1,$2,'Run','scheduled','active')", [off, course]);
    await admin.query("insert into public.enrollments(offering_id,user_id,status,enrolled_at) values($1,$2,'active',now()-interval '400 days')", [off, studentId]);
    await admin.query("insert into public.study_groups(id,offering_id,name,mode,location,created_by) values($1,$2,'Bell Group','online','',$3)", [group, off, teacherId]);
    await admin.query('set session_replication_role=replica');
    await admin.query("insert into public.group_memberships(group_id,offering_id,user_id,enrollment_id,starts_at,created_by) select $1,$2,e.user_id,e.id,now()-interval '400 days',$3 from public.enrollments e where e.offering_id=$2", [group, off, teacherId]);
    let made = 0;
    // Adds `lessons`, `reminders` and `started` notices for the student (their events too), oldest first.
    async function addRows(lessons, reminders, started) {
      for (let i = 0; i < lessons; i++) {
        const lesson = randomUUID(), seg = randomUUID(), event = randomUUID(); made++;
        await admin.query("insert into public.lessons(id,module_id,title,position,status) values($1,$2,$3,$4,'published')", [lesson, mod, 'Bell lesson ' + made, made]);
        await admin.query("insert into public.lesson_segments(id,lesson_id,title,description,position,status) values($1,$2,'Part','x',0,'published')", [seg, lesson]);
        await admin.query("insert into private.notification_events(id,event_key,event_type,organization_id,resource_id,created_at) values($1,$2,'lesson_published',$3,$4,now()-make_interval(mins=>$5))", [event, `bell:${run}:lesson:${lesson}`, org, lesson, 1000 - made]);
        await admin.query("insert into public.notifications(event_id,recipient_id,event_type,created_at,read_at) values($1,$2,'lesson_published',now()-make_interval(mins=>$3),null)", [event, studentId, 1000 - made]);
      }
      for (const [type, n] of [['session_starting', reminders], ['class_started', started]]) for (let i = 0; i < n; i++) {
        const s = randomUUID(), event = randomUUID(); made++;
        await admin.query("insert into public.group_sessions(id,group_id,title,starts_at,ends_at,original_starts_at,original_ends_at,mode,created_by,updated_by) values($1,$2,'Past class',now()-make_interval(days=>$3),now()-make_interval(days=>$3)+interval '1 hour',now()-make_interval(days=>$3),now()-make_interval(days=>$3)+interval '1 hour','online',$4,$4)", [s, group, 30 + made, teacherId]);
        await admin.query("insert into private.notification_events(id,event_key,event_type,organization_id,resource_id,session_id,context_hash,created_at) values($1,$2,$3,$4,$5,$6,'x',now()-make_interval(days=>$7))", [event, `bell:${run}:${type}:${s}`, type, org, group, s, 30 + made]);
        await admin.query("insert into public.notifications(event_id,recipient_id,event_type,created_at,read_at) values($1,$2,$3,now()-make_interval(days=>$4),null)", [event, studentId, type, 30 + made]);
      }
    }
    let have = 0;
    for (const y of YEARS) {
      const target = { lessons: Math.round(148 * y.k), reminders: Math.round(72 * y.k), started: Math.round(72 * y.k) };
      await addRows(target.lessons - (have ? Math.round(148 * have) : 0), target.reminders - (have ? Math.round(72 * have) : 0), target.started - (have ? Math.round(72 * have) : 0)); have = y.k;
      await admin.query('analyze public.notifications'); await admin.query('analyze private.notification_events');
      // The worker's own sweep (every cycle) closes the notices of sessions that are over; the parent's sweep has no such step, so the parent's numbers are the same with or without it.
      await admin.query('set session_replication_role=origin'); await admin.query('begin'); await admin.query('set local role service_role');
      for (let i = 0; i < 5; i++) await admin.query("select public.notification_worker('sweep')"); await admin.query('commit'); await admin.query('set session_replication_role=replica');
      const total = (await one('select count(*)::int n from public.notifications where recipient_id=$1', [studentId])).n;
      const tag = YEARS.indexOf(y) + 1, extra = total - (Math.round(148 * y.k) + 2 * Math.round(72 * y.k));
      const list0 = await timed(c, 'student', "select public.notification_command('list','{\"filter\":\"unread\"}'::jsonb) v");
      const list0r = list0.last.rows[0].v;
      say(`A7-03.${tag}a`, 'A7-03', `${y.label} (${total} rows): list, unread, first page`, list0.ms, `unread ${list0r.unread}, ${list0r.rows.length} rows`);
      const page6 = await timed(c, 'student', "select public.notification_command('list','{\"filter\":\"all\",\"page\":5}'::jsonb) v");
      say(`A7-03.${tag}b`, 'A7-03', `${y.label}: list, all, page 6`, page6.ms, `${page6.last.rows[0].v.rows.length} rows`);
      const rls = await timed(c, 'student', 'select count(*)::int n from public.notifications');
      say(`A7-03.${tag}c`, 'A7-03', `${y.label}: select count(*) from notifications (the RLS path)`, rls.ms, `${rls.last.rows[0].n} visible`);
      let poll = null;
      if (hasCount) { poll = await timed(c, 'student', "select public.notification_command('count','{}'::jsonb) v"); say(`A7-03.${tag}d`, 'A7-03', `${y.label}: the 30-second poll (count action)`, poll.ms, `unread ${JSON.stringify(poll.last.rows[0].v)}`); }
      if (!MEASURE) {
        assert.ok(hasCount, 'the count action exists');
        assert.equal(poll.last.rows[0].v.unread, Math.round(148 * y.k) + extra, 'the poll counts the current unread notices (the ended session notices are not counted)');
        assert.equal(list0r.unread, poll.last.rows[0].v.unread, 'list and count agree');
        assert.ok(poll.ms < 100, `the poll is cheap (${poll.ms.toFixed(1)} ms)`);
        assert.ok(page6.ms < 400, `page 6 is bounded (${page6.ms.toFixed(1)} ms)`);
      }
    }
    console.log(`All ${lines.length} bell measurements ${MEASURE ? 'taken (nothing asserted)' : 'passed'}.`);
  } finally {
    for (const cl of clients) { try { await cl.query('rollback'); } catch { /* closed */ } try { await cl.end(); } catch { /* closed */ } }
    try { await admin.query('set session_replication_role=origin'); } catch { /* closed */ }
  }
};
