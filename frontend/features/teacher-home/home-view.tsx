'use client';
import Link from 'next/link';
import { useState } from 'react';
import { Countdown } from '@/frontend/components/design/countdown';
import { Button, Card, CardHead, DateTile, Icon, IconBadge, ListRow, PageHeader, StatusPill, buttonClass } from '@/frontend/components/design';
import { L, LocalDate, useLanguage } from '@/frontend/components/language-provider';
import { useApplicationAuth, useWebsiteNavigation } from '@/frontend/components/providers/application-auth-provider';
import { eventLabels } from '@/shared/contracts/communications';
import { cairoHour, greetingKey, sessionsTodayKey, type HomeUnsaved, type TeacherHomeLoad } from '@/shared/teacher-home';
import { attendanceHref } from '@/shared/teacher-attendance';
import { classHref, liveClassOpenAt } from '@/shared/live-class';
import { useLiveClassOn } from '@/frontend/features/live-class/use-live-class';
import { useServerNow } from './use-server-now';
import { CreateCourse } from './create-course';
import { SectionError, sessionTime, useRetry } from './parts';
import { FirstRunWalkthrough } from '@/frontend/features/teacher-helper/helper';

type HomeData = TeacherHomeLoad;
type Retry = ReturnType<typeof useRetry>;

const zone = { timeZone: 'Africa/Cairo' } as const;
const clock: Intl.DateTimeFormatOptions = { ...zone, hour: 'numeric', minute: '2-digit' };
const shortDay: Intl.DateTimeFormatOptions = { ...zone, day: 'numeric', month: 'long' };
const updateStamp: Intl.DateTimeFormatOptions = { ...zone, day: 'numeric', month: 'short' };

/** Nothing to show: said plainly, once. */
function Quiet({ id }: { id: 'th.next.empty' | 'th.first.next' | 'th.updates.empty' | 'th.coming.empty' }) {
  return <p data-state="empty" className="d-body pb-3"><L id={id} /></p>;
}

function Greeting({ now }: { now: string }) {
  const { user } = useApplicationAuth();
  const navigation = useWebsiteNavigation();
  const name = (user?.firstName || user?.fullName || navigation?.viewer.displayName || '').trim();
  const key = greetingKey(cairoHour(Date.parse(now)));
  return name ? <L id={`th.greet.${key}`} values={{ name }} /> : <L id={`th.greet.${key}_plain`} />;
}

function HomeMeta({ now, today }: { now: string; today: number | null }) {
  const { number } = useLanguage();
  return <>
    <LocalDate value={now} options={{ ...zone, weekday: 'long', day: 'numeric', month: 'long' }} />
    {today !== null && <span data-sessions-today> · <L id={sessionsTodayKey(today)} values={{ count: number(today) }} /></span>}
  </>;
}

/** Linear M3 Expressive attendance progress bar with end dot, matching reference/home/*.png. */
function AttendanceProgress({ marked, total }: { marked: number; total: number }) {
  const { t, number } = useLanguage();
  const pct = total > 0 ? Math.min(100, Math.round((marked / total) * 100)) : 0;
  return <span className="d-hero-progress" data-progress-ring>
    <span className="d-bar" role="img" aria-label={t('th.next.ring', { marked: number(marked), total: number(total) })}>
      <i style={{ width: `${pct}%` }} />
    </span>
    <span><L id="th.next.marked_of" values={{ marked: number(marked), total: number(total) }} /></span>
  </span>;
}

