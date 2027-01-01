/**
 * The Helper's step registry: which tour belongs to which teacher page, and each tour's ordered steps. A step names a `data-tour` target in the
 * page; a target that is not on the page (hidden, or not rendered for this teacher or this state) is skipped, never shown floating, and a tour
 * whose steps are all skipped does not start. Every new teacher screen marks its targets and registers its steps here (TEACHER_UI_SPEC.md, "Helper").
 * The words are `helper.step.<target>.title` and `.body` in frontend/locales/en.ts and ar.ts, in teacher words only.
 */
export type TourId = 'first_run' | 'home' | 'groups' | 'group_new' | 'group' | 'attendance' | 'courses' | 'course' | 'lesson_editor' | 'students' | 'student'
  | 'invite' | 'homework' | 'exams' | 'settings_account' | 'settings_language' | 'settings_notifications';
export type TourInteraction = 'phone-menu' | 'desktop-menu';
export type TourStep = {
  target: string;
  titleKey: `helper.step.${string}.title`;
  bodyKey: `helper.step.${string}.body`;
  route?: string;
  interactive?: TourInteraction;
};

/** A target's words are keyed by the target, unless the same target means something else on another page (`target:words`). */
const step = (name: string, extra?: Pick<TourStep, 'route' | 'interactive'>): TourStep => {
  const [target, words = target] = name.split(':');
  return { target, titleKey: `helper.step.${words}.title`, bodyKey: `helper.step.${words}.body`, ...extra };
};
const steps = (...names: string[]) => names.map(name => step(name));

export const tours: Record<TourId, readonly TourStep[]> = {
  // Runs once, by itself, on Home: opens each tab before showing it off, plus a hands-on profile-menu step tailored to phone and desktop.
  first_run: [
    step('nav-home-phone', { route: '/home', interactive: 'phone-menu' }),
    step('nav-home-desktop', { route: '/home' }),
    step('nav-groups', { route: '/teacher/groups' }),
    step('nav-students', { route: '/teacher/students' }),
    step('nav-classwork', { route: '/teacher/homework' }),
    step('nav-courses', { route: '/teacher/courses' }),
    step('nav-account-desktop', { route: '/home', interactive: 'desktop-menu' }),
  ],
  home: steps('next-session', 'take-attendance', 'unsaved-attendance', 'home-coming'),
  groups: steps('create-group', 'group-filters', 'group-list'),
  group_new: steps('group-name', 'group-place', 'weekly-times', 'group-course', 'save-group'),
  group: steps('add-session', 'group-tabs', 'group-sessions', 'group-report-tab', 'edit-group'),
  attendance: steps('status-bar', 'mark-all', 'student-search', 'student-rows:attendance-rows', 'save-actions'),
  courses: steps('create-course', 'course-cards'),
  course: steps('course-results-switch', 'course-status', 'content-add-chapter', 'content-rows', 'course-settings'),
  lesson_editor: steps('lesson-details', 'lesson-parts', 'add-part'),
  students: steps('invite-students', 'join-requests', 'needs-attention-filter', 'student-filters', 'student-rows:students-list'),
  student: steps('student-access', 'student-groups', 'student-attendance', 'student-marks'),
  invite: steps('invite-panel', 'create-link'),
  homework: steps('new-homework', 'homework-to-correct', 'homework-list'),
  exams: steps('new-exam', 'exams-to-correct', 'exams-list'),
  settings_account: steps('settings-sections', 'space-name', 'walkthrough-again'),
  settings_language: steps('settings-sections', 'settings-language', 'settings-appearance', 'settings-look'),
  settings_notifications: steps('settings-sections', 'settings-notifications'),
};

const id = '[^/]+';
/** Teacher page address → its tour. Pages that are not listed have no tour, so they show no "?". */
const pages: readonly [RegExp, TourId][] = [
  [/^\/home$/, 'home'],
  [/^\/teacher\/groups$/, 'groups'],
  [/^\/teacher\/groups\/new$/, 'group_new'],
  [new RegExp(`^/teacher/groups/${id}/attendance/${id}$`), 'attendance'],
  [new RegExp(`^/teacher/groups/${id}$`), 'group'],
  [/^\/teacher\/courses$/, 'courses'],
  [new RegExp(`^/teacher/settings/courses/${id}/lessons/${id}$`), 'lesson_editor'],
  [new RegExp(`^/teacher/settings/courses/${id}$`), 'course'],
  [/^\/teacher\/students$/, 'students'],
  [/^\/teacher\/students\/invite$/, 'invite'],
  [new RegExp(`^/teacher/students/${id}$`), 'student'],
  [/^\/teacher\/homework$/, 'homework'],
  [/^\/teacher\/exams$/, 'exams'],
  [/^\/teacher\/settings(\/account)?$/, 'settings_account'],
  [/^\/teacher\/settings\/language$/, 'settings_language'],
  [/^\/teacher\/settings\/notifications$/, 'settings_notifications'],
];

export function tourFor(pathname: string): TourId | null {
  const path = pathname.length > 1 ? pathname.replace(/\/+$/, '') : pathname;
  for (const [pattern, tour] of pages) if (pattern.test(path)) return tour;
  return null;
}

/** This browser tab already finished, skipped or failed to save the first-run walkthrough: it is not offered again here (sessionStorage). */
export const FIRST_RUN_TAB_KEY = 'edulabs.helper.first_run';
