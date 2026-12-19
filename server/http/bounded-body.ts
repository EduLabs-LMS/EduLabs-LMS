import 'server-only';

/**
 * The request body as text, read at most `limit` bytes. A body that says it is longer (Content-Length) is refused before anything is read, and a body with no
 * Content-Length (chunked) is cut off as soon as it passes the limit, so a signed-in caller cannot make the server hold a large body in memory
 * (SECURITY-REVIEW-V1, finding L-1). Returns null when the body is too large or missing.
 */
export async function readBoundedText(request: Request, limit: number): Promise<string | null> {
  const declared = Number(request.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > limit) return null;
  const reader = request.body?.getReader();
  if (!reader) return '';
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > limit) { await reader.cancel().catch(() => {}); return null; }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString('utf8');
}
