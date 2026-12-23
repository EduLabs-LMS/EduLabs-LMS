import { z } from 'zod';

/**
 * Staff of a teaching space (migration 20261231140000_staff_permissions.sql). The database decides every one of these rules again; the schemas only
 * keep malformed requests out. Presets and their switches live in the database (public.staff_command 'list' returns them as `presets`).
 */
export const staffSwitches = ['takeAttendance', 'correctHomework', 'releaseResults', 'editContent', 'manageStudents', 'manageStaff', 'handleSupport', 'seeReports'] as const;
export type StaffSwitch = (typeof staffSwitches)[number];
export const staffPresets = ['co_teacher', 'helper', 'admin'] as const;

const uuid = z.string().uuid();
const changes = {
  preset: z.enum([...staffPresets, 'custom']).optional(),
  // 'owner' is not a value here: nobody makes another owner.
  role: z.enum(['admin', 'teacher', 'assistant']).optional(),
  scope: z.enum(['space', 'assigned']).optional(),
  switches: z.object(Object.fromEntries(staffSwitches.map(name => [name, z.boolean().optional()])) as Record<StaffSwitch, z.ZodOptional<z.ZodBoolean>>).strict().optional(),
  courseIds: z.array(uuid).max(100).optional(),
};
export const staffRequest = z.discriminatedUnion('action', [
  z.object({ action: z.literal('list'), organizationId: uuid }).strict(),
  z.object({ action: z.literal('invite'), organizationId: uuid, email: z.string().trim().email().max(320), ...changes }).strict(),
  z.object({ action: z.literal('revoke_invite'), organizationId: uuid, invitationId: uuid }).strict(),
  z.object({ action: z.literal('set'), organizationId: uuid, userId: uuid, revision: z.number().int().min(0), ...changes }).strict(),
  z.object({ action: z.literal('remove'), organizationId: uuid, userId: uuid }).strict(),
]);
export type StaffRequest = z.infer<typeof staffRequest>;

/** The secret of an invitation link: 32 random bytes, base64url. */
export const staffInvitationRequest = z.object({ token: z.string().regex(/^[A-Za-z0-9_-]{43}$/) }).strict();
