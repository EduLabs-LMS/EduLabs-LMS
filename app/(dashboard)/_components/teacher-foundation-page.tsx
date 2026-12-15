import { redirect } from 'next/navigation';
import { getWebsiteContext } from '@/server/services/website';
import { TeacherFoundationNotice } from '@/frontend/components/teacher-foundation-notice';
export async function TeacherFoundationPage({title}:{title:string}) {
 const context=await getWebsiteContext();if(!context)redirect('/sign-in');
 if(!context.memberships.some(m=>m.status==='active') || !(context.courseStaff.length || context.offeringStaff.length || context.memberships.some(m=>m.status==='active'&&['owner','admin','teacher','assistant'].includes(m.role))))redirect('/home');
 return <TeacherFoundationNotice title={title}/>;
}
