// Track 13 (FIX_LIST group 13, demo polish: A8-10, A8-11, A8-12): static checks. No git, no network, no database, no bash; paths are relative to the repository root.
// Behaviour against PostgreSQL is in supabase/tests/demo-polish.sql (SQL runner).
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs');
const read = f => fs.readFileSync(f, 'utf8').replace(/\r\n/g, '\n');
const FILE = 'supabase/migrations/20261225120000_demo_polish.sql';
const migration = read(FILE), code = migration.replace(/--.*$/gm, '');

test('migration: one transaction, LF, no cascade, nothing dropped, API roles only through the two Refresh grants', () => {
  assert.match(code, /^\s*begin;/); assert.match(code, /commit;\s*$/); assert.ok(!fs.readFileSync(FILE, 'utf8').includes('\r'), 'LF only');
  assert.doesNotMatch(code, /\bcascade\b/i); assert.doesNotMatch(code, /\bdrop\b/i);
  const replaced = [...code.matchAll(/create or replace function private\.(\w+)\(/gi)].map(m => m[1]).sort();
  assert.deepEqual(replaced, ['demo_fill_core', 'demo_homework_try', 'platform_demo_status']);
  assert.deepEqual([...code.matchAll(/^grant execute on function ([\w.()]+) to (\w+);/gim)].map(m => m[1] + ' ' + m[2]), ['private.platform_demo_refresh(uuid) authenticated', 'public.platform_demo_refresh(uuid) authenticated']);
  assert.doesNotMatch(code, /grant\s[^;]*\bto\s+(anon|public|service_role)\b/i);
});
test('migration: demo_fill_core keeps the 3s lock_timeout of track E; seed version 12 everywhere in it', () => {
  assert.match(code, /alter function private\.demo_fill_core\(uuid,uuid\) set lock_timeout = '3s';/);
  assert.deepEqual([...code.matchAll(/seed_version=(\d+)/g)].map(m => m[1]), ['12']);
  assert.deepEqual([...code.matchAll(/'seedVersion',(\d+)/g)].map(m => m[1]), ['12', '12']);
  assert.equal((code.match(/'latestSeedVersion',12\)/g) || []).length, 2);
  assert.match(code, /'filledDaysAgo'/);
});
test('A8-10, A8-11: no notice for the owner or a Group id, no ready photo row, and Student 14\'s move is still in the seed', () => {
  assert.doesNotMatch(code, /v_owner,\(array\['account_approved'/); assert.doesNotMatch(code, /case k when 1 then p_org when 2 then les_pub when 3 then g1/);
  assert.match(code, /values\(ev,studs_\[1\]/, 'the notices go to Demo Student 1');
  assert.doesNotMatch(code, /'ready'/, 'no upload row is created ready');
  assert.match(migration, /Seed version 11 \(student move\): Demo Student 14 moved/); assert.match(code, /update public\.group_memberships set ends_at=st where id=mid;/);
});
test('A8-12: Refresh is Clear then Fill in the one function, for platform administrators only', () => {
  const fn = /create function private\.platform_demo_refresh[\s\S]*?end \$\$;/.exec(code)[0];
  assert.match(fn, /is_platform_admin\(\)/); assert.match(fn, /demo_clear_core\(p_org,u\);\s*filled := private\.demo_fill_core\(p_org,u\)/);
  assert.match(fn, /security definer set search_path=''/);
  assert.match(code, /create function public\.platform_demo_refresh\(p_org uuid\) returns jsonb language sql security invoker set search_path=''/);
});
test('registrations: the suite, the migration registry, .gitattributes, the contract and DEMO_DATA.md', () => {
  const runner = read('scripts/exam-sql-local.cjs');
  assert.match(runner, /'single-fixes','demo-polish','live-class'\];/);
  assert.ok(fs.existsSync('supabase/tests/demo-polish.sql'));
  assert.equal(read('scripts/migrations.sha256').split('\n').filter(l => l.endsWith('  20261225120000_demo_polish.sql')).length, 1, 'exactly one registry line');
  assert.match(read('.gitattributes'), /^supabase\/migrations\/20261225120000_demo_polish\.sql -text$/m);
  assert.match(read('shared/contracts/platform-demo.ts'), /latestDemoSeedVersion = 12;/);
  assert.match(read('docs/ai/DEMO_DATA.md'), /^\| Demo polish \| `demo_polish` \| 12 \| /m);
});
test('the admin screen has Refresh with its words in English and Arabic', () => {
  const keys = f => [...read(f).matchAll(/^\s*"(pa\.demo\.(?:refresh|refreshed|refresh_confirm|refresh_yes|filled_days_ago))":/gm)].map(m => m[1]).sort();
  assert.deepEqual(keys('frontend/locales/en.ts'), ['pa.demo.filled_days_ago', 'pa.demo.refresh', 'pa.demo.refresh_confirm', 'pa.demo.refresh_yes', 'pa.demo.refreshed']);
  assert.deepEqual(keys('frontend/locales/ar.ts'), keys('frontend/locales/en.ts'));
  assert.match(read('frontend/features/platform-admin/demo-section.tsx'), /run\(confirm\)/);
});
