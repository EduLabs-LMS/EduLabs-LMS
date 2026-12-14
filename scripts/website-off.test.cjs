// Teacher websites, custom domains and the student stage selector are OFF in V1 (owner, 2026-11-16; FIX_LIST A2b-10).
// Static and sandboxed: the draft migration 20261216120000 is read as text, middleware.ts and the route files run in a sandbox. No git, no network, no database.
// Behaviour against PostgreSQL is in supabase/tests/website-off.sql.
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const ts = require('typescript');
const read = f => fs.readFileSync(f, 'utf8').replace(/\r\n/g, '\n');
const NAME = '20261216120000_website_off.sql';
const sql = read('supabase/migrations/' + NAME), code = sql.replace(/--.*$/gm, '');

// ------------------------------------------------------------------ the draft migration
const FUNCTIONS = [
  'private.set_student_stage_preference(uuid,uuid,bigint)', 'private.website_command(text,uuid,bigint,jsonb)',
  'public.public_teacher_asset(text,uuid)', 'public.public_teacher_catalog(text,uuid,uuid,integer,uuid)', 'public.resolve_teacher_website(text)',
  'public.set_student_stage_preference(uuid,uuid,bigint)', 'public.teacher_website_command(text,uuid,bigint,jsonb)',
  'website_public.asset(text,uuid)', 'website_public.catalog(text,uuid,uuid,integer,uuid)', 'website_public.domain_lookup(text)',
];
// Splits "f(a,b),g(c)" at the commas between functions (not inside the parentheses).
const list = text => { const out = []; let depth = 0, cur = ''; for (const ch of text) { if (ch === '(') depth++; if (ch === ')') depth--; if (ch === ',' && depth === 0) { out.push(cur.trim()); cur = ''; } else cur += ch; } if (cur.trim()) out.push(cur.trim()); return out; };

test('migration: LF, pinned as text, registered once, one transaction, a draft', () => {
  assert.ok(!fs.readFileSync('supabase/migrations/' + NAME, 'utf8').includes('\r'));
  assert.match(read('.gitattributes'), /^supabase\/migrations\/20261216120000_website_off\.sql -text$/m);
  assert.equal((read('scripts/migrations.sha256').match(/^[0-9a-f]{64}  20261216120000_website_off\.sql$/gm) || []).length, 1);
  assert.equal((code.match(/^begin;$/gm) || []).length, 1); assert.equal((code.match(/^commit;$/gm) || []).length, 1);
  assert.match(sql, /DRAFT: not applied/); assert.match(sql, /A2b-10/);
  assert.match(code.trim(), /^begin;[\s\S]*notify pgrst,'reload schema';\s*commit;$/, 'ends with the notify, inside the transaction');
});

test('migration: only revoke statements and the notify; nothing is granted, created, altered or dropped', () => {
  const statements = code.split(';').map(s => s.trim().replace(/\s+/g, ' ')).filter(Boolean);
  assert.deepEqual(statements.filter(s => !/^revoke /.test(s)), ['begin', "notify pgrst,'reload schema'", 'commit']);
  assert.doesNotMatch(code, /\b(grant|create|alter|drop|insert|update|delete|truncate|comment)\b/i);
});

test('migration: the revoked functions are exactly the ten, and each is revoked from public, anon and authenticated', () => {
  const revoked = [], schemas = [];
  for (const m of code.matchAll(/revoke execute on function ([^;]+?) from ([a-z_,]+);/g)) { assert.equal(m[2], 'public,anon,authenticated'); revoked.push(...list(m[1].replace(/\s+/g, ''))); }
  assert.deepEqual(revoked.sort(), [...FUNCTIONS].sort());
  assert.equal(new Set(revoked).size, 10, 'none twice');
  for (const m of code.matchAll(/revoke usage on schema ([a-z_]+) from ([a-z_,]+);/g)) { assert.equal(m[2], 'public,anon,authenticated'); schemas.push(m[1]); }
  assert.deepEqual(schemas, ['website_public']);
  assert.equal((code.match(/^revoke /gm) || []).length, 5, 'five revoke statements: the schema and four function groups');
  assert.doesNotMatch(code, /service_role|postgres/, 'service_role and postgres keep theirs');
  assert.doesNotMatch(code, /review_website_resource/, 'the review function is service_role only already and is left alone');
});

