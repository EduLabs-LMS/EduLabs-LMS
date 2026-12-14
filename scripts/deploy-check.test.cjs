// Track G2 (A7-06): the deploy check. infra/deploy-check.sh fails the deploy when PASSWORD_RESET_CLIENT_IP_HEADER is not cf-connecting-ip in the web environment file, and when a published
// port of the rendered compose file is not on 127.0.0.1. A stand-in `docker` prints compose-style output; nothing real is started. The shell tests run only where bash exists.
const { test } = require('node:test'), assert = require('node:assert/strict'), fs = require('fs'), os = require('os'), path = require('path'), { spawnSync } = require('node:child_process');
const haveBash = spawnSync('bash', ['-c', 'echo ok']).stdout?.toString().trim() === 'ok';
const shell = haveBash ? test : (name, fn) => test(name, { skip: 'bash is not available here' }, fn);
const root = path.join(__dirname, '..');
const ports = (...hosts) => hosts.map(h => `      - mode: ingress\n${h === null ? '' : `        host_ip: ${h}\n`}        target: 443\n        published: "443"\n        protocol: tcp\n`).join('');
function rig({ header, rendered = 'services:\n  caddy:\n    ports:\n' + ports('127.0.0.1', '127.0.0.1') } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'edulabs-deploy-')), bin = path.join(dir, 'bin'); fs.mkdirSync(bin);
  const web = path.join(dir, 'web.env'), dep = path.join(dir, 'deployment.env');
  fs.writeFileSync(web, ['APP_ORIGIN=https://staging.example.test', header === undefined ? '' : 'PASSWORD_RESET_CLIENT_IP_HEADER=' + header].join('\n') + '\n');
  fs.writeFileSync(dep, `WEB_ENV_FILE=${web}\nHTTPS_BIND=127.0.0.1\n`);
  fs.writeFileSync(path.join(dir, 'rendered.yaml'), rendered);
  fs.writeFileSync(path.join(bin, 'docker'), `#!/usr/bin/env bash\nif [[ "$*" == *" config" ]]; then cat "${path.join(dir, 'rendered.yaml')}"; exit 0; fi\nexit 0\n`, { mode: 0o755 });
  const run = () => spawnSync('bash', [path.join(root, 'infra', 'deploy-check.sh'), dep], { env: { PATH: bin + path.delimiter + process.env.PATH, LANG: 'C' }, encoding: 'utf8' });
  return { run, web, dep, dir };
}
shell('deploy check: cf-connecting-ip and loopback ports pass', () => {
  const r = rig({ header: 'cf-connecting-ip' }).run(); assert.equal(r.status, 0, r.stdout + r.stderr); assert.match(r.stdout, /deploy check ok: PASSWORD_RESET/); assert.match(r.stdout, /every published port is bound to 127\.0\.0\.1/);
  assert.equal(rig({ header: ' "CF-Connecting-IP" ' }).run().status, 0, 'case and quotes are tolerated');
});
shell('deploy check: an empty, missing or wrong header fails the deploy (x-forwarded-for is the tunnel\'s own address)', () => {
  for (const header of ['', undefined, 'x-forwarded-for', 'x-real-ip']) {
    const r = rig({ header }).run(); assert.equal(r.status, 1, String(header)); assert.match(r.stdout, /deploy check FAILED: PASSWORD_RESET_CLIENT_IP_HEADER/);
  }
  const missing = rig({ header: 'cf-connecting-ip' }); fs.rmSync(missing.web); const r = missing.run(); assert.equal(r.status, 1); assert.match(r.stdout, /web environment file/);
});
shell('deploy check: a published port on every address, or no host address at all, fails; so does output it cannot read', () => {
  for (const rendered of ['services:\n  caddy:\n    ports:\n' + ports('127.0.0.1', '0.0.0.0'), 'services:\n  caddy:\n    ports:\n' + ports(null), 'services:\n  caddy:\n    ports:\n' + ports('51.0.2.1'), 'services:\n  caddy: {}\n']) {
    const r = rig({ header: 'cf-connecting-ip', rendered }).run(); assert.equal(r.status, 1, rendered); assert.match(r.stdout, /not bound to 127\.0\.0\.1/);
  }
});
shell('deploy.sh runs the check before it starts anything', () => {
  const text = fs.readFileSync(path.join(root, 'infra', 'deploy.sh'), 'utf8');
  assert.ok(text.indexOf('deploy_check_all') > 0 && text.indexOf('deploy_check_all') < text.indexOf('up -d'), 'the check comes before up');
  assert.match(fs.readFileSync(path.join(root, 'infra', 'web.env.example'), 'utf8'), /^PASSWORD_RESET_CLIENT_IP_HEADER=cf-connecting-ip$/m);
});
