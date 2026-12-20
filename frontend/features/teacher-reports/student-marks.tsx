'use client';
import { useCallback, useState, type ReactNode } from 'react';
import { DesignSkeleton } from '@/frontend/components/design/skeleton';
import { StatusPill } from '@/frontend/components/design/status-pill';
import { Tabs } from '@/frontend/components/design/tabs';
import { L, LocalDate, useLanguage } from '@/frontend/components/language-provider';
import { GroupCallError } from '@/frontend/features/teacher-groups/api';
import { GroupError } from '@/frontend/features/teacher-groups/parts';
import { useSwr } from '@/frontend/lib/use-swr';
import type { ExamLine, HomeworkLine, StudentReport } from '@/shared/contracts/teacher-reports';
import { reportGet } from './api';
import { MonthPicker, usePct } from './parts';

const asCallError = (e: unknown) => e instanceof GroupCallError ? e : new GroupCallError(null);
const dayOnly: Intl.DateTimeFormatOptions = { day: 'numeric', month: 'short', timeZone: 'Africa/Cairo' };
type StudentTab = 'attendance' | 'homework' | 'exams';

/**
 * The Student page overview and records:
 * - Period selector + 3 interactive KPI summary cards (Attendance, Homework, Exams) right at the top.
 * - Below: 2-column desktop layout with tabbed Attendance / Homework / Exams on the main side
 *   (combining the P/A pattern strip and chronological session log into ONE Attendance view) and the Groups/Access rail beside it.
 */
export function StudentMarks({
  studentId,
  offeringId,
  attendanceHistory,
  sidebar,
}: {
  studentId: string;
  offeringId: string;
  attendanceHistory?: ReactNode;
  sidebar?: ReactNode;
}) {
  const { t, number } = useLanguage();
  const pct = usePct();
  const [month, setMonth] = useState<string | null>(null);
  const [tab, setTab] = useState<StudentTab>('attendance');
  const read = useCallback(
    (signal: AbortSignal) => reportGet<StudentReport>(`/api/teacher/reports/students/${studentId}?course=${offeringId}${month ? `&month=${month}` : ''}`, signal),
    [studentId, offeringId, month],
  );
  const { data, retry } = useSwr<StudentReport, GroupCallError>(`report:student:${studentId}:${offeringId}:${month ?? 'now'}`, read, asCallError);
  const [firstMonth, setFirst] = useState<string | null>(null);
  const report = data.state === 'ready' ? data.value : null;
  if (report && report.firstMonth !== firstMonth) setFirst(report.firstMonth);

  const examsSub = report
    ? (report.exams.count === 1 ? t('rp.student.exams_sub_one') : t('rp.student.exams_sub', { count: number(report.exams.count) }))
    : '';

  const tabItems = [
    {
      key: 'attendance',
      'data-student-tab': 'attendance',
      label: report && report.attendance.total > 0
        ? `${t('ts.student.attendance')} · ${number(report.attendance.total)}`
        : <L id="ts.student.attendance" />,
    },
    {
      key: 'homework',
      'data-student-tab': 'homework',
      label: report && report.homeworkList.length > 0
        ? `${t('rp.student.homework')} · ${number(report.homeworkList.length)}`
        : <L id="rp.student.homework" />,
    },
    {
      key: 'exams',
      'data-student-tab': 'exams',
      label: report && report.examList.length > 0
        ? `${t('rp.student.exams')} · ${number(report.examList.length)}`
        : <L id="rp.student.exams" />,
    },
  ];

  return <section data-student-marks data-tour="student-marks" className="d-stack-lg">
    <div className="d-stack">
      <MonthPicker value={month} firstMonth={firstMonth} onChange={setMonth} />
      {data.state === 'loading' && (
        <div role="status" data-state="loading" className="d-rp-stats">
          <DesignSkeleton className="h-24" /><DesignSkeleton className="h-24" /><DesignSkeleton className="h-24" />
          <span className="sr-only"><L id="rp.loading" /></span>
        </div>
      )}
      {data.state === 'error' && <GroupError kind={data.error.kind} onRetry={retry} />}
      {report && (
        <div className="d-rp-stats" data-student-kpis>
          <KpiButton
            active={tab === 'attendance'}
            label={t('ts.student.attendance')}
            value={pct(report.attendance.pct)}
            sub={t('rp.student.att_sub', { present: number(report.attendance.present), total: number(report.attendance.total) })}
            onClick={() => setTab('attendance')}
            data-stat="attendance"
          />
          <KpiButton
            active={tab === 'homework'}
            label={t('rp.student.homework')}
            value={`${number(report.homework.done)}/${number(report.homework.given)}`}
            sub={report.homework.avgPct === null ? t('rp.dash') : t('rp.student.hw_avg', { pct: number(Math.round(report.homework.avgPct)) })}
            onClick={() => setTab('homework')}
            data-stat="homework"
          />
          <KpiButton
            active={tab === 'exams'}
            label={t('rp.student.exams')}
            value={pct(report.exams.pct)}
            sub={examsSub}
            onClick={() => setTab('exams')}
            data-stat="exams"
          />
        </div>
      )}
    </div>

    <div className={sidebar ? 'd-student-layout' : 'd-stack-lg d-stretch'}>
      <div className="d-student-main d-stack d-stretch">
        <Tabs label={t('rp.student.tabs_label')} active={tab} onSelect={k => setTab(k as StudentTab)} items={tabItems} />

        {tab === 'attendance' && (
          <div role="tabpanel" aria-label={t('ts.student.attendance')} data-student-panel="attendance" className="d-stack-lg d-stretch">
            {report && report.sessions.length > 0 && (
              <section className="d-rp-section" data-student-sessions>
                <ul className="d-rp-marks">
                  {report.sessions.map(s => (
                    <li key={s.id} className="d-rp-mark" data-state={s.state}
                      aria-label={t(s.state === 'present' ? 'rp.session.present_long' : 'rp.session.absent_long', { day: number(s.day) })}>
                      <b aria-hidden="true">{t(s.state === 'present' ? 'rp.session.present' : 'rp.session.absent')}</b>
                      <span aria-hidden="true">{number(s.day)}</span>
                    </li>
                  ))}
                </ul>
              </section>
            )}
            {attendanceHistory ?? (report && report.sessions.length === 0 && <p className="d-body"><L id="rp.student.nothing" /></p>)}
          </div>
        )}

        {tab === 'homework' && (
          <div role="tabpanel" aria-label={t('rp.student.homework')} data-student-panel="homework" className="d-stack d-stretch">
            {data.state === 'loading' && <DesignSkeleton className="h-44" />}
            {report && (
              <section className="d-rp-section" data-student-homework>
                {report.homeworkList.length === 0
                  ? <p className="d-body"><L id="rp.student.nothing" /></p>
                  : <ul className="d-list d-stretch">{report.homeworkList.map(h => <HomeworkRow key={h.id} line={h} />)}</ul>}
              </section>
            )}
          </div>
        )}

        {tab === 'exams' && (
          <div role="tabpanel" aria-label={t('rp.student.exams')} data-student-panel="exams" className="d-stack d-stretch">
            {data.state === 'loading' && <DesignSkeleton className="h-44" />}
            {report && (
              <section className="d-rp-section" data-student-exams>
                {report.examList.length === 0
                  ? <p className="d-body"><L id="rp.student.nothing" /></p>
                  : <ul className="d-list d-stretch">{report.examList.map(e => <ExamRow key={e.id} line={e} />)}</ul>}
              </section>
            )}
          </div>
        )}
      </div>

      {sidebar && <div className="d-student-rail d-stack-lg d-stretch">{sidebar}</div>}
    </div>
  </section>;
}

