const test = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs');
const load = require('./lib/load-server-ts.cjs');
const { fakeSupabase, fakeS3, fakeRegistry } = require('./lib/r2-fakes.cjs');
const { copyAll, main } = require('./r2-copy.cjs');
const { presignUrl, createS3 } = load('server/storage/s3.ts');
const { r2Config, r2Bucket, withR2, objectKey, databaseGate } = load('server/storage/r2.ts');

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

/** The database's answers for one caller: `rights` is { path: ['read', 'insert', 'delete'] }. */
function gateFor(rights, seen = []) {
  const may = async (bucket, p, action) => { seen.push([action, p]); return (rights[p] ?? []).includes(action); };
  return {
    seen, may,
    mayReadMany: async (bucket, paths) => new Set(paths.filter((p) => (rights[p] ?? []).includes('read'))),
    record: async (bucket, p, facts) => { seen.push(['record', p, facts.size, facts.mime]); return true; },
    forget: async (bucket, p) => { seen.push(['forget', p]); return true; },
  };
}
const put = (s3, key, text = 'x', type = 'image/png') => s3.put(key, bytes(text), type);
const quiet = () => {};

test('access rules, both modes: a link exists only for what the database lets this caller read', async () => {
  for (const mode of ['dual', 'r2']) {
    const s3 = fakeS3();
    await put(s3, 'lms-homework/mine.pdf');
    await put(s3, 'lms-homework/theirs.pdf');
    let looked = 0;
    const head = s3.head.bind(s3); s3.head = async (k) => { if (k.includes('theirs')) looked++; return head(k); };
    const b = r2Bucket('lms-homework', supabaseBucket(new Set(['mine.pdf'])), s3, mode, quiet, gateFor({ 'mine.pdf': ['read'] }));
    const refused = await b.createSignedUrl('theirs.pdf', 300);
    assert.equal(refused.data, null, mode);
    assert.ok(refused.error);
    assert.equal((await b.createSignedUrl('mine.pdf', 300)).data.signedUrl, 'https://r2.test/lms-homework/mine.pdf?ttl=300');
    const many = await b.createSignedUrls(['mine.pdf', 'theirs.pdf'], 600);
    assert.deepEqual(many.data.map((i) => [i.path, i.signedUrl.startsWith('https://r2.test/'), !!i.error]), [['mine.pdf', true, false], ['theirs.pdf', false, true]]);
    assert.equal((await b.download('theirs.pdf')).data, null);
    assert.equal(looked, 0, 'R2 is not even asked about a refused file');
  }
});

test('r2 mode never asks Supabase Storage, and a missing file or R2 being down is not served', async () => {
  const supa = supabaseBucket(new Set(['q.png']));
  const down = { ...fakeS3(), head: async () => { throw new Error('R2 head failed (HTTP 500)'); } };
  for (const s3 of [fakeS3(), down]) {
    const only = r2Bucket('lms-exams', supa, s3, 'r2', quiet, gateFor({ 'q.png': ['read'] }));
    assert.equal((await only.createSignedUrl('q.png', 300)).data, null);
    assert.match((await only.createSignedUrls(['q.png'], 600)).data[0].error, /unavailable/);
    const dual = r2Bucket('lms-exams', supa, s3, 'dual', quiet, gateFor({}));
    assert.equal((await dual.createSignedUrl('q.png', 300)).data.signedUrl, 'https://supabase.test/sign/q.png');
  }
  assert.deepEqual(supa.calls.map((c) => c[0]).filter((c) => c === 'sign').length, 2); // the two dual ones
});

test('dual mode after going back from r2: a file only on R2 is still served to those the database allows', async () => {
  const s3 = fakeS3();
  await put(s3, 'lms-homework/new.pdf', 'uploaded while r2', 'application/pdf');
  const b = r2Bucket('lms-homework', supabaseBucket(new Set()), s3, 'dual', quiet, gateFor({ 'new.pdf': ['read', 'delete'] }));
  assert.match((await b.createSignedUrl('new.pdf', 60)).data.signedUrl, /r2\.test/);
  assert.equal((await b.createSignedUrls(['new.pdf'], 60)).data[0].error, null);
  assert.equal(await (await b.download('new.pdf')).data.text(), 'uploaded while r2');
  assert.deepEqual((await b.remove(['new.pdf'])).data, [{ name: 'new.pdf' }]);
  assert.equal(s3.objects.size, 0);
});

