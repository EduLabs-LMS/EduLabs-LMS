import { failureKind, isGroupRefusal, type FailureKind, type GroupRefusal } from '@/shared/teacher-groups';
import { swrDropPrefix } from '@/frontend/lib/swr-cache';

/** `status` is null when no reply arrived: for a change, the outcome is then unknown and must not be retried blindly. */
export class GroupCallError extends Error {
  /** `reason`: why the database refused, when it said so (a 400 from adding or moving a student, a 403 from moving to a Group that is not this teacher's). */
  constructor(readonly status: number | null, readonly reason?: GroupRefusal) { super(String(status)); }
  get kind(): FailureKind { return failureKind(this.status); }
}

export async function postJson<T>(url: string, body: object, signal?: AbortSignal, keepalive = false): Promise<T> {
  let response: Response;
  try {
    response = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal, keepalive });
  } catch (e) {
    if ((e as Error).name === 'AbortError') throw e;
    throw new GroupCallError(null);
  }
  if (!response.ok) {
    let reason: GroupRefusal | undefined;
    // A 400 carries the reason of a refused Add or move; so does the one 403 a move can get (the target Group is not one this teacher may use).
    if (response.status === 400 || response.status === 403) try { const body = await response.json() as { reason?: unknown }; if (isGroupRefusal(body.reason)) reason = body.reason; } catch { /* no reason given */ }
    throw new GroupCallError(response.status, reason);
  }
  try { return await response.json() as T; } catch { throw new GroupCallError(null); }
}

/** The one existing Groups endpoint. The database decides who may read or change what. */
export async function groupCall<T>(action: string, groupId: string | null, data: object = {}, version: number | null = null, signal?: AbortSignal): Promise<T> {
  try { return await postJson<T>('/api/study-groups', { action, groupId, version, data }, signal); }
  // A change (or one whose outcome is unknown) makes every copy of the Groups screens stale: they are read again, never shown as they were.
  finally { if (action !== 'view') swrDropPrefix('group'); }
}

/** A change the browser must finish even if the page is closed or reloaded meanwhile (`keepalive`; the body is far below its 64 KB limit). */
export async function groupSave<T>(action: string, groupId: string, data: object): Promise<T> {
  try { return await postJson<T>('/api/study-groups', { action, groupId, version: null, data }, undefined, true); }
  finally { swrDropPrefix('group'); }
}

export const isAbort = (e: unknown) => e instanceof Error && e.name === 'AbortError';

/** A few reads at a time, so a list of many Groups does not open one connection per card. */
let running = 0;
const waiting: (() => void)[] = [];
export async function limited<T>(job: () => Promise<T>, max = 3): Promise<T> {
  if (running >= max) await new Promise<void>(resolve => waiting.push(resolve));
  running++;
  try { return await job(); } finally { running--; waiting.shift()?.(); }
}
