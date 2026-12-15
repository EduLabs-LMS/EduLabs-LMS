import { redirect } from 'next/navigation';

import { SupabaseSupportView } from '@/frontend/features/support/supabase-support-view';
import { getApplicationViewer } from '@/server/services/application-auth';

const SupportPage = async () => {
	if (!await getApplicationViewer()) return redirect('/sign-in');
	return <SupabaseSupportView />;
};

export default SupportPage;
