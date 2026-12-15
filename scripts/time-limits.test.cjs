// Track 6 (FIX_LIST group 6: A0-06, A6a-12 time limits; A7-01, A7-02, A7-11, A7-18 notification fan-out).
// Static and mock tests only: no git, no network, no database, no bash; paths are relative to the repository root.
// Behaviour against PostgreSQL is in supabase/tests/time-limits-fanout.sql and the races scripts/time-limits-concurrency.cjs and scripts/fanout-proof.cjs (SQL runner).
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), vm = require('node:vm'), ts = require('typescript');
const read = f => fs.readFileSync(f, 'utf8').replace(/\r\n/g, '\n');
const NAME = '20261220120000_time_limits_fanout.sql';
const sql = read('supabase/migrations/' + NAME), code = sql.replace(/--.*$/gm, '');
function load(file, deps = {}) {
  const m = { exports: {} };
  vm.runInNewContext(ts.transpileModule(fs.readFileSync(file, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText,
    { module: m, exports: m.exports, Response, URL, Promise, JSON, String, Error, require: n => n === 'server-only' ? {} : n in deps ? deps[n] : require(n) });
  return m.exports;
}

test('migration: LF, pinned as text, registered once, one transaction, a draft, every finding named', () => {
  assert.ok(!fs.readFileSync('supabase/migrations/' + NAME, 'utf8').includes('\r'));
  assert.match(read('.gitattributes'), /^supabase\/migrations\/20261220120000_time_limits_fanout\.sql -text$/m);
  assert.equal((read('scripts/migrations.sha256').match(/^[0-9a-f]{64}  20261220120000_time_limits_fanout\.sql$/gm) || []).length, 1);
  assert.equal((code.match(/^begin;$/gm) || []).length, 1); assert.equal((code.match(/^commit;$/gm) || []).length, 1);
  assert.match(sql, /DRAFT: not applied/);
  for (const id of ['A0-06', 'A6a-12', 'A7-01', 'A7-02', 'A7-11', 'A7-18']) assert.ok(sql.includes(id), id + ' is named');
});

test('migration: the new and the replaced functions are exactly these eleven, all in schema private, none cascades or drops', () => {
  const defined = [...code.matchAll(/create (?:or replace )?function ([a-z_]+)\.([a-z_]+)\(/gi)].map(m => m[1] + '.' + m[2]);
  assert.deepEqual(defined.sort(), ['private.emit_class_started', 'private.emit_group_joining_notice', 'private.emit_notification', 'private.notification_announced', 'private.notification_business_event',
    'private.notification_fanout_drain', 'private.notification_fanout_enqueue', 'private.notification_fanout_large', 'private.notification_fanout_limit', 'private.notification_release_pushes', 'private.notification_worker']);
  assert.doesNotMatch(code, /\bcascade\b/i); assert.doesNotMatch(code, /\bdrop\b/i); assert.doesNotMatch(code, /\bif exists\b/i);
  assert.equal((code.match(/search_path\s*=\s*''/g) || []).length >= 11, true, 'every function keeps the empty search path');
});

test('migration: 70 alter function statements, each a full signature and exactly lock_timeout 3s, none on the three closed functions', () => {
  const alters = [...code.matchAll(/^alter function ([a-z_]+\.[a-z_]+\([^)]*\)) set lock_timeout = '3s';$/gm)].map(m => m[1]);
  assert.equal(alters.length, 70); assert.equal(new Set(alters).size, 70, 'no function twice');
  assert.equal((code.match(/^alter function /gm) || []).length, 70, 'no other alter function form');
  assert.equal((code.match(/lock_timeout/g) || []).length, 70, 'no lock_timeout anywhere else (no role, no database, no body)');
  assert.doesNotMatch(code, /alter (role|database|system)/i);
  for (const closed of ['set_student_stage_preference', 'website_command', 'review_website_resource']) assert.ok(!alters.some(a => a.includes('.' + closed + '(')), closed + ' is not on the list');
  for (const must of ['group_command', 'student_administration', 'homework_work', 'exam_work', 'exam_save', 'exam_lifecycle', 'exam_set_window', 'edit_learning_content', 'notification_worker', 'academic_command', 'notification_fanout_drain'])
    assert.ok(alters.some(a => a.includes('.' + must + '(')), must + ' is on the list');
  assert.ok(code.lastIndexOf('create or replace function') < code.indexOf('alter function'), 'the alters come after every create or replace, which would drop a SET clause');
});

test('migration: the fan-out limit is one named constant, 200, used for the inline limit and the batch size', () => {
  assert.match(code, /function private\.notification_fanout_limit\(\) returns integer language sql immutable set search_path='' as \$\$select 200\$\$;/);
  assert.equal((code.match(/\b200\b/g) || []).length, 3, 'the number 200 is written once as the constant; the other two are the HTTP status range 200 to 299 the worker already checked');
  assert.equal((code.match(/select 200\b/g) || []).length, 1);
  assert.doesNotMatch(code.replace(/between 200 and 299/g, ''), /(?<!select )\b200\b/);
  assert.equal((code.match(/notification_fanout_limit\(\)/g) || []).length >= 4, true);
  assert.match(code, /on conflict[^;]*do nothing/i);
});

test('migration: new tables and functions are closed to every client role; push stays untouched', () => {
  assert.match(code, /alter table private\.notification_fanout_jobs enable row level security;/);
  assert.match(code, /revoke all on private\.notification_fanout_jobs from public, ?anon, ?authenticated;/);
  assert.doesNotMatch(code, /grant [^;]*to (anon|authenticated|public)/i);
  assert.doesNotMatch(code, /NOTIFICATION_WORKER_PUSH/);
});

test('the SQL runner registers the suite and the two races; no earlier migration changes', () => {
  const runner = read('scripts/exam-sql-local.cjs');
  assert.match(runner, /'lock-set-content','time-limits-fanout',(?:'enrollment-reports',)?(?:'worker-retention',)?(?:'support-push-email',)?(?:'single-fixes',)?(?:'demo-polish',)?'live-class'/);
  assert.match(runner, /'time-limits-concurrency','fanout-proof'(?:,'enrollment-reports-concurrency')?(?:,'notification-bell-proof')?(?:,'worker-retention-concurrency')?(?:,'support-proof')?(?:,'single-fixes-proof')?\]/);
  for (const f of ['supabase/tests/time-limits-fanout.sql', 'scripts/time-limits-concurrency.cjs', 'scripts/fanout-proof.cjs']) assert.ok(fs.existsSync(f), f);
  const pinned = new Map(read('scripts/migrations.sha256').split('\n').filter(l => /^[0-9a-f]{64}  /.test(l)).map(l => l.split(/\s+/).reverse()));
  assert.equal(pinned.get('20261218120000_run_locks.sql'), '5e7e4b377ad02068da176d1fcce337d0deff9ca08b9d97fcdec9c340026b5a80');
  assert.equal(pinned.get('20261219120000_content_locks.sql'), '75bc20a69c1b8a2f319428dd9b82340e188c1971e0de63481094357e1c2a7699');
  assert.equal([...pinned.keys()].sort().at(-1) >= NAME, true);
});

// ---- the one "busy, try again" answer ----
const busy = load('shared/database-busy.ts');
const lang = load('shared/language.ts');
const server = load('server/busy.ts', { '@/shared/database-busy': busy, '@/shared/language': lang, 'node:async_hooks': require('node:async_hooks') });
const pgError = (code, status = 500) => new Response(JSON.stringify({ code, message: 'canceling statement due to lock timeout' }), { status, headers: { 'Content-Type': 'application/json' } });
const call = (handler, headers = {}) => handler(new Request('https://school.example/api/x', { method: 'POST', headers }));

test('55P03 is recognised only as the exact code in a JSON error body', () => {
  assert.equal(busy.lockTimeoutSqlState, '55P03');
  assert.equal(busy.isLockTimeoutBody({ code: '55P03' }), true);
  for (const body of [{ code: '42501' }, { code: '55P04' }, { message: '55P03' }, null, undefined, 'x', 55, []]) assert.equal(busy.isLockTimeoutBody(body), false);
});

test('a lock timeout from the database becomes 503 with Retry-After and the English words; no SQL, table or id in the body', async () => {
  const fetchLocked = server.busyFetch(async () => pgError('55P03'));
  const answer = await call(server.withBusyAnswer(async () => { await fetchLocked('https://db.example/rest/v1/rpc/group_command'); return new Response('{"error":"Could not save"}', { status: 500 }); }));
  assert.equal(answer.status, 503); assert.equal(answer.headers.get('Retry-After'), '3'); assert.equal(answer.headers.get('Cache-Control'), 'no-store');
  const body = await answer.json();
  assert.deepEqual(body, { kind: 'busy', error: busy.busyText.en, retryAfterSeconds: 3 });
  assert.doesNotMatch(JSON.stringify(body), /group_command|lock timeout|55P03|rest\/v1/);
});

test('the Arabic cookie gets the Arabic words; any other value is English', async () => {
  const handler = server.withBusyAnswer(async () => { await server.busyFetch(async () => pgError('55P03'))('https://db.example/x'); return new Response('{}', { status: 409 }); });
  assert.equal((await (await call(handler, { cookie: 'a=1; edulabs_lms_language=ar; b=2' })).json()).error, busy.busyText.ar);
  assert.equal((await (await call(handler, { cookie: 'edulabs_lms_language=fr' })).json()).error, busy.busyText.en);
  assert.equal((await (await call(handler)).json()).error, busy.busyText.en);
  assert.notEqual(busy.busyText.ar, busy.busyText.en); assert.match(busy.busyText.ar, /[؀-ۿ]/);
});

test('a thrown error after a lock timeout is also answered busy; a thrown error without one is still thrown', async () => {
  const locked = server.withBusyAnswer(async () => { await server.busyFetch(async () => pgError('55P03', 503))('https://db.example/x'); throw new Error('route failed'); });
  assert.equal((await call(locked)).status, 503);
  await assert.rejects(() => call(server.withBusyAnswer(async () => { throw new Error('route failed'); })), /route failed/);
});

test('everything else is left alone: other database errors, successes, 401 and 403 after a timeout, calls outside a handler', async () => {
  const other = server.withBusyAnswer(async () => { await server.busyFetch(async () => pgError('23505', 409))('https://db.example/x'); return new Response('{"error":"Already there"}', { status: 409 }); });
  assert.equal((await call(other)).status, 409);
  const fine = server.withBusyAnswer(async () => { await server.busyFetch(async () => pgError('55P03'))('https://db.example/x'); return new Response('{"ok":true}', { status: 200 }); });
  assert.equal((await call(fine)).status, 200, 'a handler that recovered keeps its success');
  for (const status of [401, 403]) {
    const refused = server.withBusyAnswer(async () => { await server.busyFetch(async () => pgError('55P03'))('https://db.example/x'); return new Response('{}', { status }); });
    assert.equal((await call(refused)).status, status, 'authorization answers are never rewritten');
  }
  const outside = await server.busyFetch(async () => pgError('55P03'))('https://db.example/x'); // no handler scope: no marker, the answer is untouched
  assert.equal(outside.status, 500);
  assert.equal((await call(server.withBusyAnswer(async () => new Response('{"error":"not found"}', { status: 404 })))).status, 404);
});

test('markers never leak between two requests running at the same time', async () => {
  let release; const gate = new Promise(r => { release = r; });
  const slow = server.withBusyAnswer(async () => { await gate; return new Response('{"error":"nope"}', { status: 500 }); });
  const locked = server.withBusyAnswer(async () => { await server.busyFetch(async () => pgError('55P03'))('https://db.example/x'); release(); return new Response('{}', { status: 500 }); });
  const [a, b] = await Promise.all([call(slow), call(locked)]);
  assert.equal(b.status, 503); assert.equal(a.status, 500, 'the other request keeps its own answer');
});

test('withServerTiming includes the busy answer, so every timed route has it; the clients of the server all use busyFetch', () => {
  assert.match(read('server/http/server-timing.ts'), /withBusyAnswer\(plain\)/);
  const supabase = read('server/integrations/supabase.ts');
  assert.equal((supabase.match(/busyFetch\(/g) || []).length, 2, 'both the Firebase and the cookie client');
  const users = [];
  const walk = d => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = d + '/' + e.name; if (e.isDirectory()) walk(p); else if (/\.tsx?$/.test(e.name) && /import \{[^}]*\bcreate(Server)?Client\b[^}]*\} from '@supabase\/(supabase-js|ssr)'/.test(read(p))) users.push(p); } };
  walk('server');
  const anonymous = ['server/integrations/public-catalog.ts']; // anon catalog reads: no lock function
  for (const f of users) if (!anonymous.includes(f)) assert.match(read(f), /busyFetch\(/, f + ' builds a client without the busy marker');
  assert.ok(users.length >= 6);
});

