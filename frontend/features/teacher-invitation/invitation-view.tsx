'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { Globe } from 'lucide-react';
import EduLabsMark from '@/frontend/components/edulabs-mark';
import { Avatar } from '@/frontend/components/design/avatar';
import { Button as DButton, buttonClass } from '@/frontend/components/design/button';
import { Field as DField } from '@/frontend/components/design/field';
import { useLanguage } from '@/frontend/components/language-provider';
import { useFirebaseAuth } from '@/frontend/components/providers/firebase-auth-provider';
import { api } from '@/frontend/features/platform-admin/common';
import { accountRequest } from '@/frontend/lib/account';
import { clearInvitationToken, readInvitationToken, saveInvitationToken } from '@/frontend/lib/teacher-invitation-storage';
import { invitationFromHash, invitationPagePath } from '@/shared/invitation-link';
import type { AccountProfile } from '@/shared/contracts/account';
import type { InvitationPreview } from '@/shared/contracts/platform-provisioning';
import type { MessageKey } from '@/frontend/locales/messages';

type Phase =
 | { name: 'reading' }
 | { name: 'missing' }
 | { name: 'checking' }
 | { name: 'preview'; preview: InvitationPreview }
 | { name: 'accepting' }
 | { name: 'accepted' }
 | { name: 'unknown' }
 | { name: 'unreachable' };

const next = encodeURIComponent(invitationPagePath);
// An address inside Arabic text must keep its own left-to-right order.
const isolate = (value: string) => `\u2066${value}\u2069`;

/**
 * The invitation secret arrives in the URL fragment, is moved into short-lived browser storage so it survives the existing
 * sign-in / sign-up / Google / e-mail-verification flows, and is removed from the address bar. Every decision is made by the
 * server: this component only displays what the preview endpoint says and sends an explicit accept.
 */
