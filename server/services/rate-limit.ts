import 'server-only';
import { createHash } from 'node:crypto';
import { createClient } from '@supabase/supabase-js';
import { busyFetch } from '@/server/busy';
import { getFirebaseAdminAuth } from '@/server/integrations/firebase-admin';
import { createLimiter, passwordResetRules, type Limiter, type LimitRule, type LimitVerdict } from '@/server/services/password-reset-limiter';
import { isFirebaseStaging } from '@/shared/auth-config';
import { getSupabaseConfig } from '@/shared/supabase-config';

/**
 * Rate limits kept in the database (20261231200000_rate_limits.sql), so a restart does not empty them and every container shares them. When the
 * database cannot answer, that one request is counted in this process's memory instead (the limiter used before): a limit never turns an outage of
 * the limiter into "nobody can sign in", and never disappears either. docs/ai/DECISIONS.md, "Rate limits in the database".
 */

/** One call of a database function; it throws when there is no answer. */
export type LimiterCall = (name: 'rate_limit_take' | 'rate_limit_release', args: Record<string, string | number>) => Promise<unknown>;

/** The whole wait for one answer, signing in included. After it the request goes on with the limiter in memory. */
const answerWithinMs = 1500;
const roleName = 'edulabs_limiter';

/** What the database stores instead of the identifier. The line break keeps ("a", "bc") and ("ab", "c") apart. */
export const bucketKey = (scope: string, key: string) => createHash('sha256').update(scope + '\n' + key).digest('hex');

export function createDatabaseLimiter(rules: Record<string, LimitRule>, call: LimiterCall, log: (lost: number) => void, memory = createLimiter(rules), now: () => number = Date.now): Limiter {
 // At most one line a minute, with how many requests fell back since the last one: an outage must not fill the log.
 let lost = 0, lastLog = -Infinity;
 const fellBack = () => { lost++; if (now() - lastLog >= 60_000) { log(lost); lost = 0; lastLog = now(); } };
 /** Tokens of requests counted in memory, so that giving one back reaches the place it was taken from. */
 const inMemory = new Map<string, number>();
 return {
  async take(scope, key): Promise<LimitVerdict> {
   const rule = rules[scope];
   if (!rule) throw new Error('Unknown limiter scope');
   const id = bucketKey(scope, key);
   try {
    const wait = await call('rate_limit_take', { p_key: id, p_limit: rule.limit, p_window_ms: rule.windowMs });
    if (typeof wait !== 'number' || !Number.isInteger(wait) || wait < 0) throw new Error('Unexpected answer');
    if (wait === 0) inMemory.delete(id); // the newest token of this key is in the database again
    return wait === 0 ? { allowed: true } : { allowed: false, retryAfterSeconds: wait };
   } catch {
    fellBack();
    const verdict = await memory.take(scope, key);
    if (verdict.allowed) { if (inMemory.size >= 20000) inMemory.clear(); inMemory.set(id, (inMemory.get(id) ?? 0) + 1); }
    return verdict;
   }
  },
  async release(scope, key) {
   const id = bucketKey(scope, key), held = inMemory.get(id);
   if (held) { if (held > 1) inMemory.set(id, held - 1); else inMemory.delete(id); return memory.release?.(scope, key); }
   // A token that cannot be given back comes back by itself when its window ends.
   try { await call('rate_limit_release', { p_key: id }); } catch { fellBack(); }
  },
 };
}

/**
 * The server's own sign-in: a Firebase custom token whose role claim is edulabs_limiter, exchanged for an ID token. Only the Admin SDK can make one
 * (the same boundary as server/storage/attest.ts), the role can run the two functions and nothing else, and the token never leaves this process.
 * It is kept until five minutes before it ends, and only one exchange runs at a time.
 */
export function limiterIdentity(now: () => number = Date.now) {
 let token: { value: string; until: number } | null = null, pending: Promise<string> | null = null;
 const signIn = async () => {
  const custom = await getFirebaseAdminAuth().createCustomToken('edulabs-rate-limiter', { role: roleName });
  const exchange = await fetch(`https://identitytoolkit.googleapis.com/v1/accounts:signInWithCustomToken?key=${encodeURIComponent(process.env.NEXT_PUBLIC_FIREBASE_API_KEY ?? '')}`, {
   method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token: custom, returnSecureToken: true }), cache: 'no-store', signal: AbortSignal.timeout(10_000) });
  const answer = await exchange.json().catch(() => null) as { idToken?: unknown; expiresIn?: unknown } | null;
  if (!exchange.ok || typeof answer?.idToken !== 'string') throw new Error('Limiter sign-in refused');
  token = { value: answer.idToken, until: now() + (Number(answer.expiresIn) || 3600) * 1000 - 300_000 };
  return token.value;
 };
 return async () => {
  if (token && now() < token.until) return token.value;
  return (pending ??= signIn().finally(() => { pending = null; }));
 };
}

/** The production call: PostgREST, as edulabs_limiter. The wait here ends before the function's own lock_timeout (3 s), so a slow limiter never turns the route's answer into "busy". */
export function databaseCall(identity: () => Promise<string> = limiterIdentity(), withinMs = answerWithinMs): LimiterCall {
 return async (name, args) => {
  const { url, publishableKey } = getSupabaseConfig();
  const stop = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const answer = (async () => {
   const idToken = await identity();
   const client = createClient(url, publishableKey, { accessToken: async () => idToken, auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false }, global: { fetch: busyFetch() } });
   // Not in the generated types: no signed-in person may call these.
   const { data, error } = await (client as unknown as { rpc(name: string, args: object): { abortSignal(signal: AbortSignal): PromiseLike<{ data: unknown; error: { code?: string } | null }> } }).rpc(name, args).abortSignal(stop.signal);
   if (error) throw new Error('Limiter refused');
   return data;
  })();
  answer.catch(() => {}); // it may still fail after the time is up
  try { return await Promise.race([answer, new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('Limiter timed out')), withinMs); })]); }
  finally { clearTimeout(timer); stop.abort(); }
 };
}

let call: LimiterCall | undefined;
/** Counts only: no scope, key, address or error text. */
const logFallback = (lost: number) => { console.warn('rate_limit_fallback', { requests: lost }); };
/** The limiter a route uses. Make one per route module and keep it: its memory is the fallback. */
export function sharedLimiter(rules: Record<string, LimitRule>): Limiter {
 return isFirebaseStaging() ? createDatabaseLimiter(rules, (name, args) => (call ??= databaseCall())(name, args), logFallback) : createLimiter(rules);
}

let passwordReset: Limiter | undefined;
export const passwordResetLimiter = () => (passwordReset ??= sharedLimiter(passwordResetRules));

/**
 * What one signed-in person may do through these routes. Generous: a player asks for a new pass every few minutes, and nobody accepts twenty invitations
 * in a quarter of an hour. The database's own rules (ten join requests an hour, one use per invitation) still decide.
 */
export const personRules = {
 videoPass: { limit: 60, windowMs: 60_000 },
 videoUpload: { limit: 30, windowMs: 60 * 60_000 },
 accept: { limit: 20, windowMs: 15 * 60_000 },
 join: { limit: 20, windowMs: 15 * 60_000 },
} satisfies Record<string, LimitRule>;
let people: Limiter | undefined;
export const personLimit = async (scope: keyof typeof personRules, userId: string): Promise<LimitVerdict> => (people ??= sharedLimiter(personRules)).take(scope, userId);
export const tooManyTries = 'Too many tries. Wait a little and try again.';
