'use client';
import Link from 'next/link';
import { useCallback, useMemo, useRef, useState } from 'react';
import { useSwr } from '@/frontend/lib/use-swr';
import { L, LocalDate, useLanguage } from '@/frontend/components/language-provider';
import { buttonClass } from '@/frontend/components/design/button';
import { SegmentedControl, Select } from '@/frontend/components/design/controls';
import { useServerMinute } from '@/frontend/components/design/countdown';
import { SearchField } from '@/frontend/components/design/field';
import { Icon } from '@/frontend/components/design/icon';
import { PageHeader } from '@/frontend/components/design/page-header';
import { StatusPill } from '@/frontend/components/design/status-pill';
import { sessionState, type GroupPage, type GroupRow, type GroupSession, type StudyGroup } from '@/shared/contracts/groups';
import { attendanceHref } from '@/shared/teacher-attendance';
import { LIST_PAGES, PAGE_SIZE, filterGroups, groupCounts, lastUnsavedSession, managed, nextOf, studentsCount, type GroupFilter, type WeeklyTime } from '@/shared/teacher-groups';
import { GroupCallError, groupCall, limited } from './api';
import { useCourseTitles } from './course-titles';
import { GroupError, ModeLabel } from './parts';
import { GroupsListBodySkeleton } from './skeletons';
import { useGroupNumbers, useNearScreen, type NumbersState } from '@/frontend/features/teacher-reports/groups-numbers';

type Overview = { rows: StudyGroup[]; truncated: boolean };
type WhereFilter = 'all' | 'center' | 'online';

const nextShortDate: Intl.DateTimeFormatOptions = { weekday: 'short', day: 'numeric', month: 'short' };

async function readOverview(signal: AbortSignal): Promise<Overview> {
  const rows: StudyGroup[] = [];
  let more = false;
  for (let page = 0; page < LIST_PAGES; page++) {
    const result = await groupCall<GroupPage<StudyGroup>>('view', null, { section: 'sessions', page, search: '' }, null, signal);
    rows.push(...result.rows);
    more = Boolean(result.hasMore);
    if (!more) break;
  }
  return { rows: managed(rows), truncated: more };
}
const asCallError = (e: unknown) => e instanceof GroupCallError ? e : new GroupCallError(null);

/**
 * Groups list (matches reference/groups/Desktop-EN-Light.png & Phone-EN-Light.png 1-to-1):
 * - Title + counts subtitle, lime "+ Create a Group" button (desktop header / phone sticky bar).
 * - Toolbar: 56 px pill search bar, connected Where segmented filter (All / At a centre / Online),
 *   custom in-app course Select dropdown, and Active/Archived toggle when archived groups exist.
 * - M3E grouped flat white rows (20 px ends, 4 px inner, 2 px gap) with place icon badge,
 *   Group name, course · mode · student count, status pills, Next date, and chevron.
 */
export function TeacherGroupsList() {
  const { t, number } = useLanguage();
  const { data: overview, retry } = useSwr<Overview, GroupCallError>('groups:overview', readOverview, asCallError);
  const titles = useCourseTitles();
  const [filter, setFilter] = useState<GroupFilter>('active');
  const [where, setWhere] = useState<WhereFilter>('all');
  const [courseFilter, setCourseFilter] = useState('all');
  const [query, setQuery] = useState('');
  const rows = useMemo(() => overview.state === 'ready' ? overview.value.rows : [], [overview]);
  const counts = useMemo(() => groupCounts(rows), [rows]);
  const titleOf = useCallback((g: Pick<StudyGroup, 'offering_id'>) => titles.get(g.offering_id) ?? '', [titles]);

  const courseOptions = useMemo(() => {
    const seen = new Map<string, string>();
    for (const g of rows) {
      const label = titleOf(g);
      if (label && !seen.has(g.offering_id)) seen.set(g.offering_id, label);
    }
    return [{ value: 'all', label: t('tg.course.all') }, ...Array.from(seen.entries()).map(([value, label]) => ({ value, label }))];
  }, [rows, titleOf, t]);

  const shown = useMemo(() => {
    const base = filterGroups(rows, filter, query, titleOf);
    return base.filter(g => (where === 'all' || g.mode === where) && (courseFilter === 'all' || g.offering_id === courseFilter));
  }, [rows, filter, query, titleOf, where, courseFilter]);

  const numbers = useGroupNumbers(useMemo(() => shown.map(g => g.id), [shown]));

  const subtitle = overview.state === 'ready'
    ? <L id="tg.filter.active" values={{ count: number(counts.active) }} />
    : <L id="tg.intro" />;

  return <div data-teacher-groups className="d-page">
    <PageHeader
      title={<L id="tg.title" />}
      meta={subtitle}
      primary={{ key: 'create', href: '/teacher/groups/new', label: <><Icon name="plus" size={18} /><L id="tg.create.button" /></>, data: { 'data-create-group': '', 'data-tour': 'create-group' } }}
    />
    {overview.state === 'loading' && <GroupsListBodySkeleton />}
    {overview.state === 'error' && <GroupError kind={overview.error.kind} onRetry={retry} />}
    {overview.state === 'ready' && <>
      <div className="d-groups-bar">
        <div className="d-groups-search">
          <SearchField label={t('tg.search')} value={query} onChange={e => setQuery(e.target.value)} maxLength={160} placeholder={t('tg.search')} data-groups-search />
        </div>
        <div className="d-groups-controls">
          <SegmentedControl
            label={t('tg.form.where')}
            value={where}
            onChange={setWhere}
            options={[
              { value: 'all', label: <L id="tg.where.all" /> },
              { value: 'center', label: <L id="tg.mode.center" /> },
              { value: 'online', label: <L id="tg.mode.online" /> },
            ]}
          />
          {courseOptions.length > 1 && <div className="d-groups-course-sel">
            <Select aria-label={t('tg.form.course')} value={courseFilter} onChange={setCourseFilter} options={courseOptions} />
          </div>}
          {counts.archived > 0 && <div role="group" aria-label={t('tg.filter.label')} data-tour="group-filters" className="d-seg">
            {(['active', 'archived'] as const).map(key => <button key={key} type="button" aria-pressed={filter === key} data-filter={key} onClick={() => setFilter(key)} className="d-seg-option"><L id={key === 'active' ? 'tg.filter.active' : 'tg.filter.archived'} values={{ count: number(counts[key]) }} /></button>)}
          </div>}
        </div>
      </div>

      {overview.value.truncated && <p data-truncated className="d-body"><L id="tg.truncated" values={{ count: LIST_PAGES * PAGE_SIZE }} /></p>}
      {shown.length === 0
        ? <div data-state="empty" className="d-card d-card--pad d-stack">
            <p className="d-body"><L id={query.trim() || where !== 'all' || courseFilter !== 'all' ? 'tg.empty.search' : filter === 'active' ? 'tg.empty.active' : 'tg.empty.archived'} /></p>
            {!query.trim() && where === 'all' && courseFilter === 'all' && filter === 'active' && <Link href="/teacher/groups/new" data-create-group-empty className={buttonClass('primary')}><L id="tg.create.button" /></Link>}
          </div>
        : <ul className="d-list d-groups-list" data-group-list data-tour="group-list">
            {shown.map(g => <li key={g.id} className="d-row d-groups-row">
              <GroupRowItem group={g} course={titleOf(g)} numbers={numbers.stateOf(g.id)} onRetryNumbers={numbers.retry} onNear={numbers.want} />
            </li>)}
          </ul>}
    </>}
  </div>;
}

