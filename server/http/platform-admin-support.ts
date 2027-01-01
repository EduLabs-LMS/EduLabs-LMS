import 'server-only';
import { NextRequest } from 'next/server';
import { supportHelperAction } from '@/shared/contracts/platform-support';
import { adminAccess, failure, readJson, reply } from '@/server/http/platform-admin-portals';
import { platformSupportService } from '@/server/services/platform-support';

/** GET lists EduLabs' support helpers; POST adds one by the email of an existing account, or removes one. Platform administrators only. */
export async function platformSupportHelpersHTTP(request: NextRequest) {
 try {
  const writing = request.method === 'POST';
  const access = await adminAccess(request, writing);
  if ('response' in access) return access.response;
  const service = platformSupportService(access.client);
  if (!writing) return reply(await service.list());
  const parsed = await readJson(request);
  if ('response' in parsed) return parsed.response;
  const input = supportHelperAction.safeParse(parsed.body);
  if (!input.success) return reply({ error: 'Some details are not valid.', reason: 'invalid' }, 400);
  return reply(input.data.action === 'add' ? await service.add(input.data.email) : await service.remove(input.data.userId));
 } catch (error) { return failure(error); }
}
