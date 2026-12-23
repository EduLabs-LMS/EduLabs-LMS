import { z } from 'zod';

/** GET /api/teacher/plan?organization={id}: what public.plan_usage answers (migration 20261231180000). For the Settings screen. */
export const planUsage = z.object({
  organizationId: z.string().uuid(),
  plan: z.object({ code: z.string(), name: z.string() }).nullable(),
  /** The calendar month (Cairo) the monthly metrics count. */
  month: z.string().regex(/^\d{4}-\d{2}$/),
  limits: z.array(z.object({
    metric: z.enum(['active_students', 'storage_bytes', 'video_seconds', 'live_class_seconds']),
    unit: z.enum(['students', 'bytes', 'seconds']),
    period: z.enum(['now', 'month']),
    used: z.number().int().nonnegative(),
    /** null: no limit. */
    limit: z.number().int().nonnegative().nullable(),
    /** True: passing it is refused. False: shown only. */
    hard: z.boolean(),
  })),
  /** Linked videos whose length is not recorded; they count as nothing in video_seconds. */
  videosWithoutLength: z.number().int().nonnegative(),
});
export type PlanUsage = z.infer<typeof planUsage>;
