import 'server-only';
import { createHash, createHmac } from 'node:crypto';

/**
 * The little of the S3 API the app needs from Cloudflare R2: signed requests and short-lived download links (AWS Signature
 * Version 4). No SDK: five operations and one signature.
 */
export interface S3Config { endpoint: string; bucket: string; accessKeyId: string; secretAccessKey: string }
export interface StoredObject { size: number; sha256: string | null; sourceTag: string | null; contentType?: string | null }
export interface ListedObject { key: string; size: number; modified: number }

const REGION = 'auto';
const sha256 = (data: string | Uint8Array) => createHash('sha256').update(data).digest('hex');
const hmac = (key: string | Buffer, data: string) => createHmac('sha256', key).update(data).digest();
/** RFC 3986 encoding, as the signature requires. */
const encode = (s: string) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
const encodePath = (s: string) => s.split('/').map(encode).join('/');
const stamp = (now: Date) => now.toISOString().replace(/[-:]|\.\d{3}/g, '');
const query = (params: [string, string][]) =>
  params.map(([k, v]) => [encode(k), encode(v)]).sort(([a, x], [b, y]) => (a! < b! || (a === b && x! < y!) ? -1 : 1)).map(([k, v]) => `${k}=${v}`).join('&');

/** The signature of one canonical request. Exported for the published AWS test vector. */
export function signature(secret: string, at: string, region: string, canonicalRequest: string): string {
  const day = at.slice(0, 8);
  const scope = `${day}/${region}/s3/aws4_request`;
  const key = hmac(hmac(hmac(hmac(`AWS4${secret}`, day), region), 's3'), 'aws4_request');
  return hmac(key, `AWS4-HMAC-SHA256\n${at}\n${scope}\n${sha256(canonicalRequest)}`).toString('hex');
}

/** A GET link for one object, valid for `seconds`. `path` is the URL path as sent, already encoded. */
export function presignUrl(o: { origin: string; host: string; path: string; accessKeyId: string; secretAccessKey: string; seconds: number; now: Date; region?: string }): string {
  const region = o.region ?? REGION;
  const at = stamp(o.now);
  const params = query([
    ['X-Amz-Algorithm', 'AWS4-HMAC-SHA256'], ['X-Amz-Credential', `${o.accessKeyId}/${at.slice(0, 8)}/${region}/s3/aws4_request`],
    ['X-Amz-Date', at], ['X-Amz-Expires', String(o.seconds)], ['X-Amz-SignedHeaders', 'host'],
  ]);
  const canonical = `GET\n${o.path}\n${params}\nhost:${o.host}\n\nhost\nUNSIGNED-PAYLOAD`;
  return `${o.origin}${o.path}?${params}&X-Amz-Signature=${signature(o.secretAccessKey, at, region, canonical)}`;
}

/**
 * A PUT link for exactly one new object: the size, the type and "only if nothing is there" are part of the signature, so
 * the holder cannot send a larger file, another type, or overwrite. Returns the headers the upload must carry.
 */
export function presignPutUrl(o: { origin: string; host: string; path: string; accessKeyId: string; secretAccessKey: string; seconds: number; now: Date; size: number; contentType: string }): { url: string; headers: Record<string, string> } {
  const at = stamp(o.now);
  const signed = 'content-length;content-type;host;if-none-match';
  const params = query([
    ['X-Amz-Algorithm', 'AWS4-HMAC-SHA256'], ['X-Amz-Credential', `${o.accessKeyId}/${at.slice(0, 8)}/${REGION}/s3/aws4_request`],
    ['X-Amz-Date', at], ['X-Amz-Expires', String(o.seconds)], ['X-Amz-SignedHeaders', signed],
  ]);
  const canonical = `PUT\n${o.path}\n${params}\ncontent-length:${o.size}\ncontent-type:${o.contentType}\nhost:${o.host}\nif-none-match:*\n\n${signed}\nUNSIGNED-PAYLOAD`;
  return {
    url: `${o.origin}${o.path}?${params}&X-Amz-Signature=${signature(o.secretAccessKey, at, REGION, canonical)}`,
    headers: { 'Content-Type': o.contentType, 'If-None-Match': '*' }, // the browser sets Content-Length itself
  };
}

