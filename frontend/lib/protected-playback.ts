import type { VideoSession } from '@/frontend/lib/video-session';

// Plays one protected video: the session and its renewal, the content key, the player library, and what each refusal means.
// docs/ai/LESSON-VIDEOS.md. The <video> element is the caller's; nothing here draws anything.

/** Why there is no picture, in a word the screen turns into a sentence. */
export type PlaybackProblem = 'processing' | 'failed' | 'elsewhere' | 'devices' | 'storage' | 'clock' | 'denied' | 'unsupported' | 'problem';

/** The part of Shaka Player that is used. */
type ShakaRequest = { allowCrossSiteCredentials: boolean };
type ShakaPlayer = {
  attach(video: HTMLVideoElement): Promise<unknown>; load(src: string, startTime?: number): Promise<unknown>; destroy(): Promise<unknown>;
  configure(config: object): unknown; retryStreaming(): boolean; addEventListener(type: 'error', listener: (e: { detail?: StreamError }) => void): void;
  getNetworkingEngine(): { registerRequestFilter(filter: (type: unknown, request: ShakaRequest) => void): void } | null;
};
export type ShakaLibrary = { polyfill: { installAll(): void }; Player: { new(): ShakaPlayer; isBrowserSupported(): boolean } };
export type StreamError = { code: number; severity?: number; data?: unknown[] };

const LIBRARY = '/vendor/shaka-player.hls.js';
let library: Promise<ShakaLibrary | null> | null = null;
/** Loaded only when someone opens a protected video. next.config.js puts the file there from the pinned package. null: not there. */
export function loadPlayerLibrary(): Promise<ShakaLibrary | null> {
  return library ??= new Promise(done => {
    const script = document.createElement('script');
    script.src = LIBRARY;
    script.onload = () => done((window as unknown as { shaka?: ShakaLibrary }).shaka ?? null);
    script.onerror = () => { script.remove(); library = null; done(null); };
    document.head.append(script);
  });
}

export function startProblem(error: unknown): PlaybackProblem {
  const { status = 0, code } = (error ?? {}) as { status?: number; code?: string };
  if (code === 'storage') return 'storage';
  if (status === 409) return code === 'failed' || code === 'video_failed' ? 'failed' : 'processing';
  if (status === 423) return 'elsewhere';
  if (code === 'device_limit') return 'devices';
  if (code === 'device_required') return 'clock'; // the signed start carries this device's time
  return status === 401 || status === 403 || status === 404 ? 'denied' : 'problem';
}

export type StreamAction = 'renew' | 'retry' | 'wait' | 'elsewhere' | 'ignore' | 'stop';
/** What to do about a player error. 1001: the server answered with an error status; 1002, 1003: no answer. Severity 2 cannot be survived. */
export function streamAction(error: StreamError): StreamAction {
  if (error.code === 1002 || error.code === 1003) return 'retry';
  if (error.code !== 1001) return error.severity === 2 ? 'stop' : 'ignore';
  const status = Number(error.data?.[1]);
  return status === 401 ? 'renew' : status === 429 ? 'wait' : status === 423 ? 'elsewhere' : status >= 500 ? 'retry' : 'stop';
}

const toBase64Url = (hex: string) => btoa((hex.match(/../g) ?? []).map(h => String.fromCharCode(parseInt(h, 16))).join('')).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
const toHex = (b64u: string) => Array.from(atob(b64u.replaceAll('-', '+').replaceAll('_', '/')), c => c.charCodeAt(0).toString(16).padStart(2, '0')).join('');

type Fetch = (url: string, init: RequestInit) => Promise<Response>;
/** The content key of an encrypted video, for a viewer whose session was accepted, as Shaka's {key id: key}. */
export async function contentKeys(session: Pick<VideoSession, 'gatewayUrl' | 'videoId' | 'keyId'>, fetcher: Fetch): Promise<Record<string, string>> {
  if (!session.keyId) return {};
  const kid = toBase64Url(session.keyId);
  const answer = await fetcher(`${session.gatewayUrl}/v/${encodeURIComponent(session.videoId)}/license`, {
    method: 'POST', credentials: 'include', cache: 'no-store', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ kids: [kid], type: 'temporary' }),
  });
  const body = await answer.json().catch(() => null) as { keys?: { kid?: string; k?: string }[]; error?: { code?: string } } | null;
  // No such key: the video was replaced between the pass and this request. Starting again gets the new one.
  if (!answer.ok) throw Object.assign(new Error('The content key was refused.'), { status: answer.status === 404 ? 0 : answer.status, code: body?.error?.code });
  const key = body?.keys?.find(k => k.kid === kid)?.k;
  const hex = typeof key === 'string' ? toHex(key) : '';
  if (hex.length !== 32) throw new Error('The content key was not usable.');
  return { [session.keyId]: hex };
}