test('r2 mode uploads: only a permitted path, never over an existing file, and recorded or not kept', async () => {
  const s3 = fakeS3();
  const gate = gateFor({ 'ok.pdf': ['insert'] });
  const b = r2Bucket('lms-course-media', supabaseBucket(new Set()), s3, 'r2', quiet, gate);
  assert.match((await b.upload('nope.pdf', Buffer.from('%PDF-'), { contentType: 'application/pdf' })).error.message, /security policy/);
  assert.equal((await b.upload('ok.pdf', Buffer.from('%PDF-'), { contentType: 'application/pdf' })).error, null);
  assert.deepEqual(gate.seen.find((c) => c[0] === 'record'), ['record', 'ok.pdf', 5, 'application/pdf']);
  assert.match((await b.upload('ok.pdf', Buffer.from('other'), {})).error.message, /already exists/);
  const unrecorded = r2Bucket('lms-course-media', supabaseBucket(new Set()), s3, 'r2', quiet, { ...gateFor({ 'z': ['insert'] }), record: async () => false });
  assert.ok((await unrecorded.upload('z', Buffer.from('a'), {})).error);
  assert.ok(!s3.objects.has('lms-course-media/z'));
});

test('r2 mode: the server reading a pending upload records it; reading a finished file records nothing', async () => {
  const s3 = fakeS3();
  await put(s3, 'lms-homework/pending', 'abc');
  await put(s3, 'lms-homework/ready', 'abc');
  const gate = gateFor({ pending: ['read', 'insert'], ready: ['read'] });
  const b = r2Bucket('lms-homework', supabaseBucket(new Set()), s3, 'r2', quiet, gate);
  const got = await b.download('pending');
  assert.deepEqual([await got.data.text(), got.data.type], ['abc', 'image/png']);
  await b.download('ready');
  assert.deepEqual(gate.seen.filter((c) => c[0] === 'record'), [['record', 'pending', 3, 'image/png']]);
  const fails = r2Bucket('lms-homework', supabaseBucket(new Set()), s3, 'r2', quiet, { ...gate, record: async () => false });
  assert.ok((await fails.download('pending')).error, 'an upload that cannot be recorded must not be accepted');
});

test('deletes, both modes: only what may be deleted leaves R2 and the record', async () => {
  for (const mode of ['dual', 'r2']) {
    const s3 = fakeS3();
    for (const p of ['mine', 'theirs']) await put(s3, `lms-homework/${p}`);
    const supa = supabaseBucket(new Set(['mine']));
    const gate = gateFor({ mine: ['read', 'delete'] });
    const b = r2Bucket('lms-homework', supa, s3, mode, quiet, gate);
    assert.deepEqual((await b.remove(['mine', 'theirs'])).data, [{ name: 'mine' }]);
    assert.deepEqual([...s3.objects.keys()], ['lms-homework/theirs'], mode);
    assert.deepEqual(gate.seen.filter((c) => c[0] === 'forget'), [['forget', 'mine']]);
  }
});

test('dual mode copies new files: on upload, and browser uploads when the server downloads them to check', async () => {
  const s3 = fakeS3();
  const supa = supabaseBucket(new Set(['direct.png']), new Map([['direct.png', bytes('from the browser')]]));
  const b = r2Bucket('lms-course-media', supa, s3, 'dual', quiet, gateFor({}));
  assert.equal((await b.upload('server.pdf', Buffer.from('%PDF-'), { contentType: 'application/pdf' })).error, null);
  await b.download('direct.png');
  await b.download('direct.png');
  assert.deepEqual(s3.writes.map(([, k]) => k), ['lms-course-media/server.pdf', 'lms-course-media/direct.png']);
  const broken = { ...fakeS3(), put: async () => { throw new Error('R2 upload failed (HTTP 500)'); } };
  const logs = [];
  const tolerant = r2Bucket('lms-homework', supabaseBucket(new Set()), broken, 'dual', (m) => logs.push(m), gateFor({}));
  assert.equal((await tolerant.upload('a', bytes('x'))).error, null);
  assert.equal(logs.length, 1);
  assert.deepEqual((await tolerant.list()).data, ['passthrough']);
});

