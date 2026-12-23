'use strict';
// Loads the app's own TypeScript S3 client in a plain Node script, so the copy script and the app sign requests with one
// piece of code. `server-only` is the only import that has to be stubbed.
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');

const root = path.resolve(__dirname, '..', '..');
const cache = new Map();
/** `stubs` replaces imports by name (for tests); a loaded module is then not cached. */
function load(file, stubs = null) {
  const full = path.resolve(root, file);
  if (!stubs && cache.has(full)) return cache.get(full);
  const mod = { exports: {} };
  if (!stubs) cache.set(full, mod.exports);
  const code = ts.transpileModule(fs.readFileSync(full, 'utf8'), { fileName: full, compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true } }).outputText;
  const local = (name) => {
    if (stubs && name in stubs) return stubs[name];
    if (name === 'server-only') return {};
    if (name.startsWith('.') || name.startsWith('@/')) return load(path.relative(root, name.startsWith('@/') ? path.join(root, name.slice(2) + '.ts') : path.resolve(path.dirname(full), name + '.ts')), stubs);
    return require(name);
  };
  new Function('module', 'exports', 'require', code)(mod, mod.exports, local);
  if (!stubs) cache.set(full, mod.exports);
  return mod.exports;
}
module.exports = load;
