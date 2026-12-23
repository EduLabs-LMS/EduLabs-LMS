// The S3 client and the copy script against Cloudflare's local R2 emulation (`wrangler dev --local`, which serves an
// S3-compatible endpoint and checks signatures). Nothing remote is contacted. Not part of `npm test`: wrangler is not a
// dependency of this app, so say where one is:
//   WRANGLER=/path/to/node_modules/wrangler/bin/wrangler.js npm run test:r2
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { spawn } = require('node:child_process');
const load = require('./lib/load-server-ts.cjs');
const { fakeSupabase } = require('./lib/r2-fakes.cjs');
const { copyAll } = require('./r2-copy.cjs');
const { createS3 } = load('server/storage/s3.ts');
const { r2Bucket } = load('server/storage/r2.ts');

function findWrangler() {
  if (process.env.WRANGLER) return fs.existsSync(process.env.WRANGLER) ? process.env.WRANGLER : null;
  try { return path.join(path.dirname(require.resolve('wrangler/package.json')), 'bin', 'wrangler.js'); } catch { return null; }
}
const wrangler = findWrangler();
const skip = wrangler ? false : 'wrangler not found: set WRANGLER=/path/to/wrangler/bin/wrangler.js';
const keys = { accessKeyId: 'local-test-key', secretAccessKey: 'local-test-secret-not-a-real-one' };
let worker, dir, endpoint;

test.before(async () => {
  if (skip) return;
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lms-r2-'));
  fs.writeFileSync(path.join(dir, 'worker.js'), 'export default { fetch: () => new Response("ok") };');
  fs.writeFileSync(path.join(dir, 'wrangler.json'), JSON.stringify({ name: 'r2-emulator', main: 'worker.js', compatibility_date: '2026-10-01',
    r2_buckets: [{ binding: 'FILES', bucket_name: 'lms-files', local_dev: { experimental_s3_credentials: keys } }] }));
  // An explicit environment: no account token or other credential of this machine reaches wrangler.
  worker = spawn(process.execPath, [wrangler, 'dev', '--local', '-c', path.join(dir, 'wrangler.json'), '--ip', '127.0.0.1', '--port', '0', '--persist-to', path.join(dir, 'state')],
    { cwd: dir, env: { PATH: process.env.PATH, HOME: dir, WRANGLER_SEND_METRICS: 'false' }, stdio: ['ignore', 'pipe', 'pipe'] });
  endpoint = await new Promise((done, fail) => {
    let out = '';
    const read = (d) => { out += d; const url = /Ready on (http:\/\/127\.0\.0\.1:\d+)/.exec(out); if (url) done(`${url[1]}/cdn-cgi/local/r2/s3`); };
    worker.stdout.on('data', read);
    worker.stderr.on('data', read);
    worker.on('close', () => fail(new Error(`wrangler did not start:\n${out}`)));
  });
});
test.after(() => { worker?.kill(); if (dir) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 }); });

const store = (over = {}, clock) => createS3({ endpoint, bucket: 'lms-files', ...keys, ...over }, fetch, clock);
const name = "lms-homework/a b/(1)'!/ملف.pdf";
const body = new TextEncoder().encode('%PDF- a small file');

test('put, head, get, list and delete', { skip }, async () => {
  const s3 = store();
  assert.equal(await s3.head(name), null);
  await s3.put(name, body, 'application/pdf', { sourceTag: 'tag1' });
  assert.deepEqual(await s3.head(name), { size: body.length, sha256: s3.sha256(body), sourceTag: 'tag1', contentType: 'application/pdf' });
  assert.deepEqual(await s3.get(name), body);
  assert.deepEqual((await s3.list('lms-homework/')).map((o) => [o.key, o.size]), [[name, body.length]]);
  await s3.remove(name);
  assert.equal(await s3.get(name), null);
});

