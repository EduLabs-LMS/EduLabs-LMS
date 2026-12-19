// SQL cost of the teacher pages, on the disposable local PostgreSQL only (start it with .local/pg17.sh start; no provider, no network).
//   node scripts/speed/sql-pages.cjs [--out file.json] [--compare before.json] [--groups 5] [--runs 0]   (--groups: Groups per teacher space, 1 to 25; the teacher has two spaces. --runs: extra runs of the teacher's first course)
// It clones the migrated, seeded template database that `node scripts/exam-sql-local.cjs --postgres` builds (run any suite once to make it),
// runs supabase/tests/teacher-pages-benchmark.sql in the clone (synthetic people, rolled back), prints one line per database call with its time and
// the number of functions it ran, and drops the clone. Times are inside the database only: no network, no hosting. Function counts are exact.
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const runtime = process.env.LMS_SQL_RUNTIME || path.resolve('.local/step03a/runtime/node_modules');
const { Client } = require(path.join(runtime, 'pg'));
const arg = name => { const i = process.argv.indexOf('--' + name); return i >= 0 ? process.argv[i + 1] : ''; };

(async () => {
  const port = Number(fs.readFileSync('.local/step03a/pg-port.txt', 'utf8').trim());
  const options = { host: '127.0.0.1', port, user: 'postgres', database: 'postgres', options: '-c timezone=UTC' };
  const admin = new Client(options); await admin.connect();
  const templates = (await admin.query("select datname from pg_database where datname like 'edulabs\\_tmpl\\_%' order by datname")).rows;
  if (templates.length !== 1) throw new Error('Expected exactly one template database; run any suite of `node scripts/exam-sql-local.cjs --postgres` first.');
  const database = 'edulabs_job_' + randomUUID().replaceAll('-', '').slice(0, 8) + '_1';
  await admin.query(`create database ${database} template ${templates[0].datname}`);
  const c = new Client({ ...options, database }); await c.connect();
  try {
    const results = await c.query(fs.readFileSync('supabase/tests/teacher-pages-benchmark.sql', 'utf8').replaceAll('__K__', String(Number(arg('groups') || 5))).replaceAll('__M__', String(Number(arg('runs') || 0))));
    const rows = (Array.isArray(results) ? results : [results]).flatMap(r => r.rows).find(r => r.tpb_bench_results)?.tpb_bench_results;
    if (!rows) throw new Error('The benchmark returned no result');
    const out = arg('out'); if (out) fs.writeFileSync(out, JSON.stringify(rows, null, 1));
    const before = arg('compare') ? Object.fromEntries(JSON.parse(fs.readFileSync(arg('compare'), 'utf8')).map(r => [r.label, r])) : null;
    const pad = (v, n) => String(v).padEnd(n);
    console.log(pad('database call', 44) + pad('ms', 9) + pad('functions run', 14) + (before ? pad('ms before', 11) + 'functions before' : 'top functions'));
    for (const r of rows) {
      const top = Object.entries(r.detail).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([k, v]) => `${k.replace(/^(private|public)\./, '')}x${v}`).join(' ');
      const b = before?.[r.label];
      console.log(pad(r.label, 44) + pad(r.ms, 9) + pad(r.calls, 14) + (before ? pad(b ? b.ms : '-', 11) + (b ? b.calls : '-') : top));
    }
    const sum = prefix => rows.filter(r => r.label.startsWith(prefix)).reduce((t, r) => ({ ms: t.ms + Number(r.ms), calls: t.calls + r.calls, n: t.n + 1 }), { ms: 0, calls: 0, n: 0 });
    for (const p of ['ctx:', 'home:', 'group:', 'attendance:']) { const s = sum(p); console.log(`${p.padEnd(12)} ${s.n} calls, ${s.ms.toFixed(1)} ms, ${s.calls} functions run`); }
  } finally {
    await c.end().catch(() => {});
    await admin.query(`drop database if exists ${database} with (force)`); await admin.end();
  }
})().catch(e => { console.error(e.message || e); process.exit(1); });