test('the database gate: any error, or the migration not being there, is a no', async () => {
  const no = databaseGate(async () => ({ data: null, error: { code: 'PGRST202' } }), async () => true);
  assert.equal(await no.may('b', 'p', 'read'), false);
  assert.equal((await no.mayReadMany('b', ['p'])).size, 0);
  const throws = databaseGate(async () => { throw new Error('down'); }, async () => true);
  assert.equal(await throws.may('b', 'p', 'delete'), false);
  const yes = databaseGate(async (name, args) => ({ data: name === 'storage_access_many' ? args.p_paths.map((p) => ({ path: p, allowed: p === 'a' })) : true, error: null }), async () => true);
  assert.deepEqual([...(await yes.mayReadMany('b', ['a', 'z']))], ['a']);
  assert.equal(await yes.may('b', 'p', 'read'), true);
});

test('a real supabase-js client is wrapped at storage.from, and in r2 mode asks the database, not Storage', async () => {
  const { createClient } = require('@supabase/supabase-js');
  for (const [mode, expected] of [['dual', /\/storage\/v1\/object\/sign\/lms-exams\/a$/], ['r2', /\/rest\/v1\/rpc\/storage_access$/]]) {
    const seen = [];
    const client = createClient('https://project.supabase.co', 'publishable', { auth: { persistSession: false, autoRefreshToken: false },
      global: { fetch: async (input) => { seen.push(String(input)); return new Response(String(input).includes('/rpc/') ? 'true' : JSON.stringify({ signedURL: '/object/sign/lms-exams/a?token=t' }), { headers: { 'content-type': 'application/json' } }); } } });
    const s3 = fakeS3();
    await put(s3, 'lms-exams/a');
    withR2(client, r2Config({ ...R2, R2_STORAGE_MODE: mode }), s3);
    assert.equal((await client.storage.from('lms-exams').createSignedUrl('a', 300)).data.signedUrl, 'https://r2.test/lms-exams/a?ttl=300');
    assert.match(seen[0], expected);
  }
});

function uploadService({ env = { ...R2, R2_STORAGE_MODE: 'r2' }, allowed = true } = {}) {
  const calls = [];
  const client = { rpc: async (name, args) => { calls.push([name, args]); return { data: allowed, error: null }; } };
  const saved = { ...process.env };
  const run = async (input) => {
    Object.assign(process.env, env);
    try { return await load('server/services/upload-url.ts', { '@/server/integrations/supabase': { getSupabaseServerClient: async () => client } }).uploadUrl(input); }
    finally { for (const k of Object.keys(env)) { if (k in saved) process.env[k] = saved[k]; else delete process.env[k]; } }
  };
  return { run, calls };
}
const upload = { bucket: 'lms-homework', path: 'assignment/upload/resource.pdf', contentType: 'application/pdf', size: 1000 };

test('upload links: only in r2 mode, only after the database allows that exact file', async () => {
  assert.deepEqual(await uploadService({ env: { ...R2 } }).run(upload), { mode: 'supabase' });
  assert.deepEqual(await uploadService({ env: {} }).run(upload), { mode: 'supabase' });
  const ok = uploadService();
  const got = await ok.run(upload);
  assert.equal(got.mode, 'r2');
  assert.match(got.url, /\/files\/lms-homework\/assignment\/upload\/resource\.pdf\?.*X-Amz-SignedHeaders=content-length%3Bcontent-type%3Bhost%3Bif-none-match/);
  assert.deepEqual(got.headers, { 'Content-Type': 'application/pdf', 'If-None-Match': '*' });
  assert.deepEqual(ok.calls, [['storage_access', { p_bucket: 'lms-homework', p_path: upload.path, p_action: 'insert' }]]);
  await assert.rejects(uploadService({ allowed: false }).run(upload), (e) => e.status === 403);
});

test('upload links: bucket limits, types and paths are held before the database is even asked', async () => {
  for (const bad of [{ size: 50_000_001 }, { size: 0 }, { size: 1.5 }, { contentType: 'text/html' }, { bucket: 'lms-avatars' }, { bucket: 'other' }, { path: '../x' }, { path: '/x' }, { path: 'a//b' }]) {
    const s = uploadService();
    await assert.rejects(s.run({ ...upload, ...bad }), (e) => e.status === 415 || e.status === 400, JSON.stringify(bad));
    assert.deepEqual(s.calls, []);
  }
});

