// Release gate (docs/ai/PRODUCTION-RUNBOOK.md): proves that supabase/migrations is exactly the pinned set, byte for byte and in order.
// Run it on the release checkout before touching any database:
//   node scripts/verify-migrations.cjs            check only
//   node scripts/verify-migrations.cjs --list     check, then print one line per file in apply order: <version> <name> <single|own>
//                                                 single = run it inside one transaction (psql -1); own = the file has its own begin/commit
// Reads files only: no network, no database. Exit 0 = every check passed; exit 1 = at least one failed (all failures are listed, and
// --list prints nothing, so a loop fed by it cannot apply anything).
const fs = require('fs'), path = require('path'), { execFileSync } = require('child_process');
process.chdir(path.join(__dirname, '..'));
const { DIR, names, hashes, baseline, manifest } = require('./lib/migrations.cjs');

const failures = [];
const fail = message => failures.push(message);
let ordered = [];
try {
  const base = baseline(), list = manifest(), all = names();
  if (!all.length) fail('no migration files in ' + DIR);
  for (const entry of fs.readdirSync(DIR, { withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.endsWith('.sql')) fail('not a plain .sql file in ' + DIR + ': ' + entry.name);
  }
  const stamps = new Map();
  for (const name of all) {
    if (!/^\d{14}_[a-z0-9_]+\.sql$/.test(name)) fail('bad file name: ' + name);
    const stamp = name.slice(0, 14);
    if (stamps.has(stamp)) fail('two files share the version ' + stamp + ': ' + stamps.get(stamp) + ', ' + name);
    stamps.set(stamp, name);
    const pins = [base[name], list[name]].filter(Boolean);
    if (pins.length === 0) { fail('NOT PINNED (unknown file, do not apply): ' + name); continue; }
    if (pins.length > 1) fail('pinned twice: ' + name);
    const h = hashes(name);
    if (h.raw !== pins[0] && h.lf !== pins[0]) fail('SHA-256 MISMATCH: ' + name + '\n    pinned ' + pins[0] + '\n    file   ' + h.lf);
  }
  for (const name of [...Object.keys(base), ...Object.keys(list)]) if (!all.includes(name)) fail('MISSING (pinned but no file): ' + name);
  // Order: each pin list is written in apply order, and every baseline file comes before every later one.
  for (const [label, pins] of [['baseline-migrations.json', Object.keys(base)], ['migrations.sha256', Object.keys(list)]]) {
    pins.forEach((name, i) => { if (i && !(pins[i - 1].slice(0, 14) < name.slice(0, 14))) fail('OUT OF ORDER in ' + label + ': ' + name + ' is listed after ' + pins[i - 1]); });
  }
  const lastBase = Object.keys(base).sort().at(-1), firstLater = Object.keys(list).sort()[0];
  if (lastBase && firstLater && !(lastBase < firstLater)) fail('OUT OF ORDER: ' + firstLater + ' sorts before the baseline file ' + lastBase);
  ordered = all;
} catch (error) {
  fail('could not check: ' + error.message);
}

if (failures.length) {
  console.error('\n*** MIGRATION CHECK FAILED: ' + failures.length + ' problem(s). Do NOT apply anything. ***\n');
  for (const f of failures) console.error('  - ' + f);
  process.exit(1);
}
if (process.argv.includes('--list')) {
  for (const name of ordered) {
    const own = /^begin\s*;/im.test(fs.readFileSync(path.join(DIR, name), 'utf8'));
    console.log(`${name.slice(0, 14)} ${name.slice(15, -4)} ${own ? 'own' : 'single'}`);
  }
} else {
  let commit = 'unknown';
  try { commit = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch {}
  console.log(`migration check ok: ${ordered.length} files, pinned, unchanged and in order (${ordered[0]} .. ${ordered.at(-1)}); commit ${commit}`);
}
