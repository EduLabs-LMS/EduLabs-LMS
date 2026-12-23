const test = require('node:test'), assert = require('node:assert/strict');
const load = require('./lib/load-server-ts.cjs');
const { fakeSupabase, fakeS3 } = require('./lib/r2-fakes.cjs');
const { copyAll, main } = require('./r2-copy.cjs');
const { presignUrl, createS3 } = load('server/storage/s3.ts');
const { r2Config, r2Bucket, withR2, objectKey } = load('server/storage/r2.ts');

const R2 = { R2_STORAGE_MODE: 'dual', R2_ENDPOINT: 'https://acc.r2.cloudflarestorage.com', R2_BUCKET: 'files', R2_ACCESS_KEY_ID: 'k', R2_SECRET_ACCESS_KEY: 's' };
const bytes = (s) => new TextEncoder().encode(s);

/** A caller's view of one Supabase bucket: `allowed` is what the storage policies let this person see or delete. */
function supabaseBucket(allowed, files = new Map()) {
  const calls = [];
  const url = (p) => `https://supabase.test/sign/${p}`;
  return {
    calls,
    async createSignedUrl(path, ttl) { calls.push(['sign', path, ttl]); return allowed.has(path) ? { data: { signedUrl: url(path) }, error: null } : { data: null, error: { message: 'Object not found' } }; },
    async createSignedUrls(paths, ttl) { calls.push(['signMany', paths, ttl]); return { data: paths.map((p) => (allowed.has(p) ? { path: p, signedUrl: url(p), error: null } : { path: p, signedUrl: '', error: 'Object not found' })), error: null }; },
    async upload(path, body) { calls.push(['upload', path]); if (files.has(path)) return { data: null, error: { message: 'exists' } }; files.set(path, body); return { data: { path }, error: null }; },
    async download(path) { calls.push(['download', path]); return allowed.has(path) ? { data: new Blob([files.get(path)], { type: 'image/png' }), error: null } : { data: null, error: { message: 'no' } }; },
    async remove(paths) { calls.push(['remove', paths]); return { data: paths.filter((p) => allowed.has(p)).map((name) => ({ name })), error: null }; },
    async list() { return { data: ['passthrough'], error: null }; },
  };
}

