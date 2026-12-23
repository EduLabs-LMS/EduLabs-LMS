// Track G1 (audit A7-03, A7-04, A7-05, A7-08, A7-09, A7-16): the notification worker's loop, the push-provider refusal, the retention and Storage jobs, the container
// watchdog, and the host monitor with its alert sender. No network, no Docker, no database: every outside thing is a stand-in. The shell tests run only where bash exists.
const { test } = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), os = require('node:os'), path = require('node:path'), vm = require('node:vm');
const { spawnSync } = require('node:child_process');
const worker = require('./notification-dispatch.cjs');
const { dispatch, tick, freshState } = worker;

const claimItems = n => Array.from({ length: n }, (_, i) => ({ id: 'd' + i, lease: 'l' + i, endpoint: 'https://push.example/' + i, p256dh: 'p', auth: 'a' }));
// A client that records every call; `claims` is what each claim answers, in order.
function fakeClient({ claims = [[]], sweeps = [{ ok: true, more: false }], tasks = {}, finish } = {}) {
  const calls = []; let c = 0, s = 0;
  return {
    calls,
    rpc: async (name, args) => {
      calls.push([name, args.p_action || args.p_task, args.p_data || null]);
      if (name === 'worker_task') { const v = tasks[args.p_task]; return { data: typeof v === 'function' ? v(args.p_data) : v ?? null, error: null }; }
      if (args.p_action === 'claim') return { data: claims[Math.min(c++, claims.length - 1)], error: null };
      if (args.p_action === 'sweep') return { data: sweeps[Math.min(s++, sweeps.length - 1)], error: null };
      if (args.p_action === 'check') return { data: { valid: true }, error: null };
      if (args.p_action === 'finish') return finish ? finish(args.p_data) : { data: {}, error: null };
      if (args.p_action === 'release') return { data: { ok: true, released: args.p_data.items.length }, error: null };
      return { data: {}, error: null };
    },
    storage: { from: bucket => ({ remove: async paths => { calls.push(['storage.remove', bucket, paths.length]); return tasks.removeFails ? { data: null, error: { message: 'x' } } : { data: paths.map(name => ({ name })), error: null }; } }) },
  };
}

// ---- A7-04: batches of 200, 20 sends at once, and at once again while the claim was full ----
test('a claim asks for 200, sends 20 at a time, and says when it was full', async () => {
  let live = 0, peak = 0;
  const webpush = { sendNotification: async () => { live++; peak = Math.max(peak, live); await new Promise(r => setTimeout(r, 2)); live--; return { statusCode: 201 }; } };
  const client = fakeClient({ claims: [claimItems(200)] });
  const r = await dispatch(client, webpush, false, { limit: 200, again: true });
  assert.deepEqual(r, { providerAccepted: 200, notAccepted: 0, full: true });
  assert.ok(peak > 5 && peak <= worker.sendParallel, 'parallel sends, never more than 20: ' + peak);
  assert.equal(worker.batchSize, 200); assert.equal(worker.sendParallel, 20);
  assert.deepEqual(client.calls[0], ['notification_worker', 'claim', { limit: 200, again: true }]);
  assert.equal(client.calls.filter(c => c[1] === 'finish').length, 200);
  // A claim that is not full carries no "full"; the first claim of a pass (no again) does not skip the housekeeping.
  const small = fakeClient({ claims: [claimItems(3)] });
  assert.deepEqual(await dispatch(small, { sendNotification: async () => ({ statusCode: 201 }) }), { providerAccepted: 3, notAccepted: 0 });
  assert.deepEqual(small.calls[0][2], { limit: 200 });
});

test('the loop goes on at once while the claim is full, and waits only when it is not', async () => {
  const client = fakeClient({ claims: [claimItems(200), claimItems(200), claimItems(7)] });
  const state = freshState({}); state.push = true; state.nextRetention = state.nextStorage = state.nextStats = Infinity;
  const webpush = { sendNotification: async () => ({ statusCode: 201 }) };
  const first = await tick(state, { client, webpush, log() {} }); assert.equal(first.again, true); assert.equal(first.out.providerAccepted, 200);
  const second = await tick(state, { client, webpush, log() {} }); assert.equal(second.again, true);
  const third = await tick(state, { client, webpush, log() {} }); assert.equal(third.again, false); assert.equal(third.out.providerAccepted, 7);
  // Every pass sweeps first (reminders, the fan-out drain, release, closing, leases); the claims after it skip that housekeeping.
  assert.deepEqual(client.calls.filter(c => c[1] === 'sweep' || c[1] === 'claim').slice(0, 2).map(c => c[1]), ['sweep', 'claim']);
  assert.equal(client.calls.find(c => c[1] === 'claim')[2].again, true);
});

