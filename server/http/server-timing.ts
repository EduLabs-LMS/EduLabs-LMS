import 'server-only';
import { withBusyAnswer } from '@/server/busy';
import { requestScope, serverTimingEnabled, serverTimingValue } from '@/server/request-scope';

/**
 * Adds a `Server-Timing` header (phase names, durations and call counts only: no ids, tokens, queries or user data)
 * when LMS_SERVER_TIMING=1, which is set on staging only. With it off the handler runs untouched.
 * Durations of phases that run in parallel overlap, so they do not add up to `total`.
 */
export function withServerTiming<R extends Request, A extends unknown[], T extends Response | undefined>(plain: (request: R, ...rest: A) => Promise<T> | T) {
  // Every timed route also gives the one "busy, try again" answer when the database's 3 s lock timeout (55P03) ran out (A0-06).
  const handler = withBusyAnswer(plain);
  return async (request: R, ...rest: A): Promise<T | Response> => {
    if (!serverTimingEnabled()) return handler(request, ...rest);
    const response = await handler(request, ...rest);
    const scope = await requestScope();
    if (scope && response) { try { response.headers.set('Server-Timing', serverTimingValue(scope)); } catch { /* immutable response: no header */ } }
    return response;
  };
}
