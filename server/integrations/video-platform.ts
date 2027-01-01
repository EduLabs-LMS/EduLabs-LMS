import 'server-only';

// The LMS server's side of the video platform's upload interface. LMS_API_TOKEN is read here and nowhere else; it can open, finish and
// close uploads and read a video's status, and nothing more. It never leaves this module. docs/ai/LESSON-VIDEOS.md.

export type PlatformConfig = { origin: string; token: string; uploadOrigin: string | null };
export type PlatformUpload = { jobId: string; videoId: string; partSize: number; parts: { url: string; headers: Record<string, string> }[] };
export type PlatformJobState = 'uploading' | 'processing' | 'ready' | 'failed';
export type PlatformVideo = { jobId: string; state: PlatformJobState; failure: 'cancelled' | 'file' | 'encoding' | null; playable: boolean; keyId: string | null; seconds: number | null };
export type PlatformError = Error & { platformStatus: number };

const failure = (status: number): PlatformError => Object.assign(new Error('The video platform did not accept the request.'), { platformStatus: status });
export const platformStatus = (error: unknown): number | null => (error as PlatformError | null)?.platformStatus ?? null;
const httpsOrigin = (value: string | undefined) => { try { const u = new URL(value ?? ''); return u.protocol === 'https:' && !u.username && !u.password ? u.origin : null; } catch { return null; } };

/** null while the settings are missing or unusable: the feature is then off. */
export function platformConfig(env: Record<string, string | undefined> = process.env): PlatformConfig | null {
  const origin = httpsOrigin(env.VIDEO_GATEWAY_URL), token = env.LMS_API_TOKEN ?? '';
  return origin && /^[\x21-\x7e]{32,}$/.test(token) ? { origin, token, uploadOrigin: httpsOrigin(env.VIDEO_UPLOAD_ORIGIN) } : null;
}

type Fetch = (url: string, init: RequestInit) => Promise<Response>;
type Json = Record<string, unknown>;
const object = (v: unknown): Json => v && typeof v === 'object' && !Array.isArray(v) ? v as Json : {};
const text = (v: unknown, pattern: RegExp) => typeof v === 'string' && pattern.test(v) ? v : null;
const VIDEO = /^v-[a-z0-9]{10}$/, JOB = /^j-[a-z0-9]{8,64}$/;

/** What the platform says about a video, in the LMS's own words. null when the answer is not about an upload. */
export function readVideo(body: unknown): PlatformVideo | null {
  const video = object(body), job = object(video.job), jobId = text(job.jobId, JOB);
  const states: Record<string, PlatformJobState> = { uploading: 'uploading', queued: 'processing', encoding: 'processing', publishing: 'processing', ready: 'ready', failed: 'failed' };
  const state = typeof job.state === 'string' && Object.hasOwn(states, job.state) ? states[job.state] : null;
  if (!jobId || !state) return null;
  const version = object(object(video.versions)[typeof video.currentVersion === 'string' ? video.currentVersion : '']);
  const playable = video.state === 'ready' && typeof version.hlsPrefix === 'string';
  const error = typeof job.lastError === 'string' ? job.lastError : '';
  const seconds = typeof version.durationSec === 'number' && version.durationSec > 0 ? Math.min(86400, Math.ceil(version.durationSec)) : null;
  return {
    // "ready" means it plays. A job that says so while the video does not (taken down, or a moment too early) is still not ready.
    jobId, state: state === 'ready' && !playable ? 'processing' : state,
    failure: state !== 'failed' ? null : error === 'upload aborted' ? 'cancelled' : /^the file is not /.test(error) ? 'file' : 'encoding',
    playable, keyId: playable ? text(version.keyId, /^[0-9a-f]{32}$/) : null, seconds: playable ? seconds : null,
  };
}

export function videoPlatform(config: PlatformConfig, fetcher: Fetch = fetch) {
  async function call(method: 'GET' | 'POST', path: string, body?: unknown): Promise<unknown> {
    let response: Response;
    try {
      response = await fetcher(config.origin + path, {
        method, cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(30_000),
        headers: { Authorization: `Bearer ${config.token}`, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
    } catch { throw failure(0); }
    if (!response.ok) {
      // The path's ids are opaque; the answer's text is not logged.
      console.error('Video platform request refused', { method, path: path.replace(/[vj]-[a-z0-9]+/g, '*'), status: response.status });
      throw failure(response.status);
    }
    try { return await response.json(); } catch { throw failure(0); }
  }
  const close = (jobId: string) => call('POST', `/uploads/${jobId}/abort`).then(() => undefined);
  return {
    /** `replace`: new media for a video the platform already has; what plays now keeps playing until it is ready. */
    async open(input: { title: string; filename: string; size: number; replace: string | null }): Promise<PlatformUpload> {
      const answer = object(await call('POST', '/admin/jobs', { title: input.title, filename: input.filename, size: input.size, ...(input.replace ? { videoId: input.replace } : {}) }));
      const jobId = text(answer.jobId, JOB), videoId = text(answer.videoId, VIDEO), partSize = answer.partSize;
      const allowed = [config.origin, config.uploadOrigin];
      const parts = (Array.isArray(answer.partUrls) ? answer.partUrls : []).map(p => {
        const part = object(p), headers = object(part.headers);
        return { url: typeof part.url === 'string' ? part.url : '', headers: Object.fromEntries(Object.entries(headers).filter((h): h is [string, string] => typeof h[1] === 'string')) };
      });
      const sized = typeof partSize === 'number' && partSize > 0 && parts.length === Math.ceil(input.size / partSize);
      // The browser may only send to origins the page's security policy names; anything else would fail there without a reason.
      const reachable = parts.every(p => { const origin = httpsOrigin(p.url); return origin !== null && allowed.includes(origin); });
      const safe = !JSON.stringify(parts).includes(config.token);
      if (!jobId || !videoId || !sized || !reachable || !safe) {
        console.error('Video platform opened an unusable upload', { ids: Boolean(jobId && videoId), sized, reachable, safe });
        if (jobId) await close(jobId).catch(() => undefined);
        throw failure(0);
      }
      return { jobId, videoId, partSize: partSize as number, parts };
    },
    finish: (jobId: string, parts: { partNumber: number; etag: string }[]) => call('POST', `/uploads/${jobId}/complete`, { parts }).then(() => undefined),
    close,
    video: async (videoId: string) => readVideo(await call('GET', `/admin/videos/${encodeURIComponent(videoId)}`)),
  };
}
export type VideoPlatform = ReturnType<typeof videoPlatform>;
