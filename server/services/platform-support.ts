import 'server-only';
import { getFirebaseAdminAuth } from '@/server/integrations/firebase-admin';
import type { getSupabaseServerClient } from '@/server/integrations/supabase';
import { provisioningError, provisioningFailure } from '@/server/services/platform-provisioning';
import type { SupportHelper, SupportHelperChange, SupportHelperList } from '@/shared/contracts/platform-support';

type Client = Awaited<ReturnType<typeof getSupabaseServerClient>>;
type Account = { uid: string; email?: string; emailVerified: boolean; disabled: boolean };
/** The part of Firebase Admin this needs. The database stores no email address, so Firebase is the only place that knows whose address it is. */
export type AccountDirectory = { getUserByEmail(email: string): Promise<Account>; getUsers(ids: { uid: string }[]): Promise<{ users: Account[] }> };
type HelperRow = { userId: string; name: string | null; accountActive: boolean; subject: string | null };

/** Firebase answers at most this many accounts in one call. */
const directoryBatch = 100;
const noAccount = () => provisioningFailure('No account uses this email address.', 404, 'no_account');
const notReady = () => provisioningFailure('This account cannot be used yet.', 409, 'account_not_ready');

/** The caller must already have passed getPlatformAdminAccess(); every RPC asks the database again. */
export function platformSupportService(client: Client, directory: () => AccountDirectory = getFirebaseAdminAuth) {
 /** Addresses are a convenience for telling people apart: without them the list still shows, with the names only. */
 async function emails(subjects: string[]) {
  const found = new Map<string, string>();
  try {
   for (let i = 0; i < subjects.length; i += directoryBatch) {
    const { users } = await directory().getUsers(subjects.slice(i, i + directoryBatch).map((uid) => ({ uid })));
    for (const user of users) if (user.email) found.set(user.uid, user.email);
   }
  } catch { /* shown as unknown */ }
  return found;
 }
 async function change(userId: string, active: boolean): Promise<SupportHelperChange> {
  const { data, error } = await client.rpc('platform_support_operator', { p_user: userId, p_active: active });
  if (error || !data) throw error?.code === 'PT404' ? notReady() : provisioningError(error ?? {});
  return data as SupportHelperChange;
 }
 return {
  async list(): Promise<SupportHelperList> {
   const { data, error } = await client.rpc('platform_support_helpers');
   if (error || !Array.isArray(data)) throw provisioningError(error ?? {});
   const rows = data as unknown as HelperRow[];
   const known = await emails(rows.flatMap((row) => (row.subject ? [row.subject] : [])));
   // The provider's subject stays on the server.
   return { items: rows.map(({ userId, name, accountActive, subject }): SupportHelper => ({ userId, name, accountActive, email: (subject && known.get(subject)) || null })) };
  },
  /**
   * Adds the person who owns this address. The address must be verified: an unverified account can be opened by anybody with somebody else's address,
   * and a helper reads every space's tickets.
   */
  async add(email: string): Promise<SupportHelperChange> {
   let account: Account;
   try { account = await directory().getUserByEmail(email); }
   catch (error) {
    if ((error as { code?: string }).code === 'auth/user-not-found') throw noAccount();
    throw provisioningFailure('Accounts cannot be looked up right now.', 503, 'unavailable');
   }
   if (!account.emailVerified || account.disabled) throw notReady();
   const { data, error } = await client.rpc('platform_support_candidate', { p_subject: account.uid });
   if (error || !data) throw error?.code === 'PT404' ? notReady() : provisioningError(error ?? {});
   return change(data as string, true);
  },
  remove: (userId: string) => change(userId, false),
 };
}