function KpiButton({
  active,
  label,
  value,
  sub,
  onClick,
  ...rest
}: {
  active: boolean;
  label: string;
  value: string;
  sub: string;
  onClick: () => void;
} & { [k: `data-${string}`]: string | undefined }) {
  return <button
    type="button"
    onClick={onClick}
    aria-pressed={active}
    data-active={active ? 'true' : undefined}
    className="d-card d-rp-stat d-rp-stat--btn d-focus"
    {...rest}
  >
    <span className="d-rp-stat-label">{label}</span>
    <span className="d-rp-stat-value">{value}</span>
    <span className="d-rp-stat-sub">{sub}</span>
  </button>;
}

function Mark({ score, max }: { score: number | null; max: number | null }) {
  const { number } = useLanguage();
  return <span className="d-rp-value" dir="ltr">{score === null ? '' : number(score)}{max === null ? '' : `/${number(max)}`}</span>;
}

function HomeworkRow({ line }: { line: HomeworkLine }) {
  const { language } = useLanguage();
  const due = new Date(line.dueAt).toLocaleDateString(language, dayOnly);
  return <li className="d-row" data-homework-state={line.state}>
    <span className="d-row-body"><span className="d-label"><bdi dir="auto">{line.title}</bdi></span><span className="d-meta"><L id="rp.hw.due" values={{ date: due }} /></span></span>
    {line.state === 'open' ? <StatusPill tone="info"><L id="rp.hw.open" /></StatusPill>
      : line.state === 'missing' ? <StatusPill tone="danger"><L id="rp.hw.missing" /></StatusPill>
      : line.score !== null ? <Mark score={line.score} max={line.max} />
        : <StatusPill tone="neutral"><L id={line.detail === 'waiting' ? 'rp.hw.waiting' : 'rp.hw.handed'} /></StatusPill>}
  </li>;
}

function ExamRow({ line }: { line: ExamLine }) {
  return <li className="d-row" data-exam-state={line.state}>
    <span className="d-row-body"><span className="d-label"><bdi dir="auto">{line.title}</bdi></span><span className="d-meta"><L id={line.kind === 'online' ? 'rp.exam.online' : 'rp.exam.paper'} /> · <LocalDate value={line.at} options={dayOnly} /></span></span>
    {line.state === 'absent' ? <StatusPill tone="danger"><L id="rp.exam.absent" /></StatusPill>
      : line.state === 'waiting' ? <StatusPill tone="neutral"><L id="rp.exam.waiting" /></StatusPill>
        : <Mark score={line.score} max={line.max} />}
  </li>;
}
