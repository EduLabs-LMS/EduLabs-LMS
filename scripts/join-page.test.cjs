// The student join page (claude/join-page-01): /join/<token> and My requests (/access) render the rebuilt StudentAccess on the design components; the
// retired component is gone; every string exists in both languages; the administer actions and the one requestId per attempt are as before; the link
// failure is the one non-revealing sentence for 400, 403 and 404; the middleware rule for /join/<token> is unchanged. Static and pure: no git needed.
// The component in a browser is scripts/student-access-browser.cjs (run by hand).
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('fs'), vm = require('vm'), ts = require('typescript');
const read = f => fs.readFileSync(f, 'utf8').replace(/\r\n/g, '\n');
function load(file, deps = {}) {
  const m = { exports: {} };
  vm.runInNewContext(ts.transpileModule(read(file), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText,
    { module: m, exports: m.exports, URL, require: n => n in deps ? deps[n] : (() => { throw Error('Unexpected import ' + n); })() });
  return m.exports;
}
const { messages } = require('./localization-test-loader.cjs').load('frontend/locales/messages.ts');
const COMPONENT = 'frontend/features/student-access/student-access.tsx', RETIRED = 'frontend/features/admin/users/student-access.tsx';
const component = read(COMPONENT);

test('both pages render the rebuilt component; the retired file is gone and nothing imports it', () => {
  const join = read('app/join/[token]/page.tsx'), access = read('app/(dashboard)/(routes)/access/page.tsx');
  for (const page of [join, access]) assert.match(page, /import \{ StudentAccess \} from '@\/frontend\/features\/student-access\/student-access';/);
  assert.match(join, /<StudentAccess token=\{token\}\/>/); assert.match(access, /<StudentAccess\/>/);
  assert.equal(fs.existsSync(RETIRED), false);
  const walk = (d, out = []) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = d + '/' + e.name; if (e.isDirectory()) { if (e.name !== 'node_modules') walk(p, out); } else if (/\.(tsx?|cjs)$/.test(e.name)) out.push(p); } return out; };
  for (const f of [...walk('app'), ...walk('frontend'), ...walk('server'), ...walk('shared'), ...fs.readdirSync('scripts').filter(n => n.endsWith('.cjs') && n !== 'join-page.test.cjs').map(n => 'scripts/' + n)])
    assert.doesNotMatch(read(f).replace(/(doesNotMatch|existsSync)\([^)]*\)/g, ''), /from ['"][^'"]*admin\/users\/student-access['"]/, f);
  for (const harness of ['scripts/teacher-reports-browser.cjs', 'scripts/teacher-students-browser.cjs']) assert.match(read(harness), /import \{ StudentAccess \} from '@\/frontend\/features\/student-access\/student-access';/, harness);
});