test('the upload route refuses a foreign origin and an anonymous caller before anything else', async () => {
  let asked = 0;
  const handler = (viewer, originOk) => load('server/http/storage.ts', {
    'next/server': { NextResponse: { json: (data, o = {}) => ({ data, status: o.status ?? 200 }) } }, zod: require('zod'),
    '@/shared/auth-config': { isFirebaseStaging: () => true }, '@/server/http/firebase/route': { validFirebaseOrigin: () => originOk },
    '@/server/http/bounded-body': load('server/http/bounded-body.ts'),
    '@/server/services/application-auth': { getApplicationViewer: async () => viewer },
    '@/server/services/upload-url': { uploadUrl: async () => { asked++; return { mode: 'supabase' }; }, uploadUrlFailure: (m, s) => Object.assign(Error(m), { status: s }) },
  }).uploadUrlPOST;
  const before = process.env.LMS_DATA_BACKEND; process.env.LMS_DATA_BACKEND = 'supabase-staging';
  try {
    const request = (body) => new Request('https://lms.test/api/storage/upload-url', { method: 'POST', body });
    assert.equal((await handler({ backend: 'firebase' }, false)(request(JSON.stringify(upload)))).status, 403);
    assert.equal((await handler(null, true)(request(JSON.stringify(upload)))).status, 401);
    assert.equal((await handler({ backend: 'firebase' }, true)(request('{"bucket":"x","extra":1}'))).status, 400);
    assert.equal((await handler({ backend: 'firebase' }, true)(request('x'.repeat(3000)))).status, 413);
    assert.equal(asked, 0);
    assert.equal((await handler({ backend: 'firebase' }, true)(request(JSON.stringify(upload)))).status, 200);
  } finally { if (before === undefined) delete process.env.LMS_DATA_BACKEND; else process.env.LMS_DATA_BACKEND = before; }
});

test('the app holds the same size and type limits as the Supabase buckets', () => {
  const { uploadRules } = load('shared/upload-rules.ts');
  const sql = fs.readdirSync('supabase/migrations').sort().map((f) => fs.readFileSync(`supabase/migrations/${f}`, 'utf8')).join('\n');
  for (const [bucket, rule] of Object.entries(uploadRules)) {
    const row = new RegExp(`\\('${bucket}','${bucket}',false,(\\d+),array\\[([^\\]]*)\\]`).exec(sql);
    assert.ok(row, bucket);
    assert.equal(rule.limit, Number(row[1]), bucket);
    assert.deepEqual([...rule.types].sort(), row[2].split(',').map((t) => t.trim().slice(1, -1)).sort(), bucket);
  }
});

