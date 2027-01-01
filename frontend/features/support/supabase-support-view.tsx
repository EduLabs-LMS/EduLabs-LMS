'use client';
import { L, useLanguage } from '@/frontend/components/language-provider';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { AlertCircle, Loader2, MessageCircle, Send } from 'lucide-react';
import { Button } from '@/frontend/components/design/button';
import { Select } from '@/frontend/components/design/controls';
import { Dialog } from '@/frontend/components/design/dialog';
import { Field, SearchField } from '@/frontend/components/design/field';
import { Icon } from '@/frontend/components/design/icon';
import { PageHeader } from '@/frontend/components/design/page-header';
import { DesignSkeleton } from '@/frontend/components/design/skeleton';
import { StatusPill } from '@/frontend/components/design/status-pill';
import { communicate } from '@/frontend/lib/communications';
import type { SupportDetail, SupportTicket } from '@/shared/contracts/communications';
import type { TicketStatus } from '@/shared/support';

const STATUS_TONE: Record<TicketStatus, 'warning' | 'info' | 'success'> = {
  OPEN: 'warning',
  IN_PROGRESS: 'info',
  RESOLVED: 'success',
};

function TicketStatusPill({ status }: { status: TicketStatus }) {
  return (
    <StatusPill tone={STATUS_TONE[status] ?? 'neutral'}>
      <L id={status === 'OPEN' ? 'support.open' : status === 'IN_PROGRESS' ? 'support.inProgress' : 'support.resolved'} />
    </StatusPill>
  );
}

