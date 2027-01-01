import 'server-only';
import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { readBoundedText } from '@/server/http/bounded-body';
import { validFirebaseOrigin } from '@/server/http/firebase/route';
import { getApplicationViewer } from '@/server/services/application-auth';
import { changeLessonVideo, readLessonVideos, videoRefusal, type VideoResult } from '@/server/services/lesson-videos';
import { isFirebaseStaging } from '@/shared/auth-config';
import { lessonVideoRequest } from '@/shared/contracts/lesson-video';

type Context = { params: Promise<{ courseId: string; lessonId: string }> };
const reply = ({ status, body }: VideoResult) => NextResponse.json(body, { status, headers: { 'Cache-Control': 'private, no-store' } });
const ids = z.object({ courseId: z.string().uuid(), lessonId: z.string().uuid() });
/** 200 parts with their marks fit well inside this. */
const LIMIT = 128 * 1024;

async function handle(context: Context, run: (viewerId: string, courseId: string, lessonId: string) => Promise<VideoResult>) {
  if (!isFirebaseStaging() || process.env.LMS_DATA_BACKEND !== 'supabase-staging') return reply(videoRefusal('off'));
  const params = ids.safeParse(await context.params);
  if (!params.success) return reply(videoRefusal('invalid'));
  try {
    const viewer = await getApplicationViewer();
    if (!viewer || viewer.backend !== 'firebase') return reply(videoRefusal('signin'));
    return reply(await run(viewer.id, params.data.courseId, params.data.lessonId));
  } catch { return reply(videoRefusal('failed')); }
}

/** GET /api/teacher/courses/{courseId}/lessons/{lessonId}/videos: this lesson's protected videos and their state. */
export const lessonVideosGET = (_request: NextRequest, context: Context) => handle(context, (_viewer, courseId, lessonId) => readLessonVideos(courseId, lessonId));

/** POST, the same address: start, finish, cancel or remove one part's video. */
export async function lessonVideosPOST(request: NextRequest, context: Context) {
  if (!validFirebaseOrigin(request)) return reply(videoRefusal('denied'));
  if (!request.headers.get('content-type')?.startsWith('application/json')) return reply(videoRefusal('invalid'));
  const text = await readBoundedText(request, LIMIT).catch(() => null);
  let input: unknown;
  try { input = JSON.parse(text ?? ''); } catch { input = null; }
  const body = lessonVideoRequest.safeParse(input);
  if (!body.success) return reply(videoRefusal('invalid'));
  return handle(context, (viewer, courseId, lessonId) => changeLessonVideo(viewer, courseId, lessonId, body.data));
}
