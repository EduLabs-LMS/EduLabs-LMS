import { WebsiteCourses, type WebsiteSearch } from '../../_components/website-pages';

const SelfLearningPage = async ({ searchParams }: { searchParams: Promise<WebsiteSearch> }) => <WebsiteCourses search={await searchParams} />;

export default SelfLearningPage;