test('while a fan-out job is still being drained the in-app loop sweeps again at once (it never waits 30 s between chunks)', async () => {
  const client = fakeClient({ sweeps: [{ ok: true, more: true }, { ok: true, more: false }] });
  const state = freshState({}); state.nextRetention = state.nextStorage = state.nextStats = Infinity;
  assert.equal((await tick(state, { client, log() {} })).again, true);
  assert.equal((await tick(state, { client, log() {} })).again, false);
  assert.deepEqual(client.calls.map(c => c[1]), ['sweep', 'sweep']);
  assert.deepEqual(await dispatch(fakeClient({ sweeps: [{ ok: true, more: true }] }), null, true), { swept: true, more: true });
});

// ---- A7-08: 401 and 403 stop the sending, nothing is written as failed, the unsent jobs go back, a person can see it ----
for (const refused of [401, 403]) {
  test(`a ${refused} from the push provider stops the sending and hands the unsent jobs back`, async () => {
    const sent = [];
    const webpush = { sendNotification: async sub => { sent.push(sub.endpoint); if (sub.endpoint.endsWith('/2')) throw { statusCode: refused }; return { statusCode: 201 }; } };
    const client = fakeClient({ claims: [claimItems(60)] });
    const r = await dispatch(client, webpush, false, { limit: 200, again: true, releaseSeconds: 600 });
    assert.equal(r.halted, refused);
    const finished = client.calls.filter(c => c[1] === 'finish').map(c => c[2]);
    assert.ok(!finished.some(f => f.status === refused), 'the refusal is never written as a failed delivery');
    const release = client.calls.filter(c => c[1] === 'release');
    assert.ok(release.length >= 1); assert.equal(release[0][2].seconds, 600);
    const back = release.flatMap(c => c[2].items.map(i => i.id));
    assert.ok(back.includes('d2'), 'the job that was refused goes back');
    // Every job is either finished or given back; none is left leased and forgotten.
    assert.equal(new Set([...finished.map(f => f.id), ...back]).size, 60);
    assert.ok(sent.length < 60, 'it stopped sending: ' + sent.length);
    assert.equal(r.released, back.length);
  });
}
test('after a refusal the loop pauses push (sweeping goes on), tells the log, and tries again after the pause', async () => {
  let now = 1_000_000; const logs = [];
  const webpush = { sendNotification: async () => { throw { statusCode: 403 }; } };
  const client = fakeClient({ claims: [claimItems(5), []] });
  const state = freshState({ WORKER_PUSH_HALT_MINUTES: '10' }); state.push = true; state.nextRetention = state.nextStorage = state.nextStats = Infinity;
  const deps = { client, webpush, now: () => now, log: l => logs.push(l) };
  const first = await tick(state, deps);
  assert.equal(first.out.halted, 403); assert.equal(first.again, false); assert.equal(state.haltedUntil, now + 600000);
  assert.equal(logs[0].event, 'push-halted'); assert.equal(logs[0].status, 403);
  const claimsBefore = client.calls.filter(c => c[1] === 'claim').length;
  now += 60000; const paused = await tick(state, deps);
  assert.equal(paused.out.pushPaused, true); assert.equal(client.calls.filter(c => c[1] === 'claim').length, claimsBefore, 'no claim while paused');
  assert.ok(client.calls.some(c => c[1] === 'sweep'), 'the in-app work goes on while push is paused');
  const lines = worker.statusLines(state, now); assert.match(lines, /^push_halted=1$/m); assert.match(lines, /^push_halt_status=403$/m);
  now += 600000; const resumed = await tick(state, deps);
  assert.equal(resumed.out.providerAccepted, 0); assert.equal(logs.at(-1).event, 'push-resumed');
});
test('other provider answers keep their old meaning: 410 and 404 end a subscription, 5xx and 429 retry later', async () => {
  const statuses = [410, 404, 503, 429, 201];
  const client = fakeClient({ claims: [claimItems(5)] });
  let i = 0; const r = await dispatch(client, { sendNotification: async () => { const s = statuses[i++]; if (s >= 400) throw { statusCode: s }; return { statusCode: s }; } });
  assert.deepEqual(r, { providerAccepted: 1, notAccepted: 4 });
  assert.deepEqual(client.calls.filter(c => c[1] === 'finish').map(c => c[2].status).sort(), [201, 404, 410, 429, 503]);
  assert.ok(!client.calls.some(c => c[1] === 'release'));
});