export function SupabaseSupportView() {
  const { language, t } = useLanguage();
  const date = (v: string) => new Date(v).toLocaleString(language, { dateStyle: 'medium', timeStyle: 'short' });
  const params = useSearchParams();
  const [rows, setRows] = useState<SupportTicket[]>([]);
  const [detail, setDetail] = useState<SupportDetail | null>(null);
  const [page, setPage] = useState(0);
  const [messagePage, setMessagePage] = useState(0);
  const [filter, setFilter] = useState('ALL');
  const [search, setSearch] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState(false);
  const [orgs, setOrgs] = useState<{ id: string; name: string }[]>([]);
  const [org, setOrg] = useState('');
  const [category, setCategory] = useState('website');
  const [subject, setSubject] = useState('');
  const [text, setText] = useState('');
  // Reuse the same request after a network failure; a new payload gets a new ID.
  const pending = useRef<{ fingerprint: string; id: string; version?: number } | null>(null);

  const load = useCallback(async () => {
    setError('');
    setLoading(true);
    try {
      const r = await communicate<{ rows: SupportTicket[] }>('support', 'list', { page, filter, search });
      setRows(r.rows);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  }, [page, filter, search]);

  const openTicket = useCallback(async (id: string, p = 0) => {
    setError('');
    try {
      setDetail(await communicate<SupportDetail>('support', 'get', { page: p }, { id }));
      setMessagePage(p);
    } catch (e) {
      if ([401, 403].includes((e as { status?: number }).status ?? 0)) {
        setDetail(null);
        setRows([]);
      }
      setError((e as Error).message);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);
  useEffect(() => {
    void communicate<{ id: string; name: string }[]>('support', 'organizations')
      .then(setOrgs)
      .catch(e => setError((e as Error).message));
  }, []);
  useEffect(() => {
    const id = params.get('ticket');
    if (id && /^[a-f0-9-]{36}$/i.test(id)) void openTicket(id);
  }, [params, openTicket]);

  const activeTicketId = detail?.ticket.id;
  useEffect(() => {
    if (!activeTicketId) return;
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') void openTicket(activeTicketId, messagePage);
    }, 15000);
    return () => clearInterval(timer);
  }, [activeTicketId, messagePage, openTicket]);

  async function command(action: string, data: unknown) {
    const fingerprint = JSON.stringify({ action, data, id: detail?.ticket.id });
    if (pending.current?.fingerprint !== fingerprint) {
      pending.current = { fingerprint, id: crypto.randomUUID(), version: detail?.ticket.version };
    }
    setBusy(true);
    setError('');
    try {
      const r = await communicate<{ id: string }>('support', action, data, {
        id: action === 'create' ? null : detail?.ticket.id,
        version: pending.current.version,
        requestId: pending.current.id,
      });
      pending.current = null;
      setText('');
      setSubject('');
      setOpen(false);
      await openTicket(r.id);
      await load();
    } catch (e) {
      if ((e as { status?: number }).status === 409) pending.current = null;
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const showListPager = page > 0 || rows.length >= 25;
  const showMsgPager = Boolean(detail && (messagePage > 0 || detail.messages.length >= 25));

  return (
    <div data-support-page className="d-page d-stack-lg">
      {!detail && (
        <PageHeader
          title={<L id="navigation.support" />}
          primary={{
            key: 'new-ticket',
            label: <><Icon name="plus" size={18} /><L id="support.new_ticket" /></>,
            onClick: () => { setText(''); setSubject(''); setOpen(true); },
            data: { 'data-new-ticket': '' },
          }}
        />
      )}

      {error && (
        <div role="alert" data-state="error" className="d-alert">
          <p className="d-alert-text"><AlertCircle aria-hidden className="d-alert-icon" /><L text={error} /></p>
          <Button variant="secondary" onClick={() => detail ? void openTicket(detail.ticket.id, messagePage) : void load()}>
            <L id="support.retry_refresh" />
          </Button>
        </div>
      )}

      {detail ? (
        <div key={detail.ticket.id} className="d-view-swap d-stack-lg d-stretch">
          <div className="d-hw-top">
            <Button variant="tertiary" className="d-back" onClick={() => { setDetail(null); setText(''); }}>
              <Icon name="back" size={16} />
              <L id="support.back_to_tickets" />
            </Button>
          </div>

          <section className="d-hw-card d-stack-sm">
            <div className="d-hw-qhead">
              <h1 className="d-title d-wrap"><bdi dir="auto">{detail.ticket.subject}</bdi></h1>
              <TicketStatusPill status={detail.ticket.status} />
            </div>
            <p className="d-meta">
              <L id="support.opened" /> {date(detail.ticket.created_at)} <L id="support.updated" /> {date(detail.ticket.updated_at)}
            </p>
            {detail.ticket.response_due_at && detail.ticket.status !== 'RESOLVED' && (
              <p className="d-meta d-support-due">
                <L id="support.response_due" /> {date(detail.ticket.response_due_at)}
                {Date.parse(detail.ticket.response_due_at) < Date.now() && <L id="support.overdueSuffix" />}
              </p>
            )}
            <div className="d-support-actions">
              {(['OPEN', 'IN_PROGRESS', 'RESOLVED'] as const)
                .filter(s => detail.staff || s !== 'IN_PROGRESS')
                .map(status => (
                  <Button
                    key={status}
                    variant="secondary"
                    disabled={busy || status === detail.ticket.status}
                    onClick={() => void command('status', { status })}
                  >
                    <L text={status === 'OPEN' ? 'Reopen' : status === 'RESOLVED' ? 'Close ticket' : 'In Progress'} />
                  </Button>
                ))}
            </div>
            {detail.staff && (
              <label className="d-field d-support-assign">
                <span className="d-field-label"><L id="support.assigned_to" /></span>
                <Select
                  value={detail.ticket.assigned_to ?? ''}
                  disabled={busy}
                  onChange={v => void command('assign', { userId: v || null })}
                  options={[
                    { value: '', label: <L id="support.unassigned" /> },
                    ...detail.assignees.map(a => ({ value: a.id, label: a.name })),
                  ]}
                />
              </label>
            )}
          </section>

          <section aria-label={t('support.ticket_messages')} className="d-hw-card d-stack-sm">
            {detail.messages.length === 0 ? (
              <p className="d-meta"><L id="support.no_messages_on_this_page" /></p>
            ) : (
              <div className="d-support-thread">
                {[...detail.messages].reverse().map(m => (
                  <div key={m.id} className={m.mine ? 'd-support-msg d-support-msg--mine' : 'd-support-msg'}>
                    <p className="d-meta d-support-msg-head">
                      <span className="d-label">{m.sender_name}{m.staff && <L id="support.staffSuffix" />}</span>
                      <span>{date(m.created_at)}</span>
                    </p>
                    <p dir="auto" className="d-body d-pre d-wrap">{m.body}</p>
                  </div>
                ))}
              </div>
            )}
            {showMsgPager && (
              <div className="d-pager">
                <Button variant="secondary" disabled={messagePage === 0} onClick={() => void openTicket(detail.ticket.id, messagePage - 1)}>
                  <L id="support.newer_messages" />
                </Button>
                <Button variant="secondary" disabled={detail.messages.length < 25} onClick={() => void openTicket(detail.ticket.id, messagePage + 1)}>
                  <L id="support.older_messages" />
                </Button>
              </div>
            )}
          </section>

          <form
            className="d-hw-card d-stack-sm"
            onSubmit={e => { e.preventDefault(); void command('reply', { body: text }); }}
          >
            <label htmlFor="support-reply" className="d-field">
              <span className="d-field-label"><L id="support.reply" /></span>
              <textarea
                id="support-reply"
                className="d-field-input d-textarea"
                rows={3}
                maxLength={2000}
                dir="auto"
                value={text}
                onChange={e => setText(e.target.value)}
                required
              />
            </label>
            <div className="d-support-actions">
              <Button type="submit" variant="primary" disabled={busy || !text.trim()}>
                {busy ? <Loader2 aria-hidden className="h-4 w-4 animate-spin" /> : <Send aria-hidden className="h-4 w-4" />}
                <L id="support.send_reply" />
              </Button>
            </div>
          </form>
        </div>
      ) : (
        <div key="list" className="d-view-swap d-stack d-stretch">
          <div className="d-support-toolbar">
            <SearchField
              label={t('support.search_tickets')}
              placeholder={t('support.search_ticket_subjects')}
              value={search}
              onChange={e => { setSearch(e.target.value); setPage(0); }}
            />
            <div className="d-capitalize">
              <Select
                aria-label={t('support.ticket_status')}
                className="d-support-filter"
                value={filter}
                onChange={v => { setFilter(v); setPage(0); }}
                options={[
                  { value: 'ALL', label: <L id="notifications.all" /> },
                  { value: 'OPEN', label: <L id="support.open" /> },
                  { value: 'IN_PROGRESS', label: <L id="support.inProgress" /> },
                  { value: 'RESOLVED', label: <L id="support.resolved" /> },
                ]}
              />
            </div>
          </div>

          {loading ? (
            <div role="status" data-state="loading" className="d-card d-card--pad d-stack-sm">
              {[0, 1, 2].map(i => <DesignSkeleton key={i} className="h-11 w-full" />)}
              <span className="sr-only"><L id="th.state.loading" /></span>
            </div>
          ) : !error && rows.length === 0 ? (
            <div data-state="empty" className="d-card d-card--pad d-support-empty">
              <MessageCircle aria-hidden className="h-7 w-7 opacity-50" />
              <p className="d-body"><L id="support.no_matching_tickets_use_new" /></p>
            </div>
          ) : (
            <ul className="d-list" data-support-list>
              {rows.map(ticket => (
                <li key={ticket.id} className="d-row">
                  <button
                    type="button"
                    className="d-row-link d-focus"
                    onClick={() => void openTicket(ticket.id)}
                  >
                    <span className="d-row-body d-stack-xs">
                      <span className="d-label d-wrap"><bdi dir="auto">{ticket.subject}</bdi></span>
                      <span className="d-meta">
                        <L id="support.opened" /> {date(ticket.created_at)} <L id="support.last_message" /> {date(ticket.last_message_at)}
                      </span>
                      {ticket.response_due_at && ticket.status !== 'RESOLVED' && (
                        <span className="d-meta d-support-due">
                          {Date.parse(ticket.response_due_at) < Date.now() && <L id="support.overdue" />}
                          <L id="support.response_due" /> {date(ticket.response_due_at)}
                        </span>
                      )}
                    </span>
                    <span className="d-row-trailing">
                      <TicketStatusPill status={ticket.status} />
                      <Icon name="chevron" size={16} />
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}

          {showListPager && (
            <div className="d-pager">
              <Button variant="secondary" disabled={page === 0 || loading} onClick={() => setPage(page - 1)}>
                <L id="notifications.previous" />
              </Button>
              <span className="d-meta"><L id="notifications.page" /> {page + 1}</span>
              <Button variant="secondary" disabled={rows.length < 25 || loading} onClick={() => setPage(page + 1)}>
                <L id="notifications.next" />
              </Button>
            </div>
          )}
        </div>
      )}

      <Dialog
        open={open}
        onOpenChange={v => { if (!busy) setOpen(v); }}
        title={<L id="support.new_ticket_" />}
        footer={
          <>
            <Button variant="secondary" disabled={busy} onClick={() => setOpen(false)}>
              <L id="hw.cancel" />
            </Button>
            <Button
              variant="primary"
              disabled={busy || !text.trim() || !subject.trim()}
              onClick={() => void command('create', { organizationId: org || null, category, subject, body: text })}
            >
              {busy && <Loader2 aria-hidden className="h-4 w-4 animate-spin" />}
              <L id="support.create_ticket" />
            </Button>
          </>
        }
      >
        <form
          className="d-stack-sm"
          onSubmit={e => {
            e.preventDefault();
            if (!busy && text.trim() && subject.trim()) {
              void command('create', { organizationId: org || null, category, subject, body: text });
            }
          }}
        >
          <label className="d-field">
            <span className="d-field-label"><L id="support.support_team" /></span>
            <Select
              value={org}
              onChange={setOrg}
              options={[
                { value: '', label: <L id="support.edulabs_platform_technical_support" /> },
                ...orgs.map(o => ({ value: o.id, label: o.name })),
              ]}
            />
          </label>
          <label className="d-field d-capitalize">
            <span className="d-field-label"><L id="support.issue_category" /></span>
            <Select
              value={category}
              onChange={setCategory}
              options={['account', 'video', 'upload', 'exam', 'website', 'other'].map(c => ({ value: c, label: <L text={c} /> }))}
            />
          </label>
          <Field
            label={<L id="support.subject" />}
            maxLength={120}
            dir="auto"
            value={subject}
            onChange={e => setSubject(e.target.value)}
            required
          />
          <label className="d-field">
            <span className="d-field-label"><L id="support.describe_your_problem" /></span>
            <textarea
              className="d-field-input d-textarea"
              rows={4}
              maxLength={2000}
              dir="auto"
              value={text}
              onChange={e => setText(e.target.value)}
              required
            />
          </label>
        </form>
      </Dialog>
    </div>
  );
}
