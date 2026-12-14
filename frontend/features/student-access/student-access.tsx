'use client';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import Link from 'next/link';
import { ShieldCheck } from 'lucide-react';
import EduLabsMark from '@/frontend/components/edulabs-mark';
import { Button, buttonClass } from '@/frontend/components/design/button';
import { DesignSkeleton } from '@/frontend/components/design/skeleton';
import { StatusPill, type Tone } from '@/frontend/components/design/status-pill';
import { useLanguage } from '@/frontend/components/language-provider';
import type { MessageKey } from '@/frontend/locales/messages';
import { administer } from '@/frontend/lib/student-administration';
import type { AccessDetails } from '@/shared/contracts/student-administration';
import { linkIsUnusable } from '@/shared/join-failure';

/**
 * A student's way into a course (claude/join-page-01). With a token: the join page a teacher's "Invite students" link opens (/join/<token>),
 * on the sign-in page's card. Without one: My requests (/access), inside the student shell. The behaviour is the retired StudentAccess
 * component's, unchanged: inspect the link, then accept (invite) or request (request link) with one requestId per attempt, so a double tap
 * is one request; Refresh status; Previous and More, 25 at a time.
 */
export function StudentAccess({ token }: { token?: string }) {
  return <StudentAccessState key={token ?? 'requests'} token={token} />;
}

type Request = { id: string; status: string; offering_name: string; organization_name: string };
const resultWords: Record<string, MessageKey> = { active: 'join.granted', rejected: 'join.rejected', approved: 'join.approved' };
const statusTone: Record<string, Tone> = { pending: 'warning', approved: 'success', rejected: 'danger' };
const PAGE = 25;