/** The one heavy thing on the screen: the class happening now, or the next one. */
function NextSession({ data, facts, retry, now: clockMs, emptyId = 'th.next.empty' }: { data: HomeData['sessions']; facts: HomeData['nextFacts']; retry: Retry; now: number; emptyId?: 'th.next.empty' | 'th.first.next' }) {
  const { number } = useLanguage();
  const next = data.state === 'ready' ? data.data.next : null;
  const liveOn = useLiveClassOn();
  if (data.state === 'unavailable') return null;
  if (!next) return <Card list aria-labelledby="th-next" data-section="th-next">
    <CardHead id="th-next" title={<L id="th.next.title" />} />
    {data.state === 'error' ? <div className="pb-3"><SectionError status={data.status} onRetry={retry.retry} pending={retry.pending} /></div> : <Quiet id={emptyId} />}
  </Card>;
  const now = next.happening;
  // The live class's attendance was finished: say so and offer to edit it, instead of asking for it again. A draft (even with marks) still says Take attendance and continues.
  const taken = now && next.attendance === 'finalized';
  const progress = now && facts?.kind === 'marked' && facts.total > 0 ? facts : null;
  const students = facts?.kind === 'members' ? facts.students : null;
  const more = facts?.kind === 'members' && facts.more;
  // The EduLabs class, from 15 minutes before its start: Start class comes first (it joins when an assistant already started it).
  const live = liveOn && Boolean(next.liveClass) && liveClassOpenAt({ starts_at: next.startsAt, ends_at: next.endsAt }, clockMs);
  return <section aria-labelledby="th-next" data-section="th-next"><div data-tour="next-session" data-next-session={next.id} data-happening-now={now ? 'true' : undefined} className="d-hero">
    <div className="d-hero-main">
      <div className="d-hero-text">
        <h2 id="th-next" className="d-hero-heading">
          <span className="d-hero-eyebrow">{now && <i aria-hidden className="d-hero-live-dot" />}<L id={now ? 'th.next.now' : 'th.next.title'} /></span>
        </h2>
        <p className="d-hero-title"><bdi dir="auto">{next.groupName}</bdi></p>
        <p className="d-hero-sub">
          {now ? <><LocalDate value={next.startsAt} options={clock} /> – <LocalDate value={next.endsAt} options={clock} /></> : <LocalDate value={next.startsAt} options={sessionTime} />}
          {next.title && <> · <bdi dir="auto">{next.title}</bdi></>}
          {next.mode === 'center' && next.location && <> · <bdi dir="auto">{next.location}</bdi></>}
        </p>
        {progress && <AttendanceProgress marked={progress.marked} total={progress.total} />}
        {!progress && students !== null && <p data-next-students className="d-hero-sub">
          <L id={more ? 'th.next.students_more' : students === 1 ? 'th.next.student_one' : 'th.next.students'} values={{ count: number(students) }} />
        </p>}
        {!now && <Countdown as="p" startsAt={next.startsAt} now={clockMs} />}
        {data.state === 'ready' && data.data.partial && <p className="d-meta"><L id="th.next.partial" /></p>}
      </div>
    </div>
    <div className="d-hero-actions">
      {/* During a live class, taking attendance is the main thing to do: it is first, on every width, and opening the Group is the quiet second button. */}
      {live && <Link href={classHref(next.id, true)} data-live-class-start className={buttonClass('primary', { size: 'lg' })}><Icon name="video" size={18} /><span><L id="lc.start" /></span></Link>}
      {now && !taken && <Link href={attendanceHref(next.groupId, next.id)} data-tour="take-attendance" data-take-attendance className={buttonClass(live ? 'secondary' : 'primary', { size: 'lg' })}><Icon name="check" size={18} /><span><L id="th.next.attendance" /></span></Link>}
      {taken && <p data-attendance-taken className="d-hero-taken"><Icon name="check" size={18} /><L id="th.next.taken" /></p>}
      {taken && <Link href={attendanceHref(next.groupId, next.id)} data-edit-attendance className={buttonClass('primary', { size: 'lg' })}><L id="ta.edit" /></Link>}
      <Link href={`/teacher/groups/${next.groupId}`} data-open-group className={`${buttonClass(now || live ? 'secondary' : 'primary', { size: 'lg' })}${now && !taken ? ' d-hero-open-desktop' : ''}`}><L id="th.next.open" /></Link>
    </div>
  </div></section>;
}

