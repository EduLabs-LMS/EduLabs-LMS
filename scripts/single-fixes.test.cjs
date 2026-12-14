// Track 12 (FIX_LIST group 12, "other single fixes"): static checks. No git, no network, no database, no bash; paths are relative to the repository root.
// Behaviour against PostgreSQL is in supabase/tests/single-fixes.sql and scripts/single-fixes-proof.cjs (SQL runner).
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs');
const read = f => fs.readFileSync(f, 'utf8').replace(/\r\n/g, '\n');

test('A0-12: the SQL runner starts every session in UTC and checks it', () => {
  const runner = read('scripts/exam-sql-local.cjs');
  assert.match(runner, /options:'-c timezone=UTC'/, 'every client asks for UTC');
  assert.equal((runner.match(/show timezone/g) || []).length, 2, 'the template build and every job check the zone');
  assert.match(read('docs/ai/TESTING.md'), /timezone=UTC/);
});
