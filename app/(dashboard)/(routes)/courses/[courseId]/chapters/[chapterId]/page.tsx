import { SecureLessonPage } from '../../../../../_components/secure-lesson-page';

const ChapterIdPage = async ({
	params: paramsPromise, searchParams,
}: {
	params: Promise<{ courseId: string; chapterId: string }>; searchParams: Promise<{offering?:string}>;
}) => {
	const params = await paramsPromise;
	return <SecureLessonPage courseId={params.courseId} segmentId={params.chapterId} offeringId={(await searchParams).offering}/>;
};

export default ChapterIdPage;
