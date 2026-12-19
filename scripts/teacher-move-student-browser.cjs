// The teacher's "Move to another Group" dialog (Group page, Students tab) in Chromium: the real components, the REAL middleware in front of every page and API request,
// the real built CSS and fonts, and a fictional /api/study-groups with synthetic data only. Not provider acceptance: the database's own rules are in supabase/tests/group-move.sql.
// Needs LMS_BROWSER_RUNTIME / LMS_ESBUILD_RUNTIME (see docs/ai/TESTING.md, "One runtime folder for every harness"), LMS_CHROMIUM_EXECUTABLE, and a Firebase-mode `npm run build` (the fonts).
// LMS_ONLY_STEPS runs the steps whose name matches; LMS_MATRIX=1 adds every look, theme, language and width with its measurements.
const { shootMatrix } = require('./screen-matrix.cjs');
const fs = require('fs'), path = require('path'), http = require('http'), vm = require('vm'), assert = require('node:assert/strict'), ts = require('typescript');
const browserRuntime = process.env.LMS_BROWSER_RUNTIME, esbuildRuntime = process.env.LMS_ESBUILD_RUNTIME || path.resolve('node_modules');
if (!browserRuntime || !esbuildRuntime) throw Error('Set LMS_BROWSER_RUNTIME and LMS_ESBUILD_RUNTIME to existing Playwright/esbuild tooling');
const { chromium } = require(path.join(browserRuntime, 'playwright')), esbuild = require(path.join(esbuildRuntime, 'esbuild'));
const out = path.resolve('.local/teacher-move-student-browser'), shots = path.join(out, 'screenshots');
fs.mkdirSync(shots, { recursive: true });
for (const f of fs.readdirSync(shots)) if (f.endsWith('.png')) fs.unlinkSync(path.join(shots, f));
const cssDir = path.resolve('.next/static/css'), mediaDir = path.resolve('.next/static/media');
if (!fs.existsSync(cssDir)) throw Error('Run the Firebase-mode `npm run build` first: the real CSS and fonts are needed');
const css = fs.readdirSync(cssDir).filter(f => f.endsWith('.css')).map(f => fs.readFileSync(path.join(cssDir, f), 'utf8')).concat([require('./harness-css.cjs')()]).join('\n');
const fontVars = (css.match(/\.__variable_[a-z0-9]+\{[^}]*\}/g) || []).map(v => v.match(/^\.([^{]+)\{/)[1]).join(' ');

// ---- the real middleware.ts, run with Firebase staging on (the same loader as the Groups harness)
class NextResponse { constructor(kind, status, location) { this.kind = kind; this.status = status; this.location = location; } static next() { return new NextResponse('next', 200); } static json(_, o) { return new NextResponse('json', o.status); } static redirect(u, s = 307) { return new NextResponse('redirect', s, new URL(u).pathname); } }
function loadTs(file, deps = {}) {
 const m = { exports: {} };
 vm.runInNewContext(ts.transpileModule(fs.readFileSync(file, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText,
  { module: m, exports: m.exports, URL, require: n => n === 'zod' ? require(n) : n in deps ? deps[n] : (() => { throw Error('Unexpected import ' + n); })() });
 return m.exports;
}
const middleware = loadTs('middleware.ts', {
 '@/shared/public-website': loadTs('shared/public-website.ts', { zod: require('zod') }), '@/shared/website-routes': loadTs('shared/website-routes.ts'),
 '@clerk/nextjs/server': { clerkMiddleware: () => () => { throw Error('the legacy handler must not run in Firebase staging'); }, createRouteMatcher: () => () => false },
 '@/shared/auth-config': { isFirebaseStaging: () => true }, 'next/server': { NextResponse },
}).default;
const gate = p => middleware({ nextUrl: new URL('https://platform.example' + p), url: 'https://platform.example' + p }, {});

const entry = `
import React from 'react';
import { createRoot } from 'react-dom/client';
import { LanguageProvider } from '@/frontend/components/language-provider';
import { ThemeProvider } from '@/frontend/components/theme-provider';
import { TeacherFrame } from '@/frontend/features/teacher-frame/teacher-frame';
import { TeacherGroupView } from '@/frontend/features/teacher-groups/group-view';
let lang = 'en'; try { lang = localStorage.getItem('edulabs-lms-language') === 'ar' ? 'ar' : 'en'; } catch {}
document.documentElement.lang = lang; document.documentElement.dir = lang === 'ar' ? 'rtl' : 'ltr';
document.documentElement.dataset.design = new URLSearchParams(location.search).get('design') === 'new' ? 'new' : 'classic';
const m = /^\\/teacher\\/groups\\/([0-9a-f-]{36})$/.exec(location.pathname);
createRoot(document.getElementById('root')).render(
 <LanguageProvider initialLanguage={lang}>
  <ThemeProvider attribute="class" defaultTheme="light" enableSystem={false} disableTransitionOnChange>
   <TeacherFrame>{m ? <TeacherGroupView groupId={m[1]} /> : <p>Harness page {location.pathname}</p>}</TeacherFrame>
  </ThemeProvider>
 </LanguageProvider>);
`;

// ---- fictional Groups service (synthetic data, relative to now)
const H = 3600000, D = 24 * H;
const uuid = n => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
const iso = t => new Date(t).toISOString();
const G = { alg: uuid(1), old: uuid(3) };
const T = { evening: uuid(21), full: uuid(22), online: uuid(23), archived: uuid(24), other: uuid(25) };
const student = i => ({ id: uuid(5000 + i), user_id: uuid(6000 + i), display_name: 'Synthetic student ' + (i + 1) });
const groups = () => ({
 [G.alg]: { id: G.alg, offering_id: uuid(101), offering_name: 'Demo offering', name: 'Synthetic Algebra Group', description: '', mode: 'center', location: 'Synthetic Centre, Room 4', join_url: '', instructions: '', capacity: 20, status: 'active', version: 3, staff: true, instructor: true },
 [G.old]: { id: G.old, offering_id: uuid(101), offering_name: 'Demo offering', name: 'Synthetic Archived Group', description: '', mode: 'center', location: 'Synthetic Centre', join_url: '', instructions: '', capacity: 12, status: 'archived', version: 2, staff: true, instructor: true },
});
// What the database's "where can this student go?" lists: the other Groups of the course run THIS teacher manages (never the one they do not), active first, then by name.
const targets = () => [
 { id: T.evening, name: 'Synthetic Evening Group', mode: 'center', location: 'Synthetic Centre, Room 2', status: 'active', capacity: 20, members: 9, nextSessionAt: iso(Date.now() + 2 * D), catchingUp: false, examOpen: true, canMove: true, reason: null, managed: true },
 { id: T.full, name: 'Synthetic Full Group', mode: 'center', location: 'Synthetic Centre, Room 3', status: 'active', capacity: 12, members: 12, nextSessionAt: iso(Date.now() + 3 * D), catchingUp: false, examOpen: false, canMove: false, reason: 'full', managed: true },
 { id: T.online, name: 'مجموعة الأونلاين', mode: 'online', location: '', status: 'active', capacity: null, members: 9, nextSessionAt: null, catchingUp: false, examOpen: false, canMove: true, reason: null, managed: true },
 { id: T.archived, name: 'Synthetic Archived Evening', mode: 'center', location: 'Synthetic Centre', status: 'archived', capacity: 12, members: 4, nextSessionAt: null, catchingUp: false, examOpen: false, canMove: false, reason: 'archived', managed: true },
 { id: T.other, name: 'Synthetic Group of another teacher', mode: 'online', location: '', status: 'active', capacity: null, members: 3, nextSessionAt: null, catchingUp: false, examOpen: false, canMove: true, reason: null, managed: false },
];
function seed() {
 const now = Date.now();
 const members = { [G.alg]: Array.from({ length: 14 }, (_, i) => ({ ...student(i), starts_at: iso(now - 90 * D), ends_at: i >= 12 ? iso(now - 10 * D) : null, eligible: true })), [G.old]: [] };
 const sessions = { [G.alg]: [{ id: uuid(1001), group_id: G.alg, title: 'Synthetic lesson 1', starts_at: iso(now + 2 * D), ends_at: iso(now + 2 * D + H), mode: 'center', location: '', join_url: '', instructions: '', cancelled: false, version: 1, attendance_state: 'draft' }], [G.old]: [] };
 return { groups: groups(), members, sessions, targets: targets() };
}
const fresh = () => ({ access: true, exams: [], mode: 'ok', refuse: null });
const S = { fail: {}, cmd: 'ok', posts: [], data: seed(), move: fresh() };
const reset = () => { S.fail = {}; S.cmd = 'ok'; S.posts = []; S.data = seed(); S.move = fresh(); };
const take = key => { if ((S.fail[key] || 0) > 0) { S.fail[key]--; return true; } return false; };
const PAGE = 25;
class Fail { constructor(status, reason) { this.status = status; this.reason = reason; } }
function view(body) {
 const { groupId, data: { section, page = 0 } } = body, now = Date.now(), g = S.data.groups[groupId];
 if (!g) throw new Fail(403);
 if (section === 'detail') return { group: g, schedules: [{ weekday: 3, time: '17:00', durationMinutes: 90 }], serverNow: iso(now) };
 if (section === 'sessions') return { rows: S.data.sessions[groupId].map(s => ({ ...s, state: 'upcoming' })), page, serverNow: iso(now), nextSession: null, catchingUp: false, hasMore: false };
 if (section === 'members') { const list = S.data.members[groupId]; return { rows: list.slice(page * PAGE, page * PAGE + PAGE), page, hasMore: list.length > (page + 1) * PAGE }; }
 if (section === 'history') return { rows: [], page, hasMore: false };
 if (section === 'move-targets') {
  if (take('move')) throw new Fail(S.fail.moveStatus || 503);
  const m = S.data.members[groupId].find(r => r.user_id === body.data.userId && r.ends_at == null); if (!m) throw new Fail(409);
  const rows = S.data.targets.filter(t => t.managed).map(({ managed, ...row }) => row);
  return { group: { id: g.id, version: g.version, status: g.status }, student: { userId: m.user_id, name: m.display_name, access: S.move.access }, rows: S.move.empty ? [] : rows, exams: S.move.exams, serverNow: iso(now) };
 }
 throw new Fail(400);
}
function command(body) {
 const { action, groupId, version, data } = body, g = S.data.groups[groupId];
 if (action !== 'transfer' || !g) throw new Fail(404);
 if (S.move.refuse) { const { status, reason, effect } = S.move.refuse; if (effect === 'full') { const t = S.data.targets.find(x => x.id === data.targetGroupId); t.canMove = false; t.reason = 'full'; t.members = t.capacity; } if (effect === 'archived') { const t = S.data.targets.find(x => x.id === data.targetGroupId); t.canMove = false; t.reason = 'archived'; t.status = 'archived'; } throw new Fail(status, reason); }
 if (S.move.mode === 'already') return { moved: true, already: true };
 if (version !== g.version) throw new Fail(409);
 const t = S.data.targets.find(x => x.id === data.targetGroupId);
 if (!t || !t.managed) throw new Fail(403, 'target_not_allowed');
 if (!t.canMove) throw new Fail(400, t.reason === 'full' ? 'full' : 'target_unavailable');
 const m = S.data.members[groupId].find(r => r.user_id === data.userId && r.ends_at == null); if (!m) throw new Fail(409);
 m.ends_at = iso(Date.now()); t.members++; g.version++;
 return { ...g, moved: true };
}

(async () => {
 const stubs = {
  '@/frontend/components/providers/use-loading-router': 'export const useLoadingRouter = () => ({ push(p) { location.assign(p); }, replace(p) { location.replace(p); }, refresh() { window.__refreshes = (window.__refreshes || 0) + 1; } });',
  'next/navigation': 'window.__refreshes = window.__refreshes || 0; export const usePathname = () => location.pathname; export const useRouter = () => ({ push(p) { location.assign(p); }, replace(p) { location.replace(p); }, refresh() { window.__refreshes++; } });',
  'next/link': 'import React from "react"; export default function Link({ href, children, onClick, ...rest }) { return React.createElement("a", { ...rest, href, onClick: e => { onClick && onClick(e); if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.shiftKey || e.button) return; e.preventDefault(); location.assign(href); } }, children); }',
  'next/image': 'import React from "react"; export default function Image({ unoptimized, fill, priority, ...p }) { return React.createElement("img", p); }',
  '@/shared/auth-config': 'export const isFirebaseStaging = () => true;',
  '@/frontend/components/providers/application-auth-provider': 'export const useApplicationAuth = () => ({ user: { fullName: "Synthetic Teacher", email: "synthetic.teacher@example.test", imageUrl: null, id: "u" }, openUserProfile() { window.__profileOpened = true; }, signOut: async () => { window.__signedOut = true; }, accountStatus: { loading: false } }); export const useWebsiteNavigation = () => ({ viewer: { id: "v", displayName: "Synthetic Viewer" }, organizations: [{ id: "00000000-0000-4000-8000-000000000050", name: "Synthetic space" }], staffOrganizationIds: ["00000000-0000-4000-8000-000000000050"] }); export const WebsiteNavigationProvider = ({ children }) => children;',
  '@/frontend/components/providers/v2-identity': 'import React from "react"; export const useUser = () => ({ user: { fullName: "Synthetic Teacher" } }); export const useClerk = () => ({ signOut() {} }); export const UserButton = () => React.createElement("span", { className: "h-9 w-9 rounded-full border-2 border-black" });',
 };
 const resolveAlias = p => { for (const c of [p + '.tsx', p + '.ts', path.join(p, 'index.tsx'), path.join(p, 'index.ts')]) if (fs.existsSync(c) && fs.statSync(c).isFile()) return c; return p; };
 await esbuild.build({ stdin: { contents: entry, resolveDir: process.cwd(), loader: 'tsx' }, bundle: true, outfile: path.join(out, 'app.js'), platform: 'browser', jsx: 'automatic', define: { 'process.env.NODE_ENV': '"development"' },
  plugins: [{ name: 'boundary', setup(b) {
   b.onResolve({ filter: /.*/ }, a => { if (stubs[a.path]) return { path: a.path, namespace: 'stub' }; if (a.path.startsWith('@/')) return { path: resolveAlias(path.resolve(a.path.slice(2))) }; });
   b.onLoad({ filter: /.*/, namespace: 'stub' }, a => ({ contents: stubs[a.path], loader: 'jsx', resolveDir: process.cwd() }));
  } }] });

 const requests = [];
 const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://localhost');
  const send = (value, status = 200) => { res.statusCode = status; res.setHeader('Content-Type', 'application/json'); res.setHeader('Cache-Control', 'no-store'); res.end(JSON.stringify(value)); };
  // Harness-only assets and controls: not part of the application, so they are not behind the middleware.
  if (url.pathname === '/__app.js') { res.setHeader('Content-Type', 'application/javascript'); return res.end(fs.readFileSync(path.join(out, 'app.js'))); }
  if (url.pathname === '/__style.css') { res.setHeader('Content-Type', 'text/css'); return res.end(css); }
  if (url.pathname.startsWith('/_next/static/media/')) { const f = path.join(mediaDir, path.basename(url.pathname)); if (!fs.existsSync(f)) { res.statusCode = 404; return res.end(); } res.setHeader('Content-Type', 'font/woff2'); return res.end(fs.readFileSync(f)); }
  if (url.pathname === '/__ctl') { const parts = []; req.on('data', c => parts.push(c)); req.on('end', () => { const b = JSON.parse(Buffer.concat(parts) || '{}'); if (b.reset) reset(); if (b.cmd) S.cmd = b.cmd; Object.assign(S.fail, b.fail || {}); Object.assign(S.move, b.move || {}); if (b.staff === false) S.data.groups[G.alg].staff = false; if (b.bump) S.data.groups[G.alg].version += b.bump; send({ posts: S.posts }); }); return; }
  if (url.pathname === '/__posts') return send(S.posts);
  // Everything else goes through the real middleware first.
  requests.push(req.method + ' ' + url.pathname);
  const decision = gate(url.pathname);
  if (decision.kind === 'json') return send({ error: 'This legacy workflow is unavailable in Firebase staging.' }, decision.status);
  if (decision.kind === 'redirect') { res.statusCode = 307; res.setHeader('Location', decision.location); return res.end(); }
  if (url.pathname === '/api/study-groups' && req.method === 'POST') {
   const parts = []; req.on('data', c => parts.push(c)); req.on('end', () => {
    const body = JSON.parse(Buffer.concat(parts)), change = body.action !== 'view';
    if (change) S.posts.push(body);
    // A reply that cannot be read is the app's "lost reply" (a destroyed socket would make Chromium send the request again by itself, which is not the app).
    if (change && S.move.mode === 'lost') { res.statusCode = 200; return res.end('<html>'); }
    try { send(change ? command(body) : view(body)); } catch (e) { if (e instanceof Fail) return send({ error: 'x', ...(e.reason ? { reason: e.reason } : {}) }, e.status); throw e; }
   }); return;
  }
  if (url.pathname === '/api/student-administration' && req.method === 'POST') return send({ rows: [{ id: uuid(101), name: 'Demo offering', course_title: 'Synthetic Maths', organization_name: 'Synthetic space', manage: true }] });
  if (url.pathname.startsWith('/api/')) { if (url.pathname === '/api/communications') return send({ rows: [], page: 0, unread: 0 }); if (url.pathname === '/api/user/status') return send({ user: { role: 'teacher' } }); return send({ error: 'harness: not served' }, 404); }
  res.setHeader('Content-Type', 'text/html; charset=utf-8'); res.setHeader('Cache-Control', 'no-store');
  res.end(`<!doctype html><html lang="en" data-lms-appearance><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Harness</title><link rel="stylesheet" href="/__style.css"></head><body class="${fontVars} font-sans"><div id="root"></div><script src="/__app.js"></script></body></html>`);
 });
 await new Promise(r => server.listen(0, '127.0.0.1', r));
 const origin = 'http://127.0.0.1:' + server.address().port;
 const ctl = body => fetch(origin + '/__ctl', { method: 'POST', body: JSON.stringify(body) }).then(r => r.json());
 const posts = () => fetch(origin + '/__posts').then(r => r.json());
 const browser = await chromium.launch({ headless: true, executablePath: process.env.LMS_CHROMIUM_EXECUTABLE });
 const errors = [], results = [], external = [];
 const phone = { width: 390, height: 844 }, desktop = { width: 1440, height: 900 };
 const open = async (viewport, pathAndQuery, { lang = 'en', theme = 'light' } = {}) => {
  const context = await browser.newContext({ viewport, locale: lang });
  await context.addInitScript(([l, t]) => { try { localStorage.setItem('edulabs-lms-language', l); localStorage.setItem('edulabs-lms-appearance', t); } catch {} }, [lang, theme]);
  const page = await context.newPage();
  // Names inside sentences are wrapped in Unicode isolates (so a Latin name in an Arabic line keeps its order); the words below are compared without them.
  const proto = Object.getPrototypeOf(page.locator('html')); if (!proto.__clean) { const inner = proto.innerText; proto.innerText = async function (...a) { return (await inner.apply(this, a)).replace(/[\u2066-\u2069]/g, ''); }; proto.__clean = true; }
  page.on('pageerror', e => { errors.push(e.message); console.error('PAGEERROR', e.message.slice(0, 300)); });
  page.on('console', m => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push(m.text()); });
  await page.route('**/*', r => { if (r.request().url().startsWith(origin)) return r.continue(); external.push(r.request().url()); return r.abort(); });
  await page.goto(origin + pathAndQuery);
  return { page, context };
 };
 const only = process.env.LMS_ONLY_STEPS ? new RegExp(process.env.LMS_ONLY_STEPS) : null;
 const step = async (name, fn) => { if (only && !only.test(name)) return; try { await ctl({ reset: true }); await fn(); results.push('PASS ' + name); console.log('PASS', name); } catch (e) { console.log('FAIL', name); throw e; } };
 // A dialog is fixed over the page: a viewport picture shows it, a full-page one does not.
 const shot = (page, name) => page.screenshot({ path: path.join(shots, name + '.png') });
 const lum = c => { const m = c.match(/\d+(\.\d+)?/g).map(Number).slice(0, 3).map(v => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }); return 0.2126 * m[0] + 0.7152 * m[1] + 0.0722 * m[2]; };
 const ratio = (a, b) => { const x = lum(a), y = lum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
 const contrastInDialog = page => page.evaluate(() => { const parse = c => { const m = c.match(/[0-9.]+/g).map(Number); return { r: m[0], g: m[1], b: m[2], a: m.length > 3 ? m[3] : 1 }; }; const effective = el => { const layers = []; for (let e = el; e; e = e.parentElement) { const c = parse(getComputedStyle(e).backgroundColor); if (c.a > 0) layers.push(c); if (c.a === 1) break; } let base = { r: 255, g: 255, b: 255 }; for (const l of layers.reverse()) base = { r: l.r * l.a + base.r * (1 - l.a), g: l.g * l.a + base.g * (1 - l.a), b: l.b * l.a + base.b * (1 - l.a) }; return 'rgb(' + base.r + ', ' + base.g + ', ' + base.b + ')'; }; return [...document.querySelectorAll('[role="dialog"] p, [role="dialog"] h2, [role="dialog"] span, [role="dialog"] button, [role="dialog"] li, [role="dialog"] label, [role="dialog"] textarea')].filter(e => [...e.childNodes].some(n => n.nodeType === 3 && n.textContent.trim())).map(e => ({ t: e.textContent.trim().slice(0, 24), color: getComputedStyle(e).color, back: effective(e) })); }).then(pairs => pairs.filter(p => ratio(p.color, p.back) < 4.5).map(p => `${p.t} ${p.color} on ${p.back}`));
 const smallTextInDialog = page => page.evaluate(() => { const bad = []; const w = document.createTreeWalker(document.querySelector('[role="dialog"]'), NodeFilter.SHOW_TEXT); let n; while ((n = w.nextNode())) { if (!n.textContent.trim()) continue; const s = parseFloat(getComputedStyle(n.parentElement).fontSize); if (s < 12 && !n.parentElement.closest('[aria-hidden="true"]')) bad.push(n.textContent.trim().slice(0, 30) + ':' + s); } return bad; });
 const smallTargetsInDialog = page => page.evaluate(() => [...document.querySelectorAll('[role="dialog"] button, [role="dialog"] input, [role="dialog"] textarea')].filter(e => { const r = e.getBoundingClientRect(); return r.width && (r.height < 43.5 || r.width < 43.5); }).map(e => (e.textContent || e.getAttribute('aria-label') || e.tagName).trim().slice(0, 30) + ':' + Math.round(e.getBoundingClientRect().width) + 'x' + Math.round(e.getBoundingClientRect().height)));
 const sideways = page => page.evaluate(() => { const d = document.querySelector('[role="dialog"]'); return { page: document.documentElement.scrollWidth > document.documentElement.clientWidth + 1, dialog: d.scrollWidth > d.clientWidth + 1 }; });
 const forbidden = /organi[sz]ation|tenant|\bslug\b|program(me)?s?\b|\bstages?\b|\bmodules?\b|\boffering|website studio|منظمة|مؤسسة|وحدة|برنامج|مرحلة/i;
 const dialogOf = page => page.getByRole('dialog');
 // However long the list, Move and Cancel are inside the screen and inside the dialog without scrolling it.
 const buttonsInView = async (page, size) => { const d = await dialogOf(page).boundingBox(), b = await dialogOf(page).locator('[data-confirm-move]').boundingBox(), c = await dialogOf(page).locator('[data-close-move]').boundingBox(); for (const x of [b, c]) { assert.ok(x.y >= d.y && x.y + x.height <= d.y + d.height + 1, 'inside the dialog: ' + JSON.stringify([x, d])); assert.ok(x.y + x.height <= size.height + 1, 'inside the screen'); } };
 // Opens a Group's Students tab and the move dialog of one student; the list is read when the dialog opens.
 const openMove = async (page, userId = uuid(6000)) => {
  await page.locator('[data-tab="students"]').click(); await page.locator('[data-group-students] [data-student]').first().waitFor();
  await page.locator(`[data-student="${userId}"] [data-student-menu]`).click(); await page.locator('[data-move-student]').click();
  await page.locator('[data-move-form], [data-state="error"], [data-state="loading"]').first().waitFor();
 };
 const ready = async page => { await page.locator('[data-move-targets], [data-move-none], [data-move-no-access], [data-state="error"]').first().waitFor(); };
 const names = page => page.locator('[data-move-target] [data-move-name]').evaluateAll(es => es.map(e => e.textContent));

 // ------------------------------------------------------------------ the real middleware in front of the harness
 let probes = 0;
 await step('Middleware: the Group page and the one Groups endpoint are reachable; nothing new is', async () => {
  const get = (p, init) => fetch(origin + p, { redirect: 'manual', ...init });
  assert.equal((await get('/teacher/groups/' + G.alg)).status, 200);
  for (const bad of ['/teacher/groups/' + G.alg + '/move', '/teacher/groups/' + G.alg + '/students/' + uuid(6000) + '/move']) { const r = await get(bad); assert.equal(r.status, 307, bad); assert.equal(r.headers.get('location'), '/unavailable', bad); }
  for (const api of ['/api/study-groups/move', '/api/teacher/move-student']) assert.equal((await get(api)).status, 503, api);
  assert.equal((await get('/api/study-groups', { method: 'POST', body: JSON.stringify({ action: 'view', groupId: G.alg, data: { section: 'move-targets', userId: uuid(6000) } }) })).status, 200);
  probes = requests.length;
 });

 // ------------------------------------------------------------------ the move, end to end
 await step('Move, English desktop: two menu items, only the Groups the database lists, full and archived shown with their reason, Move waits for a choice, then sends the version the read gave', async () => {
  await ctl({ bump: 1 }); // another teacher changed this Group after this page read it: the page's version (3) is stale, the dialog's read (4) is not
  const { page, context } = await open(desktop, '/teacher/groups/' + G.alg);
  await page.locator('[data-tab="students"]').click(); await page.locator('[data-group-students] [data-student]').first().waitFor();
  const menu = page.locator(`[data-student="${uuid(6000)}"] [data-student-menu]`);
  assert.equal(await menu.getAttribute('aria-label'), 'Actions for Synthetic student 1'); await menu.click();
  assert.deepEqual(await page.locator('[role="menuitem"]').allInnerTexts(), ['Move to another Group', 'Remove'], 'Move first, Remove (the dangerous one) last');
  await page.locator('[data-move-student]').click(); await ready(page);
  const dialog = dialogOf(page);
  assert.equal(await dialog.locator('h2').innerText(), 'Move to another Group');
  assert.match(await dialog.innerText(), /Choose the Group Synthetic student 1 moves to\. Only Groups of this course that you manage are listed\./);
  assert.deepEqual(await names(page), ['Synthetic Evening Group', 'Synthetic Full Group', 'مجموعة الأونلاين', 'Synthetic Archived Evening'], 'exactly what the database listed, in its order; the other teacher\'s Group is not there, not even disabled');
  assert.doesNotMatch(await dialog.innerText(), /another teacher/);
  const evening = dialog.locator(`[data-move-target="${T.evening}"]`), full = dialog.locator(`[data-move-target="${T.full}"]`), online = dialog.locator(`[data-move-target="${T.online}"]`), archived = dialog.locator(`[data-move-target="${T.archived}"]`);
  const e = await evening.innerText(); assert.match(e, /Synthetic Centre, Room 2/); assert.match(e, /Next:\s*\S+/); assert.match(e, /9 of 20 students/); assert.match(e, /Exam open now/, 'a target whose window is open now is marked');
  assert.equal(await dialog.locator('[data-move-exam-warning]').count(), 0, 'no exam is open for this student: no warning');
  const o = await online.innerText(); assert.match(o, /Online/); assert.match(o, /9 students/, 'no limit: the number only'); assert.doesNotMatch(o, /Exam open now/);
  assert.equal(await full.getAttribute('aria-disabled'), 'true'); assert.match(await full.innerText(), /Full/); assert.match(await full.innerText(), /12 of 12 students/);
  assert.equal(await archived.getAttribute('aria-disabled'), 'true'); assert.match(await archived.innerText(), /Archived/); assert.match(await archived.innerText(), /No upcoming Session/);
  assert.match(await dialog.locator('[data-move-effects]').innerText(), /Past attendance and reports stay with the old Group\..*Homework does not change\. Synthetic student 1 is not sent a notice about the move\./);
  const move = dialog.locator('[data-confirm-move]'); assert.equal(await move.isDisabled(), true, 'nothing chosen yet');
  await full.click({ force: true }); assert.equal(await full.getAttribute('aria-checked'), 'false'); assert.equal(await move.isDisabled(), true, 'a full Group cannot be chosen');
  await archived.click({ force: true }); assert.equal(await archived.getAttribute('aria-checked'), 'false'); assert.equal(await move.isDisabled(), true);
  await buttonsInView(page, desktop); assert.ok(await dialog.evaluate(d => d.scrollHeight > d.clientHeight), 'this dialog is taller than its box, so the sticky footer is what is being tested');
  await shot(page, 'move-dialog-en-1440');
  await evening.click(); assert.equal(await evening.getAttribute('aria-checked'), 'true'); assert.equal(await move.isDisabled(), false);
  await dialog.locator('[data-move-reason]').fill('   Moved for the evening timetable  ');
  assert.equal((await posts()).length, 0, 'nothing is sent before Move');
  await move.click(); await dialog.waitFor({ state: 'detached' });
  const sent = await posts(); assert.equal(sent.length, 1);
  assert.deepEqual(sent[0], { action: 'transfer', groupId: G.alg, version: 4, data: { userId: uuid(6000), targetGroupId: T.evening, reason: 'Moved for the evening timetable' } }, 'the version of the dialog\'s read, the chosen Group, the trimmed reason');
  const done = page.locator('[data-move-done]'); await done.waitFor(); assert.equal(await done.getAttribute('data-move-done'), 'moved');
  assert.equal(await done.innerText(), 'Synthetic student 1 moved to Synthetic Evening Group.');
  await page.waitForFunction(id => !document.querySelector(`[data-student="${id}"]`), uuid(6000));
  assert.equal(await page.evaluate(() => document.activeElement?.hasAttribute('data-move-done')), true, 'the keyboard\'s place is the line that says where they went');
  assert.match(await page.locator('[data-students-total]').innerText(), /11 of 20 students/, 'the list follows');
  await shot(page, 'move-done-en-1440'); assert.doesNotMatch(await page.locator('main').innerText(), forbidden); await context.close();
 });
 await step('Move without a reason sends none; Cancel and Escape send nothing and give the focus back', async () => {
  const { page, context } = await open(desktop, '/teacher/groups/' + G.alg); await openMove(page, uuid(6001)); await ready(page);
  await dialogOf(page).locator(`[data-move-target="${T.online}"]`).click(); await dialogOf(page).locator('[data-confirm-move]').click(); await dialogOf(page).waitFor({ state: 'detached' });
  assert.deepEqual((await posts()).map(p => p.data), [{ userId: uuid(6001), targetGroupId: T.online }], 'no reason key at all');
  assert.equal(await page.locator('[data-move-done]').innerText(), 'Synthetic student 2 moved to مجموعة الأونلاين.');
  await openMove(page, uuid(6002)); await ready(page); await dialogOf(page).locator(`[data-move-target="${T.evening}"]`).click(); await dialogOf(page).locator('[data-close-move]').click(); await dialogOf(page).waitFor({ state: 'detached' });
  await openMove(page, uuid(6002)); await ready(page); await page.keyboard.press('Escape'); await dialogOf(page).waitFor({ state: 'detached' });
  assert.equal((await posts()).length, 1, 'only the one move was ever sent');
  await page.waitForFunction(() => document.activeElement?.hasAttribute('data-student-menu'), null, { timeout: 3000 }).catch(() => {}); const back = await page.evaluate(() => document.activeElement?.outerHTML.slice(0, 120)); assert.match(back, /data-student-menu/, 'the menu button of the row has the focus again: ' + back);
  await context.close();
 });
 await step('Move by keyboard: one tab stop, the arrows skip a Group that cannot take the student, Space chooses, Enter in the reason does not send', async () => {
  const { page, context } = await open(desktop, '/teacher/groups/' + G.alg); await openMove(page); await ready(page);
  const dialog = dialogOf(page), tabs = await dialog.locator('[data-move-target]').evaluateAll(es => es.map(e => e.tabIndex));
  assert.deepEqual(tabs, [0, -1, -1, -1], 'the first Group that can take the student is the one tab stop');
  await dialog.locator(`[data-move-target="${T.evening}"]`).focus(); await page.keyboard.press('ArrowDown');
  assert.equal(await page.evaluate(() => document.activeElement.getAttribute('data-move-target')), T.online, 'down skips the full Group'); assert.equal(await dialog.locator(`[data-move-target="${T.online}"]`).getAttribute('aria-checked'), 'true');
  await page.keyboard.press('ArrowDown'); assert.equal(await page.evaluate(() => document.activeElement.getAttribute('data-move-target')), T.evening, 'and wraps round');
  await page.keyboard.press('ArrowUp'); assert.equal(await page.evaluate(() => document.activeElement.getAttribute('data-move-target')), T.online);
  assert.deepEqual(await dialog.locator('[data-move-target]').evaluateAll(es => es.map(e => e.tabIndex)), [-1, -1, 0, -1], 'the chosen one is the tab stop');
  await dialog.locator('[data-move-reason]').fill('x'); await dialog.locator('[data-move-reason]').press('Enter'); assert.equal((await posts()).length, 0, 'Enter in the reason is a new line, not a send');
  await dialog.locator(`[data-move-target="${T.evening}"]`).focus(); await page.keyboard.press('Space'); assert.equal(await dialog.locator(`[data-move-target="${T.evening}"]`).getAttribute('aria-checked'), 'true');
  await context.close();
 });
 await step('Exam warning: an open window or a try in progress is named, says what happens, and never blocks the move', async () => {
  await ctl({ move: { exams: [{ id: uuid(300), title: 'Magnetism unit test', sourceOpen: true, tryInProgress: true }, { id: uuid(301), title: 'Waves quiz', sourceOpen: true, tryInProgress: false }] } });
  const { page, context } = await open(desktop, '/teacher/groups/' + G.alg); await openMove(page); await ready(page);
  const dialog = dialogOf(page), warning = dialog.locator('[data-move-exam-warning]');
  assert.equal(await warning.count(), 1); const w = await warning.innerText();
  assert.match(w, /An exam is open for Synthetic student 1/); assert.match(w, /Magnetism unit test: Synthetic student 1 has a try in progress\. It keeps its own deadline\./);
  assert.match(w, /Waves quiz: Its window is open now in this Group\. If Synthetic student 1 has not started, they follow the new Group's window\./);
  assert.equal(await warning.getAttribute('role'), 'note'); await shot(page, 'move-exam-warning-en-1440');
  await dialog.locator(`[data-move-target="${T.evening}"]`).click(); await dialog.locator('[data-confirm-move]').click(); await dialog.waitFor({ state: 'detached' });
  assert.equal((await posts()).length, 1, 'the warning did not stop the move'); await page.locator('[data-move-done]').waitFor(); await context.close();
 });
 await step('Move states: nothing to move to, no access any more, a failed read with Try again, a 403 with no retry, the student already gone', async () => {
  await ctl({ move: { empty: true } }); let { page, context } = await open(desktop, '/teacher/groups/' + G.alg); await openMove(page); await ready(page);
  assert.match(await dialogOf(page).locator('[data-move-none]').innerText(), /You do not manage another Group of this course, so Synthetic student 1 has nowhere to move\./);
  assert.equal(await dialogOf(page).locator('[data-confirm-move]').count(), 0, 'no Move button'); assert.equal(await dialogOf(page).locator('[data-move-targets]').count(), 0); await shot(page, 'move-none-en-1440'); await context.close();
  await ctl({ reset: true, move: { access: false, exams: [{ id: uuid(300), title: 'Magnetism unit test', sourceOpen: true, tryInProgress: true }] } }); ({ page, context } = await open(desktop, '/teacher/groups/' + G.alg)); await openMove(page); await ready(page);
  assert.match(await dialogOf(page).locator('[data-move-no-access]').innerText(), /Synthetic student 1 no longer has access to this course, so they can't be moved\./);
  assert.equal(await dialogOf(page).locator('[data-move-target]').count(), 0, 'said before anything is tried'); assert.equal(await dialogOf(page).locator('[data-confirm-move]').count(), 0); assert.equal(await dialogOf(page).locator('[data-move-exam-warning]').count(), 0); await context.close();
  await ctl({ reset: true, fail: { move: 1 } }); ({ page, context } = await open(desktop, '/teacher/groups/' + G.alg)); await openMove(page); await ready(page);
  assert.match(await dialogOf(page).locator('[role="alert"]').innerText(), /could not load|unavailable|try again/i); assert.equal(await dialogOf(page).locator('[data-move-target]').count(), 0, 'an unknown is not an empty list'); await shot(page, 'move-read-failed-en-1440');
  await dialogOf(page).getByRole('button', { name: 'Try again' }).click(); await page.locator('[data-move-targets]').waitFor(); assert.equal(await dialogOf(page).locator('[data-move-target]').count(), 4); await context.close();
  await ctl({ reset: true, fail: { move: 1, moveStatus: 403 } }); ({ page, context } = await open(desktop, '/teacher/groups/' + G.alg)); await openMove(page); await ready(page);
  assert.match(await dialogOf(page).locator('[role="alert"]').innerText(), /do not have access/); assert.equal(await dialogOf(page).getByRole('button', { name: /Try again|Reload/ }).count(), 0, 'a 403 has no retry'); await context.close();
  await ctl({ reset: true, fail: { move: 1, moveStatus: 409 } }); ({ page, context } = await open(desktop, '/teacher/groups/' + G.alg)); await openMove(page); await ready(page);
  assert.match(await dialogOf(page).locator('[role="alert"]').innerText(), /changed while you were looking at it/); await dialogOf(page).getByRole('button', { name: 'Reload' }).click(); await dialogOf(page).waitFor({ state: 'detached' });
  assert.equal(await page.locator('[data-group-students] [data-student]').first().isVisible(), true, 'Reload closes the dialog and reads the Group again'); await context.close();
 });
 await step('Move refusals: each has its own sentence; a Group that filled up is read again and cannot be chosen; Reload where the Groups changed; a lost reply is not retried', async () => {
  const choose = async (page, id = T.evening) => { await openMove(page); await ready(page); await dialogOf(page).locator(`[data-move-target="${id}"]`).click(); await dialogOf(page).locator('[data-confirm-move]').click(); };
  const cases = [
   ['full', { status: 400, reason: 'full', effect: 'full' }, /That Group is full\. Raise its capacity on its Details tab, or pick another Group\./],
   ['target_unavailable', { status: 400, reason: 'target_unavailable', effect: 'archived' }, /That Group is archived or belongs to another run of the course, so Synthetic student 1 can't move there\./],
   ['target_not_allowed', { status: 403, reason: 'target_not_allowed' }, /You can't move students into that Group\. Only a teacher of both Groups can do this\./],
   ['no_access', { status: 400, reason: 'no_access' }, /Synthetic student 1 no longer has access to this course, so they can't be moved\./],
  ];
  for (const [reason, refuse, words] of cases) {
   await ctl({ reset: true, move: { refuse } }); const { page, context } = await open(desktop, '/teacher/groups/' + G.alg); await choose(page);
   const alert = dialogOf(page).locator('[data-move-error]'); await alert.waitFor(); assert.equal(await alert.getAttribute('data-move-error'), reason); assert.match(await alert.innerText(), words, reason);
   assert.equal(await dialogOf(page).count(), 1, 'the dialog stays open so another Group can be chosen'); assert.equal((await posts()).length, 1);
   { const a = await alert.boundingBox(), f = await dialogOf(page).locator('[data-confirm-move]').boundingBox(), d = await dialogOf(page).boundingBox(); assert.ok(a.y >= d.y && a.y + a.height <= f.y + 1, 'the refusal is on screen, above the buttons, without scrolling: ' + JSON.stringify([a, f, d])); }
   if (refuse.effect) { await page.waitForFunction(() => !document.querySelector('[data-move-target][aria-checked="true"]')); assert.equal(await dialogOf(page).locator(`[data-move-target="${T.evening}"]`).getAttribute('aria-disabled'), 'true', 'the list was read again: that Group now says so'); assert.equal(await dialogOf(page).locator('[data-confirm-move]').isDisabled(), true, 'and is no longer the choice'); }
   if (reason === 'full') await shot(page, 'move-refused-full-en-1440');
   await context.close();
  }
  await ctl({ reset: true, move: { refuse: { status: 409 } } }); let { page, context } = await open(desktop, '/teacher/groups/' + G.alg); await choose(page);
  assert.match(await dialogOf(page).locator('[data-move-error="changed"]').innerText(), /Synthetic student 1's Groups changed while you were choosing\. Reload and try again\./);
  await dialogOf(page).locator('[data-move-error]').getByRole('button', { name: 'Reload' }).click(); await dialogOf(page).waitFor({ state: 'detached' }); await context.close();
  await ctl({ reset: true, move: { mode: 'lost' } }); ({ page, context } = await open(desktop, '/teacher/groups/' + G.alg)); await choose(page);
  assert.match(await dialogOf(page).locator('[role="alert"]').innerText(), /did not get a reply, so we cannot tell whether it went through\. Reload to check before trying again\./, 'the outcome is unknown, and says so'); assert.equal((await posts()).length, 1, 'never sent again by itself');
  await dialogOf(page).locator('[role="alert"]').getByRole('button', { name: 'Reload' }).click(); await dialogOf(page).waitFor({ state: 'detached' }); await context.close();
  await ctl({ reset: true, move: { mode: 'already' } }); ({ page, context } = await open(desktop, '/teacher/groups/' + G.alg)); await choose(page);
  await dialogOf(page).waitFor({ state: 'detached' }); const done = page.locator('[data-move-done]'); await done.waitFor(); assert.equal(await done.getAttribute('data-move-done'), 'already');
  assert.equal(await done.innerText(), 'Synthetic student 1 is already in that Group.', 'a repeated move is a success, not an error'); assert.equal(await page.locator('[data-move-error]').count(), 0); await context.close();
 });
 await step('Who is offered the move: staff of an active Group only', async () => {
  await ctl({ staff: false }); let { page, context } = await open(desktop, '/teacher/groups/' + G.alg); await page.locator('[data-tab="students"]').click(); await page.locator('[data-group-students] [data-student]').first().waitFor();
  assert.equal(await page.locator('[data-student-menu]').count(), 0, 'a viewer who is not staff has no menu'); assert.equal(await page.locator('[data-move-student]').count(), 0); await context.close();
  await ctl({ reset: true }); ({ page, context } = await open(desktop, '/teacher/groups/' + G.old)); await page.locator('[data-tab="students"]').click(); await page.locator('[data-group-students]').waitFor();
  assert.equal(await page.locator('[data-student-menu]').count(), 0, 'an archived Group cannot change'); await context.close();
 });
 await step('Move on a phone, English and Arabic: a sheet that fits, targets and buttons of 44 px, text of 12 px, no sideways scroll, mirrored, Arabic words', async () => {
  await ctl({ move: { exams: [{ id: uuid(300), title: 'Magnetism unit test', sourceOpen: true, tryInProgress: true }] } });
  for (const lang of ['en', 'ar']) {
   const { page, context } = await open(phone, '/teacher/groups/' + G.alg, { lang }); await openMove(page); await ready(page);
   const dialog = dialogOf(page), box = await dialog.boundingBox();
   assert.ok(box.y >= 0 && box.y + box.height <= phone.height + 1, 'the sheet is inside the screen: ' + JSON.stringify(box)); assert.ok(box.width <= phone.width + 1);
   assert.deepEqual(await sideways(page), { page: false, dialog: false }, 'no sideways scroll ' + lang);
   assert.deepEqual(await smallTargetsInDialog(page), [], '44px targets ' + lang); assert.deepEqual(await smallTextInDialog(page), [], 'text of 12px ' + lang);
   const text = await dialog.innerText(); assert.doesNotMatch(text, forbidden);
   if (lang === 'ar') {
    assert.equal(await page.locator('html').getAttribute('dir'), 'rtl');
    for (const words of [/نقل إلى مجموعة أخرى/, /النقل إلى/, /ممتلئة/, /مؤرشفة/, /اختبار مفتوح الآن/, /يوجد اختبار مفتوح لـ/, /السبب \(اختياري\)/, /لا يُرسَل إلى/, /نقل/]) assert.match(text, words, String(words));
    const radio = await dialog.locator('[data-move-target]').first().boundingBox(), mark = await dialog.locator('[data-move-target] .d-choice-mark').first().boundingBox(); assert.ok(mark.x > radio.x + radio.width / 2, 'the round mark is at the start of the line, on the right in Arabic');
   } else for (const words of [/Move to another Group/, /Move to/, /Full/, /Archived/, /Exam open now/, /Reason \(optional\)/]) assert.match(text, words, String(words));
   await buttonsInView(page, phone);
   await shot(page, `move-dialog-${lang}-390`);
   await dialog.locator(`[data-move-target="${T.evening}"]`).click(); await dialog.locator('[data-move-reason]').fill(lang === 'ar' ? 'انتقل إلى الموعد المسائي' : 'x'); await shot(page, `move-dialog-chosen-${lang}-390`);
   await dialog.locator('[data-confirm-move]').click(); await dialog.waitFor({ state: 'detached' }); await page.locator('[data-move-done]').waitFor();
   if (lang === 'ar') assert.match(await page.locator('[data-move-done]').innerText(), /^نُقل Synthetic student 1 إلى Synthetic Evening Group\.$/);
   assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1), true, 'no sideways scroll on the page ' + lang); await shot(page, `move-done-${lang}-390`);
   await context.close(); await ctl({ reset: true, move: { exams: [{ id: uuid(300), title: 'Magnetism unit test', sourceOpen: true, tryInProgress: true }] } });
  }
 });
 await step('Move, dark: readable on both widths and in both looks', async () => {
  await ctl({ move: { exams: [{ id: uuid(300), title: 'Magnetism unit test', sourceOpen: true, tryInProgress: true }] } });
  for (const [vp, tag] of [[desktop, '1440'], [phone, '390']]) for (const look of ['classic', 'new']) {
   const { page, context } = await open(vp, '/teacher/groups/' + G.alg + '?design=' + look, { theme: 'dark' }); await page.waitForFunction(() => document.documentElement.classList.contains('dark')); await openMove(page); await ready(page);
   await dialogOf(page).locator(`[data-move-target="${T.evening}"]`).click(); assert.deepEqual(await contrastInDialog(page), [], `contrast at least 4.5:1 ${look} ${tag}`); await shot(page, `move-dialog-dark-${look}-${tag}`); await context.close();
  }
 });

 if (process.env.LMS_MATRIX) await step('Screen matrix: every look, theme, language and width, measured', async () => {
  const withLook = (p, look) => p + (p.includes('?') ? '&' : '?') + 'design=' + look;
  const findings = await shootMatrix({ label: 'move-student', open: ({ viewport, lang, theme, look, target }) => open(viewport, withLook(target, look), { lang, theme }), screens: [
   { name: 'move-student-dialog', target: '/teacher/groups/' + G.alg, ready: '[data-tab="students"]', act: async page => { await openMove(page); await ready(page); await dialogOf(page).locator(`[data-move-target="${T.evening}"]`).click(); } },
  ] });
  assert.deepEqual(findings, []);
 });

 await browser.close(); server.close();
 assert.deepEqual(errors, [], 'no uncaught or console errors');
 assert.deepEqual(external, [], 'no external requests');
 const apis = [...new Set(requests.slice(probes).filter(r => /\/api\//.test(r)))].sort();
 assert.deepEqual(apis.filter(r => !/\/api\/(study-groups|student-administration|communications|user\/status)$/.test(r)), [], 'the dialog calls no other API: ' + apis.join(', '));
 console.log(`Teacher move-student browser checks passed: ${results.length} groups (real middleware, synthetic loopback data, not provider E2E). Screenshots: ${shots}`);
})().catch(e => { console.error(e); process.exit(1); });
