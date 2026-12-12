import { notFound } from 'next/navigation';
import { ServerTimingMarker } from '@/app/(dashboard)/_components/server-timing-marker';
import { staffContext } from '@/app/(dashboard)/_components/teacher-home-pages';
import { LessonEditor } from '@/frontend/features/teacher-course/lesson-editor';
import { readLessonEditor } from '@/server/services/lesson-editor';
import { lessonId as uuid } from '@/shared/contracts/lessons';
import type { LessonEditorData } from '@/shared/lesson-editor';

/**
 * One lesson's editor. The exact path is allow-listed in middleware.ts. public.course_structure decides who may see the course (an assistant reads it with
 * canEdit false); anyone else gets the existing unavailable page (404). The database authorizes every write again.
 */
export default async function Page({ params }: { params: Promise<{ courseId: string; lessonId: string }> }) {
  await staffContext();
  const { courseId, lessonId } = await params;
  if (!uuid.safeParse(courseId).success || !uuid.safeParse(lessonId).success) notFound();
  const read = await readLessonEditor(courseId, lessonId).catch(() => null);
  if (read && [401, 403, 404].includes(read.status)) notFound();
  return <><LessonEditor key={lessonId} courseId={courseId} lessonId={lessonId} initial={read?.status === 200 ? read.body as LessonEditorData : null} /><ServerTimingMarker /></>;
}
