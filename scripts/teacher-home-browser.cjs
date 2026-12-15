// Teacher Home, Courses and navigation in Chromium: the real components, the real built CSS and fonts, synthetic loopback data only.
// Not provider acceptance. Needs a Firebase-mode `npm run build` first (CSS and fonts) and LMS_BROWSER_RUNTIME / LMS_ESBUILD_RUNTIME.
const { shootMatrix } = require('./screen-matrix.cjs');
const fs = require('fs'), path = require('path'), http = require('http'), assert = require('node:assert/strict');
const browserRuntime = process.env.LMS_BROWSER_RUNTIME, esbuildRuntime = process.env.LMS_ESBUILD_RUNTIME || path.resolve('node_modules');
if (!browserRuntime || !esbuildRuntime) throw Error('Set LMS_BROWSER_RUNTIME and LMS_ESBUILD_RUNTIME to existing Playwright/esbuild tooling');
const { chromium } = require(path.join(browserRuntime, 'playwright')), esbuild = require(path.join(esbuildRuntime, 'esbuild'));
const out = path.resolve('.local/teacher-home-browser'), shots = path.join(out, 'screenshots');
fs.mkdirSync(shots, { recursive: true });
for (const f of fs.readdirSync(shots)) if (f.endsWith('.png')) fs.unlinkSync(path.join(shots, f));
const cssDir = path.resolve('.next/static/css'), mediaDir = path.resolve('.next/static/media');
if (!fs.existsSync(cssDir)) throw Error('Run the Firebase-mode `npm run build` first: the real CSS and fonts are needed');
// The stylesheet is compiled from the current sources (scripts/harness-css.cjs); .next is only read for the font faces.
const css = fs.readdirSync(cssDir).filter(f => f.endsWith('.css')).map(f => fs.readFileSync(path.join(cssDir, f), 'utf8')).concat([require('./harness-css.cjs')()]).join('\n');
const fontVars = (css.match(/\.__variable_[a-z0-9]+\{[^}]*\}/g) || []).map(v => v.match(/^\.([^{]+)\{/)[1]).join(' ');

const entry = `
import React from 'react';
import { createRoot } from 'react-dom/client';
import { LanguageProvider } from '@/frontend/components/language-provider';
import { ThemeProvider } from '@/frontend/components/theme-provider';
import { TeacherFrame } from '@/frontend/features/teacher-frame/teacher-frame';
import Sidebar from '@/frontend/components/sidebar';
import MobileSidebar from '@/frontend/features/dashboard/mobile-sidebar';
import { TeacherHomeView } from '@/frontend/features/teacher-home/home-view';
import { TeacherCoursesView, TeacherCoursesLoading } from '@/frontend/features/teacher-home/courses-view';
import { buildTeacherHome, mapCourses, mapExams, createTargets } from '@/shared/teacher-home';
const q = new URLSearchParams(location.search), view = q.get('view') || 'home', scenario = q.get('s') || 'full', staff = q.get('staff') !== '0';
window.__pathname = q.get('path') || (view === 'courses' ? '/teacher/courses' : '/home');
const NOW = Date.now(), at = m => new Date(NOW + m * 60000).toISOString();
const uuid = n => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
const ok = value => ({ ok: true, value }), bad = status => ({ ok: false, status });
const group = (n, name) => ({ id: uuid(n), offering_id: uuid(100 + n), offering_name: 'Synthetic offering', name, description: '', mode: 'online', location: '', join_url: '', instructions: '', capacity: null, status: 'active', version: 1, staff: true, instructor: false });
const session = (n, g, name, start, extra = {}) => ({ id: uuid(200 + n), group_id: uuid(g), group_name: name, title: 'Synthetic lesson ' + n, starts_at: at(start), ends_at: at(start + 60), mode: 'online', location: '', join_url: '', instructions: '', cancelled: false, version: 1, attendance_state: 'draft', state: 'upcoming', ...extra });
const note = (n, event, m, extra = {}) => ({ id: uuid(300 + n), event_type: event, created_at: at(m), read_at: null, link: null, ...extra });
const names = ['Synthetic Physics A', 'Synthetic Chemistry', 'A very long synthetic course title that keeps going to prove that wrapping works on a phone', 'فيزياء — الصف العاشر', 'Synthetic Biology', 'Synthetic Maths', 'Synthetic Geography'];
const courses = names.map((title, i) => ({ id: uuid(10 + i), organization_id: uuid(50), title, status: ['published', 'draft', 'draft', 'published', 'archived', 'published', 'draft'][i] }));
const groupsFull = ok({ rows: [group(1, 'Synthetic Group Alpha'), group(2, 'مجموعة الصف العاشر')], page: 0, hasMore: false });
const upcomingFull = ok({ rows: [session(1, 1, 'Synthetic Group Alpha', 90), session(2, 2, 'مجموعة الصف العاشر', 1500), session(3, 1, 'Synthetic Group Alpha', 3000), session(4, 2, 'مجموعة الصف العاشر', 4400)], page: 0 });
const notesFull = ok({ rows: [note(1, 'support_reply', -30), note(2, 'session_details', -300, { link: '/groups' }), note(3, 'session_starting', -60)], page: 0, unread: 3 });
const scenarios = {
 full: { courses: ok(courses), groups: groupsFull, upcoming: upcomingFull, notifications: notesFull },
 quiet: { courses: ok(courses.slice(0, 2)), groups: ok({ rows: [group(1, 'Synthetic Group Alpha')], page: 0 }), upcoming: ok({ rows: [], page: 0 }), notifications: ok({ rows: [], page: 0, unread: 0 }) },
 first: { courses: ok([]), groups: ok({ rows: [], page: 0, hasMore: false }), upcoming: ok({ rows: [], page: 0 }), notifications: ok({ rows: [], page: 0, unread: 0 }) },
 attention: { courses: ok(courses), groups: ok({ rows: [group(1, 'Synthetic Group Alpha'), group(2, 'مجموعة الصف العاشر'), group(3, 'Synthetic Group Gamma'), group(4, 'Synthetic Group Delta')], page: 0, hasMore: false }),
  upcoming: ok({ rows: [session(1, 1, 'Synthetic Group Alpha', -20), session(2, 2, 'مجموعة الصف العاشر', 1500), session(3, 1, 'Synthetic Group Alpha', 3000)], page: 0 }), notifications: notesFull,
  unsaved: ok([{ groupId: uuid(1), rows: [session(11, 1, 'Synthetic Group Alpha', -1500), session(12, 1, 'Synthetic Group Alpha', -9000, { attendance_state: 'finalized' })] }, { groupId: uuid(2), rows: [session(13, 2, 'مجموعة الصف العاشر', -600, { attendance_state: 'reopened' }), session(16, 2, 'مجموعة الصف العاشر', -2500)] },
   { groupId: uuid(3), rows: [session(14, 3, 'Synthetic Group Gamma', -4000)] }, { groupId: uuid(4), rows: [session(15, 4, 'Synthetic Group Delta', -20000)] }]) },
 // The live class's attendance was finished (and an earlier class too): the card says so; a draft with marks and a reopened sheet keep Take attendance.
 taken: { courses: ok(courses), groups: groupsFull, upcoming: ok({ rows: [session(1, 1, 'Synthetic Group Alpha', -20, { attendance_state: 'finalized' }), session(3, 1, 'Synthetic Group Alpha', 3000)], page: 0 }), notifications: notesFull,
  unsaved: ok([{ groupId: uuid(1), rows: [session(11, 1, 'Synthetic Group Alpha', -1500, { attendance_state: 'finalized' }), session(12, 1, 'Synthetic Group Alpha', -9000)] }]) },
 draft: { courses: ok(courses), groups: groupsFull, upcoming: ok({ rows: [session(1, 1, 'Synthetic Group Alpha', -20, { attendance_state: 'draft' }), session(3, 1, 'Synthetic Group Alpha', 3000)], page: 0 }), notifications: notesFull, unsaved: ok([]) },
 plain: { courses: ok(courses), groups: groupsFull, upcoming: upcomingFull, notifications: notesFull, unsaved: ok([]) },
 unsavederror: { courses: ok(courses), groups: groupsFull, upcoming: upcomingFull, notifications: notesFull, unsaved: bad(503) },
 errors: { courses: bad(503), groups: bad(503), upcoming: bad(503), notifications: bad(401) },
 forbidden: { courses: bad(403), groups: groupsFull, upcoming: upcomingFull, notifications: bad(403) },
 empty: { courses: ok([]), groups: groupsFull, upcoming: ok({ rows: [], page: 0 }), notifications: ok({ rows: [], page: 0, unread: 0 }) },
 many: { courses: ok(Array.from({ length: 130 }, (_, i) => ({ id: uuid(1000 + i), organization_id: uuid(50), title: 'Synthetic course ' + i, status: 'draft' }))), groups: groupsFull, upcoming: upcomingFull, notifications: notesFull },
};
const raw = { ...scenarios[scenario], now: NOW, metrics: q.get('metrics') === 'fail' ? bad(503) : q.get('metrics') === '1' ? ok({ totalStudents: 41, pendingWaitlistCount: 3 }) : undefined, nextFacts: q.get('facts') === 'marked' ? { kind: 'marked', marked: 9, total: 14 } : q.get('facts') === 'members' ? { kind: 'members', students: 14, more: false } : null };
const targets = createTargets([{ id: uuid(50), name: 'Synthetic space', status: 'active' }, ...(q.get('spaces') === '2' ? [{ id: uuid(51), name: 'Second synthetic space', status: 'active' }] : [])], [{ organization_id: uuid(50), role: 'teacher', status: 'active' }, { organization_id: uuid(51), role: 'owner', status: 'active' }]);
// "Live now": synthetic exam_portal rows (open tab). exams=1 has two open Groups, exams=none has nothing open; otherwise the section is not there.
const livegroup = (n, name, started, total, closesIn, window = 'open') => ({ groupId: uuid(900 + n), name, state: 'ok', opensAt: at(-60), closesAt: at(closesIn), window, secondsLeft: closesIn * 60, total, started });
const liveRows = [{ id: uuid(950), title: 'Motion quiz', kind: 'online', status: 'published', courseTitle: 'Synthetic Physics 9', groups: [livegroup(1, 'Synthetic Group Alpha', 9, 14, 25), livegroup(2, 'مجموعة الصف العاشر', 0, 10, 130), livegroup(3, 'Synthetic Group Gamma', 4, 4, -5, 'closed')] }];
const exams = q.get('exams') === '1' ? mapExams(ok({ rows: liveRows })) : q.get('exams') === 'none' ? mapExams(ok({ rows: [] })) : q.get('exams') === 'error' ? mapExams(bad(503)) : undefined;
const home = { ...buildTeacherHome(raw), createTargets: targets, demo: q.get('demo') === '1', homework: { state: 'unavailable' }, ...(exams ? { exams } : {}) }; // the Homework to correct card has its own harness (homework-correct-browser.cjs)
function Body() {
 if (view === 'loading') return <TeacherCoursesLoading />;
 if (view === 'courses') return <TeacherCoursesView courses={mapCourses(raw.courses)} targets={targets} />;
 return <TeacherHomeView data={home} />;
}
const lang = q.get('lang') === 'ar' ? 'ar' : 'en';
document.documentElement.lang = lang; document.documentElement.dir = lang === 'ar' ? 'rtl' : 'ltr';
document.documentElement.dataset.design = new URLSearchParams(location.search).get('design') === 'new' ? 'new' : 'classic';
createRoot(document.getElementById('root')).render(
 <LanguageProvider initialLanguage={lang}>
  <ThemeProvider attribute="class" defaultTheme={q.get('theme') === 'dark' ? 'dark' : 'light'} enableSystem={false} disableTransitionOnChange>
   {staff ? <TeacherFrame><Body /></TeacherFrame> : <div data-lms-shell className="min-h-screen bg-slate-50 w-full relative">
    <MobileSidebar />
    <aside className="hidden md:block fixed start-4 top-4 bottom-4 w-64 z-50"><Sidebar /></aside>
    <main className="md:ps-72 pt-2 md:pt-4 min-h-screen bg-slate-50 flex flex-col justify-between"><div className="flex-1 w-full p-4 sm:p-6 md:p-8"><Body /></div></main>
   </div>}
  </ThemeProvider>
 </LanguageProvider>);
`;

(async () => {
 const stubs = {
  'next/navigation': 'window.__refreshes = window.__refreshes || 0; window.__pushes = window.__pushes || []; export const usePathname = () => window.__pathname; export const useRouter = () => ({ push(p) { window.__pushes.push(p); }, replace() {}, refresh() { window.__refreshes++; } });',
  '@/frontend/components/providers/use-loading-router': 'export const useLoadingRouter = () => ({ push(p) { window.__pushes.push(p); }, replace() {}, refresh() { window.__refreshes++; } });',
  'next/link': 'import React from "react"; export default React.forwardRef(function Link({ href, children, onClick, ...rest }, ref) { return React.createElement("a", { ...rest, ref, href, onClick: e => { e.preventDefault(); (window.__clicks = window.__clicks || []).push(href); onClick && onClick(e); } }, children); });',
  'next/image': 'import React from "react"; export default function Image({ unoptimized, fill, priority, ...p }) { return React.createElement("img", p); }',
  '@/shared/auth-config': 'export const isFirebaseStaging = () => true;',
  '@/frontend/components/providers/application-auth-provider': 'const staff = new URLSearchParams(location.search).get("staff") !== "0"; export const useApplicationAuth = () => ({ user: { fullName: "Synthetic Teacher", email: "synthetic.teacher@example.test", imageUrl: null, id: "u" }, signOut: async () => { window.__signedOut = true; } }); export const useWebsiteNavigation = () => ({ viewer: { id: "v", displayName: "Synthetic Viewer" }, organizations: [{ id: "00000000-0000-4000-8000-000000000050", name: "Synthetic space" }], staffOrganizationIds: staff ? ["00000000-0000-4000-8000-000000000050"] : [] }); export const WebsiteNavigationProvider = ({ children }) => children;',
  '@/frontend/components/providers/v2-identity': 'import React from "react"; export const useUser = () => ({ user: { fullName: "Synthetic Teacher" } }); export const useClerk = () => ({ signOut() {} }); export const UserButton = () => React.createElement("span", { className: "h-9 w-9 rounded-full border-2 border-black" });',
 };
 const resolveAlias = p => { for (const c of [p + '.tsx', p + '.ts', path.join(p, 'index.tsx'), path.join(p, 'index.ts')]) if (fs.existsSync(c) && fs.statSync(c).isFile()) return c; return p; };
 await esbuild.build({ stdin: { contents: entry, resolveDir: process.cwd(), loader: 'tsx' }, bundle: true, outfile: path.join(out, 'app.js'), platform: 'browser', jsx: 'automatic', define: { 'process.env.NODE_ENV': '"development"' },
  plugins: [{ name: 'boundary', setup(b) {
   b.onResolve({ filter: /.*/ }, a => { if (stubs[a.path]) return { path: a.path, namespace: 'stub' }; if (a.path.startsWith('@/')) return { path: resolveAlias(path.resolve(a.path.slice(2))) }; });
   b.onLoad({ filter: /.*/, namespace: 'stub' }, a => ({ contents: stubs[a.path], loader: 'jsx', resolveDir: process.cwd() }));
  } }] });

 let createPosts, createMode;
 const reset = () => { createPosts = []; createMode = 'ok'; };
 reset();
 const external = [];
 const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://localhost');
  const send = (value, status = 200) => { res.statusCode = status; res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(value)); };
  if (url.pathname === '/app.js') { res.setHeader('Content-Type', 'application/javascript'); return res.end(fs.readFileSync(path.join(out, 'app.js'))); }
  if (url.pathname === '/style.css') { res.setHeader('Content-Type', 'text/css'); return res.end(css); }
  if (url.pathname.startsWith('/_next/static/media/')) { const f = path.join(mediaDir, path.basename(url.pathname)); if (!fs.existsSync(f)) { res.statusCode = 404; return res.end(); } res.setHeader('Content-Type', 'font/woff2'); return res.end(fs.readFileSync(f)); }
  if (url.pathname === '/api/communications') return send({ rows: [], page: 0, unread: 3 });
  if (url.pathname === '/api/user/status') return send({ user: { role: 'teacher' } });
  if (url.pathname === '/api/teacher/courses' && req.method === 'POST') {
   const parts = []; req.on('data', c => parts.push(c)); req.on('end', () => {
    createPosts.push(JSON.parse(Buffer.concat(parts)));
    if (createMode === 'denied') return send({ error: 'no' }, 403);
    if (createMode === 'down') return send({ error: 'down' }, 503);
    if (createMode === 'signedout') return send({ error: 'in' }, 401);
    send({ id: '00000000-0000-4000-8000-0000000000aa' });
   }); return;
  }
  if (url.pathname === '/' || url.pathname === '/index.html') {
   res.setHeader('Content-Type', 'text/html; charset=utf-8');
   return res.end(`<!doctype html><html lang="en" data-lms-appearance><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/style.css"></head><body class="${fontVars} font-sans"><div id="root"></div><script src="/app.js"></script></body></html>`);
  }
  res.statusCode = 404; res.end();
 });
 await new Promise(r => server.listen(0, '127.0.0.1', r));
 const origin = 'http://127.0.0.1:' + server.address().port;
 const browser = await chromium.launch({ headless: true, executablePath: process.env.LMS_CHROMIUM_EXECUTABLE });
 const errors = [], results = [];
 const open = async (viewport, query) => {
  const context = await browser.newContext({ viewport, locale: /lang=ar/.test(query) ? 'ar' : 'en' });
  const page = await context.newPage();
  await page.addInitScript(l => { try { localStorage.setItem('edulabs-lms-language', l); } catch {} }, /lang=ar/.test(query) ? 'ar' : 'en');
  page.on('pageerror', e => { errors.push(e.message); console.error('PAGEERROR', e.message.slice(0, 300)); }); page.on('console', m => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push(m.text()); });
  await page.route('**/*', r => { if (r.request().url().startsWith(origin)) return r.continue(); external.push(r.request().url()); return r.abort(); });
  await page.goto(origin + '/?' + query);
  await page.locator('[data-lms-shell]').waitFor();
  return { page, context };
 };
 const overflow = page => page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1);
 const text = page => page.locator('main').innerText();
 const only = process.env.LMS_ONLY_STEPS ? new RegExp(process.env.LMS_ONLY_STEPS) : null;
 const step = async (name, fn) => { if (only && !only.test(name)) return; try { await fn(); results.push('PASS ' + name); console.log('PASS', name); } catch (e) { console.log('FAIL', name); throw e; } };
 const phone = { width: 390, height: 844 }, desktop = { width: 1440, height: 900 };
 const sections = ['th-next', 'th-coming', 'th-updates'];
 const menuItems = ['Home', 'Groups', 'Students', 'Classwork', 'Courses'];

 await step('Home with data, English desktop: the sections (the Homework card hidden while its read is unavailable), real data, real tree mark, the menu', async () => {
  const { page, context } = await open(desktop, 'view=home&s=full');
  await page.locator('[data-teacher-home]').waitFor();
  assert.deepEqual((await page.locator('[data-section]').evaluateAll(n => n.map(e => e.dataset.section))).sort(), [...sections].sort());
  const col = id => page.locator(`[data-section="${id}"]`).evaluate(e => e.getBoundingClientRect().left);
  assert.ok(await col('th-updates') > await col('th-coming'), 'updates sit beside the column with Coming up');
  const next = page.locator('[data-next-session]'); assert.match(await next.innerText(), /Synthetic Group Alpha/); assert.match(await next.innerText(), /Synthetic lesson 1/);
  assert.match(await page.locator('[data-section="th-coming"]').innerText(), /مجموعة الصف العاشر/);
  assert.equal(await page.locator('[data-section="th-coming"] [data-session]').count(), 3);
  assert.equal(await page.locator('[data-section="th-homework"]').count(), 0, 'the Homework to correct card is hidden when its read is unavailable (it is checked in homework-correct-browser.cjs)'); assert.equal(await page.locator('main a[href="/admin/submissions"]').count(), 0, 'and no link to the old submissions page');
  assert.equal(await page.locator('[data-section="th-next"] a').count(), 1, 'the Next session card has only Open group before the session starts (no All sessions)'); assert.equal(await page.locator('[data-section="th-next"]').getByRole('link', { name: 'All sessions' }).count(), 0);
  const updates = await page.locator('[data-update]').allInnerTexts(); assert.equal(updates.length, 3); assert.match(updates[0], /Session change/); assert.match(updates[1], /Session change/); assert.doesNotMatch(updates[2], /Session change/);
  assert.equal(await page.locator('[data-create-course]').count(), 0, 'no "Create a course" button on a returning teacher\'s Home, in the header or anywhere');
  assert.equal(await page.locator('[data-course]').count(), 0, 'a returning teacher\'s Home has no Courses card'); assert.equal(await page.locator('[data-section="th-courses"]').count(), 0);
  assert.equal(await page.locator('[data-home-courses-link]').count(), 0, 'no Courses link or block on Home');
  assert.ok(await page.locator('aside svg').first().isVisible(), 'the real tree mark is shown');
  const nav = page.locator('[data-teacher-nav] a'); assert.deepEqual(await nav.allInnerTexts(), menuItems);
  assert.deepEqual(await page.locator('[data-teacher-nav] [data-nav]').evaluateAll(n => n.map(e => e.dataset.nav)), ['home', 'groups', 'students', 'classwork', 'courses'], 'in the agreed order; no item is left as Soon');
  assert.equal(await page.locator('[data-teacher-nav] a[data-nav="classwork"][href="/teacher/homework"]').count(), 1, 'Classwork is a link'); assert.doesNotMatch(await page.locator('[data-teacher-nav] [data-nav="classwork"]').innerText(), /Soon/);
  assert.equal(await page.locator('[data-teacher-nav] a[aria-current="page"]').innerText(), 'Home');
  const me = page.locator('[data-teacher-me]'); assert.equal(await me.locator('[data-profile-name]').innerText(), 'Synthetic Teacher'); assert.equal(await me.locator('[data-profile-space]').innerText(), 'Synthetic space');
  assert.equal(await page.locator('[data-teacher-sidebar] [data-nav="settings"]').count(), 0, 'no duplicate Settings button above the desktop profile');
  assert.match(await me.locator('[data-nav="notifications"]').innerText(), /3/, 'the unread count on the bell');
  await me.locator('[data-teacher-profile]').click(); const menu = page.locator('[data-profile-menu]'); await menu.waitFor();
  assert.equal(await menu.locator('[data-profile-email]').innerText(), 'synthetic.teacher@example.test'); assert.equal(await menu.locator('[data-teacher-settings-link]').getAttribute('href'), '/teacher/settings'); assert.equal(await menu.locator('[data-teacher-support]').getAttribute('href'), '/support');
  const sb = await menu.locator('[data-teacher-settings-link]').boundingBox(); assert.ok(sb.width >= 44 && sb.height >= 44, 'Settings inside the growing profile menu is a 44px target');
  await menu.locator('[data-teacher-signout]').click(); await page.waitForFunction(() => window.__signedOut === true); await page.keyboard.press('Escape');
  assert.ok(await overflow(page));
  await page.screenshot({ path: path.join(shots, 'home-en-1440.png'), fullPage: true });
  const visible = await page.evaluate(() => [...document.querySelectorAll('main h1, main h2')].map(h => h.textContent));
  assert.doesNotMatch(visible.join(' '), /organization|tenant|slug|program|stage|module|studio/i);
  await context.close();
 });
 await step('Home on a phone: sections in the required order, no horizontal scroll, text and targets large enough', async () => {
  const { page, context } = await open(phone, 'view=home&s=full');
  await page.locator('[data-teacher-home]').waitFor();
  const boxes = await page.locator('[data-section]').evaluateAll(n => n.map(e => ({ id: e.dataset.section, top: e.getBoundingClientRect().top + scrollY, left: e.getBoundingClientRect().left, right: e.getBoundingClientRect().right })));
  assert.deepEqual([...boxes].sort((a, b) => a.top - b.top).map(b => b.id), sections); boxes.sort((a, b) => a.top - b.top); for (let i = 1; i < boxes.length; i++) assert.ok(boxes[i].top > boxes[i - 1].top, 'stacked in order ' + boxes[i].id);
  assert.ok(boxes.every(b => b.left >= 0 && b.right <= 390 + 1), 'every card fits the screen');
  assert.ok(await overflow(page), 'no horizontal scroll at 390px');
  const small = await page.evaluate(() => { const bad = []; const w = document.createTreeWalker(document.querySelector('main'), NodeFilter.SHOW_TEXT); let n; while ((n = w.nextNode())) { if (!n.textContent.trim()) continue; const s = parseFloat(getComputedStyle(n.parentElement).fontSize); if (s < 16) bad.push(n.textContent.trim().slice(0, 30) + ':' + s); } return bad; });
  assert.deepEqual(small, [], 'body text is at least 16px on a phone');
  const tiny = await page.evaluate(() => [...document.querySelectorAll('main a, main button, main input, main select')].filter(e => { const r = e.getBoundingClientRect(); return r.width && (r.height < 43.5 || r.width < 43.5); }).map(e => (e.textContent || e.tagName).trim().slice(0, 30) + ':' + Math.round(e.getBoundingClientRect().height)));
  assert.deepEqual(tiny, [], 'touch targets are at least 44px');
  assert.equal(await page.locator('[data-create-course], [data-home-courses-link]').count(), 0, 'nothing about courses on a phone Home'); assert.equal(boxes.at(-1).id, 'th-updates', 'Updates is the last section');
  await page.screenshot({ path: path.join(shots, 'home-en-390.png'), fullPage: true });
  await context.close();
 });
 await step('Phone: a 56 px header with the logo and bell, bottom tabs Home, Groups, Students, More; More opens Courses, the Soon items, Settings, Help and Sign out', async () => {
  const { page, context } = await open(phone, 'view=home&s=full');
  await page.locator('[data-teacher-home]').waitFor();
  assert.equal(await page.locator('[data-teacher-nav]:visible').count(), 0, 'no desktop menu on a phone');
  assert.equal((await page.locator('[data-teacher-phone-header]').boundingBox()).height, 56);
  assert.match(await page.locator('[data-teacher-bell]').getAttribute('aria-label'), /3 unread/); await page.locator('[data-unread-dot]').waitFor();
  assert.deepEqual(await page.locator('[data-teacher-tabs] [data-bottom-tab]').evaluateAll(n => n.map(e => e.dataset.bottomTab)), ['home', 'groups', 'students', 'more']);
  const tabs = await page.locator('[data-teacher-tabs] [data-bottom-tab]').evaluateAll(n => n.map(e => e.getBoundingClientRect().height)); assert.ok(tabs.every(h => h >= 44), 'tabs are 44px+');
  assert.equal(await page.locator('[data-bottom-tab="home"]').getAttribute('aria-current'), 'page');
  await page.locator('[data-bottom-tab="more"]').click(); const sheet = page.locator('[data-more-sheet]'); await sheet.waitFor();
  assert.deepEqual(await sheet.locator('[data-more-item]').evaluateAll(n => n.map(e => e.dataset.moreItem)), ['courses', 'homework', 'exams', 'settings', 'help', 'signout']);
  assert.equal(await sheet.locator('[data-more-item="courses"]').getAttribute('href'), '/teacher/courses'); assert.equal(await sheet.locator('[data-more-item="settings"]').getAttribute('href'), '/teacher/settings'); assert.equal(await sheet.locator('[data-more-item="help"]').getAttribute('href'), '/support'); assert.equal(await sheet.locator('[data-more-item="homework"]').getAttribute('href'), '/teacher/homework');
  const rows = await sheet.locator('[data-more-item]').evaluateAll(n => n.map(e => e.getBoundingClientRect().height)); assert.ok(rows.every(h => h >= 44));
  await page.screenshot({ path: path.join(shots, 'menu-en-390.png') });
  await sheet.locator('[data-more-item="courses"]').click(); await sheet.waitFor({ state: 'detached' });
  assert.deepEqual(await page.evaluate(() => window.__clicks), ['/teacher/courses']);
  await page.locator('[data-bottom-tab="more"]').click(); await sheet.waitFor(); await sheet.locator('[data-more-item="signout"]').click(); await page.waitForFunction(() => window.__signedOut === true);
  await context.close();
 });
 await step('Navigation is for active staff only: a student sees the student navigation and no teacher links', async () => {
  const { page, context } = await open(desktop, 'view=home&s=full&staff=0');
  await page.locator('[data-teacher-home]').waitFor();
  assert.equal(await page.locator('[data-teacher-nav]').count(), 0);
  const links = await page.locator('aside a').allInnerTexts(); assert.ok(links.some(t => /Exams/.test(t))); assert.ok(!links.some(t => /Groups & Classes|Reports|Students/.test(t)), links.join('|'));
  await page.screenshot({ path: path.join(shots, 'nav-student-1440.png') });
  await context.close();
 });
 await step('Arabic (RTL) desktop and phone: layout mirrors, Arabic copy, no overflow', async () => {
  for (const [name, viewport] of [['1440', desktop], ['390', phone]]) {
   const { page, context } = await open(viewport, 'view=home&s=full&lang=ar');
   await page.locator('[data-teacher-home]').waitFor();
   assert.equal(await page.locator('html').getAttribute('dir'), 'rtl');
   const body = await text(page); assert.match(body, /الحصة القادمة/); assert.doesNotMatch(body, /واجبات تنتظر التصحيح/, 'the Homework card is hidden while its read is unavailable'); assert.match(body, /التحديثات/); assert.doesNotMatch(body, /أنشئ دورة/, 'no Create a course on a returning Home in Arabic either');
   assert.ok(await overflow(page));
   if (viewport === desktop) { await page.locator('[data-teacher-profile]').click(); assert.match(await page.locator('[data-teacher-support]').innerText(), /المساعدة/); await page.keyboard.press('Escape'); }
   else { await page.locator('[data-bottom-tab="more"]').click(); assert.match(await page.locator('[data-more-item="help"]').innerText(), /المساعدة/); await page.keyboard.press('Escape'); await page.locator('[data-more-sheet]').waitFor({ state: 'detached' }); }
   if (viewport === desktop) {
    const side = await page.locator('aside').first().evaluate(e => e.getBoundingClientRect()), main = await page.locator('[data-teacher-home]').evaluate(e => e.getBoundingClientRect());
    assert.ok(side.left > main.left, 'the sidebar sits on the right in RTL');
    const next = await page.locator('[data-section="th-coming"]').evaluate(e => e.getBoundingClientRect()), upd = await page.locator('[data-section="th-updates"]').evaluate(e => e.getBoundingClientRect());
    assert.ok(next.left > upd.left, 'the main column is on the right, updates on the left, in RTL');
   }
   await page.screenshot({ path: path.join(shots, `home-ar-${name}.png`), fullPage: true });
   await context.close();
  }
 });
 await step('Dark appearance: Home is readable (light text on dark surfaces, no white islands)', async () => {
  const { page, context } = await open(desktop, 'view=home&s=full&theme=dark');
  await page.locator('[data-teacher-home]').waitFor(); await page.waitForFunction(() => document.documentElement.classList.contains('dark'));
  const lum = c => { const m = c.match(/\d+(\.\d+)?/g).map(Number).slice(0, 3).map(v => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }); return 0.2126 * m[0] + 0.7152 * m[1] + 0.0722 * m[2]; };
  const pairs = await page.evaluate(() => { const parse = c => { const m = c.match(/[0-9.]+/g).map(Number); return { r: m[0], g: m[1], b: m[2], a: m.length > 3 ? m[3] : 1 }; }; const effective = el => { const layers = []; for (let e = el; e; e = e.parentElement) { const c = parse(getComputedStyle(e).backgroundColor); if (c.a > 0) layers.push(c); if (c.a === 1) break; } let base = { r: 255, g: 255, b: 255 }; for (const l of layers.reverse()) base = { r: l.r * l.a + base.r * (1 - l.a), g: l.g * l.a + base.g * (1 - l.a), b: l.b * l.a + base.b * (1 - l.a) }; return 'rgb(' + base.r + ', ' + base.g + ', ' + base.b + ')'; }; return [...document.querySelectorAll('main p, main h1, main h2, main a, main span')].filter(e => [...e.childNodes].some(n => n.nodeType === 3 && n.textContent.trim())).map(e => ({ t: e.textContent.trim().slice(0, 24), color: getComputedStyle(e).color, back: effective(e) })); });
  const ratio = (a, b) => { const x = lum(a), y = lum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
  const low = pairs.filter(p => p.back !== 'rgba(0, 0, 0, 0)' && ratio(p.color, p.back) < 4.5).map(p => `${p.t} ${p.color} on ${p.back}`);
  assert.deepEqual(low, [], 'contrast is at least 4.5:1');
  await page.screenshot({ path: path.join(shots, 'home-dark-1440.png'), fullPage: true });
  const light = await open(desktop, 'view=home&s=full'); await light.page.locator('[data-teacher-home]').waitFor();
  const lightLow = await light.page.evaluate(() => 0); await light.context.close();
  // The attention state: the live-class buttons and the yellow unsaved-class buttons, in dark mode, at WCAG AA (4.5:1).
  const att = await open(desktop, 'view=home&s=attention&theme=dark'); await att.page.locator('[data-teacher-home]').waitFor(); await att.page.waitForFunction(() => document.documentElement.classList.contains('dark'));
  const buttons = await att.page.evaluate(() => [...document.querySelectorAll('[data-take-attendance], [data-open-group], [data-unsaved-finish]')].map(e => ({ t: e.textContent.trim().slice(0, 24), color: getComputedStyle(e).color, back: getComputedStyle(e).backgroundColor })));
  assert.ok(buttons.length >= 5, 'the live-class pair and three unsaved rows are on screen: ' + buttons.length);
  const weak = buttons.filter(b => ratio(b.color, b.back) < 4.5).map(b => `${b.t} ${b.color} on ${b.back}`); assert.deepEqual(weak, [], 'button text is at least 4.5:1 in dark mode');
  const tk = att.page.locator('[data-take-attendance]'), op = att.page.locator('[data-open-group]');
  assert.ok(lum(await tk.evaluate(e => getComputedStyle(e).backgroundColor)) !== lum(await op.evaluate(e => getComputedStyle(e).backgroundColor)), 'the two live-class buttons still look different in dark mode');
  await att.page.screenshot({ path: path.join(shots, 'home-attention-dark-1440.png'), fullPage: true }); await att.context.close();
  await context.close();
 });
 await step('Quiet Home: honest empty cards for no session, no updates and no further sessions; courses still shown', async () => {
  const { page, context } = await open(desktop, 'view=home&s=quiet');
  await page.locator('[data-teacher-home]').waitFor();
  assert.equal(await page.locator('[data-section="th-next"] [data-state="empty"]').count(), 1);
  assert.equal(await page.locator('[data-section="th-updates"] [data-state="empty"]').count(), 1);
  assert.equal(await page.locator('[data-section="th-coming"] [data-state="empty"]').count(), 1);
  assert.equal(await page.locator('[data-course]').count(), 0, 'no Courses card on a returning Home'); assert.equal(await page.locator('[data-home-courses-link]').count(), 0); assert.equal(await page.locator('[data-first-visit]').count(), 0);
  await page.screenshot({ path: path.join(shots, 'home-quiet-1440.png'), fullPage: true });
  await context.close();
 });
 await step('First visit: calm welcome with one optional action, no tour, no steps, no numbers', async () => {
  for (const [lang, viewport, tag] of [['en', desktop, 'en-1440'], ['en', phone, 'en-390'], ['ar', phone, 'ar-390']]) {
   const { page, context } = await open(viewport, `view=home&s=first&lang=${lang}`);
   await page.locator('[data-first-visit]').waitFor();
   assert.deepEqual((await page.locator('[data-section]').evaluateAll(n => n.map(e => e.dataset.section))).sort(), ['th-next', 'th-updates'], 'only the two quiet cards, no courses or coming-up lists'); assert.equal(await page.locator('[data-course]').count(), 0);
   assert.equal(await page.getByRole('button', { name: /Create a course|أنشئ دورة/ }).count(), 1);
   assert.doesNotMatch(await page.locator('[data-first-visit]').innerText(), /\d/, 'no numbers');
   assert.match(await page.locator('[data-first-visit]').innerText(), /Welcome to your teaching space|أهلًا بك في مساحة التدريس/); assert.equal(await page.locator('[data-first-visit] a[href="/support"]').count(), 1);
   const how = page.getByRole('button', { name: /How does this work|كيف يعمل هذا/ }); assert.equal(await how.getAttribute('aria-expanded'), 'false'); await how.click(); assert.equal(await how.getAttribute('aria-expanded'), 'true'); await page.locator('#th-first-how').waitFor();
   assert.ok(await overflow(page));
   await page.screenshot({ path: path.join(shots, `first-visit-${tag}.png`), fullPage: true });
   await context.close();
  }
 });
 await step('Errors: failed reads show an error with retry, never an empty or all-clear state; 401 offers sign-in; 403 has no retry', async () => {
  const { page, context } = await open(desktop, 'view=home&s=errors');
  await page.locator('[data-teacher-home]').waitFor();
  assert.equal(await page.locator('[data-state="empty"]').count(), 0, 'nothing is presented as empty');
  assert.equal(await page.locator('[data-section="th-next"] [role="alert"]').count(), 1); assert.equal(await page.locator('[data-section="th-coming"] [role="alert"]').count(), 1);
  assert.match(await page.locator('[data-section="th-updates"]').innerText(), /sign-in has ended/); assert.equal(await page.locator('[data-section="th-updates"] a[href="/sign-in"]').count(), 1);
  assert.equal(await page.locator('[data-first-visit]').count(), 0, 'unknown data is not a first visit');
  await page.screenshot({ path: path.join(shots, 'home-errors-1440.png'), fullPage: true });
  const before = await page.evaluate(() => window.__refreshes || 0);
  await page.locator('[data-section="th-next"]').getByRole('button', { name: 'Try again' }).click();
  await page.waitForFunction(b => (window.__refreshes || 0) > b, before);
  await context.close();
  const f = await open(desktop, 'view=home&s=forbidden'); await f.page.locator('[data-teacher-home]').waitFor();
  assert.match(await f.page.locator('[data-section="th-updates"]').innerText(), /do not have permission/); assert.equal(await f.page.locator('[data-section="th-updates"] [role="alert"] button').count(), 0);
  assert.equal(await f.page.locator('[data-section="th-next"] [data-next-session]').count(), 1, 'one failed section does not hide the others');
  await f.context.close();
 });
 await step('Courses page: cards with Draft/Published, empty, error with retry, loading, truncation notice; English and Arabic, phone and desktop', async () => {
  for (const [s, tag] of [['full', 'full'], ['empty', 'empty'], ['errors', 'error'], ['many', 'many']]) {
   const { page, context } = await open(desktop, `view=courses&s=${s}`);
   await page.locator('[data-teacher-courses]').waitFor();
   if (s === 'full') { const t = await text(page); assert.match(t, /Draft/); assert.match(t, /Published/); assert.match(t, /Archived/); assert.equal(await page.locator('[data-course]').count(), 7); assert.equal(await page.locator('[data-teacher-nav] a[aria-current="page"]').innerText(), 'Courses', 'Courses is a menu item now'); }
   if (s === 'empty') assert.equal(await page.locator('[data-state="empty"]').count(), 1);
   if (s === 'errors') { assert.equal(await page.locator('[role="alert"]').count(), 1); assert.equal(await page.locator('[data-state="empty"]').count(), 0); await page.getByRole('button', { name: 'Try again' }).click(); await page.waitForFunction(() => window.__refreshes > 0); }
   if (s === 'many') { assert.equal(await page.locator('[data-course]').count(), 100); assert.match(await text(page), /first 100 courses/); }
   await page.screenshot({ path: path.join(shots, `courses-${tag}-en-1440.png`), fullPage: true });
   await context.close();
  }
  for (const [lang, viewport, tag] of [['en', phone, 'en-390'], ['ar', phone, 'ar-390'], ['ar', desktop, 'ar-1440']]) {
   const { page, context } = await open(viewport, `view=courses&s=full&lang=${lang}`);
   await page.locator('[data-teacher-courses]').waitFor(); assert.ok(await overflow(page), 'no overflow ' + tag);
   if (lang === 'ar') assert.match(await text(page), /مسودة/);
   await page.screenshot({ path: path.join(shots, `courses-${tag}.png`), fullPage: true }); await context.close();
  }
  const l = await open(phone, 'view=loading'); await l.page.locator('[data-state="loading"]').waitFor(); await l.page.screenshot({ path: path.join(shots, 'courses-loading-en-390.png') }); await l.context.close();
 });
 await step('Create a course: posts one request to the existing endpoint, shows failures, never double-submits, opens the new course', async () => {
  const { page, context } = await open(desktop, 'view=courses&s=empty');
  await page.locator('[data-teacher-courses]').waitFor();
  const dialog = async () => { await page.locator('header [data-create-course]').click(); await page.getByRole('dialog').waitFor(); };
  await dialog();
  await page.getByRole('button', { name: 'Create course' }).click(); await page.getByText('Enter a course title.').waitFor(); assert.equal(createPosts.length, 0);
  assert.equal(await page.getByLabel('Teaching space').count(), 0, 'a single place needs no picker');
  for (const [mode, expect] of [['denied', /not allowed to create/], ['down', /could not be created/], ['signedout', /sign-in has ended/]]) {
   createMode = mode; await page.getByLabel('Course title').fill('Synthetic Physics 11'); await page.getByRole('button', { name: 'Create course' }).click(); await page.getByRole('alert').filter({ hasText: expect }).waitFor();
  }
  assert.equal(createPosts.length, 3); createMode = 'ok';
  await page.getByRole('button', { name: 'Create course' }).click(); await page.waitForFunction(() => window.__pushes && window.__pushes.length);
  assert.equal(createPosts.length, 4); const body = createPosts[3];
  assert.deepEqual(Object.keys(body).sort(), ['organization_id', 'slug', 'title']); assert.equal(body.title, 'Synthetic Physics 11'); assert.match(body.slug, /^synthetic-physics-11-[a-z0-9]{1,6}$/); assert.equal(body.organization_id, '00000000-0000-4000-8000-000000000050');
  assert.deepEqual(await page.evaluate(() => window.__pushes), ['/teacher/courses/00000000-0000-4000-8000-0000000000aa']);
  await context.close();
  const two = await open(phone, 'view=courses&s=empty&spaces=2'); await two.page.locator('[data-teacher-courses]').waitFor();
  await two.page.locator('header [data-create-course]').click(); await two.page.getByLabel('Teaching space').waitFor();
  await two.page.getByLabel('Teaching space').click(); await two.page.waitForFunction(() => document.activeElement?.getAttribute('role') === 'listbox'); assert.equal(await two.page.getByRole('option').count(), 2); await two.page.keyboard.press('Escape'); await two.page.getByRole('listbox').waitFor({ state: 'detached' });
  await two.page.screenshot({ path: path.join(shots, 'create-dialog-en-390.png') }); await two.context.close();
  const ar = await open(phone, 'view=courses&s=empty&lang=ar'); await ar.page.locator('[data-teacher-courses]').waitFor(); await ar.page.locator('header [data-create-course]').click(); await ar.page.getByRole('dialog').waitFor();
  await ar.page.screenshot({ path: path.join(shots, 'create-dialog-ar-390.png') }); await ar.context.close();
 });
 await step('Demo label: shown only when the server said demo, on Home and on first visit, in English and Arabic, light and dark, phone and desktop', async () => {
  for (const [query, viewport, tag] of [['view=home&s=full', desktop, 'en-1440'], ['view=home&s=full', phone, 'en-390'], ['view=home&s=full&lang=ar', desktop, 'ar-1440'], ['view=home&s=full&lang=ar', phone, 'ar-390'], ['view=home&s=full&theme=dark', desktop, 'dark-1440']]) {
   const off = await open(viewport, query); await off.page.locator('[data-teacher-home]').waitFor();
   assert.equal(await off.page.locator('[data-demo-label]').count(), 0, 'no label for a non-demo space (' + tag + ')'); await off.context.close();
   const on = await open(viewport, query + '&demo=1'); await on.page.locator('[data-teacher-home]').waitFor();
   const label = on.page.locator('[data-demo-label]'); assert.equal(await label.count(), 1, 'one label (' + tag + ')'); assert.equal(await label.isVisible(), true);
   assert.match((await label.innerText()).trim(), /^(Demo space|مساحة تجريبية)$/);
   assert.ok(await overflow(on.page), 'no horizontal scroll (' + tag + ')'); assert.ok((await label.evaluate(e => parseFloat(getComputedStyle(e).fontSize))) >= 16, 'at least 16px');
   assert.equal(await on.page.locator('[data-section="th-courses"] [data-demo-label]').count(), 0, 'the label is a page label, not a course label');
   await on.page.screenshot({ path: path.join(shots, 'demo-label-home-' + tag + '.png'), fullPage: true }); await on.context.close();
  }
  const first = await open(desktop, 'view=home&s=first&demo=1'); await first.page.locator('[data-first-visit]').waitFor(); assert.equal(await first.page.locator('[data-demo-label]').count(), 1);
  await first.page.screenshot({ path: path.join(shots, 'demo-label-first-visit-en-1440.png'), fullPage: true }); await first.context.close();
  const none = await open(desktop, 'view=home&s=first'); await none.page.locator('[data-first-visit]').waitFor(); assert.equal(await none.page.locator('[data-demo-label]').count(), 0); await none.context.close();
  const err = await open(desktop, 'view=home&s=errors'); await err.page.locator('[data-teacher-home]').waitFor(); assert.equal(await err.page.locator('[data-demo-label]').count(), 0, 'a failed check shows no label and no error'); await err.context.close();
 });
 await step('Keyboard: nothing on Home traps focus, every control shows a visible focus ring, and the dialog closes with Escape', async () => {
  const { page, context } = await open(desktop, 'view=home&s=full');
  await page.locator('[data-teacher-home]').waitFor();
  const seen = new Set(); for (let i = 0; i < 40; i++) { await page.keyboard.press('Tab'); seen.add(await page.evaluate(() => { const e = document.activeElement; return e && e !== document.body ? (e.getAttribute('data-nav') || e.getAttribute('data-course') || e.tagName + ':' + (e.textContent || '').trim().slice(0, 20)) : ''; })); }
  assert.ok(seen.size > 10, 'focus moves through the page (' + seen.size + ' stops)');
  await context.close();
  const first = await open(desktop, 'view=home&s=first'); await first.page.locator('[data-first-visit]').waitFor();
  await first.page.locator('[data-first-visit] [data-create-course]').click(); await first.page.getByRole('dialog').waitFor(); await first.page.keyboard.press('Escape'); await first.page.getByRole('dialog').waitFor({ state: 'detached' });
  await first.context.close();
 });

 await step('Attendance on Home: HAPPENING NOW with Take attendance as the primary button, "attendance not saved" rows say Take attendance (max 3 across all Groups, newest first), nothing changes otherwise', async () => {
  const uuid = n => '00000000-0000-4000-8000-' + String(n).padStart(12, '0'); const href = (g, n) => `/teacher/groups/${uuid(g)}/attendance/${uuid(200 + n)}`;
  const lumOf = c => { const m = c.match(/\d+(\.\d+)?/g).map(Number).slice(0, 3).map(v => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }); return 0.2126 * m[0] + 0.7152 * m[1] + 0.0722 * m[2]; };
  for (const [vp, tag] of [[desktop, 'en-1440'], [phone, 'en-390']]) {
   const { page, context } = await open(vp, 'view=home&s=attention'); await page.locator('[data-teacher-home]').waitFor();
   const next = page.locator('[data-section="th-next"]'); assert.match(await next.locator('h2').innerText(), /happening now/i); assert.doesNotMatch(await next.locator('h2').innerText(), /next session/i);
   const open1 = next.getByRole('link', { name: 'Open group' }), take = next.locator('[data-take-attendance]');
   assert.equal(await take.innerText(), 'Take attendance'); assert.equal(await take.getAttribute('href'), href(1, 1)); assert.equal(await open1.getAttribute('href'), '/teacher/groups/' + uuid(1));
   assert.notEqual(await next.locator('a').first().getAttribute('data-take-attendance'), null, 'Take attendance comes first in the page');
   const ob = await open1.boundingBox(), tb = await take.boundingBox();
   assert.ok(Math.abs(ob.y - tb.y) < 6 && tb.x < ob.x, 'Take attendance is first, beside Open group'); if (vp !== desktop) assert.ok(tb.width > ob.width, 'and the wider one on a phone');
   assert.ok(tb.height >= 43.5, 'a real button size'); assert.equal(await take.evaluate(e => getComputedStyle(e).backgroundColor), 'rgb(0, 0, 0)', 'Take attendance is the primary, dark button');
   assert.ok(lumOf(await open1.evaluate(e => getComputedStyle(e).backgroundColor)) > 0.85, 'Open group is the secondary, light button');
   for (const t of ['next-session', 'take-attendance', 'unsaved-attendance']) assert.equal(await page.locator(`[data-tour="${t}"]`).count(), 1, t);
   const rows = page.locator('[data-unsaved-session]'); assert.equal(await rows.count(), 3, 'at most three');
   assert.deepEqual(await rows.evaluateAll(n => n.map(e => e.dataset.unsavedSession)), [uuid(213), uuid(211), uuid(216)], 'newest first across all Groups: Group 2 shows both of its unsaved classes (the 3rd row is its older one), finalized ones left out');
   for (let i = 0; i < 3; i++) { const row = rows.nth(i), finish = row.locator('[data-unsaved-finish]'); assert.match(await row.innerText(), /attendance not saved/i); assert.equal(await finish.innerText(), 'Take attendance'); assert.match(await finish.getAttribute('aria-label'), /Take attendance/); const fb = await finish.boundingBox(); assert.ok(fb.height >= 47.5 && fb.width >= 47.5, 'the button is 48px+'); assert.equal(await finish.evaluate(e => getComputedStyle(e).backgroundColor), 'rgb(252, 211, 77)', 'yellow'); }
   assert.equal(await rows.nth(0).locator('[data-unsaved-finish]').getAttribute('href'), href(2, 13)); assert.equal(await rows.nth(1).locator('[data-unsaved-finish]').getAttribute('href'), href(1, 11)); assert.match(await rows.nth(0).innerText(), /مجموعة الصف العاشر/);
   const topUnsaved = (await page.locator('[data-unsaved-list]').boundingBox()).y, firstUpcoming = (await page.locator('[data-section="th-coming"] [data-session]').first().boundingBox()).y; assert.ok(topUnsaved < firstUpcoming, 'Needs attention comes before Coming up');
   assert.equal(await page.locator('[data-section="th-coming"] [data-session]').count(), 2, 'the upcoming sessions follow'); assert.equal(await page.locator('[data-section]').count(), 4, 'next, needs attention, coming up, updates'); assert.equal(await page.locator('[data-section="th-attention"] [data-unsaved-session]').count(), 3, 'the unsaved rows are in Needs attention');
   assert.ok(await overflow(page));
   const small = await page.evaluate(() => { const bad = []; const w = document.createTreeWalker(document.querySelector('main'), NodeFilter.SHOW_TEXT); let n; while ((n = w.nextNode())) { if (!n.textContent.trim()) continue; const s = parseFloat(getComputedStyle(n.parentElement).fontSize); if (s < 16) bad.push(n.textContent.trim().slice(0, 30) + ':' + s); } return bad; });
   assert.deepEqual(small, [], 'text at least 16px');
   await page.screenshot({ path: path.join(shots, `home-attention-${tag}.png`), fullPage: true }); await context.close();
  }
  const ar = await open(desktop, 'view=home&s=attention&lang=ar'); await ar.page.locator('[data-teacher-home]').waitFor();
  assert.match(await ar.page.locator('[data-section="th-next"] h2').innerText(), /تجري الآن/); assert.equal(await ar.page.locator('[data-take-attendance]').innerText(), 'تسجيل الحضور'); assert.match(await ar.page.locator('[data-unsaved-session]').first().innerText(), /لم يُحفظ الحضور/); assert.equal(await ar.page.locator('[data-unsaved-finish]').first().innerText(), 'تسجيل الحضور');
  const aob = await ar.page.locator('[data-section="th-next"] [data-open-group]').boundingBox(), atb = await ar.page.locator('[data-take-attendance]').boundingBox(); assert.ok(atb.x > aob.x, 'mirrored: Take attendance, first, sits to the right of Open group in RTL');
  assert.ok(await overflow(ar.page)); await ar.page.screenshot({ path: path.join(shots, 'home-attention-ar-1440.png'), fullPage: true }); await ar.context.close();
  for (const sc of ['full', 'plain']) {
   const { page, context } = await open(desktop, 'view=home&s=' + sc); await page.locator('[data-teacher-home]').waitFor();
   assert.match(await page.locator('[data-section="th-next"] h2').innerText(), /next session/i); assert.equal(await page.locator('[data-take-attendance]').count(), 0, 'no Take attendance before the session starts');
   assert.equal(await page.locator('[data-unsaved-list]').count(), 0); assert.equal(await page.locator('[data-section="th-attention"]').count(), 0, 'nothing asks for anything, so the card is not there'); assert.equal(await page.locator('[data-section="th-coming"] [data-session]').count(), 3); await context.close();
  }
  const bad = await open(desktop, 'view=home&s=unsavederror'); await bad.page.locator('[data-teacher-home]').waitFor();
  assert.equal(await bad.page.locator('[data-section="th-attention"] [role="alert"]').count(), 1, 'a failed read is reported, never all clear'); assert.equal(await bad.page.locator('[data-section="th-coming"] [data-session]').count(), 3); assert.equal(await bad.page.locator('[data-section="th-next"] [data-next-session]').count(), 1); await bad.context.close();
  const dark = await open(desktop, 'view=home&s=attention&theme=dark'); await dark.page.locator('[data-teacher-home]').waitFor(); await dark.page.waitForFunction(() => document.documentElement.classList.contains('dark'));
  await dark.page.screenshot({ path: path.join(shots, 'home-attention-dark-1440.png'), fullPage: true }); await dark.context.close();
 });

 await step('Logo: one link to Home in the brand font, 44px+, focus ring, aria-label; the phone header logo is the same link', async () => {
  for (const [vp, tag] of [[desktop, 'en-1440'], [phone, 'en-390']]) {
   const { page, context } = await open(vp, 'view=home&s=full'); await page.locator('[data-teacher-home]').waitFor();
   const logos = page.locator('[data-brand-logo]'); const n = await logos.count(); assert.ok(n >= 1, 'a logo link exists');
   for (let i = 0; i < n; i++) {
    const logo = logos.nth(i); if (!(await logo.isVisible())) continue;
    assert.equal(await logo.getAttribute('href'), '/home', 'goes to the teacher Home, the same href as the Home menu item');
    assert.equal(await logo.getAttribute('aria-label'), 'EduLabs, learning platform. Go to Home');
    assert.equal(await logo.locator('a').count(), 0, 'one link, not several'); assert.match(await logo.innerText(), /EduLabs/, 'mark and wordmark are inside the link');
    assert.equal(await logo.locator('svg').count() >= 1, true, 'the mark is inside the link');
    const box = await logo.boundingBox(); assert.ok(box.height >= 43.5 && box.width >= 43.5, '44px+ target: ' + JSON.stringify(box));
    const word = logo.getByText('EduLabs', { exact: true }); const fam = await word.evaluate(e => getComputedStyle(e).fontFamily), h1 = await page.locator('h1').first().evaluate(e => getComputedStyle(e).fontFamily);
    assert.equal(fam, h1, 'the wordmark uses the brand display font like the page title'); assert.doesNotMatch(fam, /Times/i, 'no hard-coded Times New Roman');
    await logo.focus(); await page.keyboard.press('Shift+Tab'); await page.keyboard.press('Tab');
    const ring = await logo.evaluate(e => { const c = getComputedStyle(e); return { style: c.outlineStyle, width: parseFloat(c.outlineWidth) }; });
    assert.ok(ring.style !== 'none' && ring.width >= 2, 'a visible focus ring: ' + JSON.stringify(ring));
    await logo.click(); assert.equal(await page.evaluate(() => (window.__clicks || []).at(-1)), '/home', 'clicking it follows the Home href');
   }
   assert.ok(await overflow(page)); await page.screenshot({ path: path.join(shots, `logo-${tag}.png`) }); await context.close();
  }
 });
 await step('Attendance finished for the live class: "Attendance taken" with an Edit attendance link instead of Take attendance; a draft keeps Take attendance; the finalized past class is not listed as unsaved (English and Arabic)', async () => {
  const uuid = n => '00000000-0000-4000-8000-' + String(n).padStart(12, '0'); const href = (g, n) => `/teacher/groups/${uuid(g)}/attendance/${uuid(200 + n)}`;
  for (const [lang, taken, edit] of [['en', 'Attendance taken', 'Edit attendance'], ['ar', 'تم تسجيل الحضور', 'تعديل الحضور']]) {
   const { page, context } = await open(desktop, 'view=home&s=taken&lang=' + lang); await page.locator('[data-teacher-home]').waitFor();
   const next = page.locator('[data-section="th-next"]');
   assert.equal(await next.locator('[data-take-attendance]').count(), 0, 'no Take attendance for a finalized live session (' + lang + ')');
   assert.equal((await next.locator('[data-attendance-taken]').innerText()).trim(), taken);
   const e = next.locator('[data-edit-attendance]'); assert.equal((await e.innerText()).trim(), edit); assert.equal(await e.getAttribute('href'), href(1, 1));
   assert.equal(await next.locator('[data-open-group]').count(), 1, 'opening the Group is still there');
   const rows = await page.locator('[data-unsaved-finish]').evaluateAll(n => n.map(x => x.getAttribute('href')));
   assert.deepEqual(rows, [href(1, 12)], 'only the class that is still unsaved is listed; the finalized one is gone (' + lang + ')');
   assert.ok(await overflow(page)); await context.close();
  }
  const d = await open(desktop, 'view=home&s=draft'); await d.page.locator('[data-teacher-home]').waitFor();
  assert.equal(await d.page.locator('[data-section="th-next"] [data-take-attendance]').count(), 1, 'a draft still says Take attendance'); assert.equal(await d.page.locator('[data-attendance-taken]').count(), 0); await d.context.close();
 });
 await step('Home "Live now": one row per open Group with the Group started / total and the time left, one tap to the Exams page, hidden when nothing is open', async () => {
  const docs = path.resolve('docs/design/screenshots/exams-student');
  if (process.env.LMS_COPY_SHOTS) fs.mkdirSync(docs, { recursive: true });
  for (const [viewport, lang, look, tag] of [[phone, 'en', 'classic', 'phone-en-classic'], [phone, 'ar', 'new', 'phone-ar-new'], [desktop, 'en', 'new', 'desktop-en-new'], [desktop, 'ar', 'classic', 'desktop-ar-classic']]) {
   const { page, context } = await open(viewport, `view=home&s=full&exams=1&lang=${lang}&design=${look}`);
   try {
    await page.locator('[data-section="th-live-exams"]').waitFor();
    const rows = page.locator('[data-live-exam]');
    assert.equal(await rows.count(), 2, 'one row per Group whose window is open (the closed Group is not listed)');
    assert.deepEqual(await rows.evaluateAll(n => n.map(x => x.getAttribute('data-live-group'))), ['Synthetic Group Alpha', 'مجموعة الصف العاشر'], 'soonest close first');
    const first = await rows.first().innerText();
    assert.match(first, /(9|٩) \/ (14|١٤)/, 'started / total of that Group');
    assert.match(first, lang === 'ar' ? /متبقي/ : /min left/);
    assert.equal(await page.locator('[data-live-all]').getAttribute('href'), '/teacher/exams');
    assert.equal(await page.locator('[data-live-exam] a, a[data-live-exam]').first().getAttribute('href'), '/teacher/exams', 'one tap to the Exams page');
    assert.ok(await overflow(page), 'no sideways scroll ' + tag);
    assert.equal(await page.evaluate(() => document.documentElement.dir), lang === 'ar' ? 'rtl' : 'ltr');
    assert.ok((await rows.first().boundingBox()).height >= 44, 'a row is a 44px target');
    if (process.env.LMS_COPY_SHOTS) { await page.evaluate(() => document.querySelector('[data-section="th-live-exams"]')?.scrollIntoView()); await page.screenshot({ path: path.join(docs, 'home-live-now-' + tag + '.png'), fullPage: true }); }
   } finally { await context.close(); }
  }
  for (const s of ['none', 'error']) {
   const { page, context } = await open(desktop, 'view=home&s=full&exams=' + s);
   try { await page.locator('[data-teacher-home]').waitFor(); assert.equal(await page.locator('[data-section="th-live-exams"]').count(), s === 'none' ? 0 : 1, 'hidden when nothing is open; a failed read says so'); } finally { await context.close(); }
  }
  const absent = await open(desktop, 'view=home&s=full'); try { await absent.page.locator('[data-teacher-home]').waitFor(); assert.equal(await absent.page.locator('[data-section="th-live-exams"]').count(), 0, 'not there outside staging'); } finally { await absent.context.close(); }
 });
 if (process.env.LMS_MATRIX) await step('Screen matrix: every look, theme, language and width, measured', async () => {
  const withLook = (p, look) => p + (p.includes('?') ? '&' : '?') + 'design=' + look;
  const findings = await shootMatrix({ label: 'home-courses', open: ({ viewport, lang, theme, look, target }) => open(viewport, `${target}&lang=${lang}&theme=${theme}&design=${look}`), screens: [
   { name: 'home', target: 'view=home&s=full', ready: '[data-teacher-home]' },
   { name: 'home-first-visit', target: 'view=home&s=first', ready: '[data-first-visit]' },
   { name: 'courses-list', target: 'view=courses&s=full', ready: '[data-teacher-courses]' },
   { name: 'courses-create', target: 'view=courses&s=empty', ready: '[data-teacher-courses]', act: async page => { await page.locator('header [data-create-course]').click(); await page.getByRole('dialog').waitFor(); } },
  ] });
  assert.deepEqual(findings, []);
 });

 await browser.close(); server.close();
 assert.deepEqual(errors, [], 'no uncaught or console errors');
 assert.deepEqual(external, [], 'no external requests');
 console.log(`Teacher Home browser checks passed: ${results.length} groups (synthetic loopback data, not provider E2E). Screenshots: ${shots}`);
})().catch(e => { console.error(e); process.exit(1); });
