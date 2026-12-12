import 'server-only';
import { getSupabaseServerClient } from '@/server/integrations/supabase';
import { editableTeacherCourse } from '@/server/services/teacher-course';
import type { Json } from '@/shared/contracts/database.types';
import { buildTree, contentReply, type CourseStructure } from '@/shared/course-content';
import { NEEDS_CONTENT, type EditorEdit, type EditorPart, type LessonEditorData } from '@/shared/lesson-editor';

export type EditorResult = { status: number; body: Record<string, unknown> | LessonEditorData };
type DatabaseError = { code?: string | null; message?: string | null; details?: string | null };

/** The Content section's reply mapping, plus the one refusal that belongs to a part: publishing it with nothing in it. */
export function editorReply(error: DatabaseError): { status: number; body: Record<string, unknown> } {
  if (error.code === '23514' && error.message === NEEDS_CONTENT) return { status: 400, body: { kind: 'needs_content' } };
  return contentReply(error);
}

/**
 * One lesson for the editor, read as the signed-in person. public.course_structure decides who may see the course at all (course staff, an assistant
 * included, who is told canEdit false) and whether it is archived; the lesson, its parts and their files are then read under row-level security.
 */
export async function readLessonEditor(courseId: string, lessonId: string): Promise<EditorResult> {
  const client = await getSupabaseServerClient();
  const structure = await client.rpc('course_structure', { p_course_id: courseId });
  if (structure.error) return editorReply(structure.error);
  const course = structure.data as unknown as CourseStructure;
  const chapter = buildTree(course).find(c => c.lessons.some(l => l.id === lessonId));
  const row = chapter?.lessons.find(l => l.id === lessonId);
  if (!chapter || !row) return { status: 404, body: { kind: 'denied' } };
  const lesson = await client.from('lessons').select('id,title,description,status,updated_at,cover_asset_id').eq('id', lessonId).maybeSingle();
  if (lesson.error) return editorReply(lesson.error);
  if (!lesson.data) return { status: 404, body: { kind: 'denied' } };
  // A lesson holds at most 500 parts (edit_learning_content's limit), and a part's files are few: one page each is enough, in a stable order.
  const parts = await client.from('lesson_segments').select('id,title,description,position,status,video_url,video_asset_id,thumbnail_asset_id,updated_at').eq('lesson_id', lessonId).order('position').order('id').limit(500);
  if (parts.error) return editorReply(parts.error);
  const ids = (parts.data ?? []).map(p => p.id);
  const files = ids.length ? await client.from('lesson_resources').select('id,segment_id,name,media_asset_id').in('segment_id', ids).order('created_at').order('id').limit(1000) : { data: [], error: null };
  if (files.error) return editorReply(files.error);
  const l = lesson.data;
  return {
    status: 200,
    body: {
      courseId, archived: course.archived, canEdit: course.canEdit && !course.archived,
      lesson: { id: l.id, title: l.title, description: l.description ?? '', status: l.status === 'published' ? 'published' : 'draft', updatedAt: l.updated_at, coverAssetId: l.cover_asset_id ?? null, label: row.label, contentItems: row.contentBlocks },
      parts: (parts.data ?? []).map((p): EditorPart => ({
        id: p.id, title: p.title, description: p.description ?? '', position: p.position, status: p.status === 'published' ? 'published' : 'draft',
        videoUrl: p.video_url, videoAssetId: p.video_asset_id, thumbnailAssetId: p.thumbnail_asset_id, updatedAt: p.updated_at,
        files: (files.data ?? []).filter(f => f.segment_id === p.id).map(f => ({ id: f.id, name: f.name, assetId: f.media_asset_id })),
      })),
    },
  };
}

/**
 * One change, then a fresh read, so the screen always holds the versions the server now has. The same check as every other teacher write runs first; the database
 * function then authorizes again and locks the course. A failed read after a saved change is not a failed change: the reply says it was saved and gives no read.
 */
export async function applyLessonEdit(userId: string, courseId: string, lessonId: string, edit: EditorEdit): Promise<EditorResult> {
  if (!await editableTeacherCourse(userId, courseId)) return { status: 404, body: { kind: 'denied' } };
  const client = await getSupabaseServerClient();
  // A part named by a change must be one of THIS lesson's parts, so the fresh read below shows what changed. A part gone or moved reads as a change made elsewhere.
  if (edit.id && edit.id !== lessonId) {
    const owner = await client.from('lesson_segments').select('lesson_id').eq('id', edit.id).maybeSingle();
    if (owner.error) return editorReply(owner.error);
    if (owner.data?.lesson_id !== lessonId) return { status: 409, body: { kind: 'changed' } };
  }
  const { data, error } = await client.rpc('edit_learning_content', { p_course_id: courseId, p_action: edit.action, p_id: edit.id, p_parent_id: edit.parentId, p_updated_at: edit.updatedAt, p_data: edit.data as Json });
  if (error) return editorReply(error);
  const read = await readLessonEditor(courseId, lessonId).catch(() => null);
  return { status: 200, body: { id: data, editor: read?.status === 200 ? read.body : null } };
}
