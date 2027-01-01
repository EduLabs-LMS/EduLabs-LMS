// Only called by the localhost disposable database harness. No development access.
// The database rate limiter with real sessions and real time (20261231200000): callers at the same moment never pass the limit, a window ends on time, the server's limiter passes
// the same cases as the one in memory, a new limiter (a restart, a second container) keeps the count, and what one take costs.
const assert = require('node:assert/strict'), { createHash, randomUUID } = require('node:crypto'), fs = require('fs'), vm = require('vm'), ts = require('typescript');
const limiterCases = require('./lib/limiter-cases.cjs');
function load(file, deps = {}) {
  const m = { exports: {} };
  vm.runInNewContext(ts.transpileModule(fs.readFileSync(file, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText,
    { module: m, exports: m.exports, Buffer, process: { env: {} }, setTimeout, clearTimeout, require: n => n === 'server-only' ? {} : ['zod', 'node:crypto', 'node:net'].includes(n) ? require(n) : n in deps ? deps[n] : (() => { throw Error('Unexpected import ' + n); })() });
  return m.exports;
}
const wait = ms => new Promise(r => setTimeout(r, ms));
module.exports = async function (makeClient, admin) {
  const clients = await Promise.all(Array.from({ length: 8 }, makeClient)), [c, d] = clients;
  try {
    for (const x of clients) await x.query('set role edulabs_limiter'); // as PostgREST does for the server's token
    const key = s => createHash('sha256').update(randomUUID() + s).digest('hex');
    const take = (x, k, limit, ms = 60000) => x.query('select public.rate_limit_take($1,$2,$3) v', [k, limit, ms]).then(r => r.rows[0].v);

    // 1. Two sessions, one token left: the second waits for the first, then is refused; if the first is undone, the second gets it.
    for (const [end, expected] of [['commit', false], ['rollback', true]]) {
      const k = key('two'); assert.equal(await take(c, k, 2), 0);
      await c.query('begin'); assert.equal(await take(c, k, 2), 0);
      let settled = false; const second = take(d, k, 2).then(v => { settled = true; return v; });
      await wait(100); assert.equal(settled, false, 'the second session waits for the first');
      await c.query(end); assert.equal((await second) === 0, expected, end);
    }
    for (const fresh of [true, false]) { // a new key, then a finished window: the two cases where a row starts a window
      const k = key('race'); if (!fresh) { await take(c, k, 50); await admin.query("update private.rate_limit_buckets set taken=50,expires_at=now()-interval '1 second' where key=decode($1,'hex')", [k]); }
      const got = (await Promise.all(clients.map(async x => { let n = 0; for (let i = 0; i < 25; i++) if (await take(x, k, 50) === 0) n++; return n; }))).reduce((a, b) => a + b);
      assert.equal(got, 50, '200 tries from 8 sessions, a limit of 50'); 
    }
    console.log('PASS rate limits: two sessions on one key never pass the limit (the last token, a new key, a finished window; 200 tries from 8 sessions get exactly 50)');

    // 2. Real time.
    const k = key('time'), started = Date.now(); assert.equal(await take(c, k, 1, 1000), 0); assert.equal(await take(c, k, 1, 1000), 1);
    await wait(Math.max(0, started + 700 - Date.now())); assert.equal(await take(c, k, 1, 1000), 1, 'not early');
    await wait(Math.max(0, started + 1060 - Date.now())); assert.equal(await take(c, k, 1, 1000), 0, 'and not late');
    console.log('PASS rate limits: a window of one second is still closed after 0.7 s and open again after 1.06 s');

    // 3. The server's limiter on the database.
    const memory = load('server/services/password-reset-limiter.ts');
    const { createDatabaseLimiter } = load('server/services/rate-limit.ts', { '@/server/busy': { busyFetch: () => fetch }, '@supabase/supabase-js': {}, '@/server/integrations/firebase-admin': {}, '@/server/services/password-reset-limiter': memory, '@/shared/auth-config': {}, '@/shared/supabase-config': {} });
    const { requestPasswordReset } = load('server/services/password-reset.ts', { '@/shared/password-reset': load('shared/password-reset.ts'), '@/server/services/password-reset-email': {}, '@/server/services/invitation-delivery': {} });
    const call = async (name, args) => (await c.query(`select public.${name}(${Object.keys(args).map((a, i) => `${a} => $${i + 1}`).join(',')}) v`, Object.values(args))).rows[0].v;
    const make = rules => createDatabaseLimiter(rules, call, () => assert.fail('the database answered, nothing may fall back'));
    await limiterCases({ make, reset: requestPasswordReset, resetRules: memory.passwordResetRules, run: randomUUID(),
      advance: ms => admin.query("update private.rate_limit_buckets set expires_at=expires_at-$1*interval '1 millisecond'", [ms]) });
    console.log('PASS rate limits: the database limiter passes the same cases as the one in memory (window, retry time, give back, 3 and 20 in 15 minutes, 10 a day)');
    const person = randomUUID(), rules = { a: { limit: 2, windowMs: 60000 } };
    assert.equal((await make(rules).take('a', person)).allowed, true); assert.equal((await make(rules).take('a', person)).allowed, true); assert.equal((await make(rules).take('a', person)).allowed, false);
    console.log('PASS rate limits: a new limiter, as after a restart or in a second container, keeps the count');
    const stored = (await admin.query("select count(*)::int n,bool_and(octet_length(key)=32) hashed from private.rate_limit_buckets")).rows[0]; assert.ok(stored.n > 20 && stored.hashed);

    // 4. Cost, each take its own transaction: new keys, and one key over and over.
    await admin.query("insert into private.rate_limit_buckets(key,taken,expires_at) select sha256(convert_to('bulk-'||n,'utf8')),1,now()+interval '1 day' from generate_series(1,100000) n");
    const measure = async next => { const times = []; for (let i = 0; i < 400; i++) { const id = next(i), t = performance.now(); await take(c, id, 100000); times.push(performance.now() - t); } times.sort((a, b) => a - b); return { median: times[200], p95: times[380] }; };
    const same = key('same'), ids = Array.from({ length: 400 }, (_, i) => key('new' + i)), fresh = await measure(i => ids[i]), repeat = await measure(() => same);
    console.log(`BENCH rate limits at 100,000 buckets: a new key ${fresh.median.toFixed(2)} ms (95%: ${fresh.p95.toFixed(2)}), the same key ${repeat.median.toFixed(2)} ms (95%: ${repeat.p95.toFixed(2)})`);
    assert.ok(fresh.median < 5 && repeat.median < 5, 'one take costs under 5 ms');
  } finally { await Promise.all(clients.map(x => x.end())); }
};