// ---- A7-09 and A7-16: the weekly retention and the daily Storage list, from the loop ----
test('retention is asked for from the loop, again at once while a pass is open, and never when switched off', async () => {
  let now = 1_000_000; const logs = []; let calls = 0;
  const tasks = { retention: () => (++calls === 1 ? { ran: true, finished: false, deleted: { notices: 1000 }, passTotal: { notices: 1000 } } : calls === 2 ? { ran: true, finished: true, deleted: { notices: 5 }, passTotal: { notices: 1005 } } : { ran: false, reason: 'not_due' }) };
  const client = fakeClient({ tasks }); const state = freshState({}); state.nextStorage = state.nextStats = Infinity; state.nextRetention = now;
  const deps = { client, now: () => now, log: l => logs.push(l) };
  const a = await tick(state, deps); assert.equal(a.again, true, 'an open pass goes on at once'); assert.equal(logs[0].task, 'retention'); assert.equal(logs[0].deleted.notices, 1000);
  now += 1500; const b = await tick(state, deps); assert.equal(b.again, false); assert.equal(logs[1].finished, true); assert.ok(state.nextRetention >= now + 3600000);
  now += 3600001; await tick(state, deps); assert.equal(calls, 3);
  const off = freshState({ WORKER_RETENTION: 'off' }); off.nextRetention = 0; off.nextStorage = off.nextStats = Infinity; const c2 = fakeClient({ tasks });
  await tick(off, { client: c2, log() {} }); assert.ok(!c2.calls.some(c => c[0] === 'worker_task'));
});
test('a failing retention call is logged and counted, never stops the loop', async () => {
  const client = fakeClient(); const orig = client.rpc; client.rpc = async (n, a) => (n === 'worker_task' ? { data: null, error: { code: 'XX000' } } : orig(n, a));
  const state = freshState({}); state.nextRetention = 0; state.nextStorage = state.nextStats = Infinity; const logs = [];
  const r = await tick(state, { client, log: l => logs.push(l) });
  assert.equal(r.out.swept, true); assert.equal(state.retentionFailures, 1); assert.equal(logs[0].task, 'retention'); assert.match(logs[0].error, /failed/);
});
test('the Storage list: report mode removes nothing; apply mode removes by bucket in chunks of 100; orphans are never removed', async () => {
  const media = Array.from({ length: 230 }, (_, i) => ({ bucket: 'lms-course-media', path: 'm/' + i }));
  const listing = { ran: true, mode: 'x', counts: { media: 230, homework: 2, exams: 1 }, orphans: { 'lms-homework': 7 }, remove: { media, homework: ['h/1', 'h/2'], exams: ['e/1'] } };
  const report = fakeClient({ tasks: { storage: { ...listing, mode: 'report', remove: undefined } } });
  const a = await worker.storageTask(report, 'report'); assert.equal(a.mode, 'report'); assert.equal(a.orphans['lms-homework'], 7);
  assert.ok(!report.calls.some(c => c[0] === 'storage.remove'));
  assert.deepEqual(report.calls[0][2], { mode: 'report' });
  const apply = fakeClient({ tasks: { storage: { ...listing, mode: 'apply' } } });
  const b = await worker.storageTask(apply, 'apply');
  assert.deepEqual(apply.calls.filter(c => c[0] === 'storage.remove').map(c => c.slice(1)), [['lms-course-media', 100], ['lms-course-media', 100], ['lms-course-media', 30], ['lms-homework', 2], ['lms-exams', 1]]);
  assert.equal(b.removed, 233); assert.equal(b.failed, 0);
  const failing = fakeClient({ tasks: { storage: { ...listing, mode: 'apply' }, removeFails: true } });
  const c = await worker.storageTask(failing, 'apply'); assert.equal(c.removed, 0); assert.equal(c.failed, 233);
  assert.deepEqual((await worker.storageTask(fakeClient({ tasks: { storage: { ran: false, reason: 'not_due' } } }), 'apply')), { task: 'storage', ran: false, reason: 'not_due' });
  const src = fs.readFileSync(path.join(__dirname, 'notification-dispatch.cjs'), 'utf8');
  assert.doesNotMatch(src, /orphans[^;\n]{0,40}remove|remove[^;\n]{0,40}orphans/, 'orphans have no path to the remove call');
});
test('storage mode defaults to report and only off, report and apply are accepted', () => {
  assert.equal(freshState({}).storageMode, 'report'); assert.equal(freshState({ WORKER_STORAGE_MODE: 'APPLY' }).storageMode, 'apply');
  assert.equal(freshState({ WORKER_STORAGE_MODE: 'delete everything' }).storageMode, 'report'); assert.equal(freshState({ WORKER_STORAGE_MODE: 'off' }).storageMode, 'off');
  assert.equal(freshState({ WORKER_PUSH_HALT_MINUTES: '500' }).haltMs, 15 * 60000);
});

