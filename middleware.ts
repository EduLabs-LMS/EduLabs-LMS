import { isPhaseOneRoute } from '@/shared/website-routes';
import { clerkMiddleware, createRouteMatcher } from '@clerk/nextjs/server';
import { NextResponse, type NextRequest, type NextFetchEvent } from 'next/server';
import { isFirebaseStaging } from '@/shared/auth-config';

const isPublicRoute = createRouteMatcher([
	'/sign-in(.*)',
	'/sign-up(.*)',
	'/test-page',
]);

const legacyMiddleware = clerkMiddleware(async (auth, request) => {
	if (!isPublicRoute(request)) await auth.protect();
});

export default function middleware(request: NextRequest, event: NextFetchEvent) {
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
  if (!isFirebaseStaging()) {
    if (path === '/lms-staging') return NextResponse.redirect(new URL('/sign-in', request.url));
    return legacyMiddleware(request, event);
  }
  // Platform administration: handlers authorize in PostgreSQL; this only lets the paths reach them.
  if (path === '/platform-admin' || path.startsWith('/platform-admin/')) {const response=NextResponse.next();response.headers.set('X-Robots-Tag','noindex, nofollow');response.headers.set('Cache-Control','private, no-store');return response;}
  if (path === '/api/platform-admin/portals' || /^\/api\/platform-admin\/portals\/[0-9a-f-]{36}(?:\/demo)?$/.test(path) || path === '/api/teacher-invitations/accept' || path === '/api/teacher-invitations/preview') return NextResponse.next();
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
  // The Helper: the caller's own first-run walkthrough outcome (done, skipped, or cleared to see it again). Exact path only.
  if (path === '/api/teacher/walkthrough') return NextResponse.next();
  // The lesson editor's read and write (one lesson). Exact path only.
  if (/^\/api\/teacher\/courses\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/lessons\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(path)) return NextResponse.next();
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

export const config = {
	matcher: ['/t/:path*', '/((?!.+\\.[\\w]+$|_next).*)', '/', '/(api|trpc)(.*)'],
};
