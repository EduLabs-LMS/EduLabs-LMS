// Support helpers (post-V1 job 9; 20261231190000): the request contract, the service (Firebase look-up, then the database), the admin route's gates, the
// page and the notification settings' ticket switch. The same route against the real functions is scripts/support-helpers-sql.cjs; the rules are
// supabase/tests/support-helpers.sql; clicks and keyboard are in scripts/platform-admin-browser.cjs.
const { test } = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), vm = require('node:vm'), ts = require('typescript'), React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');
const localization = require('./localization-test-loader.cjs');
const read = f => fs.readFileSync(f, 'utf8');
function load(file, deps = {}) {
  const m = { exports: {} };
  vm.runInNewContext(ts.transpileModule(read(file), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true } }).outputText,
    { module: m, exports: m.exports, URL, Buffer, Response, require: n => n === 'server-only' ? {} : ['zod', 'react', 'react/jsx-runtime', 'node:crypto'].includes(n) ? require(n) : n in deps ? deps[n] : (() => { throw Error('Unexpected import ' + n); })() });
  return m.exports;
}
const plain = v => JSON.parse(JSON.stringify(v));
const uuid = n => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
const contract = load('shared/contracts/platform-support.ts');
const provisioning = load('server/services/platform-provisioning.ts', { '@/server/services/invitation-delivery': {}, '@/shared/invitation-link': {} });
const { platformSupportService } = load('server/services/platform-support.ts', { '@/server/integrations/firebase-admin': {}, '@/server/services/platform-provisioning': provisioning });

test('migration: one transaction, new read-only functions only, closed to anon and the service role', () => {
  const sql = read('supabase/migrations/20261231190000_support_helpers.sql'), code = sql.replace(/--.*$/gm, '');
  assert.match(code, /^\s*begin;/); assert.match(code, /commit;\s*$/); assert.ok(!sql.includes('\r'));
  assert.doesNotMatch(code, /\b(create or replace|drop|alter|insert|update|delete|create table)\b/i, 'nothing that exists is changed');
  assert.doesNotMatch(code, /grant [^;]* to [^;]*\b(anon|public|service_role)\b/i);
  assert.equal((code.match(/create function /g) || []).length, 6); assert.equal((code.match(/\bstable\b/g) || []).length, 6);
});

test('contract: add takes an email, remove takes a person, nothing else', () => {
  const ok = v => contract.supportHelperAction.safeParse(v);
  assert.equal(ok({ action: 'add', email: ' Helper@Example.Test ' }).data.email, 'helper@example.test');
  assert.equal(ok({ action: 'remove', userId: uuid(1) }).success, true);
  for (const bad of [{}, { action: 'add' }, { action: 'add', email: 'nope' }, { action: 'add', email: 'a@b' }, { action: 'add', userId: uuid(1) }, { action: 'add', email: 'a@b.test', userId: uuid(1) }, { action: 'add', email: 'a@b.test', role: 'admin' },
    { action: 'remove' }, { action: 'remove', userId: 'x' }, { action: 'remove', email: 'a@b.test' }, { action: 'list' }]) assert.equal(ok(bad).success, false, JSON.stringify(bad));
});

const account = (over = {}) => ({ uid: 'firebase-1', email: 'helper@example.test', emailVerified: true, disabled: false, ...over });
function service({ rpc = {}, directory = {} } = {}) {
  const calls = [];
  const client = { rpc: async (name, args) => { calls.push([name, args]); return rpc[name] ? rpc[name](args) : { data: null, error: { code: 'XX000', message: 'PRIVATE SQL' } }; } };
  return { calls, svc: platformSupportService(client, () => ({ getUserByEmail: async () => account(), getUsers: async () => ({ users: [] }), ...directory })) };
}
const done = args => ({ data: { userId: args.p_user, active: args.p_active, changed: true }, error: null });

