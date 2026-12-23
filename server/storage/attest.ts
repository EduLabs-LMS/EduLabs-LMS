import 'server-only';
import { createClient } from '@supabase/supabase-js';
import { busyFetch } from '@/server/busy';
import { getFirebaseAdminAuth } from '@/server/integrations/firebase-admin';
import { getFirebaseSession } from '@/server/services/firebase-auth';
import { getSupabaseConfig } from '@/shared/supabase-config';
import type { FileFacts } from './r2';

/**
 * Tells the database what the server found on R2, in a token only the server can make (the same boundary homework, exam and
 * photo uploads already use). The token carries the exact object and is never sent to a browser or stored.
 */
export async function attestStoredObject(bucket: string, path: string, facts: FileFacts): Promise<boolean> {
  try {
    const session = await getFirebaseSession();
    if (!session || !session.identity.email_verified) return false;
    const token = await getFirebaseAdminAuth().createCustomToken(session.identity.uid, { role: 'authenticated', r2_object: { bucket, name: path, ...facts } });
    const exchange = await fetch(`https://identitytoolkit.googleapis.com/v1/accounts:signInWithCustomToken?key=${encodeURIComponent(process.env.NEXT_PUBLIC_FIREBASE_API_KEY ?? '')}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token, returnSecureToken: true }), cache: 'no-store' });
    const payload = await exchange.json().catch(() => null) as { idToken?: unknown } | null;
    if (!exchange.ok || typeof payload?.idToken !== 'string') { console.error('Stored file attestation exchange rejected', { status: exchange.status }); return false; }
    const idToken = payload.idToken;
    const { url, publishableKey } = getSupabaseConfig();
    const verified = createClient(url, publishableKey, { accessToken: async () => idToken, auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false }, global: { fetch: busyFetch() } });
    const { data, error } = await (verified as unknown as { rpc(name: string, args: object): PromiseLike<{ data: unknown; error: { code?: string } | null }> }).rpc('storage_record', { p_bucket: bucket, p_path: path });
    if (error) { console.error('Stored file record rejected', { code: error.code }); return false; }
    return data === true;
  } catch (err) {
    console.error('Stored file attestation failed', { name: (err as Error).name });
    return false;
  }
}
