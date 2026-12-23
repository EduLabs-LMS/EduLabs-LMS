import { z } from 'zod';

/** The body of POST /api/learning/{courseId}/video-pass. Strict: who is watching is never taken from the request. */
export const videoPassRequest = z.object({ segmentId: z.string().uuid() }).strict();

/** What the browser gets: the signed pass for one video, and where to exchange it for the video cookie. */
export type VideoPass = { videoId: string; grant: string; expiresAt: number; gatewayUrl: string };
