import { WebsiteHome, type WebsiteSearch } from '../../_components/website-pages';

const HomePage = async ({ searchParams }: { searchParams: Promise<WebsiteSearch> }) => <WebsiteHome search={await searchParams} />;

export default HomePage;
