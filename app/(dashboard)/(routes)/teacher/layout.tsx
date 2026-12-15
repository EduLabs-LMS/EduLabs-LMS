import { getWebsiteContext } from '@/server/services/website';
import { redirect } from 'next/navigation';

const TeacherLayout = async ({ children }: { children: React.ReactNode }) => {
	const context = await getWebsiteContext();
	if (!context) redirect('/sign-in');
	if (!context.memberships.some(m => m.status === 'active') || !(context.courseStaff.length || context.offeringStaff.length || context.memberships.some(m => m.status === 'active' && ['owner','admin','teacher','assistant'].includes(m.role)))) redirect('/home');
	return <>{children}</>;
};

export default TeacherLayout;
