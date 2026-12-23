// Post-V1 job 25: server alerts go to a Matrix room (client-server API). infra/alert.sh and infra/monitor.sh run for real, with the real curl,
// against a mock homeserver on this machine; docker is a stand-in. No Matrix server, no token and no mail account is real. bash and curl only.
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), os = require('node:os'), path = require('node:path'), http = require('node:http');
const { spawn, spawnSync } = require('node:child_process');
const ROOT = path.join(__dirname, '..'), ALERT = path.join(ROOT, 'infra', 'alert.sh'), MONITOR = path.join(ROOT, 'infra', 'monitor.sh');
const have = spawnSync('bash', ['-c', 'command -v curl']).status === 0;
const shell = have ? test : (name, fn) => test(name, { skip: 'bash or curl is not available here' }, fn);
const TOKEN = 'syt_synthetic_token_0001', ROOM = '!AbCdEf:matrix.example.test';

async function homeserver(t) {
  const hs = { requests: [], status: 200 };
  const server = http.createServer((req, res) => {
    let body = ''; req.on('data', c => { body += c; }); req.on('end', () => {
      hs.requests.push({ method: req.method, url: req.url, headers: req.headers, body });
      res.writeHead(hs.status, { 'content-type': 'application/json' }); res.end(hs.status === 200 ? '{"event_id":"$synthetic"}' : '{"errcode":"M_UNKNOWN"}');
    });
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r)); t.after(() => server.close());
  hs.url = 'http://127.0.0.1:' + server.address().port;
  hs.env = { MATRIX_HOMESERVER_URL: hs.url, MATRIX_ROOM_ID: ROOM, MATRIX_ACCESS_TOKEN: TOKEN, ALERT_SERVER_NAME: 'edulabs-vps' };
  hs.texts = () => hs.requests.map(r => JSON.parse(r.body).body);
  return hs;
}
// Not spawnSync: the mock homeserver answers from this process.
const run = (args, env, cwd) => new Promise(resolve => {
  const child = spawn('bash', args, { env: { PATH: process.env.PATH, LANG: 'C', ...env }, cwd });
  let out = ''; child.stdout.on('data', d => { out += d; }); child.stderr.on('data', d => { out += d; });
  child.on('close', status => resolve({ status, out }));
});
// The monitor with a stand-in docker; a stand-in df sets how full the disk is.
function rig(t, env) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'edulabs-matrix-')); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const bin = path.join(dir, 'bin'), fake = path.join(dir, 'fake'), state = path.join(dir, 'state');
  for (const d of [bin, fake]) fs.mkdirSync(d);
  fs.writeFileSync(path.join(bin, 'docker'), `#!/usr/bin/env bash
F="${fake}"; rd(){ [[ -f "$F/$1" ]] && cat "$F/$1" || echo "$2"; }
case "$*" in
 *"ps -q app"*) echo appid;;
 *"ps -q notification-worker"*) [[ -f "$F/noworker" ]] || echo workerid;;
 *"inspect"*"appid"*) rd apphealth healthy;;
 *"inspect"*".State.StartedAt"*) echo 2020-01-01T00:00:00Z;;
 *"inspect"*".State.Status"*) rd wstate running;;
 *"inspect"*"if .State.Health"*) echo healthy;;
 *"cat /tmp/worker-heartbeat"*) echo "$(date +%s)000";;
 *"cat /tmp/worker-status.txt"*) rd status "";;
esac
exit 0
`, { mode: 0o755 });
  fs.writeFileSync(path.join(bin, 'df'), `#!/usr/bin/env bash\nF="${fake}"; printf 'h\\nfs 1 1 1 %s%% /\\n' "$([[ -f "$F/disk" ]] && cat "$F/disk" || echo 10)"\n`, { mode: 0o755 });
  const full = { PATH: bin + path.delimiter + process.env.PATH, EDULABS_ROOT: dir, EDULABS_DEPLOY_ENV: '/dev/null', STATE_DIRECTORY: state, ...env };
  const put = (name, text = '') => fs.writeFileSync(path.join(fake, name), text), drop = name => fs.rmSync(path.join(fake, name), { force: true });
  const age = seconds => { const f = path.join(state, 'alerts'); fs.writeFileSync(f, fs.readFileSync(f, 'utf8').replace(/\t(\d+)\t/g, (_, at) => `\t${Number(at) - seconds}\t`)); };
  put('noworker');
  return { dir, state, put, drop, age, run: () => run([MONITOR], full, dir) };
}

