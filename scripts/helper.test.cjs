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

test('migration: the seed version is 10 in this SQL and the Helper row of DEMO_DATA.md (the service constant is the latest), and the Helper row says why it creates nothing', () => {
  assert.match(read('shared/contracts/platform-demo.ts'), /latestDemoSeedVersion = 11;/, 'the service constant is the latest version: 11 since the student move (20261214120000)');
  const doc = read('docs/ai/DEMO_DATA.md');
  assert.match(doc, /^\| [^|]+ \| `helper` \| 10 \| Nothing is created\./m);
  assert.match(doc, /never recorded in `private\.demo_seed_rows`/);
  assert.match(doc, /\*\*Clear\*\* is not replaced\. It never removes or restores a walkthrough row/);
});

// ------------------------------------------------------------------ the registry, against the real sources and locales
const ts = require('typescript'), vm = require('vm');
function load(file) {
  const m = { exports: {} };
  vm.runInNewContext(ts.transpileModule(read(file), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText,
    { module: m, exports: m.exports, RegExp, require: n => { throw Error('Unexpected import ' + n); } });
  return m.exports;
}
const registry = load('frontend/features/teacher-helper/steps.ts');
const { messages } = require('./localization-test-loader.cjs').load('frontend/locales/messages.ts');
const walk = dir => fs.readdirSync(dir, { withFileTypes: true }).flatMap(e => e.isDirectory() ? walk(path.join(dir, e.name)) : /\.tsx?$/.test(e.name) ? [path.join(dir, e.name)] : []);
const sources = [...walk('frontend'), ...walk('app')].map(f => [f, read(f)]);
// data-tour="x", 'data-tour': 'x', and every quoted value inside data-tour={…} (a target that exists only in one state).
const targetsInSource = new Set(sources.flatMap(([, code]) => [
  ...[...code.matchAll(/data-tour="([a-z-]+)"|'data-tour': '([a-z-]+)'/g)].map(m => m[1] || m[2]),
  ...[...code.matchAll(/data-tour=\{([^}]*)\}/g)].flatMap(m => [...m[1].matchAll(/'([a-z-]+)'/g)].map(q => q[1])),
]));

test('registry: every tour has 2 to 5 steps (the first run included), and every step points at a real data-tour target in the source', () => {
  const ids = Object.keys(registry.tours);
  assert.ok(ids.length >= 15, 'about 15 teacher pages have a tour');
  for (const id of ids) {
    const steps = registry.tours[id];
    assert.ok(steps.length >= 2 && steps.length <= 5, id + ' has ' + steps.length + ' steps');
    assert.equal(new Set(steps.map(s => s.target)).size, steps.length, id + ' points at a target once');
    for (const s of steps) assert.ok(targetsInSource.has(s.target), `${id}: no data-tour="${s.target}" in frontend/ or app/`);
  }
  assert.deepEqual(JSON.parse(JSON.stringify(registry.tours.first_run.map(s => s.target))), ['menu', 'home-summary', 'next-session', 'home-updates', 'help'], 'the menu, the main parts of Home, the "?"');
  assert.match(read('frontend/features/teacher-frame/teacher-frame.tsx'), /data-teacher-tabs data-tour="menu"/, 'the phone menu is a target');
  assert.match(read('frontend/features/teacher-home/teacher-nav.tsx'), /data-teacher-nav data-tour="menu"/, 'the desktop menu is a target');
});

test('registry: every step\'s words exist in English and Arabic with the same placeholders; the Arabic is Arabic; no forbidden term', () => {
  assert.deepEqual(Object.keys(messages.en).sort(), Object.keys(messages.ar).sort());
  const holes = s => (s.match(/\{\w+\}/g) ?? []).sort().join();
  const keys = new Set(Object.values(registry.tours).flatMap(steps => steps.flatMap(s => [s.titleKey, s.bodyKey])));
  for (const k of Object.keys(messages.en).filter(k => k.startsWith('helper.'))) keys.add(k);
  const forbidden = /offering|enrol|segment|organi[sz]ation|tenant|\bslug\b|program(me)?s?\b|\bstages?\b|\bmodules?\b|\brosters?\b|\bmembership|منظمة|مؤسسة|وحدة|برنامج|مرحلة/i;
  for (const k of keys) {
    assert.ok(messages.en[k]?.trim() && messages.ar[k]?.trim(), 'missing words: ' + k);
    assert.equal(holes(messages.en[k]), holes(messages.ar[k]), k);
    assert.match(messages.ar[k], /[؀-ۿ]/, 'Arabic text is Arabic: ' + k);
    assert.doesNotMatch(messages.en[k], forbidden, k); assert.doesNotMatch(messages.ar[k], forbidden, k);
    if (k.startsWith('helper.step.') && k.endsWith('.body')) assert.ok(messages.en[k].length <= 140, 'one or two short lines: ' + k);
  }
  assert.ok(!('helper.soon' in messages.en) && !('helper.soon' in messages.ar), 'the "not available yet" line is gone');
  const used = sources.map(([, code]) => code).join('\n');
  for (const k of Object.keys(messages.en).filter(k => k.startsWith('helper.') && !k.startsWith('helper.step.'))) assert.ok(used.includes(`'${k}'`) || used.includes(`"${k}"`), 'unused string ' + k);
});