export function TeacherInvitationView() {
 const { t, language, setLanguage } = useLanguage();
 const { user, loading, error, refresh, logout } = useFirebaseAuth();
 const [token, setToken] = useState<string | null>(null);
 const [storageNote, setStorageNote] = useState(false);
 const [phase, setPhase] = useState<Phase>({ name: 'reading' });
 const [busy, setBusy] = useState(false);
 const accepting = useRef(false);
 // The teacher's own name is collected here, before they accept, only when their account profile has none.
 const [profile, setProfile] = useState<AccountProfile | null>(null);
 const [profileFailed, setProfileFailed] = useState(false);
 const [names, setNames] = useState({ first: '', last: '' });
 const [nameState, setNameState] = useState<'idle' | 'saving' | 'invalid' | 'failed'>('idle');

 useEffect(() => {
  const fromLink = invitationFromHash(window.location.hash);
  if (fromLink) {
   const saved = saveInvitationToken(fromLink);
   setStorageNote(!saved);
   // Keep the fragment only when it could not be stored, so a reload does not lose the invitation.
   if (saved) window.history.replaceState(null, '', window.location.pathname);
   setToken(fromLink);
   setPhase({ name: 'checking' });
   return;
  }
  const stored = readInvitationToken();
  setToken(stored);
  setPhase(stored ? { name: 'checking' } : { name: 'missing' });
 }, []);

 const verified = !!user && user.emailVerified && !error;
 const check = useCallback(async (secret: string) => {
  setPhase({ name: 'checking' });
  const result = await api<InvitationPreview>('/api/teacher-invitations/preview', { method: 'POST', body: { token: secret } });
  if (!result.ok) { setPhase(result.status === 0 || result.status >= 500 ? { name: 'unreachable' } : { name: 'missing' }); return; }
  if (result.data.state === 'unavailable' || result.data.state === 'expired' || result.data.state === 'revoked') clearInvitationToken();
  setPhase({ name: 'preview', preview: result.data });
 }, []);

 useEffect(() => {
  if (token && verified && !loading && phase.name === 'checking') void check(token);
 }, [token, verified, loading, phase.name, check]);

 const loadProfile = useCallback(async () => {
  setProfileFailed(false);
  try { setProfile(await accountRequest('get')); } catch { setProfileFailed(true); }
 }, []);
 useEffect(() => {
  if (verified && !loading && !profile && !profileFailed) void loadProfile();
 }, [verified, loading, profile, profileFailed, loadProfile]);
 // Offer the sign-in provider's name as a starting point; the teacher confirms or changes it.
 useEffect(() => {
  if (!profile || profile.first_name.trim() || profile.last_name.trim() || !user?.displayName) return;
  const [first = '', ...rest] = user.displayName.trim().split(/\s+/);
  setNames((current) => (current.first || current.last ? current : { first, last: rest.join(' ') }));
 }, [profile, user?.displayName]);
 const needsName = !!profile && !(profile.first_name.trim() && profile.last_name.trim());

 async function saveName(event: React.FormEvent) {
  event.preventDefault();
  const first = names.first.trim(), last = names.last.trim();
  if (!profile || !first || !last || first.length > 60 || last.length > 60) { setNameState('invalid'); return; }
  setNameState('saving');
  try {
   const saved = await accountRequest('save', profile.revision, { firstName: first, lastName: last, completeOnboarding: true });
   setProfile(saved); setNameState('idle');
  } catch {
   // The profile may have changed elsewhere (for example in the account dialog): read it again so the next save uses its revision.
   await loadProfile(); setNameState('failed');
  }
 }

 async function accept() {
  if (!token || accepting.current) return;
  accepting.current = true; setBusy(true); setPhase({ name: 'accepting' });
  const result = await api<{ organizationId: string }>('/api/teacher-invitations/accept', { method: 'POST', body: { token } });
  accepting.current = false; setBusy(false);
  if (result.ok) { clearInvitationToken(); setPhase({ name: 'accepted' }); return; }
  // A network failure or server error may hide a successful acceptance: never resend, only look again.
  if (result.status === 0 || result.status >= 500) { setPhase({ name: 'unknown' }); return; }
  await check(token);
 }

 async function recheck() {
  if (!token) return;
  setBusy(true);
  try { await refresh(); } catch { /* the preview below reports the verified state */ }
  setBusy(false);
  setPhase({ name: 'checking' });
 }

 function Notice({ title, text, tone = 'info', working = false, action }: { title: MessageKey; text: MessageKey; tone?: 'info' | 'warn' | 'error'; working?: boolean; action?: React.ReactNode }) {
  return <div data-invitation-state={title} className="d-stack-lg">
   <header className="d-auth-head">
    <h1 id="ti-title" className="d-title">{t(title)}</h1>
    <p role={tone === 'info' ? 'status' : 'alert'} className="d-auth-sub">{t(text)}</p>
   </header>
   {working ? <p className="d-meta text-center" aria-busy="true">{t('ti.please_wait')}</p> : null}
   {action ? <div className="d-auth-actions">{action}</div> : null}
  </div>;
 }
 const verifyAction = <DButton variant="primary" size="lg" block disabled={busy} onClick={() => void recheck()}>{t('ti.verify.done')}</DButton>;
 const home = <Link href="/home" className={buttonClass('secondary', { size: 'lg', block: true })}>{t('ti.open_home')}</Link>;

 function body() {
  if (phase.name === 'reading' || (phase.name !== 'missing' && loading)) return <Notice title="ti.checking.title" text="ti.checking.text" working />;
  if (phase.name === 'missing') return <Notice title="ti.missing.title" text="ti.missing.text" tone="warn" action={home} />;
  if (!user) {
   return <div data-invitation-state="sign-in" className="d-stack-lg">
    <header className="d-auth-head"><h1 id="ti-title" className="d-title">{t('ti.signin.title')}</h1><p className="d-auth-sub">{t('ti.signin.text')}</p></header>
    <div className="d-auth-actions">
     <Link href={`/sign-in?next=${next}`} className={buttonClass('primary', { size: 'lg', block: true })}>{t('ti.signin.sign_in')}</Link>
     <Link href={`/sign-up?next=${next}`} className={buttonClass('secondary', { size: 'lg', block: true })}>{t('ti.signin.sign_up')}</Link>
    </div>
    <p className="d-meta text-center">{t('ti.signin.same_email')}</p>
   </div>;
  }
  if (!user.emailVerified) return <Notice title="ti.verify.title" text="ti.verify.text" tone="warn" action={verifyAction} />;
  if (phase.name === 'unreachable') return <Notice title="ti.unreachable.title" text="ti.unreachable.text" tone="error" action={<DButton variant="primary" size="lg" block onClick={() => token && void check(token)}>{t('ti.retry')}</DButton>} />;
  if (phase.name === 'unknown') return <Notice title="ti.unknown.title" text="ti.unknown.text" tone="warn" action={<DButton variant="primary" size="lg" block disabled={busy} onClick={() => token && void check(token)}>{t('ti.check_status')}</DButton>} />;
  if (phase.name === 'accepted') return success(false);
  if (phase.name === 'checking' || phase.name === 'accepting') return <Notice title={phase.name === 'accepting' ? 'ti.accepting.title' : 'ti.checking.title'} text="ti.checking.text" working />;
  const p = phase.preview;
  if (p.state === 'used') return p.acceptedByMe ? success(true) : <Notice title="ti.used.title" text="ti.used.text" tone="warn" action={home} />;
  if (p.state === 'expired') return <Notice title="ti.expired.title" text="ti.expired.text" tone="warn" />;
  if (p.state === 'revoked') return <Notice title="ti.revoked.title" text="ti.revoked.text" tone="warn" />;
  if (p.state === 'unavailable') return <Notice title="ti.unavailable.title" text="ti.unavailable.text" tone="warn" />;
  if (!p.emailVerified) return <Notice title="ti.verify.title" text="ti.verify.text" tone="warn" action={verifyAction} />;
  if (!p.emailMatches) {
   return <div data-invitation-state="wrong-email" className="d-stack-lg">
    <header className="d-auth-head"><h1 id="ti-title" className="d-title">{t('ti.wrong.title')}</h1><p role="alert" className="d-auth-sub">{t('ti.wrong.text', { email: isolate(p.maskedEmail ?? '') })}</p></header>
    <DButton variant="primary" size="lg" block onClick={() => void logout().catch(() => window.location.assign('/sign-in'))}>{t('ti.wrong.switch')}</DButton>
   </div>;
  }
  if (profileFailed) return <Notice title="ti.unreachable.title" text="ti.unreachable.text" tone="error" action={<DButton variant="primary" size="lg" block onClick={() => void loadProfile()}>{t('ti.retry')}</DButton>} />;
  if (!profile) return <Notice title="ti.checking.title" text="ti.name.loading" working />;
  if (needsName) {
   return <div data-invitation-state="name" className="d-stack-lg">
    <header className="d-auth-head"><h1 id="ti-title" className="d-title">{t('ti.name.title')}</h1><p className="d-auth-sub">{t('ti.name.text')}</p></header>
    <form onSubmit={(event) => void saveName(event)} noValidate className="d-auth-fields">
     <DField id="ti-first-name" label={t('ti.name.first')} autoComplete="given-name" maxLength={60} value={names.first} onChange={(e) => setNames({ ...names, first: e.target.value })} error={nameState === 'invalid' && !names.first.trim() ? t('ti.name.invalid') : undefined} />
     <DField id="ti-last-name" label={t('ti.name.last')} autoComplete="family-name" maxLength={60} value={names.last} onChange={(e) => setNames({ ...names, last: e.target.value })} error={nameState === 'invalid' && !names.last.trim() ? t('ti.name.invalid') : undefined} />
     {nameState === 'failed' ? <p role="alert" className="d-field-error">{t('ti.name.failed')}</p> : null}
     <DButton variant="primary" size="lg" block type="submit" disabled={nameState === 'saving'} aria-busy={nameState === 'saving'}>{t('ti.name.save')}</DButton>
    </form>
   </div>;
  }
  const fullName = `${profile.first_name} ${profile.last_name}`.trim() || user.displayName || '';
  return <div data-invitation-state="valid" className="d-stack-lg">
   <header className="d-auth-head">
    <h1 id="ti-title" className="d-title">{t('ti.valid.title')}</h1>
    <p className="d-auth-sub">{t('ti.valid.text')}</p>
   </header>
   <div className="d-invite-user">
    <div className="d-invite-user-head">
     <Avatar id={user.uid} name={fullName} tone={1} />
     <div className="d-row-body">
      <span className="d-label"><bdi dir="auto">{fullName}</bdi></span>
      <span className="d-meta"><bdi dir="ltr">{user.email ?? p.maskedEmail ?? ''}</bdi></span>
     </div>
    </div>
    <button type="button" className="d-auth-textlink d-invite-switch" onClick={() => void logout().catch(() => window.location.assign('/sign-in'))}>{t('ti.wrong.switch')}</button>
   </div>
   <div className="d-invite-facts">
    <div className="d-invite-fact"><span className="d-meta">{t('th.nav.staff')}</span><span className="d-label">EduLabs</span></div>
    <div className="d-invite-fact"><span className="d-meta">{t('settings.email_address')}</span><span className="d-label"><bdi dir="ltr">{isolate(p.maskedEmail ?? '')}</bdi></span></div>
   </div>
   <DButton variant="primary" size="lg" block disabled={busy} onClick={() => void accept()}>{t('ti.accept')}</DButton>
   <p className="d-auth-foot"><Link href="/home" className="d-auth-textlink">{t('ti.open_home')}</Link></p>
  </div>;
 }
 function success(again: boolean) {
  return <div data-invitation-state="accepted" className="d-stack-lg">
   <header className="d-auth-head">
    <h1 id="ti-title" className="d-title">{t(again ? 'ti.success.again_title' : 'ti.success.title')}</h1>
    <p role="status" className="d-auth-sub">{t('ti.success.text')}</p>
   </header>
   <Link href="/teacher/courses" className={buttonClass('primary', { size: 'lg', block: true })}>{t('ti.success.open')}</Link>
  </div>;
 }

 return <div data-auth-surface data-teacher-invitation className="d-auth-wrap">
  <button type="button" className="d-auth-lang d-focus" onClick={() => setLanguage(language === 'ar' ? 'en' : 'ar')}><Globe aria-hidden className="h-4 w-4" /><span>{language === 'ar' ? 'English' : 'العربية'}</span></button>
  <main className="d-auth">
   <div className="d-auth-top">
    <EduLabsMark grow lightShadowOnly className="h-14 w-14" />
    <span className="d-auth-word">EduLabs</span>
   </div>
   {body()}
   {storageNote ? <p role="note" className="d-notice d-notice--warning">{t('ti.storage_note')}</p> : null}
  </main>
 </div>;
}
