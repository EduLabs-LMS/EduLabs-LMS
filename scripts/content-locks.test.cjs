// Track 5, part D2 (FIX_LIST group 5: A0-05, A2a-07, A2a-08, A2a-09, A2b-01): the lock set of the course row and the content rows.
// Static: the draft migration 20261219120000 is read as text. No git, no network, no database, no bash; paths are relative to the repository root.
// Behaviour against PostgreSQL is in supabase/tests/lock-set-content.sql and scripts/content-locks-concurrency.cjs (SQL runner).
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs');
const read = f => fs.readFileSync(f, 'utf8').replace(/\r\n/g, '\n');
const NAME = '20261219120000_content_locks.sql';
const sql = read('supabase/migrations/' + NAME), code = sql.replace(/--.*$/gm, '');
const body = name => { const i = code.indexOf('create or replace function private.' + name + '('); assert.ok(i >= 0, name); const j = code.indexOf('end $', i); return code.slice(i, j); };

test('migration: LF, pinned as text, registered once, one transaction, a draft', () => {
  assert.ok(!fs.readFileSync('supabase/migrations/' + NAME, 'utf8').includes('\r'));
  assert.match(read('.gitattributes'), /^supabase\/migrations\/20261219120000_content_locks\.sql -text$/m);
  assert.equal((read('scripts/migrations.sha256').match(/^[0-9a-f]{64}  20261219120000_content_locks\.sql$/gm) || []).length, 1);
  assert.equal((code.match(/^begin;$/gm) || []).length, 1); assert.equal((code.match(/^commit;$/gm) || []).length, 1);
  assert.match(sql, /DRAFT: not applied/);
  for (const id of ['A0-05', 'A2a-07', 'A2a-08', 'A2a-09', 'A2b-01']) assert.ok(sql.includes(id), id + ' is named');
});

