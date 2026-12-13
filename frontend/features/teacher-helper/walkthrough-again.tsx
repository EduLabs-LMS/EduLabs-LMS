'use client';
import { useState } from 'react';
import { Loader2 } from 'lucide-react';
import { Button } from '@/frontend/components/design/button';
import { L } from '@/frontend/components/language-provider';
import { useLoadingRouter } from '@/frontend/components/providers/use-loading-router';
import { clearFirstRunInTab } from './helper';

/**
 * Settings > My account: "Show the walkthrough again". Clears the caller's first-run outcome (walkthrough_set with null), then opens Home,
 * where the walkthrough starts. Kept to the screen's existing card and button; a failure says so in plain words and changes nothing.
 */
export function WalkthroughAgain() {
  const router = useLoadingRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<'helper.again.failed' | 'helper.again.signin' | null>(null);
  async function again() {
    if (busy) return;
    setBusy(true); setError(null);
    try {
      const response = await fetch('/api/teacher/walkthrough', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ outcome: null }) });
      if (!response.ok) throw Object.assign(new Error('walkthrough'), { status: response.status });
      clearFirstRunInTab();
      router.push('/home');
    } catch (failure) {
      setError((failure as { status?: number }).status === 401 ? 'helper.again.signin' : 'helper.again.failed');
      setBusy(false);
    }
  }
  return <section aria-labelledby="ts-walkthrough-h" data-walkthrough-again data-tour="walkthrough-again" className="d-card d-card--pad d-stack">
    <h2 id="ts-walkthrough-h" className="d-section"><L id="helper.again.title" /></h2>
    <p className="d-meta"><L id="helper.again.body" /></p>
    <Button type="button" data-walkthrough-again-button className="d-self-start" disabled={busy} onClick={() => void again()}>{busy && <Loader2 aria-hidden className="h-4 w-4 animate-spin" />}<L id="helper.again.button" /></Button>
    {error && <p role="alert" data-walkthrough-again-error className="d-field-error"><L id={error} /></p>}
  </section>;
}
