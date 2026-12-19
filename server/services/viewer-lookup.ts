import 'server-only';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '@/shared/contracts/database.types';

/** The signed-in person's profile, as the database knows them for the verified token. Null: no active identity or no active profile. */
export type ViewerProfile = { id: string; display_name: string | null; status: string };

/** PostgREST answers PGRST202 (404) and PostgreSQL 42883 when the function is not in the database yet. Nothing else may take the fallback. */
const functionMissing = (error: { code?: string }) => error.code === 'PGRST202' || error.code === '42883';
/**
 * While the database lacks the function the app does not ask for it again on every request: a missing function is remembered for a minute, then asked again, so
 * applying the migration is noticed within a minute. This remembers a fact about the database schema only; nothing about a person, a token or a request.
 */
const RECHECK_MS = 60_000;
let missingUntil = 0;

/**
 * Who is signed in, in one call: current_viewer() returns the same id, name and status that the two calls below returned (the profile id the
 * database resolves from the token, then that profile's own row). Until the database has the function (migration 20261230120000) the app asks
 * the two calls it always asked, so a deploy never has to wait for the migration, and a migration never has to wait for a deploy.
 * Every call runs with the caller's own token; no result is kept beyond the request that asked.
 */
export async function lookupViewer(client: SupabaseClient<Database>): Promise<ViewerProfile | null> {
  const skip = Date.now() < missingUntil;
  const one = skip ? { data: null, error: { code: 'PGRST202' } } : await client.rpc('current_viewer');
  if (!one.error) {
    if (one.data === null) return null;
    const row = one.data as { id?: unknown; display_name?: unknown; status?: unknown };
    if (typeof row !== 'object' || typeof row.id !== 'string' || typeof row.status !== 'string') throw new Error('Unable to load LMS profile');
    return { id: row.id, display_name: typeof row.display_name === 'string' ? row.display_name : null, status: row.status };
  }
  if (!functionMissing(one.error)) throw new Error('Unable to resolve LMS identity');
  if (!skip) missingUntil = Date.now() + RECHECK_MS;
  const { data: id, error } = await client.rpc('current_profile_id');
  if (error) throw new Error('Unable to resolve LMS identity');
  if (!id) return null;
  const { data: profile, error: profileError } = await client.from('profiles').select('id,display_name,status').eq('id', id).maybeSingle();
  if (profileError) throw new Error('Unable to load LMS profile');
  return profile ? { id: profile.id, display_name: profile.display_name, status: profile.status } : null;
}
