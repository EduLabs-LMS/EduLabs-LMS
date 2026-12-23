import { WebsiteCourse, type WebsiteSearch } from '../../../../_components/website-pages';
export default async function CourseDetail({ params, searchParams }: { params: Promise<{courseId:string}>; searchParams: Promise<WebsiteSearch> }) {
  return <WebsiteCourse courseId={(await params).courseId} search={await searchParams} />;
}
