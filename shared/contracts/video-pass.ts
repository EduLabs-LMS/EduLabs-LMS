import { z } from 'zod';

/** The body of POST /api/learning/{courseId}/video-pass. Strict: who is watching is never taken from the request. */
export const videoPassRequest = z.object({ segmentId: z.string().uuid() }).strict();

/** What the browser gets: the signed pass for one video, and where to exchange it for the video cookie. `keyId`: the public id of the content key of an encrypted video. */
export type VideoPass = { videoId: string; grant: string; expiresAt: number; lifetimeSeconds: number; gatewayUrl: string; keyId: string | null };
/** With status 409: the part has a video that does not play yet, or that could not be prepared. */
export type VideoNotReady = 'processing' | 'failed';