test('migration: every revoked signature exists in the migrations, and the header lists the grants to restore', () => {
  const all = fs.readdirSync('supabase/migrations').filter(f => f.endsWith('.sql') && f !== NAME).sort().map(f => read('supabase/migrations/' + f)).join('\n');
  for (const f of FUNCTIONS) {
    const [schema, rest] = f.split('.'), name = rest.slice(0, rest.indexOf('('));
    assert.ok(new RegExp('create (or replace )?function ' + schema + '\\.' + name + '\\(').test(all), f + ' is defined');
    assert.ok(all.replace(/\s+/g, '').includes((schema + '.' + rest).replace(/\s+/g, '')), f + ' is granted in an earlier migration');
  }
  const header = sql.slice(0, sql.indexOf('begin;'));
  const restore = header.split('\n').filter(l => /^--\s+grant /.test(l)).map(l => l.replace(/^--\s+/, ''));
  assert.equal(restore.length, 5, 'the restore list: one schema grant and four function grants');
  const restored = restore.flatMap(l => { const m = /^grant execute on function (.+) to ([a-z_,]+);$/.exec(l); return m ? list(m[1]) : []; });
  assert.deepEqual(restored.sort(), [...FUNCTIONS].sort(), 'the restore list names the same ten');
  assert.ok(restore.includes('grant usage on schema website_public to anon,authenticated;'));
});

test('no earlier migration, pinned or not, is edited by this change', () => {
  const pinned = new Map(read('scripts/migrations.sha256').split('\n').filter(Boolean).map(l => l.split(/\s+/).reverse()));
  assert.equal(pinned.get('20261214120000_student_move.sql'), 'f9b7dc72d02c85add1008b5dcb45c076e92330944a357fb7b5d64be1d67be969');
  assert.equal(pinned.get('20261215120000_report_reasons_div0.sql'), '3010191d055846d2762f66f50c38b8f82b6b6f16f26eade7e47721ad74b8c43b');
  assert.equal([...pinned.keys()].sort().at(-1) >= NAME, true);
});