test('service: add looks the address up, finds the person by the provider subject, and changes them through the one existing function', async () => {
  const s = service({ rpc: { platform_support_candidate: () => ({ data: uuid(5), error: null }), platform_support_operator: done } });
  assert.deepEqual(plain(await s.svc.add('helper@example.test')), { userId: uuid(5), active: true, changed: true });
  assert.deepEqual(plain(s.calls), [['platform_support_candidate', { p_subject: 'firebase-1' }], ['platform_support_operator', { p_user: uuid(5), p_active: true }]]);
  const r = service({ rpc: { platform_support_operator: done } });
  await r.svc.remove(uuid(6)); assert.deepEqual(plain(r.calls), [['platform_support_operator', { p_user: uuid(6), p_active: false }]]);
});

test('service: an address nobody verified, a disabled account and an unknown one are refused before the database is asked', async () => {
  for (const [directory, status, reason] of [
    [{ getUserByEmail: async () => account({ emailVerified: false }) }, 409, 'account_not_ready'], [{ getUserByEmail: async () => account({ disabled: true }) }, 409, 'account_not_ready'],
    [{ getUserByEmail: async () => { throw Object.assign(new Error('x'), { code: 'auth/user-not-found' }); } }, 404, 'no_account'],
    [{ getUserByEmail: async () => { throw Object.assign(new Error('SECRET DETAIL'), { code: 'auth/internal-error' }); } }, 503, 'unavailable'],
  ]) { const s = service({ directory }); await assert.rejects(s.svc.add('helper@example.test'), e => e.status === status && e.reason === reason && !/SECRET/.test(e.message)); assert.deepEqual(s.calls, []); }
  const never = service({ rpc: { platform_support_candidate: () => ({ data: null, error: { code: 'PT404' } }) } });
  await assert.rejects(never.svc.add('helper@example.test'), e => e.status === 409 && e.reason === 'account_not_ready'); assert.equal(never.calls.length, 1);
  const denied = service({ rpc: { platform_support_operator: () => ({ data: null, error: { code: '42501', message: 'PRIVATE SQL' } }) } });
  await assert.rejects(denied.svc.remove(uuid(1)), e => e.status === 403 && !/PRIVATE/.test(e.message));
});

test('service: the list carries addresses when the provider answers, names only when it does not, and never the provider subject', async () => {
  const rows = [{ userId: uuid(1), name: 'Mona', accountActive: true, subject: 's1' }, { userId: uuid(2), name: null, accountActive: false, subject: null }];
  const rpc = { platform_support_helpers: () => ({ data: rows, error: null }) }, asked = [];
  const s = service({ rpc, directory: { getUsers: async ids => { asked.push(ids.length); return { users: [account({ uid: 's1', email: 'mona@example.test' })] }; } } });
  assert.deepEqual(plain(await s.svc.list()), { items: [{ userId: uuid(1), name: 'Mona', accountActive: true, email: 'mona@example.test' }, { userId: uuid(2), name: null, accountActive: false, email: null }] });
  assert.deepEqual(asked, [1]);
  const down = await service({ rpc, directory: { getUsers: async () => { throw Error('down'); } } }).svc.list(); assert.deepEqual(plain(down.items.map(i => i.email)), [null, null]);
  const many = Array.from({ length: 250 }, (_, n) => ({ userId: uuid(n), name: 'N', accountActive: true, subject: 's' + n })), batches = [];
  await service({ rpc: { platform_support_helpers: () => ({ data: many, error: null }) }, directory: { getUsers: async ids => { batches.push(ids.length); return { users: [] }; } } }).svc.list();
  assert.deepEqual(batches, [100, 100, 50], 'at most 100 accounts per call');
  await assert.rejects(service().svc.list(), e => e.status === 503 && !/PRIVATE/.test(e.message));
});