// ---- A7-05: the status file the monitor reads ----
test('the status file is plain name=value lines with the counts the monitor shows', () => {
  const state = freshState({}); state.stats = { deliveries: { pending: 5, failed: 3, leased: 1, pendingOlderThanHour: 4 }, fanout: { pending: 2, oldestPendingSeconds: 40 }, retention: { lastFinishedAt: '2026-12-01T00:00:00Z' }, storage: { lastFinishedAt: null } };
  state.storageResult = { orphans: { 'lms-homework': 2, 'lms-exams': 3 } }; state.statsAt = 5000; state.failures = 2;
  const text = worker.statusLines(state, 10000);
  for (const line of ['updated_at=10', 'mode=in-app', 'push_halted=0', 'consecutive_failures=2', 'deliveries_pending=5', 'deliveries_failed=3', 'deliveries_pending_old=4', 'fanout_pending=2', 'fanout_oldest_seconds=40', 'retention=on', 'retention_last_finished=2026-12-01T00:00:00Z', 'storage_mode=report', 'storage_last_finished=never', 'storage_orphans=5']) assert.ok(text.split('\n').includes(line), line);
  assert.doesNotMatch(text, /key|secret|token|endpoint/i);
});
test('every call of the worker stays bounded and the worker image needs only the files its Dockerfile copies', () => {
  assert.equal(worker.callLimitMs, 15000);
  const src = fs.readFileSync(path.join(__dirname, 'notification-dispatch.cjs'), 'utf8');
  assert.match(src, /boundedFetch\(\)/); assert.match(src, /AbortSignal\.timeout/);
  const requires = [...src.matchAll(/require\(['"]([^'"]+)['"]\)/g)].map(m => m[1]);
  assert.deepEqual(requires.filter(r => r.startsWith('.')), [], 'no other repository file is required (the image copies only this one)');
  const docker = fs.readFileSync(path.join(__dirname, '..', 'Dockerfile'), 'utf8');
  assert.match(docker, /COPY scripts\/notification-dispatch\.cjs/); assert.match(docker, /COPY infra\/worker\.cjs infra\/worker-health\.cjs infra\/buffer-compat\.cjs/);
});

// ---- A7-05: the container watches itself and Docker restarts it ----
test('the container wrapper ends with a failure code when the loop has not finished a pass for five minutes', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'infra', 'worker.cjs'), 'utf8');
  const events = {}, timers = [], kills = []; let clock = 1_000_000, intervalFn, exited = null;
  const child = { stdout: { on: (e, f) => { events['stdout'] = f; } }, stderr: { on() {} }, on: (e, f) => { events[e] = f; }, kill: s => kills.push(s) };
  const sandbox = {
    process: { env: { NOTIFICATION_WORKER_ENABLED: 'true', SUPABASE_SERVICE_ROLE_KEY_FILE: '/k' }, execPath: 'node', exitCode: undefined, on() {}, stdout: { write() {} }, stderr: { write() {} }, exit: c => { exited = c; } },
    require: n => (n === 'fs' ? { readFileSync: () => 'service-key-not-real-0123456789abcdef', writeFileSync() {} } : { spawn: () => child }),
    Date: { now: () => clock }, console: { error() {} }, JSON, Math, Number, Error, String,
    setInterval: f => { intervalFn = f; return 1; }, clearInterval() {}, setTimeout: (f, ms) => { timers.push([f, ms]); return { unref() {} }; },
  };
  vm.runInNewContext(src, sandbox);
  clock += 120000; intervalFn(); assert.equal(kills.length, 0, 'two minutes is still fine');
  events['stdout'](Buffer.from(JSON.stringify({ swept: true }) + '\n')); clock += 200000; intervalFn(); assert.equal(kills.length, 0, 'a finished pass resets the clock');
  clock += 150000; intervalFn(); assert.deepEqual(kills, ['SIGTERM']); assert.equal(sandbox.process.exitCode, 1);
  events['exit'](0); assert.equal(sandbox.process.exitCode, 1, 'a clean exit of the stuck child is still reported as a failure');
  timers.at(-1)[0](); assert.equal(exited, 1); assert.deepEqual(kills, ['SIGTERM', 'SIGKILL']);
  assert.match(fs.readFileSync(path.join(__dirname, '..', 'compose.yaml'), 'utf8'), /notification-worker:[\s\S]*?restart: unless-stopped|x-safety|&safety/);
});