test('a download link matches the published AWS Signature V4 example', () => {
  const url = presignUrl({ origin: 'https://examplebucket.s3.amazonaws.com', host: 'examplebucket.s3.amazonaws.com', path: '/test.txt', accessKeyId: 'AKIAIOSFODNN7EXAMPLE', secretAccessKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY', seconds: 86400, now: new Date('2013-05-24T00:00:00Z'), region: 'us-east-1' });
  assert.match(url, /X-Amz-Signature=aeeed9bbccd4d02ee5c0109b86d86835f995330da4c265957d157751f604d404$/);
});

test('object names with spaces, Arabic and reserved characters are encoded once', () => {
  const s3 = createS3({ endpoint: R2.R2_ENDPOINT, bucket: 'files', accessKeyId: 'k', secretAccessKey: 's' });
  const url = new URL(s3.presign("lms-homework/a b/(1)'!/ملف.pdf", 60));
  assert.equal(decodeURIComponent(url.pathname), "/files/lms-homework/a b/(1)'!/ملف.pdf");
  assert.doesNotMatch(url.pathname, /[ '()!]|%25/);
  assert.equal(url.searchParams.get('X-Amz-Expires'), '60');
});

test('settings: off by default, and a half-configured store is refused rather than ignored', () => {
  assert.equal(r2Config({}), null);
  assert.equal(r2Config({ R2_STORAGE_MODE: 'off', R2_BUCKET: 'x' }), null);
  assert.equal(r2Config(R2).mode, 'dual');
  assert.throws(() => r2Config({ ...R2, R2_STORAGE_MODE: 'on' }), /off, dual or r2/);
  assert.throws(() => r2Config({ ...R2, R2_SECRET_ACCESS_KEY: '' }), /needs/);
  const client = { storage: { from: () => 'untouched' } };
  assert.equal(withR2(client, null).storage.from('x'), 'untouched');
});

test('access rules: no R2 link is made unless Supabase allows this caller the object', async () => {
  for (const mode of ['dual', 'r2']) {
    const s3 = fakeS3();
    await s3.put(objectKey('lms-homework', 'mine.pdf'), bytes('a'), 'application/pdf');
    await s3.put(objectKey('lms-homework', 'theirs.pdf'), bytes('b'), 'application/pdf');
    let asked = 0;
    const head = s3.head.bind(s3); s3.head = async (k) => { asked++; return head(k); };
    const b = r2Bucket('lms-homework', supabaseBucket(new Set(['mine.pdf'])), s3, mode, () => {});
    const refused = await b.createSignedUrl('theirs.pdf', 300);
    assert.equal(refused.data, null);
    assert.ok(refused.error);
    assert.equal(asked, 0);
    assert.equal((await b.createSignedUrl('mine.pdf', 300)).data.signedUrl, 'https://r2.test/lms-homework/mine.pdf?ttl=300');
    const many = await b.createSignedUrls(['mine.pdf', 'theirs.pdf'], 600);
    assert.deepEqual(many.data.map((i) => [i.path, i.signedUrl.startsWith('https://r2.test/'), !!i.error]), [['mine.pdf', true, false], ['theirs.pdf', false, true]]);
  }
});

test('the same object name in another bucket is another object', async () => {
  const s3 = fakeS3();
  await s3.put(objectKey('lms-avatars', 'x'), bytes('a'), 'image/webp');
  const b = r2Bucket('lms-exams', supabaseBucket(new Set(['x'])), s3, 'r2', () => {});
  assert.equal((await b.createSignedUrl('x', 60)).data, null);
});

test('fallback: in dual mode a file not on R2, or R2 being down, is served by Supabase; stopped, it is not served', async () => {
  const down = { ...fakeS3(), head: async () => { throw new Error('R2 head failed (HTTP 500)'); } };
  for (const s3 of [fakeS3(), down]) {
    const dual = r2Bucket('lms-exams', supabaseBucket(new Set(['q.png'])), s3, 'dual', () => {});
    assert.equal((await dual.createSignedUrl('q.png', 300)).data.signedUrl, 'https://supabase.test/sign/q.png');
    assert.equal((await dual.createSignedUrls(['q.png'], 600)).data[0].signedUrl, 'https://supabase.test/sign/q.png');
    const only = r2Bucket('lms-exams', supabaseBucket(new Set(['q.png'])), s3, 'r2', () => {});
    assert.equal((await only.createSignedUrl('q.png', 300)).data, null);
    assert.match((await only.createSignedUrls(['q.png'], 600)).data[0].error, /unavailable/);
  }
});

test('new files are copied on upload, and browser uploads when the server downloads them to check', async () => {
  const s3 = fakeS3();
  const supa = supabaseBucket(new Set(['direct.png']), new Map([['direct.png', bytes('from the browser')]]));
  const b = r2Bucket('lms-course-media', supa, s3, 'r2', () => {});
  assert.equal((await b.upload('server.pdf', Buffer.from('%PDF-'), { contentType: 'application/pdf' })).error, null);
  assert.equal(s3.objects.get('lms-course-media/server.pdf').type, 'application/pdf');
  const got = await b.download('direct.png');
  assert.equal(await got.data.text(), 'from the browser'); // still readable by the caller
  assert.equal(s3.objects.get('lms-course-media/direct.png').type, 'image/png');
  await b.download('direct.png');
  assert.equal(s3.writes.filter(([, k]) => k.endsWith('direct.png')).length, 1);
  assert.ok((await b.download('not-allowed.png')).error);
  assert.equal((await b.upload('server.pdf', Buffer.from('other'), {})).error.message, 'exists'); // never overwrites
  assert.equal(new TextDecoder().decode(s3.objects.get('lms-course-media/server.pdf').bytes), '%PDF-');
});

test('a failed copy is only logged while Supabase still serves, and fails the upload once the fallback is stopped', async () => {
  const broken = { ...fakeS3(), put: async () => { throw new Error('R2 upload failed (HTTP 500)'); } };
  const logs = [];
  const dual = r2Bucket('lms-homework', supabaseBucket(new Set()), broken, 'dual', (m) => logs.push(m));
  assert.equal((await dual.upload('a', bytes('x'))).error, null);
  assert.equal(logs.length, 1);
  const only = r2Bucket('lms-homework', supabaseBucket(new Set(['b'])), broken, 'r2', () => {});
  assert.ok((await only.upload('b', bytes('x'))).error);
  assert.ok((await only.download('b')).error);
});

test('deletes follow what Supabase actually removed; other operations pass through', async () => {
  const s3 = fakeS3();
  for (const p of ['mine', 'theirs']) await s3.put(objectKey('lms-homework', p), bytes(p), 'image/png');
  const b = r2Bucket('lms-homework', supabaseBucket(new Set(['mine'])), s3, 'dual', () => {});
  await b.remove(['mine', 'theirs']);
  assert.deepEqual([...s3.objects.keys()], ['lms-homework/theirs']);
  assert.deepEqual((await b.list()).data, ['passthrough']);
});

test('a real supabase-js client is wrapped at storage.from, so every service gets R2 without changing', async () => {
  const { createClient } = require('@supabase/supabase-js');
  const seen = [];
  const client = createClient('https://project.supabase.co', 'publishable', { auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: async (input) => { seen.push(String(input)); return new Response(JSON.stringify({ signedURL: '/object/sign/lms-exams/a?token=t' }), { headers: { 'content-type': 'application/json' } }); } } });
  const s3 = fakeS3();
  await s3.put('lms-exams/a', bytes('x'), 'image/png');
  withR2(client, r2Config(R2), s3);
  const signed = await client.storage.from('lms-exams').createSignedUrl('a', 300);
  assert.equal(signed.data.signedUrl, 'https://r2.test/lms-exams/a?ttl=300');
  assert.match(seen[0], /\/storage\/v1\/object\/sign\/lms-exams\/a$/);
});

const source = () => new Map([
  ['lms-course-media/org/course/a.pdf', { bytes: bytes('lesson a') }],
  ['lms-course-media/org/course/deep/er/b.png', { bytes: bytes('picture'), type: 'image/png' }],
  ['lms-homework/h/c.pdf', { bytes: bytes('homework') }],
]);

test('copy: a dry run writes nothing and says what it would copy', async () => {
  const s3 = fakeS3(), supa = fakeSupabase(source());
  const report = await copyAll({ storage: supa.storage, s3, dryRun: true });
  assert.equal(report.totals['would-copy'].objects, 3);
  assert.equal(report.clean, false);
  assert.deepEqual([s3.writes, supa.downloads], [[], []]);
});

test('copy: every object is copied and checked; a second run downloads and writes nothing', async () => {
  const s3 = fakeS3(), supa = fakeSupabase(source());
  const first = await copyAll({ storage: supa.storage, s3 });
  assert.deepEqual([first.totals.copied.objects, first.clean, first.problems], [3, true, []]);
  assert.equal(s3.objects.get('lms-course-media/org/course/deep/er/b.png').type, 'image/png');
  supa.downloads.length = 0; s3.writes.length = 0;
  const second = await copyAll({ storage: supa.storage, s3 });
  assert.deepEqual([second.totals.present.objects, second.clean, supa.downloads, s3.writes], [3, true, [], []]);
});

test('copy: a changed or damaged copy is noticed and repaired', async () => {
  const s3 = fakeS3(), files = source(), supa = fakeSupabase(files);
  await copyAll({ storage: supa.storage, s3 });
  s3.objects.get('lms-homework/h/c.pdf').bytes[0] ^= 1; // same size, other content: only --verify reads it
  assert.equal((await copyAll({ storage: supa.storage, s3 })).totals.repaired, undefined);
  const verified = await copyAll({ storage: supa.storage, s3, verify: true });
  assert.deepEqual([verified.totals.repaired.objects, verified.totals.verified.objects, verified.clean], [1, 2, true]);
  s3.objects.get('lms-homework/h/c.pdf').bytes = bytes('short');
  assert.equal((await copyAll({ storage: supa.storage, s3 })).totals.copied.objects, 1);
});

test('copy: failures and short downloads make the report not clean, and the rest is still copied', async () => {
  const files = source();
  files.get('lms-homework/h/c.pdf').broken = true;
  files.get('lms-course-media/org/course/a.pdf').listedSize = 999;
  const s3 = fakeS3();
  const report = await copyAll({ storage: fakeSupabase(files).storage, s3 });
  assert.deepEqual([report.totals.failed.objects, report.totals.copied.objects, report.clean], [2, 1, false]);
  assert.equal(s3.objects.size, 1);
  const corrupting = fakeS3(); const get = corrupting.get.bind(corrupting); corrupting.get = async (k) => (await get(k))?.slice(1) ?? null;
  const bad = await copyAll({ storage: fakeSupabase(source()).storage, s3: corrupting });
  assert.deepEqual([bad.totals.mismatch.objects, bad.clean], [3, false]);
});

test('copy: orphans are reported, and pruned only when asked, old enough and the source list is real', async () => {
  const now = Date.now();
  const s3 = fakeS3(now - 2 * 3600_000), supa = fakeSupabase(source());
  await s3.put('lms-homework/h/deleted.pdf', bytes('old'), 'application/pdf');
  await s3.put('lms-avatars/u/only', bytes('old'), 'image/webp'); // its Supabase bucket lists nothing
  s3.objects.set('lms-homework/h/just-uploaded.pdf', { bytes: bytes('n'), modified: now });
  assert.equal((await copyAll({ storage: supa.storage, s3, now })).orphans.filter((o) => o.pruned).length, 0);
  assert.equal((await copyAll({ storage: supa.storage, s3, now, pruneOrphans: true, dryRun: true })).orphans.filter((o) => o.pruned).length, 0);
  const report = await copyAll({ storage: supa.storage, s3, now, pruneOrphans: true });
  assert.deepEqual(report.orphans.filter((o) => o.pruned).map((o) => o.key), ['lms-homework/h/deleted.pdf']);
  assert.ok(s3.objects.has('lms-avatars/u/only') && s3.objects.has('lms-homework/h/just-uploaded.pdf'));
});

test('copy: the command refuses unknown options and missing settings before touching anything', async () => {
  await assert.rejects(main(['--aply'], {}), /Unknown option/);
  await assert.rejects(main(['--dry-run'], {}), /Missing: NEXT_PUBLIC_SUPABASE_URL/);
});
