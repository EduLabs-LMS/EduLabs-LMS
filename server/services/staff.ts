import 'server-only';
import { randomBytes } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database, Json } from '@/shared/contracts/database.types';
import { hashInvitationSecret } from '@/server/services/platform-provisioning';
import type { StaffRequest } from '@/shared/staff';

type Client = SupabaseClient<Database>;
type DbError = { code?: string };
const failure = (message: string, status: number, reason: string) => Object.assign(new Error(message), { status, reason });

/** Database refusals in words a person can act on. No SQL detail leaves the server. */
export function staffError(error: DbError) {
  switch (error.code) {
    case '42501': return failure('This action is not permitted.', 403, 'forbidden');
    case 'PT404': return failure('That person, course or invitation was not found.', 404, 'not_found');
    case 'PT409': return failure('This changed or was already done. Reload and try again.', 409, 'conflict');
    case 'PT410': return failure('The invitation is no longer valid.', 410, 'gone');
    case 'PT429': return failure('Too many invitations. Try again later.', 429, 'limited');
    case '22023': case '22P02': case '23514': return failure('Some details are not valid.', 400, 'invalid');
    default: return failure('Staff management is unavailable. Please retry.', 503, 'unavailable');
  }
}

/**
 * One staff command as the signed-in person. An invitation's secret is made here and only its hash is stored; the link is returned once, to the
 * person who invited, who sends it themselves (no email is sent). The secret is in the URL fragment, which a browser never sends to a server.
 */
export async function staffCommand(client: Client, input: StaffRequest, origin: string) {
  const { action, organizationId, ...data } = input;
  const secret = action === 'invite' ? randomBytes(32).toString('base64url') : null;
  const { data: result, error } = await client.rpc('staff_command', {
    p_action: action, p_organization_id: organizationId,
    p_data: (secret ? { ...data, tokenHash: hashInvitationSecret(secret) } : data) as Json,
  });
  if (error || !result) throw staffError(error ?? {});
  return secret ? { ...(result as { invitationId: string; expiresAt: string }), link: `${origin}/staff-invitation#${secret}` } : result;
}

export async function previewStaffInvitation(client: Client, secret: string) {
  const { data, error } = await client.rpc('staff_invitation_preview', { p_token_hash: hashInvitationSecret(secret) });
  if (error || !data) throw staffError(error ?? {});
  return data;
}

export async function acceptStaffInvitation(client: Client, secret: string) {
  const { data, error } = await client.rpc('accept_staff_invitation', { p_token_hash: hashInvitationSecret(secret) });
  if (error || !data) throw staffError(error ?? {});
  return data as { organizationId: string; role: string };
}
