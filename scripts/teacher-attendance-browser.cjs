// Teacher Take attendance in Chromium: the real components, the REAL middleware in front of every page and API request,
// the real built CSS and fonts, and a fictional /api/study-groups with synthetic data only. Not provider acceptance.
// Needs LMS_BROWSER_RUNTIME / LMS_ESBUILD_RUNTIME, a Firebase-mode `npm run build` (CSS, fonts) and optionally LMS_FRESH_CSS (a Tailwind compile of app/globals.css).
const { shootMatrix } = require('./screen-matrix.cjs');
const fs = require('fs'), path = require('path'), http = require('http'), vm = require('vm'), assert = require('node:assert/strict'), ts = require('typescript');
const browserRuntime = process.env.LMS_BROWSER_RUNTIME, esbuildRuntime = process.env.LMS_ESBUILD_RUNTIME || path.resolve('node_modules');
if (!browserRuntime || !esbuildRuntime) throw Error('Set LMS_BROWSER_RUNTIME and LMS_ESBUILD_RUNTIME to existing Playwright/esbuild tooling');
const { chromium } = require(path.join(browserRuntime, 'playwright')), esbuild = require(path.join(esbuildRuntime, 'esbuild'));
const out = path.resolve('.local/teacher-attendance-browser'), shots = path.join(out, 'screenshots');
fs.mkdirSync(shots, { recursive: true });
for (const f of fs.readdirSync(shots)) if (f.endsWith('.png')) fs.unlinkSync(path.join(shots, f));
const cssDir = path.resolve('.next/static/css'), mediaDir = path.resolve('.next/static/media');
if (!fs.existsSync(cssDir)) throw Error('Run the Firebase-mode `npm run build` first: the real CSS and fonts are needed');
const css = fs.readdirSync(cssDir).filter(f => f.endsWith('.css')).map(f => fs.readFileSync(path.join(cssDir, f), 'utf8')).concat([require('./harness-css.cjs')()]).join('\n');
const fontVars = (css.match(/\.__variable_[a-z0-9]+\{[^}]*\}/g) || []).map(v => v.match(/^\.([^{]+)\{/)[1]).join(' ');

// ---- the real middleware.ts, run with Firebase staging on (same loader approach as scripts/teacher-settings-groups.test.cjs)
class NextResponse { constructor(kind, status, location) { this.kind = kind; this.status = status; this.location = location; } static next() { return new NextResponse('next', 200); } static json(_, o) { return new NextResponse('json', o.status); } static redirect(u) { return new NextResponse('redirect', 307, u.pathname); } }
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
import { DesignSettings } from '@/frontend/features/teacher-settings/design-settings';
import { TeacherGroupsList } from '@/frontend/features/teacher-groups/list-view';
import { TeacherGroupView } from '@/frontend/features/teacher-groups/group-view';
import { TeacherAttendanceView } from '@/frontend/features/teacher-attendance/attendance-view';
import { TeacherSettingsShell } from '@/frontend/features/teacher-settings/shell';
import { SettingsIndex } from '@/frontend/features/teacher-settings/settings-index';
import { TeacherAccountSection } from '@/frontend/features/teacher-settings/account-section';
import { TeacherNotificationsSection } from '@/frontend/features/teacher-settings/notifications-section';
import { TeacherCoursesView } from '@/frontend/features/teacher-home/courses-view';
import { AppearanceSettings } from '@/frontend/features/personalization/appearance-settings';
import { LanguageSettings } from '@/frontend/features/personalization/language-settings';
import { mapCourses, createTargets } from '@/shared/teacher-home';
const pathname = location.pathname;
const uuid = n => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
const courses = mapCourses({ ok: true, value: [{ id: uuid(10), organization_id: uuid(50), title: 'Synthetic Physics', status: 'published' }, { id: uuid(11), organization_id: uuid(50), title: 'Synthetic Chemistry', status: 'draft' }] });
const targets = createTargets([{ id: uuid(50), name: 'Synthetic space', status: 'active' }], [{ organization_id: uuid(50), role: 'teacher', status: 'active' }]);
let lang = 'en'; try { lang = localStorage.getItem('edulabs-lms-language') === 'ar' ? 'ar' : 'en'; } catch {}
document.documentElement.lang = lang; document.documentElement.dir = lang === 'ar' ? 'rtl' : 'ltr';
const section = pathname.split('/')[3] || '';
function Body() {
 if (pathname === '/teacher/courses') return <TeacherCoursesView courses={courses} targets={targets} />;
 if (pathname === '/teacher/groups') return <TeacherGroupsList />;
 const at = /^\\/teacher\\/groups\\/([0-9a-f-]{36})\\/attendance\\/([0-9a-f-]{36})$/.exec(pathname); if (at) return <TeacherAttendanceView groupId={at[1]} sessionId={at[2]} />;
 const m = /^\\/teacher\\/groups\\/([0-9a-f-]{36})$/.exec(pathname); if (m) return <TeacherGroupView groupId={m[1]} />;
 return <p>Harness page {pathname}</p>;
}
function Settings() {
 return <TeacherSettingsShell>
  {pathname === '/teacher/settings' ? <SettingsIndex />
   : section === 'account' ? <TeacherAccountSection />
   : section === 'language' ? <div data-settings-language className="space-y-6"><LanguageSettings /><AppearanceSettings /><DesignSettings /></div>
   : section === 'notifications' ? <TeacherNotificationsSection /> : <p>Harness page</p>}
 </TeacherSettingsShell>;
}
const isSettings = pathname === '/teacher/settings' || pathname.startsWith('/teacher/settings/');
document.documentElement.dataset.design = new URLSearchParams(location.search).get('design') === 'new' ? 'new' : 'classic';
createRoot(document.getElementById('root')).render(
 <LanguageProvider initialLanguage={lang}>
  <ThemeProvider attribute="class" defaultTheme="light" enableSystem={false} disableTransitionOnChange>
   <TeacherFrame>{isSettings ? <Settings /> : <Body />}</TeacherFrame>
  </ThemeProvider>
 </LanguageProvider>);
`;

// ---- fictional Groups service (synthetic data, relative to now)
const H = 3600000, D = 24 * H;
const uuid = n => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
const iso = t => new Date(t).toISOString();
const G = { alg: uuid(1), phys: uuid(2), old: uuid(3), other: uuid(4) };
const groups = () => ({
 [G.alg]: { id: G.alg, offering_id: uuid(101), offering_name: 'Synthetic Maths', name: 'Synthetic Algebra Group', description: '', mode: 'center', location: 'Synthetic Centre, Room 4', join_url: '', instructions: 'Bring the red notebook.', capacity: 20, status: 'active', version: 3, staff: true, instructor: true },
 [G.phys]: { id: G.phys, offering_id: uuid(102), offering_name: 'Synthetic Science', name: 'مجموعة الفيزياء', description: '', mode: 'online', location: '', join_url: 'https://meet.example.test/room', instructions: '', capacity: null, status: 'active', version: 1, staff: true, instructor: false },
 [G.old]: { id: G.old, offering_id: uuid(101), offering_name: 'Synthetic Maths', name: 'Synthetic Archived Group', description: '', mode: 'center', location: 'Synthetic Centre', join_url: '', instructions: '', capacity: 12, status: 'archived', version: 2, staff: true, instructor: true },
 [G.other]: { id: G.other, offering_id: uuid(103), offering_name: 'Synthetic Other', name: 'Not managed by this teacher', description: '', mode: 'online', location: '', join_url: '', instructions: '', capacity: null, status: 'active', version: 1, staff: false, instructor: false },
});
const schedules = { [G.alg]: [{ weekday: 3, time: '17:00', durationMinutes: 90 }, { weekday: 0, time: '17:00', durationMinutes: 90 }], [G.phys]: [{ weekday: 1, time: '18:30', durationMinutes: 60 }], [G.old]: [], [G.other]: [] };
function seed() {
 const now = Date.now(), sessions = {}, members = {}, mk = (g, n, start, extra = {}) => ({ id: uuid(1000 + g * 100 + n), group_id: uuid(g), title: 'Synthetic lesson ' + n, starts_at: iso(start), ends_at: iso(start + H), mode: 'online', location: '', join_url: '', instructions: '', cancelled: false, version: 1, attendance_state: start > now ? 'draft' : 'finalized', ...extra });
 sessions[G.alg] = [mk(1, 1, now + 2 * D), mk(1, 2, now + 5 * D), mk(1, 3, now + 9 * D), mk(1, 4, now + 12 * D, { cancelled: true })];
 for (let i = 0; i < 40; i++) sessions[G.alg].push(mk(1, 10 + i, now - (i + 1) * 3 * D, { attendance_state: i === 0 ? 'draft' : i === 1 ? 'reopened' : 'finalized' }));
 sessions[G.phys] = [mk(2, 1, now + D), mk(2, 2, now + 8 * D), mk(2, 3, now - 6 * D), mk(2, 4, now - 13 * D)];
 sessions[G.old] = [mk(3, 1, now - 60 * D), mk(3, 2, now - 67 * D)];
 sessions[G.other] = [];
 members[G.alg] = Array.from({ length: 14 }, (_, i) => ({ id: uuid(5000 + i), user_id: uuid(6000 + i), display_name: 'Synthetic student ' + (i + 1), starts_at: iso(now - 90 * D), ends_at: i >= 12 ? iso(now - 10 * D) : null, eligible: true }));
 members[G.phys] = Array.from({ length: 30 }, (_, i) => ({ id: uuid(7000 + i), user_id: uuid(8000 + i), display_name: i === 0 ? 'طالب تجريبي' : 'Synthetic pupil ' + (i + 1), starts_at: iso(now - 90 * D), ends_at: null, eligible: true }));
 members[G.old] = []; members[G.other] = [];
 return { groups: groups(), sessions, members };
}
const att = {};
const S = { scenario: 'demo', fail: {}, cmd: 'ok', delay: 0, posts: [], data: seed() };
S.data.sessions[G.phys].find(s => s.id === uuid(1203)).attendance_state = 'draft';
const reset = () => { S.rosterDelay = 0; S.rosterReads = []; S.scenario = 'demo'; S.fail = {}; S.cmd = 'ok'; S.delay = 0; S.posts = []; S.data = seed(); S.data.sessions[G.phys].find(s => s.id === uuid(1203)).attendance_state = 'draft'; for (const k of Object.keys(att)) delete att[k]; };
const take = key => { if ((S.fail[key] || 0) > 0) { S.fail[key]--; return true; } return false; };
const PAGE = 25;
class Fail { constructor(status) { this.status = status; } }
function view(body) {
 const { groupId, data: { section, page = 0 } } = body, now = Date.now();
 if (!groupId) {
  if (take('overview')) throw new Fail(S.fail.overviewStatus || 503);
  const all = S.scenario === 'cleared' ? [] : Object.values(S.data.groups);
  return { rows: all.slice(page * PAGE, page * PAGE + PAGE), page, hasMore: all.length > (page + 1) * PAGE, serverNow: iso(now) };
 }
 const g = S.data.groups[groupId]; if (!g) throw new Fail(403);
 if (S.fail['forbidden:' + groupId]) throw new Fail(403);
 if (section === 'detail') { if (take('detail:' + groupId)) throw new Fail(503); return { group: g, schedules: schedules[groupId], serverNow: iso(now) }; }
 if (section === 'sessions') {
  if (take('sessions:' + groupId)) throw new Fail(503);
  const list = S.scenario === 'cleared' ? [] : S.data.sessions[groupId], live = s => !s.cancelled && Date.parse(s.ends_at) > now;
  const sorted = [...list].sort((a, b) => (live(b) ? 1 : 0) - (live(a) ? 1 : 0) || (live(a) ? Date.parse(a.starts_at) - Date.parse(b.starts_at) : Date.parse(b.starts_at) - Date.parse(a.starts_at)));
  const rows = sorted.slice(page * PAGE, page * PAGE + PAGE).map(s => ({ ...s, state: s.cancelled ? 'cancelled' : Date.parse(s.ends_at) <= now ? 'completed' : Date.parse(s.starts_at) <= now ? 'ongoing' : 'upcoming' }));
  return { rows, page, serverNow: iso(now), nextSession: sorted.find(live) ?? null, catchingUp: false, hasMore: sorted.length > (page + 1) * PAGE };
 }
 if (section === 'members') {
  if (take('members:' + groupId)) throw new Fail(503);
  const list = S.scenario === 'cleared' ? [] : S.data.members[groupId];
  return { rows: list.slice(page * PAGE, page * PAGE + PAGE), page, hasMore: list.length > (page + 1) * PAGE };
 }
 if (/^[0-9a-f-]{36}$/.test(section)) {
  const s = S.data.sessions[groupId].find(x => x.id === section); if (!s) throw new Fail(403);
  if (take('roster:' + section)) throw new Fail(503);
  const all = roster(groupId, s);
  return { rows: all.slice(page * PAGE, page * PAGE + PAGE), page, hasMore: all.length > (page + 1) * PAGE, session: s, counts: { attended: all.filter(r => r.status === 'attended').length, absent: all.filter(r => r.status === 'absent').length, not_marked: all.filter(r => r.status === 'not_marked').length } };
 }
 throw new Fail(400);
}
function roster(groupId, session) {
 if (!att[session.id]) {
  const base = S.scenario === 'big' ? Array.from({ length: 130 }, (_, i) => ({ user_id: uuid(20000 + i), display_name: 'Synthetic big ' + (i + 1) })) : S.data.members[groupId].filter(m => m.ends_at == null).map(m => ({ user_id: m.user_id, display_name: m.display_name }));
  att[session.id] = base.map((b, i) => ({ ...b, status: session.attendance_state === 'finalized' ? (i % 3 === 0 ? 'absent' : 'attended') : 'not_marked' }));
 }
 return att[session.id];
}
function command(body) {
 const { action, groupId, version, data } = body, g = S.data.groups[groupId];
 if (S.cmd === 'denied') throw new Fail(403);
 if (S.cmd === 'changed') throw new Fail(409);
 if (!g) throw new Fail(403);
 if (action === 'archive') { if (version !== g.version) throw new Fail(409); g.status = 'archived'; g.version++; for (const s of S.data.sessions[groupId]) if (Date.parse(s.starts_at) > Date.now()) s.cancelled = true; return { ok: true }; }
 if (action === 'one-off') { if (version !== g.version) throw new Fail(409); S.data.sessions[groupId].push({ id: uuid(9000 + S.data.sessions[groupId].length), group_id: groupId, title: data.title, starts_at: data.startsAt, ends_at: data.endsAt, mode: g.mode, location: '', join_url: '', instructions: '', cancelled: false, version: 1, attendance_state: 'draft' }); g.version++; return { ok: true }; }
 if (action === 'session') { const s = S.data.sessions[groupId].find(x => x.id === data.sessionId); if (!s || s.version !== data.sessionVersion || data.operation !== 'cancel') throw new Fail(409); s.cancelled = true; s.version++; return { ok: true }; }
 if (['attendance', 'finalize', 'reopen'].includes(action)) {
  const s = S.data.sessions[groupId].find(x => x.id === data.sessionId); if (!s) throw new Fail(403);
  if (data.sessionVersion !== s.version) throw new Fail(409);
  const all = roster(groupId, s);
  if (action === 'attendance') {
   if (take('save')) throw new Fail(503);
   if (s.attendance_state === 'finalized') throw new Fail(409);
   if (!Array.isArray(data.marks) || data.marks.length > 100) throw new Fail(400);
   for (const m of data.marks) { const r = all.find(x => x.user_id === m.userId); if (!r || !['attended', 'absent', 'not_marked'].includes(m.status)) throw new Fail(400); r.status = m.status; }
  } else if (action === 'finalize') {
   if (!g.instructor) throw new Fail(403);
   if (s.attendance_state === 'finalized') throw new Fail(409); s.attendance_state = 'finalized';
  } else {
   if (!g.instructor) throw new Fail(403);
   if (s.attendance_state !== 'finalized' || !data.reason || data.reason.trim().length < 3) throw new Fail(400); s.attendance_state = 'reopened';
  }
  s.version++; g.version++; return action === 'attendance' && S.reply === 'group' ? { id: groupId, version: g.version, sessionId: s.id } : { ...s };
 }
 throw new Fail(404);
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
  if (url.pathname === '/__ctl') { const parts = []; req.on('data', c => parts.push(c)); req.on('end', () => { const b = JSON.parse(Buffer.concat(parts) || '{}'); if (b.reset) reset(); if (b.scenario) S.scenario = b.scenario; if (b.cmd) S.cmd = b.cmd; if (b.delay !== undefined) S.delay = b.delay; if (b.rosterDelay !== undefined) { S.rosterDelay = b.rosterDelay; S.rosterReads = []; } Object.assign(S.fail, b.fail || {}); send({ posts: S.posts }); }); return; }
  if (url.pathname === '/__posts') return send(S.posts);
  if (url.pathname === '/__roster-reads') return send(S.rosterReads || []);
  // Everything else goes through the real middleware first.
  requests.push(req.method + ' ' + url.pathname);
  const decision = gate(url.pathname);
  if (decision.kind === 'json') return send({ error: 'This legacy workflow is unavailable in Firebase staging.' }, decision.status);
  if (decision.kind === 'redirect') { res.statusCode = 307; res.setHeader('Location', decision.location); return res.end(); }
  if (url.pathname === '/api/study-groups' && req.method === 'POST') {
   const parts = []; req.on('data', c => parts.push(c)); req.on('end', () => {
    const body = JSON.parse(Buffer.concat(parts)), lost = body.action !== 'view' && S.cmd === 'lost';
    if (body.action !== 'view') S.posts.push(body);
    if (lost) return req.socket.destroy();
    const run = () => { try { send(body.action === 'view' ? view(body) : command(body)); } catch (e) { if (e instanceof Fail) return send({ error: 'x' }, e.status); throw e; } };
    // A roster read can be slowed (rosterDelay) and is logged with when it started and ended, to show which pages were asked for together.
    const isRoster = body.action === 'view' && /^[0-9a-f-]{36}$/.test(body.data?.section || '');
    if (isRoster && S.rosterDelay) { const startedAt = Date.now(); setTimeout(() => { run(); (S.rosterReads ||= []).push({ page: body.data.page || 0, startedAt, endedAt: Date.now() }); }, S.rosterDelay); }
    else if (body.action !== 'view' && S.delay) setTimeout(run, S.delay); else run();
   }); return;
  }
  // The Groups list's report line (claude/reports) reads GET /api/teacher/reports/groups: the same synthetic fixture as the other harnesses.
  { const report = require('./reports-fixture.cjs')(url); if (report) return send(report.body, report.status); }
  if (url.pathname.startsWith('/api/')) { if (url.pathname === '/api/communications') return send({ rows: [], page: 0, unread: 0 }); if (url.pathname === '/api/user/status') return send({ user: { role: 'teacher' } }); return send({ error: 'harness: not served' }, 404); }
  res.setHeader('Content-Type', 'text/html; charset=utf-8'); res.setHeader('Cache-Control', 'no-store');
  res.end(`<!doctype html><html lang="en" data-lms-appearance><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Harness</title><link rel="stylesheet" href="/__style.css"></head><body class="${fontVars} font-sans"><div id="root"></div><script src="/__app.js"></script></body></html>`);
 });
 await new Promise(r => server.listen(0, '127.0.0.1', r));
 const origin = 'http://127.0.0.1:' + server.address().port;
 const ctl = body => fetch(origin + '/__ctl', { method: 'POST', body: JSON.stringify(body) }).then(r => r.json());
 const browser = await chromium.launch({ headless: true, executablePath: process.env.LMS_CHROMIUM_EXECUTABLE });
 const errors = [], results = [], external = [], dialogs = [];
 const phone = { width: 390, height: 844 }, desktop = { width: 1440, height: 900 };
 const open = async (viewport, pathAndQuery, { lang = 'en', theme = 'light', clock = false } = {}) => {
  const context = await browser.newContext({ viewport, locale: lang });
  await context.addInitScript(([l, t]) => { try { localStorage.setItem('edulabs-lms-language', l); localStorage.setItem('edulabs-lms-appearance', t); } catch {} }, [lang, theme]);
  const page = await context.newPage();
  page.on('pageerror', e => { errors.push(e.message); console.error('PAGEERROR', e.message.slice(0, 300)); });
  page.on('console', m => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push(m.text()); });
  page.on('dialog', d => { dialogs.push(d.type()); d.accept().catch(() => {}); });
  await page.route('**/*', r => { if (r.request().url().startsWith(origin)) return r.continue(); external.push(r.request().url()); return r.abort(); });
  if (clock) await page.clock.install();
  await page.goto(origin + pathAndQuery);
  return { page, context };
 };
 const overflow = page => page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1);
 const only = process.env.LMS_ONLY_STEPS ? new RegExp(process.env.LMS_ONLY_STEPS) : null;
 const step = async (name, fn) => { if (only && !only.test(name)) return; try { await ctl({ reset: true }); await fn(); results.push('PASS ' + name); console.log('PASS', name); } catch (e) { console.log('FAIL', name); throw e; } };
 // New's rows arrive one after another: a picture is of the page at rest, not of that.
 const shot = async (page, name, full = true) => { await page.evaluate(() => document.getAnimations().forEach(a => { try { a.finish(); } catch { /* an endless pulse */ } })); await page.screenshot({ path: path.join(shots, name + '.png'), fullPage: full }); };
 const lum = c => { const m = c.match(/\d+(\.\d+)?/g).map(Number).slice(0, 3).map(v => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }); return 0.2126 * m[0] + 0.7152 * m[1] + 0.0722 * m[2]; };
 const ratio = (a, b) => { const x = lum(a), y = lum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
 const contrast = page => page.evaluate(() => { const parse = c => { const m = c.match(/[0-9.]+/g).map(Number); return { r: m[0], g: m[1], b: m[2], a: m.length > 3 ? m[3] : 1 }; }; const effective = el => { const layers = []; for (let e = el; e; e = e.parentElement) { const c = parse(getComputedStyle(e).backgroundColor); if (c.a > 0) layers.push(c); if (c.a === 1) break; } let base = { r: 255, g: 255, b: 255 }; for (const l of layers.reverse()) base = { r: l.r * l.a + base.r * (1 - l.a), g: l.g * l.a + base.g * (1 - l.a), b: l.b * l.a + base.b * (1 - l.a) }; return 'rgb(' + base.r + ', ' + base.g + ', ' + base.b + ')'; }; return [...document.querySelectorAll('main p, main h1, main h2, main a, main span, main button, main dt, main dd, main li, main label')].filter(e => [...e.childNodes].some(n => n.nodeType === 3 && n.textContent.trim())).map(e => ({ t: e.textContent.trim().slice(0, 24), color: getComputedStyle(e).color, back: effective(e) })); }).then(pairs => pairs.filter(p => ratio(p.color, p.back) < 4.5).map(p => `${p.t} ${p.color} on ${p.back}`));
 const smallText = page => page.evaluate(() => { const bad = []; const w = document.createTreeWalker(document.querySelector('main'), NodeFilter.SHOW_TEXT); let n; while ((n = w.nextNode())) { if (!n.textContent.trim()) continue; const el = n.parentElement; if (el.closest('[data-teacher-footer]')) continue; const s = parseFloat(getComputedStyle(el).fontSize); if (s < 12 && !el.closest('[aria-hidden="true"]')) bad.push(n.textContent.trim().slice(0, 30) + ':' + s); } return bad; });
 const tinyTargets = page => page.evaluate(() => [...document.querySelectorAll('main a, main button, main input, main select')].filter(e => { const r = e.getBoundingClientRect(); return r.width && (r.height < 43.5 || r.width < 43.5) && !e.closest('[hidden]') && getComputedStyle(e).visibility !== 'hidden'; }).map(e => (e.textContent || e.getAttribute('aria-label') || e.tagName).trim().slice(0, 30) + ':' + Math.round(e.getBoundingClientRect().width) + 'x' + Math.round(e.getBoundingClientRect().height)));
 const forbidden = /organi[sz]ation|tenant|\bslug\b|program(me)?s?\b|\bstages?\b|\bmodules?\b|\boffering|website studio|منظمة|مؤسسة|وحدة|برنامج|مرحلة/i;
 const main = page => page.locator('main').innerText();

 const sid = { draft: uuid(1110), reopened: uuid(1111), finalized: uuid(1112), phys: uuid(1203), cancelled: uuid(1104), future: uuid(1101) };
 const at = (g, s) => `/teacher/groups/${g}/attendance/${s}`;
 const posts = async () => (await ctl({})).posts;
 const rows = page => page.locator('[data-student]');
 const counts = page => page.locator('[data-counts]').innerText().then(t => t.replace(/\s+/g, ' ').trim());
 const ready = async page => { await page.locator('[data-status-wait], [data-student]').first().waitFor(); };

 // ------------------------------------------------------------------ the real middleware in front of the harness
 let probes = 0;
 await step('Middleware: the attendance page is reachable; lookalikes are not; the API behind the catch-all stays 503', async () => {
  const get = (p, init) => fetch(origin + p, { redirect: 'manual', ...init });
  assert.equal((await get(at(G.alg, sid.draft))).status, 200);
  for (const bad of [`/teacher/groups/${G.alg}/attendance`, `/teacher/groups/${G.alg}/attendance/`, `/teacher/groups/${G.alg}/attendance/not-a-uuid`, `/teacher/groups/${G.alg}/attendance/${sid.draft}/`, `/teacher/groups/${G.alg}/attendance/${sid.draft}/finalize`, `/teacher/attendance/${sid.draft}`]) {
   const r = await get(bad); assert.equal(r.status, 307, bad); assert.equal(r.headers.get('location'), '/unavailable', bad);
  }
  assert.equal((await get('/api/teacher/attendance')).status, 503);
  probes = requests.length;
 });

 // ------------------------------------------------------------------ the main flow
 const tap = (page, i, m) => rows(page).nth(i).locator(`[data-mark-button="${m}"]`).click();
 const attPosts = async () => (await posts()).filter(x => x.action === 'attendance');
 const saved = page => page.locator('[data-save-state="saved"]').waitFor();
 const saveLine = page => page.locator('[data-save-line]').innerText().then(t => t.replace(/\s+/g, ' ').trim());
 // With the fake clock: let every automatic retry come due until the sheet gives up and shows Retry.
 const giveUp = async page => { for (let i = 0; i < 9; i++) { if (await page.locator('[data-save-state="error"]').count()) return; await page.clock.fastForward(16000); await new Promise(r => setTimeout(r, 150)); } await page.locator('[data-save-state="error"]').waitFor(); };
 const guarded = page => page.evaluate(() => { const e = new Event('beforeunload', { cancelable: true }); window.dispatchEvent(e); return e.defaultPrevented; });
 const waitPosts = async n => { for (let i = 0; i < 200 && (await attPosts()).length < n; i++) await new Promise(r => setTimeout(r, 25)); assert.ok((await attPosts()).length >= n, 'expected ' + n + ' save calls'); };
 const geometry = page => page.evaluate(() => [...document.querySelectorAll('[data-student]')].map(li => { const r = li.getBoundingClientRect(), n = li.querySelector('p').getBoundingClientRect(); return [Math.round(r.top + scrollY), Math.round(r.height), Math.round(n.left)]; }));
 await step('Desktop English: flat sheet, every tap saved by itself in order, Finish, the finished view is the same screen read-only, Edit asks for a reason', async () => {
  const { page, context } = await open(desktop, at(G.alg, sid.draft)); await rows(page).first().waitFor();
  assert.equal(await page.locator('h1').innerText(), 'Synthetic lesson 10', 'the class title, no "Session N"');
  assert.equal(await page.locator('[data-back]').getAttribute('href'), '/teacher/groups/' + G.alg); assert.match(await page.locator('[data-back]').innerText(), /Back to Synthetic Algebra Group/);
  assert.match(await page.locator('[data-session-subtitle]').innerText(), /\d[\s\S]*Online/);
  const help = page.locator('[data-tour="help"]'); assert.equal(await help.count(), 1, 'the tour target stays in the page'); assert.equal(await help.isVisible(), true, 'the Helper\'s "?" is shown'); assert.equal(await page.locator('main button:has-text("?"):not([data-help-button])').count(), 0);
  for (const t of ['status-bar', 'mark-all', 'student-rows', 'save-actions']) assert.equal(await page.locator(`[data-tour="${t}"]`).count(), 1, t);
  assert.equal(await counts(page), '0 present · 0 absent · 12 not marked'); assert.equal(await page.locator('[data-mark-all]').innerText(), 'Mark the rest present');
  assert.equal(await page.locator('[data-save-draft]').count(), 0, 'no Save draft'); assert.equal(await page.locator('[data-sheet-badge]').count(), 0, 'no status bar');
  assert.equal(await page.locator('[data-finalize]').innerText(), 'Finish attendance'); assert.equal(await saveLine(page), 'Saved as you tap');
  assert.equal(await rows(page).count(), 12); assert.equal(await page.locator('[data-mark-button]').count(), 24, 'Present and Absent only');
  const flat = await page.evaluate(() => ({ card: document.querySelector('[data-student-list]').classList.contains('d-card'), rowBoxes: [...document.querySelectorAll('[data-student-list] > li')].filter(e => getComputedStyle(e).boxShadow !== 'none' || getComputedStyle(e).borderTopWidth !== '0px').length, yellow: document.querySelectorAll('[class*="bg-amber"]').length }));
  assert.deepEqual(flat, { card: true, rowBoxes: 0, yellow: 0 }, 'one card per the board, rows inside it with no box of their own, and nothing yellow');
  // Every tap saves at once, one call after another, each with the version the database holds now.
  await tap(page, 0, 'attended'); assert.equal(await counts(page), '1 present · 0 absent · 11 not marked', 'the screen answers at once'); await waitPosts(1); await saved(page);
  await tap(page, 1, 'absent'); await waitPosts(2); await saved(page);
  let p = await attPosts(); assert.deepEqual(p.map(x => x.data.sessionVersion), [1, 2]); assert.deepEqual(p[0].data.marks, [{ userId: uuid(6000), status: 'attended' }]); assert.deepEqual(p[1].data.marks, [{ userId: uuid(6001), status: 'absent' }]);
  assert.deepEqual(Object.keys(p[0].data).sort(), ['marks', 'sessionId', 'sessionVersion']); assert.equal(await saveLine(page), 'Saved');
  await tap(page, 0, 'attended'); assert.equal(await rows(page).nth(0).getAttribute('data-mark'), 'not_marked', 'pressing it again clears it'); await waitPosts(3); await saved(page);
  assert.equal((await attPosts())[2].data.marks[0].status, 'not_marked');
  // Fast taps while a save is slow: nothing is lost, nothing overlaps, Finish waits.
  await ctl({ delay: 300 });
  await tap(page, 2, 'attended'); await tap(page, 3, 'attended'); await tap(page, 4, 'absent');
  assert.equal(await counts(page), '2 present · 2 absent · 8 not marked'); assert.equal(await page.locator('[data-finalize]').isDisabled(), true, 'Finish waits for the saves'); assert.equal(await saveLine(page), 'Saving…');
  await saved(page); await ctl({ delay: 0 }); assert.equal(await page.locator('[data-finalize]').isDisabled(), false);
  p = await attPosts(); assert.deepEqual(p.map(x => x.data.sessionVersion), p.map((_, i) => i + 1), 'each call used the version the previous one produced');
  const sent = new Map(); for (const x of p) for (const m of x.data.marks) sent.set(m.userId, m.status);
  assert.deepEqual([sent.get(uuid(6002)), sent.get(uuid(6003)), sent.get(uuid(6004))], ['attended', 'attended', 'absent'], 'every fast tap reached the database');
  const again = await open(desktop, at(G.alg, sid.draft)); await rows(again.page).first().waitFor(); assert.equal(await counts(again.page), '2 present · 2 absent · 8 not marked', 'what is on screen is what was saved'); await again.context.close();
  await page.locator('[data-mark-all]').click(); assert.equal(await counts(page), '10 present · 2 absent · 0 not marked', 'only the 8 unmarked students became present; the 2 absent marks stayed'); assert.equal(await page.locator('[data-mark-all]').count(), 0, 'nothing left to mark'); await tap(page, 2, 'absent'); assert.equal(await counts(page), '9 present · 3 absent · 0 not marked'); await saved(page);
  await shot(page, 'attendance-draft-en-1440');
  const editable = await geometry(page);
  // Finish: asks first, then sends the version the last save produced.
  const lastVersion = (await attPosts()).at(-1).data.sessionVersion;
  await page.locator('[data-finalize]').click(); await page.locator('[data-confirm-finalize]').waitFor(); assert.match(await page.locator('[data-confirm-finalize]').innerText(), /Finish attendance\? The list is locked until you edit it again\./);
  assert.equal(await page.locator('[data-unmarked-warning]').count(), 0, 'nothing unmarked, nothing to warn about');
  const refreshesBefore = await page.evaluate(() => window.__refreshes);
  await page.locator('[data-confirm-finalize-yes]').click(); await page.locator('[data-finished]').waitFor();
  assert.ok(await page.evaluate(() => window.__refreshes) > refreshesBefore, 'finishing asks the server-rendered pages (Home, Groups) again, so none shows the old state');
  p = (await posts()).filter(x => x.action === 'finalize'); assert.equal(p.length, 1); assert.equal(p[0].data.sessionVersion, lastVersion + 1);
  // The finished view: the same screen, read-only, in the same positions.
  assert.equal(await counts(page), 'Finished · 9 present · 3 absent'); assert.equal(await page.locator('[data-mark-button]').count(), 0, 'the list is locked'); assert.equal(await page.locator('[data-mark-all]').count(), 0);
  assert.deepEqual(await geometry(page), editable, 'same rows in the same positions');
  const flatLabel = await rows(page).nth(2).locator('[data-mark-text]').evaluate(e => { const s = getComputedStyle(e), r = e.getBoundingClientRect(); return { border: s.borderTopWidth, shadow: s.boxShadow, bg: s.backgroundColor, radius: s.borderTopLeftRadius, height: Math.round(r.height), size: s.fontSize }; });
  assert.deepEqual([flatLabel.border, flatLabel.shadow, flatLabel.bg, flatLabel.radius], ['0px', 'none', 'rgba(0, 0, 0, 0)', '0px'], 'a finished result is flat: no border, shadow, fill or button shape'); assert.ok(flatLabel.height < 40, 'smaller than the 48px buttons it replaces: ' + flatLabel.height); assert.ok(parseFloat(flatLabel.size) >= 16);
  assert.equal(await rows(page).nth(2).locator('[data-mark-text]').innerText(), 'Absent'); assert.equal(await rows(page).nth(0).locator('[data-mark-text]').innerText(), 'Present');
  assert.equal(await page.locator('[data-finalize]').count(), 0); assert.equal(await page.locator('[data-reopen]').innerText(), 'Edit attendance'); assert.equal(await page.locator('[data-edit-hint]').innerText(), 'Editing asks for a short reason'); assert.equal(await page.locator('[data-save-line]').count(), 0, 'the hint moved up with the button');
  const edit = await page.locator('[data-reopen]').evaluate(e => getComputedStyle(e).backgroundColor); assert.ok(lum(edit) > 0.85, 'outlined and light, not filled: ' + edit); assert.equal(await page.locator('[data-reopen]').evaluate(e => getComputedStyle(e).borderTopWidth), '2px');
  await shot(page, 'attendance-finished-en-1440');
  // Edit needs a reason.
  await page.locator('[data-reopen]').click(); await page.locator('[data-reopen-reason]').waitFor();
  await page.waitForFunction(() => document.activeElement?.hasAttribute('data-reopen-reason')); await page.waitForFunction(() => { const r = document.querySelector('[data-reopen-reason]').getBoundingClientRect(); return r.top >= 0 && r.bottom <= innerHeight; }, null, { timeout: 3000 }); // the page scrolls down to it from the button at the top
  await page.locator('[data-confirm-reopen-yes]').click(); assert.match(await page.locator('[data-confirm-reopen] [role="alert"]').innerText(), /at least 3 characters/); assert.equal((await posts()).filter(x => x.action === 'reopen').length, 0, 'nothing is sent without a reason');
  await page.locator('[data-reopen-reason]').fill('Wrong list'); await page.locator('[data-confirm-reopen-yes]').click(); await page.locator('[data-mark-button]').first().waitFor();
  p = (await posts()).filter(x => x.action === 'reopen'); assert.equal(p.length, 1); assert.equal(p[0].data.reason, 'Wrong list'); assert.equal(p[0].data.sessionVersion, lastVersion + 2);
  assert.equal(await page.locator('[data-mark-button]').count(), 24, 'reopened behaves as a draft'); assert.equal(await page.locator('[data-finished]').count(), 0); assert.equal(await saveLine(page), 'Saved as you tap');
  assert.doesNotMatch(await main(page), forbidden);
  await context.close();
 });
 await step('Finish warns about students who are not marked, and a reopened sheet opens editable', async () => {
  const { page, context } = await open(desktop, at(G.alg, sid.reopened)); await rows(page).first().waitFor();
  assert.equal(await page.locator('[data-mark-button]').count(), 24); await page.locator('[data-finalize]').click();
  assert.match(await page.locator('[data-confirm-finalize]').innerText(), /12 students are not marked yet/);
  await page.getByRole('button', { name: 'Keep editing' }).click(); assert.equal(await page.locator('[data-confirm-finalize]').count(), 0); assert.equal((await posts()).filter(x => x.action === 'finalize').length, 0);
  await context.close();
 });
 await step('A finalized sheet opens read-only; only the course instructor can finish or edit; a teaching assistant still saves taps', async () => {
  const fin = await open(desktop, at(G.alg, sid.finalized)); await rows(fin.page).first().waitFor();
  assert.equal(await fin.page.locator('[data-mark-button]').count(), 0); assert.equal(await fin.page.locator('[data-reopen]').count(), 1);
  assert.match(await counts(fin.page), /^Finished · \d+ present · \d+ absent$/); await fin.context.close();
  const { page, context } = await open(desktop, at(G.phys, sid.phys)); await rows(page).first().waitFor();
  assert.equal(await page.locator('[data-finalize]').count(), 0); assert.equal(await page.locator('[data-reopen]').count(), 0); assert.match(await page.locator('[data-only-instructor]').innerText(), /Only the course instructor/);
  assert.equal(await rows(page).count(), 30);
  await page.locator('[data-mark-all]').click(); await waitPosts(1); await saved(page);
  assert.equal((await attPosts()).length, 1); assert.equal((await attPosts())[0].data.marks.length, 30); await context.close();
 });
 await step('A long list is read in full and saved in parts of at most 100 marks, each with the version the database holds now', async () => {
  await ctl({ scenario: 'big' });
  const { page, context } = await open(desktop, at(G.alg, sid.draft)); await page.locator('[data-student]').first().waitFor(); await page.waitForFunction(() => document.querySelectorAll('[data-student]').length === 130);
  assert.equal(await counts(page), '0 present · 0 absent · 130 not marked');
  await page.locator('[data-mark-all]').click(); await waitPosts(2); await saved(page);
  const p = await attPosts(); assert.deepEqual(p.map(x => x.data.marks.length), [100, 30]); assert.deepEqual(p.map(x => x.data.sessionVersion), [1, 2]);
  await page.locator('[data-finalize]').click(); await page.locator('[data-confirm-finalize-yes]').click(); await page.locator('[data-finished]').waitFor(); assert.equal(await counts(page), 'Finished · 130 present · 0 absent');
  await context.close();
 });

 await step('A long list: after the first page the others are asked for together (four at a time), each page once, and the list is the same', async () => {
  await ctl({ scenario: 'big', rosterDelay: 150 });
  const started = Date.now();
  const { page, context } = await open(desktop, at(G.alg, sid.draft)); await page.waitForFunction(() => document.querySelectorAll('[data-student]').length === 130);
  const took = Date.now() - started;
  const reads = await (await fetch(origin + '/__roster-reads')).json();
  assert.deepEqual(reads.map(r => r.page).sort((a, b) => a - b), [0, 1, 2, 3, 4, 5], 'six pages of 25 for 130 students, each read once');
  const byPage = Object.fromEntries(reads.map(r => [r.page, r]));
  assert.ok(byPage[1].startedAt >= byPage[0].endedAt - 20, 'the other pages wait for the first one: it says how long the list is');
  for (const p of [2, 3, 4]) assert.ok(byPage[p].startedAt < byPage[1].endedAt, 'pages 1 to 4 are in flight together (page ' + p + ' started before page 1 ended)');
  assert.ok(byPage[5].startedAt >= Math.min(...[1, 2, 3, 4].map(p => byPage[p].endedAt)) - 20, 'the sixth page is the second batch');
  console.log('  130 students, 150 ms a call: the list was on screen after ' + took + ' ms (six calls in a row: at least ' + 150 * 6 + ' ms)');
  assert.ok(took < 150 * 6 - 100, 'six pages in a row would take at least ' + 150 * 6 + ' ms, it took ' + took);
  assert.equal(await counts(page), '0 present · 0 absent · 130 not marked');
  const names = await page.locator('[data-student]').evaluateAll(els => els.map(e => e.getAttribute('data-student')));
  assert.equal(new Set(names).size, 130, 'no student twice');
  await ctl({ rosterDelay: 0 });
  await context.close();
 });

 // ------------------------------------------------------------------ errors, per section
 await step('Failures are shown where they happen: list, group details, saving (marks are never lost), finishing; nothing is reported as empty or as saved', async () => {
  await ctl({ fail: { ['roster:' + sid.draft]: 1 } });
  let { page, context } = await open(desktop, at(G.alg, sid.draft)); await page.locator('[data-state="error"]').first().waitFor();
  assert.match(await page.locator('[data-state="error"]').first().innerText(), /could not load this/); assert.equal(await page.locator('[data-state="empty"]').count(), 0); assert.equal(await rows(page).count(), 0);
  await page.getByRole('button', { name: 'Try again' }).click(); await rows(page).first().waitFor(); await context.close();
  await ctl({ fail: { ['detail:' + G.alg]: 1 } });
  ({ page, context } = await open(desktop, at(G.alg, sid.draft))); await rows(page).first().waitFor(); await page.locator('[data-detail-error]').waitFor();
  assert.match(await page.locator('[data-detail-error]').innerText(), /finalizing is not available yet/); assert.equal(await page.locator('[data-finalize]').count(), 0); assert.equal(await page.locator('[data-mark-button]').count(), 24, 'tapping still works');
  await page.locator('[data-detail-error]').getByRole('button', { name: 'Try again' }).click(); await page.locator('[data-finalize]').waitFor(); await context.close();
  // 409: the sheet changed. The mark stays on screen, the line says it was not saved, Finish stays off.
  ({ page, context } = await open(desktop, at(G.alg, sid.draft), { clock: true })); await rows(page).first().waitFor();
  await ctl({ cmd: 'changed' }); await tap(page, 0, 'attended');
  await page.locator('[data-save-state="retrying"]').waitFor(); assert.equal(await saveLine(page), "Couldn't save. Trying again…", 'it retries by itself and says so'); assert.equal(await guarded(page), true, 'leaving is still guarded while it retries');
  await giveUp(page); assert.equal(await saveLine(page), "Couldn't save. Retry"); assert.equal(await counts(page), '1 present · 0 absent · 11 not marked', 'the mark is still there');
  assert.equal(await page.locator('[data-finalize]').isDisabled(), true); assert.equal(await page.locator('[data-save-state="saved"]').count(), 0, 'not reported as saved');
  await page.locator('[data-save-retry]').click(); await giveUp(page);
  // Lost reply, then denied: the mark is kept and Retry stays.
  await ctl({ cmd: 'lost' }); await tap(page, 1, 'absent'); await giveUp(page); assert.equal(await counts(page), '1 present · 1 absent · 10 not marked');
  await ctl({ cmd: 'denied' }); await page.locator('[data-save-retry]').click(); await page.locator('[data-save-state="error"]').waitFor();
  // It recovers: Retry saves everything that was waiting, with the current version.
  await ctl({ cmd: 'ok' }); await page.locator('[data-save-retry]').click(); await saved(page);
  const sent = new Map(); for (const x of await attPosts()) for (const m of x.data.marks) sent.set(m.userId, m.status);
  assert.deepEqual([sent.get(uuid(6000)), sent.get(uuid(6001))], ['attended', 'absent'], 'both marks were saved after the failures'); assert.equal(await page.locator('[data-finalize]').isDisabled(), false);
  // A flaky database: one failed save, then Retry works.
  await ctl({ fail: { save: 1 } }); await tap(page, 5, 'attended'); await page.locator('[data-save-state="retrying"]').waitFor(); await page.clock.fastForward(1500); await saved(page); assert.equal(await page.locator('[data-save-retry]').count(), 0, 'the database recovered: no Retry needed');
  // Finishing can fail too: the marks stay, the message says reload.
  await ctl({ cmd: 'changed' }); await page.locator('[data-finalize]').click(); await page.locator('[data-confirm-finalize-yes]').click();
  await page.locator('[data-actions] [role="alert"]').waitFor(); assert.match(await page.locator('[data-actions] [role="alert"]').innerText(), /changed while you were looking at it/); assert.equal(await counts(page), '2 present · 1 absent · 9 not marked', 'the marks are still there');
  await context.close();
  await ctl({ cmd: 'ok' });
  ({ page, context } = await open(desktop, at(G.alg, sid.cancelled))); await page.locator('[data-state="cancelled"]').waitFor(); assert.match(await page.locator('[data-state="cancelled"]').innerText(), /cancelled/); assert.equal(await page.locator('[data-mark-button]').count(), 0); await context.close();
  ({ page, context } = await open(desktop, at(G.other, sid.draft))); await page.locator('[data-state="error"]').first().waitFor(); assert.match(await page.locator('[data-state="error"]').first().innerText(), /do not have access/); await context.close();
 });
 await step('Links: a started Session row on the Group page opens its attendance; upcoming and cancelled ones do not and keep their controls; the "not saved" flag opens that Session', async () => {
  const { page, context } = await open(desktop, '/teacher/groups/' + G.alg); await page.locator('[data-group-sessions]').waitFor();
  assert.equal(await page.locator(`[data-session="${sid.future}"] [data-attendance-link]`).count(), 0); assert.equal(await page.locator(`[data-session="${sid.cancelled}"] [data-attendance-link]`).count(), 0);
  await page.locator(`[data-session="${sid.future}"] [data-session-menu]`).click(); assert.equal(await page.locator('[data-cancel-session]').count(), 1, 'Cancel is still on an upcoming Session'); await page.keyboard.press('Escape');
  await page.locator('[data-see-older]').click();
  const link = page.locator(`[data-session="${sid.draft}"] [data-attendance-link]`);
  assert.equal(await link.getAttribute('href'), at(G.alg, sid.draft)); assert.match(await link.getAttribute('aria-label'), /Synthetic lesson 10/); assert.ok((await link.boundingBox()).height >= 43.5, 'a 44 px target');
  await link.click(); await page.waitForURL('**' + at(G.alg, sid.draft)); await page.locator('h1').waitFor(); await context.close();
  const list = await open(desktop, '/teacher/groups'); await list.page.locator(`[data-group-card="${G.alg}"] [data-attendance-unsaved]`).waitFor();
  assert.equal(await list.page.locator(`[data-group-card="${G.alg}"] [data-attendance-unsaved]`).getAttribute('href'), at(G.alg, sid.draft)); assert.equal(await list.page.locator(`[data-group-card="${G.alg}"] [data-attendance-unsaved]`).evaluate(e => e.tagName), 'A');
  await list.page.locator(`[data-group-card="${G.alg}"] [data-attendance-unsaved]`).click(); await list.page.waitForURL('**' + at(G.alg, sid.draft)); await list.context.close();
 });
 await step('Mark the rest present never overwrites: absent stays absent, present stays present, only the unmarked are sent, and a reload shows the same', async () => {
  const { page, context } = await open(desktop, at(G.alg, sid.draft)); await rows(page).first().waitFor();
  await tap(page, 0, 'absent'); await tap(page, 1, 'attended'); await saved(page);
  const before = (await attPosts()).length;
  await page.locator('[data-mark-all]').click();
  assert.equal(await counts(page), '11 present · 1 absent · 0 not marked'); assert.equal(await rows(page).nth(0).getAttribute('data-mark'), 'absent', 'the absent mark is still absent');
  await waitPosts(before + 1); await saved(page);
  const last = (await attPosts()).at(-1);
  assert.equal(last.data.marks.length, 10); assert.ok(last.data.marks.every(m => m.status === 'attended'));
  assert.ok(!last.data.marks.some(m => m.userId === uuid(6000) || m.userId === uuid(6001)), 'the marks already set were not sent again');
  assert.equal(await page.locator('[data-mark-all]').count(), 0, 'nothing is left to mark');
  await page.reload(); await rows(page).first().waitFor(); assert.equal(await counts(page), '11 present · 1 absent · 0 not marked', 'the server holds what the screen showed');
  await context.close();
 });
 await step('Reload while a save is running: the browser is asked to warn; the first view is what the server held; the save still lands and the page then shows it', async () => {
  await ctl({ delay: 1600 }); // the save takes 1.6 s, as measured on staging
  const { page, context } = await open(desktop, at(G.alg, sid.draft)); await rows(page).first().waitFor();
  await page.locator('[data-mark-all]').click(); assert.equal(await counts(page), '12 present · 0 absent · 0 not marked'); await waitPosts(1);
  assert.equal(await saveLine(page), 'Saving…'); assert.equal(await guarded(page), true, 'closing or reloading now asks first');
  await new Promise(r => setTimeout(r, 1000));
  await page.reload(); await rows(page).first().waitFor();
  assert.equal(await counts(page), '0 present · 0 absent · 12 not marked', 'the reported symptom: the reload reads the database before the save has landed');
  await page.locator('[data-rechecking]').waitFor(); assert.equal(await guarded(page), false, 'a load has nothing pending');
  await page.waitForFunction(() => /^12 present/.test(document.querySelector('[data-counts]').textContent.trim()), null, { timeout: 12000 });
  assert.equal(await counts(page), '12 present · 0 absent · 0 not marked', 'the save landed and the page shows it, not the old state');
  await page.locator('[data-reload-note]').waitFor({ timeout: 12000 }); assert.match(await page.locator('[data-reload-note]').innerText(), /shows what is saved now/);
  const again = await open(desktop, at(G.alg, sid.draft)); await rows(again.page).first().waitFor(); assert.equal(await counts(again.page), '12 present · 0 absent · 0 not marked'); assert.equal(await again.page.locator('[data-rechecking], [data-reload-note]').count(), 0, 'no note once the note has been dealt with, in a new tab');
  await again.context.close(); await context.close();
 });
 await step('Leaving while a save is pending asks first (a link, the menu, Back); Stay keeps everything; Leave anyway goes; nothing is asked once it is saved', async () => {
  await ctl({ delay: 4000 });
  const { page, context } = await open(desktop, '/teacher/groups'); await page.locator('[data-group-card]').first().waitFor();
  await page.goto(origin + at(G.alg, sid.draft)); await rows(page).first().waitFor();
  const here = () => new URL(page.url()).pathname;
  await tap(page, 0, 'attended'); await waitPosts(1);
  await page.locator('[data-back]').click(); await page.locator('[data-leave-question]').waitFor();
  assert.equal(here(), at(G.alg, sid.draft), 'the link did not navigate'); assert.match(await page.locator('[data-leave-question]').innerText(), /Your marks are still saving/);
  assert.equal(await page.evaluate(() => document.activeElement?.hasAttribute('data-leave-stay')), true, 'Stay is the focused choice');
  await page.locator('[data-leave-stay]').click(); assert.equal(await page.locator('[data-leave-question]').count(), 0); assert.equal(await counts(page), '1 present · 0 absent · 11 not marked');
  await page.locator('aside a[href^="/"]').first().click(); await page.locator('[data-leave-question]').waitFor(); assert.equal(here(), at(G.alg, sid.draft), 'the menu and the logo are guarded too'); await page.locator('[data-leave-stay]').click();
  await page.goBack(); await page.locator('[data-leave-question]').waitFor(); assert.equal(here(), at(G.alg, sid.draft), 'Back is guarded'); await page.locator('[data-leave-stay]').click();
  await saved(page); assert.equal(await guarded(page), false, 'once saved, leaving is not asked about');
  await page.locator('[data-back]').click(); await page.waitForURL('**/teacher/groups/' + G.alg); await context.close();
  // Leave anyway, by a link and by Back
  const link = await open(desktop, at(G.alg, sid.draft)); await rows(link.page).first().waitFor(); await tap(link.page, 1, 'absent'); await waitPosts(2);
  await link.page.locator('[data-back]').click(); await link.page.locator('[data-leave-go]').click(); await link.page.waitForURL('**/teacher/groups/' + G.alg); await link.context.close();
  const back = await open(desktop, '/teacher/groups'); await back.page.locator('[data-group-card]').first().waitFor(); await back.page.goto(origin + at(G.alg, sid.draft)); await rows(back.page).first().waitFor();
  await tap(back.page, 2, 'attended'); await back.page.goBack(); await back.page.locator('[data-leave-question]').waitFor(); await back.page.locator('[data-leave-go]').click(); await back.page.waitForURL('**/teacher/groups'); await back.context.close();
 });
 await step('The list is alphabetical (Latin and Arabic names), and a search box appears only above 15 students', async () => {
  const small = await open(desktop, at(G.alg, sid.draft)); await rows(small.page).first().waitFor();
  assert.equal(await small.page.locator('[data-student-search]').count(), 0, '12 students: no search box');
  assert.deepEqual(await small.page.locator('[data-student] p').allInnerTexts(), Array.from({ length: 12 }, (_, i) => 'Synthetic student ' + (i + 1)), 'in name order, numbers in natural order'); await small.context.close();
  const { page, context } = await open(desktop, at(G.phys, sid.phys)); await rows(page).first().waitFor();
  const names = await page.locator('[data-student] p').allInnerTexts();
  assert.deepEqual(names, [...names].sort((a, b) => new Intl.Collator(['ar', 'en'], { sensitivity: 'base', numeric: true }).compare(a, b)), 'the on-screen order is the collation order');
  assert.equal(names[0], 'طالب تجريبي', 'Arabic names sort before Latin ones, each script in its own alphabetical order'); assert.equal(names[1], 'Synthetic pupil 2'); assert.equal(names.at(-1), 'Synthetic pupil 30'); assert.equal(names.length, 30);
  const box = page.locator('[data-student-search]'); await box.waitFor(); assert.equal((await box.boundingBox()).height >= 43.5, true);
  await box.fill('pupil 2'); assert.equal(await rows(page).count(), 11, '2 and 20 to 29'); await box.fill('ZZZ'); await page.locator('[data-search-empty]').waitFor(); assert.equal(await rows(page).count(), 0);
  await box.fill('طالب'); assert.equal(await rows(page).count(), 1); await box.fill('pupil 7'); await tap(page, 0, 'absent'); await box.fill(''); assert.equal(await rows(page).count(), 30);
  assert.equal(await counts(page), '0 present · 1 absent · 29 not marked', 'marking works while filtered and counts cover everyone'); await saved(page);
  await page.locator('[data-mark-all]').click(); assert.equal(await counts(page), '29 present · 1 absent · 0 not marked', 'the rest means every unmarked student, not only the ones shown');
  assert.ok(await overflow(page)); assert.deepEqual(await tinyTargets(page), []); await shot(page, 'attendance-search-en-1440'); await context.close();
  const ph = await open(phone, at(G.phys, sid.phys)); await rows(ph.page).first().waitFor(); assert.ok(await overflow(ph.page)); assert.deepEqual(await tinyTargets(ph.page), []); await ph.context.close();
 });
 await step('Phone: Edit attendance brings the reason field into view with the cursor in it; the finished labels are flat', async () => {
  const { page, context } = await open(phone, at(G.alg, sid.finalized)); await rows(page).first().waitFor();
  await page.locator('[data-reopen]').click(); await page.locator('[data-reopen-reason]').waitFor();
  await page.waitForFunction(() => document.activeElement?.hasAttribute('data-reopen-reason'));
  const box = await page.locator('[data-reopen-reason]').boundingBox(); assert.ok(box.y >= 0 && box.y + box.height <= 844, 'the field is on screen: ' + JSON.stringify(box));
  const bad = await page.locator('[data-mark-text]').evaluateAll(els => els.filter(e => { const s = getComputedStyle(e); return s.boxShadow !== 'none' || s.borderTopWidth !== '0px' || s.backgroundColor !== 'rgba(0, 0, 0, 0)'; }).length); assert.equal(bad, 0, 'no shadow, border or fill on a result');
  assert.ok(await overflow(page)); await context.close();
 });
 await step('Keyboard: Present and Absent are real buttons that toggle with Enter and Space, and Escape does nothing harmful', async () => {
  const { page, context } = await open(desktop, at(G.alg, sid.draft)); await rows(page).first().waitFor();
  const present = rows(page).nth(0).locator('[data-mark-button="attended"]'); await present.focus(); await page.keyboard.press('Enter'); assert.equal(await present.getAttribute('aria-pressed'), 'true');
  await page.keyboard.press('Space'); assert.equal(await present.getAttribute('aria-pressed'), 'false'); await page.keyboard.press('Tab'); assert.equal(await page.evaluate(() => document.activeElement.dataset.markButton), 'absent');
  await page.keyboard.press('Escape'); await saved(page);
  const outline = await present.evaluate(e => { e.focus(); return getComputedStyle(e).outlineStyle; }); assert.notEqual(outline, 'none', 'focus is visible');
  assert.equal(await page.locator('[data-student] [role="group"]').first().getAttribute('aria-label'), 'Synthetic student 1', 'each pair of buttons is named by the student');
  await context.close();
 });

 // ------------------------------------------------------------------ phone and Arabic
 await step('Phone English: rows not boxed cards, one full-width Finish fixed at the bottom with its small line, 48px targets, nothing hidden behind the bar, no sideways scroll; finished view too', async () => {
  const { page, context } = await open(phone, at(G.alg, sid.draft)); await rows(page).first().waitFor();
  assert.ok(await overflow(page), 'no horizontal scroll'); assert.deepEqual(await smallText(page), [], 'text at least 12px');
  const bar = await page.locator('[data-actions]').boundingBox(); assert.ok(Math.abs(bar.y + bar.height - 844) <= 1, 'the bar sits at the bottom of the screen'); assert.ok(bar.width >= 389);
  const fin = await page.locator('[data-finalize]').boundingBox(); assert.ok(fin.height >= 47.5 && fin.width > 300, 'Finish is one wide 48px+ button');
  assert.equal(await page.locator('[data-save-line]').innerText(), 'Saved as you tap'); const lb = await page.locator('[data-save-line]').boundingBox(); assert.ok(lb.y > fin.y + fin.height - 1, 'the small line sits under the button');
  for (const sel of ['[data-mark-all]', '[data-mark-button]']) for (const box of await page.locator(sel).evaluateAll(n => n.map(e => { const r = e.getBoundingClientRect(); return [r.width, r.height]; }))) assert.ok(box[0] >= 43.5 && box[1] >= 43.5, sel + ' is 44px+: ' + box);
  assert.deepEqual(await tinyTargets(page), [], 'every target is at least 44px');
  const list = await page.locator('[data-student-list]').evaluate(e => { const s = getComputedStyle(e.parentElement); return { radius: s.borderRadius, width: s.borderTopWidth, shadow: s.boxShadow }; }); assert.equal(list.width, '0px', 'no box around the list'); assert.equal(list.shadow, 'none');
  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight)); const last = await rows(page).last().boundingBox(), bar2 = await page.locator('[data-actions]').boundingBox(); assert.ok(last.y + last.height <= bar2.y + 1, 'the last student is not hidden behind the bar');
  await tap(page, 0, 'attended'); await tap(page, 1, 'absent'); await saved(page);
  await shot(page, 'attendance-draft-en-390', false);
  await page.locator('[data-finalize]').click(); await page.locator('[data-confirm-finalize]').waitFor(); assert.ok(await overflow(page)); await shot(page, 'attendance-confirm-en-390', false);
  await context.close();
  const done = await open(phone, at(G.alg, sid.finalized)); await rows(done.page).first().waitFor();
  assert.ok(await overflow(done.page)); assert.deepEqual(await smallText(done.page), []); assert.equal(await done.page.locator('[data-reopen]').innerText(), 'Edit attendance'); assert.equal(await saveLine(done.page), 'Editing asks for a short reason');
  const eb = await done.page.locator('[data-reopen]').boundingBox(); assert.ok(eb.height >= 47.5 && eb.width > 300); assert.equal(await done.page.locator('[data-mark-button]').count(), 0);
  await shot(done.page, 'attendance-finished-en-390', false); await done.context.close();
 });
 await step('The finished sheet: a secondary action in the page header on a desktop with no bar at the bottom; a floating bar with one full-width button on a phone; both looks, both themes, both directions', async () => {
  for (const look of ['classic', 'new']) for (const theme of ['light', 'dark']) for (const lang of ['en', 'ar']) {
   const wide = await open(desktop, at(G.alg, sid.finalized), { lang, theme }); await wide.page.evaluate(l => { document.documentElement.dataset.design = l; }, look); await rows(wide.page).first().waitFor();
   const where = [look, theme, lang].join(' ');
   assert.equal(await wide.page.locator('[data-header-actions] [data-reopen]').count(), 1, 'in the header: ' + where);
   const describedBy = await wide.page.locator('[data-reopen]').getAttribute('aria-describedby'); assert.ok(describedBy && await wide.page.locator('[id="' + describedBy + '"]').count() === 1, 'the hint is tied to the button');
   const title = await wide.page.locator('[data-reopen]').getAttribute('title'); assert.equal(title, await wide.page.locator('[data-edit-hint]').innerText(), 'and is its tooltip too');
   const actions = await wide.page.locator('[data-actions]').evaluate(e => { const s = getComputedStyle(e), r = e.getBoundingClientRect(); return { position: s.position, background: s.backgroundColor, height: r.height, top: s.borderTopWidth }; });
   assert.equal(actions.position, 'static', 'no sticky bar: ' + where); assert.equal(actions.background, 'rgba(0, 0, 0, 0)', 'no band: ' + where); assert.ok(actions.height <= 9, 'nothing left at the bottom: ' + actions.height); assert.equal(actions.top, '0px');
   const header = await wide.page.locator('[data-attendance-title]').boundingBox(), button = await wide.page.locator('[data-reopen]').boundingBox();
   assert.ok(button.y < header.y + header.height, 'beside the title'); if (lang === 'ar') assert.ok(button.x < header.x, 'on the left in Arabic'); else assert.ok(button.x > header.x + 100, 'on the right in English');
   if (look === 'new' && theme === 'light') await shot(wide.page, 'attendance-finished-new-light-' + lang + '-1440');
   if (look === 'new' && theme === 'dark') await shot(wide.page, 'attendance-finished-new-dark-' + lang + '-1440');
   // The form opens, the keyboard goes there, and comes back to the button when it is left alone.
   await wide.page.locator('[data-reopen]').click(); await wide.page.waitForFunction(() => document.activeElement?.hasAttribute('data-reopen-reason'));
   await wide.page.locator('[data-confirm-reopen] button').last().click(); await wide.page.waitForFunction(() => document.activeElement?.hasAttribute('data-reopen'));
   await wide.context.close();
   const small = await open(phone, at(G.alg, sid.finalized), { lang, theme }); await small.page.evaluate(l => { document.documentElement.dataset.design = l; }, look); await rows(small.page).first().waitFor();
   assert.equal(await small.page.locator('[data-header-actions]').count(), 0, 'not in the header on a phone');
   const bar = await small.page.locator('[data-actions]').evaluate(e => { const s = getComputedStyle(e), r = e.getBoundingClientRect(); return { position: s.position, left: r.left, right: innerWidth - r.right, bottom: innerHeight - r.bottom, radius: parseFloat(s.borderTopLeftRadius) }; });
   assert.equal(bar.position, 'fixed'); assert.ok(bar.left === 12 && bar.right === 12 && bar.bottom === 12, 'floats clear of the edges: ' + JSON.stringify(bar)); assert.ok(bar.radius >= 16, 'rounded');
   assert.match(await small.page.locator('[data-actions]').evaluate(e => e.className), /d-float-bar/);
   const eb = await small.page.locator('[data-reopen]').boundingBox(); assert.ok(eb.width >= 300 && eb.height >= 47.5, 'one full-width button');
   if (look === 'new') await shot(small.page, 'attendance-finished-new-' + theme + '-' + lang + '-390', false);
   await small.page.evaluate(() => window.scrollTo(0, document.body.scrollHeight)); const last = await rows(small.page).last().boundingBox(), bar2 = await small.page.locator('[data-actions]').boundingBox(); assert.ok(last.y + last.height <= bar2.y + 1, 'the last student is not hidden behind the bar');
   if (look === 'new') await shot(small.page, 'attendance-finished-new-' + theme + '-' + lang + '-390-end', false);
   await small.context.close();
  }
 });
 await step('Arabic: right-to-left, translated, no forbidden words, mirrored back arrow, desktop and phone, editing and finished', async () => {
  for (const [name, viewport] of [['1440', desktop], ['390', phone]]) {
   await ctl({ reset: true });
   const { page, context } = await open(viewport, at(G.alg, sid.draft), { lang: 'ar' }); await rows(page).first().waitFor();
   assert.equal(await page.evaluate(() => document.documentElement.dir), 'rtl'); assert.equal(await page.locator('h1').innerText(), 'Synthetic lesson 10', 'the class title only; a Latin title inside Arabic stays isolated'); assert.equal(await page.locator('h1 bdi').getAttribute('dir'), 'auto');
   assert.equal(await counts(page), '0 حاضر · 0 غائب · 12 بلا تحديد');
   assert.equal(await page.locator('[data-mark-all]').innerText(), 'تسجيل الباقين حاضرين'); assert.equal(await page.locator('[data-finalize]').innerText(), 'إنهاء الحضور'); assert.equal(await saveLine(page), 'يُحفظ مع كل ضغطة');
   assert.match(await page.locator('[data-back]').innerText(), /العودة إلى/); assert.notEqual(await page.locator('[data-back] svg').evaluate(e => getComputedStyle(e).transform), 'none', 'the arrow is mirrored');
   const row = rows(page).nth(0), nameBox = await row.locator('p').boundingBox(), pillBox = await row.locator('[data-mark-button="attended"]').boundingBox(); assert.ok(nameBox.x > pillBox.x, 'the name is on the right, the buttons on the left');
   assert.ok(await overflow(page), 'no sideways scroll ' + name); assert.deepEqual(await smallText(page), [], 'text ' + name);
   assert.doesNotMatch(await main(page), forbidden);
   await tap(page, 0, 'attended'); await saved(page); assert.equal(await saveLine(page), 'تم الحفظ');
   await page.locator('[data-finalize]').click(); await page.locator('[data-confirm-finalize]').waitFor();
   assert.match(await page.locator('[data-confirm-finalize]').innerText(), /هل تنهي الحضور/); assert.match(await page.locator('[data-confirm-finalize]').innerText(), /11/);
   await shot(page, `attendance-draft-ar-${name}`, false); await context.close();
   const done = await open(viewport, at(G.alg, sid.finalized), { lang: 'ar' }); await rows(done.page).first().waitFor();
   assert.match(await counts(done.page), /^تم الانتهاء · \d+ حاضر · \d+ غائب$/); assert.equal(await done.page.locator('[data-reopen]').innerText(), 'تعديل الحضور'); assert.equal((await done.page.locator('[data-edit-hint]').count()) ? await done.page.locator('[data-edit-hint]').innerText() : await saveLine(done.page), 'التعديل يتطلب سببًا قصيرًا');
   assert.ok(await overflow(done.page)); assert.doesNotMatch(await main(done.page), forbidden);
   await shot(done.page, `attendance-finished-ar-${name}`, false); await done.context.close();
  }
 });
 await step('Dark theme: text and controls keep at least 4.5:1 contrast, editing and finished', async () => {
  const { page, context } = await open(desktop, at(G.alg, sid.draft), { theme: 'dark' }); await rows(page).first().waitFor(); await page.waitForFunction(() => document.documentElement.classList.contains('dark'));
  await tap(page, 0, 'attended'); await tap(page, 1, 'absent'); await saved(page);
  assert.deepEqual(await contrast(page), [], 'contrast'); await shot(page, 'attendance-dark-1440'); await context.close();
  const done = await open(desktop, at(G.alg, sid.finalized), { theme: 'dark' }); await rows(done.page).first().waitFor(); await done.page.waitForFunction(() => document.documentElement.classList.contains('dark'));
  assert.deepEqual(await contrast(done.page), [], 'contrast, finished'); await shot(done.page, 'attendance-finished-dark-1440'); await done.context.close();
 });

 if (process.env.LMS_MATRIX) await step('Screen matrix: every look, theme, language and width, measured', async () => {
  const withLook = (p, look) => p + (p.includes('?') ? '&' : '?') + 'design=' + look;
  const findings = await shootMatrix({ label: 'attendance', open: ({ viewport, lang, theme, look, target }) => open(viewport, withLook(target, look), { lang, theme }), screens: [
   { name: 'attendance-marking', target: at(G.alg, sid.draft), ready: '[data-student-list]' },
   { name: 'attendance-finished', target: at(G.alg, sid.finalized), ready: '[data-student-list]' },
  ] });
  assert.deepEqual(findings, []);
 });

 await browser.close(); server.close();
 assert.deepEqual(errors, [], 'no uncaught or console errors');
 assert.deepEqual(external, [], 'no external requests');
 const apis = [...new Set(requests.slice(probes).filter(r => /\/api\//.test(r)))].sort();
 assert.deepEqual(apis.filter(r => !/\/api\/(study-groups|student-administration|communications|user\/status|teacher\/reports\/groups)$/.test(r)), [], 'the screens call no other API: ' + apis.join(', '));
 console.log(`Teacher attendance browser checks passed: ${results.length} groups (real middleware, synthetic loopback data, not provider E2E). Screenshots: ${shots}`);
})().catch(e => { console.error(e); process.exit(1); });
