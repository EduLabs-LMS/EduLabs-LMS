import { WebsiteSearchCourses, type WebsiteSearch } from '../../_components/website-pages';

const SearchPage = async ({ searchParams }: { searchParams: Promise<WebsiteSearch> }) => <WebsiteSearchCourses search={await searchParams} />;

export default SearchPage;
