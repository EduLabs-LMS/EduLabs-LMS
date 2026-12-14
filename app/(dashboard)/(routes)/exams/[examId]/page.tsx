import { notFound } from 'next/navigation';

import { isFirebaseStaging } from '@/shared/auth-config';
import { WebsiteExam } from '../../../_components/website-exams';

// The legacy (non-Firebase) exam runner is gone with the legacy exam system (Track 10); the only exam screen is the new one.
const ExamPage = async ({ params }: { params: Promise<{ examId: string }> }) => {
	if (!isFirebaseStaging()) notFound();
	return <WebsiteExam examId={(await params).examId} />;
};

export default ExamPage;
