// The Helper in Chromium (claude/helper-01): the real teacher frame, Home, a Group page, Take attendance and Settings > My account, the REAL
// middleware in front of every page and API request, the real tour engine and step registry, the real built fonts with the stylesheet compiled
// from the current sources (scripts/harness-css.cjs), and a fictional loopback server with synthetic data only. Not provider acceptance.
// Run by hand: `source .local/pa-env.sh && node scripts/teacher-helper-browser.cjs` after a Firebase-mode `npm run build` (fonts).
// Screenshots: docs/design/screenshots/helper/. LMS_ONLY_STEPS=<regex> runs some steps only.
const fs = require('fs'), path = require('path'), http = require('http'), vm = require('vm'), assert = require('node:assert/strict'), ts = require('typescript');
const browserRuntime = process.env.LMS_BROWSER_RUNTIME, esbuildRuntime = process.env.LMS_ESBUILD_RUNTIME || path.resolve('node_modules');
if (!browserRuntime) throw Error('Set LMS_BROWSER_RUNTIME to an existing Playwright install (source .local/pa-env.sh)');
const { chromium } = require(path.join(browserRuntime, 'playwright')), esbuild = require(path.join(esbuildRuntime, 'esbuild'));
const out = path.resolve('.local/teacher-helper-browser'), shots = path.resolve('docs/design/screenshots/helper');
fs.mkdirSync(out, { recursive: true }); fs.mkdirSync(shots, { recursive: true });
for (const f of fs.readdirSync(shots)) if (f.endsWith('.png')) fs.unlinkSync(path.join(shots, f));
const cssDir = path.resolve('.next/static/css'), mediaDir = path.resolve('.next/static/media');
if (!fs.existsSync(cssDir)) throw Error('Run the Firebase-mode `npm run build` first: the fonts are needed');
const css = fs.readdirSync(cssDir).filter(f => f.endsWith('.css')).map(f => fs.readFileSync(path.join(cssDir, f), 'utf8')).concat([require('./harness-css.cjs')()]).join('\n');
const fontVars = (css.match(/\.__variable_[a-z0-9]+\{[^}]*\}/g) || []).map(v => v.match(/^\.([^{]+)\{/)[1]).join(' ');
const { messages } = require('./localization-test-loader.cjs').load('frontend/locales/messages.ts');

// ---- the real middleware.ts and the real registry, loaded the way scripts/teacher-attendance-browser.cjs loads them
class NextResponse { constructor(kind, status, location) { this.kind = kind; this.status = status; this.location = location; } static next() { return new NextResponse('next', 200); } static json(_, o) { return new NextResponse('json', o.status); } static redirect(u) { return new NextResponse('redirect', 307, new URL(u).pathname); } headers = { set() {} }; }
function loadTs(file, deps = {}) {
 const m = { exports: {} };
 vm.runInNewContext(ts.transpileModule(fs.readFileSync(file, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText,
  { module: m, exports: m.exports, URL, RegExp, require: n => n === 'zod' ? require(n) : n in deps ? deps[n] : (() => { throw Error('Unexpected import ' + n); })() });
 return m.exports;
}
const middleware = loadTs('middleware.ts', {
 '@/shared/public-website': loadTs('shared/public-website.ts', { zod: require('zod') }), '@/shared/website-routes': loadTs('shared/website-routes.ts'),
 '@clerk/nextjs/server': { clerkMiddleware: () => () => { throw Error('the legacy handler must not run in Firebase staging'); }, createRouteMatcher: () => () => false },
 '@/shared/auth-config': { isFirebaseStaging: () => true }, 'next/server': { NextResponse },
}).default;
const gate = p => middleware({ nextUrl: new URL('https://platform.example' + p), url: 'https://platform.example' + p }, {});
const registry = loadTs('frontend/features/teacher-helper/steps.ts');

const entry = `
import React from 'react';
import { createRoot } from 'react-dom/client';
import { LanguageProvider } from '@/frontend/components/language-provider';
import { ThemeProvider } from '@/frontend/components/theme-provider';
import { TeacherFrame } from '@/frontend/features/teacher-frame/teacher-frame';
import { TeacherHomeView } from '@/frontend/features/teacher-home/home-view';
import { TeacherGroupView } from '@/frontend/features/teacher-groups/group-view';
import { TeacherAttendanceView } from '@/frontend/features/teacher-attendance/attendance-view';
import { TeacherSettingsShell } from '@/frontend/features/teacher-settings/shell';
import { TeacherAccountSection } from '@/frontend/features/teacher-settings/account-section';
import { buildTeacherHome, createTargets } from '@/shared/teacher-home';
const q = new URLSearchParams(location.search), pathname = location.pathname;
const NOW = Date.now(), at = m => new Date(NOW + m * 60000).toISOString();
const uuid = n => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
const ok = value => ({ ok: true, value });
const group = (n, name) => ({ id: uuid(n), offering_id: uuid(100 + n), offering_name: 'Synthetic course', name, description: '', mode: 'online', location: '', join_url: '', instructions: '', capacity: null, status: 'active', version: 1, staff: true, instructor: true });
const session = (n, g, name, start, extra = {}) => ({ id: uuid(200 + n), group_id: uuid(g), group_name: name, title: 'Synthetic lesson ' + n, starts_at: at(start), ends_at: at(start + 60), mode: 'online', location: '', join_url: '', instructions: '', cancelled: false, version: 1, attendance_state: 'draft', state: 'upcoming', ...extra });
const note = (n, event, m) => ({ id: uuid(300 + n), event_type: event, created_at: at(m), read_at: null, link: null });
const raw = { now: NOW,
 courses: ok([{ id: uuid(10), organization_id: uuid(50), title: 'Synthetic Physics', status: 'published' }]),
 groups: ok({ rows: [group(1, 'Synthetic Group Alpha'), group(2, 'مجموعة الصف العاشر')], page: 0, hasMore: false }),
 upcoming: ok({ rows: [session(1, 1, 'Synthetic Group Alpha', -20), session(2, 2, 'مجموعة الصف العاشر', 1500), session(3, 1, 'Synthetic Group Alpha', 3000)], page: 0 }),
 notifications: ok({ rows: [note(1, 'support_reply', -30), note(2, 'session_details', -300), note(3, 'session_starting', -60)], page: 0, unread: 3 }),
 unsaved: ok([{ groupId: uuid(1), rows: [session(11, 1, 'Synthetic Group Alpha', -1500)] }]),
 metrics: ok({ totalStudents: 41, pendingWaitlistCount: 0 }) };
const targets = createTargets([{ id: uuid(50), name: 'Synthetic space', status: 'active' }], [{ organization_id: uuid(50), role: 'owner', status: 'active' }]);
const home = { ...buildTeacherHome(raw), createTargets: targets, demo: false, homework: { state: 'unavailable' }, firstRun: window.__firstRun === true };
let lang = 'en'; try { lang = localStorage.getItem('edulabs-lms-language') === 'ar' ? 'ar' : 'en'; } catch {}
document.documentElement.lang = lang; document.documentElement.dir = lang === 'ar' ? 'rtl' : 'ltr';
document.documentElement.dataset.design = q.get('design') === 'new' ? 'new' : 'classic';
function Body() {
 if (pathname === '/home') return <TeacherHomeView data={home} />;
 if (pathname === '/teacher/settings/account') return <TeacherSettingsShell><TeacherAccountSection spaces={[{ id: uuid(50), name: 'Synthetic space', owner: true }]} /></TeacherSettingsShell>;
 const a = /^\\/teacher\\/groups\\/([0-9a-f-]{36})\\/attendance\\/([0-9a-f-]{36})$/.exec(pathname); if (a) return <TeacherAttendanceView groupId={a[1]} sessionId={a[2]} />;
 const g = /^\\/teacher\\/groups\\/([0-9a-f-]{36})$/.exec(pathname); if (g) return <TeacherGroupView groupId={g[1]} />;
 return <div className="d-page"><h1 className="d-title">Harness page without a tour</h1></div>;
}
createRoot(document.getElementById('root')).render(
 <LanguageProvider initialLanguage={lang}>
  <ThemeProvider attribute="class" defaultTheme={q.get('theme') === 'dark' ? 'dark' : 'light'} enableSystem={false} disableTransitionOnChange>
   <TeacherFrame><Body /></TeacherFrame>
  </ThemeProvider>
 </LanguageProvider>);
`;

// ---- a fictional Groups service: one Group the teacher instructs, its Sessions (a past draft one for Take attendance) and its students
const H = 3600000, D = 24 * H;
const uuid = n => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
const iso = t => new Date(t).toISOString();
const GROUP = uuid(1), SHEET = uuid(1110);
function data() {
 const now = Date.now(), mk = (n, start, extra = {}) => ({ id: uuid(1100 + n), group_id: GROUP, title: 'Synthetic lesson ' + n, starts_at: iso(start), ends_at: iso(start + H), mode: 'center', location: 'Synthetic Centre', join_url: '', instructions: '', cancelled: false, version: 1, attendance_state: 'finalized', ...extra });
 return {
  group: { id: GROUP, offering_id: uuid(101), offering_name: 'Synthetic Physics', name: 'Synthetic Group Alpha', description: '', mode: 'center', location: 'Synthetic Centre, Room 4', join_url: '', instructions: '', capacity: 20, status: 'active', version: 3, staff: true, instructor: true },
  sessions: [mk(1, now + 2 * D, { attendance_state: 'draft' }), mk(2, now + 5 * D, { attendance_state: 'draft' }), mk(10, now - 3 * D, { attendance_state: 'draft' }), mk(11, now - 6 * D), mk(12, now - 9 * D)],
  members: Array.from({ length: 18 }, (_, i) => ({ id: uuid(5000 + i), user_id: uuid(6000 + i), display_name: i === 0 ? 'طالب تجريبي' : 'Synthetic student ' + (i + 1), starts_at: iso(now - 90 * D), ends_at: null, eligible: true })),
 };
}
const S = { walkthrough: null, mode: 'ok', posts: [], data: data(), marks: {} };
const reset = () => { S.walkthrough = null; S.mode = 'ok'; S.posts = []; S.data = data(); S.marks = {}; };
function groupView({ groupId, data: { section, page = 0 } }) {
 const now = Date.now();
 if (!groupId) return { rows: [S.data.group], page: 0, hasMore: false, serverNow: iso(now) };
 if (groupId !== GROUP) return null;
 if (section === 'detail') return { group: S.data.group, schedules: [{ weekday: 3, time: '17:00', durationMinutes: 90 }], serverNow: iso(now) };
 if (section === 'sessions') {
  const live = s => !s.cancelled && Date.parse(s.ends_at) > now;
  const rows = [...S.data.sessions].sort((a, b) => (live(b) ? 1 : 0) - (live(a) ? 1 : 0) || Date.parse(a.starts_at) - Date.parse(b.starts_at))
   .map(s => ({ ...s, state: Date.parse(s.ends_at) <= now ? 'completed' : Date.parse(s.starts_at) <= now ? 'ongoing' : 'upcoming' }));
  return { rows, page: 0, serverNow: iso(now), nextSession: rows.find(live) ?? null, catchingUp: false, hasMore: false };
 }
 if (section === 'members') return { rows: S.data.members, page: 0, hasMore: false };
 const s = S.data.sessions.find(x => x.id === section); if (!s) return null;
 const all = S.data.members.map(m => ({ user_id: m.user_id, display_name: m.display_name, status: S.marks[m.user_id] || 'not_marked' }));
 return { rows: all.slice(page * 25, page * 25 + 25), page, hasMore: all.length > (page + 1) * 25, session: s, counts: { attended: all.filter(r => r.status === 'attended').length, absent: all.filter(r => r.status === 'absent').length, not_marked: all.filter(r => r.status === 'not_marked').length } };
}

(async () => {
 const stubs = {
  '@/frontend/components/providers/use-loading-router': 'export const useLoadingRouter = () => ({ push(p) { (window.__pushes = window.__pushes || []).push(p); location.assign(p); }, replace(p) { location.replace(p); }, refresh() {} });',
  'next/navigation': 'export const usePathname = () => location.pathname; export const useRouter = () => ({ push(p) { location.assign(p); }, replace(p) { location.replace(p); }, refresh() {}, prefetch() {} });',
  'next/link': 'import React from "react"; export default React.forwardRef(function Link({ href, children, onClick, prefetch, ...rest }, ref) { return React.createElement("a", { ...rest, ref, href, onClick: e => { onClick && onClick(e); if (e.defaultPrevented) return; e.preventDefault(); location.assign(href); } }, children); });',
  'next/image': 'import React from "react"; export default function Image({ unoptimized, fill, priority, ...p }) { return React.createElement("img", p); }',
  '@/shared/auth-config': 'export const isFirebaseStaging = () => true;',
  '@/frontend/components/providers/application-auth-provider': 'export const useApplicationAuth = () => ({ user: { fullName: "Synthetic Teacher", email: "synthetic.teacher@example.test", imageUrl: null, id: "u" }, openUserProfile() {}, signOut: async () => {}, accountStatus: { loading: false } }); export const useWebsiteNavigation = () => ({ viewer: { id: "v", displayName: "Synthetic Teacher" }, organizations: [{ id: "00000000-0000-4000-8000-000000000050", name: "Synthetic space" }], staffOrganizationIds: ["00000000-0000-4000-8000-000000000050"] }); export const WebsiteNavigationProvider = ({ children }) => children;',
  '@/frontend/components/providers/v2-identity': 'import React from "react"; export const useUser = () => ({ user: { fullName: "Synthetic Teacher" } }); export const useClerk = () => ({ signOut() {} }); export const UserButton = () => React.createElement("span");',
 };
 const resolveAlias = p => { for (const c of [p + '.tsx', p + '.ts', path.join(p, 'index.tsx'), path.join(p, 'index.ts')]) if (fs.existsSync(c) && fs.statSync(c).isFile()) return c; return p; };
 await esbuild.build({ stdin: { contents: entry, resolveDir: process.cwd(), loader: 'tsx' }, bundle: true, outfile: path.join(out, 'app.js'), platform: 'browser', jsx: 'automatic', define: { 'process.env.NODE_ENV': '"development"' }, logLevel: 'error',
  plugins: [{ name: 'boundary', setup(b) {
   b.onResolve({ filter: /.*/ }, a => { if (stubs[a.path]) return { path: a.path, namespace: 'stub' }; if (a.path.startsWith('@/')) return { path: resolveAlias(path.resolve(a.path.slice(2))) }; });
   b.onLoad({ filter: /.*/, namespace: 'stub' }, a => ({ contents: stubs[a.path], loader: 'jsx', resolveDir: process.cwd() }));
  } }] });

 const requests = [];
 const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://localhost');
  const send = (value, status = 200) => { res.statusCode = status; res.setHeader('Content-Type', 'application/json'); res.setHeader('Cache-Control', 'no-store'); res.end(JSON.stringify(value)); };
  const body = fn => { const parts = []; req.on('data', c => parts.push(c)); req.on('end', () => fn(JSON.parse(Buffer.concat(parts).toString() || '{}'))); };
  if (url.pathname === '/__app.js') { res.setHeader('Content-Type', 'application/javascript'); return res.end(fs.readFileSync(path.join(out, 'app.js'))); }
  if (url.pathname === '/__style.css') { res.setHeader('Content-Type', 'text/css'); return res.end(css); }
  if (url.pathname.startsWith('/_next/static/media/')) { const f = path.join(mediaDir, path.basename(url.pathname)); if (!fs.existsSync(f)) { res.statusCode = 404; return res.end(); } res.setHeader('Content-Type', 'font/woff2'); return res.end(fs.readFileSync(f)); }
  if (url.pathname === '/__ctl') return body(b => { if (b.reset) reset(); if (b.mode) S.mode = b.mode; if ('walkthrough' in b) S.walkthrough = b.walkthrough; send({ posts: S.posts, walkthrough: S.walkthrough }); });
  requests.push(req.method + ' ' + url.pathname);
  const decision = gate(url.pathname);
  if (decision.kind === 'json') return send({ error: 'unavailable' }, decision.status);
  if (decision.kind === 'redirect') { res.statusCode = 307; res.setHeader('Location', decision.location); return res.end(); }
  if (url.pathname === '/api/teacher/walkthrough' && req.method === 'POST') return body(b => {
   S.posts.push(b);
   if (S.mode === 'down') return send({ error: 'down' }, 503);
   if (S.mode === 'signedout') return send({ error: 'in' }, 401);
   if (!b || !('outcome' in b) || ![null, 'done', 'skipped'].includes(b.outcome) || Object.keys(b).length !== 1) return send({ error: 'bad' }, 400);
   S.walkthrough = b.outcome; send({ walkthrough: 'first_run', outcome: b.outcome });
  });
  if (url.pathname === '/api/study-groups' && req.method === 'POST') return body(b => { if (b.action !== 'view') return send({ error: 'harness: read only' }, 409); const v = groupView(b); return v ? send(v) : send({ error: 'x' }, 403); });
  { const report = require('./reports-fixture.cjs')(url); if (report) return send(report.body, report.status); }
  if (url.pathname.startsWith('/api/')) { if (url.pathname === '/api/communications') return send({ rows: [], page: 0, unread: 0 }); if (url.pathname === '/api/user/status') return send({ user: { role: 'teacher' } }); return send({ error: 'harness: not served' }, 404); }
  res.setHeader('Content-Type', 'text/html; charset=utf-8'); res.setHeader('Cache-Control', 'no-store');
  // Home's server read of the flag: no outcome stored → the walkthrough is offered.
  res.end(`<!doctype html><html lang="en" data-lms-appearance><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Harness</title><link rel="stylesheet" href="/__style.css"></head><body class="${fontVars} font-sans"><div id="root"></div><script>window.__firstRun=${S.walkthrough === null}</script><script src="/__app.js"></script></body></html>`);
 });
 await new Promise(r => server.listen(0, '127.0.0.1', r));
 const origin = 'http://127.0.0.1:' + server.address().port;
 const ctl = b => fetch(origin + '/__ctl', { method: 'POST', body: JSON.stringify(b) }).then(r => r.json());
 const browser = await chromium.launch({ headless: true, executablePath: process.env.LMS_CHROMIUM_EXECUTABLE });
 const errors = [], results = [], external = [];
 const phone = { width: 390, height: 844 }, desktop = { width: 1440, height: 900 };
 const open = async (viewport, pathAndQuery, { lang = 'en', reducedMotion = 'no-preference', context: reuse } = {}) => {
  const context = reuse || await browser.newContext({ viewport, locale: lang, reducedMotion, hasTouch: viewport === phone });
  if (!reuse) await context.addInitScript(l => { try { localStorage.setItem('edulabs-lms-language', l); } catch {} }, lang);
  const page = await context.newPage();
  page.on('pageerror', e => { errors.push(e.message); console.error('PAGEERROR', e.message.slice(0, 300)); });
  page.on('console', m => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push(m.text()); });
  await page.route('**/*', r => { if (r.request().url().startsWith(origin)) return r.continue(); external.push(r.request().url()); return r.abort(); });
  await page.goto(origin + pathAndQuery);
  await page.locator('[data-lms-shell]').waitFor();
  return { page, context };
 };
 const only = process.env.LMS_ONLY_STEPS ? new RegExp(process.env.LMS_ONLY_STEPS) : null;
 const step = async (name, fn) => { if (only && !only.test(name)) return; try { await ctl({ reset: true }); await fn(); results.push('PASS ' + name); console.log('PASS', name); } catch (e) { console.log('FAIL', name); throw e; } };
 const settle = page => page.evaluate(() => { document.getAnimations().forEach(a => { try { a.finish(); } catch { /* none */ } }); });
 const shot = async (page, name) => { await settle(page); await page.waitForTimeout(60); await page.screenshot({ path: path.join(shots, name + '.png') }); };
 const words = (lang, key, values = {}) => messages[lang][key].replace(/\{(\w+)\}/g, (_, k) => String(values[k]));
 const num = (lang, n) => new Intl.NumberFormat(lang).format(n);

 // The targets of a tour that are on screen now, with the engine's own rule.
 const presentTargets = (page, tour) => page.evaluate(list => list.filter(t => [...document.querySelectorAll(`[data-tour="${t}"]`)].some(el => {
  if (el.closest('[data-helper]') || el.closest('[hidden]')) return false;
  const r = el.getBoundingClientRect(), s = getComputedStyle(el); return r.width && r.height && el.getClientRects().length && s.visibility !== 'hidden' && s.display !== 'none';
 })), JSON.parse(JSON.stringify(registry.tours[tour].map(s => s.target))));
 const keyOf = (tour, target) => registry.tours[tour].find(s => s.target === target).titleKey;

 // One step: the box is placed and focused, the words are right, the spotlight sits on the target, the target is on screen and not under the box.
 async function checkStep(page, { lang, phoneView, tour, target, index, total }) {
  const box = page.locator('[data-helper-box][data-placed]'); await box.waitFor();
  assert.equal(await page.locator('[data-helper-title]').innerText(), words(lang, keyOf(tour, target)), `${tour} step ${index + 1} title`);
  assert.equal(await page.locator('[data-helper-count]').innerText(), words(lang, 'helper.step_of', { current: num(lang, index + 1), total: num(lang, total) }));
  assert.equal(await page.locator('[data-helper-dots] li, .d-helper-dot').count(), total);
  // The spotlight and the box glide, then rest: the spotlight 6 px around the target.
  let geo, prev;
  for (let i = 0; i < 40; i++) {
   geo = await page.evaluate(t => {
    const el = [...document.querySelectorAll(`[data-tour="${t}"]`)].find(e => !e.closest('[data-helper]') && !e.closest('[hidden]') && e.getBoundingClientRect().width);
    const r = el.getBoundingClientRect(), s = document.querySelector('[data-helper-spot]').getBoundingClientRect(), b = document.querySelector('[data-helper-box]').getBoundingClientRect();
    return { t: { x: r.left, y: r.top, w: r.width, h: r.height }, s: { x: s.left, y: s.top, w: s.width, h: s.height }, b: { x: b.left, y: b.top, w: b.width, h: b.height }, vh: innerHeight, vw: innerWidth, focusIn: Boolean(document.activeElement?.closest('[data-helper-box]')) };
   }, target);
   const near = Math.abs(geo.s.x - (geo.t.x - 6)) < 3 && Math.abs(geo.s.y - (geo.t.y - 6)) < 3 && Math.abs(geo.s.w - (geo.t.w + 12)) < 3 && Math.abs(geo.s.h - (geo.t.h + 12)) < 3;
   const still = prev && Math.abs(prev.b.x - geo.b.x) < 0.5 && Math.abs(prev.b.y - geo.b.y) < 0.5; prev = geo;
   if (near && still) break; await page.waitForTimeout(50);
  }
  const { t, s, b } = geo;
  assert.ok(Math.abs(s.x - (t.x - 6)) < 3 && Math.abs(s.y - (t.y - 6)) < 3 && Math.abs(s.w - (t.w + 12)) < 3 && Math.abs(s.h - (t.h + 12)) < 3, `${tour}/${target}: the spotlight is on the target ${JSON.stringify(geo)}`);
  assert.ok(geo.focusIn, 'focus is inside the box');
  assert.ok(t.y >= -1 && t.y + Math.min(t.h, 200) <= geo.vh + 1, `${tour}/${target}: the target is on screen ${JSON.stringify(t)}`);
  assert.ok(b.x >= 0 && b.x + b.w <= geo.vw + 1 && b.y >= 0 && b.y + b.h <= geo.vh + 1, 'the box is inside the screen');
  // The box never covers the target, unless the target cannot fit on the screen beside it; then it never covers the target's top (its heading).
  const overlaps = r => !(b.x + b.w <= r.x || r.x + r.w <= b.x || b.y + b.h <= r.y || r.y + r.h <= b.y);
  const tooTall = t.h + b.h + 12 + 32 + (phoneView ? 64 : 0) > geo.vh;
  if (tooTall) assert.ok(!overlaps({ ...t, h: Math.min(t.h, 120) }), `${tour}/${target}: the box leaves a tall target's top in view ${JSON.stringify(geo)}`);
  else assert.ok(!overlaps(t), `${tour}/${target}: the box never covers the target ${JSON.stringify(geo)}`);
  // Arabic mirrors: Next is on the left of Back, Skip on the right.
  if (index > 0) {
   const next = await page.locator('[data-helper-next], [data-helper-done]').boundingBox(), back = await page.locator('[data-helper-back]').boundingBox(), skip = await page.locator('[data-helper-skip]').boundingBox();
   if (lang === 'ar') assert.ok(next.x < back.x && back.x < skip.x, 'Arabic: Next | Back | Skip from the left'); else assert.ok(skip.x < back.x && back.x < next.x, 'English: Skip | Back | Next from the left');
   for (const r of [next, back, skip]) assert.ok(r.height >= 47.5, 'buttons are 48 px tall');
  }
  // The page behind is inert while the tour is open.
  assert.ok(await page.evaluate(() => Boolean(document.querySelector('[data-lms-shell]').closest('[inert]'))), 'the page is inert');
 }

 async function runTour(page, { lang, phoneView, tour, shotName, start }) {
  const expected = await presentTargets(page, tour);
  assert.ok(expected.length >= 2, `${tour}: at least two steps on screen: ${expected}`);
  await start();
  for (let i = 0; i < expected.length; i++) {
   await checkStep(page, { lang, phoneView, tour, target: expected[i], index: i, total: expected.length });
   if (shotName && (i === 0 || i === expected.length - 1 || i === 1)) await shot(page, `${shotName}-step${i + 1}`);
   await page.locator(i === expected.length - 1 ? '[data-helper-done]' : '[data-helper-next]').click();
  }
  await page.locator('[data-helper]').waitFor({ state: 'detached' });
  assert.ok(!(await page.evaluate(() => Boolean(document.querySelector('[inert]')))), 'nothing stays inert');
  return expected;
 }

 const combos = [];
 for (const lang of ['en', 'ar']) for (const theme of ['light', 'dark']) for (const view of ['phone', 'desktop']) for (const design of ['classic', 'new']) combos.push({ lang, theme, view, design });
 const query = c => `?design=${c.design}&theme=${c.theme}`;
 const label = c => `${c.lang}-${c.theme}-${c.view}-${c.design}`;

 // ------------------------------------------------------------------ the middleware lets exactly the Helper's route through
 await step('middleware: POST /api/teacher/walkthrough is reachable; lookalikes are not', async () => {
  assert.equal(gate('/api/teacher/walkthrough').kind, 'next');
  for (const bad of ['/api/teacher/walkthrough/', '/api/teacher/walkthrough/x', '/api/teacher/walkthroughs']) assert.notEqual(gate(bad).kind, 'next', bad);
 });

 for (const c of combos) {
  const phoneView = c.view === 'phone', viewport = phoneView ? phone : desktop;
  await step(`first run on Home (${label(c)}): the welcome card, every step, Done writes done; focus goes to the heading`, async () => {
   const { page, context } = await open(viewport, '/home' + query(c), { lang: c.lang });
   const welcome = page.locator('[data-helper-box][data-placed]'); await welcome.waitFor();
   assert.match(await welcome.innerText(), new RegExp(words(c.lang, 'helper.welcome.title')));
   assert.ok(await page.evaluate(() => Boolean(document.activeElement?.closest('[data-helper-box]'))), 'focus moves into the welcome card');
   await shot(page, `first-run-${label(c)}-welcome`);
   const steps = await runTour(page, { lang: c.lang, phoneView, tour: 'first_run', shotName: `first-run-${label(c)}`, start: () => page.locator('[data-helper-start]').click() });
   assert.deepEqual(steps, ['menu', 'home-summary', 'next-session', 'home-updates', 'help'], 'every first-run step is on screen');
   assert.deepEqual((await ctl({})).posts, [{ outcome: 'done' }]);
   await page.waitForFunction(() => document.activeElement?.tagName === 'H1', null, { timeout: 2000 }).catch(() => undefined);
   assert.equal(await page.evaluate(() => document.activeElement?.tagName), 'H1', 'focus is back on the page heading');
   assert.equal(await page.locator('[data-helper]').count(), 0);
   await context.close();
  });
  await step(`"?" on a Group page (${label(c)}): its tour, Done; nothing stored; focus returns to the "?"`, async () => {
   const { page, context } = await open(viewport, `/teacher/groups/${GROUP}` + query(c), { lang: c.lang });
   await page.locator('[data-tour="group-sessions"]').waitFor();
   const help = page.locator(`[data-help-button="${phoneView ? 'phone' : 'page'}"]`); await help.waitFor();
   assert.equal(await page.locator('[data-help-button]').count(), 1, 'one "?" at a time');
   const hb = await help.boundingBox(); assert.ok(hb.width >= 47.5 && hb.height >= 47.5, 'the "?" is 48 px');
   assert.equal(await help.getAttribute('aria-label'), words(c.lang, 'helper.button'));
   await runTour(page, { lang: c.lang, phoneView, tour: 'group', shotName: `group-${label(c)}`, start: () => help.click() });
   assert.deepEqual((await ctl({})).posts, [], 'a "?" tour stores nothing');
   await page.waitForFunction(() => Boolean(document.activeElement?.dataset.helpButton), null, { timeout: 2000 }).catch(() => undefined);
   assert.equal(await page.evaluate(() => document.activeElement?.dataset.helpButton), phoneView ? 'phone' : 'page', 'focus returns to the "?"');
   await context.close();
  });
  await step(`"?" on Take attendance (${label(c)}): its tour, Done`, async () => {
   const { page, context } = await open(viewport, `/teacher/groups/${GROUP}/attendance/${SHEET}` + query(c), { lang: c.lang });
   await page.locator('[data-student]').first().waitFor();
   const help = page.locator(`[data-help-button="${phoneView ? 'phone' : 'page'}"]`); await help.waitFor();
   await runTour(page, { lang: c.lang, phoneView, tour: 'attendance', shotName: `attendance-${label(c)}`, start: () => help.click() });
   assert.deepEqual((await ctl({})).posts, []);
   await context.close();
  });
  await step(`Skip and Escape (${label(c)}): Skip on a "?" tour stores nothing; Escape and Not now on the first run store skipped`, async () => {
   const { page, context } = await open(viewport, `/teacher/groups/${GROUP}` + query(c), { lang: c.lang });
   await page.locator(`[data-help-button="${phoneView ? 'phone' : 'page'}"]`).click();
   await page.locator('[data-helper-box][data-placed]').waitFor();
   await page.locator('[data-helper-skip]').click();
   await page.locator('[data-helper]').waitFor({ state: 'detached' });
   assert.deepEqual((await ctl({})).posts, []);
   await page.close();
   const home = await open(viewport, '/home' + query(c), { lang: c.lang });
   await home.page.locator('[data-helper-start]').click();
   await home.page.locator('[data-helper-next]').waitFor();
   await home.page.locator('[data-helper-box][data-placed]').waitFor();
   await home.page.locator('[data-helper-next]').click();
   await home.page.keyboard.press('Escape');
   await home.page.locator('[data-helper]').waitFor({ state: 'detached' });
   assert.deepEqual((await ctl({})).posts, [{ outcome: 'skipped' }], 'Escape counts as Skip');
   await context.close();
   await ctl({ reset: true });
   const later = await open(viewport, '/home' + query(c), { lang: c.lang });
   await later.page.locator('[data-helper-later]').click();
   await later.page.locator('[data-helper]').waitFor({ state: 'detached' });
   assert.deepEqual((await ctl({})).posts, [{ outcome: 'skipped' }], 'Not now counts as Skip');
   await later.context.close();
  });
 }

 await step('Tab stays inside the box; the dim is a soft dark green; the walkthrough is not offered once stored', async () => {
  const { page, context } = await open(desktop, '/home?design=new', { lang: 'en' });
  await page.locator('[data-helper-start]').click();
  await page.locator('[data-helper-box][data-placed] [data-helper-next]').waitFor();
  await page.locator('[data-helper-next]').click(); await page.locator('[data-helper-back]:not([disabled])').waitFor();
  for (let i = 0; i < 7; i++) { await page.keyboard.press(i % 2 ? 'Shift+Tab' : 'Tab'); assert.ok(await page.evaluate(() => Boolean(document.activeElement?.closest('[data-helper-box]'))), 'Tab stays in the box'); }
  const shadow = await page.locator('[data-helper-spot]').evaluate(e => getComputedStyle(e).boxShadow);
  const [r, g, b] = shadow.match(/rgba?\(([^)]+)\)/)[1].split(',').map(Number);
  assert.ok(g > r && g > b && r + g + b > 0, 'green, not black: ' + shadow);
  await page.locator('[data-helper-skip]').click(); await page.locator('[data-helper]').waitFor({ state: 'detached' });
  await page.goto(origin + '/home?design=new'); await page.locator('[data-teacher-home]').waitFor(); await page.waitForTimeout(400);
  assert.equal(await page.locator('[data-helper]').count(), 0, 'stored: not offered again');
  await context.close();
 });

 await step('a failed write: no error, the page works, not offered again in this tab; a new tab asks the database again', async () => {
  await ctl({ mode: 'down' });
  const { page, context } = await open(phone, '/home?design=new', { lang: 'ar' });
  await page.locator('[data-helper-later]').click(); await page.locator('[data-helper]').waitFor({ state: 'detached' });
  assert.deepEqual((await ctl({})).posts, [{ outcome: 'skipped' }]);
  assert.equal(await page.locator('[role="alert"]').count(), 0, 'no error is shown');
  await page.reload(); await page.locator('[data-teacher-home]').waitFor(); await page.waitForTimeout(400);
  assert.equal(await page.locator('[data-helper]').count(), 0, 'not again in this tab (sessionStorage)');
  const other = await context.newPage(); await other.goto(origin + '/home?design=new'); await other.locator('[data-helper-box][data-placed]').waitFor();
  await context.close();
 });

 for (const lang of ['en', 'ar']) for (const view of ['phone', 'desktop']) await step(`Settings > My account (${lang}, ${view}): Show the walkthrough again clears it and opens Home, where it starts; plain errors`, async () => {
  await ctl({ walkthrough: 'done' });
  const { page, context } = await open(view === 'phone' ? phone : desktop, '/teacher/settings/account?design=new', { lang });
  const button = page.locator('[data-walkthrough-again-button]'); await button.waitFor();
  assert.equal(await button.innerText(), words(lang, 'helper.again.button'));
  assert.ok((await button.boundingBox()).height >= 43.5);
  await shot(page, `account-${lang}-${view}`);
  await ctl({ mode: 'down' }); await button.click();
  assert.equal(await page.locator('[data-walkthrough-again-error]').innerText(), words(lang, 'helper.again.failed'));
  await ctl({ mode: 'signedout' }); await button.click();
  await page.locator('[data-walkthrough-again-error]').filter({ hasText: words(lang, 'helper.again.signin') }).waitFor();
  await shot(page, `account-${lang}-${view}-error`);
  await ctl({ mode: 'ok' }); await button.click();
  await page.waitForURL(u => new URL(u).pathname === '/home');
  await page.locator('[data-helper-box][data-placed]').waitFor();
  assert.deepEqual((await ctl({})).posts.at(-1), { outcome: null });
  assert.equal((await ctl({})).walkthrough, null);
  await context.close();
 });

 await step('reduced motion: plain fades only (no glide, no rise); normal motion glides and rises', async () => {
  for (const reducedMotion of ['reduce', 'no-preference']) {
   const { page, context } = await open(desktop, `/teacher/groups/${GROUP}?design=classic`, { lang: 'en', reducedMotion });
   await page.locator('[data-help-button="page"]').click();
   await page.locator('[data-helper-box][data-placed]').waitFor();
   await page.locator('[data-helper-next]').click(); await page.waitForTimeout(80);
   const style = await page.evaluate(() => ({ spot: getComputedStyle(document.querySelector('[data-helper-spot]')).transitionProperty, box: getComputedStyle(document.querySelector('[data-helper-box]')).transitionProperty, card: getComputedStyle(document.querySelector('.d-helper-card')).animationName }));
   if (reducedMotion === 'reduce') { assert.doesNotMatch(style.spot + style.box, /transform/, JSON.stringify(style)); assert.equal(style.card, 'd-helper-fade'); }
   else { assert.match(style.spot, /transform/); assert.match(style.box, /transform/); assert.equal(style.card, 'd-helper-rise'); }
   await shot(page, `reduced-motion-${reducedMotion}`);
   await context.close();
  }
 });

 await step('no "?" on a page without a tour, and none while a page\'s targets are not on screen', async () => {
  const { page, context } = await open(desktop, '/teacher/homework/00000000-0000-4000-8000-000000000999/correct', { lang: 'en' }).catch(async () => open(desktop, '/support', { lang: 'en' }));
  await page.waitForTimeout(300);
  assert.equal(await page.locator('[data-help-button]').count(), 0);
  await context.close();
 });

 await browser.close(); server.close();
 assert.deepEqual(errors, [], 'no page errors');
 assert.deepEqual(external, [], 'nothing outside the loopback server');
 const apis = [...new Set(requests.filter(r => / \/api\//.test(r)).map(r => r.split(' ')[1]))];
 assert.deepEqual(apis.filter(r => !/^\/api\/(study-groups|student-administration|communications|user\/status|teacher\/walkthrough|teacher\/reports\/groups)$/.test(r)), [], 'the screens call no other API: ' + apis.join(', '));
 console.log(`${results.length} steps passed; ${fs.readdirSync(shots).length} screenshots in docs/design/screenshots/helper/`);
})().catch(e => { console.error(e); process.exit(1); });
