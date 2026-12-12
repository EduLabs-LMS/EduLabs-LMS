// The lesson editor (claude/lesson-editor-01): draft migration 20261212120000 (delete_segment) statically, the page route and its middleware rule through the REAL
// middleware.ts, the requests the editor may send, video link checks, the read-only states, and the words in both languages. Behaviour against PostgreSQL is in
// supabase/tests/lesson-editor.sql; the screen in a browser is scripts/teacher-lesson-editor-browser.cjs (run by hand).
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('fs'), vm = require('vm'), ts = require('typescript');
function load(file, deps = {}) {
  const m = { exports: {} };
  vm.runInNewContext(ts.transpileModule(fs.readFileSync(file, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, jsx: ts.JsxEmit.ReactJSX } }).outputText,
    { module: m, exports: m.exports, URL, Array, Map, Set, JSON, Number, Object, Promise, require: n => n in deps ? deps[n] : (() => { throw Error('Unexpected import ' + n); })() });
  return m.exports;
}
const read = f => fs.readFileSync(f, 'utf8').replace(/\r\n/g, '\n');
const plain = value => JSON.parse(JSON.stringify(value));
const zod = require('zod');
const contracts = load('shared/contracts/lessons.ts', { zod });
const course = load('shared/course-content.ts');
const editor = load('shared/lesson-editor.ts', { zod, '@/shared/contracts/lessons': contracts, '@/shared/course-content': course, '@/shared/teacher-course-page': load('shared/teacher-course-page.ts') });
const { messages } = require('./localization-test-loader.cjs').load('frontend/locales/messages.ts');

const NAME = '20261212120000_lesson_editor.sql';
const sql = read('supabase/migrations/' + NAME), code = sql.replace(/--.*$/gm, '');
const body = (src, start) => { const i = src.indexOf(start); assert.ok(i >= 0, start); return src.slice(i, src.indexOf('end $$;', i) + 'end $$;'.length); };
const uuid = n => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
const stamp = n => `2026-12-12T10:00:${String(n).padStart(2, '0')}.123456+00:00`;
const LESSON = uuid(1), COURSE = uuid(2);
const part = (n, position, extra = {}) => ({ id: uuid(100 + n), title: 'Part ' + n, description: '', position, status: 'draft', videoUrl: null, videoAssetId: null, thumbnailAssetId: null, updatedAt: stamp(n), files: [], ...extra });
const lessonRow = (extra = {}) => ({ id: LESSON, title: 'Ohm', description: 'About', status: 'draft', updatedAt: stamp(50), coverAssetId: null, label: '1.1', contentItems: 0, ...extra });

// ------------------------------------------------------------------ the migration
test('migration: LF only, pinned as text, one transaction, no auth.uid, and nothing outside the one function', () => {
  assert.ok(!sql.includes('\r'), 'the staging manager hashes the Git blob');
  assert.match(read('.gitattributes'), /20261212120000_lesson_editor\.sql -text/);
  assert.match(read('scripts/migrations.sha256'), /^[0-9a-f]{64}  20261212120000_lesson_editor\.sql$/m, 'one line in the migration registry');
  assert.match(code, /^\s*begin;/); assert.match(code, /commit;\s*$/);
  assert.doesNotMatch(code, /auth\.uid/);
  assert.equal((code.match(/create or replace function/g) || []).length, 1, 'only edit_learning_content is replaced');
  const outside = code.replace(/\$\$[\s\S]*?\$\$/g, '');
  assert.doesNotMatch(outside, /\b(grant|revoke)\b|create policy|drop |create table|alter table|create trigger|insert into|delete from|update /i, 'no grant, policy, table, trigger or data change');
  assert.doesNotMatch(code, /seed_version|demo_/, 'no demo seed change');
  assert.doesNotMatch(code, /create (or replace )?function public\./, 'the public invoker wrapper is unchanged');
});

