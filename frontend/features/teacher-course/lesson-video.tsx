'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { AlertCircle, Loader2 } from 'lucide-react';
import { Button } from '@/frontend/components/design/button';
import { Icon } from '@/frontend/components/design/icon';
import { L, useLanguage } from '@/frontend/components/language-provider';
import { ProtectedVideo } from '@/frontend/features/courses/lesson/protected-video';
import { actionToast } from '@/frontend/lib/action-toast';
import { createVideoUpload, UploadStopped, type VideoUpload } from '@/frontend/lib/video-upload';
import type { MessageKey } from '@/frontend/locales/messages';
import {
  LESSON_VIDEO_ERRORS, VIDEO_FILE_ENDINGS, videoFileName, videoFileProblem,
  type LessonVideo, type LessonVideoError, type LessonVideoRequest, type LessonVideos, type UploadedPart, type VideoUploadTicket,
} from '@/shared/contracts/lesson-video';

// The protected video of a lesson part, inside the partner's lesson editor (docs/ui/UPDATING.md, docs/ai/LESSON-VIDEOS.md). His file calls
// the hook once and the two components in one line each; everything else is here.

type Work = { step: 'starting' | 'sending' | 'finishing' | 'paused' | 'stopping' | 'removing'; percent: number; filename: string };
type Running = { upload: VideoUpload; uploadId: string; parts: UploadedPart[] | null };
const POLL_MS = 30_000;

const errorWords: Record<LessonVideoError, MessageKey> = {
  signin: 'tc.error.signin', denied: 'tc.content.denied', archived: 'tc.content.archived', changed: 'tc.content.changed', invalid: 'tc.content.invalid', failed: 'tc.content.failed',
  type: 'tc.video.err.type', size: 'tc.video.err.size', busy: 'tc.video.err.busy', plan: 'tc.video.err.plan', tries: 'tc.video.err.tries', needs_content: 'tc.video.err.needs_content', file: 'tc.video.fail.file', off: 'tc.video.err.off',
};

