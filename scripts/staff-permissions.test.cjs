// Staff permissions (20261231140000): the request contract, the server service and routes, and the two server gates that ask the database who may
// edit a course. The permission rules themselves are SQL: supabase/tests/staff-permissions.sql and scripts/staff-permissions-landing.cjs.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), vm = require('node:vm'), ts = require('typescript'), crypto = require('node:crypto');
function load(file, deps = {}) {
  const m = { exports: {} };
  vm.runInNewContext(ts.transpileModule(fs.readFileSync(file, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText,
    { module: m, exports: m.exports, URL, Buffer, require: n => n === 'server-only' ? {} : n === 'zod' || n === 'node:crypto' ? require(n) : n in deps ? deps[n] : (() => { throw Error('Unexpected import ' + n); })() });
  return m.exports;
}
const read = f => fs.readFileSync(f, 'utf8');
const plain = v => JSON.parse(JSON.stringify(v));
const uuid = n => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
const contract = load('shared/staff.ts');
const sha = s => crypto.createHash('sha256').update(s).digest('hex');
const service = load('server/services/staff.ts', { '@/server/services/platform-provisioning': { hashInvitationSecret: sha } });
const org = uuid(1), person = uuid(2), origin = 'https://lms.example.test';

test('contract: nobody can ask for an owner, unknown switches or extra fields are refused', () => {
  const ok = v => contract.staffRequest.safeParse(v).success;
  assert.equal(ok({ action: 'invite', organizationId: org, email: ' helper@example.test ', preset: 'helper' }), true);
  assert.equal(ok({ action: 'set', organizationId: org, userId: person, revision: 0, preset: 'custom', switches: { takeAttendance: false }, scope: 'assigned', courseIds: [uuid(3)] }), true);
  for (const bad of [{ action: 'invite', organizationId: org, email: 'x@example.test', role: 'owner' }, { action: 'set', organizationId: org, userId: person, revision: 0, role: 'owner' },
    { action: 'set', organizationId: org, userId: person, revision: 0, switches: { isOwner: true } }, { action: 'set', organizationId: org, userId: person, preset: 'helper' },
    { action: 'invite', organizationId: org, email: 'x@example.test', tokenHash: 'a'.repeat(64) }, { action: 'list', organizationId: org, userId: person }, { action: 'make_owner', organizationId: org, userId: person }]) {
    assert.equal(ok(bad), false, JSON.stringify(bad));
  }
  assert.equal(contract.staffSwitches.length, 8);
  const sql = read('supabase/migrations/20261231140000_staff_permissions.sql');
  for (const name of contract.staffSwitches) assert.ok(sql.includes(`'${name}'`), `the database knows the switch ${name}`);
});

test('service: the invitation secret is made on the server, only its hash is sent to the database, the link is returned once', async () => {
  const calls = [];
  const client = { rpc: async (name, args) => { calls.push([name, args]); return { data: { invitationId: uuid(9), expiresAt: '2030-01-08T00:00:00Z' }, error: null }; } };
  const made = await service.staffCommand(client, { action: 'invite', organizationId: org, email: 'helper@example.test', preset: 'helper' }, origin);
  const secret = made.link.slice(`${origin}/staff-invitation#`.length);
  assert.ok(made.link.startsWith(`${origin}/staff-invitation#`));
  assert.equal(contract.staffInvitationRequest.safeParse({ token: secret }).success, true);
  assert.deepEqual(plain(calls), [['staff_command', { p_action: 'invite', p_organization_id: org, p_data: { email: 'helper@example.test', preset: 'helper', tokenHash: sha(secret) } }]]);
  assert.equal(JSON.stringify(calls).includes(secret), false);
  await service.staffCommand(client, { action: 'remove', organizationId: org, userId: person }, origin);
  assert.deepEqual(plain(calls[1]), ['staff_command', { p_action: 'remove', p_organization_id: org, p_data: { userId: person } }]);
  await service.acceptStaffInvitation(client, secret);
  await service.previewStaffInvitation(client, secret);
  assert.deepEqual(plain(calls.slice(2)), [['accept_staff_invitation', { p_token_hash: sha(secret) }], ['staff_invitation_preview', { p_token_hash: sha(secret) }]]);
});

test('service: database refusals become plain answers without SQL text', async () => {
  for (const [code, status] of [['42501', 403], ['PT404', 404], ['PT409', 409], ['PT410', 410], ['PT429', 429], ['22023', 400], ['23514', 400], ['XX000', 503]]) {
    const client = { rpc: async () => ({ data: null, error: { code, message: 'PRIVATE SQL DETAIL' } }) };
    await assert.rejects(() => service.staffCommand(client, { action: 'list', organizationId: org }, origin), e => e.status === status && !e.message.includes('PRIVATE'));
    await assert.rejects(() => service.acceptStaffInvitation(client, 'a'.repeat(43)), e => e.status === status && !e.message.includes('PRIVATE'));
  }
});

function http({ staging = true, sameOrigin = true, viewer = { id: person, backend: 'firebase' }, body } = {}) {
  const calls = [];
  const handlers = load('server/http/staff.ts', {
    'next/server': { NextResponse: { json: (b, init) => ({ body: b, status: init.status, headers: init.headers }) } },
    '@/shared/auth-config': { isFirebaseStaging: () => staging }, '@/shared/staff': contract,
    '@/server/services/application-auth': { getApplicationViewer: async () => viewer },
    '@/server/integrations/supabase': { getSupabaseServerClient: async () => ({}) },
    '@/server/services/staff': { staffCommand: async (...a) => { calls.push(['command', a[1], a[2]]); return { ok: true }; }, previewStaffInvitation: async (_, t) => { calls.push(['preview', t]); return {}; },
      acceptStaffInvitation: async (_, t) => { calls.push(['accept', t]); return {}; } },
    '@/server/http/platform-admin-portals': { readJson: async () => ({ body }) },
    '@/server/services/rate-limit': { personLimit: async () => ({ allowed: true }), tooManyTries: '' }, '@/server/http/firebase/route': { validFirebaseOrigin: () => sameOrigin },
  });
  const request = { method: 'POST', url: `${origin}/api/teacher/staff`, headers: { get: () => origin } };
  return { calls, handlers, request };
}

test('routes: same-origin, signed-in, strict body; only then the database is asked', async () => {
  const token = 'a'.repeat(43);
  for (const [options, status] of [[{ staging: false }, 404], [{ sameOrigin: false }, 403], [{ viewer: null }, 401], [{ body: { action: 'list' } }, 400]]) {
    for (const name of ['teacherStaffPOST', 'previewStaffInvitationPOST', 'acceptStaffInvitationPOST']) {
      const h = http(options);
      assert.equal((await h.handlers[name](h.request)).status, status, `${name} ${JSON.stringify(options)}`);
      assert.equal(h.calls.length, 0);
    }
  }
  const list = http({ body: { action: 'list', organizationId: org } });
  const answer = await list.handlers.teacherStaffPOST(list.request);
  assert.equal(answer.status, 200); assert.equal(answer.headers['Cache-Control'], 'private, no-store');
  assert.deepEqual(plain(list.calls), [['command', { action: 'list', organizationId: org }, origin]]);
  const accept = http({ body: { token } });
  await accept.handlers.acceptStaffInvitationPOST(accept.request); await accept.handlers.previewStaffInvitationPOST(accept.request);
  assert.deepEqual(accept.calls, [['accept', token], ['preview', token]]);
});

test('server course gates ask the database; an older database keeps the role check', async () => {
  const rights = load('server/repositories/course-rights.ts');
  const answer = result => ({ rpc: async (name, args) => { assert.equal(name, 'staff_course_rights'); assert.deepEqual(plain(args), { p_course_ids: [person] }); return result; } });
  assert.equal(await rights.courseEditRight(answer({ data: [{ course_id: person, can_edit: true }], error: null }), person), true);
  assert.equal(await rights.courseEditRight(answer({ data: [{ course_id: person, can_edit: false }], error: null }), person), false);
  assert.equal(await rights.courseEditRight(answer({ data: [], error: null }), person), false);
  assert.equal(await rights.courseEditRight(answer({ data: null, error: { code: 'PGRST202' } }), person), null);
  await assert.rejects(() => rights.courseEditRight(answer({ data: null, error: { code: 'XX000' } }), person));
  const model = load('shared/teacher-course.ts');
  const course = { id: person, organization_id: org };
  const client = (canEdit, role) => ({ rpc: async () => canEdit === null ? { data: null, error: { code: 'PGRST202' } } : { data: [{ course_id: person, can_edit: canEdit }], error: null },
    from: table => { const q = { select: () => q, eq: () => q, maybeSingle: async () => ({ data: table === 'courses' ? course : table === 'course_staff' ? null : { role, status: 'active' }, error: null }) }; return q; } });
  const repository = c => load('server/repositories/teacher-course.ts', { '@/shared/teacher-course': model, '@/server/repositories/course-rights': rights }).teacherCourseRepository(c, person);
  assert.ok(await repository(client(true, 'teacher')).editable(person), 'a co-teacher with no course row may edit when the database says so');
  assert.equal(await repository(client(false, 'owner')).editable(person), null, 'the database refusal wins over the role');
  assert.ok(await repository(client(null, 'owner')).editable(person));
  assert.equal(await repository(client(null, 'teacher')).editable(person), null);
});

test('the three routes exist, are allowed through the middleware by exact path, and the draft migration is closed by default', () => {
  assert.match(read('app/api/teacher/staff/route.ts'), /timedTeacherStaffPOST as POST/);
  assert.match(read('app/api/staff-invitations/preview/route.ts'), /timedPreviewStaffInvitationPOST as POST/);
  assert.match(read('app/api/staff-invitations/accept/route.ts'), /timedAcceptStaffInvitationPOST as POST/);
  assert.ok(read('middleware.ts').includes("path === '/api/teacher/staff' || path === '/api/staff-invitations/preview' || path === '/api/staff-invitations/accept'"));
  const sql = read('supabase/migrations/20261231140000_staff_permissions.sql');
  assert.match(sql, /DRAFT: not applied anywhere/);
  assert.match(sql, /interval '7 days'/);
  assert.doesNotMatch(sql, /insert into private\.staff_permissions[^;]*select[^;]*from public\.organization_memberships/i, 'no backfill');
});
