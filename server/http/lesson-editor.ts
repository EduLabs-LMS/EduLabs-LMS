import 'server-only';
import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { validFirebaseOrigin } from '@/server/http/firebase/route';
import { getApplicationViewer } from '@/server/services/application-auth';
import { applyLessonEdit, readLessonEditor } from '@/server/services/lesson-editor';
import { isFirebaseStaging } from '@/shared/auth-config';
import { editorEdit } from '@/shared/lesson-editor';

type Context = { params: Promise<{ courseId: string; lessonId: string }> };
const reply = (body: unknown, status: number) => NextResponse.json(body, { status, headers: { 'Cache-Control': 'private, no-store' } });
const ids = z.object({ courseId: z.string().uuid(), lessonId: z.string().uuid() });
/** A part's notes may be 100,000 characters; nothing else the editor sends comes near this. */
const LIMIT = 600000;

export async function lessonEditorGET(_request: NextRequest, context: Context) {
  if (!isFirebaseStaging()) return reply({ kind: 'denied' }, 404);
  const params = ids.safeParse(await context.params);
  if (!params.success) return reply({ kind: 'invalid' }, 400);
  try {
    const viewer = await getApplicationViewer();
    if (!viewer || viewer.backend !== 'firebase') return reply({ kind: 'signin' }, 401);
    const result = await readLessonEditor(params.data.courseId, params.data.lessonId);
    return reply(result.body, result.status);
  } catch { return reply({ kind: 'failed' }, 503); }
}

export async function lessonEditorPOST(request: NextRequest, context: Context) {
  if (!isFirebaseStaging()) return reply({ kind: 'denied' }, 404);
  if (!validFirebaseOrigin(request)) return reply({ kind: 'denied' }, 403);
  if (!request.headers.get('content-type')?.startsWith('application/json')) return reply({ kind: 'invalid' }, 415);
  const params = ids.safeParse(await context.params);
  if (!params.success) return reply({ kind: 'invalid' }, 400);
  try {
    const viewer = await getApplicationViewer();
    if (!viewer || viewer.backend !== 'firebase') return reply({ kind: 'signin' }, 401);
    const reader = request.body?.getReader();
    if (!reader) return reply({ kind: 'invalid' }, 400);
    const chunks: Uint8Array[] = []; let size = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > LIMIT) { await reader.cancel(); return reply({ kind: 'too_large' }, 413); }
      chunks.push(value);
    }
    let body: unknown;
    try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { return reply({ kind: 'invalid' }, 400); }
    const edit = editorEdit(body, params.data.lessonId);
    if (!edit) return reply({ kind: 'invalid' }, 400);
    const result = await applyLessonEdit(viewer.id, params.data.courseId, params.data.lessonId, edit);
    return reply(result.body, result.status);
  } catch { return reply({ kind: 'failed' }, 503); }
}
