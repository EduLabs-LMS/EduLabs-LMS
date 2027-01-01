'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useLoadingRouter } from '@/frontend/components/providers/use-loading-router';
import { L } from '@/frontend/components/language-provider';
import { setActionGuard } from '@/frontend/lib/guarded-action';
import { Button } from './button';
import { Dialog } from './dialog';

type Pending =
  | { kind: 'link'; href: string }
  | { kind: 'back' }
  | { kind: 'action'; run: () => void };

export type UnsavedChangesOptions = {
  dirty: boolean;
  /** Attempt to save current edits. Return true when saved cleanly, false if validation/request failed. */
  onSave: () => Promise<boolean> | boolean;
  /** Optional cleanup when the user explicitly chooses Discard (e.g. closing edit mode or resetting fields). */
  onDiscard?: () => void;
};

/**
 * Guards unsaved edits against leaving a tab, switching views, clicking any app link, pressing browser Back,
 * or closing the tab. Shows an in-app Save / Discard dialog; both choices complete the pending navigation
 * (Save persists first, Discard leaves immediately without saving).
 */
export function useUnsavedChanges({ dirty, onSave, onDiscard }: UnsavedChangesOptions) {
  const router = useLoadingRouter();
  const [pending, setPending] = useState<Pending | null>(null);
  const [saving, setSaving] = useState(false);

  const dirtyRef = useRef(dirty);
  const onSaveRef = useRef(onSave);
  const onDiscardRef = useRef(onDiscard);
  const bypassing = useRef(false);
  const sentinel = useRef(false);
  const mounted = useRef(true);

  dirtyRef.current = dirty;
  onSaveRef.current = onSave;
  onDiscardRef.current = onDiscard;

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  useEffect(() => {
    if (!dirty) setPending(null);
  }, [dirty]);

  useEffect(() => {
    if (!dirty) return;
    const beforeUnload = (e: BeforeUnloadEvent) => {
      if (bypassing.current) return;
      e.preventDefault();
      e.returnValue = '';
    };
    const onClick = (e: MouseEvent) => {
      if (bypassing.current || e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      const target = e.target as Element | null;
      if (target?.closest('[role="dialog"]')) return;
      const link = target?.closest?.('a[href]') as HTMLAnchorElement | null;
      if (!link || (link.target && link.target !== '_self') || link.hasAttribute('download')) return;
      const url = new URL(link.href, window.location.href);
      if (url.origin !== window.location.origin) return;
      if (url.pathname === window.location.pathname && url.search === window.location.search) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      setPending({ kind: 'link', href: url.pathname + url.search + url.hash });
    };
    const removeActionGuard = setActionGuard(run => {
      if (bypassing.current || !dirtyRef.current) { run(); return; }
      setPending({ kind: 'action', run });
    });
    window.addEventListener('beforeunload', beforeUnload);
    document.addEventListener('click', onClick, true);
    if (!sentinel.current) {
      window.history.pushState(window.history.state, '', window.location.href);
      sentinel.current = true;
    }
    return () => {
      removeActionGuard();
      window.removeEventListener('beforeunload', beforeUnload);
      document.removeEventListener('click', onClick, true);
    };
  }, [dirty]);

  useEffect(() => {
    const onPop = () => {
      if (bypassing.current || !sentinel.current) return;
      if (dirtyRef.current) {
        window.history.pushState(window.history.state, '', window.location.href);
        setPending({ kind: 'back' });
        return;
      }
      sentinel.current = false;
      window.history.back();
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

  const proceed = useCallback((target: Pending) => {
    if (target.kind === 'back') {
      sentinel.current = false;
      window.history.go(-2);
    } else if (target.kind === 'action') {
      target.run();
    } else {
      router.push(target.href);
    }
  }, [router]);

  const stay = useCallback(() => {
    if (!saving) setPending(null);
  }, [saving]);

  const discard = useCallback(() => {
    const target = pending;
    if (!target || saving) return;
    bypassing.current = true;
    setPending(null);
    onDiscardRef.current?.();
    proceed(target);
    requestAnimationFrame(() => { bypassing.current = false; });
  }, [pending, saving, proceed]);

  const saveAndLeave = useCallback(async () => {
    const target = pending;
    if (!target || saving) return;
    setSaving(true);
    let ok = false;
    try {
      ok = Boolean(await onSaveRef.current());
    } finally {
      if (mounted.current) setSaving(false);
    }
    if (!ok) {
      if (mounted.current) setPending(null);
      return;
    }
    bypassing.current = true;
    if (mounted.current) setPending(null);
    proceed(target);
    requestAnimationFrame(() => { bypassing.current = false; });
  }, [pending, saving, proceed]);

  const dialog = <Dialog
    open={pending !== null}
    onOpenChange={open => { if (!open) stay(); }}
    title={<L id="unsaved.title" />}
    description={<L id="unsaved.body" />}
    footer={<>
      <Button type="button" variant="secondary" data-unsaved-discard disabled={saving} onClick={discard}>
        <L id="unsaved.discard" />
      </Button>
      <Button type="button" variant="primary" data-unsaved-save disabled={saving} aria-busy={saving || undefined} onClick={() => void saveAndLeave()}>
        <L id="unsaved.save" />
      </Button>
    </>}
  />;

  return { dialog, open: pending !== null, saving };
}
