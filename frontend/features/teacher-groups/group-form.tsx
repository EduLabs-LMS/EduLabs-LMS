'use client';
import Link from 'next/link';
import { useId, useMemo, useState } from 'react';
import { Loader2, Trash2 } from 'lucide-react';
import { Button, buttonClass } from '@/frontend/components/design/button';
import { Icon } from '@/frontend/components/design/icon';
import { PageHeader } from '@/frontend/components/design/page-header';
import { TimePicker } from '@/frontend/components/design/pickers';
import { useUnsavedChanges } from '@/frontend/components/design/unsaved-guard';
import { L, useLanguage } from '@/frontend/components/language-provider';
import { Select } from '@/frontend/components/design/controls';
import { useLoadingRouter } from '@/frontend/components/providers/use-loading-router';
import { useRetry } from '@/frontend/features/teacher-home/parts';
import type { MessageKey } from '@/frontend/locales/messages';
import type { StudyGroup } from '@/shared/contracts/groups';
import { GROUP_LENGTHS, MAX_WEEKLY_TIMES, checkGroupForm, editPayload, emptyGroupForm, emptyTime, failureKind, formFromGroup, placeChanged, timesRemoved, weeklyReference, type CourseChoice, type GroupForm, type GroupFormProblem, type WeeklyTime } from '@/shared/teacher-groups';
import { useLiveClassOn } from '@/frontend/features/live-class/use-live-class';
import { groupCall, postJson } from './api';
import { GroupError, useCommand } from './parts';

const field = 'd-field-input';
const problemText: Record<GroupFormProblem, MessageKey> = { name: 'tg.form.name_required', location: 'tg.form.location_required', join: 'tg.form.join_invalid', capacity: 'tg.form.capacity_invalid', times_required: 'tg.form.times_required', time: 'tg.form.time_invalid', times_duplicate: 'tg.form.times_duplicate' };

function Problem({ id, problems, of }: { id: string; problems: GroupFormProblem[]; of: GroupFormProblem[] }) {
  const shown = of.filter(p => problems.includes(p));
  if (!shown.length) return null;
  return <p id={id} role="alert" data-problem={shown[0]} className="d-field-error"><L id={problemText[shown[0]]} /></p>;
}

/**
 * Shared Create/Edit Group fields (matches reference/group-form/*.png & reference/group-edit/*.png 1-to-1):
 * - Boxless flat layout directly on surface, filled 16 px fields, connected Where segmented control,
 * - Custom in-app Select (Day, Length) + custom in-app TimePicker (Starts) — zero browser pop-outs!
 */
