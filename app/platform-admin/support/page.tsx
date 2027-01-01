import { requirePlatformAdmin } from '@/server/services/platform-admin';
import { platformSupportService } from '@/server/services/platform-support';
import { SupportHelpersView } from '@/frontend/features/platform-admin/support-helpers-view';

export const dynamic = 'force-dynamic';

export default async function SupportHelpersPage() {
 const { client } = await requirePlatformAdmin();
 // A failed read renders the retry banner; it must not look like an empty list.
 const list = await platformSupportService(client).list().catch(() => null);
 return <SupportHelpersView initial={list} />;
}
