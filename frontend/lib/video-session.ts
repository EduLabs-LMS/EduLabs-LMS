import { browserKeyStore, createDeviceProver, type DeviceProof } from '@/frontend/lib/video-device';
import type { VideoPass } from '@/shared/contracts/video-pass';

/** What the gateway answers: the viewer is what a player draws as the watermark. */
export type VideoSession = {
  videoId: string; sessionId: string; expiresAt: number; gatewayUrl: string;
  /** How long this start is good for, from now. Not computed from expiresAt, which a wrong clock would spoil. */
  lifetimeSeconds: number;
  /** The public id of the content key, for an encrypted video. */
  keyId: string | null;
  viewer: { code: string; name?: string; userId?: string }; deter?: boolean;
};
export type VideoSessionError = Error & { status: number; code?: string };

const failure = (message: string, status: number, code?: string): VideoSessionError => Object.assign(new Error(message), { status, code });

/**
 * One playback start: a pass from the LMS, a device proof from this browser, then the gateway's POST /session, which sets the
 * HttpOnly cookie for the video. Called again before the lifetime ends to renew (frontend/lib/protected-playback.ts).
 */
export function createVideoSession(fetcher: typeof fetch = (...args) => fetch(...args), prove: (videoId: string) => Promise<DeviceProof> = createDeviceProver(browserKeyStore)) {
  async function start(courseId: string, segmentId: string): Promise<VideoSession> {
    const issued = await fetcher(`/api/learning/${courseId}/video-pass`, {
      method: 'POST', credentials: 'same-origin', cache: 'no-store', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ segmentId }),
    });
    const pass = await issued.json() as VideoPass & { error?: string; code?: string };
    if (!issued.ok) throw failure(pass.error ?? 'Video playback is unavailable.', issued.status, pass.code);
    const answer = await fetcher(`${pass.gatewayUrl}/session`, {
      method: 'POST', credentials: 'include', cache: 'no-store', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ videoId: pass.videoId, grant: pass.grant, device: await prove(pass.videoId) }),
    });
    const body = await answer.json() as VideoSession & { error?: { code?: string; message?: string } };
    if (!answer.ok) throw failure(body.error?.message ?? 'Video playback is unavailable.', answer.status, body.error?.code);
    return { ...body, gatewayUrl: pass.gatewayUrl, lifetimeSeconds: pass.lifetimeSeconds, keyId: pass.keyId };
  }
  // The first answer sets this browser's cookie; a second start sent before it arrives would look like another device.
  let succeeded = false, queue: Promise<unknown> = Promise.resolve();
  return (courseId: string, segmentId: string): Promise<VideoSession> => {
    if (succeeded) return start(courseId, segmentId);
    const next = queue.then(() => start(courseId, segmentId)).then(session => { succeeded = true; return session; });
    queue = next.catch(() => undefined);
    return next;
  };
}