/** A finished session still waiting for attendance (clickable row with green trailing link). */
function UnsavedRow({ s }: { s: HomeUnsaved }) {
  const { t } = useLanguage();
  return <li className="d-row" data-unsaved-session={s.id}>
    <Link href={attendanceHref(s.groupId, s.id)} data-unsaved-finish aria-label={t('th.coming.take_for', { group: s.groupName })} className="d-row-link">
      <IconBadge name="warning" tone="warning" />
      <span className="d-row-body">
        <span className="d-label"><L id="th.attention.unsaved_title" /></span>
        <span className="d-meta"><bdi dir="auto">{s.groupName}</bdi> · <LocalDate value={s.startsAt} options={shortDay} /></span>
      </span>
      <span className="d-row-action-link"><L id="th.attention.finish" /></span>
    </Link>
  </li>;
}

/**
 * Needs you: unified grouped list matching reference/home/*.png:
 * unsaved attendance, pending join requests, and homework answers waiting to be corrected.
 */
function NeedsAttention({ unsaved, waiting, homework, retry }: { unsaved: HomeData['unsaved']; waiting: HomeData['waiting']; homework: HomeData['homework']; retry: Retry }) {
  const { t, number } = useLanguage();
  const rows = unsaved.state === 'ready' ? unsaved.data : [];
  const asking = waiting.state === 'ready' ? waiting.data.count : 0;
  const hwItems = homework.state === 'ready' ? homework.data.items : [];
  const hwMore = homework.state === 'ready' ? homework.data.more : 0;
  const failed = unsaved.state === 'error' ? unsaved.status : waiting.state === 'error' ? waiting.status : homework.state === 'error' ? homework.status : undefined;
  const total = rows.length + (asking > 0 ? 1 : 0) + hwItems.length;
  if (!total && failed === undefined) return null;
  return <Card list aria-labelledby="th-attention" data-section="th-attention">
    <CardHead id="th-attention" title={<L id="th.attention.title" />}
      action={hwMore > 0 ? <Link href="/teacher/homework" data-homework-all className={buttonClass('tertiary')}><L id="th.homework.all" /></Link> : undefined} />
    {failed !== undefined && <div className="pb-3"><SectionError status={failed} onRetry={retry.retry} pending={retry.pending} /></div>}
    {total > 0 && <ul className="d-list" data-tour="unsaved-attendance" data-unsaved-list>
      {rows.map(u => <UnsavedRow key={u.id} s={u} />)}
      {asking > 0 && <li className="d-row" data-waiting-requests>
        <Link href="/teacher/students" data-waiting-review className="d-row-link">
          <IconBadge name="students" tone="info" />
          <span className="d-row-body">
            <span className="d-label"><L id={asking === 1 ? 'th.attention.asked_one' : 'th.attention.asked_many'} values={{ count: number(asking) }} /></span>
            <span className="d-meta"><L id="th.attention.waiting_meta" /></span>
          </span>
          <span className="d-row-action-link"><L id="th.attention.review" /></span>
        </Link>
      </li>}
      {hwItems.map(h => <li key={h.id} className="d-row" data-homework-correct={h.id}>
        <Link href={`/teacher/homework/${h.id}/correct`} aria-label={t('th.homework.waiting_label', { count: number(h.waiting), title: h.title })} className="d-row-link">
          <IconBadge name="classwork" tone="neutral" />
          <span className="d-row-body">
            <span className="d-label"><L id={h.waiting === 1 ? 'th.homework.answers_one' : 'th.homework.answers_many'} values={{ count: number(h.waiting) }} /></span>
            <span className="d-meta"><bdi dir="auto">{h.title}{h.courseTitle ? ` · ${h.courseTitle}` : ''}</bdi></span>
          </span>
          <span className="d-row-action-link"><L id="th.homework.correct" /></span>
        </Link>
      </li>)}
    </ul>}
    {hwMore > 0 && <p className="d-meta pt-2" data-homework-more><L id="th.homework.more" values={{ count: number(hwMore) }} /></p>}
  </Card>;
}