function route({ status = 'ok', origin = true } = {}) {
  const calls = [];
  const svc = { list: async () => { calls.push(['list']); return { items: [] }; }, add: async email => { calls.push(['add', email]); return { userId: uuid(1), active: true, changed: true }; }, remove: async id => { calls.push(['remove', id]); return { userId: id, active: false, changed: true }; } };
  const portals = load('server/http/platform-admin-portals.ts', {
    'next/server': { NextResponse: Response }, '@/shared/contracts/platform-provisioning': {}, '@/server/services/platform-admin': { getPlatformAdminAccess: async () => status === 'ok' ? { status, client: {}, viewer: {} } : { status } },
    '@/server/services/platform-provisioning': {}, '@/server/services/rate-limit': { personLimit: async () => ({ allowed: true }), tooManyTries: '' }, '@/server/http/firebase/route': { validFirebaseOrigin: () => origin }, '@/server/services/application-auth': {}, '@/server/integrations/supabase': {}, '@/shared/auth-config': {} });
  const { platformSupportHelpersHTTP } = load('server/http/platform-admin-support.ts', { 'next/server': {}, '@/shared/contracts/platform-support': contract, 
    '@/server/http/platform-admin-portals': portals, '@/server/services/platform-support': { platformSupportService: () => svc } });
  return { calls, call: platformSupportHelpersHTTP };
}
const url = 'https://admin.example.test/api/platform-admin/support-helpers';
const get = (u = url) => new Request(u), post = (body, type = 'application/json') => new Request(url, { method: 'POST', headers: { 'content-type': type }, body: typeof body === 'string' ? body : JSON.stringify(body) });

