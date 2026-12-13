// The Helper (claude/helper-01): draft migration 20261213120000 (the first-run walkthrough's seen flag, demo seed 10) statically, the tour registry
// against the real sources and locales, the "?" button, the first-run walkthrough and the account button. Fast, static, no git. Behaviour against
// PostgreSQL is in supabase/tests/helper.sql; the tour in a browser is scripts/teacher-helper-browser.cjs (run by hand).
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('fs'), path = require('path');
const read = f => fs.readFileSync(f, 'utf8').replace(/\r\n/g, '\n');

const NAME = '20261213120000_helper.sql';
const sql = read('supabase/migrations/' + NAME), code = sql.replace(/--.*$/gm, '');
const body = (src, start) => { const i = src.indexOf(start); assert.ok(i >= 0, start); return src.slice(i, src.indexOf('end $$;', i) + 'end $$;'.length); };
const PREVIOUS = read('supabase/migrations/20261119120000_live_class.sql');

// ------------------------------------------------------------------ the migration
test('migration: LF only, pinned as text, registered once, one transaction, no auth.uid', () => {
  assert.ok(!sql.includes('\r'), 'the staging manager hashes the Git blob');
  assert.match(read('.gitattributes'), /^supabase\/migrations\/20261213120000_helper\.sql -text$/m);
  assert.equal((read('scripts/migrations.sha256').match(/^[0-9a-f]{64}  20261213120000_helper\.sql$/gm) || []).length, 1, 'one line in the migration registry');
  assert.match(code, /^\s*begin;/); assert.match(code, /commit;\s*$/);
  assert.equal((code.match(/^begin;$/gm) || []).length, 1); assert.equal((code.match(/^commit;$/gm) || []).length, 1);
  assert.doesNotMatch(code, /auth\.uid/);
});

test('migration: the table, RLS with one select policy for the caller\'s own row, select only for authenticated, nothing for anon', () => {
  const table = /create table if not exists public\.user_walkthroughs \(([\s\S]*?)\n\);/.exec(code);
  assert.ok(table, 'the table');
  const cols = table[1];
  assert.match(cols, /user_id uuid not null references public\.profiles\(id\) on delete cascade/);
  assert.match(cols, /walkthrough text not null check \(walkthrough in \('first_run'\)\)/);
  assert.match(cols, /outcome text not null check \(outcome in \('done','skipped'\)\)/);
  assert.match(cols, /updated_at timestamptz not null default now\(\)/);
  assert.match(cols, /primary key \(user_id, walkthrough\)/);
  assert.match(code, /alter table public\.user_walkthroughs enable row level security;/);
  assert.match(code, /revoke all on public\.user_walkthroughs from public,anon,authenticated;/);
  assert.match(code, /revoke insert,update,delete,truncate on public\.user_walkthroughs from anon,authenticated;/);
  assert.equal((code.match(/^grant [^;]*on public\.user_walkthroughs[^;]*;/gm) || []).join('\n'), 'grant select on public.user_walkthroughs to authenticated;', 'select is the only table grant');
  assert.equal((code.match(/create policy/g) || []).length, 1, 'one policy');
  assert.match(code, /create policy own_walkthrough on public\.user_walkthroughs for select to authenticated using\(user_id=\(select private\.current_app_user_id\(\)\)\);/);
  assert.doesNotMatch(code, /grant [^;]*to [^;]*anon/, 'nothing is granted to anon');
  assert.equal((code.match(/create table/g) || []).length, 1, 'no other table');
});