/** Live now: an exam open for a Group, with that Group's started / total and the time left, one tap to the Exams page. Hidden when none is open. */
function LiveNow({ data, retry, now }: { data: NonNullable<HomeData['exams']>; retry: Retry; now: number }) {
  const { number } = useLanguage();
  if (data.state === 'unavailable' || (data.state === 'ready' && !data.data.items.length)) return null;
  const left = (closesAt: string) => { const m = Math.max(0, Math.ceil((Date.parse(closesAt) - now) / 60000)); return m >= 60 ? <L id="th.live.left_hm" values={{ h: number(Math.floor(m / 60)), m: number(m % 60) }} /> : <L id="th.live.left_m" values={{ m: number(m) }} />; };
  return <Card list aria-labelledby="th-live" data-section="th-live-exams">
    <CardHead id="th-live" title={<L id="th.live.title" />} action={<Link href="/teacher/exams" data-live-all className={buttonClass('tertiary')}><L id="th.live.all" /></Link>} />
    {data.state === 'error' ? <div className="pb-3"><SectionError status={data.status} onRetry={retry.retry} pending={retry.pending} /></div>
      : <ul className="d-list">{data.data.items.map(x => <ListRow key={x.key} data-live-exam={x.examId} data-live-group={x.groupName} href="/teacher/exams" leading={<IconBadge name="exams" tone="info" />}
        title={<bdi dir="auto">{x.title}</bdi>} meta={<><bdi dir="auto">{x.groupName}</bdi> · {left(x.closesAt)}</>}
        trailing={<StatusPill tone="info"><L id="th.live.started" values={{ started: number(x.started), total: number(x.total) }} /></StatusPill>} />)}</ul>}
    {data.state === 'ready' && data.data.more > 0 && <p className="d-meta pt-2" data-live-more><L id="th.live.more" values={{ count: number(data.data.more) }} /></p>}
  </Card>;
}

function ComingUp({ data, retry }: { data: HomeData['sessions']; retry: Retry }) {
  if (data.state === 'unavailable') return null;
  return <Card list aria-labelledby="th-coming" data-section="th-coming">
    <CardHead id="th-coming" title={<L id="th.coming.title" />}
      action={<Link href="/teacher/groups" data-coming-all className={buttonClass('tertiary')}><L id="th.coming.all_sessions" /></Link>} />
    {data.state === 'error' ? <div className="pb-3"><SectionError status={data.status} onRetry={retry.retry} pending={retry.pending} /></div>
      : !data.data.comingUp.length ? <Quiet id="th.coming.empty" />
      : <ul className="d-list">{data.data.comingUp.map(s => <li key={s.id} className="d-row" data-session={s.id}>
        <Link href={`/teacher/groups/${s.groupId}`} className="d-row-link">
          <DateTile value={s.startsAt} />
          <span className="d-row-body">
            <span className="d-label"><bdi dir="auto">{s.groupName}</bdi></span>
            <span className="d-meta">
              <LocalDate value={s.startsAt} options={clock} /> – <LocalDate value={s.endsAt} options={clock} />
              {s.title && <> · <bdi dir="auto">{s.title}</bdi></>}
            </span>
          </span>
          <Icon name="chevron" size={18} className="d-chevron" />
        </Link>
      </li>)}</ul>}
  </Card>;
}

const updateTones = [1, 2, 5, 3] as const;

function Updates({ data, retry }: { data: HomeData['updates']; retry: Retry }) {
  if (data.state === 'unavailable') return null;
  return <Card list aria-labelledby="th-updates" data-section="th-updates" data-tour="home-updates">
    <CardHead id="th-updates" title={<L id="th.updates.title" />} action={<Link href="/notifications" data-updates-all className={buttonClass('tertiary')}><L id="th.updates.all" /></Link>} />
    {data.state === 'error' ? <div className="pb-3"><SectionError status={data.status} onRetry={retry.retry} pending={retry.pending} /></div>
      : !data.data.items.length ? <Quiet id="th.updates.empty" />
      : <ul className="d-list">{data.data.items.map((u, idx) => {
        const tone = updateTones[idx % updateTones.length];
        const body = <span className="d-update-text">
          {u.sessionChange && <span className="sr-only"><L id="th.updates.session" />: </span>}
          {u.link ? <Link href={u.link} className="d-focus"><L text={eventLabels[u.event]} /></Link> : <L text={eventLabels[u.event]} />}
        </span>;
        return <li key={u.id} className="d-row d-row--tight" data-update={u.id}>
          <span aria-hidden className={`d-avatar d-avatar--${tone}`} style={{ width: 32, height: 32 }}>
            <Icon name={u.sessionChange ? 'calendar' : 'bell'} size={16} />
          </span>
          <span className="d-row-body">{body}</span>
          <span className="d-row-cap"><LocalDate value={u.createdAt} options={updateStamp} /></span>
        </li>;
      })}</ul>}
  </Card>;
}

