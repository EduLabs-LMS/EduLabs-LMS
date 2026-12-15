import { WebsiteCourse, type WebsiteSearch } from '../../../_components/website-pages';

const CourseIdPage = async ({ params: paramsPromise, searchParams }: { params: Promise<{ courseId: string }>; searchParams: Promise<WebsiteSearch> }) => {
	const params = await paramsPromise;
	return <WebsiteCourse courseId={params.courseId} search={await searchParams} />;
};

export default CourseIdPage;
