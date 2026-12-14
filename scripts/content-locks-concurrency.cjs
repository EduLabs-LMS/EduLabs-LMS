// Only called by the localhost disposable database harness. No development access.
// Track 5, part D2 (migration 20261219120000_content_locks.sql; FIX_LIST A0-05, A2a-07, A2a-08, A2a-09, A2b-01): the course row and the content rows, on separate
// connections, with Firebase identities. Every proof is a held lock: A calls the real function and stays open; B starts 0 ms later and either finishes (no wait)
// or is still waiting after HOLD ms, when A commits. The line printed for each proof is
//   PROOF <id> [<finding>] <what>: WAITED <ms> | no wait <ms> [result <sqlstate>]
// LMS_LOCKS_MEASURE=1 prints the lines and asserts nothing about waits: it is how the "before" numbers of docs/ai/fixes/TRACK-05-locks.md (part D2) were taken,
// on the parent commit. Without it every wait is asserted (the lock set: what must still queue does, what must not, does not).
const assert = require('node:assert/strict'), { randomUUID, randomBytes } = require('node:crypto');
module.exports = async function (makeClient, admin) {
  const MEASURE = process.env.LMS_LOCKS_MEASURE === '1', HOLD = 700, clients = [], run = randomUUID();
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const claims = label => JSON.stringify({ iss: 'https://securetoken.google.com/diagonproduction', aud: 'diagonproduction', role: 'authenticated', email_verified: true,
    email: `cl-${label}-${run}@example.test`, auth_time: Math.floor(Date.now() / 1000), sub: `cl-${run}-${label}` });
  async function tab() {
    const c = await makeClient(); clients.push(c);
    c.pid = (await c.query('select pg_backend_pid() pid')).rows[0].pid;
    c.as = async who => { await c.query('begin'); await c.query("set local lock_timeout='10s'"); await c.query('set local role authenticated'); await c.query("select set_config('request.jwt.claims',$1,true)", [claims(who)]); };
    c.plain = async () => { await c.query('begin'); await c.query("set local lock_timeout='10s'"); };
    return c;
  }
  const one = async (sql, args) => (await admin.query(sql, args)).rows[0];
  const refused = p => p.then(() => null, e => ({ code: e.code, message: e.message, detail: e.detail }));
  const iso = ms => new Date(Date.now() + ms).toISOString();
  const a = await tab(), b = await tab(), reader = await tab();
  const lines = [];
  try {
    // ---- fixtures (written as the table owner; every call under test is the real function) ----
    const names = ['teacher', 'teacher2', 'x', 's1', 'r1', 'r2'], ids = {};
    for (const who of names) { await a.as(who); ids[who] = (await a.query('select public.onboard_firebase_profile() id')).rows[0].id; await a.query('commit'); }
    const org = randomUUID(), course = randomUUID(), M1 = randomUUID(), M2 = randomUUID(), L1 = randomUUID(), L2 = randomUUID(), L3 = randomUUID(),
      S1 = randomUUID(), S1b = randomUUID(), S2 = randomUUID(), B1 = randomUUID(), B2 = randomUUID(), off = randomUUID();
    await admin.query("insert into public.organizations(id,name,slug) values($1,'Synthetic content lock races',$2)", [org, 'cl-' + run]);
    await admin.query("insert into public.organization_memberships(organization_id,user_id,role,status,joined_at) values($1,$2,'owner','active',now()),($1,$3,'admin','active',now())", [org, ids.teacher, ids.teacher2]);
    await admin.query("insert into public.courses(id,organization_id,title,slug,status,visibility,created_by) values($1,$2,'Synthetic content lock races','cl-races','published','private',$3)", [course, org, ids.teacher]);
    await admin.query("insert into public.course_modules(id,course_id,title,position) values($1,$3,'One',0),($2,$3,'Two',1)", [M1, M2, course]);
    await admin.query("insert into public.lessons(id,module_id,title,position,status) values($1,$4,'Ohm 1',0,'published'),($2,$4,'Ohm 2',1,'published'),($3,$5,'Ohm 3',0,'published')", [L1, L2, L3, M1, M2]);
    await admin.query("insert into public.lesson_segments(id,lesson_id,title,description,position,status) values($1,$4,'Part 1','Notes',0,'published'),($2,$4,'Part 1b','Notes',1,'published'),($3,$5,'Part 2','Notes',0,'published')", [S1, S1b, S2, L1, L2]);
    await admin.query("insert into public.lesson_blocks(id,lesson_id,block_type,position,content) values($1,$3,'text',0,'{\"text\":\"one\"}'),($2,$4,'text',0,'{\"text\":\"two\"}')", [B1, B2, L1, L2]);
    await admin.query("insert into public.course_offerings(id,course_id,name,delivery_mode,status) values($1,$2,'Run','scheduled','active')", [off, course]);
    await admin.query("insert into public.enrollments(offering_id,user_id,status) values($1,$2,'active')", [off, ids.s1]);

    const stamp = async (table, id) => (await one(`select updated_at::text s from public.${table} where id=$1`, [id])).s;
    const rows = async (table, parentCol, parent) => (await admin.query(`select id,updated_at::text updated_at from public.${table} where ${parentCol}=$1 order by position`, [parent])).rows;
    const edit = (c, action, id, parent, st, data) => c.query('select public.edit_learning_content($1,$2,$3,$4,$5::timestamptz,$6) value', [course, action, id, parent, st, data]);
    const structure = (c, action, id, parent, st, data) => c.query('select public.edit_course_structure($1,$2,$3,$4,$5::timestamptz,$6) value', [course, action, id, parent, st, data]);
    let n = 0;
    const saveBlock = async (c, id = B1) => edit(c, 'edit_block', id, null, await stamp('lesson_blocks', id), { text: 'text ' + (++n) });
    const saveLesson = async (c, id, title = null) => edit(c, 'edit_lesson', id, null, await stamp('lessons', id), { title: title || (await one('select title from public.lessons where id=$1', [id])).title, description: 'd' + (++n), status: 'published' });
    const savePart = async (c, id) => edit(c, 'edit_segment', id, null, await stamp('lesson_segments', id), { title: (await one('select title from public.lesson_segments where id=$1', [id])).title, description: 'd' + (++n), status: 'published' });
    const rename = async (c, id, title) => structure(c, 'rename_lesson', id, null, await stamp('lessons', id), { title });
    const progress = async (c, segment = S1) => {
      const r = await one('select revision from public.lesson_segment_progress where offering_id=$1 and user_id=$2 and segment_id=$3', [off, ids.s1, segment]);
      return c.query('select public.save_segment_progress($1,$2,$3,false,$4) value', [off, segment, 10 + (++n), r ? r.revision : 0]);
    };
    const request = (c, token) => c.query("select public.student_administration('request',$1,null,null,$2,$3) value", [off, randomUUID(), { token }]);
    const link = async () => {
      const token = randomBytes(32).toString('base64url');
      await a.as('teacher'); await a.query("select public.student_administration('link',$1,null,null,$2,$3)", [off, randomUUID(), { token, kind: 'request', expiresAt: iso(86400000), enrollmentExpiresAt: null }]); await a.query('commit');
      return token;
    };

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
    const holdBlock = who => async () => { await a.as(who); await saveBlock(a); };
    const probeAs = (who, fn) => async () => { await b.as(who); await fn(b); await b.query('commit'); };
    const token = await link();

    // ===== A0-05: a block, part or lesson save no longer locks the whole course =====
    await proof('A0-05.1', 'A0-05', 'a block save held open, then a second teacher renames another lesson (edit_course_structure, rename_lesson)', holdBlock('teacher'),
      probeAs('teacher2', async c => rename(c, L3, 'Ohm 3 renamed 1')), { blocked: false });
    await proof('A0-05.2', 'A0-05', 'a block save held open, then a second teacher saves the notes of another lesson (edit_lesson)', holdBlock('teacher'),
      probeAs('teacher2', async c => saveLesson(c, L3)), { blocked: false });
    await proof('A0-05.3', 'A0-05', 'a block save held open, then a new run is inserted naming the course (a foreign-key check on the course)', holdBlock('teacher'),
      async () => { await b.plain(); await b.query("insert into public.course_offerings(course_id,name,delivery_mode,status) values($1,'Another run','scheduled','active')", [course]); await b.query('commit'); }, { blocked: false });
    await proof('A0-05.4', 'A0-05 + A3-02', 'a block save held open, then a student\'s join request (run, course and space KEY SHARE)', holdBlock('teacher'),
      probeAs('r1', async c => request(c, token)), { blocked: false });
    await proof('A0-05.5', 'A0-05', 'control: a block save held open, then a student saves progress in the course', holdBlock('teacher'),
      probeAs('s1', async c => progress(c)), { blocked: false });
    await proof('A0-05.6', 'A0-05', 'control: a block save held open, then a second save of the SAME block still queues and is refused stale', holdBlock('teacher'),
      async () => { const st = await stamp('lesson_blocks', B1); await b.as('teacher2'); await edit(b, 'edit_block', B1, null, st, { text: 'second tab' }); await b.query('commit'); }, { blocked: true, code: 'PT409' });
    await proof('A0-05.7', 'A0-05', 'a block save held open, then a second teacher adds a chapter (a structural change)', holdBlock('teacher'),
      probeAs('teacher2', async c => structure(c, 'create_chapter', null, null, null, { title: 'Three' })), { blocked: false });
    await proof('A0-05.8', 'A0-05', 'control: a new chapter held open, then a rename of a lesson (structure against structure still queues)', async () => { await a.as('teacher'); await structure(a, 'create_chapter', null, null, null, { title: 'Four' }); },
      probeAs('teacher2', async c => rename(c, L3, 'Ohm 3 renamed 2')), { blocked: true });
    await proof('A0-05.9', 'A0-05', 'control: a new chapter held open, then a second new chapter (the position is chosen under the lock)', async () => { await a.as('teacher'); await edit(a, 'create_module', null, null, null, { title: 'Five' }); },
      probeAs('teacher2', async c => edit(c, 'create_module', null, null, null, { title: 'Six' })), { blocked: true });
    assert.deepEqual((await admin.query('select array_agg(position order by position) p from public.course_modules where course_id=$1', [course])).rows[0].p, [0, 1, 2, 3, 4, 5], 'chapter positions are 0..5, each once');
    await proof('A0-05.10', 'A0-05', 'a lesson rename held open (structure), then a student\'s join request', async () => { await a.as('teacher'); await rename(a, L3, 'Ohm 3 renamed 3'); },
      probeAs('r2', async c => request(c, token)), { blocked: false });
    {
      const empty = randomUUID();
      await admin.query("insert into public.course_modules(id,course_id,title,position) values($1,$2,'Empty',6)", [empty, course]);
      await proof('A0-05.11', 'A0-05', 'a chapter delete held open (structure, and the gap closing after it), then an insert naming the course', async () => {
        await a.as('teacher'); await structure(a, 'delete_chapter', empty, null, await stamp('course_modules', empty), { items: [] }); },
      async () => { await b.plain(); await b.query("insert into public.course_offerings(course_id,name,delivery_mode,status) values($1,'Run after delete','scheduled','active')", [course]); await b.query('commit'); }, { blocked: false });
    }
    await proof('A0-05.12', 'A0-05', 'a lesson title edit held open (the archive trigger\'s lock), then a title edit of a lesson in another chapter', async () => { await a.as('teacher'); await saveLesson(a, L1, 'Ohm 1 retitled'); },
      probeAs('teacher2', async c => saveLesson(c, L3, 'Ohm 3 retitled')), { blocked: false });

    // ===== A2a-09: the parent row serializes creates and reorders under one parent, and only that parent =====
    const created = [];
    await proof('A2a-09.1', 'A2a-09', 'a new lesson held open in chapter One, then another new lesson in chapter One (max(position)+1 under the chapter)', async () => { await a.as('teacher'); created.push((await edit(a, 'create_lesson', null, M1, null, { title: 'New A' })).rows[0].value); },
      async () => { await b.as('teacher2'); created.push((await edit(b, 'create_lesson', null, M1, null, { title: 'New B' })).rows[0].value); await b.query('commit'); }, { blocked: true });
    { const r = await one('select count(*)::int c,count(distinct position)::int d from public.lessons where module_id=$1', [M1]); assert.equal(r.c, r.d, 'positions in chapter One are unique'); }
    await proof('A2a-09.2', 'A2a-09', 'a new lesson held open in chapter One, then a new lesson in chapter Two', async () => { await a.as('teacher'); created.push((await edit(a, 'create_lesson', null, M1, null, { title: 'New C' })).rows[0].value); },
      async () => { await b.as('teacher2'); created.push((await edit(b, 'create_lesson', null, M2, null, { title: 'New D' })).rows[0].value); await b.query('commit'); }, { blocked: false });
    await proof('A2a-09.3', 'A2a-09', 'a new part held open in lesson 1, then a new part in lesson 2', async () => { await a.as('teacher'); await edit(a, 'create_segment', null, L1, null, { title: 'New part A' }); },
      async () => { await b.as('teacher2'); await edit(b, 'create_segment', null, L2, null, { title: 'New part B' }); await b.query('commit'); }, { blocked: false });
    await proof('A2a-09.4', 'A2a-09', 'a new part held open in lesson 1, then another new part in lesson 1 (max(position)+1 under the lesson)', async () => { await a.as('teacher'); await edit(a, 'create_segment', null, L1, null, { title: 'New part C' }); },
      async () => { await b.as('teacher2'); await edit(b, 'create_segment', null, L1, null, { title: 'New part D' }); await b.query('commit'); }, { blocked: true });
    { const r = await one('select count(*)::int c,count(distinct position)::int d from public.lesson_segments where lesson_id=$1', [L1]); assert.equal(r.c, r.d, 'positions of the parts of lesson 1 are unique'); }
    await proof('A2a-09.5', 'A2a-09', 'a part reorder held open in lesson 1, then a second reorder of lesson 1 that read the old order', async () => {
      const items = await rows('lesson_segments', 'lesson_id', L1); await a.as('teacher'); await edit(a, 'reorder_segments', null, L1, null, { items: [...items].reverse() }); },
      async () => { const items = await rows('lesson_segments', 'lesson_id', L1); await b.as('teacher2'); await edit(b, 'reorder_segments', null, L1, null, { items }); await b.query('commit'); }, { blocked: true, code: 'PT409' });
    // The B tab above read its order after the first reorder was held (nothing committed), so it is stale once the first commits: PT409.
    await proof('A2a-09.6', 'A2a-09', 'a lesson reorder held open in chapter One, then a reorder of chapter Two', async () => { const items = await rows('lessons', 'module_id', M1); await a.as('teacher'); await edit(a, 'reorder_lessons', null, M1, null, { items: [...items].reverse() }); },
      async () => { const items = await rows('lessons', 'module_id', M2); await b.as('teacher2'); await edit(b, 'reorder_lessons', null, M2, null, { items }); await b.query('commit'); }, { blocked: false });
    await proof('A2a-09.7', 'A2a-09', 'a lesson moved into chapter Two held open (move_lesson), then a reorder of chapter Two that does not list it', async () => {
      const target = await rows('lessons', 'module_id', M2), moving = (await rows('lessons', 'module_id', M1))[0];
      await a.as('teacher'); await structure(a, 'move_lesson', moving.id, M2, moving.updated_at, { items: [...target, moving] }); },
      async () => { const items = (await rows('lessons', 'module_id', M2)); await b.as('teacher2'); await edit(b, 'reorder_lessons', null, M2, null, { items }); await b.query('commit'); }, { blocked: true, code: 'PT409' });
    await proof('A2a-09.8', 'A2a-09', 'a lesson delete held open, then a reorder of its chapter that still lists the lesson', async () => {
      const victim = created[0]; await a.as('teacher'); await structure(a, 'delete_lesson', victim, null, await stamp('lessons', victim), {}); },
      async () => { const items = await rows('lessons', 'module_id', M1); await b.as('teacher2'); await edit(b, 'reorder_lessons', null, M1, null, { items }); await b.query('commit'); }, { blocked: true, code: 'PT409' });
    // The order that must not deadlock: a row first, then the course (what a title change takes through the archive trigger), against the course first, then the row.
    {
      await a.plain(); await a.query('select 1 from public.lessons where id=$1 for no key update', [L2]);
      await b.plain(); await b.query('select 1 from public.courses where id=$1 for no key update', [course]);
      const wait = refused(b.query('select 1 from public.lessons where id=$1 for update', [L2]));
      await sleep(300);
      const t0 = Date.now(), update = await refused(a.query("update public.lessons set title=title||'.' where id=$1", [L2]));
      await a.query('rollback'); const other = await wait; await b.query('rollback');
      const line = `PROOF A2a-09.9 [A2a-09] control, plain SQL: a lesson row FOR NO KEY UPDATE and then a title update (the archive trigger asks for the course FOR SHARE), against the course FOR NO KEY UPDATE and then the lesson FOR UPDATE: title update ${update ? update.code : 'ok'}, row lock ${other ? other.code : 'ok'} (the deadlock detector picks one) after ${Date.now() - t0} ms`;
      lines.push(line); console.log(line);
      assert.ok(MEASURE || (update && update.code === '40P01') || (other && other.code === '40P01'), 'the naive order deadlocks (so the real functions take the course first)');
    }
    // The real functions, many rounds, two tabs at once: the order course, then chapter, then lesson holds, so there is no deadlock.
    {
      let deadlocks = 0, ok = 0, stale = 0, other = 0;
      for (let i = 0; i < 30; i++) {
        const [la, lb] = await Promise.all([(async () => { await a.as('teacher'); try { await saveLesson(a, L3, 'Round ' + i); await a.query('commit'); return null; } catch (e) { await a.query('rollback'); return e.code; } })(),
          (async () => { await b.as('teacher2'); try { await structure(b, i % 2 ? 'unpublish_lesson' : 'publish_lesson', L3, null, await stamp('lessons', L3), {}); await b.query('commit'); return null; } catch (e) { await b.query('rollback'); return e.code; } })()]);
        for (const r of [la, lb]) { if (r === '40P01') deadlocks++; else if (r === null) ok++; else if (r === 'PT409') stale++; else other++; }
      }
      const line = `PROOF A2a-09.10 [A2a-09] 30 rounds of a title edit and a publish of the same lesson at once: ${ok} saved, ${stale} stale, ${other} other, ${deadlocks} deadlocks (40P01)`;
      lines.push(line); console.log(line);
      assert.equal(deadlocks, 0, 'no deadlock'); assert.equal(other, 0, 'no other error');
      await admin.query("update public.lessons set status='published' where id=$1", [L3]);
      let d2 = 0;
      for (let i = 0; i < 30; i++) {
        const items = await rows('course_modules', 'course_id', course);
        const [ra, rb] = await Promise.all([(async () => { await a.as('teacher'); try { await edit(a, 'create_lesson', null, M2, null, { title: 'Stress ' + i }); await a.query('commit'); return null; } catch (e) { await a.query('rollback'); return e.code; } })(),
          (async () => { await b.as('teacher2'); try { await edit(b, 'reorder_modules', null, null, null, { items: [...items].reverse() }); await b.query('commit'); return null; } catch (e) { await b.query('rollback'); return e.code; } })()]);
        for (const r of [ra, rb]) { if (r === '40P01') d2++; }
      }
      const line2 = `PROOF A2a-09.11 [A2a-09] 30 rounds of a new lesson in a chapter and a reorder of the chapters at once: ${d2} deadlocks (40P01)`;
      lines.push(line2); console.log(line2);
      assert.equal(d2, 0, 'no deadlock between a create and a chapter reorder');
    }

    // ===== A2a-07: the caller is checked before anything is locked =====
    const blockedCaller = who => probeAs(who, async c => saveBlock(c));
    await proof('A2a-07.1', 'A2a-07', 'a block save held open, then a student of the course calls edit_learning_content on the same course', holdBlock('teacher'), blockedCaller('s1'), { blocked: false, code: '42501' });
    await proof('A2a-07.2', 'A2a-07', 'a block save held open, then a signed-in stranger (no space, no course) calls it', holdBlock('teacher'), blockedCaller('x'), { blocked: false, code: '42501' });
    await proof('A2a-07.3', 'A2a-07', 'a new chapter held open (course locked), then a stranger calls it', async () => { await a.as('teacher'); await edit(a, 'create_module', null, null, null, { title: 'Seven' }); },
      blockedCaller('x'), { blocked: false, code: '42501' });

    // ===== A2a-08: a student's progress save no longer holds the part against a teacher's save =====
    await proof('A2a-08.1', 'A2a-08', 'a student\'s progress save held open, then a teacher saves that part (edit_segment)', async () => { await a.as('s1'); await progress(a, S1); },
      probeAs('teacher', async c => savePart(c, S1)), { blocked: false });
    await proof('A2a-08.2', 'A2a-08', 'a teacher\'s part save held open, then a student saves progress in that part', async () => { await a.as('teacher'); await savePart(a, S1); },
      probeAs('s1', async c => progress(c, S1)), { blocked: false });
    await proof('A2a-08.3', 'A2a-08', 'control: a student\'s progress save held open, then a teacher deletes that part (needs the part exclusively, then refused: it has progress)', async () => { await a.as('s1'); await progress(a, S1); },
      probeAs('teacher', async c => edit(c, 'delete_segment', S1, null, await stamp('lesson_segments', S1), {})), { blocked: true, code: '23503' });

    // ===== A2b-01: classifying a course (course.assign) locks the course only, not the space =====
    const program = (await (async () => { await a.as('teacher'); const r = await a.query("select public.academic_command('program.create',$1,null,null,$2) value", [org, { label: 'Program', slug: 'p-' + run.slice(0, 8) }]); await a.query('commit'); return r.rows[0].value; })());
    const assign = c => c.query("select public.academic_command('course.assign',$1,$2,0,$3) value", [org, course, { stageIds: [] }]);
    await proof('A2b-01.1', 'A2b-01', 'a course classification (course.assign) held open, then a program edit in the same space (the space row)', async () => { await a.as('teacher'); await assign(a); },
      probeAs('teacher', async c => c.query("select public.academic_command('program.edit',$1,$2,$3,$4) value", [org, program.id, program.revision, { label: 'Program renamed' }])), { blocked: false });
    await proof('A2b-01.2', 'A2b-01', 'control: a course classification held open, then a second classification of the same course still queues', async () => { await a.as('teacher'); await assign(a); },
      probeAs('teacher', async c => assign(c)), { blocked: true });
    await proof('A2b-01.3', 'A2b-01', 'control: a program edit held open, then another program edit still queues on the space', async () => { await a.as('teacher'); await a.query("select public.academic_command('program.edit',$1,$2,$3,$4) value", [org, program.id, (await one('select revision from public.academic_programs where id=$1', [program.id])).revision, { label: 'Program renamed again' }]); },
      probeAs('teacher', async c => c.query("select public.academic_command('program.edit',$1,$2,$3,$4) value", [org, program.id, 0, { label: 'Stale program' }])), { blocked: true, code: 'PT409' });
    {
      // The deadlock of the audit (scratchpad/deadlock.cjs): a third session holds the course FOR SHARE for a moment only to widen the window. course.assign waits on the
      // course; the teacher's student_administration('link') takes the course FOR SHARE and wants the space FOR SHARE.
      await reader.plain(); await reader.query('select 1 from public.courses where id=$1 for share', [course]);
      await a.as('teacher'); const pa = refused(assign(a));
      for (let i = 0; i < 300; i++) { if ((await admin.query('select cardinality(pg_blocking_pids($1)) n', [a.pid])).rows[0].n > 0) break; await sleep(10); }
      await b.as('teacher2'); const t0 = Date.now();
      const pb = refused(b.query("select public.student_administration('link',$1,null,null,$2,$3)", [off, randomUUID(), { token: randomBytes(32).toString('base64url'), kind: 'request', expiresAt: iso(86400000), enrollmentExpiresAt: null }]));
      await sleep(300); await reader.query('commit');
      const done = async (p, c) => { const e = await p; await c.query(e ? 'rollback' : 'commit'); return e; };
      const [ra, rb] = await Promise.all([done(pa, a), done(pb, b)]);
      const line = `PROOF A2b-01.4 [A2b-01] course.assign and a join-link creation on the same course, the window widened by a third session holding the course FOR SHARE: course.assign ${ra ? ra.code : 'ok'}, link ${rb ? rb.code : 'ok'}, after ${Date.now() - t0} ms`;
      lines.push(line); console.log(line);
      if (!MEASURE) { assert.equal(ra, null, 'course.assign is not a deadlock victim'); assert.equal(rb, null, 'the link is created'); }
    }

    console.log(`All ${lines.length} content-lock proofs ${MEASURE ? 'measured (nothing asserted)' : 'passed'}.`);
  } finally {
    for (const c of clients) { try { await c.query('rollback'); } catch {} try { await c.end(); } catch {} }
  }
};
