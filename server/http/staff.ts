import 'server-only';
import { NextRequest, NextResponse } from 'next/server';
import { isFirebaseStaging } from '@/shared/auth-config';
import { staffInvitationRequest, staffRequest } from '@/shared/staff';
import { getApplicationViewer } from '@/server/services/application-auth';
import { getSupabaseServerClient } from '@/server/integrations/supabase';
import { acceptStaffInvitation, previewStaffInvitation, staffCommand } from '@/server/services/staff';
import { readJson } from '@/server/http/platform-admin-portals';
import { validFirebaseOrigin } from '@/server/http/firebase/route';
import { personLimit, tooManyTries } from '@/server/services/rate-limit';

const reply = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: { 'Cache-Control': 'private, no-store', 'Vary': 'Cookie' } });
function failure(error: unknown) {
  const { status, reason } = error as { status?: number; reason?: string };
  const known = status !== undefined && [400, 403, 404, 409, 410, 429, 503].includes(status);
  return reply({ error: known ? (error as Error).message : 'Staff management is unavailable. Please retry.', reason: known ? reason : 'unavailable' }, known ? status : 503);
}

/** Every request here: a same-origin POST with a JSON body from a signed-in person. Who may do what is decided by the database. */
async function body(request: NextRequest): Promise<{ body: unknown; viewerId: string } | { response: NextResponse }> {
  if (!isFirebaseStaging()) return { response: reply({ error: 'Not found' }, 404) };
  if (request.method !== 'POST' || !validFirebaseOrigin(request)) return { response: reply({ error: 'Invalid origin' }, 403) };
  if (new URL(request.url).search) return { response: reply({ error: 'Unexpected query' }, 400) };
  const viewer = await getApplicationViewer();
  if (!viewer || viewer.backend !== 'firebase') return { response: reply({ error: 'Sign in required' }, 401) };
  const read = await readJson(request);
  return 'response' in read ? read : { ...read, viewerId: viewer.id };
}

/** POST /api/teacher/staff: list, invite, revoke an invitation, set a person's permissions, remove a person. */
export async function teacherStaffPOST(request: NextRequest) {
  try {
    const read = await body(request);
    if ('response' in read) return read.response;
    const input = staffRequest.safeParse(read.body);
    if (!input.success) return reply({ error: 'Some details are not valid.', reason: 'invalid' }, 400);
    // The origin was checked above, so it is this site's own.
    return reply(await staffCommand(await getSupabaseServerClient(), input.data, request.headers.get('origin') as string));
  } catch (error) { return failure(error); }
}

function invitation(run: typeof previewStaffInvitation | typeof acceptStaffInvitation) {
  return async (request: NextRequest) => {
    try {
      const read = await body(request);
      if ('response' in read) return read.response;
      const input = staffInvitationRequest.safeParse(read.body);
      if (!input.success) return reply({ error: 'This invitation link is not valid.', reason: 'invalid' }, 400);
      if (run === acceptStaffInvitation) {
        const verdict = await personLimit('accept', read.viewerId);
        if (!verdict.allowed) return NextResponse.json({ error: tooManyTries, reason: 'limited' }, { status: 429, headers: { 'Cache-Control': 'private, no-store', 'Retry-After': String(verdict.retryAfterSeconds) } });
      }
      return reply(await run(await getSupabaseServerClient(), input.data.token));
    } catch (error) { return failure(error); }
  };
}
/** POST /api/staff-invitations/preview: what a link offers, for the invited person only. It changes nothing. */
export const previewStaffInvitationPOST = invitation(previewStaffInvitation);
/** POST /api/staff-invitations/accept: the invited person, signed in with the invited email. */
export const acceptStaffInvitationPOST = invitation(acceptStaffInvitation);
