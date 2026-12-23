import 'server-only';
import { createS3, type S3, type S3Config } from './s3';

/**
 * Stored files on Cloudflare R2 (docs/ai/R2-STORAGE.md).
 *
 *   R2_STORAGE_MODE=off    today's behaviour, nothing touches R2 (default)
 *   R2_STORAGE_MODE=dual   uploads go to Supabase and are copied to R2; downloads come from R2, falling back to Supabase.
 *                          Supabase's Storage policies decide who may download (needs no database change).
 *   R2_STORAGE_MODE=r2     R2 is the only store: uploads go straight to R2, and `storage_access` in the database (the same
 *                          predicates as the policies; migration 20261231160000) decides every read, upload and delete.
 *
 * In both modes no link to a file is made unless the database agreed for this caller.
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
export interface BucketApi {
  createSignedUrl(path: string, seconds: number, options?: unknown): Promise<Result<{ signedUrl: string }>>;
  createSignedUrls(paths: string[], seconds: number, options?: unknown): Promise<Result<{ path: string | null; signedUrl: string; error: string | null }[]>>;
  upload(path: string, body: unknown, options?: { contentType?: string }): Promise<Result<unknown>>;
  download(path: string, ...rest: unknown[]): PromiseLike<Result<Blob>>;
  remove(paths: string[]): Promise<Result<{ name: string }[]>>;
}

export type Action = 'read' | 'insert' | 'delete';
export interface FileFacts { size: number; mime: string; sha256: string }
/** The database's answers for the caller. Every failure (including a missing migration) is a "no". */
export interface Gate {
  may(bucket: string, path: string, action: Action): Promise<boolean>;
  mayReadMany(bucket: string, paths: string[]): Promise<Set<string>>;
  /** Records a file the server has read back from R2 (server-attested; src: server/storage/attest.ts). */
  record(bucket: string, path: string, facts: FileFacts): Promise<boolean>;
  forget(bucket: string, path: string): Promise<boolean>;
}
export type Rpc = (name: string, args: Record<string, unknown>) => PromiseLike<{ data: unknown; error: unknown }>;
export type Attest = (bucket: string, path: string, facts: FileFacts) => Promise<boolean>;

export function databaseGate(rpc: Rpc, attest: Attest): Gate {
  const yes = async (name: string, args: Record<string, unknown>) => {
    try { const r = await rpc(name, args); return !r.error && r.data === true; } catch { return false; }
  };
  return {
    may: (bucket, path, action) => yes('storage_access', { p_bucket: bucket, p_path: path, p_action: action }),
    async mayReadMany(bucket, paths) {
      try {
        const r = await rpc('storage_access_many', { p_bucket: bucket, p_paths: paths });
        return new Set(r.error || !Array.isArray(r.data) ? [] : (r.data as { path: string; allowed: boolean }[]).filter((x) => x.allowed === true).map((x) => x.path));
      } catch { return new Set(); }
    },
    record: (bucket, path, facts) => attest(bucket, path, facts),
    forget: (bucket, path) => yes('storage_forget', { p_bucket: bucket, p_path: path }),
  };
}
const NO_GATE: Gate = { may: async () => false, mayReadMany: async () => new Set(), record: async () => false, forget: async () => false };

const bytesOf = async (body: unknown): Promise<Uint8Array | null> =>
  body instanceof Uint8Array ? body : body instanceof ArrayBuffer ? new Uint8Array(body) : body instanceof Blob ? new Uint8Array(await body.arrayBuffer()) : null;
const UNAVAILABLE = { message: 'File storage is unavailable' };
const NOT_FOUND = { message: 'Object not found' };