/** Shown only when the server confirmed that every teaching space of this teacher is a demo space. */
function DemoLabel() {
  return <StatusPill tone="warning" data-demo-label><L id="demo.space_label" /></StatusPill>;
}

/** Calm first visit: no tour, no steps, no numbers. Shown only when both reads succeeded and found nothing. */
function FirstVisit({ data }: { data: HomeData }) {
  const retry = useRetry();
  const now = useServerNow(data.now);
  const [how, setHow] = useState(false);
  return <div data-first-visit className="d-page">
    <FirstRunWalkthrough pending={data.firstRun === true} />
    <PageHeader title={<L id="th.first.title" />} pill={data.demo ? <DemoLabel /> : undefined} meta={<L id="th.first.intro" />} />
    <section aria-labelledby="th-first-step" data-first-hero className="d-hero">
      <div className="d-hero-text">
        <p className="d-hero-eyebrow"><L id="th.first.eyebrow" /></p>
        <h2 id="th-first-step" className="d-hero-title"><L id="th.first.step_title" /></h2>
        <p className="d-body"><L id="th.first.step_body" /></p>
        {how && <p id="th-first-how" className="d-label"><L id="th.first.how_body" /></p>}
      </div>
      <div className="d-hero-actions">
        <CreateCourse targets={data.createTargets} />
        <Button type="button" aria-expanded={how} aria-controls="th-first-how" onClick={() => setHow(v => !v)}><L id="th.first.how" /></Button>
      </div>
    </section>
    <div className="grid gap-5 md:grid-cols-2">
      <NextSession data={data.sessions} facts={data.nextFacts} retry={retry} now={now} emptyId="th.first.next" />
      <Updates data={data.updates} retry={retry} />
    </div>
    <p className="d-body"><L id="th.first.help" /> <Link href="/support" className="d-focus font-bold underline underline-offset-4"><L id="th.first.help_link" /></Link>. <L id="th.first.help_end" /></p>
  </div>;
}

/**
 * Greeting, Happening now / Next session hero, then two columns on desktop (Needs you + Coming up | Updates).
 * Phone stacks in the same order. Counts stay in the subtitle, never in stat cards (GUIDE.md).
 */
export function TeacherHomeView({ data }: { data: HomeData }) {
  if (data.firstVisit) return <FirstVisit data={data} />;
  return <ReturningHome data={data} />;
}

function ReturningHome({ data }: { data: HomeData }) {
  const retry = useRetry();
  const now = useServerNow(data.now);
  return <div data-teacher-home className="d-page">
    <FirstRunWalkthrough pending={data.firstRun === true} />
    <PageHeader title={<Greeting now={data.now} />} pill={data.demo ? <DemoLabel /> : undefined} meta={<HomeMeta now={data.now} today={data.sessionsToday} />} />
    <NextSession data={data.sessions} facts={data.nextFacts} retry={retry} now={now} />
    <div className="d-home-grid">
      <div className="d-home-col">
        <NeedsAttention unsaved={data.unsaved} waiting={data.waiting} homework={data.homework} retry={retry} />
        {data.exams && <LiveNow data={data.exams} retry={retry} now={now} />}
        <ComingUp data={data.sessions} retry={retry} />
      </div>
      <div className="d-home-col"><Updates data={data.updates} retry={retry} /></div>
    </div>
  </div>;
}
