import { z } from 'zod';
import { learningEdit, lessonFileFormats, lessonId as uuid, lessonPlayback, type LearningEdit } from '@/shared/contracts/lessons';
import { contentFailure, type ContentFailure } from '@/shared/course-content';

/** The lesson editor (claude/lesson-editor-01): pure helpers shared by the route, the screen and the tests. The database decides everything. */
export type EditorFile = { id: string; name: string; assetId: string };
export type EditorPart = {
  id: string; title: string; description: string; position: number; status: 'draft' | 'published';
  videoUrl: string | null; videoAssetId: string | null; thumbnailAssetId: string | null; updatedAt: string; files: EditorFile[];
};
export type EditorLesson = {
  id: string; title: string; description: string; status: 'draft' | 'published'; updatedAt: string; coverAssetId: string | null;
  /** "1.2": the chapter's stored number and the lesson's place in it, as the Content section shows it. */
  label: string; contentItems: number;
};
/** archived and canEdit come from public.course_structure, the read the Content section uses to decide. */
export type LessonEditorData = { courseId: string; archived: boolean; canEdit: boolean; lesson: EditorLesson; parts: EditorPart[] };

/**
 * The only edit_learning_content actions the editor sends. Publish / Unpublish lesson go through the Content route (edit_course_structure).
 * delete_segment (draft migration 20261212120000) has its own strict shape here: the learningEdit contract (shared/contracts/lessons.ts) is a
 * pinned backend file (teacher-foundation.test.cjs) and stays as it is, so the old learning edit route does not gain the action.
 */
export const EDITOR_ACTIONS = ['edit_lesson', 'set_lesson_cover', 'create_segment', 'edit_segment', 'reorder_segments', 'attach_resource', 'remove_resource', 'delete_segment'] as const;
export type EditorAction = typeof EDITOR_ACTIONS[number];
export type EditorEdit = Omit<LearningEdit, 'action'> & { action: EditorAction };
export const deleteSegment = z.object({ action: z.literal('delete_segment'), id: uuid, parentId: z.null(), updatedAt: z.string().datetime({ offset: true }), data: z.object({}).strict() }).strict();
export const isEditorAction = (action: string): action is EditorAction => (EDITOR_ACTIONS as readonly string[]).includes(action);

/** Only the editor's actions, and each one aimed at this lesson: the lesson itself, or a new or reordered part of it. */
export function editorEdit(body: unknown, lessonId: string): EditorEdit | null {
  const removal = deleteSegment.safeParse(body);
  if (removal.success) return removal.data.id === lessonId ? null : removal.data as EditorEdit;
  const parsed = learningEdit.safeParse(body);
  if (!parsed.success || !isEditorAction(parsed.data.action)) return null;
  const edit = parsed.data as EditorEdit;
  if ((edit.action === 'edit_lesson' || edit.action === 'set_lesson_cover') && edit.id !== lessonId) return null;
  if ((edit.action === 'create_segment' || edit.action === 'reorder_segments') && (edit.parentId !== lessonId || edit.id !== null)) return null;
  if (!['edit_lesson', 'set_lesson_cover', 'create_segment', 'reorder_segments'].includes(edit.action) && (!edit.id || edit.id === lessonId || edit.parentId !== null)) return null;
  return edit;
}

export const LESSON_TITLE_MAX = 200, NOTES_MAX = 100000;
export const lessonEditorPath = (courseId: string, lessonId: string) => `/teacher/settings/courses/${courseId}/lessons/${lessonId}`;
export const lessonEditorApi = (courseId: string, lessonId: string) => `/api/teacher/courses/${courseId}/lessons/${lessonId}`;
export { lessonEditorPattern } from '@/shared/teacher-course-page';

/** Parts in their order. Positions may have gaps after a delete; the screen numbers parts by their order. */
export const inOrder = (parts: readonly EditorPart[]) => [...parts].sort((a, b) => a.position - b.position || (a.id < b.id ? -1 : 1));

