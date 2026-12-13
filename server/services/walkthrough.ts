import 'server-only';
import type { getSupabaseServerClient } from '@/server/integrations/supabase';

type Client = Awaited<ReturnType<typeof getSupabaseServerClient>>;

/**
 * The Helper on Home: true when the signed-in teacher has no first-run walkthrough outcome yet. A direct select runs as the caller; the
 * table's one policy lets a person read only their own row (migration 20261213120000). True only when the read worked and found nothing:
 * any failure (no table yet, no connection) resolves to "seen", so a teacher never sees an error or the walkthrough by mistake.
 */
export async function firstRunPending(client: Client): Promise<boolean> {
  try {
    const { data, error } = await client.from('user_walkthroughs').select('outcome').eq('walkthrough', 'first_run').maybeSingle();
    return !error && !data;
  } catch { return false; }
}
