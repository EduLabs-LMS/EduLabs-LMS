/**
 * The one "busy, try again" answer for a database lock wait that ran out (A0-06, A6a-12).
 *
 * Every function that locks a shared row now gives up after 3 seconds (`lock_timeout = '3s'`, SQLSTATE 55P03)
 * instead of holding a connection until the platform's 8 s limit. The server turns that into one answer in one
 * place: HTTP 503 with `Retry-After`, a body the screens already show (`error`), and the same words in English and Arabic.
 * No SQL text, table, row or user id is ever part of it.
 */
export const lockTimeoutSqlState = '55P03';
export const busyRetryAfterSeconds = 3;

export const busyText = {
  en: 'The system is busy. Please try again in a few seconds.',
  ar: 'النظام مشغول حاليا. حاول مرة أخرى بعد ثوان قليلة.',
} as const;

/** True for a PostgREST error body that carries the lock timeout code. Anything else, including a malformed body, is not. */
export function isLockTimeoutBody(body: unknown): boolean {
  return typeof body === 'object' && body !== null && (body as { code?: unknown }).code === lockTimeoutSqlState;
}

/** The answer's body for a language ('ar' or anything else, which is English). */
export function busyBody(language: string | null | undefined) {
  return { kind: 'busy' as const, error: language === 'ar' ? busyText.ar : busyText.en, retryAfterSeconds: busyRetryAfterSeconds };
}
