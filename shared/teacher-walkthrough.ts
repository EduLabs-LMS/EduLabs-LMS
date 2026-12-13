import { z } from 'zod';

/**
 * The first-run walkthrough's outcome, the only thing the Helper stores (migration 20261213120000). `null` clears it ("Show the walkthrough
 * again"). The walkthrough is always `first_run` and the person is always the caller: neither can be sent.
 */
export const walkthroughInput = z.object({ outcome: z.enum(['done', 'skipped']).nullable() }).strict();
export type WalkthroughInput = z.infer<typeof walkthroughInput>;
