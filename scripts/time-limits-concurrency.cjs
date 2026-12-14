// Only called by the localhost disposable database harness. No development access.
// Track 6, part 1 (migration 20261220120000_time_limits_fanout.sql; FIX_LIST A0-06, A6a-12): a lock held longer than 3 s. Every proof is one held row lock:
// A (a plain connection, the table owner: this is the "someone left a transaction open in the SQL editor" case) takes the row lock and stays open for HOLD ms; B calls the
// REAL function as the real caller (Firebase identity, role authenticated, the platform's own 8 s lock timeout in its session, so the function's setting must win) and
// is either refused with 55P03 after about 3 s, or (before the migration) waits until A lets go. The line printed for each proof is
//   LIMIT <id> [<finding>] <what>: <outcome> after <ms> ms [result <sqlstate>]
// LMS_LIMITS_MEASURE=1 prints the lines and asserts nothing: this is how the "before" numbers of docs/ai/fixes/TRACK-06-time-limits-fanout.md were taken, on the parent commit.
// Without it every proof asserts: 55P03 after 2.8 s to 3.8 s (never the 8 s of the platform), the message words, a retry after A commits succeeds, and a wait of 1 s is not refused.
const assert = require('node:assert/strict'), { randomUUID, randomBytes } = require('node:crypto');
module.exports = async function (makeClient, admin) {
  const MEASURE = process.env.LMS_LIMITS_MEASURE === '1', HOLD = 4500, clients = [], run = randomUUID();
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const claims = label => JSON.stringify({ iss: 'https://securetoken.google.com/diagonproduction', aud: 'diagonproduction', role: 'authenticated', email_verified: true,
    email: `tl-${label}-${run}@example.test`, auth_time: Math.floor(Date.now() / 1000), sub: `tl-${run}-${label}` });
  async function tab() {
    const c = await makeClient(); clients.push(c);
    c.pid = (await c.query('select pg_backend_pid() pid')).rows[0].pid;
    // The platform's own limit for a caller (authenticator / authenticated: 8 s). The functions' 3 s must be what stops the wait.
    c.as = async who => { await c.query('begin'); await c.query("set local lock_timeout='8s'"); await c.query('set local role authenticated'); await c.query("select set_config('request.jwt.claims',$1,true)", [claims(who)]); };
    c.worker = async () => { await c.query('begin'); await c.query("set local lock_timeout='8s'"); await c.query('set local role service_role'); };
    c.plain = async () => { await c.query('begin'); };
    return c;
  }
  const one = async (sql, args) => (await admin.query(sql, args)).rows[0];
  const value = r => r.rows[0].value;
  const iso = ms => new Date(Date.now() + ms).toISOString();
  const a = await tab(), b = await tab(), setup = await tab();
  const lines = [];
  try {
    // ---- fixtures (written as the table owner; every call under test is the real function) ----
    const names = ['teacher', 's1', 's2', 's3', 's4', 'r1', 'r2'], ids = {};
    for (const who of names) { await setup.as(who); ids[who] = (await setup.query('select public.onboard_firebase_profile() id')).rows[0].id; await setup.query('commit'); }
    const org = randomUUID(), course = randomUUID(), module_ = randomUUID(), lesson = randomUUID(), off = randomUUID(), group = randomUUID(), session = randomUUID();
    await admin.query("insert into public.organizations(id,name,slug) values($1,'Synthetic time limit races',$2)", [org, 'tl-' + run]);
    await admin.query("insert into public.organization_memberships(organization_id,user_id,role,status,joined_at) values($1,$2,'owner','active',now())", [org, ids.teacher]);
    await admin.query("insert into public.courses(id,organization_id,title,slug,status,visibility,created_by) values($1,$2,'Synthetic time limit races','tl-races','published','private',$3)", [course, org, ids.teacher]);
    await admin.query("insert into public.course_modules(id,course_id,title,position) values($1,$2,'One',0)", [module_, course]);
    await admin.query("insert into public.lessons(id,module_id,title,position,status) values($1,$2,'Ohm',0,'published')", [lesson, module_]);
    await admin.query("insert into public.course_offerings(id,course_id,name,delivery_mode,status) values($1,$2,'Run','scheduled','active')", [off, course]);
    await admin.query("insert into public.enrollments(offering_id,user_id,status) select $1,id,'active' from unnest($2::uuid[]) id", [off, [ids.s1, ids.s2, ids.s3]]);
    await admin.query("insert into public.study_groups(id,offering_id,name,mode,location,created_by) values($1,$2,'Time limit group','center','Room 1',$3)", [group, off, ids.teacher]);
    await admin.query("insert into public.group_memberships(group_id,offering_id,user_id,enrollment_id,starts_at,created_by) select $1,$2,e.user_id,e.id,now()-interval '1 day',$3 from public.enrollments e where e.offering_id=$2", [group, off, ids.teacher]);
    await admin.query("insert into public.group_sessions(id,group_id,title,starts_at,ends_at,original_starts_at,original_ends_at,mode,created_by,updated_by) values($1,$2,'Now',now()-interval '5 minutes',now()+interval '2 hours',now()-interval '5 minutes',now()+interval '2 hours','center',$3,$3)", [session, group, ids.teacher]);
    const gver = async () => Number((await one('select version from public.study_groups where id=$1', [group])).version);
    const definition = () => {
      const q = { q1: randomUUID(), A: randomUUID(), B: randomUUID() };
      return { title: 'Synthetic time limit homework', instructions: '', mode: 'PLATFORM_QUESTIONS', published: true, usesMarks: true, filePoints: 0, modelAnswer: '', solutionVideo: '', solutionVideoId: null,
        referenceIds: [], solutionIds: [], rules: { deadline: iso(86400000) },
        questions: [{ id: q.q1, type: 'single_choice', text: '', imageId: null, points: 1, responseMode: 'text', modelAnswer: '', options: [{ id: q.A, text: '' }, { id: q.B, text: '' }], correctIds: [q.B] }] };
    };
    await b.as('teacher'); const hw = value(await b.query('select public.save_homework(null,$1,$2,null,null,$3) value', [off, lesson, definition()])); await b.query('commit');
    const questions = [{ type: 'choice', text: 'Pick B', points: 2, options: ['A', 'B'], correct: [1] }, { type: 'essay', text: 'Explain', points: 4 }];
    await b.as('teacher');
    const exam = value(await b.query('select public.exam_save(null,$1,null,$2) value', [off, { kind: 'online', title: 'Time limit exam', startingFrom: new Date(Date.now() - 2 * 86400000).toISOString().slice(0, 10), timeLimitMinutes: 60, questions }])).id;
    await b.query("select public.exam_lifecycle($1,'publish',1)", [exam]); await b.query('commit');
    const link = async () => {
      // A3-10: the database makes the secret and returns it once.
      await b.as('teacher'); const made = await b.query("select public.student_administration('link',$1,null,null,$2,$3) value", [off, randomUUID(), { kind: 'request', expiresAt: iso(86400000), enrollmentExpiresAt: null }]); await b.query('commit');
      return made.rows[0].value.token;
    };
    const token = await link();
    const stamp = async (table, id) => (await one(`select updated_at::text s from public.${table} where id=$1`, [id])).s;
    // A delivery for the worker's "check" action (a lease that is not valid is a refusal, not a wait: the proof is the row lock).
    const subscription = randomUUID(), event = randomUUID(), notice = randomUUID(), delivery = randomUUID();
    await admin.query("insert into private.push_subscriptions(id,user_id,endpoint,p256dh,auth) values($1,$2,$3,'p','a')", [subscription, ids.s1, 'https://fcm.googleapis.com/fcm/send/tl-' + run]);
    await admin.query("insert into private.notification_events(id,event_key,event_type,organization_id,resource_id) values($1,$2,'lesson_published',$3,$4)", [event, 'tl:' + run, org, lesson]);
    await admin.query("insert into public.notifications(id,event_id,recipient_id,event_type) values($1,$2,$3,'lesson_published')", [notice, event, ids.s1]);
    await admin.query("insert into private.notification_deliveries(id,notification_id,subscription_id,status,lease_token,lease_until) values($1,$2,$3,'leased',$4,now()+interval '5 minutes')", [delivery, notice, subscription, randomUUID()]);

    // ---- the harness: A holds a row lock, B calls the real function ----
    async function limit(id, finding, what, hold, probe, { retry = true } = {}) {
      await hold();
      const t0 = Date.now(); let outcome = null;
      const p = probe().then(() => { outcome = { ok: true, ms: Date.now() - t0 }; }, e => { outcome = { code: e.code, message: e.message, ms: Date.now() - t0 }; });
      while (!outcome && Date.now() - t0 < HOLD) await sleep(10);
      const stillWaiting = !outcome;
      await a.query('commit'); await p;
      await b.query('rollback');
      const line = `LIMIT ${id} [${finding}] ${what}: ${outcome.ok ? 'finished' : 'refused'} after ${outcome.ms} ms${stillWaiting ? ' (was still waiting when A let go)' : ''}${outcome.code ? ' result ' + outcome.code : ''}`;
      lines.push(line); console.log(line);
      if (!MEASURE) {
        assert.equal(outcome.code, '55P03', `${id}: refused with lock_not_available`);
        assert.ok(outcome.ms >= 2800 && outcome.ms <= 3800, `${id}: refused after about 3 s, not the platform's 8 s (${outcome.ms} ms)`);
        assert.match(outcome.message, /lock timeout/, `${id}: the words`);
        if (retry) { await probe(); await b.query('rollback'); }
      }
    }
    const hold = (sql, args) => async () => { await a.plain(); await a.query(sql, args); };
    const asB = (who, fn) => async () => { await b.as(who); await fn(b); await b.query('commit'); };

    // ===== Groups: a Group row held, then a teacher's edit =====
    await limit('A0-06.1', 'A0-06', 'Groups: the Group row held FOR UPDATE, then group_command(edit)', hold('select 1 from public.study_groups where id=$1 for update', [group]),
      async () => { await b.as('teacher'); await b.query('select public.group_command($1,$2,$3,$4)', [group, 'edit', await gver(), { name: 'Time limit group ' + randomUUID().slice(0, 4) }]); await b.query('commit'); });
    // ===== Enrollment: the run row held, then a student's join request =====
    await limit('A0-06.2', 'A0-06', 'Enrollment: the course-run row held FOR UPDATE, then a student\'s join request (student_administration request)', hold('select 1 from public.course_offerings where id=$1 for update', [off]),
      asB('r1', c => c.query("select public.student_administration('request',$1,null,null,$2,$3)", [off, randomUUID(), { token }])));
    // ===== Homework: the assignment row held, then a student starts it =====
    await limit('A0-06.3', 'A0-06', 'Homework: the assignment row held FOR UPDATE, then a student starts it (homework_work start)', hold('select 1 from public.homework_assignments where id=$1 for update', [hw]),
      asB('s2', c => c.query("select public.homework_work($1,'start')", [hw])));
    // ===== Exams: the exam row held, then a student starts it (A6a-12) =====
    await limit('A6a-12.1', 'A6a-12', 'Exams: the exam row held FOR UPDATE, then a student starts the exam (exam_work start)', hold('select 1 from private.exams where id=$1 for update', [exam]),
      asB('s3', c => c.query("select public.exam_work($1,'start',null,'{}'::jsonb)", [exam])));
    // ===== Lessons: the course row held, then a teacher saves a lesson =====
    await limit('A0-06.4', 'A0-06', 'Lessons: the lesson row held FOR NO KEY UPDATE, then a lesson save (edit_learning_content edit_lesson)', hold('select 1 from public.lessons where id=$1 for no key update', [lesson]),
      async () => { await b.as('teacher'); await b.query('select public.edit_learning_content($1,$2,$3,$4,$5::timestamptz,$6)', [course, 'edit_lesson', lesson, null, await stamp('lessons', lesson), { title: 'Ohm', description: 'd' + randomUUID().slice(0, 4), status: 'published' }]); await b.query('commit'); });
    // ===== The service-role worker: a delivery row held, then the worker checks it =====
    await limit('A0-06.5', 'A0-06', 'Worker: a delivery row held FOR UPDATE, then the service-role worker rechecks it (notification_worker check)', hold('select 1 from private.notification_deliveries where id=$1 for update', [delivery]),
      async () => { await b.worker(); await b.query("select public.notification_worker('check',$1)", [{ id: delivery, lease: randomUUID() }]); await b.query('commit'); });

    // ===== Controls: a short wait is not refused; a lock nobody holds is not slower =====
    {
      await a.plain(); await a.query('select 1 from public.study_groups where id=$1 for update', [group]);
      const t0 = Date.now(); let outcome = null;
      const p = (async () => { await b.as('teacher'); await b.query('select public.group_command($1,$2,$3,$4)', [group, 'edit', await gver(), { name: 'Time limit short ' + randomUUID().slice(0, 4) }]); await b.query('commit'); })().then(() => { outcome = { ok: true, ms: Date.now() - t0 }; }, e => { outcome = { code: e.code, ms: Date.now() - t0 }; });
      await sleep(1000); await a.query('commit'); await p; await b.query('rollback');
      const line = `LIMIT A0-06.6 [A0-06] control: the Group row held for 1 s, then group_command(edit): ${outcome.ok ? 'finished' : 'refused'} after ${outcome.ms} ms${outcome.code ? ' result ' + outcome.code : ''}`;
      lines.push(line); console.log(line);
      if (!MEASURE) { assert.equal(outcome.ok, true, 'a wait of 1 s is not refused'); assert.ok(outcome.ms >= 900 && outcome.ms < 2500, 'it waited for the lock'); }
    }
    console.log(MEASURE ? 'Time limit proofs measured (nothing asserted).' : `All ${lines.length} time limit proofs passed.`);
  } finally {
    for (const c of clients) { try { await c.query('rollback'); } catch { /* closed */ } try { await c.end(); } catch { /* closed */ } }
  }
};
