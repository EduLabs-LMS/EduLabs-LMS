import { z } from 'zod';

// A teacher's protected video in a lesson part (docs/ai/LESSON-VIDEOS.md): what the browser and the LMS server say to each other.

/** The video platform's limits. It reads the real kind of file itself; the ending is only the first check. */
export const VIDEO_FILE_ENDINGS = ['mp4', 'mov', 'mkv', 'webm'] as const;
export const VIDEO_FILE_MAX = 4 * 1024 ** 3;
export const VIDEO_PARTS_MAX = 200;

export type LessonVideoState = 'uploading' | 'processing' | 'ready' | 'failed';
export type LessonVideoFailure = 'cancelled' | 'file' | 'encoding';
export type LessonVideo = {
  partId: string;
  /** The newest upload. */
  state: LessonVideoState;
  /** Something plays now: the newest upload, or the one it is replacing. */
  playable: boolean;
  failure: LessonVideoFailure | null;
  filename: string | null;
  updatedAt: string;
};
/** `enabled` false: this server has no video settings, and the editor shows what it always showed. */
export type LessonVideos = { enabled: boolean; videos: LessonVideo[] };

/** Where the browser sends the file. `headers` are this upload's own; no credential of the LMS is ever in them. */
export type VideoUploadTicket = { uploadId: string; partSize: number; parts: { url: string; headers: Record<string, string> }[] };
export type UploadedPart = { partNumber: number; etag: string };

const partId = z.string().uuid(), uploadId = z.string().regex(/^j-[a-z0-9]{8,64}$/);
export const lessonVideoRequest = z.discriminatedUnion('action', [
  z.object({ action: z.literal('start'), partId, filename: z.string().min(1).max(200), size: z.number().int().positive() }).strict(),
  z.object({ action: z.literal('finish'), partId, uploadId,
    parts: z.array(z.object({ partNumber: z.number().int().min(1).max(VIDEO_PARTS_MAX), etag: z.string().min(1).max(512) }).strict()).min(1).max(VIDEO_PARTS_MAX) }).strict(),
  z.object({ action: z.literal('cancel'), partId, uploadId }).strict(),
  z.object({ action: z.literal('remove'), partId }).strict(),
]);
export type LessonVideoRequest = z.infer<typeof lessonVideoRequest>;

export type VideoFileProblem = 'type' | 'size' | 'empty';
export function videoFileProblem(file: { name: string; size: number }): VideoFileProblem | null {
  const ending = /\.([a-z0-9]+)$/i.exec(file.name)?.[1]?.toLowerCase() ?? '';
  if (!(VIDEO_FILE_ENDINGS as readonly string[]).includes(ending)) return 'type';
  return !file.size ? 'empty' : file.size > VIDEO_FILE_MAX ? 'size' : null;
}
/** The platform takes names of at most 200 characters; the ending has to survive the cut. */
export const videoFileName = (name: string) => name.length <= 200 ? name : name.slice(0, 190) + name.slice(-10);

/** Why a request did not go through, in a word the screen turns into a sentence. */
export const LESSON_VIDEO_ERRORS = ['signin', 'denied', 'archived', 'changed', 'invalid', 'type', 'size', 'busy', 'plan', 'tries', 'needs_content', 'file', 'off', 'failed'] as const;
export type LessonVideoError = typeof LESSON_VIDEO_ERRORS[number];
