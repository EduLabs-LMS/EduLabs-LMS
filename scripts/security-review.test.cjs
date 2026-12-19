// V1 whole-branch security review (docs/ai/SECURITY-REVIEW-V1.md): the fixes made on claude/security-v1 and the checks that keep them.
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), vm = require('node:vm'), ts = require('typescript');
const read = f => fs.readFileSync(f, 'utf8');
function load(file) {
  const module = { exports: {} };
  const source = ts.transpileModule(read(file), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText;
  vm.runInNewContext(source, { module, exports: module.exports, Number, Promise, Buffer, require: name => { if (name === 'server-only') return {}; throw new Error('unexpected import ' + name); } });
  return module.exports;
}
const bytes = s => new TextEncoder().encode(s);
// A request-like object: headers, and a body that yields the given chunks (so a chunked body with no Content-Length can be tried).
const req = (chunks, headers = {}) => { let i = 0, cancelled = false; return { headers: { get: n => headers[n.toLowerCase()] ?? null },
  body: chunks === null ? null : { getReader: () => ({ read: async () => i < chunks.length ? { done: false, value: bytes(chunks[i++]) } : { done: true }, cancel: async () => { cancelled = true; } }) },
  get cancelled() { return cancelled; }, get read() { return i; } }; };

test('L-1: readBoundedText reads a small body, refuses a declared large one unread, and cuts a chunked one off at the limit', async () => {
  const { readBoundedText } = load('server/http/bounded-body.ts');
  assert.equal(await readBoundedText(req(['{"a":', '1}']), 100), '{"a":1}');
  assert.equal(await readBoundedText(req(null), 100), '', 'no body is the empty text (the JSON parse then refuses it)');
  const declared = req(['x'.repeat(50)], { 'content-length': '5000' });
  assert.equal(await readBoundedText(declared, 100), null); assert.equal(declared.read, 0, 'a declared large body is not read at all');
  const chunked = req(Array.from({ length: 50 }, () => 'x'.repeat(10)));
  assert.equal(await readBoundedText(chunked, 100), null); assert.ok(chunked.cancelled, 'the stream is cancelled'); assert.ok(chunked.read <= 11, 'and not read to the end: ' + chunked.read);
  assert.equal(await readBoundedText(req(['x'.repeat(100)]), 100), 'x'.repeat(100), 'exactly the limit is allowed');
  assert.equal(await readBoundedText(req(['é'.repeat(60)]), 100), null, 'the limit counts bytes, not characters');
});
test('L-1: the two handlers that read the whole body use it, with their old limits and answers', () => {
  const run = read('server/http/group-course-run.ts'), opened = read('server/http/lesson-opened.ts');
  assert.match(run, /readBoundedText\(request, 1024\)/); assert.match(run, /text === null\) throw groupFailure\('Request too large', 413\)/);
  assert.match(opened, /readBoundedText\(request, 512\)/); assert.match(opened, /text === null\) return reply\(\{ kind: 'too_large' \}, 413\)/);
  for (const f of ['server/http/group-course-run.ts', 'server/http/lesson-opened.ts']) assert.doesNotMatch(read(f), /request\.text\(\)/, f + ' never reads the unbounded body');
});
test('no handler under server/ or app/ reads a request body without a bound', () => {
  const walk = d => fs.readdirSync(d, { withFileTypes: true }).flatMap(e => e.isDirectory() ? walk(d + '/' + e.name) : [d + '/' + e.name]);
  const loose = [...walk('server'), ...walk('app')].filter(f => /\.(ts|tsx)$/.test(f) && /request\.(json|text|formData|arrayBuffer|blob)\(\)/.test(read(f)));
  assert.deepEqual(loose, [], 'use readBoundedText (or a getReader loop with a size check)');
});
test('H-1: Next and its companions are on the patched 15.5.31 (critical and high advisories in 15.5.27), in package.json and the lockfile', () => {
  const pkg = JSON.parse(read('package.json')), lock = JSON.parse(read('package-lock.json'));
  const atLeast = (v, min) => v.split('.').map(Number).reduce((r, n, i) => r || Math.sign(n - min.split('.').map(Number)[i]), 0) >= 0;
  for (const name of ['next', '@next/env', 'eslint-config-next']) {
    const wanted = (pkg.dependencies[name] || pkg.devDependencies[name]); assert.ok(wanted && atLeast(wanted, '15.5.31'), name + ' ' + wanted);
    assert.ok(atLeast(lock.packages['node_modules/' + name].version, '15.5.31'), name + ' in the lockfile');
  }
});
test('the sample settings files hold placeholders, never a key', () => {
  for (const f of ['.env.example', 'infra/web.env.example', 'infra/public.env.example', 'infra/deployment.env.example', 'infra/monitor.env.example', 'infra/caddy.env.example']) {
    const text = read(f);
    assert.doesNotMatch(text, /sb_secret_[A-Za-z0-9_-]{8,}|-----BEGIN [A-Z ]*PRIVATE KEY-----|AIza[0-9A-Za-z_-]{35}|eyJhbGciOi[A-Za-z0-9_-]{20,}/, f);
  }
});