test('route: anybody but a platform administrator is refused before anything is read or written', async () => {
  for (const [status, expected] of [['forbidden', 403], ['anonymous', 401], ['unavailable', 404]]) for (const request of [get(), post({ action: 'add', email: 'a@b.test' }), post({ action: 'remove', userId: uuid(1) })]) {
    const r = route({ status }), out = await r.call(request); assert.equal(out.status, expected); assert.deepEqual(r.calls, []);
  }
  const foreign = route({ origin: false }); assert.equal((await foreign.call(post({ action: 'remove', userId: uuid(1) }))).status, 403); assert.deepEqual(foreign.calls, []);
});
test('route: list, add and remove; malformed requests never reach the service; nothing is cached', async () => {
  const r = route(); const listed = await r.call(get()); assert.equal(listed.status, 200); assert.equal(listed.headers.get('cache-control'), 'private, no-store');
  assert.equal((await r.call(post({ action: 'add', email: 'Helper@Example.Test' }))).status, 200); assert.equal((await r.call(post({ action: 'remove', userId: uuid(2) }))).status, 200);
  assert.deepEqual(plain(r.calls), [['list'], ['add', 'helper@example.test'], ['remove', uuid(2)]]);
  const bad = route();
  for (const [request, status] of [[post('{'), 400], [post({ action: 'add' }), 400], [post({ action: 'add', email: 'a@b.test', userId: uuid(1) }), 400], [post({ action: 'add', email: 'a@b.test' }, 'text/plain'), 415], [post('x'.repeat(32001)), 413], [get(url + '?x=1'), 400]]) assert.equal((await bad.call(request)).status, status);
  assert.deepEqual(bad.calls, []);
});
test('middleware: exactly the one new route is let through', () => {
  const source = read('middleware.ts'); assert.match(source, /path === '\/api\/platform-admin\/support-helpers'/); assert.doesNotMatch(source, /startsWith\('\/api\/platform-admin/);
  assert.match(read('app/platform-admin/support/page.tsx'), /await requirePlatformAdmin\(\)/, 'the page repeats the check itself');
});

const { SupportHelpersView } = localization.load('frontend/features/platform-admin/support-helpers-view.tsx');
const { LanguageProvider } = localization.language();
const html = (initial, lang = 'en') => renderToStaticMarkup(React.createElement(LanguageProvider, { initialLanguage: lang }, React.createElement(SupportHelpersView, { initial })));
test('page: helpers, an empty list and a failed read each say so; a suspended helper is marked', () => {
  const full = html({ items: [{ userId: uuid(1), name: 'Mona', email: 'mona@example.test', accountActive: true }, { userId: uuid(2), name: null, email: null, accountActive: false }] });
  assert.match(full, /Mona/); assert.match(full, /mona@example\.test/); assert.match(full, /No name/); assert.match(full, /Account suspended/); assert.equal((full.match(/aria-label="Remove /g) || []).length, 2);
  assert.match(html({ items: [] }), /No support helpers yet/);
  const failed = html(null); assert.match(failed, /role="alert"/); assert.doesNotMatch(failed, /No support helpers yet/, 'a failure never looks like an empty list');
  assert.match(html({ items: [] }, 'ar'), /مسؤولو الدعم/);
});

test('notification settings: the server decides who is offered the ticket switch, with the function that asks the support rule', async () => {
  const communications = load('shared/contracts/communications.ts');
  for (const [answer, offered] of [[true, true], [false, false]]) {
    const calls = [];
    const { communicationService } = load('server/services/communications.ts', { '@/shared/contracts/communications': communications, '@/server/integrations/supabase': { getSupabaseServerClient: async () => ({ rpc: async (...a) => { calls.push(a); return { data: answer, error: null }; } }) } });
    const out = await (await communicationService())('notifications', 'events', {});
    assert.equal(out.events.includes('support_ticket'), offered); assert.equal(out.events.length, offered ? 9 : 8); assert.deepEqual(plain(calls), [['receives_support_tickets']]);
  }
  assert.throws(() => communications.validateCommunication('notifications', 'events', { user: uuid(1) }), 'nobody can ask about somebody else');
  const failing = load('server/services/communications.ts', { '@/shared/contracts/communications': communications, '@/server/integrations/supabase': { getSupabaseServerClient: async () => ({ rpc: async () => ({ data: null, error: { code: 'PGRST202' } }) }) } });
  await assert.rejects((await failing.communicationService())('notifications', 'events', {}), e => e.status === 503, 'before the migration is applied the switch stays away');
});
test('notification settings: the teacher screen draws only the switches it was given, and starts without the ticket switch', () => {
  // The switches moved from the Notifications page to Settings > Notifications with the teacher redesign; what the server offers reaches them through offered-events.ts.
  const real = f => localization.load(f), communications = load('shared/contracts/communications.ts'), file = 'frontend/features/teacher-settings/notifications-section.tsx';
  const draw = events => {
    const { TeacherNotificationsSection } = load(file, { '@/frontend/components/language-provider': localization.language(), '@/frontend/components/design/controls': real('frontend/components/design/controls.tsx'),
      '@/frontend/lib/communications': {}, '@/shared/contracts/communications': communications, './offered-events': { useOfferedEvents: () => events } });
    return renderToStaticMarkup(React.createElement(LanguageProvider, { initialLanguage: 'en' }, React.createElement(TeacherNotificationsSection)));
  };
  assert.match(draw(communications.notificationEvents), /data-pref-event="support_ticket"/);
  const without = draw(communications.notificationEvents.filter(e => e !== 'support_ticket')); assert.doesNotMatch(without, /support_ticket/); assert.match(without, /data-pref-event="support_reply"/);
  const { baseEvents } = load('frontend/features/teacher-settings/offered-events.ts', { '@/frontend/lib/communications': {}, '@/shared/contracts/communications': communications });
  assert.equal(baseEvents.includes('support_ticket'), false); assert.equal(baseEvents.length, communications.notificationEvents.length - 1);
  const hook = read('frontend/features/teacher-settings/offered-events.ts');
  assert.match(hook, /useState<readonly NotificationEvent\[\]>\(baseEvents\)/, 'hidden until the server answers'); assert.match(hook, /communicate<NotificationOffer>\('notifications', 'events'\)/);
  assert.doesNotMatch(read('frontend/features/notifications/teacher-notifications.tsx'), /data-pref-event/, 'the Notifications page has no switches of its own');
});