// ---- A7-05: the host monitor and the alert sender (bash only) ----
const haveBash = spawnSync('bash', ['-c', 'echo ok']).stdout?.toString().trim() === 'ok';
const shell = haveBash ? test : (name, fn) => test(name, { skip: 'bash is not available here' }, fn);
function rig(extra = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'edulabs-monitor-')), bin = path.join(dir, 'bin'), fake = path.join(dir, 'fake'), root = path.join(dir, 'root'), state = path.join(dir, 'state');
  for (const d of [bin, fake, root]) fs.mkdirSync(d);
  fs.writeFileSync(path.join(bin, 'docker'), `#!/usr/bin/env bash
F="${fake}"; echo "docker $*" >> "$F/calls"
rd(){ [[ -f "$F/$1" ]] && cat "$F/$1" || echo "$2"; }
case "$*" in
 *"ps -q app"*) echo appid;;
 *"ps -q notification-worker"*) [[ -f "$F/noworker" ]] || echo workerid;;
 *"inspect"*"appid"*) rd apphealth healthy;;
 *"inspect"*".State.StartedAt"*) rd startedat 2020-01-01T00:00:00Z;;
 *"inspect"*".State.Status"*) rd wstate running;;
 *"inspect"*"if .State.Health"*) rd whealth healthy;;
 *"exec workerid cat /tmp/worker-heartbeat"*) rd heartbeat "";;
 *"exec workerid cat /tmp/worker-status.txt"*) rd status "";;
 *) ;;
esac
exit 0
`, { mode: 0o755 });
  fs.writeFileSync(path.join(bin, 'curl'), `#!/usr/bin/env bash
F="${fake}"; n=$(ls "$F"/curl-* 2>/dev/null | wc -l); n=$((n+1)); { echo "ARGS $*"; echo "CONFIG"; cat; } > "$F/curl-$n"
for a in "$@"; do [[ "$prev" == --data-binary ]] && { echo "BODY"; cat "\${a#@}"; } >> "$F/curl-$n"; prev=$a; done
[[ -f "$F/curlfail" ]] && exit 22
exit 0
`, { mode: 0o755 });
  const env = { PATH: bin + path.delimiter + process.env.PATH, EDULABS_ROOT: root, EDULABS_DEPLOY_ENV: '/dev/null', STATE_DIRECTORY: state, HOME: dir, LANG: 'C', ...extra };
  const run = () => spawnSync('bash', [path.join(__dirname, '..', 'infra', 'monitor.sh')], { env, encoding: 'utf8', cwd: root });
  const put = (name, text) => fs.writeFileSync(path.join(fake, name), text);
  const curls = () => fs.readdirSync(fake).filter(n => n.startsWith('curl-')).sort().map(n => fs.readFileSync(path.join(fake, n), 'utf8'));
  const calls = () => (fs.existsSync(path.join(fake, 'calls')) ? fs.readFileSync(path.join(fake, 'calls'), 'utf8') : '');
  const age = seconds => { const f = path.join(state, 'alerts'); fs.writeFileSync(f, fs.readFileSync(f, 'utf8').replace(/\t(\d+)\t/g, (_, t) => `\t${Number(t) - seconds}\t`)); };
  return { run, put, curls, calls, age, dir, fake, state, env };
}
const healthyStatus = (more = '') => ['updated_at=' + Math.floor(Date.now() / 1000), 'mode=in-app', 'push_halted=0', 'push_halt_status=0', 'push_halt_until=0', 'consecutive_failures=0', 'deliveries_pending=0', 'deliveries_failed=3', 'deliveries_pending_old=4',
  'fanout_pending=0', 'fanout_oldest_seconds=0', 'retention=on', 'retention_last_finished=2026-12-10T00:00:00Z', 'retention_failures=0', 'storage_mode=report', 'storage_last_finished=never', 'storage_failures=0', 'storage_orphans=2', more].join('\n') + '\n';

