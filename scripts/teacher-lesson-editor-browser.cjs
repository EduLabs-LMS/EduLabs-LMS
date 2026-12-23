// The lesson editor in Chromium (claude/lesson-editor-01), run by hand: the real editor, Content section and student part view, the REAL middleware in front of every
// request, the real built fonts and the CSS compiled from the current sources. The server is fictional and synthetic, but every editor request goes through the real
// contract and route filter (shared/lesson-editor.ts), every refusal carries the database's own codes and is worded by the real reply mapper, uploads go through the
// real uploadLessonFile with the real byte check, and the student view is the real LessonTabs fed by the real studentLessonPage. Not provider acceptance.
// Needs LMS_BROWSER_RUNTIME (Playwright), LMS_CHROMIUM_EXECUTABLE, and a Firebase-mode `npm run build` for the fonts. `source .local/pa-env.sh`.
// Screenshots: docs/design/screenshots/lesson-editor/.
const fs = require('fs'), path = require('path'), http = require('http'), vm = require('vm'), assert = require('node:assert/strict'), ts = require('typescript');
const browserRuntime = process.env.LMS_BROWSER_RUNTIME, esbuildRuntime = process.env.LMS_ESBUILD_RUNTIME || path.resolve('node_modules');
if (!browserRuntime) throw Error('Set LMS_BROWSER_RUNTIME to existing Playwright tooling (source .local/pa-env.sh)');
const { chromium } = require(path.join(browserRuntime, 'playwright')), esbuild = require(path.join(esbuildRuntime, 'esbuild'));
const out = path.resolve('.local/teacher-lesson-editor-browser'), shots = path.resolve('docs/design/screenshots/lesson-editor');
fs.mkdirSync(out, { recursive: true }); fs.mkdirSync(shots, { recursive: true });
for (const f of fs.readdirSync(shots)) if (f.endsWith('.png')) fs.unlinkSync(path.join(shots, f));
const cssDir = path.resolve('.next/static/css'), mediaDir = path.resolve('.next/static/media');
if (!fs.existsSync(cssDir)) throw Error('Run the Firebase-mode `npm run build` first: the real fonts are needed');
const css = fs.readdirSync(cssDir).filter(f => f.endsWith('.css')).map(f => fs.readFileSync(path.join(cssDir, f), 'utf8')).concat([require('./harness-css.cjs')()]).join('\n');
const fontVars = (css.match(/\.__variable_[a-z0-9]+\{[^}]*\}/g) || []).map(v => v.match(/^\.([^{]+)\{/)[1]).join(' ');

class NextResponse { constructor(kind, status, location) { this.kind = kind; this.status = status; this.location = location; this.headers = new Map(); } static next() { return new NextResponse('next', 200); } static json(_, o) { return new NextResponse('json', o.status); } static redirect(u) { return new NextResponse('redirect', 307, u.pathname); } }
function loadTs(file, deps = {}) {
  const m = { exports: {} };
  vm.runInNewContext(ts.transpileModule(fs.readFileSync(file, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText,
    { module: m, exports: m.exports, URL, Promise, require: n => n === 'zod' ? require(n) : n in deps ? deps[n] : (() => { throw Error('Unexpected import ' + n); })() });
  return m.exports;
}
const middleware = loadTs('middleware.ts', {
  '@/shared/public-website': loadTs('shared/public-website.ts'), '@/shared/website-routes': loadTs('shared/website-routes.ts'),
  '@clerk/nextjs/server': { clerkMiddleware: () => () => { throw Error('the legacy handler must not run in Firebase staging'); }, createRouteMatcher: () => () => false },
  '@/shared/auth-config': { isFirebaseStaging: () => true }, 'next/server': { NextResponse },
}).default;
const gate = p => middleware({ nextUrl: new URL('https://platform.example' + p), url: 'https://platform.example' + p }, {});
const contracts = loadTs('shared/contracts/lessons.ts');
const courseContent = loadTs('shared/course-content.ts');
const editorModel = loadTs('shared/lesson-editor.ts', { '@/shared/contracts/lessons': contracts, '@/shared/course-content': courseContent, '@/shared/teacher-course-page': loadTs('shared/teacher-course-page.ts') });
const { editorReply } = loadTs('server/services/lesson-editor.ts', { 'server-only': {}, '@/server/integrations/supabase': {}, '@/server/services/teacher-course': {}, '@/shared/course-content': courseContent, '@/shared/lesson-editor': editorModel });
const { contentEdit } = loadTs('shared/contracts/course-content.ts');
const { studentLessonPage } = loadTs('server/services/student-lesson-page.ts', { 'server-only': {}, '@/shared/contracts/lessons': contracts, '@/server/services/lesson-blocks': loadTs('server/services/lesson-blocks.ts', { 'server-only': {} }) });

const entry = `
import React, { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { LanguageProvider } from '@/frontend/components/language-provider';
import { ThemeProvider } from '@/frontend/components/theme-provider';
import { TeacherSettingsShell } from '@/frontend/features/teacher-settings/shell';
import { LessonEditor } from '@/frontend/features/teacher-course/lesson-editor';
import { CourseContent } from '@/frontend/features/teacher-course/content-section';
import LessonTabs from '@/frontend/features/courses/lesson/lesson-tabs';
let lang = 'en'; try { lang = localStorage.getItem('edulabs-lms-language') === 'ar' ? 'ar' : 'en'; } catch {}
document.documentElement.lang = lang; document.documentElement.dir = lang === 'ar' ? 'rtl' : 'ltr';
const [, , , , courseId, , lessonId] = location.pathname.split('/');
function Editor() {
  // What the server page does: one read, then the client takes over.
  const [initial, setInitial] = useState(undefined);
  useEffect(() => { fetch('/api/teacher/courses/' + courseId + '/lessons/' + lessonId).then(r => r.ok ? r.json() : null).then(setInitial); }, []);
  return initial === undefined ? null : <LessonEditor courseId={courseId} lessonId={lessonId} initial={initial} />;
}
function Student() {
  const [tabs, setTabs] = useState(null);
  useEffect(() => { fetch('/__student' + location.pathname + location.search).then(r => r.json()).then(setTabs); }, []);
  return tabs ? (tabs.kind === 'page' ? <LessonTabs {...tabs.tabs} /> : <p data-student-unavailable>unavailable</p>) : null;
}
const page = location.pathname.startsWith('/courses/') ? <Student /> : location.pathname.includes('/lessons/') ? <TeacherSettingsShell><Editor /></TeacherSettingsShell> : <TeacherSettingsShell><CourseContent courseId={location.pathname.split('/')[4]} /></TeacherSettingsShell>;
createRoot(document.getElementById('root')).render(<LanguageProvider initialLanguage={lang}><ThemeProvider attribute="class" defaultTheme="light" enableSystem={false} disableTransitionOnChange><main>{page}</main></ThemeProvider></LanguageProvider>);
`;

const uuid = n => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
const COURSE = uuid(10), CHAPTER = uuid(20), LESSON = uuid(30), OTHER_LESSON = uuid(31), OFFERING = uuid(40), WARM = uuid(50);
const MEDIA = 'https://media.harness.test/storage/v1/object/sign/lms-course-media/';
let tick = 0;
const stamp = () => `2026-12-12T10:${String(Math.floor(++tick / 60)).padStart(2, '0')}:${String(tick % 60).padStart(2, '0')}.${String(100000 + tick)}+00:00`;
const fresh = () => {
  tick = 0;
  return {
    archived: false, canEdit: true, finishFail: false, posts: [], contentPosts: [], invalid: [], cleanups: [], storage: 0,
    lesson: { id: LESSON, title: "Ohm's law", description: '', status: 'draft', updatedAt: stamp(), coverAssetId: null },
    parts: [{ id: WARM, title: 'Warm-up', description: 'Read page 4 before class.', position: 0, status: 'published', videoUrl: null, videoAssetId: null, thumbnailAssetId: null, updatedAt: stamp() }],
    progress: new Set([WARM]), files: [], assets: new Map(),
  };
};
let S = fresh();

// ---- what edit_learning_content and edit_course_structure answer, with their real codes. The SQL suite proves the real functions do this.
const refuse = error => { throw Object.assign(new Error('refused'), { dbError: error }); };
const stale = () => refuse({ code: 'PT409', message: 'Content changed. Reload.' });
const ready = id => { const a = S.assets.get(id); if (!a || a.status !== 'ready') refuse({ code: '23514', message: 'Invalid lesson media' }); return a; };
const partRow = id => S.parts.find(p => p.id === id) ?? refuse({ code: '42501', message: 'Content unavailable' });
const checked = (row, edit) => { if (!edit.updatedAt || row.updatedAt !== edit.updatedAt) stale(); return row; };
function apply(edit) {
  const d = edit.data;
  switch (edit.action) {
    case 'edit_lesson': { const l = checked(S.lesson, edit); Object.assign(l, { title: d.title.trim(), description: d.description ?? '', status: d.status, updatedAt: stamp() }); return l.id; }
    case 'set_lesson_cover': { const l = checked(S.lesson, edit); if (d.cover_asset_id) ready(d.cover_asset_id); l.coverAssetId = d.cover_asset_id; l.updatedAt = stamp(); return l.id; }
    case 'create_segment': { const row = { id: uuid(500 + ++tick), title: d.title.trim(), description: '', position: Math.max(-1, ...S.parts.map(p => p.position)) + 1, status: 'draft', videoUrl: null, videoAssetId: null, thumbnailAssetId: null, updatedAt: stamp() }; S.parts.push(row); return row.id; }
    case 'edit_segment': {
      const p = checked(partRow(edit.id), edit);
      const videoUrl = d.video_url || null, videoAssetId = d.video_asset_id || null;
      if (videoUrl && videoAssetId) refuse({ code: '23514', message: 'new row violates check constraint' });
      if (videoAssetId) ready(videoAssetId);
      if (d.status === 'published' && !(d.description ?? '').trim() && !videoUrl && !videoAssetId && !S.files.some(f => f.segmentId === p.id)) refuse({ code: '23514', message: editorModel.NEEDS_CONTENT });
      Object.assign(p, { title: d.title.trim(), description: d.description ?? '', status: d.status, videoUrl, videoAssetId, thumbnailAssetId: d.thumbnail_asset_id || null, updatedAt: stamp() }); return p.id;
    }
    case 'reorder_segments': {
      if (d.items.length !== S.parts.length) stale();
      for (const it of d.items) { const p = S.parts.find(r => r.id === it.id); if (!p || p.updatedAt !== it.updated_at) stale(); }
      d.items.forEach((it, i) => { const p = S.parts.find(r => r.id === it.id); p.position = i; p.updatedAt = stamp(); }); return LESSON;
    }
    case 'attach_resource': { const p = checked(partRow(edit.id), edit); ready(d.asset_id); const row = { id: uuid(700 + ++tick), segmentId: p.id, name: d.name, assetId: d.asset_id }; S.files.push(row); p.updatedAt = stamp(); return row.id; }
    case 'remove_resource': { const p = checked(partRow(edit.id), edit); S.files = S.files.filter(f => !(f.id === d.resource_id && f.segmentId === p.id)); p.updatedAt = stamp(); return p.id; }
    case 'delete_segment': {
      if (S.archived) refuse({ code: 'PT409', message: 'Course archived', details: JSON.stringify({ reasons: ['archived'] }) });
      const p = checked(partRow(edit.id), edit);
      if (S.progress.has(p.id)) refuse({ code: '23503', message: 'Content is in use', details: JSON.stringify({ reasons: ['student_progress'], segmentIds: [p.id], homework: 0 }) });
      S.files = S.files.filter(f => f.segmentId !== p.id); S.parts = S.parts.filter(r => r !== p); return p.id;
    }
  }
  throw Error('unexpected action ' + edit.action);
}
const editorRead = () => ({
  courseId: COURSE, archived: S.archived, canEdit: S.canEdit && !S.archived,
  lesson: { ...S.lesson, label: '1.2', contentItems: 0 },
  parts: S.parts.map(p => ({ ...p, files: S.files.filter(f => f.segmentId === p.id).map(({ id, name, assetId }) => ({ id, name, assetId })) })),
});
const structure = () => ({ archived: S.archived, canEdit: S.canEdit && !S.archived, chapters: [{ id: CHAPTER, title: 'Electricity', type: 'Chapter', number: 1, position: 0, updatedAt: '2026-12-12T09:00:00.000000+00:00' }],
  lessons: [{ id: OTHER_LESSON, chapterId: CHAPTER, title: 'Current', position: 0, status: 'published', updatedAt: '2026-12-12T09:00:00.000000+00:00', homework: 0, draftHomework: 0, deleteBlockers: [], contentBlocks: 0, hasCover: false, parts: 0 },
    { id: LESSON, chapterId: CHAPTER, title: S.lesson.title, position: 1, status: S.lesson.status, updatedAt: S.lesson.updatedAt, homework: 0, draftHomework: 0, deleteBlockers: S.parts.length ? ['parts'] : [], contentBlocks: 0, hasCover: Boolean(S.lesson.coverAssetId), parts: S.parts.length }] });
// The student's reads (learningService for a student): published only, through the real studentLessonPage.
const studentService = {
  offering: async () => undefined, progress: async () => [], thumbnails: async () => ({}), media: async id => MEDIA + id + '?token=harness',
  outline: async () => ({ modules: [{ id: CHAPTER, title: 'Electricity', group_type: 'Chapter', position: 0 }],
    lessons: S.lesson.status === 'published' ? [{ id: LESSON, module_id: CHAPTER, title: S.lesson.title, position: 1, status: 'published' }] : [],
    segments: S.lesson.status === 'published' ? S.parts.filter(p => p.status === 'published').map(p => ({ id: p.id, lesson_id: LESSON, title: p.title, position: p.position, status: p.status })) : [] }),
  lesson: async (outline, id, segmentId) => ({
    parts: S.parts.filter(p => p.status === 'published').map(p => ({ id: p.id, lesson_id: LESSON, title: p.title, description: p.description, position: p.position, status: p.status, video_url: p.videoUrl, video_asset_id: p.videoAssetId, thumbnail_asset_id: null, updated_at: p.updatedAt })),
    blocks: [], resources: S.files.filter(f => f.segmentId === segmentId).map(f => ({ id: f.id, segment_id: f.segmentId, name: f.name, media_asset_id: f.assetId })),
  }),
};

// Synthetic files: a minimal MP4 (ftyp box), a minimal PDF and a 1x1 PNG. Each passes the real byte check (validLessonFile).
const MP4 = Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from('ftypisom'), Buffer.from([0, 0, 2, 0]), Buffer.from('isomiso2'), Buffer.alloc(2000)]);
const PDF = Buffer.from('%PDF-1.4\n1 0 obj<</Type/Catalog>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n');
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

(async () => {
  const stubs = {
    '@/frontend/components/providers/use-loading-router': 'export const useLoadingRouter = () => ({ push(p) { location.assign(p); }, replace(p) { location.replace(p); }, refresh() {} });',
    'next/navigation': 'export const usePathname = () => location.pathname; export const useRouter = () => ({ push(p) { location.assign(p); }, replace(p) { location.replace(p); }, refresh() {} });',
    'next/image': 'import React from "react"; export default function Image({ unoptimized, fill, priority, ...p }) { return React.createElement("img", p); }',
    'next/link': 'import React from "react"; export default function Link({ href, children, onClick, prefetch, ...rest }) { return React.createElement("a", { ...rest, href, onClick: e => { onClick && onClick(e); if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.shiftKey || e.button || rest.target) return; e.preventDefault(); location.assign(href); } }, children); }',
    'next/dynamic': 'export default function dynamic() { return () => null; }',
    // The browser Storage client: the upload goes to this harness instead of Supabase Storage, with the same call shape.
    '@/frontend/lib/supabase': 'export const getSupabaseBrowserClient = () => ({ storage: { from: bucket => ({ upload: async (path, file, o) => { const r = await fetch("/__storage/" + bucket + "/" + path, { method: "PUT", headers: { "Content-Type": o.contentType }, body: file }); return r.ok ? { data: { path }, error: null } : { data: null, error: { message: "failed" } }; } }) } });',
    // Parts of the student page that are not about a part's video, notes and files.
    '@/frontend/components/preview': 'import React from "react"; export function Preview({ value }) { return React.createElement("div", { "data-preview": "" }, value); }',
    '@/frontend/features/courses/lesson/video-player': 'export default function VideoPlayer() { return null; }',
  };
  const resolveAlias = p => { for (const c of [p + '.tsx', p + '.ts', path.join(p, 'index.tsx'), path.join(p, 'index.ts')]) if (fs.existsSync(c) && fs.statSync(c).isFile()) return c; return p; };
  await esbuild.build({ stdin: { contents: entry, resolveDir: process.cwd(), loader: 'tsx' }, bundle: true, outfile: path.join(out, 'app.js'), platform: 'browser', jsx: 'automatic', define: { 'process.env.NODE_ENV': '"development"' },
    loader: { '.css': 'empty' },
    plugins: [{ name: 'boundary', setup(b) {
      b.onResolve({ filter: /.*/ }, a => { if (stubs[a.path]) return { path: a.path, namespace: 'stub' }; if (a.path.startsWith('@/')) { const p = a.path.slice(2); if (stubs['@/' + p]) return { path: '@/' + p, namespace: 'stub' }; return { path: resolveAlias(path.resolve(p)) }; } });
      b.onLoad({ filter: /.*/, namespace: 'stub' }, a => ({ contents: stubs[a.path], loader: 'jsx', resolveDir: process.cwd() }));
    } }] });

  const requests = [];
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://localhost');
    const send = (value, status = 200) => { res.statusCode = status; res.setHeader('Content-Type', 'application/json'); res.setHeader('Cache-Control', 'no-store'); res.end(JSON.stringify(value)); };
    const raw = cb => { const parts = []; req.on('data', c => parts.push(c)); req.on('end', () => cb(Buffer.concat(parts))); };
    const body = cb => raw(b => { let v; try { v = JSON.parse(b.toString('utf8') || '{}'); } catch { return send({ kind: 'invalid' }, 400); } cb(v); });
    if (url.pathname === '/__app.js') { res.setHeader('Content-Type', 'application/javascript'); return res.end(fs.readFileSync(path.join(out, 'app.js'))); }
    if (url.pathname === '/__style.css') { res.setHeader('Content-Type', 'text/css'); return res.end(css); }
    if (url.pathname.startsWith('/_next/static/media/')) { const f = path.join(mediaDir, path.basename(url.pathname)); if (!fs.existsSync(f)) { res.statusCode = 404; return res.end(); } res.setHeader('Content-Type', 'font/woff2'); return res.end(fs.readFileSync(f)); }
    if (url.pathname === '/__ctl') return body(b => {
      if (b.reset) S = fresh();
      if (b.touchPart) S.parts.find(p => p.id === b.touchPart).updatedAt = stamp();
      for (const k of ['archived', 'canEdit', 'finishFail']) if (k in b) S[k] = b[k];
      send({});
    });
    if (url.pathname === '/__state') return send({ posts: S.posts, contentPosts: S.contentPosts, invalid: S.invalid, cleanups: S.cleanups, lesson: S.lesson, parts: S.parts, files: S.files, assets: [...S.assets.entries()].map(([id, a]) => ({ id, status: a.status, mime: a.mime })) });
    if (url.pathname.startsWith('/__student/')) {
      const p = url.pathname.slice('/__student'.length).split('/');
      return studentLessonPage(studentService, p[2], p[4], url.searchParams.get('offering')).then(r => send(r), e => send({ kind: 'unavailable', error: String(e) }));
    }
    if (url.pathname.startsWith('/__storage/')) return raw(bytes => {
      const objectPath = url.pathname.slice('/__storage/lms-course-media/'.length);
      const asset = [...S.assets.values()].find(a => a.path === objectPath);
      if (!asset || asset.bytes) { res.statusCode = 409; return res.end(); }
      asset.bytes = bytes; S.storage++; res.end('{}');
    });
    requests.push(req.method + ' ' + url.pathname);
    const decision = gate(url.pathname);
    if (decision.kind === 'json') return send({ error: 'This legacy workflow is unavailable in Firebase staging.' }, decision.status);
    if (decision.kind === 'redirect') { res.statusCode = 307; res.setHeader('Location', decision.location); return res.end(); }
    const api = editorModel.lessonEditorApi(COURSE, LESSON);
    if (url.pathname === api && req.method === 'GET') return send(editorRead());
    if (url.pathname === api && req.method === 'POST') return body(b => {
      S.posts.push(b);
      const edit = editorModel.editorEdit(b, LESSON);
      if (!edit) { S.invalid.push(b); return send({ kind: 'invalid' }, 400); }
      if (!S.canEdit) return send({ kind: 'denied' }, 404);
      if (edit.id && edit.id !== LESSON && !S.parts.some(p => p.id === edit.id)) return send({ kind: 'changed' }, 409);
      try { const id = apply(edit); return send({ id, editor: editorRead() }); }
      catch (e) { if (!e.dbError) throw e; const r = editorReply(e.dbError); return send(r.body, r.status); }
    });
    if (url.pathname === `/api/teacher/courses/${COURSE}/content`) {
      if (req.method === 'GET') return send(structure());
      return body(b => {
        S.contentPosts.push(b);
        const edit = contentEdit.safeParse(b);
        if (!edit.success || !['publish_lesson', 'unpublish_lesson'].includes(edit.data.action) || edit.data.id !== LESSON) { S.invalid.push(b); return send({ kind: 'invalid' }, 400); }
        if (S.archived) return send({ kind: 'archived' }, 409);
        if (edit.data.updatedAt !== S.lesson.updatedAt) return send({ kind: 'changed' }, 409);
        S.lesson.status = edit.data.action === 'publish_lesson' ? 'published' : 'draft'; S.lesson.updatedAt = stamp();
        return send({ id: LESSON, structure: structure() });
      });
    }
    // The existing direct-upload flow (server/http/lessons.ts): register, the browser uploads, the server checks the stored bytes, cleanup archives an unused upload.
    if (url.pathname === `/api/learning/${COURSE}/upload-intent`) return body(b => {
      const v = contracts.lessonUploadIntent.safeParse(b); if (!v.success) return send({ error: 'invalid' }, 400);
      const id = uuid(900 + ++tick), objectPath = `${uuid(1)}/${id}/${v.data.name.replace(/[^\w.-]/g, '_')}`;
      S.assets.set(id, { mime: v.data.mime, name: v.data.name, path: objectPath, bytes: null, status: 'pending' });
      send({ id, path: objectPath });
    });
    if (url.pathname === `/api/learning/${COURSE}/finish-upload`) return body(b => {
      const a = S.assets.get(b.id); if (!a || !a.bytes) return send({ error: 'Upload unavailable' }, 403);
      if (S.finishFail) return send({ error: 'Lessons is unavailable. Retry or contact your teacher.' }, 503);
      if (!contracts.validLessonFile(new Uint8Array(a.bytes), a.mime)) return send({ error: 'Stored file signature or size is invalid' }, 400);
      a.status = 'ready'; send({ id: b.id, name: a.name, kind: contracts.lessonFileFormats[a.mime].kind });
    });
    if (url.pathname === `/api/learning/${COURSE}/cleanup`) return body(b => {
      S.cleanups.push(b.id);
      const a = S.assets.get(b.id);
      const used = S.files.some(f => f.assetId === b.id) || S.parts.some(p => p.videoAssetId === b.id) || S.lesson.coverAssetId === b.id;
      if (!a || used) return send({ error: 'Check the content, publish a part before its lesson, and use authorized ready media.' }, 400);
      a.status = 'archived'; send({ archived: true });
    });
    if (url.pathname === `/api/learning/${COURSE}/media`) return body(b => { const a = S.assets.get(b.id); return a && a.status === 'ready' ? send({ url: MEDIA + b.id + '?token=harness' }) : send({ error: 'Media is not ready' }, 404); });
    if (url.pathname.startsWith(`/api/learning/${COURSE}/resources/`)) { const f = S.files.find(x => x.id === url.pathname.split('/').pop()); res.statusCode = f ? 302 : 403; if (f) res.setHeader('Location', MEDIA + f.assetId + '?token=harness'); return res.end(); }
    if (url.pathname === `/api/learning/${COURSE}/progress`) return send({ revision: 1 });
    if (url.pathname.startsWith('/api/')) { if (url.pathname === '/api/communications') return send({ rows: [], page: 0, unread: 0 }); if (url.pathname === '/api/user/status') return send({ user: { role: 'teacher' } }); return send({ error: 'harness: not served' }, 404); }
    const h = decision.headers || new Map();
    res.setHeader('Content-Type', 'text/html; charset=utf-8'); for (const [k, v] of h) res.setHeader(k, v);
    if (!h.has('Cache-Control')) res.setHeader('Cache-Control', 'no-store');
    res.end(`<!doctype html><html lang="en" data-lms-appearance><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Harness</title><link rel="stylesheet" href="/__style.css"></head><body class="${fontVars} font-sans"><div id="root"></div><script src="/__app.js"></script></body></html>`);
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const origin = 'http://127.0.0.1:' + server.address().port;
  const ctl = b => fetch(origin + '/__ctl', { method: 'POST', body: JSON.stringify(b) }).then(r => r.json());
  const state = () => fetch(origin + '/__state').then(r => r.json());
  const browser = await chromium.launch({ headless: true, executablePath: process.env.LMS_CHROMIUM_EXECUTABLE });
  const errors = [], results = [], external = [], embeds = [];
  const phone = { width: 390, height: 844 }, desktop = { width: 1440, height: 1000 };
  const PAGE = editorModel.lessonEditorPath(COURSE, LESSON), COURSE_PAGE = '/teacher/settings/courses/' + COURSE;
  const open = async (viewport, { lang = 'en', look = 'classic', at = PAGE } = {}) => {
    const context = await browser.newContext({ viewport, locale: lang });
    await context.addInitScript(([l]) => { try { localStorage.setItem('edulabs-lms-language', l); localStorage.setItem('edulabs-lms-appearance', 'light'); } catch {} }, [lang]);
    const page = await context.newPage();
    page.on('pageerror', e => { errors.push(e.message); console.error('PAGEERROR', e.message.slice(0, 300)); });
    page.on('console', m => { if (m.type() === 'error' && !/Failed to load resource|MEDIA_ERR|DEMUXER|Format error/.test(m.text())) errors.push(m.text()); });
    await page.route('**/*', r => {
      const u = r.request().url();
      if (u.startsWith(origin)) return r.continue();
      // A signed Storage address: the stored bytes, as Storage would serve them.
      if (u.startsWith(MEDIA)) { const a = S.assets.get(u.slice(MEDIA.length).split('?')[0]); return a && a.bytes ? r.fulfill({ status: 200, contentType: a.mime, body: a.bytes }) : r.fulfill({ status: 404, body: '' }); }
      // The video players: a stand-in page, so nothing leaves the machine.
      if (/^https:\/\/(www\.youtube-nocookie\.com|player\.vimeo\.com)\//.test(u)) { embeds.push(u); return r.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html><body style="margin:0;background:#111;color:#fff;font:16px sans-serif;display:grid;place-items:center;height:100vh">Video player</body>' }); }
      external.push(u); return r.abort();
    });
    await page.goto(origin + at);
    await page.evaluate(l => { document.documentElement.dataset.design = l; if (l === 'new') document.querySelector('main')?.setAttribute('data-teacher-shell', ''); }, look);
    return { page, context };
  };
  const editorReady = async page => { await page.locator('[data-lesson-editor][data-lesson]').waitFor(); return page; };
  const only = process.env.LMS_ONLY_STEPS ? new RegExp(process.env.LMS_ONLY_STEPS) : null;
  const step = async (name, fn) => { if (only && !only.test(name)) return; try { await ctl({ reset: true }); await fn(); results.push('PASS ' + name); console.log('PASS', name); } catch (e) { console.log('FAIL', name); throw e; } };
  const shot = (page, name) => page.screenshot({ path: path.join(shots, name + '.png'), fullPage: true });
  const overflow = page => page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1);
  const tinyTargets = page => page.evaluate(() => [...document.querySelectorAll('main a, main button, main input, [role="dialog"] button')].filter(e => { const r = e.getBoundingClientRect(); return r.width && (r.height < 43.5 || r.width < 43.5) && getComputedStyle(e).visibility !== 'hidden'; }).map(e => { const r = e.getBoundingClientRect(); return (e.getAttribute('aria-label') || e.textContent || e.outerHTML.slice(0, 80)).trim() + ` (${Math.round(r.width)}x${Math.round(r.height)})`; }));
  const smallText = page => page.evaluate(() => { const bad = []; const w = document.createTreeWalker(document.querySelector('main'), NodeFilter.SHOW_TEXT); let n; while ((n = w.nextNode())) { if (!n.textContent.trim()) continue; const s = parseFloat(getComputedStyle(n.parentElement).fontSize); if (s < 12) bad.push(n.textContent.trim().slice(0, 40)); } return bad; });
  const forbidden = /organi[sz]ation|tenant|\bslug\b|program(me)?s?\b|\bstages?\b|\bmodules?\b|\boffering|\bsegments?\b|\bblocks?\b|منظمة|مؤسسة|وحدة|برنامج|مرحلة|كتل/i;
  const clean = async (page, label) => {
    assert.ok(await overflow(page), 'no sideways scroll ' + label); assert.deepEqual(await tinyTargets(page), [], '44px targets ' + label);
    assert.deepEqual(await smallText(page), [], '12px or more ' + label); assert.doesNotMatch(await page.locator('main').innerText(), forbidden, 'wording ' + label);
  };
  const partEl = (page, id) => page.locator(`[data-part="${id}"]`);
  const partByTitle = (page, title) => page.locator('[data-part]').filter({ has: page.locator('[data-part-title]', { hasText: title }) });
  const titles = page => page.locator('[data-part] [data-part-title]').allInnerTexts();
  const idOf = async (page, title) => partByTitle(page, title).getAttribute('data-part');
  const focusIs = (page, key) => page.waitForFunction(k => document.activeElement?.getAttribute('data-focus') === k, key, { timeout: 5000 }).catch(async () => assert.fail(`focus should be on ${key}, is on ${await page.evaluate(() => document.activeElement?.outerHTML.slice(0, 120))}`));
  const lastPost = async () => (await state()).posts.at(-1);
  /** Waits until the harness's server state satisfies `ok` (polled from here, not from the page). */
  const until = async (ok, label) => { for (let i = 0; i < 100; i++) { const s = await state(); if (ok(s)) return s; await new Promise(r => setTimeout(r, 50)); } assert.fail('timed out waiting for ' + label); };
  const addPart = async (page, title) => {
    await page.locator('[data-add-part]').click(); await focusIs(page, 'new-part');
    await page.keyboard.type(title); await page.keyboard.press('Enter');
    await partByTitle(page, title).waitFor(); const id = await idOf(page, title);
    await focusIs(page, 'title-' + id); return id;
  };
  const upload = async (page, id, kind, name, bytes, mime) => {
    // As a person would: only once the pick button can be pressed. The server records a save before the screen has taken its answer, and a file
    // given to the hidden input in that moment is ignored.
    await partEl(page, id).locator(`[data-${kind}-pick]:not([disabled])`).waitFor();
    const before = (await state()).posts.length;
    await partEl(page, id).locator(`[data-${kind}-pick-input]`).setInputFiles({ name, mimeType: mime, buffer: bytes });
    await until(s => s.posts.length > before || s.invalid.length || s.assets.some(a => a.status === 'archived'), 'the upload to be sent').catch(() => undefined);
  };
  let probes = 0;

  await step('Middleware: the editor page and its API pass, with no caching and no referrer; nothing beside them', async () => {
    const get = p => fetch(origin + p, { redirect: 'manual' });
    const pageReply = await get(PAGE);
    assert.equal(pageReply.status, 200); assert.equal(pageReply.headers.get('referrer-policy'), 'no-referrer'); assert.equal(pageReply.headers.get('cache-control'), 'private, no-store');
    assert.equal((await get(editorModel.lessonEditorApi(COURSE, LESSON))).status, 200);
    for (const bad of [PAGE + '/', PAGE + '/x', `${COURSE_PAGE}/lessons`, `${COURSE_PAGE}/lesson/${LESSON}`]) { const r = await get(bad); assert.equal(r.status, 307, bad); assert.equal(r.headers.get('location'), '/unavailable', bad); }
    for (const bad of [editorModel.lessonEditorApi(COURSE, LESSON) + '/x', `/api/teacher/courses/${COURSE}/lessons`]) assert.equal((await get(bad)).status, 503, bad);
    probes = requests.length;
  });

  await step('Opening: the lesson title in the Content section, and Edit lesson in its menu, open the editor; Back returns to the course', async () => {
    const { page, context } = await open(desktop, { at: COURSE_PAGE });
    const title = page.locator(`[data-lesson="${LESSON}"] [data-lesson-edit]`); await title.waitFor();
    assert.equal(await title.getAttribute('href'), PAGE);
    await title.click(); await editorReady(page);
    assert.equal(new URL(page.url()).pathname, PAGE);
    assert.equal(await page.locator('[data-teacher-settings]').count(), 0, 'no Settings sub-navigation around the editor');
    assert.equal(await page.locator('[data-editor-label]').innerText(), 'Lesson 1.2');
    await page.locator('[data-editor-back]').first().click(); await page.waitForURL(origin + COURSE_PAGE);
    await page.locator(`[data-lesson="${LESSON}"] [data-row-menu]`).click();
    const item = page.locator('[role="menu"] [data-action="edit"]'); assert.equal(await item.innerText(), 'Edit lesson');
    assert.equal(await page.locator('[role="menu"] [role="menuitem"]').first().getAttribute('data-action'), 'edit', 'first in the menu');
    await item.click(); await editorReady(page); assert.equal(new URL(page.url()).pathname, PAGE);
    await context.close();
    const o = await open(phone, { at: COURSE_PAGE });
    await o.page.locator(`[data-lesson="${LESSON}"] [data-row-menu]`).click();
    const sheet = o.page.locator('[data-content-sheet]'); await sheet.waitFor();
    await sheet.locator('[data-action="edit"]').click(); await editorReady(o.page); assert.equal(new URL(o.page.url()).pathname, PAGE, 'the phone sheet too');
    await o.context.close();
  });

  for (const look of ['classic', 'new']) await step(`Desktop, English (${look}): add parts, a YouTube link, an MP4 and a PDF, publish, reorder, delete, the refusals, then the student part page`, async () => {
    const { page, context } = await open(desktop, { look }); await editorReady(page);
    assert.match(await page.locator('[data-lesson-status]').innerText(), /Draft: students cannot see this lesson yet\. It can be published without any parts\./);
    assert.deepEqual(await titles(page), ['Warm-up']);
    // A part, with a title: it starts as a draft, opens, and its title field has the focus.
    const ohm = await addPart(page, 'Ohm in practice');
    assert.deepEqual(await lastPost(), { action: 'create_segment', id: null, parentId: LESSON, updatedAt: null, data: { title: 'Ohm in practice' } });
    assert.equal(await partEl(page, ohm).getAttribute('data-part-status'), 'draft');
    // A video link: refused with its reason, on the screen, before anything is sent; then a YouTube link.
    const link = partEl(page, ohm).locator('[data-video-link]'), posts = (await state()).posts.length;
    for (const [value, words] of [['https://example.com/watch', 'Only YouTube and Vimeo video links work here. For your own video, upload an MP4.'], ['http://youtu.be/abcdefghijk', 'Use a link that starts with https://.'], ['youtube', 'This is not a web link. Copy the address of the video from YouTube or Vimeo.']]) {
      await link.fill(value); await partEl(page, ohm).locator('[data-video-use]').click();
      assert.equal(await partEl(page, ohm).locator('.d-field-error').innerText(), words);
    }
    assert.equal((await state()).posts.length, posts, 'nothing was sent');
    await link.fill('https://www.youtube.com/watch?v=abcdefghijk'); await page.keyboard.press('Enter');
    const embed = partEl(page, ohm).locator('[data-video-embed]'); await embed.waitFor();
    assert.equal(await embed.getAttribute('src'), 'https://www.youtube-nocookie.com/embed/abcdefghijk');
    assert.equal((await lastPost()).data.video_url, 'https://www.youtube.com/watch?v=abcdefghijk');
    await focusIs(page, 'video-remove-' + ohm);
    // Notes, saved.
    await partEl(page, ohm).locator('[data-part-notes]').fill('Read pages 4 to 6, then watch the video.');
    await partEl(page, ohm).locator('[data-part-save]').click();
    await until(s => s.parts.find(p => p.id === ohm)?.description.startsWith('Read pages'), 'the notes to be saved');
    // A PDF: listed by name, opened through the resource route.
    assert.match(await partEl(page, ohm).locator('[data-part-files] .d-meta').last().innerText(), /A PDF up to 20 MB, or a picture \(PNG, JPEG or WebP\) up to 5 MB\./);
    await upload(page, ohm, 'file', 'worksheet.pdf', PDF, 'application/pdf');
    const file = partEl(page, ohm).locator('[data-file-open]'); await file.waitFor();
    assert.equal(await file.innerText(), 'worksheet.pdf');
    const s1 = await state(); const attached = s1.files[0];
    assert.equal(await file.getAttribute('href'), `/api/learning/${COURSE}/resources/${attached.id}`); assert.equal(await file.getAttribute('target'), '_blank');
    assert.equal(s1.assets.find(a => a.id === attached.assetId).status, 'ready', 'uploaded, checked and attached');
    // Publish the part.
    await partEl(page, ohm).locator('[data-part-publish]').click();
    await page.locator(`[data-part="${ohm}"][data-part-status="published"]`).waitFor(); await focusIs(page, 'status-' + ohm);
    // A second part with an uploaded MP4, previewed through the signed media address.
    const clip = await addPart(page, 'Practice video');
    assert.match(await partEl(page, clip).locator('[data-part-video]').innerText(), /An MP4 file, up to 50 MB\./);
    await upload(page, clip, 'video', 'practice.mp4', MP4, 'video/mp4');
    const player = partEl(page, clip).locator('[data-video-player]'); await player.waitFor();
    const clipAsset = (await state()).parts.find(p => p.id === clip).videoAssetId;
    assert.ok(clipAsset); assert.equal(await player.getAttribute('src'), MEDIA + clipAsset + '?token=harness');
    await partEl(page, clip).locator('[data-part-publish]').click(); await page.locator(`[data-part="${clip}"][data-part-status="published"]`).waitFor();
    // An empty part is refused at publishing, at the part, in plain words.
    const empty = await addPart(page, 'Spare');
    await partEl(page, empty).locator('[data-part-publish]').click();
    const refusal = partEl(page, empty).locator('[data-failure="needs_content"]'); await refusal.waitFor();
    assert.equal(await refusal.innerText(), 'Add a video, notes or a file before publishing this part.');
    assert.equal(await partEl(page, empty).getAttribute('data-part-status'), 'draft');
    await shot(page, `desktop-en-${look}-parts`);
    // Reorder: Move up, with the versions read and the focus kept.
    assert.deepEqual(await titles(page), ['Warm-up', 'Ohm in practice', 'Practice video', 'Spare']);
    const before = await state();
    await partEl(page, clip).locator('[data-part-up]').click();
    await page.waitForFunction(() => document.querySelectorAll('[data-part] [data-part-title]')[1]?.textContent === 'Practice video');
    assert.deepEqual(await titles(page), ['Warm-up', 'Practice video', 'Ohm in practice', 'Spare']);
    assert.deepEqual(await lastPost(), { action: 'reorder_segments', id: null, parentId: LESSON, updatedAt: null, data: { items: [WARM, clip, ohm, empty].map(id => ({ id, updated_at: before.parts.find(p => p.id === id).updatedAt })) } });
    await focusIs(page, 'up-' + clip);
    assert.match(await page.locator('[data-editor-live]').textContent(), /Practice video is now part 2\./);
    // Delete the empty part (asks first); the focus goes to its neighbour.
    await partEl(page, empty).locator('[data-part-delete]').click();
    const confirm = page.locator('[data-part-confirm]'); await confirm.waitFor();
    assert.match(await confirm.innerText(), /Delete "Spare"\?[\s\S]*Its video, notes and files are removed\. This cannot be undone\./);
    const read = (await state()).parts.find(p => p.id === empty).updatedAt;
    await confirm.locator('[data-confirm-yes]').click(); await partEl(page, empty).waitFor({ state: 'detached' });
    assert.deepEqual(await lastPost(), { action: 'delete_segment', id: empty, parentId: null, updatedAt: read, data: {} }, 'with the version the screen holds after the reorder');
    await focusIs(page, 'toggle-' + ohm);
    // A part students started: refused, the reason said at the part, nothing removed.
    await partEl(page, WARM).locator('[data-part-toggle]').click();
    await partEl(page, WARM).locator('[data-part-delete]').click(); await page.locator('[data-part-confirm] [data-confirm-yes]').click();
    const started = partEl(page, WARM).locator('[data-failure="refused"]'); await started.waitFor();
    assert.equal(await started.innerText(), 'Students have started this part, so it cannot be deleted. You can unpublish it instead.');
    assert.ok((await state()).parts.some(p => p.id === WARM));
    // Publish the lesson through the Content route; Unpublish asks first.
    await page.locator('[data-lesson-publish]').click(); await page.locator('[data-lesson-status="published"]').waitFor();
    assert.deepEqual((await state()).contentPosts.at(-1), { action: 'publish_lesson', id: LESSON, updatedAt: before.lesson.updatedAt });
    assert.equal(await page.locator('header [data-status]').first().getAttribute('data-status'), 'published', 'the header pill follows');
    await page.locator('[data-lesson-unpublish]').click(); const ask = page.locator('[data-lesson-unpublish-confirm]'); await ask.waitFor();
    assert.match(await ask.innerText(), /Students won't see this lesson or its homework until you publish it again\./);
    await ask.locator('[data-unpublish-no]').click(); await ask.waitFor({ state: 'detached' }); await focusIs(page, 'lesson-status');
    await clean(page, 'desktop ' + look); await shot(page, `desktop-en-${look}`);
    const s = await state();
    assert.deepEqual(s.invalid, [], 'every request passed the real contract and route filter');
    assert.ok(s.posts.every(p => editorModel.isEditorAction(p.action)), 'only the editor actions');
    // Uploads nothing references any more went to the existing cleanup, and only those.
    assert.deepEqual(s.cleanups, []);
    // The student: the lesson list opens the first published part; the part shows its video and its file.
    const v2 = require('./localization-test-loader.cjs').load('shared/v2-learning-model.ts');
    const scope = { courses: [{ id: COURSE, title: 'Physics' }], modules: [{ id: CHAPTER, course_id: COURSE, title: 'Electricity', position: 0, group_type: 'Chapter', chapter_number: 1 }],
      lessons: [{ id: LESSON, module_id: CHAPTER, title: s.lesson.title, status: s.lesson.status, cover_url: null }], offerings: [{ id: OFFERING, course_id: COURSE, name: 'Run' }], progress: [],
      segments: s.parts.map(p => ({ id: p.id, lesson_id: LESSON, title: p.title, position: p.position, status: p.status })), segmentProgress: [] };
    const card = v2.v2Chapters(scope, OFFERING)[0].lessons.find(l => l.id === LESSON);
    assert.equal(card.href, contracts.lessonPartHref(COURSE, WARM, OFFERING), 'the lesson list opens the first published part');
    await page.goto(origin + contracts.lessonPartHref(COURSE, ohm, OFFERING));
    const studentEmbed = page.locator(`iframe[src="https://www.youtube-nocookie.com/embed/abcdefghijk"]`); await studentEmbed.waitFor();
    const studentFile = page.locator(`a[href="/api/learning/${COURSE}/resources/${attached.id}"]`); await studentFile.waitFor();
    assert.match(await studentFile.innerText(), /worksheet\.pdf/);
    assert.match(await page.locator('main').innerText(), /Read pages 4 to 6, then watch the video\./, 'the notes');
    await shot(page, `student-part-${look}`);
    await page.goto(origin + contracts.lessonPartHref(COURSE, clip, OFFERING));
    const studentVideo = page.locator(`video[src="${MEDIA + clipAsset}?token=harness"]`); await studentVideo.waitFor();
    await context.close();
  });

  await step('Removing: a video, a file and the cover; each upload nothing references any more goes to the existing cleanup', async () => {
    const { page, context } = await open(desktop); await editorReady(page);
    const id = await addPart(page, 'Clean up');
    await upload(page, id, 'video', 'a.mp4', MP4, 'video/mp4'); await partEl(page, id).locator('[data-video-player]').waitFor();
    await upload(page, id, 'file', 'b.pdf', PDF, 'application/pdf'); await partEl(page, id).locator('[data-file-open]').waitFor();
    const s = await state(), video = s.parts.find(p => p.id === id).videoAssetId, pdf = s.files[0].assetId;
    await partEl(page, id).locator('[data-video-remove]').click(); await partEl(page, id).locator('[data-video-link]').waitFor(); await focusIs(page, 'video-link-' + id);
    await partEl(page, id).locator('[data-file-remove]').click(); await partEl(page, id).locator('[data-file-open]').waitFor({ state: 'detached' }); await focusIs(page, 'file-add-' + id);
    // The cover: upload, replace (the old one is cleaned up), remove.
    await page.locator('[data-cover-pick-input]').setInputFiles({ name: 'cover.png', mimeType: 'image/png', buffer: PNG }); await page.locator('[data-cover-image]').waitFor();
    const first = (await state()).lesson.coverAssetId;
    await page.locator('[data-cover-pick-input]').setInputFiles({ name: 'cover2.png', mimeType: 'image/png', buffer: PNG });
    await until(x => x.lesson.coverAssetId && x.lesson.coverAssetId !== first, 'the cover to be replaced');
    const second = (await state()).lesson.coverAssetId;
    await page.locator('[data-cover-remove]').click(); await page.locator('[data-cover-none]').waitFor();
    await until(x => x.cleanups.length >= 4, 'four cleanups');
    const after = await state();
    assert.deepEqual(after.cleanups.sort(), [video, pdf, first, second].sort());
    assert.ok([video, pdf, first, second].every(a => after.assets.find(x => x.id === a).status === 'archived'), 'all archived');
    await context.close();
  });

  await step('Failures: a stale save keeps what was typed and offers Reload; a failed upload and a wrong file say so and leave nothing stuck', async () => {
    const { page, context } = await open(desktop); await editorReady(page);
    await partEl(page, WARM).locator('[data-part-toggle]').click();
    await ctl({ touchPart: WARM });
    await partEl(page, WARM).locator('[data-part-notes]').fill('Typed while someone else changed it.');
    await partEl(page, WARM).locator('[data-part-save]').click();
    const alert = partEl(page, WARM).locator('[data-failure="changed"]'); await alert.waitFor();
    assert.match(await alert.innerText(), /This changed somewhere else\./);
    await alert.locator('[data-editor-reload]').click(); await alert.waitFor({ state: 'detached' });
    assert.equal(await partEl(page, WARM).locator('[data-part-notes]').inputValue(), 'Typed while someone else changed it.', 'what was typed stays');
    await partEl(page, WARM).locator('[data-part-save]').click();
    await until(s => s.parts[0].description === 'Typed while someone else changed it.', 'the second save');
    // The upload's server check fails: said at the part, the upload is cleaned up, the buttons work again.
    await ctl({ finishFail: true });
    await partEl(page, WARM).locator('[data-file-pick]:not([disabled])').waitFor(); // the save above may still be on its way back to the screen
    await partEl(page, WARM).locator('[data-file-pick-input]').setInputFiles({ name: 'broken.pdf', mimeType: 'application/pdf', buffer: PDF });
    const failed = partEl(page, WARM).locator('[data-failure="local"]'); await failed.waitFor();
    assert.equal(await failed.innerText(), 'The upload did not finish, so nothing was added. Try again.');
    const s = await state(); assert.equal(s.files.length, 0); assert.equal(s.assets.length, 1); assert.equal(s.assets[0].status, 'archived', 'the existing cleanup ran');
    assert.equal(await partEl(page, WARM).locator('[data-file-pick]').isEnabled(), true, 'never stuck');
    // A file of the wrong kind: refused before anything is sent.
    const count = (await state()).assets.length;
    await partEl(page, WARM).locator('[data-file-pick-input]').setInputFiles({ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('hello') });
    await partEl(page, WARM).locator('[data-failure="local"]', { hasText: 'This kind of file cannot be added here.' }).waitFor();
    assert.equal((await state()).assets.length, count);
    // Typing an empty title is said at the field.
    await partEl(page, WARM).locator('[data-part-title-input]').fill('  ');
    await partEl(page, WARM).locator('[data-part-save]').click();
    assert.equal(await partEl(page, WARM).locator('.d-field-error').first().innerText(), 'Enter a name.');
    await shot(page, 'desktop-en-failures');
    await context.close();
  });

  await step('Read only: course staff who cannot edit, and an archived course, see the lesson with one line saying why and no edit controls', async () => {
    await ctl({ canEdit: false });
    const { page, context } = await open(desktop); await editorReady(page);
    assert.equal(await page.locator('[data-editor-readonly="staff"]').innerText(), 'You can see this content, but you cannot change it.');
    await partEl(page, WARM).locator('[data-part-toggle]').click();
    assert.equal(await page.locator('[data-add-part], [data-lesson-save], [data-lesson-publish], [data-cover-pick], [data-part-publish], [data-part-delete], [data-video-use], [data-file-pick]').count(), 0);
    assert.match(await partEl(page, WARM).innerText(), /Read page 4 before class\./);
    await clean(page, 'read only'); await shot(page, 'desktop-en-read-only'); await context.close();
    await ctl({ canEdit: true, archived: true });
    const a = await open(phone); await editorReady(a.page);
    assert.equal(await a.page.locator('[data-editor-readonly="archived"]').innerText(), 'This course is archived, so its content cannot be changed.');
    assert.equal(await a.page.locator('[data-add-part]').count(), 0);
    await shot(a.page, 'phone-en-archived'); await a.context.close();
  });

  await step('Phone, English: add a part, a link and a file; keyboard only; no sideways scroll, 44px targets', async () => {
    const { page, context } = await open(phone); await editorReady(page);
    const id = await addPart(page, 'On the bus');
    await partEl(page, id).locator('[data-video-link]').fill('https://vimeo.com/123456'); await partEl(page, id).locator('[data-video-use]').press('Enter');
    await partEl(page, id).locator('[data-video-embed]').waitFor();
    assert.equal(await partEl(page, id).locator('[data-video-embed]').getAttribute('src'), 'https://player.vimeo.com/video/123456');
    await upload(page, id, 'file', 'sheet.pdf', PDF, 'application/pdf'); await partEl(page, id).locator('[data-file-open]').waitFor();
    await clean(page, 'phone'); await shot(page, 'phone-en'); await context.close();
  });

  await step('Arabic, right to left: desktop and phone, the words, a refusal and a link problem in Arabic', async () => {
    const { page, context } = await open(desktop, { lang: 'ar' }); await editorReady(page);
    assert.equal(await page.evaluate(() => document.documentElement.dir), 'rtl');
    const text = await page.locator('main').innerText();
    for (const words of ['عن هذا الدرس', 'الأجزاء', 'إضافة جزء', 'العودة إلى الدورة', 'نشر الدرس', 'الدرس 1.2']) assert.ok(text.includes(words), words);
    const id = await addPart(page, 'الجزء التجريبي');
    await partEl(page, id).locator('[data-video-link]').fill('https://example.com/x'); await partEl(page, id).locator('[data-video-use]').click();
    assert.equal(await partEl(page, id).locator('.d-field-error').innerText(), 'تعمل هنا روابط فيديو YouTube وVimeo فقط. لفيديو خاص بك، ارفع ملف MP4.');
    await partEl(page, id).locator('[data-part-publish]').click();
    assert.equal(await partEl(page, id).locator('[data-failure="needs_content"]').innerText(), 'أضف فيديو أو ملاحظات أو ملفًا قبل نشر هذا الجزء.');
    await partEl(page, WARM).locator('[data-part-toggle]').click(); await partEl(page, WARM).locator('[data-part-delete]').click(); await page.locator('[data-part-confirm] [data-confirm-yes]').click();
    assert.equal(await partEl(page, WARM).locator('[data-failure="refused"]').innerText(), 'بدأ الطلاب هذا الجزء، لذا لا يمكن حذفه. يمكنك إلغاء نشره بدلًا من ذلك.');
    assert.doesNotMatch(await page.locator('main').innerText(), /\b(Part|Lesson|Save|Publish|Delete|Files|Video)\b/, 'no English left');
    await clean(page, 'arabic desktop'); await shot(page, 'desktop-ar'); await context.close();
    const o = await open(phone, { lang: 'ar', look: 'new' }); await editorReady(o.page);
    await partEl(o.page, WARM).locator('[data-part-toggle]').click();
    await clean(o.page, 'arabic phone'); await shot(o.page, 'phone-ar-new'); await o.context.close();
  });

  await browser.close(); server.close();
  assert.deepEqual(errors, [], 'no uncaught or console errors');
  assert.deepEqual(external, [], 'no external requests');
  assert.ok(embeds.length > 0, 'the YouTube and Vimeo players were asked for (served locally)');
  const apis = [...new Set(requests.slice(probes).filter(r => /\/api\//.test(r)))].sort();
  const allowed = /^(GET|POST) \/api\/teacher\/courses\/[0-9a-f-]{36}\/(content|lessons\/[0-9a-f-]{36})$|^POST \/api\/learning\/[0-9a-f-]{36}\/(upload-intent|finish-upload|cleanup|media|progress)$|^GET \/api\/learning\/[0-9a-f-]{36}\/resources\/[0-9a-f-]{36}$|^GET \/api\/(communications|user\/status)$/;
  assert.deepEqual(apis.filter(r => !allowed.test(r)), [], 'only the editor, Content and existing learning routes: ' + apis.join(', '));
  assert.ok(!apis.some(r => /\/api\/learning\/[0-9a-f-]{36}\/edit$/.test(r)), 'never the old learning edit route');
  console.log(`Lesson editor browser checks passed: ${results.length} groups (real middleware, contract, route filter, reply mapper, upload flow and student page; synthetic loopback data, not provider E2E). Screenshots: ${shots}`);
})().catch(e => { console.error(e); process.exit(1); });