function GroupFormFields({ form, set, problems }: { form: GroupForm; set: (next: GroupForm) => void; problems: GroupFormProblem[] }) {
  const { t, language } = useLanguage();
  const id = useId();
  const live = useLiveClassOn();
  const day = new Intl.DateTimeFormat(language, { weekday: 'long', timeZone: 'UTC' });
  const setTime = (i: number, change: Partial<GroupForm['times'][number]>) => set({ ...form, times: form.times.map((row, n) => n === i ? { ...row, ...change } : row) });
  return <>
    <label className="d-field" htmlFor={`${id}-n`} data-tour="group-name"><span className="d-field-label"><L id="tg.form.name" /></span>
      <input id={`${id}-n`} data-group-name className={field} value={form.name} maxLength={160} onChange={e => set({ ...form, name: e.target.value })} aria-invalid={problems.includes('name')} required /></label>
    <Problem id={`${id}-pn`} problems={problems} of={['name']} />

    <div className="d-stack-sm" data-tour="group-place">
      <p id={`${id}-w`} className="d-field-label"><L id="tg.form.where" /></p>
      <div role="group" aria-labelledby={`${id}-w`} className="d-seg">
        {(['center', 'online'] as const).map(mode => (
          <button key={mode} type="button" className="d-seg-option" data-mode={mode} aria-pressed={form.mode === mode} onClick={() => set({ ...form, mode })}>
            <L id={mode === 'center' ? 'tg.mode.center' : 'tg.mode.online'} />
          </button>
        ))}
      </div>
      {form.mode === 'center'
        ? <label className="d-field" htmlFor={`${id}-l`}><span className="d-field-label"><L id="tg.form.location" /></span><input id={`${id}-l`} data-group-location className={field} value={form.location} maxLength={1000} onChange={e => set({ ...form, location: e.target.value })} aria-invalid={problems.includes('location')} /></label>
        : <label className="d-field" htmlFor={`${id}-j`}><span className="d-field-label"><L id="tg.form.join" /></span><input id={`${id}-j`} data-group-join dir="ltr" inputMode="url" className={field} value={form.joinUrl} maxLength={2000} placeholder="https://" onChange={e => set({ ...form, joinUrl: e.target.value })} aria-invalid={problems.includes('join')} /></label>}
      {form.mode === 'online' && live && <p data-live-class-hint className="d-meta"><L id={form.joinUrl.trim() ? 'lc.kind.link' : 'lc.kind.edulabs'} />: <L id="lc.form_hint" /></p>}
      <Problem id={`${id}-pp`} problems={problems} of={['location', 'join']} />
    </div>

    <div className="d-stack-sm" data-tour="weekly-times">
      <p className="d-field-label"><L id="tg.form.times" /></p>
      <ul className="d-time-list">
        {form.times.map((row, i) => <li key={i} data-time-row className="d-time-row">
          <label className="d-field d-time-day"><span className="d-field-label"><L id="tg.form.day" /></span>
            <Select data-time-day value={String(row.weekday)} onChange={v => setTime(i, { weekday: Number(v) })} options={[0, 1, 2, 3, 4, 5, 6].map(d => ({ value: String(d), label: day.format(new Date(weeklyReference(d, '12:00'))) }))} /></label>
          <div className="d-field"><span className="d-field-label"><L id="tg.form.start" /></span>
            <TimePicker data-time-start aria-label={t('tg.form.start')} value={row.time} onChange={v => setTime(i, { time: v })} /></div>
          <label className="d-field"><span className="d-field-label"><L id="tg.form.length" /></span>
            <Select data-time-length value={String(row.durationMinutes)} onChange={v => setTime(i, { durationMinutes: Number(v) })} options={Array.from(new Set([...GROUP_LENGTHS, row.durationMinutes])).sort((a, b) => a - b).map(m => ({ value: String(m), label: t('tg.form.minutes', { count: m }) }))} /></label>
          <Button type="button" variant="tertiary" className="d-time-remove" data-time-remove aria-label={t('tg.form.remove_time')} title={t('tg.form.remove_time')} onClick={() => set({ ...form, times: form.times.filter((_, n) => n !== i) })}><Trash2 aria-hidden className="h-5 w-5" /></Button>
        </li>)}
      </ul>
      {form.times.length < MAX_WEEKLY_TIMES && <div className="d-time-foot">
        <Button type="button" variant="tertiary" data-time-add onClick={() => set({ ...form, times: [...form.times, emptyTime()] })}><Icon name="plus" size={16} /><L id="tg.form.add_time" /></Button>
      </div>}
      <Problem id={`${id}-pt`} problems={problems} of={['times_required', 'time', 'times_duplicate']} />
    </div>
  </>;
}

/** Create a Group (boxless flat form matching reference/group-form/*.png). */
export function CreateGroupView({ courses }: { courses: { ok: true; value: CourseChoice[] } | { ok: false; status: number | null } }) {
  const router = useLoadingRouter();
  const { pending, retry } = useRetry();
  const id = useId();
  const [form, setForm] = useState(emptyGroupForm);
  const [courseId, setCourseId] = useState(courses.ok ? courses.value[0]?.courseId ?? '' : '');
  const [problems, setProblems] = useState<GroupFormProblem[]>([]);
  const [saved, setSaved] = useState(false);
  const { busy, error, run } = useCommand(() => setSaved(true));
  function submit(e: React.FormEvent) {
    e.preventDefault();
    const { problems: found, value } = checkGroupForm(form);
    setProblems(found);
    const choice = courses.ok ? courses.value.find(c => c.courseId === courseId) : undefined;
    if (!value || !choice) return;
    void run(async () => {
      const offeringId = choice.runId ?? (await postJson<{ offeringId: string }>('/api/study-groups/course-run', { courseId: choice.courseId })).offeringId;
      const created = await groupCall<{ id: string }>('create', null, { offeringId, definition: { ...value, description: '', instructions: '' } });
      router.push(`/teacher/groups/${created.id}`);
    });
  }
  return <div data-create-group-page className="d-page d-form-page">
    <PageHeader back={{ href: '/teacher/groups', label: <L id="tg.back" /> }} title={<L id="tg.create.button" />} />
    {!courses.ok && <GroupError kind={failureKind(courses.status)} onRetry={retry} pending={pending} />}
    {courses.ok && !courses.value.length && <div data-state="empty" className="d-card d-card--pad d-stack"><p className="d-body"><L id="tg.create.no_courses" /></p><Link href="/teacher/settings/courses" className={buttonClass('primary')}><L id="tg.create.go_courses" /></Link></div>}
    {courses.ok && courses.value.length > 0 && <form data-create-group-form onSubmit={submit} noValidate className="d-form-flat">
      <label className="d-field" htmlFor={`${id}-course`} data-tour="group-course"><span className="d-field-label"><L id="tg.form.course" /></span>
        <Select id={`${id}-course`} data-group-course value={courseId} onChange={setCourseId} options={courses.value.map(c => ({ value: c.courseId, label: c.title }))} /></label>
      <GroupFormFields form={form} set={setForm} problems={problems} />
      {error && <GroupError kind={error.kind} unknownOutcome={error.status === null} invalidText="tg.create.invalid" onRetry={error.status === null ? () => router.push('/teacher/groups') : undefined} retryLabel="tg.create.see_groups" />}
      <div className="d-form-actions">
        <Link href="/teacher/groups" className={buttonClass('secondary')}><L id="tg.edit.cancel" /></Link>
        <Button type="submit" variant="primary" data-save-group data-tour="save-group" disabled={busy || saved}>{(busy || saved) && <Loader2 aria-hidden className="h-4 w-4 animate-spin" />}<L id="tg.create.save" /></Button>
      </div>
    </form>}
  </div>;
}