shell('monitor: no worker installed and not expected is fine; nothing is restarted or sent', () => {
  const r = rig(); r.put('noworker', ''); const out = r.run();
  assert.equal(out.status, 0, out.stdout + out.stderr); assert.match(out.stdout, /worker: not installed/); assert.match(out.stdout, /checks passed/); assert.equal(r.curls().length, 0);
});
shell('monitor: a healthy worker is summarised with its failed and old pending counts', () => {
  const r = rig({ EDULABS_WORKER_EXPECTED: 'true' }); r.put('heartbeat', String(Date.now() - 20000)); r.put('status', healthyStatus());
  const out = r.run(); assert.equal(out.status, 0, out.stdout + out.stderr);
  assert.match(out.stdout, /worker: running, healthy, heartbeat \d+s ago/); assert.match(out.stdout, /failed 3/); assert.match(out.stdout, /older than 1 h: 4/); assert.match(out.stdout, /storage orphans 2/);
  assert.doesNotMatch(r.calls(), /docker (restart|start)/);
});
shell('monitor: an expected worker that is missing, unhealthy or silent is a problem; an unhealthy or silent one is restarted', () => {
  let r = rig({ EDULABS_WORKER_EXPECTED: 'true' }); r.put('noworker', '');
  let out = r.run(); assert.equal(out.status, 1); assert.match(out.stdout, /PROBLEM worker-absent/);
  r = rig({ EDULABS_WORKER_EXPECTED: 'true' }); r.put('whealth', 'unhealthy'); r.put('heartbeat', String(Date.now() - 20000)); r.put('status', healthyStatus());
  out = r.run(); assert.equal(out.status, 1); assert.match(out.stdout, /PROBLEM worker-unhealthy/); assert.match(r.calls(), /docker restart --time 30 workerid/);
  r = rig({ EDULABS_WORKER_EXPECTED: 'true' }); r.put('heartbeat', String(Date.now() - 900000)); r.put('status', healthyStatus());
  out = r.run(); assert.equal(out.status, 1); assert.match(out.stdout, /PROBLEM worker-stalled/); assert.match(r.calls(), /docker restart --time 30 workerid/);
  r = rig({ EDULABS_WORKER_EXPECTED: 'true' }); r.put('wstate', 'exited'); r.put('heartbeat', String(Date.now() - 20000));
  out = r.run(); assert.equal(out.status, 1); assert.match(out.stdout, /PROBLEM worker-down/); assert.match(r.calls(), /docker start workerid/);
});
shell('monitor: a worker that started a minute ago and has no heartbeat yet is not called stalled', () => {
  const r = rig({ EDULABS_WORKER_EXPECTED: 'true' }); r.put('startedat', new Date(Date.now() - 60000).toISOString()); const out = r.run();
  assert.equal(out.status, 0, out.stdout); assert.doesNotMatch(r.calls(), /docker restart/);
});
shell('monitor: a refused push key, a failing loop, a stuck fan-out and a backlog are problems', () => {
  const r = rig({ EDULABS_WORKER_EXPECTED: 'true' }); r.put('heartbeat', String(Date.now() - 20000));
  r.put('status', healthyStatus('x=1').replace('push_halted=0', 'push_halted=1').replace('push_halt_status=0', 'push_halt_status=403').replace('consecutive_failures=0', 'consecutive_failures=6').replace('deliveries_pending_old=4', 'deliveries_pending_old=99').replace('fanout_oldest_seconds=0', 'fanout_oldest_seconds=2000'));
  const out = r.run(); assert.equal(out.status, 1);
  for (const key of ['push-halted', 'worker-failing', 'deliveries-backlog', 'fanout-stuck']) assert.match(out.stdout, new RegExp('PROBLEM ' + key));
  assert.match(out.stdout, /HTTP 403/);
});
shell('monitor: with no alert channel set it says so, and does not send', () => {
  const r = rig(); r.put('apphealth', 'unhealthy'); const out = r.run();
  assert.equal(out.status, 1); assert.match(out.stdout, /PROBLEM app-unhealthy/); assert.match(out.stdout, /alerts not configured/); assert.equal(r.curls().length, 0);
});
shell('monitor: a webhook alert is sent once, repeated only after the wait, and a recovery is told', () => {
  const r = rig({ ALERT_WEBHOOK_URL: 'https://hooks.example.test/secret-path-123', ALERT_REPEAT_HOURS: '6' }); r.put('noworker', ''); r.put('apphealth', 'unhealthy');
  assert.equal(r.run().status, 1); assert.equal(r.curls().length, 1);
  const first = r.curls()[0];
  assert.match(first, /url = "https:\/\/hooks\.example\.test\/secret-path-123"/, 'the address goes in the configuration on stdin'); assert.doesNotMatch(first.split('CONFIG')[0], /secret-path-123/, 'never on the command line');
  assert.match(first, /"source":"edulabs-monitor"/); assert.match(first, /app-unhealthy/);
  assert.equal(r.run().status, 1); assert.equal(r.curls().length, 1, 'the same problem is not told again within the wait');
  r.put('apphealth', 'healthy'); assert.equal(r.run().status, 0); assert.equal(r.curls().length, 1, 'no second message about one problem within the hour');
  r.age(3601); const fixed = r.run(); assert.equal(fixed.status, 0); assert.equal(r.curls().length, 2); assert.match(r.curls()[1], /recovered: app-unhealthy/);
  assert.equal(r.run().status, 0); assert.equal(r.curls().length, 2, 'the recovery is told once');
  assert.doesNotMatch(fixed.stdout + fixed.stderr, /secret-path-123/, 'the address is never printed');
});
shell('monitor: an alert that could not be delivered is tried again at the next run', () => {
  const r = rig({ ALERT_WEBHOOK_URL: 'https://hooks.example.test/x' }); r.put('noworker', ''); r.put('apphealth', 'unhealthy'); r.put('curlfail', '');
  const first = r.run(); assert.equal(first.status, 1); assert.match(first.stdout, /alert webhook failed/); assert.equal(r.curls().length, 1);
  assert.equal(r.run().status, 1); assert.equal(r.curls().length, 2, 'tried again');
  fs.unlinkSync(path.join(r.fake, 'curlfail')); r.run(); assert.equal(r.curls().length, 3); r.run(); assert.equal(r.curls().length, 3, 'delivered once, then quiet');
});
shell('alert sender: e-mail goes through Brevo with the key kept off the command line; quotes in text are escaped; bad values are refused', () => {
  const r = rig({ BREVO_API_KEY: 'xkeysib-synthetic-key-0001', ALERT_EMAIL_FROM: 'alerts@example.test', ALERT_EMAIL_TO: 'a@example.test, b@example.test' }); r.put('apphealth', 'unhealthy');
  assert.equal(r.run().status, 1); const sent = r.curls()[0]; const [head, rest] = sent.split('CONFIG');
  assert.match(head, /api\.brevo\.com|--config -/); assert.doesNotMatch(head, /xkeysib/); assert.match(rest, /header = "api-key: xkeysib-synthetic-key-0001"/); assert.match(rest, /url = "https:\/\/api\.brevo\.com\/v3\/smtp\/email"/);
  const body = JSON.parse(rest.split('BODY\n')[1]); assert.equal(body.sender.email, 'alerts@example.test'); assert.deepEqual(body.to, [{ email: 'a@example.test' }, { email: 'b@example.test' }]); assert.match(body.textContent, /app-unhealthy/);
  const alert = path.join(__dirname, '..', 'infra', 'alert.sh');
  const direct = spawnSync('bash', [alert, 'Subject "quoted"', 'line one\nline "two"\\ end'], { env: { ...r.env, PATH: path.join(r.dir, 'bin') + path.delimiter + process.env.PATH, BREVO_API_KEY: 'k-1', ALERT_EMAIL_FROM: 'a@example.test', ALERT_EMAIL_TO: 'b@example.test' }, encoding: 'utf8' });
  assert.equal(direct.status, 0, direct.stdout + direct.stderr); const parsed = JSON.parse(r.curls().at(-1).split('BODY\n')[1]); assert.equal(parsed.subject, 'Subject "quoted"'); assert.equal(parsed.textContent, 'line one\nline "two"\\ end');
  const bad = spawnSync('bash', [alert, 's', 't'], { env: { PATH: path.join(r.dir, 'bin') + path.delimiter + process.env.PATH, BREVO_API_KEY: 'k"1', ALERT_EMAIL_FROM: 'a@example.test', ALERT_EMAIL_TO: 'b@example.test' }, encoding: 'utf8' });
  assert.equal(bad.status, 1); assert.match(bad.stdout, /not sent/); const none = spawnSync('bash', [alert, 's', 't'], { env: { PATH: process.env.PATH }, encoding: 'utf8' }); assert.equal(none.status, 2); assert.match(none.stdout, /alerts not configured/);
  const http = spawnSync('bash', [alert, 's', 't'], { env: { PATH: process.env.PATH, ALERT_WEBHOOK_URL: 'http://plain.example.test/x' }, encoding: 'utf8' }); assert.equal(http.status, 1); assert.match(http.stdout, /https URL/);
});

