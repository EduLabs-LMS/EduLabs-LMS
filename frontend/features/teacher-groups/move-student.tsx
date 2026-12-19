'use client';
import { useCallback, useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import { AlertCircle, Loader2 } from 'lucide-react';
import { L, LocalDate, useLanguage } from '@/frontend/components/language-provider';
import { Button } from '@/frontend/components/design/button';
import { StatusPill } from '@/frontend/components/design/status-pill';
import { sessionTime } from '@/frontend/features/teacher-home/parts';
import { groupMoveSection, type GroupMoveResult, type GroupMoveTarget, type GroupMoveTargets, type StudyGroup } from '@/shared/contracts/groups';
import type { GroupRefusal } from '@/shared/teacher-groups';
import type { MessageKey } from '@/frontend/locales/messages';
import { GroupCallError, groupCall, isAbort } from './api';
import { GroupError, Loading, ModeLabel, asError, useCommand } from './parts';

/** Each refusal of a move has its own words (English and Arabic). `other_group` is the Add's refusal: a move never gets it, but the table has to be whole. */
const moveRefusalText: Record<GroupRefusal, MessageKey> = { other_group: 'tg.students.move_failed.target_unavailable', full: 'tg.students.move_failed.full', no_access: 'tg.students.move_failed.no_access',
  target_not_allowed: 'tg.students.move_failed.target_not_allowed', target_unavailable: 'tg.students.move_failed.target_unavailable', changed: 'tg.students.move_failed.changed' };
/** After these the list the teacher chose from is out of date (a Group filled up or was archived meanwhile), so it is read again. */
const staleAfter: GroupRefusal[] = ['full', 'target_unavailable', 'target_not_allowed'];

type Read = { state: 'loading' } | { state: 'error'; error: GroupCallError } | { state: 'ready'; value: GroupMoveTargets };
/** A name (or Group name) of any script inside a sentence of another: isolated, so a Latin name in an Arabic line (or the reverse) keeps its own order and the punctuation stays where it belongs. */
export const isolate = (text: string) => '\u2068' + text + '\u2069';
export type Moved = { userId: string; name: string; group: string; already: boolean };

/**
 * "Where can this student go?" and the move, in one dialog. The list is the database's own read (`move-targets`): only Groups of the same course run that this
 * teacher manages, so nothing else is ever shown, not even disabled. The move sends the version that read gave; the database checks everything again.
 */
export function MoveStudent({ group, student, onClose, onMoved, onStale }: { group: StudyGroup; student: { userId: string; name: string }; onClose: () => void; onMoved: (moved: Moved, version: number | null) => void; onStale: () => void }) {
  const [read, setRead] = useState<Read>({ state: 'loading' });
  const [target, setTarget] = useState<string | null>(null);
  const [reason, setReason] = useState('');
  const outcome = useRef<{ result: GroupMoveResult; target: GroupMoveTarget } | null>(null);
  const { busy, error, run, clear } = useCommand(() => { const o = outcome.current; if (o) onMoved({ userId: student.userId, name: student.name, group: o.target.name, already: Boolean(o.result.already) }, typeof o.result.version === 'number' ? o.result.version : null); });
  const abort = useRef<AbortController | null>(null);
  const load = useCallback((quiet = false) => {
    abort.current?.abort();
    const controller = abort.current = new AbortController();
    if (!quiet) setRead({ state: 'loading' });
    groupCall<GroupMoveTargets>('view', group.id, { section: groupMoveSection, userId: student.userId }, null, controller.signal)
      .then(value => { setRead({ state: 'ready', value }); setTarget(chosen => value.rows.some(r => r.id === chosen && r.canMove) ? chosen : null); },
        e => { if (!isAbort(e)) setRead({ state: 'error', error: asError(e) }); });
  }, [group.id, student.userId]);
  useEffect(() => { load(); return () => abort.current?.abort(); }, [load]);

  if (read.state === 'loading') return <Loading label="tg.move.loading" className="h-40" />;
  if (read.state === 'error') {
    const changed = read.error.kind === 'changed';
    return <div className="d-stack-form">
      <GroupError kind={read.error.kind} unknownOutcome={false} onRetry={changed ? () => { onStale(); onClose(); } : () => load()} retryLabel={changed ? 'tg.reload' : 'tg.retry'} />
      <div className="d-dialog-footer"><Button type="button" data-close-move onClick={onClose}><L id="tg.move.cancel" /></Button></div>
    </div>;
  }
  const { rows, exams, student: who, group: source } = read.value;
  const chosen = rows.find(r => r.id === target) ?? null;
  const send = (e: React.FormEvent) => {
    e.preventDefault();
    if (!chosen || busy) return;
    const text = reason.trim();
    void run(async () => {
      try { outcome.current = { result: await groupCall<GroupMoveResult>('transfer', group.id, { userId: student.userId, targetGroupId: chosen.id, ...(text ? { reason: text } : {}) }, source.version), target: chosen }; }
      catch (x) { if (x instanceof GroupCallError && x.reason && staleAfter.includes(x.reason)) load(true); throw x; }
    });
  };
  return <form data-move-form onSubmit={send} noValidate className="d-stack-form">
    {!who.access
      ? <div role="alert" data-move-no-access className="d-alert"><p className="d-alert-text"><AlertCircle aria-hidden className="d-alert-icon" /><span><L id="tg.students.move_failed.no_access" values={{ name: isolate(who.name) }} /></span></p></div>
      : <>
        {exams.length > 0 && <div role="note" data-move-exam-warning className="d-notice d-notice--warning d-stack-xs">
          <div className="d-stack-xs">
            <p className="d-label"><L id="tg.move.exam_title" values={{ name: isolate(who.name) }} /></p>
            <ul className="d-stack-xs">{exams.map(x => <li key={x.id} data-move-exam={x.id} className="d-body"><bdi dir="auto" className="font-bold">{x.title}</bdi>{': '}<L id={x.tryInProgress ? 'tg.move.exam_try' : 'tg.move.exam_open'} values={{ name: isolate(who.name) }} /></li>)}</ul>
          </div>
        </div>}
        {rows.length === 0
          ? <p data-state="empty" data-move-none className="d-body"><L id="tg.move.none" values={{ name: isolate(who.name) }} /></p>
          : <Targets rows={rows} value={target} onChange={setTarget} />}
        {rows.length > 0 && <>
          <label className="d-field"><span className="d-field-label"><L id="tg.move.reason" /></span>
            <textarea data-move-reason dir="auto" rows={2} maxLength={1000} value={reason} disabled={busy} onChange={e => setReason(e.target.value)} aria-describedby="move-reason-hint" className="d-field-input d-textarea" />
          </label>
          <p id="move-reason-hint" className="d-meta"><L id="tg.move.reason_hint" /></p>
          <p data-move-effects className="d-meta"><L id="tg.move.effects" values={{ name: isolate(who.name) }} /></p>
        </>}
      </>}
    {error && <MoveError error={error} name={isolate(who.name)} onStale={() => { onStale(); onClose(); }} />}
    <div className="d-dialog-footer d-dialog-footer--sticky">
      <Button type="button" data-close-move disabled={busy} onClick={() => { clear(); onClose(); }}><L id="tg.move.cancel" /></Button>
      {who.access && rows.length > 0 && <Button type="submit" variant="primary" data-confirm-move disabled={busy || !chosen}>{busy && <Loader2 aria-hidden className="h-4 w-4 animate-spin" />}<L id="tg.move.submit" /></Button>}
    </div>
  </form>;
}

/** One of the Groups the student can go to. A radio group: Space or Enter chooses, the arrows move over the Groups that can take them, one tab stop. A Group that cannot (full, archived) says why and cannot be chosen. */
function Targets({ rows, value, onChange }: { rows: GroupMoveTarget[]; value: string | null; onChange: (id: string) => void }) {
  const label = useId(), usable = rows.filter(r => r.canMove);
  const first = value && usable.some(r => r.id === value) ? value : usable[0]?.id ?? null;
  const keys = (event: KeyboardEvent<HTMLElement>, at: string) => {
    if (!['ArrowRight', 'ArrowLeft', 'ArrowDown', 'ArrowUp'].includes(event.key) || usable.length === 0) return;
    event.preventDefault();
    const group = event.currentTarget.closest('[role="radiogroup"]'), rtl = group ? getComputedStyle(group).direction === 'rtl' : false;
    const forward = event.key === 'ArrowDown' || (event.key === 'ArrowRight') !== rtl && event.key !== 'ArrowUp';
    const from = Math.max(0, usable.findIndex(r => r.id === at)), next = usable[(from + (forward ? 1 : usable.length - 1)) % usable.length];
    onChange(next.id);
    group?.querySelector<HTMLElement>(`[data-move-target="${next.id}"]`)?.focus();
  };
  return <div className="d-stack-sm">
    <p id={label} className="d-label"><L id="tg.move.choose" /></p>
    <div role="radiogroup" aria-labelledby={label} data-move-targets className="d-choices">
      {rows.map(r => <Target key={r.id} row={r} selected={r.id === value} tab={r.id === first} onChoose={() => onChange(r.id)} onKeyDown={e => keys(e, r.id)} />)}
    </div>
  </div>;
}

function Target({ row, selected, tab, onChoose, onKeyDown }: { row: GroupMoveTarget; selected: boolean; tab: boolean; onChoose: () => void; onKeyDown: (e: KeyboardEvent<HTMLElement>) => void }) {
  const description = useId(), { t } = useLanguage(), blocked = !row.canMove;
  return <button type="button" role="radio" aria-checked={selected} aria-disabled={blocked || undefined} aria-describedby={description} tabIndex={tab ? 0 : -1} data-move-target={row.id} data-can-move={String(row.canMove)}
    onClick={() => { if (!blocked) onChoose(); }} onKeyDown={onKeyDown} className="d-choice">
    <span aria-hidden="true" className="d-choice-mark" />
    <span className="d-choice-text">
      <span className="d-choice-label d-wrap"><bdi dir="auto" data-move-name>{row.name}</bdi>
        {row.reason && <StatusPill tone={row.reason === 'full' ? 'warning' : 'neutral'} data-move-reason-pill={row.reason}><L id={row.reason === 'full' ? 'tg.move.full' : 'tg.move.archived'} /></StatusPill>}
        {row.examOpen && <StatusPill tone="info" data-move-exam-pill>{t('tg.move.exam_there')}</StatusPill>}
      </span>
      <span id={description} className="d-choice-description d-wrap">
        {row.mode === 'center' && row.location ? <bdi dir="auto" data-move-place>{row.location}</bdi> : <span data-move-place><ModeLabel mode={row.mode} /></span>}
        {' · '}
        <span data-move-next>{row.nextSessionAt ? <><L id="tg.card.next_short" /> <LocalDate value={row.nextSessionAt} options={sessionTime} /></> : <L id="tg.move.no_next" />}</span>
        {' · '}
        <span data-move-fill>{row.capacity ? <L id="tg.card.students_of" values={{ count: row.members, capacity: row.capacity }} /> : <L id="tg.card.students" values={{ count: row.members }} />}</span>
      </span>
    </span>
  </button>;
}

/** Why a move failed: the database's own reason when it gives one, otherwise the plain failure (a lost reply is an unknown outcome and offers Reload). It scrolls into view: in a long dialog it would otherwise sit below the visible part. */
function MoveError({ error, name, onStale }: { error: GroupCallError; name: string; onStale: () => void }) {
  const show = (el: HTMLDivElement | null) => el?.scrollIntoView?.({ block: 'nearest' });
  return <div ref={show} data-move-problem style={{ scrollMarginBlockEnd: 96 /* the sticky footer's height and a little air */ }}>{(() => {
    if (error.reason) return <div role="alert" data-state="error" data-move-error={error.reason} className="d-alert">
      <p className="d-alert-text"><AlertCircle aria-hidden className="d-alert-icon" /><span><L id={moveRefusalText[error.reason]} values={{ name }} /></span></p>
      {error.reason === 'changed' && <Button type="button" onClick={onStale}><L id="tg.reload" /></Button>}
    </div>;
    if (error.kind === 'changed') return <div role="alert" data-state="error" data-move-error="changed" className="d-alert">
      <p className="d-alert-text"><AlertCircle aria-hidden className="d-alert-icon" /><span><L id="tg.students.move_failed.changed" values={{ name }} /></span></p>
      <Button type="button" onClick={onStale}><L id="tg.reload" /></Button>
    </div>;
    return <GroupError kind={error.kind} unknownOutcome={error.status === null} onRetry={error.status === null ? onStale : undefined} retryLabel="tg.reload" />;
  })()}</div>;
}