export function createS3(config: S3Config, fetcher: typeof fetch = fetch, clock: () => Date = () => new Date()) {
  const base = new URL(config.endpoint);
  const root = `${base.pathname.replace(/\/$/, '')}/${encode(config.bucket)}`;
  const pathOf = (key: string) => (key ? `${root}/${encodePath(key)}` : root);

  async function request(method: string, key: string, o: { params?: [string, string][]; body?: Uint8Array; headers?: Record<string, string>; timeoutMs?: number } = {}) {
    const at = stamp(clock());
    const path = pathOf(key);
    const params = query(o.params ?? []);
    const headers: Record<string, string> = { ...(o.headers ?? {}), host: base.host, 'x-amz-content-sha256': o.body ? sha256(o.body) : sha256(''), 'x-amz-date': at };
    const names = Object.keys(headers).map((n) => n.toLowerCase()).sort();
    const canonical = `${method}\n${path}\n${params}\n${names.map((n) => `${n}:${headers[n]!.trim()}\n`).join('')}\n${names.join(';')}\n${headers['x-amz-content-sha256']}`;
    const authorization = `AWS4-HMAC-SHA256 Credential=${config.accessKeyId}/${at.slice(0, 8)}/${REGION}/s3/aws4_request, SignedHeaders=${names.join(';')}, Signature=${signature(config.secretAccessKey, at, REGION, canonical)}`;
    const { host: _host, ...sent } = headers;
    return fetcher(`${base.origin}${path}${params ? `?${params}` : ''}`, {
      method, headers: { ...sent, authorization }, body: o.body as BodyInit | undefined, cache: 'no-store', signal: AbortSignal.timeout(o.timeoutMs ?? 15_000),
    });
  }
  const failed = (what: string, status: number) => new Error(`R2 ${what} failed (HTTP ${status})`);

  return {
    presignPut: (key: string, seconds: number, size: number, contentType: string) => presignPutUrl({ origin: base.origin, host: base.host, path: pathOf(key), accessKeyId: config.accessKeyId, secretAccessKey: config.secretAccessKey, seconds, now: clock(), size, contentType }),
    presign: (key: string, seconds: number) => presignUrl({ origin: base.origin, host: base.host, path: pathOf(key), accessKeyId: config.accessKeyId, secretAccessKey: config.secretAccessKey, seconds, now: clock() }),
    async head(key: string): Promise<StoredObject | null> {
      const res = await request('HEAD', key);
      if (res.status === 404) return null;
      if (!res.ok) throw failed('head', res.status);
      return { size: Number(res.headers.get('content-length')), sha256: res.headers.get('x-amz-meta-sha256'), sourceTag: res.headers.get('x-amz-meta-source-tag'), contentType: res.headers.get('content-type') };
    },
    /** `onlyNew`: fail (HTTP 412) rather than overwrite. */
    async put(key: string, bytes: Uint8Array, contentType: string, meta: { sourceTag?: string; onlyNew?: boolean } = {}): Promise<void> {
      const res = await request('PUT', key, {
        body: bytes, timeoutMs: 300_000,
        headers: { 'content-type': contentType, 'x-amz-meta-sha256': sha256(bytes), ...(meta.sourceTag ? { 'x-amz-meta-source-tag': meta.sourceTag } : {}), ...(meta.onlyNew ? { 'if-none-match': '*' } : {}) },
      });
      if (!res.ok) throw failed('upload', res.status);
    },
    async get(key: string): Promise<Uint8Array | null> {
      const res = await request('GET', key, { timeoutMs: 300_000 });
      if (res.status === 404) return null;
      if (!res.ok) throw failed('download', res.status);
      return new Uint8Array(await res.arrayBuffer());
    },
    async remove(key: string): Promise<void> {
      const res = await request('DELETE', key);
      if (!res.ok && res.status !== 404) throw failed('delete', res.status);
    },
    async list(prefix: string): Promise<ListedObject[]> {
      const out: ListedObject[] = [];
      let token: string | undefined;
      const text = (xml: string, tag: string) => new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`).exec(xml)?.[1];
      const unescape = (s: string) => s.replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
      do {
        const res = await request('GET', '', { params: [['list-type', '2'], ['prefix', prefix], ...(token ? [['continuation-token', token] as [string, string]] : [])] });
        if (!res.ok) throw failed('list', res.status);
        const xml = await res.text();
        for (const [, item] of Array.from(xml.matchAll(/<Contents>([\s\S]*?)<\/Contents>/g))) {
          out.push({ key: unescape(text(item!, 'Key')!), size: Number(text(item!, 'Size')), modified: Date.parse(text(item!, 'LastModified') ?? '') || 0 });
        }
        token = text(xml, 'IsTruncated') === 'true' ? unescape(text(xml, 'NextContinuationToken') ?? '') : undefined;
      } while (token);
      return out;
    },
    sha256,
  };
}
export type S3 = ReturnType<typeof createS3>;