test('migration: exactly the five functions are replaced, each once, all in schema private', () => {
  const defined = [...code.matchAll(/create or replace function ([a-z_]+)\.([a-z_]+)\(/gi)].map(m => m[1] + '.' + m[2]);
  assert.deepEqual(defined.sort(), ['private.academic_command', 'private.close_chapter_gaps', 'private.edit_course_structure', 'private.edit_learning_content', 'private.save_segment_progress']);
  assert.equal((code.match(/create (or replace )?function/gi) || []).length, 5);
});

test('migration: no grant, revoke, policy, table, trigger, column, data change, notify or lock_timeout', () => {
  const outside = code.replace(/\$function\$[\s\S]*?\$function\$/g, '').replace(/\$\$[\s\S]*?\$\$/g, '');
  assert.doesNotMatch(outside, /\b(grant|revoke|drop|truncate|insert|delete|alter|comment|notify|update)\b/i);
  assert.doesNotMatch(code, /create (table|trigger|policy|index|view|type|extension)/i);
  assert.doesNotMatch(code, /lock_timeout/i, 'the lock timeout belongs to group 6 (A0-06, A6a-12)');
  assert.doesNotMatch(code, /\bnowait\b.*\bnowait\b.*\bnowait\b|\bskip\s+locked\b/i);
});

test('edit_learning_content: the caller is checked before the first lock; no course FOR UPDATE; the order is course, chapter, lesson, row (A2a-07, A0-05, A2a-09)', () => {
  const b = body('edit_learning_content');
  assert.ok(b.indexOf("if not private.can_edit_course(p_course_id) then raise exception 'Content editing denied'") < b.search(/for (no key update|share|update)/), 'the check comes first');
  assert.doesNotMatch(b, /courses[^;]*for update/); assert.doesNotMatch(b, /for update(?! of s\b)/);
  assert.match(b, /if p_action<>'edit_module' then perform 1 from public\.courses c where c\.id=p_course_id for no key update; end if;/);
  assert.match(b, /perform 1 from public\.courses c where c\.id=p_course_id for share;\s*perform 1 from public\.course_modules m where m\.id=parent and m\.course_id=p_course_id for no key update;/);
  assert.match(b, /perform 1 from public\.lessons l join public\.course_modules m on m\.id=l\.module_id where l\.id=parent and m\.course_id=p_course_id for no key update of l;/);
  assert.match(b, /perform 1 from public\.courses c where c\.id=p_course_id for no key update;\s*if exists\(select 1 from public\.courses c where c\.id=p_course_id and c\.status='archived'\)/, 'delete_segment: the course first, then the archived status');
  assert.equal((b.match(/for no key update',tbl,parent_col\)/g) || []).length, 2, 'both updated_at reads (the reorder loop and the check) lock their row');
  assert.ok(b.indexOf('into cur using p_id,parent') < b.indexOf("for no key update',tbl,parent_col) into stamp using p_id,parent"), 'a title change takes the course FOR SHARE before the row');
});

test('edit_course_structure and close_chapter_gaps: the course FOR NO KEY UPDATE, the target chapter of a move FOR NO KEY UPDATE', () => {
  const s = body('edit_course_structure'), g = body('close_chapter_gaps');
  assert.match(s, /select c\.status into state from public\.courses c where c\.id=p_course_id for no key update;/);
  assert.doesNotMatch(s, /courses[^;]*for update/);
  assert.match(s, /perform 1 from public\.course_modules m where m\.id=p_parent_id and m\.course_id=p_course_id for no key update;\s*if not found then raise exception 'Module unavailable' using errcode='42501'; end if;/);
  assert.ok(s.indexOf('can_edit_course(p_course_id)') < s.indexOf('for no key update'), 'the caller is still checked first');
  assert.match(g, /perform 1 from public\.courses c where c\.id=p_course for no key update;/); assert.doesNotMatch(g, /for update/);
});

test('save_segment_progress takes the part FOR KEY SHARE (A2a-08); course.assign takes no space lock (A2b-01)', () => {
  const p = body('save_segment_progress'), a = body('academic_command');
  assert.match(p, /from public\.lesson_segments x where x\.id=p_segment_id for key share;/); assert.doesNotMatch(p, /lesson_segments x where x\.id=p_segment_id for share/);
  assert.match(a, /if p_action<>'course\.assign' then perform 1 from public\.organizations where id=p_organization_id for update; end if;/);
  assert.match(a, /select \* into c from public\.courses where id=p_entity_id and organization_id=p_organization_id for update;/);
  assert.equal((a.match(/organizations where id=p_organization_id for update/g) || []).length, 1);
});

test('no earlier migration is edited: the five earlier migrations keep their hashes, and this one stays registered', () => {
  const pinned = new Map(read('scripts/migrations.sha256').split('\n').filter(l => /^[0-9a-f]{64}  /.test(l)).map(l => l.split(/\s+/).reverse()));
  assert.equal(pinned.get('20261214120000_student_move.sql'), 'f9b7dc72d02c85add1008b5dcb45c076e92330944a357fb7b5d64be1d67be969');
  assert.equal(pinned.get('20261215120000_report_reasons_div0.sql'), '3010191d055846d2762f66f50c38b8f82b6b6f16f26eade7e47721ad74b8c43b');
  assert.equal(pinned.get('20261216120000_website_off.sql'), '94e5d77597df63f5c6ad1640506ca5536982b86a5b3e4fd69057298a9d8c06f0');
  assert.equal(pinned.get('20261217120000_legacy_exams_drop.sql'), '1ae42495ad20de3939a6891021814fddef908f3ce918c62cf458290c19eb8746');
  assert.equal(pinned.get('20261218120000_run_locks.sql'), '5e7e4b377ad02068da176d1fcce337d0deff9ca08b9d97fcdec9c340026b5a80');
  assert.ok(pinned.has(NAME), 'this migration stays registered; later migrations (track 6) follow it, so it is no longer pinned as the last');
});

test('the SQL runner registers the suite and the race, after the run-lock suite and before live-class', () => {
  const runner = read('scripts/exam-sql-local.cjs');
  assert.match(runner, /'group-move','lock-set-run','lock-set-content',(?:'time-limits-fanout',)?(?:'enrollment-reports',)?(?:'worker-retention',)?(?:'support-push-email',)?(?:'single-fixes',)?(?:'demo-polish',)?'live-class'\]/);
  assert.match(runner, /'content-locks-concurrency'/);
  assert.ok(fs.existsSync('supabase/tests/lock-set-content.sql') && fs.existsSync('scripts/content-locks-concurrency.cjs'));
});
