import 'server-only';
import { NextRequest, NextResponse } from 'next/server';
import { readBoundedText } from '@/server/http/bounded-body';
import { validFirebaseOrigin } from '@/server/http/firebase/route';
import { issueVideoPass } from '@/server/services/video-pass';
import { isFirebaseStaging } from '@/shared/auth-config';
import { lessonId } from '@/shared/contracts/lessons';
import { videoPassRequest } from '@/shared/contracts/video-pass';

const reply = (body: unknown, status: number, more: Record<string, string> = {}) => NextResponse.json(body, { status, headers: { 'Cache-Control': 'private, no-store', ...more } });

/** POST /api/learning/{courseId}/video-pass {segmentId}: same origin, signed in, a small strict body. */
export async function videoPassPOST(request: NextRequest, context: { params: Promise<{ courseId: string }> }) {
  if (!isFirebaseStaging() || process.env.LMS_DATA_BACKEND !== 'supabase-staging') return reply({ error: 'Not found' }, 404);
  if (!validFirebaseOrigin(request)) return reply({ error: 'Invalid origin' }, 403);
  if (!request.headers.get('content-type')?.startsWith('application/json')) return reply({ error: 'JSON required' }, 415);
  const text = await readBoundedText(request, 512).catch(() => '');
  if (text === null) return reply({ error: 'Request too large' }, 413);
  const course = lessonId.safeParse((await context.params).courseId);
  let input: unknown;
  try { input = JSON.parse(text); } catch { input = null; }
  const body = videoPassRequest.safeParse(input);
  if (!course.success || !body.success) return reply({ error: 'Check the entered details.' }, 400);
  try { return reply(await issueVideoPass(course.data, body.data.segmentId), 200); }
  catch (e) {
    const { status = 503, retryAfterSeconds, code } = e as { status?: number; retryAfterSeconds?: number; code?: string };
    return reply({ error: status === 503 ? 'Video playback is unavailable.' : (e as Error).message, ...(status === 409 && code ? { code } : {}) }, status, retryAfterSeconds ? { 'Retry-After': String(retryAfterSeconds) } : {});
  }
}