export type PlaybackDeps = {
  start: () => Promise<VideoSession>;
  library: () => Promise<ShakaLibrary | null>;
  fetch: Fetch;
  setTimeout: (run: () => void, ms: number) => unknown;
  clearTimeout: (timer: unknown) => void;
};
export type PlaybackEvents = { onSession(session: VideoSession): void; onReady(): void; onProblem(problem: PlaybackProblem): void };

/** One attempt at playing. After onProblem it is over: destroy it and make another to try again. */
export function createProtectedPlayback(video: HTMLVideoElement, deps: PlaybackDeps, events: PlaybackEvents) {
  let over = false, player: ShakaPlayer | null = null, renewal: unknown = null, pause: unknown = null, misses = 0, tries = 0, src = '';

  function end(problem: PlaybackProblem) { if (over) return; stop(); video.pause(); events.onProblem(problem); }
  function stop() {
    over = true;
    if (renewal !== null) deps.clearTimeout(renewal);
    if (pause !== null) deps.clearTimeout(pause);
  }
  async function open(): Promise<VideoSession> {
    const session = await deps.start();
    if (!over) {
      misses = 0;
      events.onSession(session);
      if (renewal !== null) deps.clearTimeout(renewal);
      // Well before the end, so a failed renewal still has time to be repeated.
      renewal = deps.setTimeout(() => void renew(), Math.max(5, session.lifetimeSeconds * 0.55) * 1000);
    }
    return session;
  }
  /** What is already on the screen keeps playing while this fails; only a refusal ends it. */
  async function renew(): Promise<boolean> {
    if (over) return false;
    try { await open(); return true; } catch (error) {
      if (over) return false;
      const problem = startProblem(error);
      if (problem !== 'problem' && problem !== 'clock') { end(problem); return false; }
      misses++;
      if (renewal !== null) deps.clearTimeout(renewal);
      renewal = deps.setTimeout(() => void renew(), Math.min(15_000, 1000 * 2 ** misses));
      return false;
    }
  }
  function resume(ms: number) {
    if (pause !== null) deps.clearTimeout(pause);
    pause = deps.setTimeout(() => { if (!over && player && !player.retryStreaming()) void player.load(src, video.currentTime).catch(() => end('problem')); }, ms);
  }
  function onError(error: StreamError) {
    if (over) return;
    const action = streamAction(error);
    if (action === 'ignore') return;
    if (action === 'elsewhere') return end('elsewhere');
    if (action === 'wait') return resume(3000); // the allowance for new video grows by one piece every few seconds
    if (action === 'stop' || ++tries > 5) return end('problem');
    if (action === 'renew') void renew().then(ok => resume(ok ? 0 : 3000)); else resume(1000 * tries);
  }

  async function run() {
    try {
      const [session, shaka] = await Promise.all([open(), deps.library()]);
      if (over) return;
      src = `${session.gatewayUrl}/v/${encodeURIComponent(session.videoId)}/hls/master.m3u8`;
      shaka?.polyfill.installAll();
      if (shaka?.Player.isBrowserSupported()) {
        const keys = await contentKeys(session, deps.fetch);
        if (over) return;
        player = new shaka.Player();
        let loaded = false;
        player.addEventListener('error', e => { if (loaded && e.detail) onError(e.detail); });
        await player.attach(video);
        player.configure({ drm: { clearKeys: keys }, abr: { restrictToElementSize: true }, streaming: { bufferingGoal: 30, bufferBehind: 60 } });
        player.getNetworkingEngine()?.registerRequestFilter((_type, request) => { request.allowCrossSiteCredentials = true; });
        if (over) return;
        await player.load(src);
        loaded = true;
      } else if (!session.keyId && video.canPlayType('application/vnd.apple.mpegurl')) {
        video.src = src; // Safari plays a clear video by itself; its errors come from the element
      } else return end('unsupported');
      if (!over) events.onReady();
    } catch (error) {
      const code = (error as { code?: unknown } | null)?.code;
      if (typeof code !== 'number') return end(startProblem(error));
      // 6xxx: the browser has no way to use the key. 4032: it has no decoder for the video.
      const action = streamAction(error as StreamError);
      end(action === 'elsewhere' ? 'elsewhere' : code >= 6000 && code < 7000 || code === 4032 ? 'unsupported' : 'problem');
    }
  }
  const moved = () => { tries = 0; };
  video.addEventListener('timeupdate', moved);
  const broken = () => { if (!player && video.error) end('problem'); };
  video.addEventListener('error', broken);
  void run();
  return {
    async destroy() {
      stop();
      video.removeEventListener('timeupdate', moved); video.removeEventListener('error', broken);
      const old = player; player = null;
      await old?.destroy().catch(() => undefined);
      if (!old && src) { video.removeAttribute('src'); video.load(); }
    },
  };
}
