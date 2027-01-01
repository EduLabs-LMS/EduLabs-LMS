import 'server-only';
import { getApplicationViewer } from '@/server/services/application-auth';
import { getSupabaseServerClient } from '@/server/integrations/supabase';
import { planUsage, type PlanUsage } from '@/shared/contracts/plan';

const failure = (message: string, status: number) => Object.assign(new Error(message), { status });
const unavailable = () => failure('Plan details are unavailable.', 503);

/** One space's plan, limits and use. The database decides who may read it (owner, admin or teacher of that space). */
export async function teacherPlan(organizationId: string): Promise<PlanUsage> {
  const viewer = await getApplicationViewer();
  if (!viewer || viewer.backend !== 'firebase') throw failure('Sign in required.', 401);
  const client = await getSupabaseServerClient();
  // Not in the generated types until the draft migration is applied.
  const { data, error } = await client.rpc('plan_usage' as never, { p_org: organizationId } as never) as { data: unknown; error: { code?: string } | null };
  if (error) throw error.code === '42501' ? failure('This space is not available to you.', 403) : unavailable();
  const parsed = planUsage.safeParse(data);
  if (!parsed.success || parsed.data.organizationId !== organizationId) throw unavailable();
  return parsed.data;
}
