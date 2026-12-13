import 'server-only';
import { NextRequest, NextResponse } from 'next/server';
import { isFirebaseStaging } from '@/shared/auth-config';
import { walkthroughInput } from '@/shared/teacher-walkthrough';
import { getApplicationViewer } from '@/server/services/application-auth';
import { getSupabaseServerClient } from '@/server/integrations/supabase';
import { readJson } from '@/server/http/platform-admin-portals';
import { validFirebaseOrigin } from '@/server/http/firebase/route';

const reply = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: { 'Cache-Control': 'private, no-store', 'Vary': 'Cookie' } });

/**
 * POST /api/teacher/walkthrough: the caller's first-run walkthrough outcome ('done', 'skipped') or null to see it again. The database function
 * walkthrough_set writes only the caller's own row (the caller comes from the token, never from the body); nothing here is an authorization decision.
 */
export async function walkthroughPOST(request: NextRequest) {
  try {
    if (!isFirebaseStaging()) return reply({ error: 'Not found' }, 404);
    if (!validFirebaseOrigin(request)) return reply({ error: 'Invalid origin' }, 403);
    if (new URL(request.url).search) return reply({ error: 'Unexpected query' }, 400);
    const viewer = await getApplicationViewer();
    if (!viewer || viewer.backend !== 'firebase') return reply({ error: 'Sign in required' }, 401);
    const parsed = await readJson(request);
    if ('response' in parsed) return parsed.response;
    const input = walkthroughInput.safeParse(parsed.body);
    if (!input.success) return reply({ error: 'Some details are not valid.', reason: 'invalid' }, 400);
    const { data, error } = await (await getSupabaseServerClient()).rpc('walkthrough_set', { p_walkthrough: 'first_run', p_outcome: input.data.outcome });
    if (error) return error.code === '42501' ? reply({ error: 'Sign in required' }, 401) : reply({ error: 'The walkthrough could not be saved.', reason: 'unavailable' }, 503);
    return reply(data);
  } catch { return reply({ error: 'The walkthrough could not be saved.', reason: 'unavailable' }, 503); }
}
