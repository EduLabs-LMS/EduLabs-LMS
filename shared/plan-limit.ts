/**
 * A hard plan limit refused a write (migration 20261231180000_plan_limits.sql): PT409 whose details name the metric. Every
 * server path that can meet one answers with the sentence here, so a person is told which limit it was.
 */
export const PLAN_LIMIT_MESSAGES = {
  active_students: 'The student limit of this plan is reached.',
  storage_bytes: 'The storage limit of this plan is reached.',
  video_seconds: 'The video hours limit of this plan is reached.',
  live_class_seconds: 'The live class hours of this plan are used up for this month.',
} as const;
export type PlanMetric = keyof typeof PLAN_LIMIT_MESSAGES;

export function planLimit(error: { code?: string | null; details?: string | null } | null | undefined): { metric: PlanMetric; message: string } | null {
  if (error?.code !== 'PT409') return null;
  let detail: { reason?: unknown; metric?: unknown } | null = null;
  try { detail = JSON.parse(error.details ?? ''); } catch { return null; }
  const metric = detail?.reason === 'plan_limit' ? detail.metric : null;
  if (typeof metric !== 'string' || !Object.hasOwn(PLAN_LIMIT_MESSAGES, metric)) return null;
  return { metric: metric as PlanMetric, message: PLAN_LIMIT_MESSAGES[metric as PlanMetric] };
}