type Facts = { schedules: WeeklyTime[]; sessions: GroupSession[]; skew: number; students: ReturnType<typeof studentsCount> };

function GroupRowItem({ group, course, onNear }: { group: StudyGroup; course: string; numbers: NumbersState; onRetryNumbers: (groupId: string) => void; onNear: (groupId: string) => void }) {
  const card = useRef<HTMLElement>(null);
  useNearScreen(card, useCallback(() => onNear(group.id), [onNear, group.id]));
  const { data: facts, retry } = useSwr<Facts, GroupCallError>(`group:${group.id}:facts:${group.capacity ?? ''}`, signal => limited(async () => {
    const [detail, sessions, members] = await Promise.all([
      groupCall<{ schedules: WeeklyTime[]; serverNow: string }>('view', group.id, { section: 'detail' }, null, signal),
      groupCall<GroupPage<GroupSession>>('view', group.id, { section: 'sessions', page: 0 }, null, signal),
      groupCall<GroupPage<GroupRow>>('view', group.id, { section: 'members', page: 0, search: '' }, null, signal),
    ]);
    return { schedules: detail.schedules, sessions: sessions.rows, skew: Date.parse(sessions.serverNow ?? detail.serverNow) - Date.now(), students: studentsCount(members.rows, members.hasMore, group.capacity) };
  }), asCallError);
  const ready = facts.state === 'ready' ? facts.value : null;
  const now = useServerMinute(ready?.skew ?? 0);
  const next = ready ? nextOf(ready.sessions, now) : null;
  const unsaved = ready ? lastUnsavedSession(ready.sessions, now) : null;
  const live = ready ? ready.sessions.some(s => sessionState(s, now) === 'ongoing') : false;
  const href = `/teacher/groups/${group.id}`;

  return <article ref={card} data-group-card={group.id} className="d-group-row-inner">
    <span className="d-group-ic" aria-hidden="true">
      <Icon name={group.mode === 'online' ? 'video' : 'pin'} size={20} />
    </span>
    <div className="d-row-body">
      <h2 className="d-label"><Link href={href} className="d-group-link">{group.name}</Link></h2>
      <p className="d-meta d-group-meta-line">
        {course && <><bdi dir="auto" data-group-course>{course}</bdi><span> · </span></>}
        <span><ModeLabel mode={group.mode} /></span>
        {ready && <><span> · </span><span data-students-count><Students value={ready.students} /></span></>}
      </p>
      {facts.state === 'error' && <GroupError kind={facts.error.kind} onRetry={retry} />}
    </div>
    <div className="d-group-trail">
      {group.status === 'archived' && <StatusPill tone="neutral" data-group-status="archived"><L id="tg.status.archived" /></StatusPill>}
      {unsaved && <Link href={attendanceHref(group.id, unsaved.id)} data-attendance-unsaved className="d-pill-link"><StatusPill tone="warning"><L id="tg.card.unsaved" /></StatusPill></Link>}
      {group.status === 'active' && live
        ? <StatusPill tone="success" dot data-group-status="now"><L id="tg.pill.now" /></StatusPill>
        : next && <span className="d-row-cap d-group-next-cap" data-next-session><L id="tg.card.next_short" /> <LocalDate value={next.starts_at} options={nextShortDate} /></span>}
      <Icon name="chevron" size={18} className="d-chevron" />
    </div>
  </article>;
}

export function Students({ value }: { value: ReturnType<typeof studentsCount> }) {
  if (value.more) return <L id="tg.card.students_more" values={{ count: value.count }} />;
  return value.capacity ? <L id="tg.card.students_of" values={{ count: value.count, capacity: value.capacity }} /> : <L id="tg.card.students" values={{ count: value.count }} />;
}