test('the join page: the server checks are kept (Firebase staging, the 43-character token, signed out goes to sign-in with the link)', () => {
  const join = read('app/join/[token]/page.tsx');
  assert.match(join, /if\(!isFirebaseStaging\(\)\|\|!\/\^\[A-Za-z0-9_-\]\{43\}\$\/\.test\(token\)\)notFound\(\);/);
  assert.match(join, /if\(!viewer\)redirect\('\/sign-in\?next='\+encodeURIComponent\('\/join\/'\+token\)\);/);
  assert.match(join, /referrer:'no-referrer'/); assert.match(join, /robots:\{index:false,follow:false\}/);
  assert.match(component, /data-auth-surface data-student-access="join" className="d-card d-auth"/, 'the sign-in page\'s card');
  assert.doesNotMatch(component, /components\/ui\//, 'the design components only');
});

test('the administer actions and their arguments are as before; one requestId per attempt, so a double tap is one request', () => {
  const calls = [...component.matchAll(/administer<[^>]+>\('(\w+)'/g)].map(m => m[1]);
  assert.deepEqual(calls, ['inspect', 'mine']);
  assert.match(component, /administer<AccessDetails>\('inspect', \{ token \}\)/);
  assert.match(component, /administer<\{ profileId: string; rows: Request\[\] \}>\('mine', \{ page \}\)/);
  assert.match(component, /administer<\{ status: string \}>\(details\.kind === 'invite' \? 'accept' : 'request', \{ token \}, \{ requestId: request\.current \}\)/);
  assert.match(component, /request\.current \?\?= crypto\.randomUUID\(\);/);
  assert.doesNotMatch(component, /request\.current = /, 'the requestId is never replaced while the page is open');
  assert.match(component, /if \(!details \|\| !token \|\| operation\.current \|\| loading \|\| error\) return;\n\s*operation\.current = true; setBusy\(true\);/, 'busy and idempotent');
  assert.match(component, /return <StudentAccessState key=\{token \?\? 'requests'\} token=\{token\} \/>/, 'another link starts a new state (and a new requestId)');
  assert.match(component, /data-access-refresh disabled=\{loading \|\| busy\} onClick=\{again\}/, 'Refresh status');
  assert.match(component, /<Link href="\/home"/); assert.match(component, /\{token && <Link href="\/access"/);
  assert.match(component, /disabled=\{busy \|\| requests\.length < PAGE\}/); assert.match(component, /const PAGE = 25;/);
  assert.doesNotMatch(component, /\}, \[token, page, refresh, t\]\)/, 'the language function never re-runs the read');
});

test('the failure sentence: join.link_failed for 400, 403 and 404 on the join page, never which reason; anything else offers Retry', () => {
  const { linkIsUnusable } = load('shared/join-failure.ts');
  for (const status of [400, 403, 404]) assert.equal(linkIsUnusable({ status }), true, String(status));
  for (const status of [401, 409, 429, 500, 503, undefined]) assert.equal(linkIsUnusable({ status }), false, String(status));
  assert.equal((component.match(/token && linkIsUnusable\(e\)\?text\.current\('join\.link_failed'\):text\.current\('join\.failed'\)/g) || []).length, 1, 'the read');
  assert.equal((component.match(/setError\(linkIsUnusable\(e\)\?text\.current\('join\.link_failed'\):text\.current\('join\.failed'\)\)/g) || []).length, 1, 'the answer');
  assert.equal(messages.en['join.link_failed'], "This link isn't working. It may have expired or been turned off, or the course isn't open yet. Ask your teacher for a new link.");
  assert.match(component, /role="alert"[^>]*data-access-error/); assert.match(component, /data-access-retry disabled=\{busy\} onClick=\{again\}>\{t\('access\.retry'\)\}/);
  assert.doesNotMatch(component, /e\.message|\(e as Error\)\.message/, 'no server wording reaches the student');
});

test('words: every string the component shows exists in English and Arabic, with the same placeholders, and the Arabic is Arabic', () => {
  const keys = new Set([...component.matchAll(/'((?:join|access)\.[\w.]+)'/g)].map(m => m[1]).filter(k => !k.endsWith('.')));
  for (const status of ['pending', 'approved', 'rejected']) keys.add('access.status.' + status);
  for (const k of Object.keys(messages.en)) if (/^(join|access)\./.test(k)) keys.add(k);
  assert.ok(keys.size >= 30);
  for (const k of keys) {
    assert.ok(messages.en[k]?.trim(), 'English: ' + k); assert.ok(messages.ar[k]?.trim(), 'Arabic: ' + k);
    const holes = s => (s.match(/\{\w+\}/g) ?? []).sort().join();
    assert.equal(holes(messages.en[k]), holes(messages.ar[k]), k);
    assert.match(messages.ar[k], /[؀-ۿ]/, 'Arabic text is Arabic: ' + k);
  }
  // No visible English is written into the component itself.
  const jsxText = [...component.matchAll(/>([^<>{}();=]*[A-Za-z]{3,}[^<>{}();=]*)<\//g)].map(m => m[1].trim()).filter(Boolean);
  assert.deepEqual(jsxText.filter(t => t !== 'EduLabs'), []);
});

test('middleware: the /join/<token> rule is unchanged: exactly 43 URL-safe characters, no referrer, no cache', () => {
  const source = read('middleware.ts');
  assert.ok(source.includes("  if (/^\\/join\\/[A-Za-z0-9_-]{43}$/.test(path)) {const response=NextResponse.next();response.headers.set('Referrer-Policy','no-referrer');response.headers.set('Cache-Control','private, no-store');return response;}\n"));
  class NextResponse { constructor(kind, status) { this.kind = kind; this.status = status; this.headers = new Map(); } static next() { return new NextResponse('next', 200); } static json(_, o) { return new NextResponse('json', o.status); } static redirect(u) { return new NextResponse('redirect:' + u.pathname, 307); } }
  const middleware = load('middleware.ts', {
    '@/shared/public-website': load('shared/public-website.ts', { zod: require('zod') }), '@/shared/website-routes': load('shared/website-routes.ts'),
    '@clerk/nextjs/server': { clerkMiddleware: () => () => assert.fail('legacy'), createRouteMatcher: () => () => false },
    '@/shared/auth-config': { isFirebaseStaging: () => true }, 'next/server': { NextResponse },
  }).default;
  const run = p => middleware({ nextUrl: new URL('https://platform.example' + p), url: 'https://platform.example' + p }, {});
  const ok = run('/join/' + 'aZ09_-'.repeat(7) + 'a');
  assert.equal(ok.kind, 'next'); assert.equal(ok.headers.get('Referrer-Policy'), 'no-referrer'); assert.equal(ok.headers.get('Cache-Control'), 'private, no-store');
  for (const bad of ['/join/' + 'a'.repeat(42), '/join/' + 'a'.repeat(44), '/join/' + 'a'.repeat(42) + '.', '/join/' + 'a'.repeat(43) + '/x', '/join']) assert.equal(run(bad).kind, 'redirect:/unavailable', bad);
});

test('accessibility: status and alert roles, the focus on the action and then on the result line', () => {
  assert.match(component, /<p role="status" className="d-meta">/, 'loading');
  assert.match(component, /role="status" data-access-result=\{status\}/); assert.match(component, /tabIndex=\{-1\} role="status"/);
  assert.match(component, /if \(details && !status\) action\.current\?\.focus\(\);/);
  assert.match(component, /focusResult\.current = false; \(result\.current \?\? document\.querySelector<HTMLElement>\('\[data-access-error\]'\)\)\?\.focus\(\);/);
  assert.match(component, /<Button ref=\{action\} variant="primary" size="lg" block/);
});
