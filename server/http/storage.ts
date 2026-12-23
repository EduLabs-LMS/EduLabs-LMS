import 'server-only';
import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { isFirebaseStaging } from '@/shared/auth-config';
import { readBoundedText } from '@/server/http/bounded-body';
import { validFirebaseOrigin } from '@/server/http/firebase/route';
import { getApplicationViewer } from '@/server/services/application-auth';
import { uploadUrl, uploadUrlFailure } from '@/server/services/upload-url';

const body = z.object({ bucket: z.string().max(64), path: z.string().min(1).max(500), contentType: z.string().max(100), size: z.number().int().positive() }).strict();
const headers = { 'Cache-Control': 'private, no-store' };

export async function uploadUrlPOST(request: NextRequest) {
  if (!isFirebaseStaging() || process.env.LMS_DATA_BACKEND !== 'supabase-staging') return NextResponse.json({ error: 'Not found' }, { status: 404, headers });
  if (!validFirebaseOrigin(request)) return NextResponse.json({ error: 'Invalid origin' }, { status: 403, headers });
  try {
    const viewer = await getApplicationViewer();
    if (!viewer || viewer.backend !== 'firebase') throw uploadUrlFailure('Verified sign-in required', 401);
    const text = await readBoundedText(request, 2000);
    if (text === null) throw uploadUrlFailure('Request too large', 413);
    return NextResponse.json(await uploadUrl(body.parse(JSON.parse(text))), { headers });
  } catch (e) {
    const status = e instanceof z.ZodError || e instanceof SyntaxError ? 400 : (e as { status?: number }).status ?? 503;
    return NextResponse.json({ error: status === 503 ? 'File storage is unavailable.' : status === 400 ? 'Check the upload.' : (e as Error).message }, { status, headers });
  }
}
