// Track G2 (migration 20261223120000_support_push_email.sql; A7-06, A7-07, A7-12 to A7-15). No database, no network, no git: the shape of the migration and the contract, the registrations, and the
// settings in the env example. The behaviour against PostgreSQL is supabase/tests/support-push-email.sql and scripts/support-proof.cjs (the SQL runner); the limiter, the mailer and the
// provider reference are covered in password-reset.test.cjs and teacher-invitation.test.cjs, the deploy check in deploy-check.test.cjs.
const { test } = require('node:test'), assert = require('node:assert/strict'), fs = require('fs'), path = require('path');
const root = path.join(__dirname, '..'), read = f => fs.readFileSync(path.join(root, f), 'utf8');
const migration = read('supabase/migrations/20261223120000_support_push_email.sql'), code = migration.replace(/--.*$/gm, '');

test('migration: one transaction, no cascade, no grant to anon or the service role, closed notice function, lock_timeout set again', () => {
  assert.match(code, /^\s*begin;/); assert.match(code, /commit;\s*$/); assert.ok(!migration.includes('\r'), 'LF only');
  assert.doesNotMatch(code, /\bcascade\b/i); assert.doesNotMatch(code, /drop function/i, 'no function is dropped');
  assert.match(code, /revoke all on function private\.emit_support_staff_notice\(uuid,uuid,uuid,uuid\),private\.platform_support_operator\(uuid,boolean\),public\.platform_support_operator\(uuid,boolean\) from public,anon,authenticated,service_role;/);
  assert.match(code, /grant execute on function private\.platform_support_operator\(uuid,boolean\),public\.platform_support_operator\(uuid,boolean\) to authenticated;/);
  assert.doesNotMatch(code, /grant [^;]* to [^;]*\b(anon|public|service_role)\b/i);
  const alters = [...code.matchAll(/^alter function ([a-z_.]+\([^)]*\)) set lock_timeout = '3s';/gm)].map(m => m[1]).sort();
  assert.deepEqual(alters, ['private.emit_support_staff_notice(uuid,uuid,uuid,uuid)', 'private.notification_command(text,jsonb)', 'private.platform_record_invitation_delivery(uuid,text,text,text)', 'private.platform_support_operator(uuid,boolean)', 'private.support_command(text,uuid,integer,uuid,jsonb)']);
  // every function this migration creates or replaces that WRITES is in that list; the read-only two are not
  const made = [...code.matchAll(/create or replace function ([a-z_.]+)\(/g)].map(m => m[1]);
  assert.deepEqual([...new Set(made)].sort(), ['private.emit_support_staff_notice', 'private.notification_command', 'private.notification_link', 'private.notification_opens', 'private.platform_record_invitation_delivery', 'private.platform_support_operator', 'private.support_command', 'public.platform_support_operator']);
  assert.doesNotMatch(code, /^create function/m, 'a replaced function is create or replace, a new one too: nothing fails on a second look');
});
test('migration: the new type is in the three places that list the types, the audit table takes the operator actions, the push take-over cancels unsent deliveries only', () => {
  assert.equal((code.match(/'class_started','support_ticket'\)\);/g) || []).length, 2, 'both event_type checks');
  assert.match(code, /'support\.operator_add','support\.operator_remove'\)\);/); assert.match(code, /target_type in \('organization','invitation','user'\)/);
  assert.match(code, /set user_id=excluded\.user_id/); assert.match(code, /d\.subscription_id=sub\.id and d\.status in \('pending','leased'\)/);
  assert.doesNotMatch(code, /Subscription belongs to another account/);
  assert.match(code, /emit_notification\('support-staff:'\|\|p_message,'support_ticket'/); assert.match(code, /limit private\.notification_fanout_limit\(\)/);
  assert.doesNotMatch(code, /from public\.profiles p where private\.support_staff_for/, 'the assignee list no longer scans profiles');
  assert.match(code, /if t\.requester_id<>u then insert into private\.support_audit/);
  assert.match(code, /a\.created_at>clock_timestamp\(\)-interval '10 minutes'/);
});
test('contract and locales: support_ticket has an English label, both locale keys, and the nine-event list', () => {
  const contract = read('shared/contracts/communications.ts');
  assert.match(contract, /'class_started','support_ticket'\] as const;/); assert.match(contract, /support_ticket:'A student opened or answered a support ticket'/);
  assert.match(read('frontend/locales/en.ts'), /"notifications\.eventSupportTicket": "A student opened or answered a support ticket",/);
  assert.match(read('frontend/locales/ar.ts'), /"notifications\.eventSupportTicket": "[؀-ۿ ،ّ]+",/);
});
test('registrations: the suite, the proof race, the migration registry and .gitattributes', () => {
  const runner = read('scripts/exam-sql-local.cjs');
  // track 12 appends its own suite and race after these (the order of these three is what is pinned)
  assert.match(runner, /'worker-retention','support-push-email',(?:'single-fixes',)?(?:'demo-polish',)?'live-class'\];/); assert.match(runner, /'worker-retention-concurrency','support-proof'(,'single-fixes-proof')?\];/);
  assert.ok(fs.existsSync(path.join(root, 'supabase/tests/support-push-email.sql')) && fs.existsSync(path.join(root, 'scripts/support-proof.cjs')));
  const lines = read('scripts/migrations.sha256').split('\n').filter(l => l.endsWith('  20261223120000_support_push_email.sql'));
  assert.equal(lines.length, 1, 'exactly one registry line');
  assert.match(read('.gitattributes'), /^supabase\/migrations\/20261223120000_support_push_email\.sql -text$/m);
});
test('A7-06: the web env example sets the Cloudflare header, push stays off, and the deploy runs the check', () => {
  const web = read('infra/web.env.example'); assert.match(web, /^PASSWORD_RESET_CLIENT_IP_HEADER=cf-connecting-ip$/m); assert.doesNotMatch(web, /^PASSWORD_RESET_CLIENT_IP_HEADER=x-forwarded-for/m);
  assert.match(read('infra/deploy.sh'), /deploy_check_all "\$env_file"/);
  for (const f of ['infra/worker.env.example', 'infra/web.env.example', 'compose.yaml']) assert.doesNotMatch(read(f), /^\s*NOTIFICATION_WORKER_PUSH=true/m, f + ': push stays off');
  assert.match(read('infra/worker.env.example'), /^NOTIFICATION_WORKER_PUSH=false$/m);
});
test('limiter: refusals give back what they took, and a daily cap of 10 per address exists', () => {
  const limiter = read('server/services/password-reset-limiter.ts'), service = read('server/services/password-reset.ts');
  assert.match(limiter, /emailDay: \{ limit: 10, windowMs: 24 \* 60 \* 60 \* 1000 \}/); assert.match(limiter, /release\?\(scope: string, key: string\): void/);
  assert.match(service, /deps\.limiter\.release\?\.\(t\.scope, t\.key\)/); assert.match(service, /status !== 408 && status !== 429/);
});