// ---- the payloads, one per action, each with the version the screen read
const edit = (action: EditorAction, id: string | null, parentId: string | null, updatedAt: string | null, data: EditorEdit['data']): EditorEdit => ({ action, id, parentId, updatedAt, data });
/** edit_lesson also writes the status: the one the screen read is sent back unchanged (publishing is a separate action). */
export const lessonTextEdit = (lesson: EditorLesson, title: string, description: string) => edit('edit_lesson', lesson.id, null, lesson.updatedAt, { title: title.trim(), description, status: lesson.status });
export const coverEdit = (lesson: EditorLesson, assetId: string | null) => edit('set_lesson_cover', lesson.id, null, lesson.updatedAt, { cover_asset_id: assetId });
export const createPartEdit = (lessonId: string, title: string) => edit('create_segment', null, lessonId, null, { title: title.trim() });
/** edit_segment writes every field, so the ones not being changed are sent as read (the thumbnail too, which this screen does not show). */
export function partEdit(part: EditorPart, changes: Partial<Pick<EditorPart, 'title' | 'description' | 'status' | 'videoUrl' | 'videoAssetId'>>) {
  const next = { ...part, ...changes };
  return edit('edit_segment', part.id, null, part.updatedAt, {
    title: next.title.trim(), description: next.description, status: next.status,
    video_url: next.videoUrl ?? '', video_asset_id: next.videoAssetId, thumbnail_asset_id: next.thumbnailAssetId,
  });
}
export function reorderPartsEdit(lessonId: string, parts: readonly EditorPart[], from: number, to: number): EditorEdit | null {
  const rows = inOrder(parts);
  if (from === to || from < 0 || to < 0 || from >= rows.length || to >= rows.length) return null;
  const [row] = rows.splice(from, 1); rows.splice(to, 0, row);
  return edit('reorder_segments', null, lessonId, null, { items: rows.map(p => ({ id: p.id, updated_at: p.updatedAt })) });
}
export const attachEdit = (part: EditorPart, name: string, assetId: string) => edit('attach_resource', part.id, null, part.updatedAt, { name: name.slice(0, 200), asset_id: assetId });
export const removeFileEdit = (part: EditorPart, fileId: string) => edit('remove_resource', part.id, null, part.updatedAt, { resource_id: fileId });
export const deletePartEdit = (part: EditorPart) => edit('delete_segment', part.id, null, part.updatedAt, {});

/** A part the database will refuse to publish: no video, no notes, no file, and no content item in its lesson. */
export const partIsEmpty = (part: EditorPart, lesson: EditorLesson) => !part.videoUrl && !part.videoAssetId && !part.description.trim() && !part.files.length && !lesson.contentItems;

// ---- a video link: YouTube or Vimeo only here (an MP4 is uploaded), checked with the same lessonPlayback the student page plays with
export type LinkProblem = 'empty' | 'too_long' | 'not_link' | 'not_https' | 'unsupported';
export function videoLinkProblem(raw: string): LinkProblem | null {
  const value = raw.trim();
  if (!value) return 'empty';
  if (value.length > 2048) return 'too_long';
  let url: URL;
  try { url = new URL(value); } catch { return 'not_link'; }
  if (url.protocol !== 'https:') return url.protocol === 'http:' ? 'not_https' : 'not_link';
  return lessonPlayback(value)?.kind === 'embed' ? null : 'unsupported';
}

// ---- files: what may be attached and how big, in plain words
export const FILE_TYPES = ['application/pdf', 'image/png', 'image/jpeg', 'image/webp'] as const;
export const VIDEO_TYPE = 'video/mp4', COVER_TYPES = ['image/png', 'image/jpeg', 'image/webp'] as const;
export const megabytes = (mime: string) => Math.floor(lessonFileFormats[mime].limit / 1_000_000);
export type FileProblem = 'type' | 'size';
export function fileProblem(file: { type: string; size: number }, allowed: readonly string[]): FileProblem | null {
  if (!allowed.includes(file.type) || !Object.prototype.hasOwnProperty.call(lessonFileFormats, file.type)) return 'type';
  return !file.size || file.size > lessonFileFormats[file.type].limit ? 'size' : null;
}

// ---- replies
export type EditorFailure = ContentFailure | { kind: 'needs_content' };
/** The screen's reading of a reply; `status` null when no reply arrived. A part with nothing in it is refused at the part, in plain words. */
export function editorFailure(status: number | null, body: unknown): EditorFailure {
  if (status === 400 && body && typeof body === 'object' && (body as { kind?: unknown }).kind === 'needs_content') return { kind: 'needs_content' };
  return contentFailure(status, body);
}
/** The database's message for a part published with nothing in it (edit_learning_content, edit_segment). */
export const NEEDS_CONTENT = 'Add video, notes or a resource first';
