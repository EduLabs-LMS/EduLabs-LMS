#!/usr/bin/env node
// `npm run ui:harness -- <command>`: runs the browser harnesses (scripts/<name>-browser.cjs) on a fresh machine, with no secrets and no backend.
// The harnesses render the real screens with fictional data through the real middleware; see docs/ui/README.md, "Path 1".
//   setup          installs Playwright and its Chromium into .local/ui-runtime (git-ignored; once per machine)
//   build          a production build with fictional public settings, for the fonts the harnesses read from .next (once, and after a font change)
//   list           the harnesses
//   <name> [--matrix] [--only <regex>]   runs scripts/<name>-browser.cjs; --matrix adds every look, theme, language and width
// Your own LMS_BROWSER_RUNTIME / LMS_CHROMIUM_EXECUTABLE win over the defaults.
const fs = require('fs'), path = require('path'), cp = require('child_process');

const root = path.resolve(__dirname, '..');
const PLAYWRIGHT = '1.62.1';
const runtime = path.join(root, '.local', 'ui-runtime');
const harnesses = () => fs.readdirSync(path.join(root, 'scripts')).filter(f => f.endsWith('-browser.cjs')).map(f => f.slice(0, -'-browser.cjs'.length)).sort();
// Fictional public settings: the build only needs them to exist. They reach no server; the harnesses serve their own fictional data.
const buildEnv = {
  NEXT_PUBLIC_AUTH_BACKEND: 'firebase-staging', LMS_DATA_BACKEND: 'supabase-staging',
  NEXT_PUBLIC_FIREBASE_API_KEY: 'ui-harness-not-a-key', NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN: 'ui-harness.firebaseapp.com',
  NEXT_PUBLIC_FIREBASE_PROJECT_ID: 'ui-harness', NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET: 'ui-harness.appspot.com',
  NEXT_PUBLIC_FIREBASE_MESSAGING_SENDER_ID: '000000000000', NEXT_PUBLIC_FIREBASE_APP_ID: '1:000000000000:web:0000000000000000',
  NEXT_PUBLIC_SUPABASE_URL: 'https://ui-harness.supabase.co', NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: 'ui-harness-not-a-key',
};
const spawn = (cmd, args, env = {}) => cp.spawnSync(cmd, args, { cwd: root, stdio: 'inherit', env: { ...process.env, ...env }, shell: process.platform === 'win32' }).status ?? 1;
const run = (cmd, args, env = {}) => { const status = spawn(cmd, args, env); if (status !== 0) process.exit(status); };
const fail = message => { console.error(message); process.exit(1); };

const [command, ...rest] = process.argv.slice(2);
if (!command || command === 'help' || command === '--help') {
  console.log(fs.readFileSync(__filename, 'utf8').split('\n').slice(1, 8).map(l => l.replace(/^\/\/ ?/, '')).join('\n'));
} else if (command === 'list') {
  console.log(harnesses().join('\n'));
} else if (command === 'setup') {
  fs.mkdirSync(runtime, { recursive: true });
  const pkg = path.join(runtime, 'package.json');
  if (!fs.existsSync(pkg)) fs.writeFileSync(pkg, JSON.stringify({ private: true, description: 'Browser-harness runtime (git-ignored)', dependencies: { playwright: PLAYWRIGHT } }, null, 2) + '\n');
  run('npm', ['install', '--prefix', runtime, '--no-audit', '--no-fund']);
  run(process.execPath, [path.join(runtime, 'node_modules', 'playwright', 'cli.js'), 'install', 'chromium']);
  console.log('\nReady. Next: npm run ui:harness -- build');
} else if (command === 'build') {
  run('npm', ['run', 'build'], buildEnv);
  console.log('\nBuilt. Next: npm run ui:harness -- teacher-home');
} else {
  if (!harnesses().includes(command)) fail(`No harness "${command}". npm run ui:harness -- list`);
  const env = {};
  if (!process.env.LMS_BROWSER_RUNTIME) {
    if (!fs.existsSync(path.join(runtime, 'node_modules', 'playwright'))) fail('Playwright is not installed. Run: npm run ui:harness -- setup');
    env.LMS_BROWSER_RUNTIME = path.join(runtime, 'node_modules');
  }
  if (!fs.existsSync(path.join(root, '.next', 'static', 'css'))) fail('No build found (the harnesses read the fonts from .next). Run: npm run ui:harness -- build');
  if (rest.includes('--matrix')) { env.LMS_MATRIX = '1'; if (!rest.includes('--only')) env.LMS_ONLY_STEPS = '^Screen matrix'; }
  const only = rest.indexOf('--only');
  if (only >= 0) env.LMS_ONLY_STEPS = rest[only + 1] || fail('--only needs a pattern');
  const status = spawn(process.execPath, [path.join('scripts', `${command}-browser.cjs`)], env);
  // Where this harness writes: the first .local/ folder its source names (most are .local/<name>-browser).
  const out = (fs.readFileSync(path.join(root, 'scripts', `${command}-browser.cjs`), 'utf8').match(/\.local\/[a-z0-9-]+-browser|\.local\/[a-z0-9-]+/) || [`.local/${command}-browser`])[0];
  console.log(`\n${status === 0 ? 'All steps passed.' : 'A step failed (see FAIL above).'} Output (screenshots included): ${out}/` + (env.LMS_MATRIX ? ' and .local/design-screens/<screen>/' : ''));
  process.exit(status);
}
