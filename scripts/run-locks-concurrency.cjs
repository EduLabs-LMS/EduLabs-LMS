// Only called by the localhost disposable database harness. No development access.
// Track 5, part D1 (migration 20261218120000_run_locks.sql; FIX_LIST A0-04, A3-02, A4-03, A4-04, A5-04, A5-10, A6a-11): the course-run row and
// the Group rows, on separate connections, with Firebase identities. Every proof is a held lock: A calls the real function and stays open;
// B starts 0 ms later and either finishes (no wait) or is still waiting after HOLD ms, when A commits. The line printed for each proof is
//   PROOF <id> [<finding>] <what>: WAITED <ms> | no wait <ms> [result <sqlstate>]
// LMS_LOCKS_MEASURE=1 prints the lines and asserts nothing about waits: it is how the "before" numbers of docs/ai/fixes/TRACK-05-locks.md
// were taken, on the parent commit. Without it every wait is asserted (the lock set: what must still queue does, what must not, does not).
const assert = require('node:assert/strict'), { randomUUID, randomBytes } = require('node:crypto');
module.exports = async function (makeClient, admin) {
  const MEASURE = process.env.LMS_LOCKS_MEASURE === '1', HOLD = 700, clients = [], run = randomUUID();
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const claims = label => JSON.stringify({ iss: 'https://securetoken.google.com/diagonproduction', aud: 'diagonproduction', role: 'authenticated', email_verified: true,
    email: `rl-${label}-${run}@example.test`, auth_time: Math.floor(Date.now() / 1000), sub: `rl-${run}-${label}` });
  async function tab() {
    const c = await makeClient(); clients.push(c);
    c.pid = (await c.query('select pg_backend_pid() pid')).rows[0].pid;
    c.as = async who => { await c.query('begin'); await c.query("set local lock_timeout='10s'"); await c.query('set local role authenticated'); await c.query("select set_config('request.jwt.claims',$1,true)", [claims(who)]); };
    return c;
  }
  const one = async (sql, args) => (await admin.query(sql, args)).rows[0];
  const value = r => r.rows[0].value;
  const refused = p => p.then(() => null, e => ({ code: e.code, message: e.message, detail: e.detail }));
  const iso = ms => new Date(Date.now() + ms).toISOString();
  const a = await tab(), b = await tab(), c3 = await tab(), reader = await makeClient();
  clients.push(reader); reader.pid = (await reader.query('select pg_backend_pid() pid')).rows[0].pid;
  const lines = [];
  try {
    // ---- fixtures: one space, one course, one run, students and Groups (written as the table owner; every call under test is the real function) ----
    const names = ['teacher', 's1', 's2', 's3', 's4', 's5', 's6', 's7', 's8', 's9', 'r1', 'r2'], ids = {};
    for (const who of names) { await a.as(who); ids[who] = (await a.query('select public.onboard_firebase_profile() id')).rows[0].id; await a.query('commit'); }
    const org = randomUUID(), course = randomUUID(), module_ = randomUUID(), lesson = randomUUID(), off = randomUUID();
    await admin.query("insert into public.organizations(id,name,slug) values($1,'Synthetic run lock races',$2)", [org, 'rl-' + run]);
    await admin.query("insert into public.organization_memberships(organization_id,user_id,role,status,joined_at) values($1,$2,'owner','active',now())", [org, ids.teacher]);
    await admin.query("insert into public.courses(id,organization_id,title,slug,status,visibility,created_by) values($1,$2,'Synthetic run lock races','rl-races','published','private',$3)", [course, org, ids.teacher]);
    await admin.query("insert into public.course_modules(id,course_id,title,position) values($1,$2,'One',0)", [module_, course]);
    await admin.query("insert into public.lessons(id,module_id,title,position,status) values($1,$2,'Ohm',0,'published')", [lesson, module_]);
    await admin.query("insert into public.course_offerings(id,course_id,name,delivery_mode,status) values($1,$2,'Run','scheduled','active')", [off, course]);
    await admin.query("insert into public.enrollments(offering_id,user_id,status) select $1,id,'active' from unnest($2::uuid[]) id", [off, ['s1', 's2', 's3', 's4', 's5', 's6', 's7', 's8', 's9'].map(n => ids[n])]);
    const sorted = [randomUUID(), randomUUID()].sort();
    const G = { g1: randomUUID(), g2: randomUUID(), g3: randomUUID(), low: sorted[0], high: sorted[1] };
    for (const [label, id] of Object.entries(G)) await admin.query("insert into public.study_groups(id,offering_id,name,mode,location,created_by) values($1,$2,$3,'online','',$4)", [id, off, 'Run lock ' + label, ids.teacher]);
    const member = (group, who) => admin.query("insert into public.group_memberships(group_id,offering_id,user_id,enrollment_id,starts_at,created_by) select $1,$2,e.user_id,e.id,now()-interval '1 day',$4 from public.enrollments e where e.offering_id=$2 and e.user_id=$3", [group, off, ids[who], ids.teacher]);
    await member(G.g1, 's1'); await member(G.g1, 's2'); await member(G.g2, 's3'); await member(G.high, 's4'); await member(G.g3, 's5');
    const S = {};
    for (const label of ['g1', 'g2', 'g3']) {
      S[label] = randomUUID();
      await admin.query("insert into public.group_sessions(id,group_id,title,starts_at,ends_at,original_starts_at,original_ends_at,mode,created_by,updated_by) values($1,$2,'Now',now()-interval '5 minutes',now()+interval '2 hours',now()-interval '5 minutes',now()+interval '2 hours','online',$3,$3)", [S[label], G[label], ids.teacher]);
    }
    const gver = async g => Number((await one('select version from public.study_groups where id=$1', [g])).version);
    const sver = async s => Number((await one('select version from public.group_sessions where id=$1', [s])).version);
    const cmd = (c, g, action, version, data) => c.query('select public.group_command($1,$2,$3,$4) value', [g, action, version, data]);
    const attend = async (c, label, who = 's1', status = 'attended') => cmd(c, G[label], 'attendance', null, { sessionId: S[label], sessionVersion: await sver(S[label]), marks: [{ userId: ids[who], status }] });
    const request = (c, token) => c.query("select public.student_administration('request',$1,null,null,$2,$3) value", [off, randomUUID(), { token }]);
    const link = async () => {
      // A3-10: the database makes the secret and returns it once.
      await a.as('teacher'); const made = await a.query("select public.student_administration('link',$1,null,null,$2,$3) value", [off, randomUUID(), { kind: 'request', expiresAt: iso(86400000), enrollmentExpiresAt: null }]); await a.query('commit');
      return made.rows[0].value.token;
    };
    const definition = () => {
      const q = { q1: randomUUID(), A: randomUUID(), B: randomUUID() };
      return { title: 'Synthetic run lock race', instructions: '', mode: 'PLATFORM_QUESTIONS', published: true, usesMarks: true, filePoints: 0, modelAnswer: '', solutionVideo: '', solutionVideoId: null,
        referenceIds: [], solutionIds: [], rules: { deadline: iso(86400000) },
        questions: [{ id: q.q1, type: 'single_choice', text: '', imageId: null, points: 1, responseMode: 'text', modelAnswer: '', options: [{ id: q.A, text: '' }, { id: q.B, text: '' }], correctIds: [q.B] }] };
    };
    const newHomework = (c, d = definition()) => c.query('select public.save_homework(null,$1,$2,null,null,$3) value', [off, lesson, d]);

    // ---- the harness: A holds, B probes ----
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
    }
    const holdAttend = (label, who = 's1', status = 'attended') => async () => { await a.as('teacher'); await attend(a, label, who, status); };

    // ===== A0-04: an attendance save and every other Group command stop taking the run row =====
    await a.as('teacher'); await attend(a, 'g1'); await a.query('commit'); await a.as('teacher'); await attend(a, 'g2', 's3'); await a.query('commit'); // first saves: rosters exist
    await proof('A0-04.1', 'A0-04', 'attendance save in Group 1, then an attendance save in Group 2 of the same run', holdAttend('g1'),
      async () => { await b.as('teacher'); await attend(b, 'g2', 's3', 'absent'); await b.query('commit'); }, { blocked: false });
    await proof('A0-04.2', 'A0-04', 'attendance save in Group 1, then a teacher edit of Group 2', holdAttend('g1'),
      async () => { await b.as('teacher'); await cmd(b, G.g2, 'edit', await gver(G.g2), { name: 'Run lock Group 2 (edited)' }); await b.query('commit'); }, { blocked: false });
    await proof('A0-04.3', 'A0-04', 'attendance save in Group 1, then a new one-off session in Group 2', holdAttend('g1'),
      async () => { await b.as('teacher'); await cmd(b, G.g2, 'one-off', await gver(G.g2), { title: 'One-off', startsAt: iso(86400000), endsAt: iso(90000000) }); await b.query('commit'); }, { blocked: false });
    await proof('A0-04.4', 'A0-04', 'control: two attendance saves in the SAME Group still queue', holdAttend('g1'),
      async () => { await b.as('teacher'); await attend(b, 'g1', 's1', 'absent'); await b.query('commit'); }, { blocked: true });
    await proof('A0-04.5', 'A0-04', 'control: a membership change (add) and another add in the run still queue', async () => { await a.as('teacher'); await cmd(a, G.g2, 'add', await gver(G.g2), { userId: ids.s6 }); },
      async () => { await b.as('teacher'); await cmd(b, G.low, 'add', await gver(G.low), { userId: ids.s6 }); await b.query('commit'); }, { blocked: true, code: '23514' });

    // ===== A3-02: a join request takes the run, course and space KEY SHARE, and the link KEY SHARE =====
    const token = await link();
    const holdRequest = who => async () => { await a.as(who); await request(a, token); };
    await proof('A3-02.1', 'A3-02', 'a join request held open, then another student\'s join request', holdRequest('r1'),
      async () => { await b.as('r2'); await request(b, token); await b.query('commit'); }, { blocked: false });
    await proof('A3-02.2', 'A3-02', 'a join request held open, then an attendance save in a Group of the run', holdRequest('r1'),
      async () => { await b.as('teacher'); await attend(b, 'g1'); await b.query('commit'); }, { blocked: false });
    await proof('A3-02.3', 'A3-02', 'a join request held open, then a new Group command (add) in the run', holdRequest('r1'),
      async () => { await b.as('teacher'); await cmd(b, G.low, 'add', await gver(G.low), { userId: ids.s7 }); await b.query('commit'); }, { blocked: false });
    await proof('A3-02.4', 'A3-02', 'a join request held open, then a new homework in the run (run FOR SHARE before, FOR KEY SHARE now)', holdRequest('r1'),
      async () => { await b.as('teacher'); await newHomework(b); await b.query('commit'); }, { blocked: false });
    await proof('A3-02.5', 'A3-02', 'a join request held open, then a teacher\'s approval in the same run', holdRequest('r1'),
      async () => { await b.as('teacher'); await b.query("select public.student_administration('approve',$1,$2,0,$3,'{}')", [off, ids.r2, randomUUID()]); await b.query('commit'); }, { blocked: false });

    // ===== A5-04: save_homework's run lock must not queue behind a membership change =====
    await proof('A5-04.1', 'A5-04', 'a Group membership change (add) held open, then a new homework in the run', async () => { await a.as('teacher'); await cmd(a, G.g2, 'add', await gver(G.g2), { userId: ids.s8 }); },
      async () => { await b.as('teacher'); await newHomework(b); await b.query('commit'); }, { blocked: false });
    await proof('A5-04.2', 'A5-04', 'control: a membership change held open, then a SECOND membership change still queues', async () => { await a.as('teacher'); await cmd(a, G.g2, 'add', await gver(G.g2), { userId: ids.s9 }); },
      async () => { await b.as('teacher'); await cmd(b, G.low, 'add', await gver(G.low), { userId: ids.s9 }); await b.query('commit'); }, { blocked: true, code: '23514' });

    // ===== A4-03: reads stop taking write locks =====
    await proof('A4-03.1', 'A4-03', 'attendance save in Group 1 held open, then a student opens the Group page (materialize_group)', holdAttend('g1'),
      async () => { await b.as('s1'); await b.query("select public.group_view($1,'sessions',0,'')", [G.g1]); await b.query('commit'); }, { blocked: false });
    await proof('A4-03.2', 'A4-03', 'attendance save held open, then the teacher opens that session\'s sheet (saved roster: snapshot_group_roster)', holdAttend('g1'),
      async () => { await b.as('teacher'); await b.query('select public.group_view($1,$2,0,$3)', [G.g1, S.g1, '']); await b.query('commit'); }, { blocked: false });
    await a.as('teacher'); await a.query('select public.live_class_open($1,true)', [S.g1]); await a.query('commit');
    await proof('A4-03.3', 'A4-03', 'attendance save held open, then a student presses Join (live_class_open, session lock + join row)', holdAttend('g1'),
      async () => { await b.as('s1'); await b.query('select public.live_class_open($1,false)', [S.g1]); await b.query('commit'); }, { blocked: false });
    await proof('A4-03.4', 'A4-03', 'control: attendance save held open, then a teacher edit of the SAME Group still queues', holdAttend('g1'),
      async () => { await b.as('teacher'); await cmd(b, G.g1, 'edit', await gver(G.g1), { name: 'Run lock Group 1 (edited)' }); await b.query('commit'); }, { blocked: true });

    // ===== A6a-11: a teacher editing a Group session does not hold up a student's exam start =====
    const exam = async () => {
      await a.as('teacher');
      const id = value(await a.query('select public.exam_save(null,$1,null,$2) value', [off, { kind: 'online', title: 'Run lock exam', startingFrom: new Date(Date.now() - 2 * 86400000).toISOString().slice(0, 10), timeLimitMinutes: 60,
        questions: [{ type: 'choice', text: 'Pick B', points: 2, options: ['A', 'B'], correct: [1] }] }])).id;
      await a.query("select public.exam_lifecycle($1,'publish',1)", [id]); await a.query('commit'); return id;
    };
    const examId = await exam();
    await proof('A6a-11.1', 'A6a-11', 'a teacher cancelling a Group session (held open), then a student of that Group starts the exam', async () => { await a.as('teacher'); await cmd(a, G.g3, 'session', null, { sessionId: S.g3, sessionVersion: await sver(S.g3), operation: 'cancel', reason: 'x' }); },
      async () => { await b.as('s5'); await b.query("select public.exam_work($1,'start',null,'{}')", [examId]); await b.query('commit'); }, { blocked: false, end: 'rollback' });
    // The 100-Group stop says so: a run with 101 active Groups publishes, 100 are linked, and a warning is raised.
    const bigOff = randomUUID();
    await admin.query("insert into public.course_offerings(id,course_id,name,delivery_mode,status) values($1,$2,'Big run','scheduled','active')", [bigOff, course]);
    await admin.query("insert into public.study_groups(offering_id,name,mode,location,created_by) select $1,'Big '||i,'online','',$2 from generate_series(1,101) i", [bigOff, ids.teacher]);
    const warnings = []; a.on('notice', n => warnings.push(n.message));
    await a.as('teacher');
    const big = value(await a.query('select public.exam_save(null,$1,null,$2) value', [bigOff, { kind: 'online', title: 'Run lock big exam', startingFrom: new Date(Date.now() - 2 * 86400000).toISOString().slice(0, 10), timeLimitMinutes: 60,
      questions: [{ type: 'choice', text: 'Pick B', points: 2, options: ['A', 'B'], correct: [1] }] }])).id;
    await a.query("select public.exam_lifecycle($1,'publish',1)", [big]); await a.query('commit');
    const note = `PROOF A6a-11.2 [A6a-11] publishing an exam in a run with 101 active Groups: notices ${JSON.stringify(warnings.filter(w => /100/.test(w)))}`;
    lines.push(note); console.log(note);
    if (!MEASURE) assert.ok(warnings.some(w => /first 100 active Groups/.test(w)), 'the 100-Group stop says so');

    // ===== A5-10: homework_work checks the caller before it locks the submission =====
    await a.as('teacher'); const hw = value(await newHomework(a)); await a.query('commit');
    await a.as('s1'); await a.query("select public.homework_work($1,'start')", [hw]); await a.query('commit');
    const sub = async () => one('select id,revision from public.homework_submissions where assignment_id=$1 and user_id=$2', [hw, ids.s1]);
    const saveDraft = (c, row) => c.query("select public.homework_work($1,'save',$2,$3,$4)", [hw, row.id, row.revision, { answers: [], fileIds: [] }]);
    let row = await sub();
    await proof('A5-10.1', 'A5-10', 'a student saving their own draft (held open), then another student saves with that submission id', async () => { await a.as('s1'); await saveDraft(a, row); },
      async () => { await b.as('s2'); await saveDraft(b, row); }, { blocked: false, code: '42501' });
    row = await sub();
    await proof('A5-10.2', 'A5-10', 'control: the same student saving from a second tab still queues behind the first', async () => { await a.as('s1'); await saveDraft(a, row); },
      async () => { await b.as('s1'); await saveDraft(b, row); await b.query('commit'); }, { blocked: true, code: 'PT409' });

    // ===== A4-04: one lock order for a Home read (Groups by id, kept) and a transfer =====
    // The reader holds the lower Group and then asks for the higher; the transfer is from the higher to the lower. Held-lock proof, as in Part 4.
    const dl = {};
    await reader.query('begin'); await reader.query("set local lock_timeout='10s'"); await reader.query('select id from public.study_groups where id=$1 for update', [G.low]);
    await a.as('teacher');
    const move = refused(cmd(a, G.high, 'transfer', await gver(G.high), { userId: ids.s4, targetGroupId: G.low, reason: 'order' })).then(async e => { if (e) await a.query('rollback'); return e; });
    for (let i = 0; i < 300; i++) { if ((await admin.query('select cardinality(pg_blocking_pids($1)) n', [a.pid])).rows[0].n > 0) break; await sleep(10); }
    const t0 = Date.now();
    dl.reader = await refused(reader.query('select id from public.study_groups where id=$1 for update', [G.high])); // a deadlock victim is rolled back at once, which frees the other side
    dl.ms = Date.now() - t0;
    await reader.query(dl.reader ? 'rollback' : 'commit'); dl.transfer = await move;
    if (!dl.transfer) await a.query('commit');
    const dline = `PROOF A4-04.1 [A4-04] a Home read holding the lower Group and asking for the higher, against a transfer from the higher to the lower: reader ${dl.reader ? dl.reader.code : 'ok'} in ${dl.ms} ms, transfer ${dl.transfer ? dl.transfer.code : 'ok'}`;
    lines.push(dline); console.log(dline);
    if (!MEASURE) { assert.equal(dl.reader, null, 'the reader is not a deadlock victim'); assert.equal(dl.transfer, null, 'the transfer succeeds, after the reader'); assert.ok(dl.ms < 900, 'no deadlock wait'); }

    // ===== A0-04 vs the enrollment trigger: no new deadlock (attendance holds Group, then needs the membership; the trigger holds the membership, then needs the Group) =====
    // T0 holds the session, so the attendance save waits there with the Group held; the enrollment suspension then runs its trigger; T0 lets go.
    await admin.query("update public.group_sessions set roster_at=null where id=$1", [S.g2]); await admin.query('delete from public.session_attendance where session_id=$1', [S.g2]);
    await reader.query('begin'); await reader.query("set local lock_timeout='10s'"); await reader.query('select id from public.group_sessions where id=$1 for update', [S.g2]);
    await a.as('teacher'); const save = refused(attend(a, 'g2', 's3')).then(async e => { await a.query(e ? 'rollback' : 'commit'); return e; });
    for (let i = 0; i < 300; i++) { if ((await admin.query('select cardinality(pg_blocking_pids($1)) n', [a.pid])).rows[0].n > 0) break; await sleep(10); }
    await c3.query('begin'); await c3.query("set local lock_timeout='10s'");
    const suspend = refused(c3.query("update public.enrollments set status='suspended' where offering_id=$1 and user_id=$2", [off, ids.s3])).then(async e => { await c3.query(e ? 'rollback' : 'commit'); return e; });
    await sleep(300); await reader.query('commit');
    const saved = await save, suspended = await suspend;
    const sline = `PROOF A0-04.6 [A0-04] a first attendance save (Group held, roster being made) against an enrollment suspension (trigger holds the membership): save ${saved ? saved.code : 'ok'}, suspension ${suspended ? suspended.code : 'ok'}`;
    lines.push(sline); console.log(sline);
    if (!MEASURE) { assert.equal(saved, null); assert.equal(suspended, null); }
    await admin.query("update public.enrollments set status='active' where offering_id=$1 and user_id=$2", [off, ids.s3]);

    // ===== A0-04: archiving a target Group while a transfer into it is checked: the transfer must refuse =====
    await a.as('teacher'); await cmd(a, G.g2, 'archive', await gver(G.g2), {}); // held
    await b.as('teacher');
    const into = refused(cmd(b, G.g1, 'transfer', await gver(G.g1), { userId: ids.s2, targetGroupId: G.g2, reason: 'archived target' }));
    await sleep(300); await a.query('commit'); const archived = await into; await b.query('rollback');
    const aline = `PROOF A0-04.7 [A0-04] a transfer into a Group that is being archived: ${archived ? 'refused ' + archived.code + ' ' + archived.message : 'MOVED'}`;
    lines.push(aline); console.log(aline);
    if (!MEASURE) { assert.equal(archived && archived.code, '23514'); assert.equal(archived.message, 'Target offering mismatch'); }
    assert.equal((await one('select count(*)::int n from public.group_memberships where group_id=$1 and user_id=$2 and ends_at is null', [G.g2, ids.s2])).n, 0, 'no student was moved into the archived Group');

    // ===== A3-02 burst: 48 students use one link at the same moment, while attendance saves run =====
    const crowd = [];
    for (let i = 0; i < 48; i++) { const who = 'x' + i; await a.as(who); ids[who] = (await a.query('select public.onboard_firebase_profile() id')).rows[0].id; await a.query('commit'); crowd.push(who); }
    const burstToken = await link();
    const pool = await Promise.all(Array.from({ length: 16 }, tab));
    const timings = [], probes = []; let stop = false;
    const prober = (async () => { while (!stop) { const t = Date.now(); try { await a.as('teacher'); await attend(a, 'g1'); await a.query('commit'); } catch { await a.query('rollback'); } probes.push(Date.now() - t); await sleep(5); } })();
    const burstStart = Date.now();
    await Promise.all(pool.map(async (c, i) => { for (const who of crowd.filter((_, j) => j % 16 === i)) { const t = Date.now(); await c.as(who); await request(c, burstToken); await c.query('commit'); timings.push(Date.now() - t); } }));
    const burst = Date.now() - burstStart; stop = true; await prober;
    timings.sort((x, y) => x - y); probes.sort((x, y) => x - y);
    const bline = `PROOF A3-02.6 [A3-02] 48 students use one link at the same moment: total ${burst} ms, per student p50 ${timings[24]} / max ${timings[47]} ms; ${probes.length} attendance saves meanwhile, max ${probes[probes.length - 1]} ms`;
    lines.push(bline); console.log(bline);
    assert.equal((await one('select count(*)::int n from public.enrollment_requests where offering_id=$1 and user_id=any($2::uuid[])', [off, crowd.map(w => ids[w])])).n, 48, 'all 48 requests stored');

    console.log(`All ${lines.length} run-lock proofs ${MEASURE ? 'measured (nothing asserted)' : 'passed'}.`);
  } finally {
    for (const c of clients) { try { await c.query('rollback'); } catch {} try { await c.end(); } catch {} }
  }
};
