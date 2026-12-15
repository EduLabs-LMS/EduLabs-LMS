import { getWebsiteContext } from '@/server/services/website';
import { notFound } from 'next/navigation';
import { redirect } from 'next/navigation';

const CourseLayout = async ({
	children,
	params: paramsPromise,
}: {
	children: React.ReactNode;
	params: Promise<{ courseId: string }>;
}) => {
	const params = await paramsPromise;
	const context = await getWebsiteContext();
	if (!context) redirect('/sign-in');
	if (!/^[0-9a-f-]{36}$/i.test(params.courseId)) notFound();
	if (!(await context.repository.course(params.courseId)).length) notFound();
	return <>{children}</>;
};

export default CourseLayout;
