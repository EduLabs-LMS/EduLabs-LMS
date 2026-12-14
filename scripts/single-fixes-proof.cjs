// Only called by the localhost disposable database harness. No development access.
// Track 12 (FIX_LIST group 12). Two things, on separate connections with Firebase identities:
//  1. A0-09: a teacher's rename of a live exam against students' answer saves. One held rename (700 ms) with one student save behind it: the save used to wait for the
//     rename (the student's FOR SHARE against the rename's FOR UPDATE) and now does not (FOR KEY SHARE against FOR NO KEY UPDATE). Then eight students saving without a
//     pause while the teacher renames six times: how long a rename waits. Both numbers are printed ("PROOF ..."), so the same file gives the "before" (on the parent's
//     migrations, where the fix is not there and nothing is asserted) and the "after" (asserted).
//  2. The "observe" run: LMS_SF_OBSERVE=1 runs supabase/tests/single-fixes.sql with every difference recorded instead of stopping, and prints one line per check
//     ("OBSERVE label | got | want | ok"). On the parent's migrations that is the "before" column of the write-up; it runs only when asked.
const assert = require('node:assert/strict'), fs = require('node:fs'), { randomUUID } = require('node:crypto');
module.exports = async function (makeClient, admin) {
  if (process.env.LMS_SF_OBSERVE === '1') {
    const sql = fs.readFileSync('supabase/tests/single-fixes.sql', 'utf8').replace("select set_config('sf.observe','off',true);", "select set_config('sf.observe','on',true);")
      .replace(/select count\(\*\)::integer single_fixes_tests from sf_results where passed;\nrollback;\s*$/, 'select label,got,want,passed from sf_results order by at;\nrollback;');
    assert.ok(sql.includes("'sf.observe','on'") && sql.includes('order by at'), 'the observe edits applied');
    const results = await admin.exec(sql);
    for (const r of results.flatMap(x => x.rows).filter(x => x.label !== undefined)) console.log(`OBSERVE ${r.label} | ${r.got} | ${r.want} | ${r.passed ? 'ok' : 'DIFFERENT'}`);
  }
  const clients = [], run = randomUUID();
  const claims = label => JSON.stringify({ iss: 'https://securetoken.google.com/diagonproduction', aud: 'diagonproduction', role: 'authenticated', email_verified: true,
    email: `sfp-${label}-${run}@example.test`, auth_time: Math.floor(Date.now() / 1000), sub: `sfp-${run}-${label}` });
  async function tab(label) {
    const c = await makeClient(); clients.push(c);
    c.pid = (await c.query('select pg_backend_pid() pid')).rows[0].pid;
    c.claim = async () => { await c.query('begin'); await c.query("set local lock_timeout='10s'"); await c.query('set local role authenticated'); await c.query("select set_config('request.jwt.claims',$1,true)", [claims(label)]); };
    return c;
  }
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const iso = ms => new Date(Date.now() + ms).toISOString();
  const median = a => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)];
  const N = 8, labels = ['teacher', ...Array.from({ length: N }, (_, i) => 's' + i)];
  const tabs = {}; for (const l of labels) tabs[l] = await tab(l);
  try {
    const ids = {};
    for (const l of labels) { await tabs[l].claim(); ids[l] = (await tabs[l].query('select public.onboard_firebase_profile() id')).rows[0].id; await tabs[l].query('commit'); }
    const org = randomUUID(), course = randomUUID(), off = randomUUID();
    await admin.query("insert into public.organizations(id,name,slug) values($1,'Synthetic single fixes race',$2)", [org, 'sfp-' + run]);
    await admin.query("insert into public.organization_memberships(organization_id,user_id,role,status,joined_at) values($1,$2,'owner','active',now())", [org, ids.teacher]);
    await admin.query("insert into public.courses(id,organization_id,title,slug,status,visibility,created_by) values($1,$2,'Synthetic race course','sfp-course','published','private',$3)", [course, org, ids.teacher]);
    await admin.query("insert into public.course_offerings(id,course_id,name,delivery_mode,status) values($1,$2,'Run','scheduled','active')", [off, course]);
    for (const l of labels.slice(1)) await admin.query("insert into public.enrollments(offering_id,user_id,status,enrolled_at) values($1,$2,'active',now()-interval '1 day')", [off, ids[l]]);
    const questions = [{ type: 'choice', text: 'Pick B', points: 2, options: ['A', 'B'], correct: [1] }, { type: 'number', text: 'g', points: 2, numberValue: 9.81, tolerance: 0.05 }];
    await tabs.teacher.claim();
    const exam = (await tabs.teacher.query('select public.exam_save(null,$1,null,$2) value', [off, { kind: 'online', title: 'Race exam', timing: 'same_time', opensAt: iso(-600000), closesAt: iso(7200000), timeLimitMinutes: 60, questions }])).rows[0].value.id;
    await tabs.teacher.query("select public.exam_lifecycle($1,'publish',1)", [exam]); await tabs.teacher.query('commit');
    const q1 = (await admin.query('select id from private.exam_questions where exam_id=$1 and position=1', [exam])).rows[0].id;
    for (const l of labels.slice(1)) { await tabs[l].claim(); await tabs[l].query("select public.exam_work($1,'start',null,'{}')", [exam]); await tabs[l].query('commit'); }
    const tryOf = async l => (await admin.query('select id,revision from private.exam_attempts where exam_id=$1 and user_id=$2 order by number desc limit 1', [exam, ids[l]])).rows[0];
    const save = async (l, v) => { const t = await tryOf(l); await tabs[l].claim(); try { await tabs[l].query("select public.exam_work($1,'save',$2,$3)", [exam, t.revision, { attemptId: t.id, questionId: q1, numberValue: v }]); await tabs[l].query('commit'); } catch (e) { await tabs[l].query('rollback'); throw e; } };
    // The fix is in place when exam_save has the NO KEY UPDATE branch and exam_work takes the exam FOR KEY SHARE for a save (their text, not a version number).
    const fixed = (await admin.query("select (select prosrc ~ 'for no key update;' from pg_proc where oid='private.exam_save(uuid,uuid,bigint,jsonb)'::regprocedure) and (select prosrc ~ 'p_action=''save'' then\\s+select \\* into e from private.exams where id=p_exam for key share' from pg_proc where oid='private.exam_work(uuid,text,bigint,jsonb)'::regprocedure) yes")).rows[0].yes;
    let revision = (await admin.query('select revision from private.exams where id=$1', [exam])).rows[0].revision; const rename = async (c, title) => { const r = (await c.query('select public.exam_save($1,null,$2,$3) value', [exam, revision, { title }])).rows[0].value; revision = r.revision; };

    // 1. One rename held for 700 ms, one student save behind it.
    const waits = [];
    for (let i = 0; i < 3; i++) {
      await tabs.teacher.claim(); await rename(tabs.teacher, 'Held rename ' + i);
      const t0 = Date.now(), pending = save('s0', i + 1).then(() => Date.now() - t0);
      await sleep(700); await tabs.teacher.query('commit'); waits.push(await pending);
    }
    console.log(`PROOF A0-09 one student answer save behind a rename held for 700 ms: waited ${waits.join(', ')} ms (fix ${fixed ? 'in place' : 'not in place'})`);
    if (fixed) assert.ok(Math.max(...waits) < 300, 'a save does not wait for a rename: ' + waits);
    else assert.ok(Math.min(...waits) >= 500, 'the unfixed save waits for the held rename: ' + waits);

    // 2. Eight students saving without a pause; the teacher renames six times; how long each rename waits.
    let running = true, saves = 0, failures = 0;
    const loops = labels.slice(1).map(async (l, k) => { let v = 1; while (running) { try { await save(l, (v++ % 9) + 0.5); saves++; } catch (e) { failures++; } } });
    await sleep(300);
    const renames = [];
    for (let i = 0; i < 6; i++) { await tabs.teacher.claim(); const t0 = Date.now(); await rename(tabs.teacher, 'Rename under load ' + i); await tabs.teacher.query('commit'); renames.push(Date.now() - t0); await sleep(150); }
    running = false; await Promise.all(loops);
    console.log(`PROOF A0-09 six renames while ${N} students save without a pause (${saves} saves, ${failures} refused): waited median ${median(renames)} ms, longest ${Math.max(...renames)} ms (fix ${fixed ? 'in place' : 'not in place'})`);
    assert.equal(failures, 0, 'no save was refused while the exam was renamed');
    assert.equal((await admin.query('select title from private.exams where id=$1', [exam])).rows[0].title, 'Rename under load 5');
    console.log('PASS single-fixes race: a rename of a live exam does not pause answer saves (FOR NO KEY UPDATE against FOR KEY SHARE); the rename itself is stored in order');
  } finally { for (const c of clients) await c.end().catch(() => {}); }
};