test('migration: walkthrough_set is the one write: definer, search_path empty, owner postgres, caller from current_app_user_id, null deletes; the wrapper is invoker and for authenticated only', () => {
  const fn = body(code, 'create or replace function private.walkthrough_set(p_walkthrough text,p_outcome text) returns jsonb');
  assert.match(fn, /language plpgsql security definer set search_path='' as \$\$/);
  assert.match(fn, /declare v_user uuid := private\.current_app_user_id\(\);/);
  assert.match(fn, /if v_user is null then raise exception 'Sign in required' using errcode='42501'; end if;/);
  assert.match(fn, /if p_outcome is null then\n\s*delete from public\.user_walkthroughs where user_id=v_user and walkthrough=p_walkthrough;/, 'null deletes the caller\'s row');
  assert.match(fn, /insert into public\.user_walkthroughs\(user_id,walkthrough,outcome,updated_at\) values\(v_user,p_walkthrough,p_outcome,clock_timestamp\(\)\)\n\s*on conflict \(user_id,walkthrough\) do update/);
  assert.equal((fn.match(/user_walkthroughs/g) || []).length, 3, 'the row type, one delete and one upsert');
  assert.equal((fn.match(/v_user/g) || []).length, 4, 'every write is keyed by the caller');
  assert.match(code, /alter function private\.walkthrough_set\(text,text\) owner to postgres;/);
  assert.match(code, /revoke all on function private\.walkthrough_set\(text,text\) from public,anon;\ngrant execute on function private\.walkthrough_set\(text,text\) to authenticated;/);
  assert.match(code, /create or replace function public\.walkthrough_set\(p_walkthrough text,p_outcome text\) returns jsonb\nlanguage sql security invoker set search_path='' as \$\$ select private\.walkthrough_set\(p_walkthrough,p_outcome\) \$\$;/);
  assert.match(code, /revoke all on function public\.walkthrough_set\(text,text\) from public,anon;\ngrant execute on function public\.walkthrough_set\(text,text\) to authenticated;/);
  const functions = [...code.matchAll(/create or replace function ([a-z_.]+)\(/g)].map(m => m[1]).sort();
  assert.deepEqual(functions, ['private.demo_fill_core', 'private.platform_demo_status', 'private.walkthrough_set', 'public.walkthrough_set'], 'no other function changes');
  const outside = code.replace(/\$\$[\s\S]*?\$\$/g, '$$$$');
  const grants = [...outside.matchAll(/^(grant|revoke) [^;]*;/gm)].map(m => m[0]);
  assert.equal(grants.length, 7, 'the table\'s three and the functions\' four: ' + grants.join(' | '));
});

test('migration: demo_fill_core is the 20261119120000 body byte for byte plus one statement, with the version 10', () => {
  const before = body(PREVIOUS, 'create or replace function private.demo_fill_core(');
  const after = body(sql, 'create or replace function private.demo_fill_core(');
  const block = " -- Seed version 10 (helper): the space's teacher sees the first-run walkthrough again on the next sign-in after a Fill.\n"
    + " delete from public.user_walkthroughs w using public.organization_memberships m\n"
    + "  where m.organization_id=p_org and m.role='owner' and m.status='active' and w.user_id=m.user_id and w.walkthrough='first_run';\n\n";
  assert.equal(after.split(block).length, 2, 'the statement is there once');
  assert.ok(after.includes(block + ' update private.demo_spaces set seed_version=10,filled_at=clock_timestamp() where organization_id=p_org;\n'), 'right before the version is stored');
  const back = after.replace(block, '').replace('seed_version=10,', 'seed_version=9,').split("jsonb_build_object('seedVersion',10,").join("jsonb_build_object('seedVersion',9,");
  assert.equal(back, before, 'removing the statement and putting the version back gives the 20261119120000 function exactly');
  assert.equal((after.match(/'seedVersion',10,/g) || []).length, 2, 'the audit row and the reply say 10');
  assert.doesNotMatch(after, /demo_track\(p_org,'helper'/, 'nothing is recorded in demo_seed_rows');
  assert.doesNotMatch(code, /demo_seed_rows_table_name_check/, 'the allowed-table list does not change');
  assert.doesNotMatch(code, /demo_clear_core/, 'Clear is not replaced');
});

test('migration: platform_demo_status is the 20261119120000 body byte for byte with latestSeedVersion 10', () => {
  const before = body(PREVIOUS, 'create or replace function private.platform_demo_status(');
  const after = body(sql, 'create or replace function private.platform_demo_status(');
  assert.equal((after.match(/'latestSeedVersion',10\)/g) || []).length, 2);
  assert.equal(after.split("'latestSeedVersion',10)").join("'latestSeedVersion',9)"), before);
});

test('migration: the seed version is 10 in the SQL, the service constant and DEMO_DATA.md, and the Helper row says why it creates nothing', () => {
  assert.match(read('shared/contracts/platform-demo.ts'), /latestDemoSeedVersion = 10;/);
  const doc = read('docs/ai/DEMO_DATA.md');
  assert.match(doc, /^\| [^|]+ \| `helper` \| 10 \| Nothing is created\./m);
  assert.match(doc, /never recorded in `private\.demo_seed_rows`/);
  assert.match(doc, /\*\*Clear\*\* is not replaced\. It never removes or restores a walkthrough row/);
});
