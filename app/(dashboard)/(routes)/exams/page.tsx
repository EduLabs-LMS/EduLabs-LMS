import { notFound } from 'next/navigation';

import { isFirebaseStaging } from '@/shared/auth-config';
import { WebsiteExams } from '../../_components/website-exams';

// The legacy (non-Firebase) Exams screen is gone with the legacy exam system (Track 10); the only Exams screens are the new ones.
const ExamsPage = async () => {
	if (!isFirebaseStaging()) notFound();
	return <WebsiteExams />;
};

export default ExamsPage;