shell('matrix: one PUT to the room with the bot token; plain text with the server name, the time and the text as written', async t => {
  const hs = await homeserver(t);
  const sent = await run([ALERT, 'Subject "quoted"', 'line one\nline "two" \\ <b>end</b>'], hs.env);
  assert.equal(sent.status, 0, sent.out); assert.equal(hs.requests.length, 1);
  const req = hs.requests[0];
  assert.equal(req.method, 'PUT');
  assert.match(req.url, /^\/_matrix\/client\/v3\/rooms\/%21AbCdEf%3Amatrix\.example\.test\/send\/m\.room\.message\/edulabs-[0-9-]+$/);
  assert.equal(req.headers.authorization, 'Bearer ' + TOKEN);
  const event = JSON.parse(req.body);
  assert.deepEqual(Object.keys(event).sort(), ['body', 'msgtype']); assert.equal(event.msgtype, 'm.text');
  assert.match(event.body, /^Subject "quoted"\nServer: edulabs-vps\nTime: \d{4}-\d\d-\d\d \d\d:\d\d:\d\d UTC\n\nline one\nline "two" \\ <b>end<\/b>$/);
  assert.ok(!sent.out.includes(TOKEN));
  await run([ALERT, 's', 't'], hs.env); assert.notEqual(hs.requests[1].url, req.url, 'each message has its own transaction id');
});

shell('matrix: the host name is used when no server name is set; a long text is cut', async t => {
  const hs = await homeserver(t), env = { ...hs.env }; delete env.ALERT_SERVER_NAME;
  assert.equal((await run([ALERT, 's', 'x'.repeat(9000)], env)).status, 0);
  assert.ok(hs.texts()[0].includes('\nServer: ' + os.hostname() + '\n')); assert.equal(hs.texts()[0].length, 4000);
});

shell('matrix: when it is set up, e-mail is not used; when it is not, or only partly, e-mail is', async t => {
  const hs = await homeserver(t);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'edulabs-curl-')); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  // A stand-in curl that only writes down where it was sent (the e-mail path must not reach the network).
  fs.writeFileSync(path.join(dir, 'curl'), `#!/usr/bin/env bash\n{ cat; for a in "$@"; do [[ "$prev" == --config && "$a" != - ]] && cat "$a"; prev=$a; done; } >> "${dir}/seen"\n`, { mode: 0o755 });
  const mail = { BREVO_API_KEY: 'k-synthetic', ALERT_EMAIL_FROM: 'a@example.test', ALERT_EMAIL_TO: 'b@example.test', PATH: dir + path.delimiter + process.env.PATH };
  const seen = () => { const f = path.join(dir, 'seen'), s = fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : ''; fs.rmSync(f, { force: true }); return s; };
  let out = await run([ALERT, 's', 't'], { ...mail, ...hs.env }); assert.equal(out.status, 0, out.out);
  let s = seen(); assert.match(s, /_matrix\/client\/v3/); assert.doesNotMatch(s, /brevo/);
  out = await run([ALERT, 's', 't'], mail); assert.equal(out.status, 0, out.out);
  s = seen(); assert.match(s, /api\.brevo\.com/); assert.doesNotMatch(s, /_matrix/); assert.doesNotMatch(out.out, /partly/);
  for (const missing of ['MATRIX_HOMESERVER_URL', 'MATRIX_ROOM_ID', 'MATRIX_ACCESS_TOKEN']) {
    const env = { ...mail, ...hs.env, [missing]: '' };
    out = await run([ALERT, 's', 't'], env); assert.equal(out.status, 0, out.out); assert.match(out.out, /only partly set up/, missing);
    s = seen(); assert.match(s, /api\.brevo\.com/, missing); assert.doesNotMatch(s, /_matrix/); assert.ok(!out.out.includes(TOKEN));
  }
  assert.equal(hs.requests.length, 0);
});

shell('matrix: a refusal is reported without the token; bad settings send nothing', async t => {
  const hs = await homeserver(t); hs.status = 403;
  let out = await run([ALERT, 's', 't'], hs.env); assert.equal(out.status, 1); assert.match(out.out, /Matrix alert failed \(curl exit 22\)/); assert.ok(!out.out.includes(TOKEN));
  hs.requests.length = 0;
  for (const [name, value] of [['MATRIX_HOMESERVER_URL', 'http://matrix.example.test'], ['MATRIX_HOMESERVER_URL', 'http://127.0.0.1.example.test'], ['MATRIX_HOMESERVER_URL', 'https://x.test/"\nurl = "http://y.test'],
    ['MATRIX_ROOM_ID', '#alerts:matrix.example.test'], ['MATRIX_ACCESS_TOKEN', 'bad"token'], ['MATRIX_ACCESS_TOKEN', 'two words']]) {
    out = await run([ALERT, 's', 't'], { ...hs.env, [name]: value }); assert.equal(out.status, 1, name + ' ' + value); assert.match(out.out, /not sent/);
  }
  assert.equal(hs.requests.length, 0);
});

