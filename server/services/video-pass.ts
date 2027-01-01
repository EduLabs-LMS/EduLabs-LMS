import 'server-only';
import { randomUUID } from 'node:crypto';
import { importJWK, SignJWT, type CryptoKey } from 'jose';
import { getApplicationViewer } from '@/server/services/application-auth';
import { getSupabaseServerClient } from '@/server/integrations/supabase';
import { personLimit, tooManyTries } from '@/server/services/rate-limit';
import type { VideoNotReady, VideoPass } from '@/shared/contracts/video-pass';

// Issues the playback passes of the video platform (its docs/INTEGRATION_CONTRACT.md section 3). docs/ai/VIDEO-PASSES.md.
// The private key is read from the server's environment only; it never leaves this module.

export const PASS_TYP = 'edulabs-playback+jwt';
/** Short: access that is taken away ends this soon. The browser asks again before it runs out (the gateway allows 900 s at most). */
export const PASS_SECONDS = 300;

export type PassConfig = { key: CryptoKey; kid: string; issuer: string; audience: string; gatewayUrl: string };
const failure = (message: string, status: number) => Object.assign(new Error(message), { status });
const notSetUp = () => failure('Video playback is not set up.', 503);

/** VIDEO_PASS_SIGNING_JWK: a private Ed25519 JWK with its kid, as the video repository's scripts/keys.mjs writes it. */
export async function passConfig(env: Record<string, string | undefined> = process.env): Promise<PassConfig> {
  const issuer = env.VIDEO_PASS_ISSUER, audience = env.VIDEO_PASS_AUDIENCE || 'edulabs-video-gateway';
  let gatewayUrl: string, jwk: { kty?: string; crv?: string; d?: string; x?: string; kid?: string };
  try {
    const url = new URL(env.VIDEO_GATEWAY_URL ?? '');
    if (url.protocol !== 'https:' || url.username || url.password) throw notSetUp();
    gatewayUrl = url.origin;
    jwk = JSON.parse(env.VIDEO_PASS_SIGNING_JWK ?? '');
  } catch { throw notSetUp(); }
  if (!issuer || jwk?.kty !== 'OKP' || jwk.crv !== 'Ed25519' || typeof jwk.d !== 'string' || typeof jwk.kid !== 'string') throw notSetUp();
  try {
    // Only the four key fields: an export may carry `alg` or `key_ops` values that the importer refuses.
    const key = await importJWK({ kty: jwk.kty, crv: jwk.crv, x: jwk.x, d: jwk.d }, 'EdDSA') as CryptoKey;
    return { key, kid: jwk.kid, issuer, audience, gatewayUrl };
  } catch { throw notSetUp(); }
}

/** The watermark name: tidied, short (the pass is at most 2048 characters), and never an e-mail address. */
export function passName(name: unknown): string | null {
  if (typeof name !== 'string') return null;
  const tidy = Array.from(name.replace(/\s+/g, ' ').replace(/\p{C}/gu, '').trim()).slice(0, 64).join('');
  return tidy && !tidy.includes('@') ? tidy : null;
}

/** One pass: one viewer, one video, playback only (never the original file). Every renewal gets its own session id. */
export async function signPass(config: PassConfig, subject: { userId: string; name: unknown; videoId: string }, now = Math.floor(Date.now() / 1000)) {
  const name = passName(subject.name);
  const grant = await new SignJWT({ sid: randomUUID().replaceAll('-', ''), vid: subject.videoId, scp: ['play'], ...(name ? { name } : {}) })
    .setProtectedHeader({ alg: 'EdDSA', kid: config.kid, typ: PASS_TYP })
    .setIssuer(config.issuer).setAudience(config.audience).setSubject(subject.userId)
    .setIssuedAt(now).setNotBefore(now).setExpirationTime(now + PASS_SECONDS)
    .sign(config.key);
  return { grant, expiresAt: now + PASS_SECONDS };
}

/** The signed-in person's pass for one lesson part, or a refusal. The database decides who may watch, on every call. */
export async function issueVideoPass(courseId: string, segmentId: string): Promise<VideoPass> {
  const viewer = await getApplicationViewer();
  if (!viewer || viewer.backend !== 'firebase') throw failure('Sign in required.', 401);
  const verdict = await personLimit('videoPass', viewer.id);
  if (!verdict.allowed) throw Object.assign(failure(tooManyTries, 429), { retryAfterSeconds: verdict.retryAfterSeconds });
  const client = await getSupabaseServerClient();
  // Not in the generated types until the draft migration 20261231170000 is applied.
  const { data, error } = await client.rpc('video_pass_subject' as never, { p_course: courseId, p_segment: segmentId } as never) as { data: unknown; error: { code?: string } | null };
  if (error) throw error.code === '42501' ? failure('This video is unavailable or your enrollment has expired.', 403) : notSetUp();
  if (data === null) throw failure('This lesson part has no protected video.', 404);
  const row = data as { user_id?: unknown; name?: unknown; video_id?: unknown; playable?: unknown; job_id?: unknown; job_state?: unknown; key_id?: unknown };
  // The pass names the signed-in viewer; an answer about anyone else is not used.
  if (row.user_id !== viewer.id || typeof row.video_id !== 'string') throw notSetUp();
  const config = await passConfig();
  // A teacher's upload (20270101120000): while it is being prepared, the platform is asked first, so the first student after it is ready can watch.
  let playable = row.playable !== false, keyId = typeof row.key_id === 'string' ? row.key_id : null, state = row.job_state;
  if (typeof row.job_id === 'string' && (state === 'uploading' || state === 'processing')) {
    const { syncLessonVideo } = await import('@/server/services/lesson-video-sync');
    const news = await syncLessonVideo({ videoId: row.video_id, jobId: row.job_id, state, playable });
    if (news) ({ playable, keyId, state } = news);
  }
  if (!playable) throw Object.assign(failure('This video is not ready yet.', 409), { code: (state === 'failed' ? 'failed' : 'processing') satisfies VideoNotReady });
  const { grant, expiresAt } = await signPass(config, { userId: viewer.id, name: row.name, videoId: row.video_id });
  return { videoId: row.video_id, grant, expiresAt, lifetimeSeconds: PASS_SECONDS, gatewayUrl: config.gatewayUrl, keyId };
}

/** Whether the lesson page should offer the protected player for this part: asked only where video is set up, and never a reason for the page to fail. */
export async function hasProtectedVideo(courseId: string, segmentId: string): Promise<boolean> {
  try {
    await passConfig();
    const { data, error } = await (await getSupabaseServerClient()).rpc('video_pass_subject' as never, { p_course: courseId, p_segment: segmentId } as never) as { data: unknown; error: unknown };
    return !error && data !== null;
  } catch { return false; }
}