test('every API route that can reach the database client is wrapped by the timed wrappers (which carry the busy answer)', () => {
  const routes = [];
  const walk = d => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = d + '/' + e.name; if (e.isDirectory()) walk(p); else if (e.name === 'route.ts') routes.push(p); } };
  walk('app');
  assert.ok(routes.length > 90);
  const importsOf = f => [...read(f).matchAll(/from '(@\/server\/[^']+|\.\/[^']+|\.\.\/[^']+)'/g)].map(m => m[1]);
  const resolve = (from, spec) => {
    const base = spec.startsWith('@/') ? spec.slice(2) : require('node:path').posix.normalize(require('node:path').posix.join(require('node:path').posix.dirname(from), spec));
    return [base + '.ts', base + '/index.ts', base + '.tsx'].find(c => fs.existsSync(c));
  };
  const reaches = start => {
    const seen = new Set(), todo = [start];
    while (todo.length) {
      const f = todo.pop(); if (!f || seen.has(f)) continue; seen.add(f);
      const text = read(f);
      if (/@supabase\/supabase-js|@supabase\/ssr|integrations\/supabase'|firebaseUserClient/.test(text)) return f;
      for (const s of importsOf(f)) { const r = resolve(f, s); if (r) todo.push(r); }
    }
    return null;
  };
  // Reached only because they import validFirebaseOrigin (a pure origin check) from server/http/firebase/route.ts: they never open a Supabase client.
  const originCheckOnly = ['app/api/auth/firebase/password-reset/route.ts', 'app/api/personalization/route.ts'];
  const unwrapped = [];
  for (const r of routes) {
    const text = read(r);
    if (/@\/server\/http\/timed'/.test(text) || originCheckOnly.includes(r)) continue;
    const via = reaches(r);
    if (via) unwrapped.push(r + ' reaches ' + via);
  }
  assert.deepEqual(unwrapped, [], 'a route reaches the Supabase client without the timed (busy) wrapper');
});

