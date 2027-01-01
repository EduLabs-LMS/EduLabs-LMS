// What a rate limiter must do, whichever one it is. scripts/rate-limit.test.cjs runs these on the limiter in the server's memory, scripts/rate-limits-concurrency.cjs
// on the database one: the same assertions as the limiter tests in password-reset.test.cjs, with time moved by `advance`.
const assert = require('node:assert/strict');
/** @param make (rules) => limiter   @param advance async (ms) => moves that limiter's time   @param reset requestPasswordReset   @param resetRules passwordResetRules */
module.exports = async function limiterCases({ make, advance, reset, resetRules, run = '' }) {
  const k = s => run + s;
  const lim = make({ a: { limit: 2, windowMs: 10_000 }, b: { limit: 2, windowMs: 10_000 } });
  assert.equal((await lim.take('a', k('k1'))).allowed, true); assert.equal((await lim.take('a', k('k1'))).allowed, true);
  const refused = await lim.take('a', k('k1')); assert.equal(refused.allowed, false); assert.equal(refused.retryAfterSeconds, 10);
  await advance(4_000); assert.equal((await lim.take('a', k('k1'))).retryAfterSeconds, 6, 'a refusal does not make the wait longer');
  assert.equal((await lim.take('a', k('k2'))).allowed, true, 'another key is separate'); assert.equal((await lim.take('b', k('k1'))).allowed, true, 'the same key in another limit is separate');
  await advance(6_000); assert.equal((await lim.take('a', k('k1'))).allowed, true, 'a new window');
  await lim.take('a', k('k1')); assert.equal((await lim.take('a', k('k1'))).allowed, false, 'with the whole limit, not more');
  await lim.release('a', k('k1')); assert.equal((await lim.take('a', k('k1'))).allowed, true, 'one given back is one more'); assert.equal((await lim.take('a', k('k1'))).allowed, false);
  await lim.release('a', k('never')); await lim.release('a', k('never')); for (const expected of [true, true, false]) assert.equal((await lim.take('a', k('never'))).allowed, expected, 'giving back nothing adds nothing');
  await assert.rejects(async () => lim.take('missing', 'k'));

  // The password-reset request on top of it: 3 an address and 20 a client in 15 minutes, 10 an address a day, and a refused request uses up nobody's allowance.
  const limiter = make(resetRules), events = [];
  const ask = (email, address = '203.0.113.9') => reset({ email: run + email }, { address: address && run + address }, { origin: () => 'https://lms.example.test', admin: () => ({}), mailer: { configured: () => true }, limiter, defer() {}, log: e => events.push(e) });
  for (const expected of [202, 202, 202, 429]) assert.equal((await ask('a@example.test')).status, expected);
  for (let i = 0; i < 30; i++) assert.equal((await ask('a@example.test')).status, 429);
  for (let i = 0; i < 17; i++) assert.equal((await ask(`b${i}@example.test`)).status, 202, 'the 31 refusals left the client its other 17');
  const full = await ask('c@example.test'); assert.equal(full.status, 429); assert.ok(full.body.retryAfterSeconds > 800 && full.body.retryAfterSeconds <= 900);
  assert.equal((await ask('c@example.test', '203.0.113.10')).status, 202, 'and the full client did not use up that address');
  let sent = 0; for (let w = 0; w < 8; w++) { await advance(900_000); for (let i = 0; i < 4; i++) if ((await ask('victim@example.test')).status === 202) sent++; }
  assert.equal(sent, 10, 'ten a day');
};