test('registry: each teacher page address maps to its tour; pages without one (and student pages) have none', () => {
  const id = '00000000-0000-4000-8000-000000000001';
  const want = {
    '/home': 'home', '/teacher/groups': 'groups', '/teacher/groups/new': 'group_new', [`/teacher/groups/${id}`]: 'group', [`/teacher/groups/${id}/attendance/${id}`]: 'attendance',
    '/teacher/courses': 'courses', [`/teacher/settings/courses/${id}`]: 'course', [`/teacher/settings/courses/${id}/lessons/${id}`]: 'lesson_editor', '/teacher/students': 'students',
    [`/teacher/students/${id}`]: 'student', '/teacher/students/invite': 'invite', '/teacher/homework': 'homework', '/teacher/exams': 'exams', '/teacher/settings': 'settings_account',
    '/teacher/settings/account': 'settings_account', '/teacher/settings/language': 'settings_language', '/teacher/settings/notifications': 'settings_notifications',
  };
  for (const [address, tour] of Object.entries(want)) assert.equal(registry.tourFor(address), tour, address);
  for (const address of ['/notifications', '/support', `/teacher/homework/${id}/correct`, `/teacher/exams/${id}`, '/courses', '/access', `/join/${'a'.repeat(43)}`, '/teacher/groups/x/y'])
    assert.equal(registry.tourFor(address), null, address);
});

// ------------------------------------------------------------------ the "?" button
test('the "?": PageHeader and the frame render it only where the page has a tour with something on screen; one at a time; the stub is gone', () => {
  const button = read('frontend/features/teacher-helper/help-button.tsx');
  assert.match(button, /if \(!helper\?\.tour \|\| !helper\.available \|\| \(placement === 'phone'\) !== phone\) return null;/, 'no tour, nothing on screen, or the other width: no button');
  assert.match(button, /<button type="button" data-tour="help" data-help-button=\{placement\} aria-label=\{t\('helper\.button'\)\}/);
  assert.match(button, /className="d-btn d-btn--icon d-help d-focus"/);
  assert.doesNotMatch(button, /hidden \/>/);
  const header = read('frontend/components/design/page-header.tsx');
  assert.match(header, /const help = useHelpShown\('page'\);/);
  assert.match(header, /\|\| help\) && <div className="d-page-header-actions">/);
  assert.match(header, /\{help && <HelpButton placement="page" \/>\}\n    <\/div>\}/, 'last in the row: the top right on a desktop');
  const frame = read('frontend/features/teacher-frame/teacher-frame.tsx');
  assert.match(frame, /<BrandLogo href=\{teacherHomeHref\} size="phone" \/>\n    <HelpButton placement="phone" \/>\n    <Link href=\{NOTIFICATIONS\} data-teacher-bell/, 'phone: in the header bar');
  assert.match(frame, /return <UnreadProvider><HelperProvider>/);
  assert.match(read('frontend/features/teacher-attendance/attendance-view.tsx'), /<HelpButton placement="page" \/>/, 'Take attendance has no PageHeader: its toolbar');
  assert.match(read('frontend/features/teacher-settings/shell.tsx'), /<h1 className="d-title"><L id="ts\.title" \/><\/h1><HelpButton placement="page" \/>/, 'Settings has no PageHeader: its title row');
  const css = read('frontend/styles/design-components.css');
  assert.match(css, /\.d-help \{ width: 48px; min-height: 48px; background: transparent;[^}]*border: 1\.5px solid currentColor; box-shadow: none;/, 'quiet, outlined, 48 px');
});

test('only staff on the teacher pages get the Helper: the provider is in the teacher frame and nowhere else', () => {
  const users = sources.filter(([, code]) => /HelperProvider/.test(code)).map(([f]) => f.split(path.sep).join('/')).sort();
  assert.deepEqual(users, ['frontend/features/teacher-frame/teacher-frame.tsx', 'frontend/features/teacher-helper/helper.tsx']);
  assert.match(read('frontend/features/teacher-helper/helper.tsx'), /export const useHelper = \(\) => useContext\(HelperContext\);/);
  assert.match(read('app/(dashboard)/layout.tsx'), /staffOrganizationIds\.length \? <TeacherFrame>/);
});