// ---- the worker: every call is bounded ----
test('the worker bounds every database call; a call that never answers is abandoned', async () => {
  const worker = require('./notification-dispatch.cjs');
  assert.equal(worker.callLimitMs, 15000);
  const stalled = (input, init) => new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(init.signal.reason)));
  const started = Date.now();
  await assert.rejects(() => worker.boundedFetch(60, stalled)('https://db.example/rest/v1/rpc/notification_worker', {}), e => e.name === 'TimeoutError');
  assert.ok(Date.now() - started < 2000);
  const own = new AbortController(); setTimeout(() => own.abort(), 20); // a caller's own signal still works next to the bound
  await assert.rejects(() => worker.boundedFetch(5000, stalled)('https://db.example/x', { signal: own.signal }), e => e.name === 'AbortError');
});

test('the worker still sweeps and claims in the same order; the drain happens inside the notification_worker call (no new call in the loop)', async () => {
  const { dispatch } = require('./notification-dispatch.cjs'); const calls = [];
  const client = { rpc: async (name, args) => { calls.push([name, args.p_action]); return { data: args.p_action === 'claim' ? [] : {}, error: null }; } };
  await dispatch(client, null, true); await dispatch(client, {}, false);
  assert.deepEqual(calls, [['notification_worker', 'sweep'], ['notification_worker', 'claim']]);
  assert.match(code, /perform private\.notification_fanout_drain\(\)/);
  assert.match(code, /perform private\.notification_release_pushes\(\)/);
});
