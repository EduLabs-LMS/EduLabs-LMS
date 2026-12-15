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

const migration = read('supabase/migrations/20261224120000_single_fixes.sql'), code = migration.replace(/--.*$/gm, '');
test('migration: one transaction, LF, no cascade, no grant to anon, lock_timeout set again on every replaced function that had it', () => {
  assert.match(code, /^\s*begin;/); assert.match(code, /commit;\s*$/); assert.ok(!migration.includes('\r'), 'LF only');
  assert.doesNotMatch(code, /\bcascade\b/i); assert.doesNotMatch(code, /grant\s[^;]*\bto\s+(anon|public|service_role)\b/i);
  assert.doesNotMatch(code, /drop\s+(table|function)\b/i, 'nothing is dropped except one constraint');
  const replaced = [...code.matchAll(/create or replace function private\.(\w+)\(/gi)].map(m => m[1]).sort();
  assert.deepEqual(replaced, ['caller_visible_homework', 'edit_learning_content', 'exam_lifecycle', 'exam_save', 'exam_work', 'group_slot_time', 'homework_enrolled', 'homework_work', 'is_enrolled', 'materialize_group', 'platform_provision_teacher', 'protect_last_owner']);
  const alters = [...code.matchAll(/alter function private\.(\w+)\([^)]*\) set lock_timeout = '3s';/gi)].map(m => m[1]).sort();
  assert.deepEqual(alters, ['edit_learning_content', 'exam_lifecycle', 'exam_save', 'exam_work', 'homework_work', 'materialize_group', 'platform_provision_teacher', 'protect_last_owner']);
  assert.match(code, /revoke all on function private\.group_slot_time\(date,time,text\) from public, anon, authenticated;/);
});
test('registrations: the suite, the race, the migration registry and .gitattributes', () => {
  const runner = read('scripts/exam-sql-local.cjs');
  assert.match(runner, /'support-push-email','single-fixes','demo-polish','live-class'\];/); assert.match(runner, /'support-proof','single-fixes-proof'\];/);
  assert.ok(fs.existsSync('supabase/tests/single-fixes.sql') && fs.existsSync('scripts/single-fixes-proof.cjs'));
  assert.equal(read('scripts/migrations.sha256').split('\n').filter(l => l.endsWith('  20261224120000_single_fixes.sql')).length, 1, 'exactly one registry line');
  assert.match(read('.gitattributes'), /^supabase\/migrations\/20261224120000_single_fixes\.sql -text$/m);
});
test('A5-06, A8-09: the report help has the same keys in English and Arabic, and the UI words for the new refusals exist', () => {
  const keys = f => [...read(f).matchAll(/^\s*"((?:rp\.help|pa\.err\.expired_exists|ex\.fail\.too_long)[\w.]*)":/gm)].map(m => m[1]).sort();
  assert.deepEqual(keys('frontend/locales/en.ts'), keys('frontend/locales/ar.ts'));
  assert.equal(keys('frontend/locales/en.ts').length, 10);
  for (const k of ['rp.help.title', 'rp.help.attention']) assert.match(read('docs/ai/REPORTS_HELP.md'), new RegExp('`' + k + '`'));
});
test('A2a-10: the lessons contract no longer asks for a chapter type or number', () => {
  const contract = read('shared/contracts/lessons.ts');
  assert.doesNotMatch(contract, /!value\.data\.group_type\|\|!value\.data\.chapter_number/);
  assert.match(contract, /value\.data\.group_type!==undefined\|\|value\.data\.chapter_number!==undefined/);
});
