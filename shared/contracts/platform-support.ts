import { z } from 'zod';

/** EduLabs' own support helpers (private.support_operators). Only a platform administrator sees, adds or removes them. */
const email = z.string().trim().toLowerCase().min(3).max(254).regex(/^[^@\s]+@[^@\s]+\.[^@\s]+$/);

/** Add names an existing account by its email address; remove names the person from the list. Nothing else is accepted. */
export const supportHelperAction = z.discriminatedUnion('action', [
 z.object({ action: z.literal('add'), email }).strict(),
 z.object({ action: z.literal('remove'), userId: z.string().uuid() }).strict(),
]);
export type SupportHelperAction = z.infer<typeof supportHelperAction>;

/** `email` is null when the sign-in provider could not be asked or the account is gone; `accountActive` is false for a suspended account (it gets no tickets). */
export type SupportHelper = { userId: string; name: string | null; email: string | null; accountActive: boolean };
export type SupportHelperList = { items: SupportHelper[] };
/** `changed` is false when the person already was (or already was not) a helper. */
export type SupportHelperChange = { userId: string; active: boolean; changed: boolean };
