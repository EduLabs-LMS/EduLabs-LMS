'use strict';
// Loads the app's own TypeScript S3 client in a plain Node script, so the copy script and the app sign requests with one
// piece of code. `server-only` is the only import that has to be stubbed.
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');

const cache = new Map();
function load(file) {
  const full = path.resolve(__dirname, '..', '..', file);
  if (cache.has(full)) return cache.get(full);
  const mod = { exports: {} };
  cache.set(full, mod.exports);
  const code = ts.transpileModule(fs.readFileSync(full, 'utf8'), { fileName: full, compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true } }).outputText;
  const local = (name) => (name === 'server-only' ? {} : name.startsWith('.') ? load(path.relative(path.resolve(__dirname, '..', '..'), path.resolve(path.dirname(full), name + '.ts'))) : require(name));
  new Function('module', 'exports', 'require', code)(mod, mod.exports, local);
  cache.set(full, mod.exports);
  return mod.exports;
}
module.exports = load;