test('migration: edit_learning_content is the 20261110120000 version byte for byte, plus one delete_segment block', () => {
  const before = body(read('supabase/migrations/20261110120000_lesson_publish.sql'), 'create or replace function private.edit_learning_content(');
  const after = body(sql, 'create or replace function private.edit_learning_content(');
  const start = after.indexOf(' -- delete_segment');
  const end = after.indexOf('\n end if;\n', after.indexOf("if p_action='delete_segment' then")) + '\n end if;\n'.length;
  assert.ok(start > 0 && end > start);
  assert.equal(after.slice(0, start) + after.slice(end), before, 'removing the block gives back the previous function exactly');
  const block = after.slice(start, end);
  assert.ok(after.slice(0, start).endsWith("if p_data is null or jsonb_typeof(p_data)<>'object' then raise exception 'Invalid content' using errcode='23514'; end if;\n"),
    'the block runs after can_edit_course, the course-root lock and the input check, before every other action');
  assert.match(after.slice(0, start), /perform 1 from public\.courses c where c\.id=p_course_id for update;\n if not private\.can_edit_course\(p_course_id\)/);
  assert.match(block, /c\.status='archived'\) then raise exception 'Course archived' using errcode='PT409',detail='\{"reasons":\["archived"\]\}'/);
  assert.match(block, /if p_updated_at is null or stamp is distinct from p_updated_at then raise exception 'Content changed\. Reload\.' using errcode='PT409'/);
  assert.match(block, /for update of s;/);
  assert.match(block, /if p_data<>'\{\}'::jsonb then raise exception 'Invalid content' using errcode='23514'/, 'no options: nothing can be forced');
  for (const table of ['lesson_segment_progress', 'homework_assignments', 'homework_submissions']) assert.match(block, new RegExp('public\\.' + table), 'blocker: ' + table);
  for (const reason of ['student_progress', 'homework', 'student_work', 'in_use']) assert.match(block, new RegExp(`'${reason}'`), 'reason ' + reason);
  assert.match(block, /errcode='23503',detail=jsonb_build_object\('reasons'/);
  assert.match(block, /delete from public\.lesson_resources where segment_id=p_id;\n\s*delete from public\.lesson_segments where id=p_id;/, 'its files, then the part, in one transaction');
  assert.doesNotMatch(block, /media_assets|storage\./, 'uploads are left to the existing cleanup');
});

test('migration: every foreign key to lesson_segments in the migrations is handled by the block', () => {
  const dir = 'supabase/migrations', all = fs.readdirSync(dir).filter(f => f.endsWith('.sql')).map(f => read(dir + '/' + f)).join('\n');
  const tables = new Set();
  for (const m of all.matchAll(/create table (public\.\w+)\s*\(([\s\S]*?)\n\);/g)) if (/references public\.lesson_segments\b/.test(m[2])) tables.add(m[1]);
  assert.deepEqual([...tables].sort(), ['public.homework_assignments', 'public.lesson_resources', 'public.lesson_segment_progress']);
  assert.doesNotMatch(all.replace(/create table [\s\S]*?\n\);/g, ''), /alter table[^;]*references public\.lesson_segments/i, 'no foreign key added later');
});

// ------------------------------------------------------------------ the route and middleware
class NextResponse {
  constructor(kind, status) { this.kind = kind; this.status = status; this.headers = new Map(); }
  static next() { return new NextResponse('next', 200); } static json(_, o) { return new NextResponse('json', o.status); } static redirect(u) { return new NextResponse('redirect:' + u.pathname, 307); }
}
const middleware = load('middleware.ts', {
  '@/shared/public-website': load('shared/public-website.ts', { zod }), '@/shared/website-routes': load('shared/website-routes.ts'),
  '@clerk/nextjs/server': { clerkMiddleware: () => () => assert.fail('the legacy handler must not run in Firebase staging'), createRouteMatcher: () => () => false },
  '@/shared/auth-config': { isFirebaseStaging: () => true }, 'next/server': { NextResponse },
}).default;
const run = path => middleware({ nextUrl: new URL('https://platform.example' + path), url: 'https://platform.example' + path }, {});

