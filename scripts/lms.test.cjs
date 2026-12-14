const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const ts = require('typescript');
const path = require('node:path');

function load(file, deps = {}, env = {}) {
  const module = { exports: {} };
  const source = ts.transpileModule(fs.readFileSync(path.join(__dirname, '..', file), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText;
  vm.runInNewContext(source, { module, exports: module.exports, Date, process: { env }, console: { log() {}, error() {} },
    require(name) { if (name === 'server-only') return {}; if (name === 'zod') return require('zod'); if (name === '@/shared/auth-config') return { isFirebaseStaging: () => false }; assert.ok(name in deps, name); return deps[name]; },
  });
  return module.exports;
}

test('private storage does not overwrite and rejects Free-tier oversized uploads', async () => {
  let options;
  const adapter = load('server/integrations/lms-storage.ts').createSupabaseMediaStorage({ storage: { from: () => ({ upload: async (path, file, value) => { options = value; return { error: null }; } }) } });
  await adapter.upload('lms-course-media', 'path', { size: 10, type: 'application/pdf' });
  assert.equal(options.upsert, false);
  await assert.rejects(adapter.upload('lms-course-media', 'path', { size: 50_000_001 }), /limit/);
});
test('legacy email sync rejects unverified administrator email before database access', async () => {
  const { syncCurrentUser } = load('server/services/user.ts', {
    '@clerk/nextjs/server': { currentUser: async () => ({ id: 'user', primaryEmailAddressId: 'email', emailAddresses: [{ id: 'email', emailAddress: 'support.lop.physics@gmail.com', verification: { status: 'unverified' } }] }) },
    '@prisma/client': {}, '@/server/db': { db: new Proxy({}, { get() { assert.fail('Unverified identity reached persistence'); } }) },
  });
  assert.equal(await syncCurrentUser(), null);
});