/** One bucket's operations, with R2 in front. Same shapes as supabase-js, so callers do not change. */
export function r2Bucket<T extends BucketApi>(bucket: string, supabase: T, s3: S3, mode: R2Config['mode'], log: (message: string) => void = (m) => console.error(m), gate: Gate = NO_GATE): T {
  const onR2 = async (path: string) => {
    try { return (await s3.head(objectKey(bucket, path))) !== null; } catch (err) { log(`R2 check failed: ${(err as Error).message}`); return null; }
  };
  const sign = (path: string, seconds: number) => s3.presign(objectKey(bucket, path), seconds);
  /** Copies bytes to R2 if they are not there (dual mode). False only when that failed. */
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
  /** Reads a file that is only on R2, for a caller the database lets read it. */
  const fromR2 = async (path: string): Promise<Result<Blob> & { bytes?: Uint8Array; type?: string }> => {
    if (!(await gate.may(bucket, path, 'read'))) return { data: null, error: NOT_FOUND };
    try {
      const key = objectKey(bucket, path);
      const head = await s3.head(key);
      const bytes = head ? await s3.get(key) : null;
      if (!head || !bytes) return { data: null, error: NOT_FOUND };
      const type = head.contentType || 'application/octet-stream';
      return { data: new Blob([bytes as BlobPart], { type }), error: null, bytes, type };
    } catch (err) {
      log(`R2 download failed: ${(err as Error).message}`);
      return { data: null, error: UNAVAILABLE };
    }
  };

  // ---- dual: Supabase is the authority; R2 serves, and also holds files uploaded while the mode was r2 ----------------
  const dual: BucketApi = {
    async createSignedUrl(path, seconds, options) {
      const signed = await supabase.createSignedUrl(path, seconds, options); // the permission check
      if (signed.error || !signed.data) {
        if ((await gate.may(bucket, path, 'read')) && (await onR2(path))) return { data: { signedUrl: sign(path, seconds) }, error: null };
        return signed;
      }
      return { data: { signedUrl: (await onR2(path)) ? sign(path, seconds) : signed.data.signedUrl }, error: null };
    },
    async createSignedUrls(paths, seconds, options) {
      const signed = await supabase.createSignedUrls(paths, seconds, options);
      if (signed.error || !signed.data) return signed;
      const refused = signed.data.filter((i) => (i.error || !i.signedUrl) && i.path).map((i) => i.path!);
      const also = refused.length ? await gate.mayReadMany(bucket, refused) : new Set<string>();
      const data = await Promise.all(signed.data.map(async (item) => {
        const supabaseSaysYes = !item.error && !!item.signedUrl && !!item.path;
        if (!supabaseSaysYes && !(item.path && also.has(item.path))) return item; // refused stays refused
        if (await onR2(item.path!)) return { path: item.path, signedUrl: sign(item.path!, seconds), error: null };
        return item;
      }));
      return { data, error: null };
    },
    async upload(path, body, options) {
      const result = await supabase.upload(path, body, options);
      if (result.error) return result;
      const bytes = await bytesOf(body);
      if (bytes) await mirror(path, bytes, options?.contentType ?? 'application/octet-stream');
      return result;
    },
    // The server downloads every browser-uploaded file to check it before accepting it: that is where it is copied.
    async download(path, ...rest) {
      const result = await supabase.download(path, ...rest);
      if (result.error || !result.data) {
        const other = await fromR2(path);
        return other.data ? { data: other.data, error: null } : result;
      }
      await mirror(path, new Uint8Array(await result.data.arrayBuffer()), result.data.type || 'application/octet-stream');
      return result;
    },
    async remove(paths) {
      const result = await supabase.remove(paths); // Supabase's policies decide what may be deleted
      const removed = new Set((result.data ?? []).map((r) => r.name));
      // Files only on R2 have no Supabase row to delete: the database decides for them.
      for (const path of paths) if (!removed.has(path) && (await gate.may(bucket, path, 'delete')) && (await onR2(path))) removed.add(path);
      await drop(Array.from(removed));
      return result.error && removed.size === 0 ? result : { data: Array.from(removed, (name) => ({ name })), error: null };
    },
  };

  /** Deletes the R2 copy and its record. A copy left behind cannot be signed; `r2-copy.cjs --prune-orphans` deletes it. */
  async function drop(paths: string[]): Promise<void> {
    for (const path of paths) {
      try { await s3.remove(objectKey(bucket, path)); await gate.forget(bucket, path); } catch (err) { log(`R2 delete failed, object left for pruning: ${(err as Error).message}`); }
    }
  }

  // ---- r2: R2 is the only store; the database decides every operation --------------------------------------------------
  const only: BucketApi = {
    async createSignedUrl(path, seconds) {
      if (!(await gate.may(bucket, path, 'read'))) return { data: null, error: NOT_FOUND };
      return (await onR2(path)) ? { data: { signedUrl: sign(path, seconds) }, error: null } : { data: null, error: UNAVAILABLE };
    },
    async createSignedUrls(paths, seconds) {
      const allowed = await gate.mayReadMany(bucket, paths);
      const data = await Promise.all(paths.map(async (path) => {
        if (!allowed.has(path)) return { path, signedUrl: '', error: NOT_FOUND.message };
        return (await onR2(path)) ? { path, signedUrl: sign(path, seconds), error: null } : { path, signedUrl: '', error: UNAVAILABLE.message };
      }));
      return { data, error: null };
    },
    async upload(path, body, options) {
      const bytes = await bytesOf(body);
      if (!bytes || !(await gate.may(bucket, path, 'insert'))) return { data: null, error: { message: 'new row violates row-level security policy' } };
      const mime = options?.contentType ?? 'application/octet-stream';
      try { await s3.put(objectKey(bucket, path), bytes, mime, { onlyNew: true }); } catch (err) {
        return { data: null, error: (err as Error).message.includes('412') ? { message: 'The resource already exists' } : UNAVAILABLE };
      }
      if (!(await gate.record(bucket, path, { size: bytes.length, mime, sha256: s3.sha256(bytes) }))) {
        try { await s3.remove(objectKey(bucket, path)); } catch { /* left for pruning */ }
        return { data: null, error: UNAVAILABLE };
      }
      return { data: { path }, error: null };
    },
    async download(path) {
      const file = await fromR2(path);
      if (!file.data) return { data: null, error: file.error };
      // A browser upload is recorded here, as the server reads it to check it. Only a pending upload of the caller's
      // passes `insert`; reading anything else records nothing.
      if (await gate.may(bucket, path, 'insert')) {
        const recorded = await gate.record(bucket, path, { size: file.bytes!.length, mime: file.type!, sha256: s3.sha256(file.bytes!) });
        if (!recorded) return { data: null, error: UNAVAILABLE };
      }
      return { data: file.data, error: null };
    },
    async remove(paths) {
      const allowed: string[] = [];
      for (const path of paths) if (await gate.may(bucket, path, 'delete')) allowed.push(path);
      // The copy still in Supabase from before the move, if the buckets have not been emptied yet.
      if (allowed.length) { try { await supabase.remove(allowed); } catch { /* the Supabase copy is only a leftover now */ } }
      await drop(allowed);
      return { data: allowed.map((name) => ({ name })), error: null };
    },
  };

  const overrides = mode === 'r2' ? only : dual;
  return new Proxy(supabase, {
    get(target, property) {
      if (property in overrides) return overrides[property as keyof BucketApi];
      const value = Reflect.get(target, property);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}

/** Loaded on first use: it needs Firebase Admin, which nothing else here does. */
const lazyAttest: Attest = async (bucket, path, facts) => (await import('./attest')).attestStoredObject(bucket, path, facts);

/** Puts R2 in front of every bucket of this Supabase client. With R2 off, the client is returned untouched. */
export function withR2<C extends { storage: unknown }>(client: C, config: R2Config | null = r2Config(), s3?: S3, attest: Attest = lazyAttest): C {
  if (!config) return client;
  const store = client.storage as { from(bucket: string): BucketApi };
  const from = store.from.bind(store);
  const r2 = s3 ?? createS3(config);
  const gate = databaseGate((name, args) => (client as unknown as { rpc: Rpc }).rpc(name, args), attest);
  store.from = (bucket: string) => r2Bucket(bucket, from(bucket), r2, config.mode, undefined, gate);
  return client;
}
