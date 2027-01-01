import type { UploadedPart, VideoUploadTicket } from '@/shared/contracts/lesson-video';

// Sends a large video file in parts, straight to where the upload ticket says. A part that fails is sent again by itself; if it keeps
// failing, `run` can be called again and only the missing parts are sent. DOM-free, so it can be tested.

/** One PUT. Resolves with the part's ETag header; rejects with `status` (0: no connection). */
export type SendPart = (url: string, headers: Record<string, string>, body: Blob, onBytes: (sent: number) => void, signal: AbortSignal) => Promise<string>;
export class UploadStopped extends Error { constructor() { super('The upload was stopped.'); } }

const AT_ONCE = 3, TRIES = 4;
/** Trying again cannot help: the address or its permission is no longer good. */
const isFinal = (error: unknown) => { const status = (error as { status?: number }).status ?? 0; return status >= 400 && status < 500 && status !== 408 && status !== 429; };

export const sendPart: SendPart = (url, headers, body, onBytes, signal) => new Promise((resolve, reject) => {
  const fail = (status: number) => reject(Object.assign(new Error('A part of the video was not accepted.'), { status }));
  if (signal.aborted) { reject(new UploadStopped()); return; }
  const xhr = new XMLHttpRequest(), stop = () => xhr.abort();
  signal.addEventListener('abort', stop, { once: true });
  xhr.open('PUT', url);
  for (const [name, value] of Object.entries(headers)) xhr.setRequestHeader(name, value);
  xhr.upload.onprogress = e => onBytes(e.loaded);
  xhr.onloadend = () => signal.removeEventListener('abort', stop);
  xhr.onabort = () => reject(new UploadStopped());
  xhr.onerror = () => fail(0);
  xhr.onload = () => {
    const etag = xhr.getResponseHeader('ETag');
    if (xhr.status >= 200 && xhr.status < 300 && etag) resolve(etag); else fail(xhr.status >= 300 ? xhr.status : 0);
  };
  xhr.send(body);
});

export function createVideoUpload(file: Blob, ticket: VideoUploadTicket, onProgress: (percent: number) => void, send: SendPart = sendPart,
  wait: (ms: number) => Promise<void> = ms => new Promise(done => setTimeout(done, ms))) {
  const etags = new Map<number, string>(), sent = new Map<number, number>();
  let stop = new AbortController(), stopped = false;
  const size = (n: number) => Math.min(n * ticket.partSize, file.size) - (n - 1) * ticket.partSize;
  const report = () => {
    let bytes = 0;
    for (let n = 1; n <= ticket.parts.length; n++) bytes += etags.has(n) ? size(n) : Math.min(sent.get(n) ?? 0, size(n));
    // 100 is for a finished upload only.
    onProgress(etags.size === ticket.parts.length ? 100 : Math.min(99, Math.floor((bytes / file.size) * 100)));
  };
  async function one(n: number, signal: AbortSignal) {
    const part = ticket.parts[n - 1];
    for (let attempt = 1; ; attempt++) {
      if (signal.aborted) throw new UploadStopped();
      try {
        const from = (n - 1) * ticket.partSize;
        etags.set(n, await send(part.url, part.headers, file.slice(from, from + size(n)), bytes => { sent.set(n, bytes); report(); }, signal));
        report();
        return;
      } catch (error) {
        sent.delete(n); report();
        if (signal.aborted || error instanceof UploadStopped) throw new UploadStopped();
        if (isFinal(error) || attempt >= TRIES) throw error;
        await wait(1000 * 2 ** (attempt - 1));
      }
    }
  }
  return {
    /** Every part, or a rejection with what was sent kept for the next call. */
    async run(): Promise<UploadedPart[]> {
      if (stopped) throw new UploadStopped();
      stop = new AbortController();
      const { signal } = stop, missing = ticket.parts.map((_, i) => i + 1).filter(n => !etags.has(n));
      const worker = async () => { for (let n = missing.shift(); n !== undefined; n = missing.shift()) await one(n, signal); };
      const results = await Promise.allSettled(Array.from({ length: Math.min(AT_ONCE, missing.length) }, () => worker().catch(error => { stop.abort(); throw error; })));
      // The failure that stopped the others, not the others' "stopped".
      const failures = results.flatMap(r => r.status === 'rejected' ? [r.reason as unknown] : []);
      if (failures.length) throw stopped ? new UploadStopped() : failures.find(f => !(f instanceof UploadStopped)) ?? failures[0];
      return ticket.parts.map((_, i) => ({ partNumber: i + 1, etag: etags.get(i + 1)! }));
    },
    cancel() { stopped = true; stop.abort(); },
  };
}
export type VideoUpload = ReturnType<typeof createVideoUpload>;