/** The lesson's protected videos: what the server knows, the uploads running in this tab, and the four things a teacher can do. */
export function useLessonVideos(courseId: string, lessonId: string) {
  const api = `/api/teacher/courses/${courseId}/lessons/${lessonId}/videos`;
  const [data, setData] = useState<LessonVideos | null>(null);
  const [work, setWork] = useState<Record<string, Work>>({});
  const [errors, setErrors] = useState<Record<string, LessonVideoError>>({});
  const running = useRef(new Map<string, Running>());
  const live = useRef(true), newest = useRef(0);

  const setPart = (id: string, next: Work | null) => { if (live.current) setWork(({ [id]: _old, ...rest }) => next ? { ...rest, [id]: next } : rest); };
  const setError = (id: string, next: LessonVideoError | null) => { if (live.current) setErrors(({ [id]: _old, ...rest }) => next ? { ...rest, [id]: next } : rest); };

  const read = useCallback(async () => {
    const mine = ++newest.current;
    try {
      const response = await fetch(api, { cache: 'no-store' });
      if (!response.ok) return;
      const next = await response.json() as LessonVideos;
      if (live.current && mine === newest.current) setData(next);
    } catch { /* the next read says it */ }
  }, [api]);
  useEffect(() => {
    const uploads = running.current;
    live.current = true;
    void read();
    return () => { live.current = false; uploads.forEach(r => r.upload.cancel()); uploads.clear(); };
  }, [read]);

  const processing = data?.videos.some(v => v.state === 'processing') ?? false;
  useEffect(() => {
    if (!processing) return;
    const timer = setInterval(() => { if (document.visibilityState === 'visible') void read(); }, POLL_MS);
    return () => clearInterval(timer);
  }, [processing, read]);

  // Leaving the page ends an upload; the browser asks first.
  const sending = Object.values(work).some(w => w.step !== 'removing');
  useEffect(() => {
    if (!sending) return;
    const warn = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ''; };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [sending]);

  const send = useCallback(async (request: LessonVideoRequest): Promise<{ upload?: VideoUploadTicket } | LessonVideoError> => {
    try {
      const response = await fetch(api, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(request) });
      const body = await response.json().catch(() => null) as { videos?: LessonVideos; upload?: VideoUploadTicket; kind?: LessonVideoError } | null;
      if (response.ok && body?.videos) { newest.current++; if (live.current) setData(body.videos); return body; }
      return body?.kind && LESSON_VIDEO_ERRORS.includes(body.kind) ? body.kind : 'failed';
    } catch { return 'failed'; }
  }, [api]);

  /** Sends what is missing, then tells the server. Stops at "paused" when a part or the last step keeps failing: nothing already sent is lost. */
  async function carryOn(partId: string, filename: string): Promise<boolean> {
    const current = running.current.get(partId);
    if (!current) return false;
    setError(partId, null);
    try {
      setPart(partId, { step: 'sending', percent: 0, filename });
      current.parts ??= await current.upload.run();
    } catch (error) {
      if (!(error instanceof UploadStopped)) setWork(w => ({ ...w, [partId]: { step: 'paused', percent: w[partId]?.percent ?? 0, filename } }));
      return false;
    }
    setPart(partId, { step: 'finishing', percent: 100, filename });
    const answer = await send({ action: 'finish', partId, uploadId: current.uploadId, parts: current.parts });
    if (answer === 'failed') { setPart(partId, { step: 'paused', percent: 100, filename }); return false; }
    running.current.delete(partId); setPart(partId, null);
    if (typeof answer === 'string') { setError(partId, answer); void read(); return false; }
    return true;
  }

  async function start(partId: string, file: File): Promise<boolean> {
    if (running.current.has(partId) || work[partId]) return false;
    const problem = videoFileProblem(file);
    if (problem) { setError(partId, problem === 'empty' ? 'invalid' : problem); return false; }
    setError(partId, null);
    const filename = videoFileName(file.name);
    setPart(partId, { step: 'starting', percent: 0, filename });
    const answer = await send({ action: 'start', partId, filename, size: file.size });
    if (typeof answer === 'string' || !answer.upload) { setPart(partId, null); setError(partId, typeof answer === 'string' ? answer : 'failed'); return false; }
    if (!live.current) return false;
    const upload = createVideoUpload(file, answer.upload, percent => { if (live.current) setWork(w => w[partId]?.step === 'sending' ? { ...w, [partId]: { ...w[partId], percent } } : w); });
    running.current.set(partId, { upload, uploadId: answer.upload.uploadId, parts: null });
    return carryOn(partId, filename);
  }
  async function cancel(partId: string) {
    const current = running.current.get(partId);
    if (!current) return;
    current.upload.cancel(); running.current.delete(partId);
    setWork(w => w[partId] ? { ...w, [partId]: { ...w[partId], step: 'stopping' } } : w);
    const answer = await send({ action: 'cancel', partId, uploadId: current.uploadId });
    setPart(partId, null);
    if (typeof answer === 'string') { setError(partId, answer); void read(); }
  }
  async function remove(partId: string): Promise<boolean> {
    if (work[partId]) return false;
    setError(partId, null);
    setPart(partId, { step: 'removing', percent: 0, filename: '' });
    const answer = await send({ action: 'remove', partId });
    setPart(partId, null);
    if (typeof answer === 'string') { setError(partId, answer); return false; }
    return true;
  }

  const of = (partId: string): LessonVideo | null => data?.videos.find(v => v.partId === partId) ?? null;
  return {
    enabled: data?.enabled ?? false,
    of,
    /** The part has a protected video, or one is on its way: the link and file choices step aside. */
    has: (partId: string) => Boolean(of(partId) || work[partId]),
    work: (partId: string): Work | null => work[partId] ?? null,
    error: (partId: string): LessonVideoError | null => errors[partId] ?? null,
    start, cancel, remove, retry: (partId: string) => carryOn(partId, work[partId]?.filename ?? ''),
  };
}
export type LessonVideosState = ReturnType<typeof useLessonVideos>;

function PickVideo({ partId, videos, label, disabled }: { partId: string; videos: LessonVideosState; label: MessageKey; disabled: boolean }) {
  const { t } = useLanguage();
  const input = useRef<HTMLInputElement>(null);
  const pick = (file: File) => void videos.start(partId, file).then(ok => { if (ok) actionToast(t('tc.video.sent')); });
  return <>
    <input ref={input} type="file" accept={[...VIDEO_FILE_ENDINGS.map(e => '.' + e), 'video/*'].join(',')} hidden tabIndex={-1} aria-hidden="true" data-protected-video-input
      onChange={e => { const file = e.target.files?.[0]; e.target.value = ''; if (file) pick(file); }} />
    <Button data-protected-video-pick data-focus={`video-pick-${partId}`} disabled={disabled} onClick={() => input.current?.click()}><Icon name="plus" size={16} /><L id={label} /></Button>
  </>;
}