// ------------------------------------------------------------------ the tour
const helper = read('frontend/features/teacher-helper/helper.tsx');
test('the tour: skips a target that is not on screen, never starts empty, keeps focus in the box, Escape is Skip, focus returns, the page is inert', () => {
  assert.match(helper, /if \(el\.closest\('\[data-helper\]'\) \|\| el\.closest\('\[hidden\]'\)\) continue;/);
  assert.match(helper, /if \(!r\.width \|\| !r\.height \|\| !el\.getClientRects\(\)\.length\) continue;/);
  assert.match(helper, /const steps = present\(tours\[id\]\);\n\s*if \(!steps\.length\)/, 'a tour whose steps are all skipped does not start');
  assert.match(helper, /if \(e\.key === 'Escape'\) \{ e\.preventDefault\(\); close\(\); return; \}/);
  assert.match(helper, /const close = useCallback\(\(\) => onEnd\('skipped'\), \[onEnd\]\);/, 'Escape counts as Skip');
  assert.match(helper, /if \(e\.key !== 'Tab' \|\| !box\.current\) return;/);
  assert.match(helper, /role="dialog" aria-modal="true" aria-labelledby=\{titleId\} aria-describedby=\{bodyId\} tabIndex=\{-1\}/);
  assert.match(helper, /aria-live="polite"/, 'the step text is announced');
  assert.match(helper, /el\.inert = true/, 'the page behind is inert');
  assert.match(helper, /const target = to\?\.isConnected \? to : document\.querySelector<HTMLElement>\('main h1'\);/, 'back to the "?" or to the page heading');
  for (const button of ['data-helper-skip', 'data-helper-back', 'data-helper-next', 'data-helper-start', 'data-helper-later']) assert.match(helper, new RegExp(`size="lg" ${button}`), button + ' is 48 px');
  assert.match(helper, /t\('helper\.step_of', \{ current: number\(index \+ 1\), total: number\(total\) \}\)/);
  assert.doesNotMatch(helper, /setTimeout|setInterval/, 'nothing advances by itself');
});