function StudentAccessState({ token }: { token?: string }) {
  const { t } = useLanguage(), text = useRef(t); text.current = t;
  const [details, setDetails] = useState<AccessDetails | null>(null), [error, setError] = useState(''), [busy, setBusy] = useState(false), [status, setStatus] = useState<MessageKey | ''>('');
  const [profileId, setProfileId] = useState(''), [page, setPage] = useState(0), [loading, setLoading] = useState(true), [refresh, setRefresh] = useState(0);
  const [requests, setRequests] = useState<Request[]>([]), operation = useRef(false), request = useRef<string | null>(null);
  const action = useRef<HTMLButtonElement>(null), result = useRef<HTMLParagraphElement>(null), focusResult = useRef(false), keepResult = useRef(false);

  useEffect(() => {
    let active = true;
    // The re-read that follows an answer keeps its result line on screen; every other read starts clean.
    setLoading(true); setError(''); if (!keepResult.current) setStatus(''); keepResult.current = false; setDetails(null); setRequests([]); setProfileId('');
    const load = token
      ? administer<AccessDetails>('inspect', { token }).then(v => { if (active) setDetails(v); })
      : administer<{ profileId: string; rows: Request[] }>('mine', { page }).then(v => { if (active) { setRequests(v.rows); setProfileId(v.profileId); } });
    // The link failure is one sentence that never says which reason applied; any other failure offers Retry.
    void load.catch(e => { if (active) setError(token && linkIsUnusable(e)?text.current('join.link_failed'):text.current('join.failed')); }).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [token, page, refresh]);

  // Focus: on the action once the link is read, then on the result line after it.
  useEffect(() => {
    if (loading) return;
    if (focusResult.current && (status || error)) { focusResult.current = false; (result.current ?? document.querySelector<HTMLElement>('[data-access-error]'))?.focus(); return; }
    if (details && !status) action.current?.focus();
  }, [loading, details, status, error]);

  async function submit() {
    if (!details || !token || operation.current || loading || error) return;
    operation.current = true; setBusy(true); setError('');
    request.current ??= crypto.randomUUID();
    try {
      const r = await administer<{ status: string }>(details.kind === 'invite' ? 'accept' : 'request', { token }, { requestId: request.current });
      setStatus(resultWords[r.status] ?? 'join.pending'); focusResult.current = true; keepResult.current = true;
      setRefresh(v => v + 1);
    } catch (e) { focusResult.current = true; setError(linkIsUnusable(e)?text.current('join.link_failed'):text.current('join.failed')); }
    finally { operation.current = false; setBusy(false); }
  }
  const again = () => setRefresh(v => v + 1);

  const body = <>
    {loading && <div data-state="loading" className="d-stack-sm"><p role="status" className="d-meta">{t(token ? 'join.loading' : 'access.loading')}</p><DesignSkeleton className="h-6 w-2/3" /><DesignSkeleton className="h-11 w-full" /></div>}
    {error && <div role="alert" tabIndex={-1} data-access-error data-state="error" className="d-notice d-auth-message d-stack-sm">
      <p className="m-0">{error}</p>
      <Button data-access-retry disabled={busy} onClick={again}>{t('access.retry')}</Button>
    </div>}
    {status && <div className="d-stack-sm"><p ref={result} tabIndex={-1} role="status" data-access-result={status} className="d-notice d-auth-message m-0">{t(status)}</p>
      {(status === 'join.granted' || status === 'join.approved') && <Link href="/home" data-access-start className={buttonClass('primary', { size: 'lg', block: true })}>{t('access.home')}</Link>}</div>}
    {!loading && !error && (token ? details && <Details details={details} settled={Boolean(status)} busy={busy} action={action} onSubmit={() => void submit()} /> : <Requests profileId={profileId} requests={requests} />)}
    {!loading && !error && !token && <div className="d-actions" data-access-pager>
      <Button data-access-previous disabled={busy || !page} onClick={() => setPage(page - 1)}>{t('access.previous')}</Button>
      <Button data-access-more disabled={busy || requests.length < PAGE} onClick={() => setPage(page + 1)}>{t('access.more')}</Button>
    </div>}
    <div className="d-actions" data-access-links>
      <Button variant="tertiary" data-access-refresh disabled={loading || busy} onClick={again}>{t('access.refresh')}</Button>
      <Link href="/home" className={buttonClass('tertiary')}>{t('access.home')}</Link>
      {token && <Link href="/access" className={buttonClass('tertiary')}>{t('access.my_requests')}</Link>}
    </div>
  </>;

  return token ? <JoinCard busy={loading}>{body}</JoinCard>
    : <section aria-busy={loading} data-student-access="requests" className="d-card d-card--pad d-stack mx-auto w-full max-w-2xl">
      <h1 className="d-title">{t('access.title')}</h1>
      {body}
    </section>;
}

/** The sign-in page's card: the brand beside the content, in both looks and both languages. */
function JoinCard({ busy, children }: { busy: boolean; children: ReactNode }) {
  const { t } = useLanguage();
  return <section aria-busy={busy} data-auth-surface data-student-access="join" className="d-card d-auth">
    <div className="d-auth-aside">
      <div className="d-auth-brand"><EduLabsMark grow lightShadowOnly className="h-12 w-12" /><span className="d-auth-word">EduLabs</span></div>
      <div className="d-auth-pitch"><EduLabsMark lightShadowOnly grow className="mx-auto h-48 w-48" /></div>
      <p className="d-auth-note"><ShieldCheck className="h-4 w-4 shrink-0" />{t('join.aside')}</p>
    </div>
    <div className="d-auth-main">
      <header className="d-auth-head"><h1 className="d-title">{t('join.title')}</h1></header>
      {children}
    </div>
  </section>;
}

function Details({ details, settled, busy, action, onSubmit }: { details: AccessDetails; settled: boolean; busy: boolean; action: React.RefObject<HTMLButtonElement>; onSubmit: () => void }) {
  const { t } = useLanguage();
  const invite = details.kind === 'invite';
  return <div data-access-details={details.kind} className="d-stack">
    <dl className="d-dl">
      <div><dt>{t('join.space')}</dt><dd data-access-space className="d-wrap"><bdi dir="auto">{details.organization}</bdi></dd></div>
      <div><dt>{t('join.course')}</dt><dd data-access-course className="d-wrap"><bdi dir="auto">{details.name}</bdi></dd></div>
    </dl>
    {/* After an answer the result line above says what happened; the state line would only repeat it. */}
    {settled ? null : details.enrolled ? <p data-access-state="enrolled" className="d-body">{t('join.enrolled')}</p>
      : !invite && details.requestStatus && details.requestStatus !== 'rejected' ? <p data-access-state={details.requestStatus} className="d-body">{t(details.requestStatus === 'approved' ? 'join.approved_closed' : 'join.pending')}</p>
      // A3-03: a turned-down student can ask again with the same link; the teacher then decides again. The reason is not shown to the student (A3-11).
      : !invite && details.requestStatus === 'rejected' ? <div data-access-state="rejected" className="d-stack-sm">
        <p className="d-body">{t('join.rejected')}</p>
        <Button ref={action} variant="primary" size="lg" block data-access-action="request-again" aria-busy={busy || undefined} disabled={busy} onClick={onSubmit}>{busy ? t('join.sending') : t('join.ask_again')}</Button>
      </div>
      : <div className="d-stack-sm">
        <p className="d-auth-sub">{t(invite ? 'join.invite_hint' : 'join.request_hint')}</p>
        <Button ref={action} variant="primary" size="lg" block data-access-action={invite ? 'accept' : 'request'} aria-busy={busy || undefined} disabled={busy} onClick={onSubmit}>{busy ? t('join.sending') : t(invite ? 'join.accept' : 'join.request')}</Button>
      </div>}
  </div>;
}

function Requests({ profileId, requests }: { profileId: string; requests: Request[] }) {
  const { t } = useLanguage();
  return <div className="d-stack">
    <p className="d-body">{t('access.ask')}</p>
    <div className="d-stack-xs">
      <p data-access-profile className="d-meta d-wrap-all">{t('access.profile', { id: profileId })}</p>
      <p className="d-meta">{t('access.profile_hint')}</p>
    </div>
    {requests.length ? <ul aria-label={t('access.list')} className="d-list d-stack-sm">
      {requests.map(r => <li key={r.id} data-request={r.id} data-request-status={r.status} className="d-card d-card--pad d-stack-xs">
        <span className="d-label d-wrap"><bdi dir="auto">{r.organization_name}</bdi> · <bdi dir="auto">{r.offering_name}</bdi></span>
        <span><StatusPill tone={statusTone[r.status] ?? 'neutral'}>{statusTone[r.status] ? t(`access.status.${r.status}` as MessageKey) : r.status}</StatusPill></span>
      </li>)}
    </ul> : <p className="d-meta">{t('access.none')}</p>}
  </div>;
}