test('middleware: exactly /teacher/settings/courses/<uuid>/lessons/<uuid> passes, with no caching and no referrer; nothing beside or under it', () => {
  const page = editor.lessonEditorPath(COURSE, LESSON);
  for (const path of [page, page.toUpperCase().replace('/TEACHER/SETTINGS/COURSES/', '/teacher/settings/courses/').replace('/LESSONS/', '/lessons/')]) {
    const r = run(path);
    assert.equal(r.kind, 'next', path);
    assert.equal(r.headers.get('Referrer-Policy'), 'no-referrer'); assert.equal(r.headers.get('Cache-Control'), 'private, no-store');
  }
  assert.ok(editor.lessonEditorPattern.test(page));
  for (const path of [page + '/', page + '/x', page + '/edit', `/teacher/settings/courses/${COURSE}/lessons`, `/teacher/settings/courses/${COURSE}/lessons/`, `/teacher/settings/courses/${COURSE}/lessons/not-a-uuid`,
    `/teacher/settings/courses/${COURSE}/lesson/${LESSON}`, `/teacher/settings/courses/${COURSE}/parts/${LESSON}`, `/teacher/settings/courses/${COURSE}//lessons/${LESSON}`, `/teacher/settings/courses/not-a-uuid/lessons/${LESSON}`,
    `/teacher/courses/${COURSE}/lessons/${LESSON}`]) {
    assert.equal(run(path).kind, 'redirect:/unavailable', path + ' is not reachable');
    assert.equal(editor.lessonEditorPattern.test(path), false, path);
  }
  const api = editor.lessonEditorApi(COURSE, LESSON);
  assert.equal(run(api).kind, 'next', 'the editor read and write');
  for (const path of [api + '/', api + '/x', `/api/teacher/courses/${COURSE}/lessons`, `/api/teacher/courses/${COURSE}/lessons/not-a-uuid`]) assert.equal(run(path).status, 503, path);
  assert.equal(run(`/teacher/settings/courses/${COURSE}`).kind, 'next', 'the Course page is unchanged');
});

test('route: the page and the API exist where the paths say, the page asks staffContext and gives the unavailable page (404) to anyone else', () => {
  const page = read('app/(dashboard)/(routes)/teacher/settings/courses/[courseId]/lessons/[lessonId]/page.tsx');
  assert.match(page, /await staffContext\(\);/);
  assert.match(page, /readLessonEditor\(courseId, lessonId\)/);
  assert.match(page, /if \(read && \[401, 403, 404\]\.includes\(read\.status\)\) notFound\(\);/);
  assert.equal(read('app/api/teacher/courses/[courseId]/lessons/[lessonId]/route.ts').trim(), "export { timedLessonEditorGET as GET, timedLessonEditorPOST as POST } from '@/server/http/timed';");
  const http = read('server/http/lesson-editor.ts');
  assert.match(http, /validFirebaseOrigin\(request\)/); assert.match(http, /isFirebaseStaging\(\)/); assert.match(http, /editorEdit\(body, params\.data\.lessonId\)/);
  assert.doesNotMatch(read('app/(dashboard)/_components/teacher-editor.tsx'), /lesson-editor/, 'the old placeholder is neither built on nor deleted');
});

