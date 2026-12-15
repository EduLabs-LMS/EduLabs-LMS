import { WebsiteGroups, type WebsiteSearch } from '../../_components/website-pages';

const GroupPage = async ({ searchParams }: { searchParams: Promise<WebsiteSearch> }) => <WebsiteGroups search={await searchParams} />;

export default GroupPage;
