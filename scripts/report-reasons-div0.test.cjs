// Reports never divide by zero (claude/fix-report-reasons-div0): draft migration 20261215120000 statically. Fast, no git, no database.
// Behaviour against PostgreSQL is in supabase/tests/report-reasons-div0.sql (it fails before the migration on PostgreSQL 18).
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs');
const read = f => fs.readFileSync(f, 'utf8').replace(/\r\n/g, '\n');
const NAME = '20261215120000_report_reasons_div0.sql';
const sql = read('supabase/migrations/' + NAME), code = sql.replace(/--.*$/gm, '');
const fn = (src, start) => { const i = src.indexOf(start); assert.ok(i >= 0, start); return src.slice(i, src.indexOf('\n$$;', i) + 4); };
const HEAD = 'create or replace function private.report_reasons(';

test('migration: LF, pinned as text, registered once, one transaction, a draft, only report_reasons', () => {
  assert.ok(!sql.includes('\r'));
  assert.match(read('.gitattributes'), /^supabase\/migrations\/20261215120000_report_reasons_div0\.sql -text$/m);
  assert.equal((read('scripts/migrations.sha256').match(/^[0-9a-f]{64}  20261215120000_report_reasons_div0\.sql$/gm) || []).length, 1);
  assert.equal((code.match(/^begin;$/gm) || []).length, 1); assert.equal((code.match(/^commit;$/gm) || []).length, 1);
  assert.match(sql, /DRAFT: not applied anywhere/);
  assert.deepEqual([...code.matchAll(/create or replace function ([a-z_.]+)\(/g)].map(m => m[1]), ['private.report_reasons']);
  assert.doesNotMatch(code, /grant |revoke |create table|alter table|drop /i, 'privileges and tables unchanged');
});

test('migration: the 20261118120000 body byte for byte, the divisor nullif(ex_max,0) the only change', () => {
  const before = fn(read('supabase/migrations/20261118120000_reports_last_4_weeks.sql'), HEAD), after = fn(sql, HEAD);
  assert.equal(after.split('/nullif(ex_max,0))').join('/ex_max)'), before);
  assert.equal((after.match(/nullif\(ex_max,0\)/g) || []).length, 1);
  assert.match(after, /where ex_max>0 and ex_score\*2<ex_max/, 'the guard stays: same results');
});

test('the latest report_reasons in the migrations divides by no bare column', () => {
  const files = fs.readdirSync('supabase/migrations').filter(f => f.endsWith('.sql')).sort();
  const latest = files.filter(f => read('supabase/migrations/' + f).includes(HEAD)).at(-1);
  const body = fn(read('supabase/migrations/' + latest), HEAD);
  assert.doesNotMatch(body, /\/\s*[a-z_]+\s*\)/, latest + ': a division by a bare column folds to "division by zero" on PostgreSQL 18');
});
