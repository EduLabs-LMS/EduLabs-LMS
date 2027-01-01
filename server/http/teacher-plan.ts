import 'server-only';
import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { isFirebaseStaging } from '@/shared/auth-config';
import { teacherPlan } from '@/server/services/teacher-plan';

const reply = (body: unknown, status: number) => NextResponse.json(body, { status, headers: { 'Cache-Control': 'private, no-store', 'Vary': 'Cookie' } });
const query = z.object({ organization: z.string().uuid() }).strict();

/** GET /api/teacher/plan?organization={id}: read only. */
export async function teacherPlanGET(request: NextRequest) {
  if (!isFirebaseStaging() || process.env.LMS_DATA_BACKEND !== 'supabase-staging') return reply({ error: 'Not found' }, 404);
  const params = Array.from(new URL(request.url).searchParams);
  const input = query.safeParse(Object.fromEntries(params));
  if (!input.success || params.length !== 1) return reply({ error: 'Check the entered details.' }, 400);
  try { return reply(await teacherPlan(input.data.organization), 200); }
  catch (e) {
    const status = (e as { status?: number }).status ?? 503;
    return reply({ error: status === 503 ? 'Plan details are unavailable.' : (e as Error).message }, status);
  }
}
