'use strict';
// In-memory stand-ins for tests: Supabase Storage as the copy script uses it, and the S3 client's operations.
const crypto = require('node:crypto');
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');

function fakeSupabase(files) {
  const downloads = [];
  const storage = {
    from: (bucket) => ({
      async list(folder, { limit, offset }) {
        const prefix = `${bucket}/${folder ? `${folder}/` : ''}`;
        const names = new Map();
        for (const [key, file] of files) {
          if (!key.startsWith(prefix)) continue;
          const [name, ...rest] = key.slice(prefix.length).split('/');
          names.set(name, rest.length ? { name, id: null } : { name, id: key, metadata: { size: file.listedSize ?? file.bytes.length, mimetype: file.type ?? 'application/pdf', eTag: `"${sha(file.bytes).slice(0, 16)}"` } });
        }
        return { data: [...names.values()].sort((a, b) => a.name.localeCompare(b.name)).slice(offset, offset + limit), error: null };
      },
      async download(path) {
        downloads.push(`${bucket}/${path}`);
        const file = files.get(`${bucket}/${path}`);
        return file && !file.broken ? { data: new Blob([file.bytes]), error: null } : { data: null, error: { message: 'no' } };
      },
    }),
  };
  return { storage, downloads };
}

function fakeS3(now = Date.now()) {
  const objects = new Map();
  const writes = [];
  return {
    objects, writes, sha256: sha,
    async head(key) { const o = objects.get(key); return o ? { size: o.bytes.length, sha256: o.sha256, sourceTag: o.sourceTag } : null; },
    async put(key, bytes, type, meta = {}) { writes.push(['put', key]); objects.set(key, { bytes: Uint8Array.from(bytes), type, sha256: sha(bytes), sourceTag: meta.sourceTag ?? null, modified: now }); },
    async get(key) { return objects.get(key)?.bytes ?? null; },
    async remove(key) { writes.push(['remove', key]); objects.delete(key); },
    async list(prefix) { return [...objects].filter(([k]) => k.startsWith(prefix)).map(([key, o]) => ({ key, size: o.bytes.length, modified: o.modified })); },
    presign: (key, seconds) => `https://r2.test/${key}?ttl=${seconds}`,
  };
}

module.exports = { fakeSupabase, fakeS3, sha };