shell('alert sender: alert_json gives the same exact text for quotes, a backslash, a tab, a newline and & (no awk or bash version may change it)', () => {
  const alert = path.join(__dirname, '..', 'infra', 'alert.sh');
  const lib = fs.readFileSync(alert, 'utf8'); const fn = lib.slice(lib.indexOf('alert_json(){'), lib.indexOf('alert_clean(){'));
  const run = text => spawnSync('bash', ['-c', fn + '\nalert_json "$1"', '_', text], { encoding: 'utf8' }).stdout;
  assert.equal(run('a "b" \\ c\td\ne & f \\& g'), '"a \\"b\\" \\\\ c\\td\\ne & f \\\\& g"');
  assert.equal(run(''), '""'); assert.equal(run('end\n'), '"end"', 'one trailing newline is dropped'); assert.equal(run('end\n\n'), '"end\\n"');
  assert.equal(run('c\u0001d\u001be'), '"cde"', 'control characters are removed');
});

// ---- what the worker image, the compose file and the units must keep ----
test('the monitor service reads its optional settings file and keeps its state; push stays off in every env example', () => {
  const unit = fs.readFileSync(path.join(__dirname, '..', 'infra', 'edulabs-monitor.service'), 'utf8');
  assert.match(unit, /EnvironmentFile=-\/etc\/edulabs\/monitor\.env/); assert.match(unit, /StateDirectory=edulabs-monitor/); assert.match(unit, /NoNewPrivileges=true/);
  const example = fs.readFileSync(path.join(__dirname, '..', 'infra', 'worker.env.example'), 'utf8');
  assert.match(example, /^NOTIFICATION_WORKER_PUSH=false$/m); assert.match(example, /^NOTIFICATION_WORKER_ENABLED=false$/m); assert.match(example, /^WORKER_STORAGE_MODE=report$/m);
  for (const f of fs.readdirSync(path.join(__dirname, '..', 'infra')).filter(n => /\.env\.example$/.test(n))) assert.doesNotMatch(fs.readFileSync(path.join(__dirname, '..', 'infra', f), 'utf8'), /NOTIFICATION_WORKER_PUSH=true/, f);
  const monitorEnv = fs.readFileSync(path.join(__dirname, '..', 'infra', 'monitor.env.example'), 'utf8');
  assert.doesNotMatch(monitorEnv, /^(BREVO_API_KEY|ALERT_WEBHOOK_URL|MATRIX_HOMESERVER_URL|MATRIX_ROOM_ID|MATRIX_ACCESS_TOKEN)=.+/m, 'names only, no values');
});

