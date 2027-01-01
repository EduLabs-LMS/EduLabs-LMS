import 'server-only';
import { platformConfig, platformStatus, videoPlatform } from '@/server/integrations/video-platform';
import { getSupabaseServerClient } from '@/server/integrations/supabase';
import { recordLessonVideo, syncLessonVideo, type DatabaseError } from '@/server/services/lesson-video-sync';
import { personLimit } from '@/server/services/rate-limit';
import { passConfig } from '@/server/services/video-pass';
import { planLimit } from '@/shared/plan-limit';
import { videoFileName, videoFileProblem, type LessonVideo, type LessonVideoError, type LessonVideoRequest, type LessonVideos, type VideoUploadTicket } from '@/shared/contracts/lesson-video';

// A teacher's protected video in a lesson part (docs/ai/LESSON-VIDEOS.md). The database decides who may do what, on every call, as the
// signed-in person; the video platform is asked only after it agreed.

export type VideoResult = { status: number; body: LessonVideos | { videos: LessonVideos; upload?: VideoUploadTicket } | { kind: LessonVideoError; message?: string } };
type Row = Omit<LessonVideo, 'partId'> & { segmentId: string; videoId: string; jobId: string | null };

const STATUS: Record<LessonVideoError, number> = { signin: 401, denied: 403, archived: 409, changed: 409, busy: 409, plan: 409, needs_content: 409, invalid: 400, type: 415, file: 415, size: 413, tries: 429, off: 404, failed: 503 };
export const videoRefusal = (kind: LessonVideoError, message?: string): VideoResult => ({ status: STATUS[kind], body: { kind, ...(message ? { message } : {}) } });

function databaseRefusal(error: DatabaseError): VideoResult {
  const limit = planLimit(error);
  if (limit) return videoRefusal('plan', limit.message);
  if (error.code === 'PT409') return videoRefusal((error.details ?? '').includes('"archived"') ? 'archived' : 'changed');
  if (error.code === '42501') return videoRefusal(error.message === 'Content unavailable' ? 'changed' : 'denied');
  return videoRefusal(error.code === '23514' ? 'needs_content' : 'failed');
}

/** Uploading makes sense only where the result can be watched, so both halves of the settings are needed. */
export async function lessonVideosEnabled(): Promise<boolean> {
  return platformConfig() !== null && await passConfig().then(() => true, () => false);
}

async function call(name: 'lesson_videos' | 'lesson_video_begin' | 'lesson_video_remove', args: Record<string, string>): Promise<{ data: unknown; error: DatabaseError | null }> {
  const client = await getSupabaseServerClient();
  return await client.rpc(name as never, args as never) as { data: unknown; error: DatabaseError | null };
}
/** What the browser sees: never the platform's ids. */
const shown = (row: Row): LessonVideo => ({ partId: row.segmentId, state: row.state, playable: row.playable, failure: row.failure, filename: row.filename, updatedAt: row.updatedAt });

/** A lesson's videos, each unfinished one asked about first (`sync`). */
async function rows(courseId: string, lessonId: string, sync: boolean): Promise<{ rows: Row[] } | { error: DatabaseError }> {
  const { data, error } = await call('lesson_videos', { p_course: courseId, p_lesson: lessonId });
  if (error) return { error };
  const found = (Array.isArray(data) ? data : []) as Row[];
  if (!sync) return { rows: found };
  return { rows: await Promise.all(found.map(async row => {
    const news = row.jobId ? await syncLessonVideo({ videoId: row.videoId, jobId: row.jobId, state: row.state, playable: row.playable }) : null;
    return news ? { ...row, state: news.state, playable: news.playable, failure: news.failure } : row;
  })) };
}

export async function readLessonVideos(courseId: string, lessonId: string): Promise<VideoResult> {
  if (!await lessonVideosEnabled()) return { status: 200, body: { enabled: false, videos: [] } };
  const read = await rows(courseId, lessonId, true);
  return 'error' in read ? databaseRefusal(read.error) : { status: 200, body: { enabled: true, videos: read.rows.map(shown) } };
}