test('the animation: the owner\'s, exactly: dim 250 ms in soft dark green, spotlight 350 ms ease-out, box 8 px rise in 200 ms, transform and opacity only, reduced motion fades', () => {
  const css = read('frontend/styles/design-components.css'), helperCss = css.slice(css.indexOf('/* ---------------------------------------------------------------- The Helper'));
  const tokens = read('frontend/styles/design-tokens.css');
  assert.match(tokens, /--d-helper-dim: rgb\(12 38 22 \/ 0\.58\);/, 'a soft dark green, not black');
  assert.match(helperCss, /box-shadow: 0 0 0 200vmax var\(--d-helper-dim\); outline: 2px solid var\(--d-helper-line\); opacity: 0; transition: opacity 250ms ease-out;/);
  assert.match(helperCss, /\.d-helper-spot\[data-glide\] \{ transition: transform 350ms ease-out, opacity 250ms ease-out; \}/);
  assert.match(helperCss, /border-radius: 12px;/, 'a rounded cut-out');
  assert.match(helperCss, /@keyframes d-helper-rise \{ from \{ opacity: 0; transform: translateY\(8px\); \} to \{ opacity: 1; transform: none; \} \}/);
  assert.match(helperCss, /\.d-helper-box\[data-placed\] \.d-helper-card \{ animation: d-helper-rise 200ms ease-out both; \}/);
  assert.match(helperCss, /\.d-helper-text \{ animation: d-helper-fade 200ms ease-out both; \}/, 'the text cross-fades on a step change');
  assert.match(helperCss, /@media \(prefers-reduced-motion: reduce\) \{\n  \.d-helper-spot\[data-glide\], \.d-helper-box\[data-glide\] \{ transition: opacity 200ms ease-out; \}\n  \.d-helper-box\[data-placed\] \.d-helper-card \{ animation-name: d-helper-fade; \}\n\}/);
  const transitions = [...helperCss.matchAll(/transition: ([^;]+);/g)].map(m => m[1]).join(', ');
  for (const part of transitions.split(',').map(p => p.trim().split(' ')[0])) assert.ok(['transform', 'opacity', 'none'].includes(part), 'animates ' + part);
  assert.doesNotMatch(helperCss.replace(/\/\*[\s\S]*?\*\//g, ''), /infinite|bounce|confetti|pulse|cubic-bezier\([^)]*-|alternate/);
  assert.match(helper, /behavior: calm\(\) \? 'auto' : 'smooth'/, 'the page scrolls smoothly, or at once under reduced motion');
});

// ------------------------------------------------------------------ the first-run walkthrough and the account button
test('first run: offered on Home when the database has no outcome, read with Home\'s data; Done writes done, Skip, Not now and Escape write skipped; a failure stays in the tab', () => {
  const service = read('server/services/teacher-home.ts');
  assert.match(service, /const firstRun = isFirebaseStaging\(\) \? getSupabaseServerClient\(\)\.then\(firstRunPending, \(\) => false\) : Promise\.resolve\(false\);/);
  assert.match(service, /await Promise\.all\(\[groups, upcoming, notifications, unsaved, metrics, nextFacts, demo, homework, exams, firstRun\]\)/, 'in the same wait as the rest of Home: no second loading state');
  const read_ = read('server/services/walkthrough.ts');
  assert.match(read_, /client\.from\('user_walkthroughs'\)\.select\('outcome'\)\.eq\('walkthrough', 'first_run'\)\.maybeSingle\(\);\n\s*return !error && !data;/);
  assert.match(read_, /catch \{ return false; \}/, 'a failed read never shows it');
  const home = read('frontend/features/teacher-home/home-view.tsx');
  assert.equal((home.match(/<FirstRunWalkthrough pending=\{data\.firstRun === true\} \/>/g) || []).length, 2, 'both Home layouts');
  assert.match(helper, /if \(current\.welcome\) \{ finishFirstRun\('skipped'\);/, 'Not now and Escape on the welcome card');
  assert.match(helper, /if \(current\.running\.firstRun\) finishFirstRun\(outcome\);/);
  assert.match(helper, /const finishFirstRun = useCallback\(\(outcome: Outcome\) => \{ keepInTab\(\); void record\(outcome\)\.catch\(\(\) => undefined\); \}, \[\]\);/, 'never blocks, never an error');
  assert.match(helper, /sessionStorage\.setItem\(FIRST_RUN_TAB_KEY, '1'\)/);
  assert.match(helper, /onStart=\{\(\) => start\('first_run', null\)\}/);
  assert.match(helper, /<Button variant="tertiary" size="lg" data-helper-later onClick=\{\(\) => onEnd\('skipped'\)\}>/);
});

test('the write: one exact route, origin and sign-in checked, the caller from the token, only first_run, the outcome done, skipped or null', () => {
  const zod = require('zod');
  const m = { exports: {} };
  vm.runInNewContext(ts.transpileModule(read('shared/teacher-walkthrough.ts'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText, { module: m, exports: m.exports, require: n => n === 'zod' ? zod : null });
  const input = m.exports.walkthroughInput;
  for (const ok of [{ outcome: 'done' }, { outcome: 'skipped' }, { outcome: null }]) assert.ok(input.safeParse(ok).success, JSON.stringify(ok));
  for (const bad of [{}, { outcome: 'seen' }, { outcome: 'done', walkthrough: 'groups' }, { outcome: 'done', userId: 'x' }, { outcome: 1 }]) assert.ok(!input.safeParse(bad).success, JSON.stringify(bad));
  const http = read('server/http/teacher-walkthrough.ts');
  assert.match(http, /if \(!isFirebaseStaging\(\)\) return reply\(\{ error: 'Not found' \}, 404\);/);
  assert.match(http, /if \(!validFirebaseOrigin\(request\)\) return reply/);
  assert.match(http, /\.rpc\('walkthrough_set', \{ p_walkthrough: 'first_run', p_outcome: input\.data\.outcome \}\)/);
  assert.match(http, /'Cache-Control': 'private, no-store'/);
  assert.equal(read('app/api/teacher/walkthrough/route.ts').trim(), "export { walkthroughPOST as POST } from '@/server/http/teacher-walkthrough';");
  assert.match(read('middleware.ts'), /  if \(path === '\/api\/teacher\/walkthrough'\) return NextResponse\.next\(\);/);
});

test('Settings > My account: "Show the walkthrough again" clears the outcome, then opens Home; plain errors; the existing card and button', () => {
  const again = read('frontend/features/teacher-helper/walkthrough-again.tsx');
  assert.match(again, /body: JSON\.stringify\(\{ outcome: null \}\)/);
  assert.match(again, /clearFirstRunInTab\(\);\n\s*router\.push\('\/home'\);/);
  assert.match(again, /status === 401 \? 'helper\.again\.signin' : 'helper\.again\.failed'/);
  assert.match(again, /className="d-card d-card--pad d-stack"/); assert.match(again, /<Button type="button" data-walkthrough-again-button/);
  assert.match(read('frontend/features/teacher-settings/account-section.tsx'), /<SpaceNames spaces=\{spaces\} \/>\n    <WalkthroughAgain \/>/);
});
