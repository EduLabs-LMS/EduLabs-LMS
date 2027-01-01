// Plans and limits (docs/ai/PLAN-LIMITS.md): the read API and the migration's shape. Counting, caps and who may read run in
// PostgreSQL: supabase/tests/plan-limits.sql and scripts/plan-limits-concurrency.cjs.
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), crypto = require('node:crypto');
const load = require('./lib/load-server-ts.cjs');
const read = f => fs.readFileSync(f, 'utf8');
const ORG = '20000000-0000-4000-8000-000000000001', OTHER = '20000000-0000-4000-8000-000000000002';
const answer = { organizationId: ORG, plan: null, month: '2027-04', limits: [{ metric: 'storage_bytes', unit: 'bytes', period: 'now', used: 5, limit: null, hard: false }], videosWithoutLength: 0 };

function service({ viewer = { id: 'u', backend: 'firebase' }, data = answer, error = null } = {}) {
  const calls = [];
  const mod = load('server/services/teacher-plan.ts', {
    '@/server/services/application-auth': { getApplicationViewer: async () => viewer },
    '@/server/integrations/supabase': { getSupabaseServerClient: async () => ({ rpc: async (...a) => { calls.push(a); return { data: error ? null : data, error }; } }) },
    '@/shared/contracts/plan': load('shared/contracts/plan.ts'),
  });
  return { ...mod, calls };
}

test('the service asks the database for the named space and passes on only a well-formed answer about it', async () => {
  const s = service();
  assert.deepEqual(await s.teacherPlan(ORG), answer);
  assert.deepEqual(s.calls, [['plan_usage', { p_org: ORG }]]);
  const status = o => service(o).teacherPlan(ORG).then(() => 200, e => e.status);
  assert.equal(await status({ viewer: null }), 401);
  assert.equal(await status({ error: { code: '42501' } }), 403);
  assert.equal(await status({ error: { code: 'PGRST202' } }), 503);
  assert.equal(await status({ data: { ...answer, organizationId: OTHER } }), 503);
  assert.equal(await status({ data: { ...answer, secret: 1, limits: 'x' } }), 503);
});

test('the request: one organization id and nothing else, never cached', async () => {
  const asked = [];
  const { teacherPlanGET } = load('server/http/teacher-plan.ts', {
    'next/server': { NextResponse: { json: (body, init) => ({ body, status: init.status, headers: init.headers }) } },
    '@/shared/auth-config': { isFirebaseStaging: () => true },
    '@/server/services/teacher-plan': { teacherPlan: async id => { asked.push(id); return answer; } },
  });
  const before = process.env.LMS_DATA_BACKEND; process.env.LMS_DATA_BACKEND = 'supabase-staging';
  try {
    const get = q => teacherPlanGET(new Request('https://school.example/api/teacher/plan' + q));
    for (const q of ['', '?organization=x', `?organization=${ORG}&organization=${OTHER}`, `?organization=${ORG}&user=1`]) assert.equal((await get(q)).status, 400, q);
    assert.equal(asked.length, 0);
    const ok = await get(`?organization=${ORG}`);
    assert.equal(ok.status, 200); assert.match(ok.headers['Cache-Control'], /no-store/); assert.deepEqual(asked, [ORG]);
  } finally { if (before === undefined) delete process.env.LMS_DATA_BACKEND; else process.env.LMS_DATA_BACKEND = before; }
  assert.match(read('middleware.ts'), /path === '\/api\/teacher\/plan'\) return NextResponse\.next\(\);/);
});

test('migration: a draft, LF, pinned, one transaction; only the operator writes plans', () => {
  const NAME = '20261231180000_plan_limits.sql', sql = read(`supabase/migrations/${NAME}`);
  assert.ok(!sql.includes('\r')); assert.match(read('.gitattributes'), /20261231180000_plan_limits\.sql -text/);
  assert.match(sql, /^-- DRAFT/); assert.match(sql, /\nbegin;\n/); assert.match(sql, /\ncommit;\n$/);
  assert.ok(read('scripts/migrations.sha256').split('\n').includes(`${crypto.createHash('sha256').update(sql).digest('hex')}  ${NAME}`));
  const code = sql.replace(/--.*$/gm, '');
  const granted = [...code.matchAll(/grant execute on function ([\s\S]*?) to authenticated;/g)].map(m => m[1].trim());
  assert.deepEqual(granted, ['private.plan_usage(uuid), public.plan_usage(uuid)'], 'clients may only read their own space');
});

test('every path that can meet a cap says which limit it was', async () => {
  const { planLimit, PLAN_LIMIT_MESSAGES } = load('shared/plan-limit.ts');
  const at = metric => ({ code: 'PT409', details: JSON.stringify({ reason: 'plan_limit', metric }) });
  for (const [metric, message] of Object.entries(PLAN_LIMIT_MESSAGES)) {
    assert.deepEqual(planLimit(at(metric)), { metric, message });
    assert.ok(read('supabase/migrations/20261231180000_plan_limits.sql').includes(`'${message}'`), 'the database says the same: ' + metric);
  }
  for (const other of [null, { code: 'PT409' }, { code: 'PT409', details: '{"reason":"stale"}' }, { code: '23514', details: at('storage_bytes').details }, at('toString')]) assert.equal(planLimit(other), null);

  const students = load('server/services/student-administration.ts', {
    '@/server/integrations/supabase': { getSupabaseServerClient: async () => ({ rpc: async () => ({ data: null, error: at('active_students') }) }) },
    '@/shared/plan-limit': load('shared/plan-limit.ts'),
  });
  await assert.rejects(students.studentAdministration('add'), { status: 409, message: PLAN_LIMIT_MESSAGES.active_students });
  const reply = { status: 409, body: { kind: 'refused', reason: 'plan_limit', message: PLAN_LIMIT_MESSAGES.storage_bytes } };
  assert.deepEqual(load('shared/teacher-exams.ts').examReply(at('storage_bytes')), reply);
  assert.deepEqual(load('shared/live-class.ts').liveClassFailure(at('live_class_seconds')).body.message, PLAN_LIMIT_MESSAGES.live_class_seconds);
  for (const file of ['server/services/lessons.ts', 'server/services/homework.ts']) assert.match(read(file), /const limit=planLimit\(error\);if\(limit\)throw/, file);
});
