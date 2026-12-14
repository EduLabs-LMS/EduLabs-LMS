import 'server-only';
import { AsyncLocalStorage } from 'node:async_hooks';
import { busyBody, busyRetryAfterSeconds, isLockTimeoutBody } from '@/shared/database-busy';
import { languageCookieKey } from '@/shared/language';

/**
 * One place that turns a database lock timeout (55P03) into "busy, try again" (A0-06, A6a-12).
 *
 * Two small pieces, both request-local:
 *  - `busyFetch` wraps the fetch of every Supabase client the server builds. When PostgREST answers an error whose code is
 *    55P03 it marks the request that is running (nothing else is read or kept: the body is looked at, never stored or logged).
 *  - `withBusyAnswer` wraps a route handler. If the request was marked and the handler's own answer is an error, the answer
 *    becomes 503 + Retry-After + the English or Arabic text of shared/database-busy.ts. A refusal (401 or 403) is never replaced:
 *    authorization answers stay exactly what they were.
 * The marker lives in an AsyncLocalStorage scope of one handler call, so it cannot leak between requests or users.
 */
type Scope = { busy: boolean };
const scopes = new AsyncLocalStorage<Scope>();

export function noteBusy() {
  const scope = scopes.getStore();
  if (scope) scope.busy = true;
}

/** `fetch` that notes a lock timeout answer of the database for the current request. Pass it as `global.fetch` of a Supabase client. */
export function busyFetch(base?: typeof fetch): typeof fetch {
  return async (input, init) => {
    const response = await (base ?? fetch)(input, init);
    if (response.status >= 400 && scopes.getStore() && (response.headers.get('content-type') ?? '').includes('json')) {
      try { if (isLockTimeoutBody(await response.clone().json())) noteBusy(); } catch { /* not JSON: nothing to note */ }
    }
    return response;
  };
}

function languageOf(request: Request) {
  const cookie = request.headers.get('cookie') ?? '';
  const found = cookie.split(';').map(part => part.trim()).find(part => part.startsWith(`${languageCookieKey}=`));
  return found ? found.slice(languageCookieKey.length + 1) : null;
}

export function busyResponse(request: Request) {
  return new Response(JSON.stringify(busyBody(languageOf(request))), {
    status: 503,
    headers: { 'Content-Type': 'application/json', 'Retry-After': String(busyRetryAfterSeconds), 'Cache-Control': 'no-store' },
  });
}

/** Wraps a route handler. Compose with `withServerTiming`: `withServerTiming` already includes it, so timed routes need nothing more. */
export function withBusyAnswer<R extends Request, A extends unknown[], T extends Response | undefined>(handler: (request: R, ...rest: A) => Promise<T> | T) {
  return async (request: R, ...rest: A): Promise<T | Response> => {
    const scope: Scope = { busy: false };
    return scopes.run(scope, async () => {
      let response: T;
      try { response = await handler(request, ...rest); }
      catch (error) { if (scope.busy) return busyResponse(request); throw error; }
      if (scope.busy && response && !response.ok && response.status !== 401 && response.status !== 403) return busyResponse(request);
      return response;
    });
  };
}
