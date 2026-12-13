// The hooks a UI change must keep (docs/ui/RULES.md). Static, fast, no git, no network.
// Covered elsewhere, not repeated here:
//   - server/ never imports frontend/ or app/, and app/api/ only re-exports server/http/: `npm run check:boundaries` (scripts/check-boundaries.cjs).
//   - every Helper step points at a real data-tour target, with words in both languages: scripts/helper.test.cjs.
// Here: every translation key the code asks for exists in English and Arabic with the same placeholders; and every path the UI guide
// names exists, so the guide cannot drift from the code.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs'), path = require('path'), vm = require('vm'), ts = require('typescript');

const root = path.resolve(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const load = file => {
  const m = { exports: {} };
  vm.runInNewContext(ts.transpileModule(read(file), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText,
    { module: m, exports: m.exports, require: () => ({}) });
  return m.exports;
};
const { en } = load('frontend/locales/en.ts'), { ar } = load('frontend/locales/ar.ts');
const walk = dir => fs.readdirSync(path.join(root, dir), { withFileTypes: true }).flatMap(e =>
  e.isDirectory() ? walk(path.join(dir, e.name)) : /\.tsx?$/.test(e.name) ? [path.join(dir, e.name)] : []);
const sources = [...walk('frontend'), ...walk('app')].filter(f => !f.startsWith(path.join('frontend', 'locales'))).map(f => [f, read(f)]);
const placeholders = s => [...String(s).matchAll(/\{([A-Za-z0-9_]+)\}/g)].map(m => m[1]).sort();

test('locales: English and Arabic have the same keys, every value is filled, and each pair has the same {placeholders}', () => {
  const ek = Object.keys(en).sort(), ak = Object.keys(ar).sort();
  assert.deepEqual(ak.filter(k => !(k in en)), [], 'keys only in ar.ts');
  assert.deepEqual(ek.filter(k => !(k in ar)), [], 'keys only in en.ts');
  const empty = ek.filter(k => !String(en[k]).trim() || !String(ar[k]).trim());
  assert.deepEqual(empty, [], 'empty values');
  // Arabic plural forms zero, one and two say the number in the word ("درسان", two lessons), so only they may leave {count} out.
  const arabicNumberWord = k => /\.(zero|one|two)$/.test(k);
  const mismatched = ek.filter(k => {
    const e = placeholders(en[k]), a = placeholders(ar[k]);
    const need = arabicNumberWord(k) ? e.filter(p => p !== 'count') : e;
    return a.some(p => !e.includes(p)) || need.some(p => !a.includes(p));
  });
  assert.deepEqual(mismatched, [], 'en and ar must use the same {placeholders} (Arabic zero/one/two may leave out {count})');
});

test('locales: every literal key used by t(\'…\') or <L id="…"> in frontend/ and app/ exists in both languages', () => {
  const missing = [];
  let seen = 0;
  for (const [file, code] of sources) {
    for (const m of code.matchAll(/\bt\(\s*(['"])([A-Za-z0-9_.-]+)\1|<L\s+id=(?:"([A-Za-z0-9_.-]+)"|\{\s*'([A-Za-z0-9_.-]+)'\s*\})/g)) {
      const key = m[2] || m[3] || m[4];
      seen++;
      if (!(key in en) || !(key in ar)) missing.push(`${file}: ${key}`);
    }
  }
  assert.ok(seen > 1000, 'the literal keys were found (the pattern still matches the code)');
  assert.deepEqual(missing, []);
});

test('locales: every key built from a template, t(`prefix.${…}`), matches at least one key in both languages', () => {
  const missing = [];
  let seen = 0;
  for (const [file, code] of sources) {
    for (const m of code.matchAll(/\bt\(\s*`([^`]*)`/g)) {
      if (!m[1].includes('${')) { if (!(m[1] in en) || !(m[1] in ar)) missing.push(`${file}: ${m[1]}`); continue; }
      seen++;
      const pattern = new RegExp('^' + m[1].split(/\$\{[^}]*\}/).map(part => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('.+') + '$');
      if (!Object.keys(en).some(k => pattern.test(k) && k in ar)) missing.push(`${file}: \`${m[1]}\``);
    }
  }
  assert.ok(seen > 20, 'the template keys were found (the pattern still matches the code)');
  assert.deepEqual(missing, []);
});

test('the UI guide, the rules and the PR template: every repository path they name exists; the harness wrapper is wired', () => {
  const docs = ['docs/ui/README.md', 'docs/ui/RULES.md', '.github/pull_request_template.md'];
  const missing = [];
  for (const doc of docs) {
    // Backticked or linked paths that start at a top-level folder of this repository; <placeholders>, globs and URLs are skipped.
    for (const m of read(doc).matchAll(/`((?:app|frontend|server|shared|scripts|docs|supabase|infra|public|\.github)\/[^`\s]*|middleware\.ts|next\.config\.js|package\.json)`|\]\(((?:\.\.\/)*(?:app|frontend|scripts|docs|server|shared)\/[^)#\s]*)/g)) {
      let p = m[1] || path.join(path.dirname(doc), m[2]);
      if (/[<*{]/.test(p)) continue;
      p = p.replace(/:\d+$/, '').replace(/\/$/, '');
      if (!fs.existsSync(path.join(root, p))) missing.push(`${doc}: ${p}`);
    }
  }
  assert.deepEqual(missing, []);
  assert.equal(JSON.parse(read('package.json')).scripts['ui:harness'], 'node scripts/ui-harness.cjs');
  assert.match(read('scripts/ui-harness.cjs'), /PLAYWRIGHT = '\d+\.\d+\.\d+'/, 'the Playwright version is pinned');
  for (const name of ['teacher-home', 'teacher-settings-groups']) assert.ok(fs.existsSync(path.join(root, 'scripts', `${name}-browser.cjs`)), name);
});