test('the worker deletes R2 copies only while R2 is on, signing each request, and drops the records', async () => {
  const { r2Remover, removeListed } = require('./notification-dispatch.cjs');
  assert.equal(r2Remover({}), null);
  assert.equal(r2Remover({ R2_STORAGE_MODE: 'off', R2_BUCKET: 'x' }), null);
  assert.throws(() => r2Remover({ R2_STORAGE_MODE: 'r2' }), /needs/);
  const sent = [], rpcs = [];
  const client = { rpc: async (n, a) => { rpcs.push([n, a]); return { error: null }; }, storage: { from: () => ({ remove: async () => ({ data: [], error: null }) }) } };
  const remove = r2Remover({ ...R2, R2_STORAGE_MODE: 'r2' }, async (url, init) => { sent.push([init.method, url, init.headers.authorization]); return { ok: true, status: 204 }; });
  const out = await removeListed(client, { homework: ['a/b c.pdf'], exams: [], media: [] }, remove);
  assert.deepEqual(out, { removed: 1, failed: 0 });
  assert.equal(sent[0][0], 'DELETE');
  assert.equal(sent[0][1], 'https://acc.r2.cloudflarestorage.com/files/lms-homework/a/b%20c.pdf');
  assert.match(sent[0][2], /^AWS4-HMAC-SHA256 Credential=k\/\d{8}\/auto\/s3\/aws4_request, SignedHeaders=host;x-amz-content-sha256;x-amz-date, Signature=[a-f0-9]{64}$/);
  assert.deepEqual(rpcs, [['storage_forget_service', { p_bucket: 'lms-homework', p_names: ['a/b c.pdf'] }]]);
  const failing = r2Remover({ ...R2 }, async () => ({ ok: false, status: 500 }));
  assert.deepEqual(await removeListed(client, { homework: ['a'] }, failing), { removed: 0, failed: 1 });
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

test('copy: every file is recorded in the database; unrecordable ones make the run not clean', async () => {
  const s3 = fakeS3(), files = source(), supa = fakeSupabase(files), registry = fakeRegistry(files);
  const report = await copyAll({ storage: supa.storage, s3, registry });
  assert.deepEqual([registry.records.size, report.clean], [3, true]);
  const missing = fakeRegistry(new Map());
  const bad = await copyAll({ storage: supa.storage, s3: fakeS3(), registry: missing });
  assert.deepEqual([bad.totals.unregistered.objects, bad.clean], [3, false]);
  const unavailable = { registered: async () => { throw new Error('storage_registered failed (PGRST202): is the migration applied?'); }, register: async () => true };
  const none = await copyAll({ storage: supa.storage, s3: fakeS3(), registry: unavailable, pruneOrphans: true });
  assert.equal(none.clean, false);
  assert.match(none.problems[0].reason, /migration applied/);
});

test('copy, after the Supabase buckets are emptied: recorded files are kept and checked, not pruned; restore puts them back', async () => {
  const now = Date.now();
  const s3 = fakeS3(now - 2 * 3600_000), files = source(), supa = fakeSupabase(files), registry = fakeRegistry(files);
  await copyAll({ storage: supa.storage, s3, registry, now });
  const kept = new Map(files); files.clear();
  const after = await copyAll({ storage: supa.storage, s3, registry, now, pruneOrphans: true, verify: true });
  assert.deepEqual([after.totals['r2-only'].objects, after.orphans.length, after.clean], [3, 0, true]);
  assert.equal((await copyAll({ storage: supa.storage, s3, registry, now, restore: true, dryRun: true })).totals['would-restore'].objects, 3);
  assert.equal(files.size, 0);
  const restored = await copyAll({ storage: supa.storage, s3, registry, now, restore: true });
  assert.deepEqual([restored.totals.restored.objects, files.size], [3, kept.size]);
  files.clear();
  s3.objects.delete('lms-homework/h/c.pdf');
  const lost = await copyAll({ storage: supa.storage, s3, registry, now });
  assert.deepEqual([lost.totals.missing.objects, lost.clean], [1, false]);
});

test('copy: pruning most of a bucket, or a bucket nothing is known about, needs --force', async () => {
  const now = Date.now();
  const s3 = fakeS3(now - 2 * 3600_000), supa = fakeSupabase(source());
  for (let i = 0; i < 30; i++) await s3.put(`lms-homework/h/old${i}`, bytes('o'), 'application/pdf');
  const careful = await copyAll({ storage: supa.storage, s3, now, pruneOrphans: true });
  assert.equal(careful.orphans.filter((o) => o.pruned).length, 0);
  assert.ok(careful.problems.some((p) => /not pruned/.test(p.reason)));
  assert.equal((await copyAll({ storage: supa.storage, s3, now, pruneOrphans: true, force: true })).orphans.filter((o) => o.pruned).length, 30);
});

test('copy: the command refuses unknown options and missing settings before touching anything', async () => {
  await assert.rejects(main(['--aply'], {}), /Unknown option/);
  await assert.rejects(main(['--dry-run'], {}), /Missing: NEXT_PUBLIC_SUPABASE_URL/);
});

test('migration: a draft, LF, pinned, one transaction, and nothing after it may go back to storage.objects', () => {
  const NAME = '20261231160000_r2_only_storage.sql';
  const sql = fs.readFileSync(`supabase/migrations/${NAME}`, 'utf8');
  assert.ok(!sql.includes('\r'));
  assert.match(fs.readFileSync('.gitattributes', 'utf8'), /20261231160000_r2_only_storage\.sql -text/);
  assert.match(sql, /\nbegin;\n/);
  assert.match(sql, /\ncommit;\n$/);
  assert.match(sql, /^-- DRAFT/);
  const sha = require('node:crypto').createHash('sha256').update(sql).digest('hex');
  assert.ok(fs.readFileSync('scripts/migrations.sha256', 'utf8').split('\n').includes(`${sha}  ${NAME}`));
  const later = fs.readdirSync('supabase/migrations').filter((f) => f.endsWith('.sql') && f > NAME);
  assert.deepEqual(later.filter((f) => fs.readFileSync(`supabase/migrations/${f}`, 'utf8').includes('storage.objects')), [], 'a later migration that redefines a function from older text would silently miss files that are only on R2');
  const code = sql.replace(/--.*$/gm, '');
  assert.doesNotMatch(code, /drop (table|policy|function)|delete from storage|alter table storage/i, 'the old path stays usable for rollback');
});