// ------------------------------------------------------------------ what the editor sends
test('requests: the editor sends only the listed learningEdit actions, and Publish / Unpublish lesson through the Content route', () => {
  assert.deepEqual(plain(editor.EDITOR_ACTIONS), ['edit_lesson', 'set_lesson_cover', 'create_segment', 'edit_segment', 'reorder_segments', 'attach_resource', 'remove_resource', 'delete_segment']);
  const screen = read('frontend/features/teacher-course/lesson-editor.tsx');
  assert.ok([...screen.matchAll(/action(?:: |, )'(\w+)'/g)].every(m => ['publish_lesson', 'unpublish_lesson'].includes(m[1])), 'no learningEdit action string is written by hand in the screen');
  assert.deepEqual([...new Set([...screen.matchAll(/'(publish_lesson|unpublish_lesson)'/g)].map(m => m[1]))].sort(), ['publish_lesson', 'unpublish_lesson']);
  assert.match(screen, /post\(`\/api\/teacher\/courses\/\$\{courseId\}\/content`, \{ action, id: lesson\.id, updatedAt: lesson\.updatedAt \}/, 'publishing goes through the Content route');
  assert.doesNotMatch(screen, /\/api\/learning\/\$\{courseId\}\/edit|\/edit`/, 'never the old learning edit route');
  assert.match(screen, /uploadLessonFile\(courseId, file\)/, 'uploads through the existing direct upload');
  const p = part(1, 0), l = lessonRow();
  const sent = [editor.lessonTextEdit(l, ' Ohm ', 'x'), editor.coverEdit(l, uuid(9)), editor.coverEdit(l, null), editor.createPartEdit(LESSON, ' New '), editor.partEdit(p, { status: 'published' }),
    editor.partEdit(p, { videoUrl: 'https://youtu.be/abcdefghijk', videoAssetId: null }), editor.partEdit(p, { videoAssetId: uuid(8), videoUrl: null }),
    editor.reorderPartsEdit(LESSON, [p, part(2, 4)], 0, 1), editor.attachEdit(p, 'Notes.pdf', uuid(7)), editor.removeFileEdit(p, uuid(6)), editor.deletePartEdit(p)];
  for (const edit of sent) {
    assert.ok(editor.isEditorAction(edit.action), edit.action);
    assert.equal((edit.action === 'delete_segment' ? editor.deleteSegment : contracts.learningEdit).safeParse(edit).success, true, edit.action + ' passes the contract');
    assert.ok(editor.editorEdit(edit, LESSON), edit.action + ' passes the route');
  }
  assert.deepEqual([...new Set(sent.map(e => e.action))].sort(), [...editor.EDITOR_ACTIONS].sort(), 'every action has its builder');
});

test('requests: the route takes only those actions, aimed at this lesson', () => {
  const p = part(1, 0), l = lessonRow(), OTHER = uuid(77);
  for (const action of ['create_module', 'edit_module', 'reorder_modules', 'edit_module_details', 'create_lesson', 'reorder_lessons', 'edit_block'])
    assert.equal(editor.editorEdit({ action, id: null, parentId: null, updatedAt: null, data: { title: 'x' } }, LESSON), null, action + ' is refused');
  assert.equal(editor.editorEdit({ action: 'publish_lesson', id: LESSON, updatedAt: stamp(1) }, LESSON), null, 'publishing is not this route');
  assert.equal(editor.editorEdit(editor.lessonTextEdit(l, 'x', ''), OTHER), null, 'another lesson');
  assert.equal(editor.editorEdit(editor.createPartEdit(OTHER, 'x'), LESSON), null, 'a part for another lesson');
  assert.equal(editor.editorEdit({ ...editor.deletePartEdit(p), id: LESSON }, LESSON), null, 'the lesson is not a part');
  assert.equal(editor.editorEdit({ ...editor.deletePartEdit(p), parentId: OTHER }, LESSON), null);
  assert.equal(editor.editorEdit({ ...editor.deletePartEdit(p), data: { title: 'x' } }, LESSON), null, 'no options on delete_segment (the database refuses them too)');
  assert.equal(editor.editorEdit({ ...editor.deletePartEdit(p), updatedAt: null }, LESSON), null, 'a delete carries the version read');
  assert.equal(contracts.learningEdit.safeParse(editor.deletePartEdit(p)).success, false, 'the pinned learningEdit contract is unchanged: the old learning edit route cannot delete a part');
  assert.equal(editor.editorEdit({ ...editor.deletePartEdit(p), user_id: uuid(5) }, LESSON), null, 'strict: no extra field');
  assert.equal(editor.editorEdit('nonsense', LESSON), null);
});

test('requests: payloads carry the versions read; edit_segment keeps every field it is not changing; reorders send the whole order', () => {
  const p = part(1, 3, { title: 'Volts', description: 'Notes', videoUrl: 'https://youtu.be/abcdefghijk', thumbnailAssetId: uuid(4) });
  assert.deepEqual(plain(editor.partEdit(p, { status: 'published' })), { action: 'edit_segment', id: p.id, parentId: null, updatedAt: p.updatedAt,
    data: { title: 'Volts', description: 'Notes', status: 'published', video_url: 'https://youtu.be/abcdefghijk', video_asset_id: null, thumbnail_asset_id: uuid(4) } });
  assert.equal(editor.partEdit(p, { videoUrl: null, videoAssetId: null }).data.video_url, '', 'removing a video sends an empty link');
  assert.deepEqual(plain(editor.lessonTextEdit(lessonRow({ status: 'published' }), ' Ohm ', 'd').data), { title: 'Ohm', description: 'd', status: 'published' }, 'edit_lesson sends back the status read');
  const rows = [part(3, 9), part(1, 0), part(2, 4)];
  assert.deepEqual(plain(editor.reorderPartsEdit(LESSON, rows, 0, 2).data.items.map(i => i.id)), [uuid(102), uuid(103), uuid(101)], 'ordered by position, gaps ignored');
  assert.deepEqual(plain(editor.reorderPartsEdit(LESSON, rows, 2, 1).data.items), [{ id: uuid(101), updated_at: stamp(1) }, { id: uuid(103), updated_at: stamp(3) }, { id: uuid(102), updated_at: stamp(2) }]);
  for (const [from, to] of [[0, 0], [0, 3], [-1, 0], [2, 3]]) assert.equal(editor.reorderPartsEdit(LESSON, rows, from, to), null, `${from}->${to}`);
  assert.deepEqual(plain(editor.deletePartEdit(p)), { action: 'delete_segment', id: p.id, parentId: null, updatedAt: p.updatedAt, data: {} });
  assert.equal(editor.partIsEmpty(part(1, 0), lessonRow()), true);
  assert.equal(editor.partIsEmpty(part(1, 0), lessonRow({ contentItems: 1 })), false, 'a content item in the lesson counts, as the database rule does');
});

// ------------------------------------------------------------------ video links and files
test('video links: YouTube and Vimeo pass; every other link is refused with its reason, in both languages', () => {
  for (const ok of ['https://www.youtube.com/watch?v=abcdefghijk', 'https://youtu.be/abcdefghijk', 'https://m.youtube.com/watch?v=abcdefghijk', 'https://www.youtube.com/shorts/abcdefghijk',
    'https://vimeo.com/123456', 'https://player.vimeo.com/video/123456', '  https://youtu.be/abcdefghijk  ']) assert.equal(editor.videoLinkProblem(ok), null, ok);
  const cases = { '': 'empty', '   ': 'empty', ['https://youtu.be/' + 'a'.repeat(2048)]: 'too_long', 'youtube.com/watch?v=abcdefghijk': 'not_link', 'not a link': 'not_link', 'ftp://youtu.be/abcdefghijk': 'not_link',
    'javascript:alert(1)': 'not_link', 'http://youtu.be/abcdefghijk': 'not_https', 'https://example.com/video': 'unsupported', 'https://example.com/clip.mp4': 'unsupported',
    'https://www.youtube.com/watch?v=a': 'unsupported', 'https://user:pass@youtu.be/abcdefghijk': 'unsupported', 'https://vimeo.com/channels/x': 'unsupported' };
  for (const [value, problem] of Object.entries(cases)) assert.equal(editor.videoLinkProblem(value), problem, value);
  const screen = read('frontend/features/teacher-course/lesson-editor.tsx');
  for (const problem of ['empty', 'too_long', 'not_link', 'not_https', 'unsupported']) {
    const key = 'tc.editor.link.' + problem;
    assert.ok(messages.en[key] && messages.ar[key], key);
    assert.match(screen, new RegExp(`${problem}: '${key.replace(/\./g, '\\.')}'`), 'the screen shows the reason for ' + problem);
  }
  assert.match(messages.en['tc.editor.link.unsupported'], /YouTube and Vimeo/);
  for (const ok of ['https://youtu.be/abcdefghijk', 'https://vimeo.com/123456']) assert.equal(contracts.lessonVideo.safeParse(ok).success, true, 'the server contract agrees: ' + ok);
});

test('files: the limits and types are lessonFileFormats\', said in plain words next to the buttons', () => {
  assert.deepEqual(plain(editor.FILE_TYPES), ['application/pdf', 'image/png', 'image/jpeg', 'image/webp']);
  assert.equal(editor.megabytes('video/mp4'), 50); assert.equal(editor.megabytes('application/pdf'), 20); assert.equal(editor.megabytes('image/png'), 5);
  assert.equal(editor.fileProblem({ type: 'video/mp4', size: 50_000_000 }, ['video/mp4']), null);
  assert.equal(editor.fileProblem({ type: 'video/mp4', size: 50_000_001 }, ['video/mp4']), 'size', 'at most 50 MB');
  assert.equal(editor.fileProblem({ type: 'video/mp4', size: 0 }, ['video/mp4']), 'size');
  assert.equal(editor.fileProblem({ type: 'application/pdf', size: 10 }, ['video/mp4']), 'type');
  assert.equal(editor.fileProblem({ type: 'application/zip', size: 10 }, ['application/zip']), 'type', 'never more than the server accepts');
  const screen = read('frontend/features/teacher-course/lesson-editor.tsx');
  assert.match(screen, /tc\.editor\.video_hint" values=\{\{ mb: megabytes\(VIDEO_TYPE\) \}\}/);
  assert.match(screen, /tc\.editor\.files_hint" values=\{\{ pdf: megabytes\('application\/pdf'\), image: megabytes\('image\/png'\) \}\}/);
  assert.match(messages.en['tc.editor.files_hint'], /PDF up to \{pdf\} MB.*\{image\} MB/);
});

// ------------------------------------------------------------------ the read and the read-only states
function fakeClient({ structure, structureError = null, lesson, parts = [], files = [], owner = null, rpcError = null, calls = [] }) {
  const result = (table, filters) => {
    if (table === 'lessons') return { data: lesson ?? null, error: null };
    if (table === 'lesson_segments' && filters.single) return { data: owner, error: null };
    if (table === 'lesson_segments') return { data: parts, error: null };
    if (table === 'lesson_resources') return { data: files, error: null };
    throw new Error('unexpected table ' + table);
  };
  return {
    rpc: async (fn, args) => { calls.push([fn, args]); if (fn === 'course_structure') return structureError ? { data: null, error: structureError } : { data: structure, error: null }; return rpcError ? { data: null, error: rpcError } : { data: args.p_id ?? uuid(999), error: null }; },
    from: table => {
      const filters = {};
      const chain = { select: () => chain, eq: () => chain, in: () => chain, order: () => chain, limit: () => Promise.resolve(result(table, filters)), maybeSingle: () => { filters.single = true; return Promise.resolve(result(table, filters)); } };
      return chain;
    },
  };
}
function service(client, editable = true) {
  return load('server/services/lesson-editor.ts', {
    'server-only': {}, '@/server/integrations/supabase': { getSupabaseServerClient: async () => client }, '@/server/services/teacher-course': { editableTeacherCourse: async () => editable },
    '@/shared/course-content': course, '@/shared/lesson-editor': editor,
  });
}
const structure = (extra = {}) => ({ archived: false, canEdit: true, chapters: [{ id: uuid(3), title: 'C', type: 'Chapter', number: 2, position: 0, updatedAt: stamp(3) }],
  lessons: [{ id: LESSON, chapterId: uuid(3), title: 'Ohm', position: 0, status: 'draft', updatedAt: stamp(50), homework: 0, draftHomework: 0, deleteBlockers: [], contentBlocks: 2, hasCover: false, parts: 1 }], ...extra });
const dbLesson = { id: LESSON, title: 'Ohm', description: null, status: 'draft', updated_at: stamp(50), cover_asset_id: null };
const dbPart = { id: uuid(101), title: 'P', description: null, position: 0, status: 'published', video_url: null, video_asset_id: uuid(8), thumbnail_asset_id: null, updated_at: stamp(1) };

test('read-only states: a course editor edits; course staff with canEdit false and an archived course read; anyone else is unavailable', async () => {
  const ok = await service(fakeClient({ structure: structure(), lesson: dbLesson, parts: [dbPart], files: [{ id: uuid(5), segment_id: uuid(101), name: 'Notes.pdf', media_asset_id: uuid(6) }] })).readLessonEditor(COURSE, LESSON);
  assert.equal(ok.status, 200);
  assert.deepEqual(plain(ok.body), { courseId: COURSE, archived: false, canEdit: true,
    lesson: { id: LESSON, title: 'Ohm', description: '', status: 'draft', updatedAt: stamp(50), coverAssetId: null, label: '2.1', contentItems: 2 },
    parts: [{ id: uuid(101), title: 'P', description: '', position: 0, status: 'published', videoUrl: null, videoAssetId: uuid(8), thumbnailAssetId: null, updatedAt: stamp(1), files: [{ id: uuid(5), name: 'Notes.pdf', assetId: uuid(6) }] }] });
  const staff = await service(fakeClient({ structure: structure({ canEdit: false }), lesson: dbLesson })).readLessonEditor(COURSE, LESSON);
  assert.equal(staff.status, 200); assert.equal(staff.body.canEdit, false); assert.equal(staff.body.archived, false);
  const archived = await service(fakeClient({ structure: structure({ archived: true, canEdit: true }), lesson: dbLesson })).readLessonEditor(COURSE, LESSON);
  assert.equal(archived.body.archived, true); assert.equal(archived.body.canEdit, false, 'never editable when archived, whatever the read says');
  const refused = await service(fakeClient({ structureError: { code: '42501', message: 'Course unavailable' } })).readLessonEditor(COURSE, LESSON);
  assert.equal(refused.status, 403, 'course_structure refuses a student or another school');
  const missing = await service(fakeClient({ structure: structure({ lessons: [] }) })).readLessonEditor(COURSE, LESSON);
  assert.equal(missing.status, 404, 'a lesson of another course, or gone');
  const screen = read('frontend/features/teacher-course/lesson-editor.tsx');
  assert.match(screen, /const canEdit = Boolean\(data\?\.canEdit && !data\.archived\);/);
  assert.match(screen, /data\.archived && <p data-editor-readonly="archived"[^>]*><Icon name="info" \/><L id="tc\.content\.archived" \/><\/p>/);
  assert.match(screen, /!data\.archived && !data\.canEdit && <p data-editor-readonly="staff"[^>]*><Icon name="info" \/><L id="tc\.content\.read_only" \/><\/p>/);
  for (const control of ['data-lesson-save', 'data-cover-pick', 'data-lesson-publish', 'data-add-part', 'data-part-save', 'data-video-use', 'data-video-pick', 'data-file-pick', 'data-part-publish', 'data-part-delete', 'data-file-remove']) assert.match(screen, new RegExp(control), control);
  assert.equal((screen.match(/\{canEdit (&&|\?)/g) || []).length >= 8, true, 'every edit control sits behind canEdit');
});

test('writes: the same course check first, a part of another lesson is a change made elsewhere, and the database words become the screen\'s', async () => {
  const calls = [];
  const svc = service(fakeClient({ structure: structure(), lesson: dbLesson, parts: [dbPart], owner: { lesson_id: LESSON }, calls }));
  const saved = await svc.applyLessonEdit('u', COURSE, LESSON, editor.deletePartEdit(part(1, 0)));
  assert.equal(saved.status, 200); assert.equal(saved.body.editor.lesson.id, LESSON, 'the reply carries a fresh read');
  assert.deepEqual(plain(calls.find(c => c[0] === 'edit_learning_content')[1]), { p_course_id: COURSE, p_action: 'delete_segment', p_id: uuid(101), p_parent_id: null, p_updated_at: stamp(1), p_data: {} });
  assert.equal((await service(fakeClient({ structure: structure() }), false).applyLessonEdit('u', COURSE, LESSON, editor.deletePartEdit(part(1, 0)))).status, 404, 'not an editor of this course');
  assert.deepEqual(plain(await service(fakeClient({ structure: structure(), owner: { lesson_id: uuid(77) } })).applyLessonEdit('u', COURSE, LESSON, editor.deletePartEdit(part(1, 0)))), { status: 409, body: { kind: 'changed' } });
  const reply = service(fakeClient({ structure: structure() })).editorReply;
  assert.deepEqual(plain(reply({ code: '23514', message: 'Add video, notes or a resource first' })), { status: 400, body: { kind: 'needs_content' } });
  assert.deepEqual(plain(reply({ code: '23503', message: 'Content is in use', details: '{"reasons":["student_progress"],"segmentIds":["x"],"homework":0}' })).body.reasons, ['student_progress']);
  assert.deepEqual(plain(reply({ code: 'PT409', details: '{"reasons":["archived"]}' })), { status: 409, body: { kind: 'archived' } });
  assert.deepEqual(plain(reply({ code: 'PT409', message: 'Content changed. Reload.' })), { status: 409, body: { kind: 'changed' } });
  assert.deepEqual(plain(reply({ code: '42501', message: 'Content unavailable' })), { status: 409, body: { kind: 'changed' } }, 'a part gone since the read');
  assert.deepEqual(plain(reply({ code: '42501', message: 'Content editing denied' })), { status: 403, body: { kind: 'denied' } });
  assert.deepEqual(plain(editor.editorFailure(400, { kind: 'needs_content' })), { kind: 'needs_content' });
  assert.deepEqual(plain(editor.editorFailure(409, { kind: 'changed' })), { kind: 'changed' });
  assert.deepEqual(plain(editor.editorFailure(null, null)), { kind: 'unknown' });
  assert.equal(editor.NEEDS_CONTENT, 'Add video, notes or a resource first');
  assert.match(sql, new RegExp(editor.NEEDS_CONTENT), 'the database message the reply looks for is still in the function');
});

// ------------------------------------------------------------------ words
test('words: every string the editor uses exists in English and Arabic, with the same placeholders, and the Arabic is Arabic', () => {
  const files = ['frontend/features/teacher-course/lesson-editor.tsx', 'frontend/features/teacher-course/content-words.ts', 'frontend/features/teacher-course/content-section.tsx'];
  const used = new Set(files.flatMap(f => [...read(f).matchAll(/(?:t\(|id=|words: |: )'?"?((?:tc|th)\.[\w.]+)['"]/g)].map(m => m[1])));
  const keys = [...used, ...Object.keys(messages.en).filter(k => k.startsWith('tc.editor.'))];
  assert.ok(used.has('tc.editor.edit_lesson') && used.has('tc.editor.needs_content') && used.has('tc.editor.reason.student_progress'));
  for (const k of keys) {
    assert.ok(messages.en[k]?.trim(), 'English: ' + k); assert.ok(messages.ar[k]?.trim(), 'Arabic: ' + k);
    const holes = s => (s.match(/\{\w+\}/g) ?? []).sort().join();
    assert.equal(holes(messages.en[k]), holes(messages.ar[k]), k);
    assert.match(messages.ar[k], /[؀-ۿ]/, 'Arabic text is Arabic: ' + k);
  }
  const fill = (text, values) => text.replace(/\{(\w+)\}/g, (_, k) => String(values[k]));
  const words = load('frontend/features/teacher-course/content-words.ts');
  for (const language of ['en', 'ar']) {
    const t = (key, values = {}) => { assert.ok(messages[language][key], key); return fill(messages[language][key], values); };
    const said = words.partRefusalSentences(t, { reasons: ['student_work', 'homework'], homework: 2, contentBlocks: 0, covers: 0, parts: 0 });
    assert.deepEqual(plain(said), [t('tc.editor.reason.student_work'), t('tc.editor.reason.homework', { homework: t('tc.content.count.homework.two', { n: 2 }) }), t('tc.editor.reason.keep')]);
    assert.deepEqual(plain(words.partRefusalSentences(t, { reasons: ['student_progress'], homework: 0, contentBlocks: 0, covers: 0, parts: 0 })), [t('tc.editor.reason.student_progress'), t('tc.editor.reason.keep')]);
    assert.deepEqual(plain(words.partRefusalSentences(t, { reasons: ['in_use'], homework: 0, contentBlocks: 0, covers: 0, parts: 0 })), [t('tc.editor.reason.in_use'), t('tc.editor.reason.keep')]);
  }
});

test('Content section: the lesson title and an "Edit lesson" item in the row menu (and so the phone sheet) open the editor', () => {
  const section = read('frontend/features/teacher-course/content-section.tsx');
  assert.match(section, /<Link href=\{lessonEditorPath\(courseId, lesson\.id\)\} data-lesson-title data-lesson-edit=""/);
  assert.match(section, /\{ key: 'edit', label: t\('tc\.editor\.edit_lesson'\), onSelect: \(\) => router\.push\(lessonEditorPath\(courseId, lesson\.id\)\) \}/);
  assert.match(section, /const lessonActions = [\s\S]*?return \[\n\s*\{ key: 'edit'/, 'first in the lesson\'s menu and sheet');
  assert.equal(messages.en['tc.editor.edit_lesson'], 'Edit lesson');
});

test('the editor belongs to Courses: no Settings sub-navigation around it, and the Courses menu item stays active', () => {
  const shell = read('frontend/features/teacher-settings/shell.tsx');
  assert.match(shell, /if \(lessonEditorPattern\.test\(pathname\)\) return <>\{children\}<\/>;/);
  assert.match(read('shared/teacher-home.ts'), /export const teacherCoursesActive = \(p: string\) => [^\n]*p\.startsWith\('\/teacher\/settings\/courses\/'\)/, 'Courses stays active');
  assert.ok(editor.lessonEditorPath(COURSE, LESSON).startsWith('/teacher/settings/courses/'));
});