function sameTimes(a: GroupForm['times'], b: GroupForm['times']) {
  if (a.length !== b.length) return false;
  return a.every((row, i) => row.weekday === b[i].weekday && row.time === b[i].time && row.durationMinutes === b[i].durationMinutes);
}

function isGroupFormDirty(current: GroupForm, initial: GroupForm) {
  if (current.name.trim() !== initial.name.trim()) return true;
  if (current.mode !== initial.mode) return true;
  if (current.mode === 'center' && current.location.trim() !== initial.location.trim()) return true;
  if (current.mode === 'online' && current.joinUrl.trim() !== initial.joinUrl.trim()) return true;
  return !sameTimes(current.times, initial.times);
}

/** Edit a Group on its Details tab (boxless flat form matching reference/group-edit/*.png). */
export function EditGroup({ group, schedules, onClose, onDone }: { group: StudyGroup; schedules: WeeklyTime[]; onClose: () => void; onDone: () => void }) {
  const initial = useMemo(() => formFromGroup(group, schedules), [group, schedules]);
  const [form, setForm] = useState(initial);
  const [problems, setProblems] = useState<GroupFormProblem[]>([]);
  const { busy, error, run } = useCommand(onDone);
  const dirty = isGroupFormDirty(form, initial);
  const rows = form.times.filter(t => t.time);
  const place = placeChanged(group, { mode: form.mode, location: form.mode === 'center' ? form.location.trim() : '', joinUrl: form.mode === 'online' ? form.joinUrl.trim() : '' });

  async function saveChanges(): Promise<boolean> {
    if (!dirty || busy) return false;
    const { problems: found, value } = checkGroupForm(form, schedules.length > 0);
    setProblems(found);
    if (!value) return false;
    return await run(() => groupCall('edit', group.id, editPayload(group, schedules, value), group.version));
  }

  function submit(e: React.FormEvent) {
    e.preventDefault();
    void saveChanges();
  }

  const unsaved = useUnsavedChanges({ dirty, onSave: saveChanges, onDiscard: onClose });

  return <>
    <form data-edit-group-form onSubmit={submit} noValidate className="d-form-flat">
      <h2 className="d-section"><L id="tg.edit.button" /></h2>
      <GroupFormFields form={form} set={setForm} problems={problems} />
      {timesRemoved(schedules, rows) && <p data-times-warning className="d-body"><L id="tg.edit.times_warning" /></p>}
      {place && <p data-place-note className="d-body"><L id="tg.edit.place_note" /></p>}
      {error && <GroupError kind={error.kind} unknownOutcome={error.status === null} invalidText="tg.edit.invalid" onRetry={error.status === null || error.kind === 'changed' ? onDone : undefined} retryLabel="tg.reload" />}
      <div className="d-form-actions">
        <Button type="button" variant="secondary" data-cancel-edit disabled={busy} onClick={onClose}><L id="tg.edit.cancel" /></Button>
        <Button type="submit" variant="primary" data-save-edit disabled={busy || !dirty}>{busy && <Loader2 aria-hidden className="h-4 w-4 animate-spin" />}<L id="tg.edit.save" /></Button>
      </div>
    </form>
    {unsaved.dialog}
  </>;
}