// ------------------------------------------------------------------ the routes: closed in every mode, for every method
function load(file, deps, extra = {}) {
  const module = { exports: {} };
  const source = ts.transpileModule(read(file), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText;
  vm.runInNewContext(source, { module, exports: module.exports, process: { env: {} }, URL, Response, Headers, ...extra,
    require(name) { assert.ok(name in deps, file + ' must not import ' + name); return deps[name]; } });
  return module.exports;
}
class NextResponse {
  constructor(body, o = {}) { this.body = body; this.status = o.status ?? 200; this.headers = new Map(Object.entries(o.headers ?? {})); }
  static next() { return new NextResponse('', { status: 200 }); }
  static json(data, o = {}) { const r = new NextResponse(JSON.stringify(data), o); r.json = data; return r; }
  static redirect() { return new NextResponse('', { status: 307 }); }
}
function middleware(firebaseStaging) {
  return load('middleware.ts', {
    '@/shared/website-routes': load('shared/website-routes.ts', {}),
    '@clerk/nextjs/server': { clerkMiddleware: () => () => assert.fail('the sign-in check must not run for a closed route'), createRouteMatcher: () => () => false },
    '@/shared/auth-config': { isFirebaseStaging: () => firebaseStaging }, 'next/server': { NextResponse },
  }).default;
}
const run = (mw, p) => mw({ nextUrl: new URL('https://platform.example' + p), url: 'https://platform.example' + p }, {});
const ID = '1234abcd-0000-4000-8000-00000000000f';
const PAGES = ['/t', '/t/', '/t/fictional-academy', '/t/fictional-academy/', '/t/fictional-academy/courses/' + ID, '/t/fictional-academy/sitemap.xml', '/t/fictional-academy/private', '/t/Bad_Slug/x/y', '/t/' + 'a'.repeat(300)];
const APIS = ['/api/teacher/website', '/api/teacher/website/', '/api/teacher/website/x', '/api/student-academics', '/api/student-academics/', '/api/student-academics/x'];

for (const [mode, label] of [[true, 'Firebase staging mode'], [false, 'the other (legacy sign-in) mode']]) {
  test('middleware, ' + label + ': every website page answers 404, no-store, noindex, with a plain body, before any sign-in check', () => {
    const mw = middleware(mode);
    for (const p of PAGES) {
      const r = run(mw, p);
      assert.equal(r.status, 404, p); assert.equal(r.body, 'Not found', p);
      assert.equal(r.headers.get('Cache-Control'), 'no-store', p); assert.equal(r.headers.get('X-Robots-Tag'), 'noindex, nofollow', p);
      assert.match(r.headers.get('Content-Type'), /^text\/plain/, p);
    }
  });
  test('middleware, ' + label + ': the editor and stage selector APIs answer 404 JSON with no-store, before any sign-in check', () => {
    const mw = middleware(mode);
    for (const p of APIS) { const r = run(mw, p); assert.equal(r.status, 404, p); assert.equal(JSON.stringify(r.json), '{"error":"Not found."}', p); assert.equal(r.headers.get('Cache-Control'), 'no-store', p); }
  });
}
test('middleware: neighbours are not caught by the new rule', () => {
  const mw = middleware(true);
  assert.equal(run(mw, '/api/teacher/academics').status, 200, 'the teacher academics API stays');
  assert.equal(run(mw, '/api/health').status, 200);
  for (const p of ['/api/teacher/websites', '/api/student-academics-x', '/api/teacher/website-x']) assert.equal(run(mw, p).status, 503, p + ': a lookalike is not closed by this rule and is not a pass-through either');
  assert.equal(run(mw, '/tutorial').status, 307, '/tutorial is not under /t/');
});

const METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'];
const PAGE_ROUTES = ['app/t/[slug]/route.ts', 'app/t/[slug]/courses/[courseId]/route.ts', 'app/t/[slug]/sitemap.xml/route.ts'];
const API_ROUTES = ['app/api/teacher/website/route.ts', 'app/api/student-academics/route.ts'];
test('route files: every method answers the same 404, and none imports a handler', async () => {
  for (const file of [...PAGE_ROUTES, ...API_ROUTES]) {
    const mod = load(file, {});
    assert.doesNotMatch(read(file), /\bimport\b|\bfrom\s+'/, file + ' imports nothing');
    for (const m of METHODS) {
      assert.equal(typeof mod[m], 'function', file + ' ' + m);
      const r = await mod[m](new Request('https://platform.example/x', { method: m }), { params: Promise.resolve({}) });
      assert.equal(r.status, 404, file + ' ' + m); assert.equal(r.headers.get('cache-control'), 'no-store', file + ' ' + m);
      if (PAGE_ROUTES.includes(file)) { assert.equal(r.headers.get('x-robots-tag'), 'noindex, nofollow'); assert.match(r.headers.get('content-type'), /^text\/plain/); assert.equal(await r.text(), 'Not found'); }
      else { assert.equal(JSON.stringify(await r.json()), '{"error":"Not found."}'); }
    }
  }
});
test('the handler modules stay in the repository (A2b-10 closes the surface; the code returns later)', () => {
  for (const f of ['app/t/_render.tsx', 'server/http/website-editor.ts', 'server/http/student-academics.ts', 'server/services/website-editor.ts', 'server/services/public-website.ts', 'server/services/student-academics.ts', 'shared/public-website.ts', 'frontend/lib/website-editor.ts', 'frontend/features/self-learning/academic-selection.tsx']) assert.ok(fs.existsSync(f), f);
  assert.match(read('app/api/teacher/website/route.ts'), /server\/http\/website-editor\.ts/); assert.match(read('app/api/student-academics/route.ts'), /server\/http\/student-academics\.ts/);
  const middlewareSource = read('middleware.ts');
  assert.ok(middlewareSource.indexOf("path === '/t'") < middlewareSource.indexOf('isFirebaseStaging()'), 'closed before the mode check');
  assert.ok(middlewareSource.indexOf("path === '/api/student-academics'") < middlewareSource.indexOf('legacyMiddleware(request'), 'closed before the sign-in check');
  assert.doesNotMatch(middlewareSource, /publicWebsiteRoute|\/api\/student-academics'\) return NextResponse\.next/, 'no pass-through left');
});

// ------------------------------------------------------------------ the stage selector stays off and nothing visible reaches the closed routes
test('studentAcademicSelectionEnabled is false and the selector renders only behind it', () => {
  const contract = read('shared/contracts/student-academics.ts');
  assert.match(contract, /export const studentAcademicSelectionEnabled=false;/);
  const mod = load('shared/contracts/student-academics.ts', { zod: require('zod') });
  assert.strictEqual(mod.studentAcademicSelectionEnabled, false);
  const learning = read('frontend/features/self-learning/student-learning.tsx');
  assert.equal((learning.match(/<AcademicSelection/g) || []).length, 1);
  assert.match(learning, /\{studentAcademicSelectionEnabled&&<AcademicSelection /);
});

function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (['node_modules', '.next'].includes(e.name)) continue;
    const f = path.join(dir, e.name);
    if (e.isDirectory()) walk(f, out); else if (/\.(ts|tsx|js|jsx|json|md|xml)$/.test(e.name)) out.push(f.split(path.sep).join('/'));
  }
  return out;
}
test('nothing visible links to or calls the closed routes: no menu, link, tour step, sitemap or fetch from a rendered screen', () => {
  // The only files that name a closed address: the closed route files, the handlers' own code that no screen imports, and the shared URL builder.
  const allowed = new Set([...API_ROUTES, 'frontend/lib/website-editor.ts', 'frontend/features/self-learning/academic-selection.tsx', 'shared/public-website.ts', 'middleware.ts']);
  const files = ['app', 'frontend', 'shared', 'server'].flatMap(d => walk(d)).filter(f => /\.(ts|tsx)$/.test(f));
  const names = /\/api\/teacher\/website|\/api\/student-academics|['"`]\/t\/|['"`]\/t['"`]|teacher\/website/;
  const hits = files.filter(f => !allowed.has(f) && !f.startsWith('app/t/') && names.test(read(f)));
  assert.deepEqual(hits, [], 'only the allowed files name a closed route');
  // The allowed ones that a screen could import: nobody does.
  const users = files.filter(f => /from '[^']*(?:lib\/website-editor|shared\/public-website)'/.test(read(f)) && !f.startsWith('app/t/') && !f.startsWith('server/'));
  assert.deepEqual(users, ['frontend/features/public-website/teacher-site.tsx'], 'only the public site component (rendered by the closed app/t/_render.tsx alone) imports the URL builder; no other screen imports it or the editor client');
  assert.deepEqual(files.filter(f => /from '[^']*public-website\/teacher-site'/.test(read(f))), ['app/t/_render.tsx'], 'the public site component is rendered only by the closed /t renderer');
  const academic = files.filter(f => /from '[^']*academic-selection'/.test(read(f)));
  assert.deepEqual(academic, ['frontend/features/self-learning/student-learning.tsx'], 'only the flagged mount imports the selector');
  const steps = read('frontend/features/teacher-helper/steps.ts');
  assert.doesNotMatch(steps, /website|stage|domain|\/t\//i, 'the Helper tour has no step for the site, a domain or stages');
  // No navigation entry, sitemap or robots file names them.
  const sitemaps = walk('.').filter(f => /(^|\/)(sitemap|robots)[^/]*\.(ts|tsx|xml|txt)$/.test(f) && !f.startsWith('node_modules') && !f.startsWith('app/t/'));
  assert.deepEqual(sitemaps, [], 'no sitemap or robots file outside the closed /t routes');
  for (const f of files.filter(f => /(nav|menu|sidebar|tour|steps)/i.test(f))) assert.doesNotMatch(read(f), /\/t\/|teacher\/website|student-academics/, f);
});

test('check:boundaries: the two closed API routes are the only exception, and only while they import nothing', () => {
  const { checkBoundaries } = require('./check-boundaries.cjs');
  const files = new Map(['app/api/teacher/website/route.ts', 'app/api/student-academics/route.ts'].map(f => [f, read(f)]));
  assert.deepEqual(checkBoundaries(files), []);
  assert.ok(checkBoundaries(new Map([['app/api/teacher/website/route.ts', "import { x } from '@/server/http/website-editor'; export { x as GET };"], ['server/http/website-editor.ts', "import 'server-only'; export const x = 1;"]])).some(e => e.includes('must not import anything')));
  assert.ok(checkBoundaries(new Map([['app/api/other/route.ts', "const closed = () => new Response('x'); export { closed as GET };"]])).some(e => e.includes('must delegate handlers')), 'any other route still has to delegate');
});
