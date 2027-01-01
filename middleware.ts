import { isPhaseOneRoute } from '@/shared/website-routes';
import { NextResponse, type NextRequest } from 'next/server';
import { isFirebaseStaging } from '@/shared/auth-config';

function route(request: NextRequest) {
  const path = request.nextUrl.pathname;
  // Teacher websites, custom domains and the student stage selector are OFF in V1 (owner, 2026-11-16; FIX_LIST A2b-10). Like the retired exam runner below,
  // these answer before any sign-in check, in every mode and for every method. The route files answer the same 404 themselves (a second lock), and
  // scripts/website-off.test.cjs keeps both. The handler modules stay in the repository for when the feature returns.
  if (path === '/t' || path.startsWith('/t/')) return new NextResponse('Not found', { status: 404, headers: { 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex, nofollow', 'Content-Type': 'text/plain; charset=utf-8' } });
  if (path === '/api/teacher/website' || path.startsWith('/api/teacher/website/') || path === '/api/student-academics' || path.startsWith('/api/student-academics/')) return NextResponse.json({ error: 'Not found.' }, { status: 404, headers: { 'Cache-Control': 'no-store' } });
  if (path === '/api/health') return NextResponse.next();
  // The legacy secure exam runner is retired (fix-01-direct-access): every method and path answers 410 Gone, in every mode, before any sign-in check.
  if (path === '/api/secure-exams' || path.startsWith('/api/secure-exams/')) return NextResponse.json({ error: 'This exam route has been retired.' }, { status: 410, headers: { 'Cache-Control': 'no-store' } });
  if (path.startsWith('/api/auth/firebase/')) return NextResponse.next();
  // Firebase is the only sign-in. A build without it serves nothing else: fail closed.
  if (!isFirebaseStaging()) return NextResponse.json({ error: 'Sign-in is not configured.' }, { status: 503, headers: { 'Cache-Control': 'no-store' } });
  // Platform administration: handlers authorize in PostgreSQL; this only lets the paths reach them.
  if (path === '/platform-admin' || path.startsWith('/platform-admin/')) {const response=NextResponse.next();response.headers.set('X-Robots-Tag','noindex, nofollow');response.headers.set('Cache-Control','private, no-store');return response;}
  if (path === '/api/platform-admin/portals' || path === '/api/platform-admin/support-helpers' || /^\/api\/platform-admin\/portals\/[0-9a-f-]{36}(?:\/demo)?$/.test(path) || path === '/api/teacher-invitations/accept' || path === '/api/teacher-invitations/preview') return NextResponse.next();
  // The invitation page: its link carries the secret in the URL fragment (never sent to a server); keep it out of caches, indexes and referrers.
  if (path === '/teacher-invitation') {const response=NextResponse.next();response.headers.set('Referrer-Policy','no-referrer');response.headers.set('Cache-Control','private, no-store');response.headers.set('X-Robots-Tag','noindex, nofollow');return response;}
  // Teacher Settings and Groups & Classes: EXACT pages only, nothing underneath them (scripts/teacher-settings-groups.test.cjs runs this function and keeps the list in step with shared/teacher-settings.ts).
  if (path === '/teacher/settings' || path === '/teacher/settings/account' || path === '/teacher/settings/courses' || path === '/teacher/settings/language' || path === '/teacher/settings/notifications') return NextResponse.next();
  // One course page: exactly /teacher/settings/courses/<uuid>. The names a teacher gave are on it, so it stays out of caches and referrers.
  if (/^\/teacher\/settings\/courses\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(path)) {const response=NextResponse.next();response.headers.set('Referrer-Policy','no-referrer');response.headers.set('Cache-Control','private, no-store');return response;}
  if (path === '/teacher/groups' || path === '/teacher/groups/new' || /^\/teacher\/groups\/[0-9a-f-]{36}(\/attendance\/[0-9a-f-]{36})?$/.test(path)) return NextResponse.next();
  // Students: the list, Invite students and one student page, exact paths only. Names are on these pages, so they are kept out of caches and referrers.
  if (path === '/teacher/students' || path === '/teacher/students/invite' || /^\/teacher\/students\/[0-9a-f-]{36}$/.test(path)) {const response=NextResponse.next();response.headers.set('Referrer-Policy','no-referrer');response.headers.set('Cache-Control','private, no-store');return response;}
  if (path === '/api/personalization') return NextResponse.next();
  // Where the browser sends a file (R2 or Supabase). Exact path only; the handler authorizes in PostgreSQL.
  if (path === '/api/storage/upload-url') return NextResponse.next();
  if (path === '/api/learning-overview') return NextResponse.next();
  // A student's lesson page addressed by the lesson id (a lesson with homework and no part). Exact path only.
  if (/^\/courses\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/lessons\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(path)) return NextResponse.next();
  // One lesson's editor: exactly /teacher/settings/courses/<uuid>/lessons/<uuid>, nothing beside or under it. Its titles, notes and files stay out of caches and referrers.
  if (/^\/teacher\/settings\/courses\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/lessons\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(path)) {const response=NextResponse.next();response.headers.set('Referrer-Policy','no-referrer');response.headers.set('Cache-Control','private, no-store');return response;}
  if (/^\/api\/teacher\/(academics|organizations|space|courses(?:\/[0-9a-f-]{36}(?:\/content)?)?)$/.test(path)) return NextResponse.next();
  // Staff of a teaching space: the list and changes (the database decides who may), and reading or accepting a staff invitation. Exact paths only.
  if (path === '/api/teacher/staff' || path === '/api/staff-invitations/preview' || path === '/api/staff-invitations/accept') return NextResponse.next();
  // A space's plan, limits and use (read only). Exact path only.
  if (path === '/api/teacher/plan') return NextResponse.next();
  // The Helper: the caller's own first-run walkthrough outcome (done, skipped, or cleared to see it again). Exact path only.
  if (path === '/api/teacher/walkthrough') return NextResponse.next();
  // The lesson editor's read and write (one lesson), and its protected videos. Exact paths only.
  if (/^\/api\/teacher\/courses\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/lessons\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(?:\/videos)?$/.test(path)) return NextResponse.next();
  // Teacher Homework: the page read, one homework, save (a new one only at new/save), lifecycle, Delete images, and correcting (the queue,
  // one try read and written, Release N grades), and one homework's students (read only). Exact paths only.
  if (path === '/api/teacher/homework' || /^\/api\/teacher\/homework\/(?:new\/save|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(?:\/(?:save|lifecycle|delete-images|queue|students|release-many|tries\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}))?)$/.test(path)) return NextResponse.next();
  // The Homework page, New homework, one homework's editor, its correcting screen and its students. Titles, names and students' numbers are on them: kept out of caches and referrers.
  if (path === '/teacher/homework' || path === '/teacher/homework/new' || /^\/teacher\/homework\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(?:\/correct|\/students)?$/.test(path)) {const response=NextResponse.next();response.headers.set('Referrer-Policy','no-referrer');response.headers.set('Cache-Control','private, no-store');return response;}
  // Teacher Exams: the page read, one exam, save (a new one only at new/save), lifecycle, a Group's window, pictures, and correcting (the
  // queue, one try, grade/release, Release N) and paper marks (the sheet, the marks). Exact paths only.
  if (path === '/api/teacher/exams' || /^\/api\/teacher\/exams\/(?:new\/save|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(?:\/(?:save|lifecycle|window|upload|queue|work|release-many|sheet|marks|tries\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}))?)$/.test(path)) return NextResponse.next();
  // Reports (read only): the Groups list line, one Group's Report tab, Needs attention, one student, a course's Results. Exact paths only; each is a same-origin GET.
  // Live classes (the EduLabs class): open/start one class, and who opened it (Take attendance). Exact paths only; the handlers answer 404 when
  // the meeting server is not configured. The class page carries a meeting address with a token: kept out of caches and referrers.
  if (path === '/api/live-class/open' || path === '/api/live-class/joined') return NextResponse.next();
  // The class page and its Board (staff only; the Board page asks the database who may see it). Exact paths only.
  if (/^\/class\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(?:\/board)?$/.test(path)) {const response=NextResponse.next();response.headers.set('Referrer-Policy','no-referrer');response.headers.set('Cache-Control','private, no-store');return response;}
  if (path === '/api/teacher/reports/groups' || path === '/api/teacher/reports/attention' || /^\/api\/teacher\/reports\/(?:groups|students|courses)\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(path)) return NextResponse.next();
  // The Exams page, New exam, one exam's editor, its correcting screen and its paper marks. Titles, names and marks are on them: kept out of caches and referrers.
  if (path === '/teacher/exams' || path === '/teacher/exams/new' || /^\/teacher\/exams\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(?:\/(?:correct|marks))?$/.test(path)) {const response=NextResponse.next();response.headers.set('Referrer-Policy','no-referrer');response.headers.set('Cache-Control','private, no-store');return response;}
  // Student Exams: the list, one exam (with one of its tries), saving and handing in, and the photo answer. Exact paths only. The student's pages carry answers and
  // scores, so they are kept out of caches and referrers.
  if (path === '/api/exams' || /^\/api\/exams\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(?:\/(?:work|upload))?$/.test(path)) return NextResponse.next();
  if (path === '/exams' || /^\/exams\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(path)) {const response=NextResponse.next();response.headers.set('Referrer-Policy','no-referrer');response.headers.set('Cache-Control','private, no-store');return response;}
  if (/^\/api\/homework\/(new|[0-9a-f-]{36})\/(list|get|revisions|history|work|upload-intent|finish-upload|cleanup|media)$/.test(path)) return NextResponse.next();
  // A playback pass for one lesson part's protected video. Exact path only.
  if (/^\/api\/learning\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/video-pass$/.test(path)) return NextResponse.next();
  // A lesson with no part was opened (lesson_opened, owner 2026-11-27). Exact path only.
  if (path === '/api/learning/opened') return NextResponse.next();
  if (/^\/api\/learning\/[0-9a-f-]{36}\/(edit|progress|upload|media|cleanup|upload-intent|finish-upload)$/.test(path)) return NextResponse.next();
  if (/^\/api\/learning\/[0-9a-f-]{36}\/(resources|blocks)\/[0-9a-f-]{36}$/.test(path)) return NextResponse.next();
  if (/^\/join\/[A-Za-z0-9_-]{43}$/.test(path)) {const response=NextResponse.next();response.headers.set('Referrer-Policy','no-referrer');response.headers.set('Cache-Control','private, no-store');return response;}
  if (path === '/api/student-administration' || path === '/api/communications' || path === '/api/study-groups' || path === '/api/study-groups/course-run' || path.startsWith('/sign-in') || path.startsWith('/sign-up') || path === '/lms-staging' || isPhaseOneRoute(path)) return NextResponse.next();
  // Password reset: these two pages only. The reset link carries a one-time code in its address, so they stay out of caches, indexes and referrers.
  if (path === '/forgot-password' || path === '/reset-password') {const response=NextResponse.next();response.headers.set('Referrer-Policy','no-referrer');response.headers.set('Cache-Control','private, no-store');response.headers.set('X-Robots-Tag','noindex, nofollow');return response;}
  // Every other /api route and /trpc path is a retired legacy workflow (Prisma and UploadThing are gone): the fixed 503 stays for them.
  if (path.startsWith('/api/') || path.startsWith('/trpc/')) return NextResponse.json({ error: 'This legacy workflow is unavailable in Firebase staging.' }, { status: 503 });
  return NextResponse.redirect(new URL('/unavailable', request.url));
}

/**
 * The ENFORCED Content-Security-Policy for every page and API answer this middleware sees. It is built here, when the request is served, and not
 * in next.config.js, because the live class's server (LIVE_CLASS_URL) is a runtime setting: a policy fixed at build time would block the class.
 * Each source is something the code loads: Next's inline bootstrap and inline styles; Firebase Auth (apis.google.com for the sign-in helper, the
 * auth domain's iframe, the Identity Toolkit and Secure Token APIs); the Supabase project (signed uploads, Storage files); Google account photos
 * (shared/contracts/account.ts providerPhoto); the student home picture; the lesson video embeds (shared/contracts/lessons.ts lessonPlayback and
 * shared/video-embed.ts); an uploaded or linked https MP4/WebM (any https host); the PDF and push workers; and the Jitsi server (external_api.js
 * and its iframe). A new outside origin must be added here or the browser blocks it. 'unsafe-eval' is for `next dev` only (hot reload).
 */
function contentSecurityPolicy() {
  if (typeof process === 'undefined') return null; // only the tests' sandboxes have no process
  const env = process.env;
  const httpsUrl = (value: string | undefined) => { try { const u = new URL(value || ''); return u.protocol === 'https:' && !u.username && !u.password ? u : null; } catch { return null; } };
  const supabase = httpsUrl(env.NEXT_PUBLIC_SUPABASE_URL)?.origin;
  // The same rule as server/services/live-class-provider.ts liveClassConfig: an https host name, no path, port or IP.
  const meeting = env.LIVE_CLASS_PROVIDER === 'jitsi' ? httpsUrl(env.LIVE_CLASS_URL) : null;
  const jitsi = meeting && !meeting.search && !meeting.hash && !meeting.port && ['', '/'].includes(meeting.pathname)
    && /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*\.[a-z]([a-z0-9-]*[a-z0-9])?$/.test(meeting.hostname) ? meeting.origin : null;
  const domain = env.NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN || '';
  const authDomain = /^[a-z0-9.-]+$/i.test(domain) ? 'https://' + domain : null;
  // Signed downloads from R2 while R2 storage is on (docs/ai/R2-STORAGE.md).
  const r2 = env.R2_STORAGE_MODE && env.R2_STORAGE_MODE !== 'off' ? httpsUrl(env.R2_ENDPOINT)?.origin : null;
  // The video platform (docs/ai/VIDEO-PASSES.md): hls.js and Shaka fetch from it, Safari plays from it.
  const video = httpsUrl(env.VIDEO_GATEWAY_URL)?.origin;
  // Where a teacher's video file goes, when the platform takes it straight into its own storage (docs/ai/LESSON-VIDEOS.md).
  const videoUpload = video && httpsUrl(env.VIDEO_UPLOAD_ORIGIN)?.origin;
  const list = (...items: (string | null | undefined | false)[]) => items.filter(Boolean).join(' ');
  return [
    "default-src 'self'",
    'script-src ' + list("'self'", "'unsafe-inline'", env.NODE_ENV === 'development' && "'unsafe-eval'", 'https://apis.google.com', jitsi),
    "style-src 'self' 'unsafe-inline'",
    'img-src ' + list("'self'", 'data:', 'blob:', supabase, r2, 'https://*.googleusercontent.com', 'https://images.unsplash.com'),
    'media-src ' + list("'self'", 'blob:', supabase, 'https:'),
    "font-src 'self' data:",
    'connect-src ' + list("'self'", supabase, r2, video, videoUpload, 'https://identitytoolkit.googleapis.com', 'https://securetoken.googleapis.com', 'https://www.googleapis.com', 'https://apis.google.com', jitsi),
    'frame-src ' + list("'self'", authDomain, 'https://www.youtube-nocookie.com', 'https://www.youtube.com', 'https://player.vimeo.com', 'https://drive.google.com', jitsi),
    "worker-src 'self' blob:",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'self'",
  ].join('; ');
}

type Answer = { headers?: { set?: (name: string, value: string) => void } } | null | undefined;
function withPolicy<T>(response: T, path: string): T {
  // The retired public website paths keep their own policy (app/t/_render.tsx).
  const policy = path === '/t' || path.startsWith('/t/') ? null : contentSecurityPolicy();
  if (policy) (response as Answer)?.headers?.set?.('Content-Security-Policy', policy);
  return response;
}

export default function middleware(request: NextRequest) {
  return withPolicy(route(request), request.nextUrl.pathname);
}

export const config = {
	matcher: ['/t/:path*', '/((?!.+\\.[\\w]+$|_next).*)', '/', '/(api|trpc)(.*)'],
};
