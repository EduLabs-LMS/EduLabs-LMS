'use client';

import { useRef, useState, type FormEvent } from 'react';
import { Loader2, Plus, RefreshCw } from 'lucide-react';
import { useLanguage } from '@/frontend/components/language-provider';
import { Badge, Banner, Button, Card, CardBody, CardHead, Field, Input, Page, PageHeader } from '@/frontend/design-system';
import type { MessageKey } from '@/frontend/locales/messages';
import type { SupportHelper, SupportHelperAction, SupportHelperChange, SupportHelperList } from '@/shared/contracts/platform-support';
import { api, reasonMessage } from './common';

const path = '/api/platform-admin/support-helpers';
type Notice = { tone: 'ok' | 'warn' | 'error'; key: MessageKey };

/**
 * EduLabs' own support helpers. Both writes can be repeated without harm (the database changes nothing the second time), so after a reply that never
 * arrived the list is simply read again and the administrator sees what happened.
 */
export function SupportHelpersView({ initial }: { initial: SupportHelperList | null }) {
 const { t } = useLanguage();
 const [data, setData] = useState(initial);
 const [failed, setFailed] = useState<MessageKey | null>(initial ? null : 'pa.err.unavailable');
 const [email, setEmail] = useState('');
 const [emailError, setEmailError] = useState<MessageKey | null>(null);
 const [notice, setNotice] = useState<Notice | null>(null);
 const [confirm, setConfirm] = useState<string | null>(null);
 const [busy, setBusy] = useState<string | null>(null); // 'add', 'list' or the person being removed
 const inflight = useRef(false);

 async function read() {
  const out = await api<SupportHelperList>(path);
  if (out.ok) { setData(out.data); setFailed(null); } else setFailed(out.reason === 'network' ? 'pa.err.network' : reasonMessage(out.reason));
 }
 async function refresh() { setBusy('list'); await read(); setBusy(null); }

 async function change(body: SupportHelperAction, key: string): Promise<boolean> {
  if (inflight.current) return false; // a second click while a request is running does nothing
  inflight.current = true; setBusy(key); setNotice(null); setEmailError(null); setConfirm(null);
  const out = await api<SupportHelperChange>(path, { method: 'POST', body });
  if (out.ok) setNotice({ tone: 'ok', key: body.action === 'remove' ? 'pa.support.removed' : out.data.changed ? 'pa.support.added' : 'pa.support.already' });
  else if (out.reason === 'network') setNotice({ tone: 'warn', key: 'pa.support.unknown' });
  else if (body.action === 'add' && ['invalid', 'no_account', 'account_not_ready'].includes(out.reason)) setEmailError(out.reason === 'invalid' ? 'pa.support.email_invalid' : reasonMessage(out.reason));
  else setNotice({ tone: 'error', key: reasonMessage(out.reason) });
  if (out.ok || out.reason === 'network') await read();
  inflight.current = false; setBusy(null);
  return out.ok;
 }
 async function add(event: FormEvent) {
  event.preventDefault();
  const value = email.trim();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(value)) { setEmailError('pa.support.email_invalid'); return; }
  if (await change({ action: 'add', email: value }, 'add')) setEmail('');
 }
 const label = (helper: SupportHelper) => helper.name || helper.email || t('pa.support.no_name');

 return <Page layout="regular">
  <PageHeader title={t('pa.support.title')} intro={t('pa.support.intro')} actions={
   <Button onClick={() => void refresh()} disabled={busy !== null} aria-busy={busy === 'list'}>
    {busy === 'list' ? <Loader2 size={16} className="eds-spin" aria-hidden="true" /> : <RefreshCw size={16} aria-hidden="true" />}{t('pa.action.refresh')}
   </Button>} />
  {notice ? <Banner tone={notice.tone} role={notice.tone === 'ok' ? 'status' : 'alert'}>{t(notice.key)}</Banner> : null}
  {failed ? <Banner tone="error" role="alert"><span>{t(failed)}</span><Button size="sm" onClick={() => void refresh()} disabled={busy !== null}>{t('pa.action.retry')}</Button></Banner> : null}
  <Card labelledBy="pa-sh-add">
   <CardHead id="pa-sh-add" title={t('pa.support.add_title')} />
   <CardBody>
    <form onSubmit={(event) => void add(event)} noValidate className="pa-form" data-add-helper>
     <Field id="pa-helper-email" label={t('pa.support.email')} hint={t('pa.support.email_hint')} error={emailError ? t(emailError) : undefined}>
      <Input type="email" dir="ltr" autoComplete="off" maxLength={254} value={email} onChange={(event) => { setEmail(event.target.value); setEmailError(null); }} />
     </Field>
     <div className="eds-actions"><Button type="submit" variant="primary" disabled={busy !== null} aria-busy={busy === 'add'}>
      {busy === 'add' ? <Loader2 size={16} className="eds-spin" aria-hidden="true" /> : <Plus size={16} aria-hidden="true" />}{t('pa.support.add')}
     </Button></div>
    </form>
   </CardBody>
  </Card>
  {data && data.items.length === 0 ? <Card><div className="eds-empty"><strong>{t('pa.support.empty_title')}</strong><span>{t('pa.support.empty_body')}</span></div></Card> : null}
  {data && data.items.length > 0 ? <Card>
   <div className="eds-table-wrap">
    <table className="eds-table">
     <caption className="eds-sr">{t('pa.support.title')}</caption>
     <thead><tr><th scope="col">{t('pa.support.col_name')}</th><th scope="col">{t('pa.support.col_email')}</th><th scope="col">{t('pa.support.col_change')}</th></tr></thead>
     <tbody>{data.items.map((helper) => <tr key={helper.userId} data-helper={helper.userId}>
      <td data-label={t('pa.support.col_name')}><span className="eds-strong" dir="auto">{helper.name || t('pa.support.no_name')}</span>{helper.accountActive ? null : <> <Badge tone="off">{t('pa.support.suspended')}</Badge></>}</td>
      <td data-label={t('pa.support.col_email')}>{helper.email ? <bdi dir="ltr">{helper.email}</bdi> : '—'}</td>
      <td data-label={t('pa.support.col_change')}>{confirm === helper.userId
       ? <span className="eds-actions" role="group" aria-label={t('pa.support.remove_confirm', { name: label(helper) })}>
        <span>{t('pa.support.remove_confirm', { name: label(helper) })}</span>
        <Button variant="danger" size="sm" autoFocus disabled={busy !== null} onClick={() => void change({ action: 'remove', userId: helper.userId }, helper.userId)}>{t('pa.support.remove_yes')}</Button>
        <Button size="sm" disabled={busy !== null} onClick={() => setConfirm(null)}>{t('pa.action.cancel')}</Button>
       </span>
       : <Button size="sm" disabled={busy !== null} aria-busy={busy === helper.userId} aria-label={t('pa.action.remove', { name: label(helper) })} onClick={() => { setConfirm(helper.userId); setNotice(null); }}>
        {busy === helper.userId ? <Loader2 size={14} className="eds-spin" aria-hidden="true" /> : null}{t('pa.support.remove')}</Button>}</td>
     </tr>)}</tbody>
    </table>
   </div>
  </Card> : null}
 </Page>;
}
