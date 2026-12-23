import 'server-only';
import { createS3, type S3, type S3Config } from './s3';

/**
 * Stored files on Cloudflare R2, during the move off Supabase Storage (docs/ai/R2-STORAGE.md).
 *
 * The access rules stay exactly where they are: Supabase Storage row policies. A download link for R2 is made ONLY after
 * Supabase agreed to sign the same object for the same caller. Uploads still go to Supabase (the database verifies them
 * there) and are copied to R2.
 *
 *   R2_STORAGE_MODE=off    today's behaviour, nothing touches R2 (default)
 *   R2_STORAGE_MODE=dual   new files are copied to R2; downloads come from R2, falling back to Supabase
 *   R2_STORAGE_MODE=r2     the fallback is stopped: a file not on R2 is not served, and a failed copy fails the upload
 */
export type StorageMode = 'off' | 'dual' | 'r2';
export interface R2Config extends S3Config { mode: Exclude<StorageMode, 'off'> }

export function r2Config(env: Record<string, string | undefined> = process.env): R2Config | null {
  const mode = env.R2_STORAGE_MODE || 'off';
  if (mode === 'off') return null;
  if (mode !== 'dual' && mode !== 'r2') throw new Error('R2_STORAGE_MODE must be off, dual or r2');
  const { R2_ENDPOINT: endpoint, R2_BUCKET: bucket, R2_ACCESS_KEY_ID: accessKeyId, R2_SECRET_ACCESS_KEY: secretAccessKey } = env;
  if (!endpoint || !bucket || !accessKeyId || !secretAccessKey) throw new Error('R2 storage needs R2_ENDPOINT, R2_BUCKET, R2_ACCESS_KEY_ID and R2_SECRET_ACCESS_KEY');
  return { mode, endpoint, bucket, accessKeyId, secretAccessKey };
}

/** One R2 bucket holds every Supabase bucket, as a top-level folder. */
export const objectKey = (bucket: string, path: string) => `${bucket}/${path}`;

type Result<T> = { data: T | null; error: { message: string } | null };
interface BucketApi {
  createSignedUrl(path: string, seconds: number, options?: unknown): Promise<Result<{ signedUrl: string }>>;
  createSignedUrls(paths: string[], seconds: number, options?: unknown): Promise<Result<{ path: string | null; signedUrl: string; error: string | null }[]>>;
  upload(path: string, body: unknown, options?: { contentType?: string }): Promise<Result<unknown>>;
  download(path: string, ...rest: unknown[]): PromiseLike<Result<Blob>>;
  remove(paths: string[]): Promise<Result<{ name: string }[]>>;
}

const bytesOf = async (body: unknown): Promise<Uint8Array | null> =>
  body instanceof Uint8Array ? body : body instanceof ArrayBuffer ? new Uint8Array(body) : body instanceof Blob ? new Uint8Array(await body.arrayBuffer()) : null;
const UNAVAILABLE = { message: 'File storage is unavailable' };

/** One Supabase bucket's operations, with R2 in front. Same shapes as supabase-js, so callers do not change. */
export function r2Bucket<T extends BucketApi>(bucket: string, supabase: T, s3: S3, mode: R2Config['mode'], log: (message: string) => void = (m) => console.error(m)): T {
  const onR2 = async (path: string) => {
    try { return (await s3.head(objectKey(bucket, path))) !== null; } catch (err) { log(`R2 check failed: ${(err as Error).message}`); return null; }
  };
  /** The link to hand out once Supabase has allowed it. null = do not serve. */
  const link = async (path: string, seconds: number, fallback: string): Promise<string | null> => {
    const there = await onR2(path);
    if (there) return s3.presign(objectKey(bucket, path), seconds);
    return mode === 'dual' ? fallback : null;
  };
  /** Copies bytes to R2 if they are not there. False only when that failed. */
  const mirror = async (path: string, bytes: Uint8Array, contentType: string): Promise<boolean> => {
    try {
      const key = objectKey(bucket, path);
      if ((await s3.head(key))?.size !== bytes.length) await s3.put(key, bytes, contentType);
      return true;
    } catch (err) {
      log(`R2 copy failed (the file stays in Supabase): ${(err as Error).message}`);
      return false;
    }
  };

  const overrides: BucketApi = {
    async createSignedUrl(path, seconds, options) {
      const signed = await supabase.createSignedUrl(path, seconds, options); // the permission check
      if (signed.error || !signed.data) return signed;
      const url = await link(path, seconds, signed.data.signedUrl);
      return url ? { data: { signedUrl: url }, error: null } : { data: null, error: UNAVAILABLE };
    },
    async createSignedUrls(paths, seconds, options) {
      const signed = await supabase.createSignedUrls(paths, seconds, options);
      if (signed.error || !signed.data) return signed;
      const data = await Promise.all(signed.data.map(async (item) => {
        if (item.error || !item.signedUrl || !item.path) return item; // refused stays refused
        const url = await link(item.path, seconds, item.signedUrl);
        return url ? { ...item, signedUrl: url } : { ...item, signedUrl: '', error: UNAVAILABLE.message };
      }));
      return { data, error: null };
    },
    async upload(path, body, options) {
      const result = await supabase.upload(path, body, options);
      if (result.error) return result;
      const bytes = await bytesOf(body);
      const copied = bytes !== null && (await mirror(path, bytes, options?.contentType ?? 'application/octet-stream'));
      return copied || mode === 'dual' ? result : { data: null, error: UNAVAILABLE };
    },
    // The server downloads every browser-uploaded file to check it before accepting it: that is where it is copied.
    async download(path, ...rest) {
      const result = await supabase.download(path, ...rest);
      if (result.error || !result.data) return result;
      const copied = await mirror(path, new Uint8Array(await result.data.arrayBuffer()), result.data.type || 'application/octet-stream');
      return copied || mode === 'dual' ? result : { data: null, error: UNAVAILABLE };
    },
    async remove(paths) {
      const result = await supabase.remove(paths); // Supabase's policies decide what may be deleted
      // Only what Supabase says it removed. A copy left behind can no longer be signed; `r2-copy.cjs --prune-orphans` deletes it.
      for (const { name } of result.data ?? []) {
        try { await s3.remove(objectKey(bucket, name)); } catch (err) { log(`R2 delete failed, object left for pruning: ${(err as Error).message}`); }
      }
      return result;
    },
  };
  return new Proxy(supabase, {
    get(target, property) {
      if (property in overrides) return overrides[property as keyof BucketApi];
      const value = Reflect.get(target, property);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}

/** Puts R2 in front of every bucket of this Supabase client. With R2 off, the client is returned untouched. */
export function withR2<C extends { storage: unknown }>(client: C, config: R2Config | null = r2Config(), s3?: S3): C {
  if (!config) return client;
  const store = client.storage as { from(bucket: string): BucketApi };
  const from = store.from.bind(store);
  const r2 = s3 ?? createS3(config);
  store.from = (bucket: string) => r2Bucket(bucket, from(bucket), r2, config.mode);
  return client;
}
