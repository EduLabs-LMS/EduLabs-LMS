/**
 * Tracks the last teacher screen visited before opening a Student detail page (`/teacher/students/<id>`),
 * so the Back link returns the teacher to wherever they actually came from (e.g. a Group's Students tab,
 * the Students list, Home, or Classwork) without adding query parameters or relying on Referer headers.
 */
const KEY = 'edulabs.student.return';
const STUDENT_DETAIL = /^\/teacher\/students\/[0-9a-f-]{36}$/i;

export type StudentReturn = {
  href: string;
  /** Optional specific label (e.g. the Group name). When omitted, the screen picks a localized label from `href`. */
  label?: string;
};

export function isStudentDetailPath(pathname: string): boolean {
  return STUDENT_DETAIL.test(pathname);
}

/** Remember a specific return destination (e.g. a Group's Students tab with the Group's name). */
export function rememberStudentReturn(target: StudentReturn): void {
  if (!target.href.startsWith('/') || isStudentDetailPath(target.href.split('?')[0])) return;
  try {
    sessionStorage.setItem(KEY, JSON.stringify(target));
  } catch { /* private mode */ }
}

/** Called automatically by the teacher frame whenever a non-student-detail teacher page is shown. */
export function noteTeacherLocation(pathname: string, search = ''): void {
  if (!pathname.startsWith('/') || isStudentDetailPath(pathname)) return;
  const params = new URLSearchParams(search);
  // Keep meaningful navigation params (e.g. tab/course) while dropping local preview-only flags.
  for (const key of ['lang', 'theme', 'design', 'firstRun']) params.delete(key);
  const cleanSearch = params.toString();
  const href = cleanSearch ? `${pathname}?${cleanSearch}` : pathname;
  rememberStudentReturn({ href });
}

export function readStudentReturn(): StudentReturn | null {
  try {
    const raw = sessionStorage.getItem(KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<StudentReturn>;
    if (!parsed || typeof parsed.href !== 'string' || !parsed.href.startsWith('/')) return null;
    if (isStudentDetailPath(parsed.href.split('?')[0])) return null;
    return { href: parsed.href, label: typeof parsed.label === 'string' && parsed.label.trim() ? parsed.label.trim() : undefined };
  } catch {
    return null;
  }
}
