import 'server-only';
import { createClient } from '@supabase/supabase-js';
import { busyFetch } from '@/server/busy';
import { getFirebaseAdminAuth } from '@/server/integrations/firebase-admin';
import { platformConfig, videoPlatform, type PlatformVideo } from '@/server/integrations/video-platform';
import { getFirebaseSession } from '@/server/services/firebase-auth';
import { getSupabaseConfig } from '@/shared/supabase-config';

// Carries what the video platform says into the database (20270101120000_lesson_videos.sql), in a token only this server can make: the
// boundary server/storage/attest.ts uses for stored files. The token is made for one call, never sent to a browser and never kept.

export type DatabaseError = { code?: string | null; message?: string | null; details?: string | null };
type Claim = { kind: 'link'; segment: string; video: string; job: string; filename: string }
  | { kind: 'progress'; video: string; job: string; state: PlatformVideo['state']; playable: boolean; key: string | null; failure: PlatformVideo['failure']; seconds: number | null };

/** One database call as the signed-in person, with the server's claim. */
export async function recordLessonVideo(name: 'lesson_video_link' | 'lesson_video_progress', claim: Claim, args: Record<string, string> = {}): Promise<{ data: unknown; error: DatabaseError | null }> {
  const session = await getFirebaseSession();
  if (!session || !session.identity.email_verified) return { data: null, error: { code: '42501', message: 'Sign in required' } };
  const custom = await getFirebaseAdminAuth().createCustomToken(session.identity.uid, { role: 'authenticated', lesson_video: claim });
  const exchange = await fetch(`https://identitytoolkit.googleapis.com/v1/accounts:signInWithCustomToken?key=${encodeURIComponent(process.env.NEXT_PUBLIC_FIREBASE_API_KEY ?? '')}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token: custom, returnSecureToken: true }), cache: 'no-store', signal: AbortSignal.timeout(10_000) });
  const answer = await exchange.json().catch(() => null) as { idToken?: unknown } | null;
  if (!exchange.ok || typeof answer?.idToken !== 'string') { console.error('Lesson video attestation exchange rejected', { status: exchange.status }); return { data: null, error: { code: 'exchange' } }; }
  const idToken = answer.idToken;
  const { url, publishableKey } = getSupabaseConfig();
  const client = createClient(url, publishableKey, { accessToken: async () => idToken, auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false }, global: { fetch: busyFetch() } });
  // Not in the generated types until the draft migration is applied.
  return await (client as unknown as { rpc(name: string, args: object): PromiseLike<{ data: unknown; error: DatabaseError | null }> }).rpc(name, args);
}

export type OpenVideo = { videoId: string; jobId: string; state: string; playable: boolean };
/** At most one question to the platform per video in this time, however many students are waiting for it. */
const QUIET_MS = 15_000;
const asked = new Map<string, { until: number; answer: Promise<PlatformVideo | null> }>();

async function ask(row: OpenVideo): Promise<PlatformVideo | null> {
  const config = platformConfig();
  if (!config) return null;
  const news = await videoPlatform(config).video(row.videoId);
  // Another upload has taken this one's place on the platform: its own row will be asked about.
  if (!news || news.jobId !== row.jobId) return null;
  if (news.state !== row.state || news.playable !== row.playable) {
    const { error } = await recordLessonVideo('lesson_video_progress', { kind: 'progress', video: row.videoId, job: news.jobId, state: news.state, playable: news.playable, key: news.keyId, failure: news.failure, seconds: news.seconds });
    if (error) console.error('Lesson video status was not recorded', { code: error.code });
  }
  return news;
}

/** The platform's newest word about an upload that is not finished, recorded when it changed something. null: no news, or no answer (never an error). */
export async function syncLessonVideo(row: OpenVideo, now = false): Promise<PlatformVideo | null> {
  if (row.state !== 'uploading' && row.state !== 'processing') return null;
  const key = `${row.videoId}/${row.jobId}/${row.state}`, kept = asked.get(key);
  if (!now && kept && Date.now() < kept.until) return kept.answer;
  const answer = ask(row).catch(() => null);
  if (asked.size >= 1000) asked.clear();
  asked.set(key, { until: Date.now() + QUIET_MS, answer });
  return answer;
}