/** One change, then the lesson's videos as they are now. */
export async function changeLessonVideo(userId: string, courseId: string, lessonId: string, request: LessonVideoRequest): Promise<VideoResult> {
  const config = platformConfig();
  if (!config || !await lessonVideosEnabled()) return videoRefusal('off');
  const platform = videoPlatform(config), part = { p_course: courseId, p_segment: request.partId };
  const client = await getSupabaseServerClient();
  // The part must be one of the lesson in the address, so the answer shows what changed.
  const owner = await client.from('lesson_segments').select('lesson_id').eq('id', request.partId).maybeSingle();
  if (owner.error) return databaseRefusal(owner.error);
  if (owner.data?.lesson_id !== lessonId) return videoRefusal('changed');
  const done = async (upload?: VideoUploadTicket): Promise<VideoResult> => {
    const read = await rows(courseId, lessonId, false);
    return 'error' in read ? databaseRefusal(read.error) : { status: 200, body: { videos: { enabled: true, videos: read.rows.map(shown) }, ...(upload ? { upload } : {}) } };
  };

  if (request.action === 'start') {
    const problem = videoFileProblem({ name: request.filename, size: request.size });
    if (problem) return videoRefusal(problem === 'type' ? 'type' : problem === 'size' ? 'size' : 'invalid');
    if (!(await personLimit('videoUpload', userId)).allowed) return videoRefusal('tries');
    const begin = await call('lesson_video_begin', part);
    if (begin.error) return databaseRefusal(begin.error);
    const { title, video } = begin.data as { title: string; video: Row | null };
    if (video?.state === 'processing') return videoRefusal('busy');
    // An upload left open (a closed tab): the platform takes one at a time per video.
    if (video?.state === 'uploading' && video.jobId) await platform.close(video.jobId).catch(() => undefined);
    const file = { title, filename: videoFileName(request.filename), size: request.size };
    const replace = video && /^v-[a-z0-9]{10}$/.test(video.videoId) ? video.videoId : null;
    let opened;
    try {
      opened = await platform.open({ ...file, replace }).catch(error => {
        // A video the upload queue never made (linked by the operator): the part gets a new one.
        if (replace && platformStatus(error) === 404) return platform.open({ ...file, replace: null });
        throw error;
      });
    } catch (error) {
      const status = platformStatus(error);
      return videoRefusal(status === 409 ? 'busy' : status === 413 ? 'size' : status === 415 ? 'type' : 'failed');
    }
    const linked = await recordLessonVideo('lesson_video_link', { kind: 'link', segment: request.partId, video: opened.videoId, job: opened.jobId, filename: file.filename }, part)
      .catch((): { data: null; error: DatabaseError } => ({ data: null, error: { code: 'exchange' } }));
    if (linked.error) { await platform.close(opened.jobId).catch(() => undefined); return databaseRefusal(linked.error); }
    return done({ uploadId: opened.jobId, partSize: opened.partSize, parts: opened.parts });
  }

  if (request.action === 'remove') {
    const removed = await call('lesson_video_remove', part);
    if (removed.error) return databaseRefusal(removed.error);
    const gone = removed.data as Row | null;
    if (gone?.state === 'uploading' && gone.jobId) await platform.close(gone.jobId).catch(() => undefined);
    return done();
  }

  // finish and cancel: this part's own newest upload, by someone who may edit it. lesson_video_begin is that check, and changes nothing.
  const begin = await call('lesson_video_begin', part);
  if (begin.error) return databaseRefusal(begin.error);
  const row = (begin.data as { video: Row | null }).video;
  if (!row || row.jobId !== request.uploadId) return videoRefusal('changed');
  const open = { videoId: row.videoId, jobId: request.uploadId, state: row.state, playable: row.playable };
  if (request.action === 'cancel') {
    if (row.state !== 'uploading') return videoRefusal('busy');
    await platform.close(request.uploadId).catch(() => undefined);
    // A first upload leaves nothing behind; a replacement leaves the video it did not replace.
    if (!row.playable) { const removed = await call('lesson_video_remove', part); if (removed.error) return databaseRefusal(removed.error); }
    else await syncLessonVideo(open, true);
    return done();
  }
  if (row.state === 'processing' || row.state === 'ready') return done(); // the answer to an earlier finish was lost
  if (row.state === 'failed') return videoRefusal('changed');
  let refused: number | null = null;
  try { await platform.finish(request.uploadId, request.parts); } catch (error) { refused = platformStatus(error) ?? 0; }
  // Refused or not, the platform knows where the upload stands: a repeat of a finished one is fine, and a wrong file is recorded as failed.
  const news = await syncLessonVideo(open, true);
  if (refused !== null && news?.state !== 'processing' && news?.state !== 'ready') return videoRefusal(news?.failure === 'file' || refused === 415 ? 'file' : 'failed');
  return done();
}