test('a signed link downloads the file; tampered, expired or wrongly signed links do not', { skip }, async () => {
  const s3 = store();
  await s3.put(name, body, 'application/pdf');
  await s3.put('lms-homework/other', body, 'application/pdf');
  const link = s3.presign(name, 60);
  const ok = await fetch(link);
  assert.equal(ok.status, 200);
  assert.equal(ok.headers.get('content-type'), 'application/pdf');
  assert.equal((await fetch(link.replace(encodeURIComponent('ملف'), 'other'))).status >= 400, true);
  assert.equal((await fetch(link.replace('X-Amz-Expires=60', 'X-Amz-Expires=6000'))).status >= 400, true);
  assert.equal((await fetch(link.split('?')[0])).status >= 400, true);
  assert.equal((await fetch(store({}, () => new Date(Date.now() - 120_000)).presign(name, 60))).status >= 400, true);
  assert.equal((await fetch(store({ secretAccessKey: 'wrong' }).presign(name, 60))).status >= 400, true);
});

test('an upload link takes exactly the declared file once: no other size or type, no overwrite, no expired link', { skip }, async () => {
  const s3 = store();
  const key = 'lms-homework/up/one.pdf';
  const { url, headers } = s3.presignPut(key, 60, body.length, 'application/pdf');
  const put = (u, b, h = headers) => fetch(u, { method: 'PUT', body: b, headers: h });
  assert.equal((await put(url, new Uint8Array(body.length + 1))).status >= 400, true, 'larger');
  assert.equal((await put(url, body, { ...headers, 'Content-Type': 'text/html' })).status >= 400, true, 'other type');
  assert.equal(await s3.head(key), null);
  assert.equal((await put(url, body)).status, 200);
  assert.equal((await put(url, body)).status, 412, 'never over an existing file');
  assert.equal((await put(store({}, () => new Date(Date.now() - 120_000)).presignPut('lms-homework/up/two', 60, body.length, 'application/pdf').url, body)).status >= 400, true, 'expired');
  await assert.rejects(s3.put(key, body, 'application/pdf', { onlyNew: true }), /412/);
});

test('access rules hold against the real store: only an allowed caller gets a working link', { skip }, async () => {
  const s3 = store();
  await s3.put('lms-exams/e/u/file', body, 'image/png');
  const gate = (allowed) => ({ may: async () => allowed });
  const no = await r2Bucket('lms-exams', {}, s3, 'r2', () => {}, gate(false)).createSignedUrl('e/u/file', 60);
  assert.equal(no.data, null);
  const yes = await r2Bucket('lms-exams', {}, s3, 'r2', () => {}, gate(true)).createSignedUrl('e/u/file', 60);
  assert.equal((await fetch(yes.data.signedUrl)).status, 200);
});

test('the copy script copies, checks, is safe to re-run and repairs', { skip }, async () => {
  const s3 = store();
  const files = new Map(Array.from({ length: 1005 }, (_, i) => [`lms-course-media/o/f${String(i).padStart(4, '0')}`, { bytes: new TextEncoder().encode(`file ${i}`) }]));
  files.set('lms-avatars/u/big', { bytes: new Uint8Array(12 * 1024 * 1024).fill(9), type: 'image/webp' });
  const supa = fakeSupabase(files);
  const dry = await copyAll({ storage: supa.storage, s3, buckets: ['lms-course-media', 'lms-avatars'], dryRun: true });
  assert.equal(dry.totals['would-copy'].objects, 1006);
  assert.equal((await s3.list('lms-course-media/')).length, 0);
  const first = await copyAll({ storage: supa.storage, s3, buckets: ['lms-course-media', 'lms-avatars'] });
  assert.deepEqual([first.totals.copied.objects, first.clean, first.problems.length], [1006, true, 0]);
  assert.equal((await s3.list('lms-course-media/')).length, 1005); // more than one listing page
  supa.downloads.length = 0;
  const again = await copyAll({ storage: supa.storage, s3, buckets: ['lms-course-media', 'lms-avatars'] });
  assert.deepEqual([again.totals.present.objects, supa.downloads.length, again.clean], [1006, 0, true]);
  await s3.put('lms-course-media/o/f0007', new TextEncoder().encode('FILE 7'), 'application/pdf', { sourceTag: 'other' });
  const repaired = await copyAll({ storage: supa.storage, s3, buckets: ['lms-course-media'] });
  assert.equal(repaired.totals.copied.objects, 1);
  assert.equal(new TextDecoder().decode(await s3.get('lms-course-media/o/f0007')), 'file 7');
});