/** What went wrong with the last thing this teacher did to the part's video. */
function VideoProblem({ partId, videos }: { partId: string; videos: LessonVideosState }) {
  const error = videos.error(partId);
  return error ? <div role="alert" data-protected-video-error={error} className="d-alert"><p className="d-alert-text"><AlertCircle aria-hidden className="d-alert-icon" /><span><L id={errorWords[error]} /></span></p></div> : null;
}

/** Instead of the plain MP4 upload, for a part with no video yet. */
export function LessonVideoUpload({ partId, videos, disabled }: { partId: string; videos: LessonVideosState; disabled: boolean }) {
  return <div className="d-stack-sm">
    <div className="d-part-upload-row">
      <PickVideo partId={partId} videos={videos} label="tc.video.upload" disabled={disabled} />
      <p className="d-meta"><L id="tc.video.hint" /></p>
    </div>
    <VideoProblem partId={partId} videos={videos} />
  </div>;
}

/** The part's protected video: its upload, its state and, when it is ready, the video itself as a student sees it. */
export function LessonVideoCard({ courseId, partId, title, videos, canEdit }: { courseId: string; partId: string; title: string; videos: LessonVideosState; canEdit: boolean }) {
  const { t } = useLanguage();
  const [watching, setWatching] = useState(false);
  const video = videos.of(partId), work = videos.work(partId);
  const busy = Boolean(work), name = work?.filename || video?.filename;
  const state: MessageKey | null = work ? null : !video ? null : video.state === 'ready' ? 'tc.video.ready' : video.state === 'processing' ? 'tc.video.processing' : video.state === 'uploading' ? 'tc.video.unfinished'
    : video.failure === 'cancelled' ? 'tc.video.fail.cancelled' : video.failure === 'file' ? 'tc.video.fail.file' : 'tc.video.fail.encoding';
  return <div data-protected-video={work ? work.step : video?.state ?? 'none'} className="d-stack-sm">
    {name && <p className="d-meta d-wrap"><bdi dir="auto">{name}</bdi></p>}
    {work && <div className="d-stack-xs">
      <p role="status" className="d-body">{work.step === 'paused' ? <L id="tc.video.paused" /> : work.step === 'sending' ? t('tc.video.sending', { percent: work.percent }) : <><Loader2 aria-hidden className="inline h-4 w-4 animate-spin" /> <L id="tc.video.wait" /></>}</p>
      {(work.step === 'sending' || work.step === 'paused') && <>
        <progress data-protected-video-progress value={work.percent} max={100} aria-label={t('tc.video.progress')} className="h-2 w-full" />
        {work.step === 'sending' && <p className="d-meta"><L id="tc.video.stay" /></p>}
        <div className="d-actions">
          <Button data-protected-video-cancel onClick={() => void videos.cancel(partId)}><L id="tc.cancel" /></Button>
          {work.step === 'paused' && <Button variant="primary" data-protected-video-retry onClick={() => void videos.retry(partId).then(ok => { if (ok) actionToast(t('tc.video.sent')); })}><L id="tc.video.again" /></Button>}
        </div>
      </>}
    </div>}
    {state && <p role="status" className="d-body"><L id={state} /></p>}
    {!work && video?.playable && video.state !== 'ready' && <p className="d-meta"><L id="tc.video.old_plays" /></p>}
    <VideoProblem partId={partId} videos={videos} />
    {video?.playable && !busy && (watching
      ? <ProtectedVideo courseId={courseId} segmentId={partId} title={t('tc.editor.video_title', { title })} />
      : <div className="d-actions"><Button data-protected-video-watch onClick={() => setWatching(true)}><Icon name="video" size={16} /><L id="tc.video.watch" /></Button></div>)}
    {canEdit && video && !busy && <div className="d-actions">
      {video.state !== 'processing' && <PickVideo partId={partId} videos={videos} label={video.playable ? 'tc.video.replace' : 'tc.video.choose'} disabled={false} />}
      <Button variant="tertiary" className="d-btn--danger-text" data-video-remove data-focus={`video-remove-${partId}`} onClick={() => void videos.remove(partId).then(ok => { if (ok) { setWatching(false); actionToast(t('tc.editor.saved')); } })}><L id="tc.editor.video_remove" /></Button>
    </div>}
  </div>;
}
