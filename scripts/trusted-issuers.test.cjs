// Draft migration 20261230130000 (trusted sign-in issuers as a per-environment setting; FIX_LIST A0-11 and A1-03). The SQL is proved in supabase/tests/trusted-issuers.sql
// (360 claim combinations against migration 12, the switches, the privileges). This file checks the migration's shape, that migration 12 and every other migration
// are untouched, and that the app side takes its Firebase project from the environment, not from a literal.
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), crypto = require('node:crypto'), path = require('node:path');
const read = f => fs.readFileSync(f, 'utf8');
const NAME = '20261230130000_trusted_issuers.sql';
const sql = read('supabase/migrations/' + NAME);
const code = s => s.replace(/--.*$/gm, '');
const c = code(sql);
const SB = 'https://gmvouqgjbtbkbhrdruzu.supabase.co/auth/v1', FB = 'https://securetoken.google.com/diagonproduction';

test('migration: LF only, pinned as text, one transaction, in the registry with its sha256, after every earlier file', () => {
  assert.ok(!sql.includes('\r')); assert.match(read('.gitattributes'), /20261230130000_trusted_issuers\.sql -text/);
  assert.match(sql, /\nbegin;\n/); assert.match(sql, /\ncommit;\n$/);
  const sha = crypto.createHash('sha256').update(sql).digest('hex');
  assert.ok(read('scripts/migrations.sha256').split('\n').includes(`${sha}  ${NAME}`), 'one line in scripts/migrations.sha256 pins this file');
  const files = fs.readdirSync('supabase/migrations').filter(f => f.endsWith('.sql')).sort();
  assert.ok(files.includes(NAME), 'this migration stays registered; later migrations (20261231120000 on) follow it, so it is no longer pinned as the last');
  assert.ok(files.indexOf(NAME) === files.indexOf('20261230120000_teacher_pages_speed.sql') + 1, 'it keeps its place after the earlier files');
});
test('migration: what it creates and replaces, and nothing else', () => {
  assert.deepEqual([...c.matchAll(/create (?:or replace )?function ([a-z_.]+)\(/gi)].map(m => m[1]),
    ['private.trusted_issuers_guard', 'private.is_trusted_identity_token', 'private.create_profile', 'private.disable_native_identity', 'private.onboard_firebase_profile', 'private.revoke_my_firebase_identity']);
  assert.deepEqual([...c.matchAll(/create table ([a-z_.]+)/gi)].map(m => m[1]), ['private.trusted_issuers']);
  assert.doesNotMatch(c, /\b(drop\s|alter\s+table\s+(?!private\.trusted_issuers)|create\s+policy|create\s+index)/i);
  assert.doesNotMatch(c, /auth\.uid\(\)/, 'callers are resolved by current_app_user_id() (a Firebase subject is not a UUID)');
  assert.match(c, /notify pgrst,'reload schema';/);
});
test('the issuers live in the seed rows only: the functions hold no literal, and the seed is what migration 12 trusted', () => {
  const seed = c.slice(c.indexOf('insert into private.trusted_issuers'), c.indexOf('create function private.trusted_issuers_guard'));
  assert.ok(seed.length > 100 && seed.length < 900, 'the seed is the two rows only');
  assert.ok(seed.includes(`'${FB}','firebase','diagonproduction',true,true`)); assert.ok(seed.includes(`'${SB}','supabase','authenticated',false,true`));
  const rest = c.replace(seed, '');
  for (const lit of ['diagonproduction', 'gmvouqgjbtbkbhrdruzu']) assert.ok(!rest.includes(lit), `no ${lit} outside the seed rows`);
  const old = read('supabase/migrations/20261010123515_firebase_identity_resolution.sql');
  assert.ok(old.includes(SB) && old.includes(FB), 'migration 12 is the source of the two seeded issuers');
});
test('the table: private, row level security on, no API role has any privilege, shapes are checked, the last Firebase issuer cannot go', () => {
  assert.match(c, /alter table private\.trusted_issuers enable row level security;/);
  assert.match(c, /revoke all on private\.trusted_issuers from public,anon,authenticated,service_role;/);
  assert.doesNotMatch(c, /grant [a-z, ]+ on (table )?private\.trusted_issuers/i);
  assert.match(c, /check \(provider<>'firebase' or \(issuer='https:\/\/securetoken\.google\.com\/'\|\|audience and require_verified_email\)\)/);
  assert.match(c, /check \(provider<>'supabase' or \(issuer ~ '\/auth\/v1\$' and audience='authenticated'\)\)/);
  assert.match(c, /create constraint trigger trusted_issuers_guard after update or delete on private\.trusted_issuers deferrable initially deferred/);
  assert.match(c, /revoke all on function private\.trusted_issuers_guard\(\) from public,anon,authenticated;/);
});
test('the functions: the trust function reads the table and is callable by signed-in users only; onboarding keeps lock_timeout; no identity without an active Supabase issuer', () => {
  assert.match(c, /create or replace function private\.is_trusted_identity_token\(\) returns boolean\s+language sql stable security definer set search_path=''/);
  assert.match(c, /revoke all on function private\.is_trusted_identity_token\(\) from public,anon;\s+grant execute on function private\.is_trusted_identity_token\(\) to authenticated;/);
  assert.match(c, /require_verified_email or auth\.jwt\(\)->>'email_verified'='true'/);
  assert.match(c, /create or replace function private\.onboard_firebase_profile\(\) returns uuid\s+language plpgsql security definer set search_path='' set lock_timeout='3s'/);
  assert.equal((c.match(/t\.provider='firebase' and t\.active and t\.issuer=/g) || []).length, 2, 'onboard and revoke both require an active Firebase row');
  assert.match(c, /select new\.id,'supabase',t\.issuer,new\.id::text,now\(\) from private\.trusted_issuers t where t\.provider='supabase' and t\.active/);
  assert.doesNotMatch(c, /create or replace function private\.current_app_user_id/, 'current_app_user_id() is not touched');
});
test('earlier migrations are not edited here and the suite is registered', () => {
  const runner = read('scripts/exam-sql-local.cjs');
  assert.match(runner, /'trusted-issuers'/); assert.ok(fs.existsSync('supabase/tests/trusted-issuers.sql'));
  const files = fs.readdirSync('supabase/migrations').filter(f => f.endsWith('.sql') && f !== NAME);
  const holding = files.filter(f => read(path.join('supabase/migrations', f)).includes('gmvouqgjbtbkbhrdruzu') || read(path.join('supabase/migrations', f)).includes('diagonproduction'));
  assert.deepEqual(holding, ['20261010123515_firebase_identity_resolution.sql'], 'the literals stay only in the migration that wrote them (the registry pins its bytes)');
});
test('the app takes its Firebase project from the environment, never from a literal', () => {
  const app = read('server/services/firebase-auth.ts');
  assert.match(app, /iss !== `https:\/\/securetoken\.google\.com\/\$\{project\}`/);
  assert.doesNotMatch(app, /diagonproduction/);
});