// ---- the migration's shape (the SQL suite proves the behaviour) ----
test('migration 20261222120000: closed to clients, events never deleted, lock_timeout re-applied, push untouched', () => {
  const sql = fs.readFileSync(path.join(__dirname, '..', 'supabase', 'migrations', '20261222120000_worker_retention.sql'), 'utf8'), code = sql.replace(/--.*$/gm, '');
  assert.match(code, /^\s*begin;/); assert.match(code, /commit;\s*$/);
  assert.doesNotMatch(code, /grant [^;]*to [^;]*\b(anon|authenticated|public)\b/i, 'no grant to a client role');
  assert.match(code, /grant execute on function private\.worker_task\(text,jsonb\),private\.worker_retention\(boolean\),private\.worker_storage\(text,boolean\),private\.worker_stats\(\),public\.worker_task\(text,jsonb\) to service_role;/);
  assert.doesNotMatch(code, /delete\s+from\s+private\.notification_events/i, 'events are the announced-once memory and are never deleted');
  assert.doesNotMatch(code, /NOTIFICATION_WORKER_PUSH/);
  for (const f of ['private.notification_command(text,jsonb,text,jsonb)', 'private.notification_worker(text,jsonb)', 'private.notification_events_close(integer)', 'private.worker_retention(boolean)', 'private.worker_storage(text,boolean)', 'private.worker_task(text,jsonb)']) {
    const sig = f.replace(/\(.*$/, ''); if (sig === 'private.notification_command') continue;
    assert.ok(code.includes('alter function ' + f + ' set lock_timeout'), f + ' keeps a 3 s lock_timeout');
  }
  assert.match(code, /alter function private\.notification_command\([^)]*\) set lock_timeout = '3s'/);
  assert.match(code, /storage\.objects/); assert.match(code, /p_mode not in \('report','apply'\)/);
});
