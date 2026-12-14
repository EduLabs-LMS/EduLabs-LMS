// Only called by the localhost disposable database harness. No development access.
// Track 6, part 2 (migration 20261220120000_time_limits_fanout.sql; FIX_LIST A7-01, A7-02, A7-11, A7-18): the Part 7 fan-out timing proof, run again. Every number is the
// teacher's own call (a real function, Firebase identity, role authenticated, the platform's 8 s statement timeout unless LMS_FANOUT_MEASURE=1, commit included) against synthetic students written as the table owner with the triggers off
// (session_replication_role=replica), so the call is the only thing measured. The line printed for each proof is
//   FANOUT <id> [<finding>] <what>: teacher <ms> ms; <counts>
// LMS_FANOUT_MEASURE=1 prints the lines and asserts nothing: this is how the "before" numbers of docs/ai/fixes/TRACK-06-time-limits-fanout.md were taken, on the parent commit.
// LMS_FANOUT_SMALL=1 uses 30/210/450 members instead of 30/300/3000 (a quick look while working; asserts the same things at the smaller sizes).
// Without MEASURE every proof asserts what the track changes: one notice per student per course publish (62 lessons or not), a fan-out above 200 is a job that the worker's
// drain fills in batches of 200 and drains twice without a duplicate, the teacher's call does not grow with the class, a lesson is announced once, only the newest time of a
// session reaches push (after 2 minutes), and a reactivated enrollment is not approved a second time.
const assert = require('node:assert/strict'), { randomUUID } = require('node:crypto');
module.exports = async function (makeClient, admin) {
  const MEASURE = process.env.LMS_FANOUT_MEASURE === '1', SMALL = process.env.LMS_FANOUT_SMALL === '1', clients = [], run = randomUUID();
  const SIZES = SMALL ? [30, 210, 450] : [30, 300, 3000], BIG = SIZES[2], MID = SIZES[1], LIMIT = 200, LESSONS = 62;
  const claims = label => JSON.stringify({ iss: 'https://securetoken.google.com/diagonproduction', aud: 'diagonproduction', role: 'authenticated', email_verified: true,
    email: `fo-${label}-${run}@example.test`, auth_time: Math.floor(Date.now() / 1000), sub: `fo-${run}-${label}` });
  async function tab() {
    const c = await makeClient(); clients.push(c);
    c.as = async who => { await c.query('begin'); await c.query("set local lock_timeout='8s'"); await c.query(`set local statement_timeout='${MEASURE ? '120s' : '8s'}'`); await c.query('set local role authenticated'); await c.query("select set_config('request.jwt.claims',$1,true)", [claims(who)]); };
    return c;
  }
  const one = async (sql, args) => (await admin.query(sql, args)).rows[0];
  const iso = ms => new Date(Date.now() + ms).toISOString();
  const lines = [], t = await tab();
  const after = (await one("select to_regprocedure('private.notification_fanout_drain(integer,numeric)') is not null as yes")).yes;
  const say = (id, finding, what, ms, counts) => { const line = `FANOUT ${id} [${finding}] ${what}: teacher ${ms === null ? '-' : Math.round(ms)} ms; ${counts}`; lines.push(line); console.log(line); };
  // The teacher's call, with its commit.
  async function teacher(sql, args) {
    await t.as('teacher'); const t0 = performance.now();
    try { const r = await t.query(sql, args); await t.query('commit'); return { ms: performance.now() - t0, r }; } catch (e) { await t.query('rollback'); throw e; }
  }
  // The worker's drain: the real worker action, as service_role, until nothing is pending. Returns { ms, calls, batches }.
  async function drain() {
    if (!after) return { ms: 0, calls: 0, pending: 0 };
    const t0 = performance.now(); let calls = 0;
    for (; calls < 80; calls++) {
      await admin.query('begin'); await admin.query('set local role service_role'); await admin.query("select public.notification_worker('sweep')"); await admin.query('commit');
      if ((await one("select count(*)::int n from private.notification_fanout_jobs where status='pending'")).n === 0) { calls++; break; }
    }
    return { ms: performance.now() - t0, calls, pending: (await one("select count(*)::int n from private.notification_fanout_jobs where status='pending'")).n };
  }
  // Students, enrollments and (optionally) Group members, written without triggers.
  async function people(offering, n, group, teacherId) {
    await admin.query('set session_replication_role=replica');
    try {
      const ids = (await admin.query("insert into public.profiles(id,display_name,status) select gen_random_uuid(),'Synthetic student '||g,'active' from generate_series(1,$1) g returning id", [n])).rows.map(r => r.id);
      await admin.query("insert into public.enrollments(offering_id,user_id,status,enrolled_at) select $1,id,'active',now()-interval '1 day' from unnest($2::uuid[]) id", [offering, ids]);
      if (group) await admin.query("insert into public.group_memberships(group_id,offering_id,user_id,enrollment_id,starts_at,created_by) select $1,$2,e.user_id,e.id,now()-interval '1 day',$3 from public.enrollments e where e.offering_id=$2", [group, offering, teacherId]);
      return ids;
    } finally { await admin.query('set session_replication_role=origin'); }
  }
  try {
    await t.as('teacher'); const teacherId = (await t.query('select public.onboard_firebase_profile() id')).rows[0].id; await t.query('commit');
    const org = randomUUID();
    await admin.query("insert into public.organizations(id,name,slug) values($1,'Synthetic fan-out proof',$2)", [org, 'fo-' + run]);
    await admin.query("insert into public.organization_memberships(organization_id,user_id,role,status,joined_at) values($1,$2,'owner','active',now())", [org, teacherId]);
    const newCourse = async (status, lessons) => {
      const course = randomUUID(), mod = randomUUID(), off = randomUUID(), lessonIds = [];
      await admin.query("insert into public.courses(id,organization_id,title,slug,status,visibility,created_by) values($1,$2,'Synthetic fan-out course',$3,$4,'private',$5)", [course, org, 'fo-' + course, status, teacherId]);
      await admin.query("insert into public.course_modules(id,course_id,title,position) values($1,$2,'One',0)", [mod, course]);
      for (let i = 0; i < lessons; i++) { const id = randomUUID(); lessonIds.push(id); await admin.query("insert into public.lessons(id,module_id,title,position,status) values($1,$2,$3,$4,'draft')", [id, mod, 'Lesson ' + i, i]); }
      await admin.query("insert into public.course_offerings(id,course_id,name,delivery_mode,status) values($1,$2,'Run','scheduled','active')", [off, course]);
      return { course, mod, off, lessonIds };
    };
    const publishedLessons = async ids => { await admin.query("update public.lessons set status='published' where id=any($1::uuid[])", [ids]); };
    const noticesOf = async (types, resources, col = 'resource_id') => (await one(`select count(*)::int n,count(distinct n.recipient_id)::int people,count(distinct e.id)::int events from public.notifications n join private.notification_events e on e.id=n.event_id where e.event_type=any($1::text[]) and e.${col}=any($2::uuid[])`, [types, resources]));
    const results = {};

    // ===== A7-01: publishing a course (62 lessons) =====
    for (const n of [MID, BIG]) {
      const c = await newCourse('draft', LESSONS); await publishedLessons(c.lessonIds); await people(c.off, n);
      const stamp = (await one('select updated_at::text s from public.courses where id=$1', [c.course])).s;
      const { ms } = await teacher('select public.course_update($1,$2::timestamptz,$3)', [c.course, stamp, { status: 'published' }]);
      const early = await noticesOf(['lesson_published'], c.lessonIds), jobs = after ? (await one("select count(*)::int n from private.notification_fanout_jobs where event_key like 'course-publish:'||$1||'%'", [c.course])).n : 0;
      const d = await drain(); const late = await noticesOf(['lesson_published'], c.lessonIds);
      results['publish' + n] = { ms, early, late, jobs, d };
      say(`A7-01.${n === MID ? 1 : 2}`, 'A7-01', `course publish, ${LESSONS} lessons x ${n} students`, ms, `${early.n} notices at commit (${early.people} students, ${early.events} events), job rows ${jobs}${after ? `; the worker's drain: ${early.n === late.n ? 'nothing left to do' : `${late.n} notices (${late.people} students) in ${d.calls} call(s), ${Math.round(d.ms)} ms`}` : ''}`);
      if (!MEASURE) {
        assert.equal(late.n, n, `publish ${n}: one notice per student after the drain`); assert.equal(late.people, n); assert.equal(late.events, 1, 'one event for the whole publish');
        if (n > LIMIT) { assert.equal(early.n, 0, 'above 200 the notices are not written in the teacher\'s transaction'); assert.equal(jobs, 1); } else assert.equal(early.n, n, 'at 200 or fewer they are written inline');
        // announced once: a draft and a publish again adds nothing, even for the same students
        const st2 = (await one('select updated_at::text s from public.courses where id=$1', [c.course])).s;
        await teacher('select public.course_update($1,$2::timestamptz,$3)', [c.course, st2, { status: 'draft' }]);
        const st3 = (await one('select updated_at::text s from public.courses where id=$1', [c.course])).s;
        await teacher('select public.course_update($1,$2::timestamptz,$3)', [c.course, st3, { status: 'published' }]); await drain();
        assert.equal((await noticesOf(['lesson_published'], c.lessonIds)).n, n, 're-publish announces nothing again');
        if (after) assert.equal((await one("select count(*)::int n from private.notification_fanout_jobs where event_key like 'course-publish:'||$1||'%'", [c.course])).n, n > LIMIT ? 1 : 0, 'no second job');
      }
    }

    // ===== A7-11: a Group edit at 30, 300, 3,000 members (edit link + "apply to future sessions") =====
    const groupEditMs = {};
    for (const n of SIZES) {
      const c = await newCourse('published', 1); const off = c.off;
      const schedules = [{ weekday: 0, time: '12:00', durationMinutes: 60 }, { weekday: 3, time: '12:00', durationMinutes: 60 }];
      const g = (await teacher('select public.group_command(null,$1,null,$2) value', ['create', { offeringId: off, name: 'Fan-out Group ' + n, mode: 'online', joinUrl: 'https://meet.example.com/original', schedules }])).r.rows[0].value.id;
      await people(off, n, g, teacherId);
      const ver = (await one('select version from public.study_groups where id=$1', [g])).version;
      const { ms } = await teacher('select public.group_command($1,$2,$3,$4) value', [g, 'edit', ver, { joinUrl: 'https://meet.example.com/revised-' + n, applyMeetingDefaults: true }]);
      const early = await noticesOf(['session_details'], [g]); const d = await drain(); const late = await noticesOf(['session_details'], [g]);
      groupEditMs[n] = ms;
      say(`A7-11.${SIZES.indexOf(n) + 1}`, 'A7-11', `Group edit (link and defaults of future sessions), ${n} members`, ms, `${early.n} notices at commit${after ? `; after the drain ${late.n} notices (${late.people} members) in ${d.calls} call(s), ${Math.round(d.ms)} ms` : ''}`);
      if (!MEASURE) { assert.equal(late.people, n, `Group edit ${n}: every member has the announcement`); assert.equal(late.n, n, 'once each'); assert.equal(early.n, n > LIMIT ? 0 : n); }
    }
    if (!MEASURE) assert.ok(groupEditMs[BIG] < 3 * groupEditMs[MID] + 400 && groupEditMs[BIG] < 1500, `the teacher's Group edit does not grow with the Group above 200 (${Math.round(groupEditMs[MID])} ms at ${MID}, ${Math.round(groupEditMs[BIG])} ms at ${BIG})`);

    // ===== A7-11: starting a class at 3,000 =====
    {
      const c = await newCourse('published', 1), group = randomUUID(), session = randomUUID();
      await admin.query("insert into public.study_groups(id,offering_id,name,mode,location,created_by) values($1,$2,'Fan-out class','online','',$3)", [group, c.off, teacherId]);
      await people(c.off, BIG, group, teacherId);
      await admin.query("insert into public.group_sessions(id,group_id,title,starts_at,ends_at,original_starts_at,original_ends_at,mode,created_by,updated_by) values($1,$2,'Class now',now()-interval '5 minutes',now()+interval '2 hours',now()-interval '5 minutes',now()+interval '2 hours','online',$3,$3)", [session, group, teacherId]);
      const { ms } = await teacher('select public.live_class_open($1,true) value', [session]);
      const early = await noticesOf(['class_started'], [group]); const d = await drain(); const late = await noticesOf(['class_started'], [group]);
      say('A7-11.4', 'A7-11', `class start, ${BIG} members`, ms, `${early.n} notices at commit${after ? `; after the drain ${late.n} notices in ${d.calls} call(s), ${Math.round(d.ms)} ms` : ''}`);
      if (!MEASURE) {
        assert.equal(late.people, BIG); assert.equal(early.n, BIG > LIMIT ? 0 : BIG, 'the class start no longer writes the notices of a big class');
        await admin.query('begin'); await admin.query('set local role service_role'); await admin.query("select public.notification_worker('sweep')"); await admin.query('commit');
        assert.equal((await noticesOf(['class_started'], [group])).n, BIG, 'draining again adds nothing (on conflict do nothing on the notice key)');
        assert.equal(ms < 1000, true, `the class start at ${BIG} is fast (${Math.round(ms)} ms)`);
      }
    }

    // ===== A7-02: a lesson unpublished and published three times =====
    {
      const c = await newCourse('published', 1); const lesson = c.lessonIds[0]; await people(c.off, 2);
      const stamp = async () => (await one('select updated_at::text s from public.lessons where id=$1', [lesson])).s;
      const edit = async status => teacher('select public.edit_learning_content($1,$2,$3,$4,$5::timestamptz,$6)', [c.course, 'edit_lesson', lesson, null, await stamp(), { title: 'Lesson 0', description: 'x', status }]);
      await edit('published');
      for (let i = 0; i < 3; i++) { await edit('draft'); await edit('published'); }
      await drain();
      const r = await one("select count(*)::int n,count(distinct n.recipient_id)::int people from public.notifications n join private.notification_events e on e.id=n.event_id where e.event_type='lesson_published' and e.resource_id=$1", [lesson]);
      say('A7-02.1', 'A7-02', 'a lesson published, then unpublished and published 3 times, 2 students', null, `${r.n} notices for ${r.people} students (${r.n / r.people} each)`);
      if (!MEASURE) { assert.equal(r.people, 2); assert.equal(r.n, 2, 'one notice per student, not four'); }
    }

    // ===== A7-02: ten reschedules of one session, 300 members, push on =====
    {
      const c = await newCourse('published', 1), group = randomUUID();
      await admin.query("insert into public.study_groups(id,offering_id,name,mode,location,join_url,created_by) values($1,$2,'Fan-out reschedules','online','','https://meet.example.com/r',$3)", [group, c.off, teacherId]);
      const ids = await people(c.off, MID, group, teacherId);
      await admin.query("insert into public.notification_preferences(user_id,event_type,in_app,push) select id,'session_details',true,true from unnest($1::uuid[]) id", [ids]);
      await admin.query("insert into private.push_subscriptions(user_id,endpoint,p256dh,auth) select id,'https://fcm.googleapis.com/fcm/send/fo-'||$2||'-'||id,'p','a' from unnest($1::uuid[]) id", [ids, run]);
      const gv = async () => (await one('select version from public.study_groups where id=$1', [group])).version;
      const session = (await teacher('select public.group_command($1,$2,$3,$4) value', [group, 'one-off', await gv(), { title: 'Moving class', startsAt: iso(3 * 3600000), endsAt: iso(4 * 3600000) }])).r.rows[0].value.sessionId;
      let ver = 0, last = 0;
      for (let i = 1; i <= 10; i++) {
        const r = await teacher('select public.group_command($1,$2,$3,$4) value', [group, 'session', await gv(), { sessionId: session, sessionVersion: ver, operation: 'reschedule', startsAt: iso((3 + i) * 3600000), endsAt: iso((4 + i) * 3600000) }]);
        ver = (await one('select version from public.group_sessions where id=$1', [session])).version; last = r.ms;
      }
      await drain();
      if (process.env.LMS_FANOUT_DEBUG) console.log(JSON.stringify((await admin.query("select kind,status,batches,event_key,session_id from private.notification_fanout_jobs where session_id=$1 order by created_at", [session])).rows));
      const notes = await one("select count(*)::int n,count(*) filter(where e.revoked_at is null)::int current_ from public.notifications n join private.notification_events e on e.id=n.event_id where e.event_type='session_details' and e.session_id=$1", [session]);
      const dl = async () => one("select count(*)::int n,count(*) filter(where d.status<>'cancelled')::int live,count(distinct n.recipient_id) filter(where d.status<>'cancelled')::int people from private.notification_deliveries d join public.notifications n on n.id=d.notification_id join private.notification_events e on e.id=n.event_id where e.session_id=$1", [session]);
      const at0 = await dl();
      say('A7-02.2', 'A7-02', `10 reschedules of one session, ${MID} members with push on (last call ${Math.round(last)} ms)`, null, `${notes.n} notices (${notes.current_} current), ${at0.n} push deliveries queued at once (${at0.live} not cancelled)`);
      if (after) {
        const ev = await one("select count(*)::int n,min(push_due_at-created_at) as wait from private.notification_events where session_id=$1 and revoked_at is null and push_due_at is not null", [session]);
        // the newest revision becomes due 2 minutes after it was written; the clock is moved, not waited for
        await admin.query("update private.notification_events set push_due_at=clock_timestamp()-interval '1 second' where session_id=$1 and push_released_at is null", [session]);
        await admin.query('begin'); await admin.query('set local role service_role'); await admin.query("select public.notification_worker('sweep')"); await admin.query('commit');
        const at2 = await dl();
        say('A7-02.3', 'A7-02', 'the same, after the session was stable for 2 minutes and the worker swept', null, `${at2.n} push deliveries (${at2.live} not cancelled, ${at2.people} students); newest event due ${(ev.wait ? (ev.wait.minutes || 0) * 60 + (ev.wait.seconds || 0) : "?")} s after it was written`);
        if (!MEASURE) {
          assert.equal(at0.n, 0, 'no delivery is created while the session keeps changing'); assert.equal(notes.current_, MID, 'a student sees only the newest revision');
          assert.equal(ev.n, 1, 'one revision is still current'); assert.equal(ev.wait.minutes, 2, 'push is due after 2 minutes'); assert.equal(ev.wait.seconds || 0, 0);
          assert.equal(at2.live, MID, 'deliveries only for the newest revision, one per student'); assert.equal(at2.n, MID);
          await admin.query('begin'); await admin.query('set local role service_role'); await admin.query("select public.notification_worker('sweep')"); await admin.query('commit');
          assert.equal((await dl()).n, MID, 'a second sweep creates no more');
        }
      }
    }

    // ===== A7-18: suspend, then reactivate =====
    {
      const c = await newCourse('published', 1);
      const student = (await admin.query("insert into public.profiles(id,display_name,status) values(gen_random_uuid(),'Synthetic reactivated','active') returning id")).rows[0].id;
      const enr = (await admin.query("insert into public.enrollments(offering_id,user_id,status,enrolled_at) values($1,$2,'invited',null) returning id", [c.off, student])).rows[0].id;
      await admin.query("update public.enrollments set status='active',enrolled_at=now() where id=$1", [enr]);
      await admin.query("update public.enrollments set status='suspended' where id=$1", [enr]);
      await admin.query("update public.enrollments set status='active' where id=$1", [enr]);
      const r = await one("select count(*)::int n from public.notifications n join private.notification_events e on e.id=n.event_id where e.event_type='account_approved' and e.resource_id=$1", [enr]);
      say('A7-18.1', 'A7-18', 'enrollment approved, suspended, reactivated', null, `${r.n} "account approved" notices`);
      if (!MEASURE) assert.equal(r.n, 1, 'approved once, not again on reactivation');
    }
    console.log(`All ${lines.length} fan-out proofs ${MEASURE ? 'measured (nothing asserted)' : 'passed'}.`);
  } finally {
    for (const c of clients) { try { await c.query('rollback'); } catch { /* closed */ } try { await c.end(); } catch { /* closed */ } }
    try { await admin.query('set session_replication_role=origin'); } catch { /* closed */ }
  }
};
