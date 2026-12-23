// The notification clean-up (docs/ai/NOTIFICATION-CLEANUP.md). The age rules run in PostgreSQL: supabase/tests/notification-cleanup.sql.
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), crypto = require('node:crypto');
const read = f => fs.readFileSync(f, 'utf8');
const NAME = '20261231150000_notification_cleanup.sql', sql = read(`supabase/migrations/${NAME}`);

test('migration: a draft, LF, pinned, one transaction; only the two ages decide which notice goes', () => {
  assert.ok(!sql.includes('\r')); assert.match(read('.gitattributes'), /20261231150000_notification_cleanup\.sql -text/);
  assert.match(sql, /^-- DRAFT/); assert.match(sql, /\nbegin;\n/); assert.match(sql, /\ncommit;\n$/);
  assert.ok(read('scripts/migrations.sha256').split('\n').includes(`${crypto.createHash('sha256').update(sql).digest('hex')}  ${NAME}`));
  const code = sql.replace(/--.*$/gm, '');
  assert.doesNotMatch(code, /revoked_at|closed_at/, 'no notice goes early');
  assert.doesNotMatch(code, /\bloop\b/, 'one batch a call, so one short transaction');
  assert.match(code, /alter function private\.worker_retention\(boolean\) set lock_timeout = '3s';/);
});

test('the worker logs the dry-run count of a pass', async () => {
  const { tick, freshState } = require('./notification-dispatch.cjs');
  assert.equal(typeof tick, 'function'); assert.equal(typeof freshState, 'function');
  assert.match(read('scripts/notification-dispatch.cjs'), /\.\.\.\(r\.due&&\{due:r\.due\}\)/);
});
