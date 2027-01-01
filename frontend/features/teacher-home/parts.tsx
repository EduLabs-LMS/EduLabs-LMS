'use client';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useTransition } from 'react';
import { AlertCircle, Loader2 } from 'lucide-react';
import { L } from '@/frontend/components/language-provider';
import { Icon } from '@/frontend/components/design/icon';
import { Button, buttonClass } from '@/frontend/components/design/button';
import { StatusPill, type Tone } from '@/frontend/components/design/status-pill';
import type { CourseStatus } from '@/shared/teacher-home';
import { coursePagePath } from '@/shared/teacher-course-page';

const COVER_TONES = ['lime', 'cyan', 'amber'] as const;

function CourseCoverArt({ index }: { index: number }) {
  const kind = index % 3;
  if (kind === 0) {
    return <svg viewBox="0 0 180 100" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className="d-course-art">
      <path d="M36 78 L142 78 L142 32 Z" />
      <rect x="86" y="42" width="22" height="14" rx="2" transform="rotate(-23 86 42)" fill="currentColor" fillOpacity="0.22" />
      <path d="M98 54 L98 73 M93 68 L98 74 L103 68" />
    </svg>;
  }
  if (kind === 1) {
    return <svg viewBox="0 0 180 100" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className="d-course-art">
      <rect x="46" y="28" width="88" height="46" rx="10" />
      <circle cx="112" cy="28" r="9" fill="var(--cv-bg)" />
      <path d="M108 24 L116 32 M116 24 L108 32" />
      <rect x="39" y="44" width="14" height="14" rx="3" fill="var(--cv-bg)" />
      <path d="M84 66 L84 82 M92 70 L92 78 M100 66 L100 82" />
    </svg>;
  }
  return <svg viewBox="0 0 180 100" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className="d-course-art">
    <path d="M56 22 L124 22" />
    <path d="M90 22 L114 68" />
    <circle cx="118" cy="74" r="9" fill="currentColor" fillOpacity="0.16" />
    <path d="M90 22 L90 76" strokeDasharray="3 4" opacity="0.55" />
    <path d="M72 72 Q94 84 114 75" strokeDasharray="3 4" opacity="0.55" />
  </svg>;
}

/** Re-runs the server reads for the whole page. */
export function useRetry() {
  const router = useRouter();
  const [pending, start] = useTransition();
  return { pending, retry: () => start(() => router.refresh()) };
}

/** A failed or unknown read is reported as such, never as an empty or "all clear" result. */
export function SectionError({ status, onRetry, pending }: { status: number | null; onRetry: () => void; pending: boolean }) {
  return <div role="alert" data-state="error" className="d-alert">
    <p className="d-alert-text"><AlertCircle aria-hidden className="d-alert-icon" /><span>
      {status === 401 ? <L id="th.state.error_401" /> : status === 403 ? <L id="th.state.error_403" /> : <L id="th.state.error" />}
    </span></p>
    {status === 401
      ? <Link href="/sign-in" className={buttonClass('secondary')}><L id="th.state.signin" /></Link>
      : status === 403 ? null
      : <Button type="button" onClick={onRetry} disabled={pending}>{pending && <Loader2 aria-hidden className="h-4 w-4 animate-spin" />}<L id="th.state.retry" /></Button>}
  </div>;
}

export function Empty({ id, children }: { id: 'th.next.empty' | 'th.first.next' | 'th.updates.empty' | 'th.coming.empty' | 'th.courses.empty'; children?: React.ReactNode }) {
  return <div data-state="empty" className="d-stack"><p className="d-body"><L id={id} /></p>{children}</div>;
}

const tone: Record<CourseStatus, Tone> = { draft: 'warning', published: 'success', archived: 'neutral' };
export function StatusBadge({ status }: { status: CourseStatus }) {
  return <StatusPill tone={tone[status]} data-status={status}><L id={`th.courses.${status}`} /></StatusPill>;
}

export const sessionTime: Intl.DateTimeFormatOptions = { timeZone: 'Africa/Cairo', weekday: 'long', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' };

/** The teacher's courses: illustrated M3E cards on desktop, grouped thumbnail rows on phone. */
export function CourseCards({ items }: { items: { id: string; title: string; status: CourseStatus }[] }) {
  return <ul className="d-courses-grid" data-tour="course-cards">{items.map((c, i) => <li key={c.id} className="d-course-item">
    <Link href={coursePagePath(c.id)} data-course={c.id} className="d-course-card d-focus">
      <span className="d-course-cover" data-cover-tone={COVER_TONES[i % 3]} aria-hidden="true">
        <CourseCoverArt index={i} />
      </span>
      <span className="d-course-body">
        <span className="d-course-top">
          <span className="d-label d-wrap"><bdi dir="auto">{c.title}</bdi></span>
          <StatusBadge status={c.status} />
        </span>
      </span>
      <Icon name="chevron" size={18} className="d-chevron d-course-chev" />
    </Link>
  </li>)}</ul>;
}