shell('monitor over matrix: worker down, a full disk and failing jobs each arrive once; nothing is repeated within an hour, even with a shorter repeat set', async t => {
  const hs = await homeserver(t), r = rig(t, { ...hs.env, EDULABS_WORKER_EXPECTED: 'true', ALERT_REPEAT_HOURS: '0' });
  r.drop('noworker'); r.put('wstate', 'exited'); r.put('disk', '97'); r.put('status', 'retention_failures=3\nstorage_failures=3\n');
  let out = await r.run(); assert.equal(out.status, 1, out.out); assert.equal(hs.requests.length, 1);
  for (const re of [/worker-down/, /disk usage is 97%/, /retention-failing/, /storage-failing/, /Server: edulabs-vps/, /Time: .* UTC/]) assert.match(hs.texts()[0], re);
  await r.run(); r.age(3000); await r.run(); assert.equal(hs.requests.length, 1, 'still quiet after 50 minutes');
  r.age(601); await r.run(); assert.equal(hs.requests.length, 2, 'told again after an hour, as the shortest repeat');
});

shell('monitor over matrix: a problem that comes and goes is at most one message an hour, its recovery included', async t => {
  const hs = await homeserver(t), r = rig(t, hs.env), down = () => r.put('apphealth', 'unhealthy'), up = () => r.drop('apphealth');
  down(); await r.run(); up(); await r.run(); down(); await r.run(); up(); await r.run();
  assert.equal(hs.requests.length, 1, 'flapping within the hour sends nothing more');
  r.age(3601); await r.run(); assert.equal(hs.requests.length, 2); assert.match(hs.texts()[1], /^EduLabs recovered: app-unhealthy\n/);
  down(); await r.run(); assert.equal(hs.requests.length, 2, 'back within an hour of the recovery message: held');
  r.age(3601); await r.run(); assert.equal(hs.requests.length, 3); assert.match(hs.texts()[2], /needs attention[\s\S]*app-unhealthy/);
});

shell('monitor over matrix: a new problem is told at once, without repeating one told a moment ago', async t => {
  const hs = await homeserver(t), r = rig(t, hs.env);
  r.put('apphealth', 'unhealthy'); await r.run(); r.put('disk', '90'); await r.run();
  assert.equal(hs.requests.length, 2); assert.match(hs.texts()[1], /- disk: /); assert.doesNotMatch(hs.texts()[1], /app-unhealthy/); assert.match(hs.texts()[1], /2 problem\(s\)/);
});

shell('monitor over matrix: a message the homeserver did not take is tried again, then not repeated', async t => {
  const hs = await homeserver(t), r = rig(t, hs.env); r.put('apphealth', 'unhealthy');
  hs.status = 500; await r.run(); await r.run(); assert.equal(hs.requests.length, 2);
  hs.status = 200; await r.run(); await r.run(); assert.equal(hs.requests.length, 3);
  // The recovery message too.
  r.drop('apphealth'); r.age(3601); hs.status = 500; await r.run(); hs.status = 200; await r.run(); await r.run(); assert.equal(hs.requests.length, 5);
});

shell('monitor over matrix: when the state cannot be written to disk, the copy in memory still keeps one problem to one message', async t => {
  const hs = await homeserver(t), dir = fs.mkdtempSync(path.join(os.tmpdir(), 'edulabs-run-')); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const blocked = path.join(dir, 'not-a-directory'); fs.writeFileSync(blocked, '');
  const r = rig(t, { ...hs.env, STATE_DIRECTORY: blocked, RUNTIME_DIRECTORY: dir }); r.put('disk', '99');
  const first = await r.run(); assert.match(first.out, /state could not be written/); await r.run(); await r.run(); assert.equal(hs.requests.length, 1);
});

test('matrix setup is documented, the env example holds names only and the unit keeps the memory copy', () => {
  const read = f => fs.readFileSync(path.join(ROOT, f), 'utf8');
  const doc = read('docs/ai/MATRIX-ALERTS.md'), example = read('infra/monitor.env.example');
  for (const name of ['MATRIX_HOMESERVER_URL', 'MATRIX_ROOM_ID', 'MATRIX_ACCESS_TOKEN']) { assert.ok(doc.includes(name), name); assert.match(example, new RegExp('^' + name + '=$', 'm')); }
  assert.doesNotMatch(doc + example, /syt_[A-Za-z0-9_]{10,}/, 'no token in the repository');
  assert.match(read('infra/edulabs-monitor.service'), /RuntimeDirectory=edulabs-monitor\nRuntimeDirectoryPreserve=yes/);
});
