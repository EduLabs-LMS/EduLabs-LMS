// The teacher's "Move to another Group" screen (claude/move-student-v1), at unit level: what the dialog sends and reads against the contract that already
// exists, where it is offered, the owner's four rules (2026-12-13), and every string in English and Arabic with the same placeholders.
// The look and the behaviour in a browser are in scripts/teacher-move-student-browser.cjs. The database side is supabase/tests/group-move.sql.
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), ts = require('typescript'), vm = require('node:vm');
const { load } = require('./localization-test-loader.cjs');
const read = f => fs.readFileSync(f, 'utf8').replace(/\r\n/g, '\n');
const dialog = read('frontend/features/teacher-groups/move-student.tsx'), view = read('frontend/features/teacher-groups/group-view.tsx');
const en = load('frontend/locales/en.ts').en, ar = load('frontend/locales/ar.ts').ar;
const contract = (() => {
  const m = { exports: {} };
  vm.runInNewContext(ts.transpileModule(read('shared/contracts/groups.ts'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText,
    { module: m, exports: m.exports, require: n => n === 'zod' ? require('zod') : (() => { throw Error('Unexpected import ' + n); })() });
  return m.exports;
})();
const uuid = n => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');

test('the dialog reads "where can this student go?" and sends the move with the version that read gave', () => {
  assert.match(dialog, /groupCall<GroupMoveTargets>\('view', group\.id, \{ section: groupMoveSection, userId: student\.userId \}/);
  assert.equal(contract.groupMoveSection, 'move-targets');
  assert.equal(contract.groupMoveTargetsRead.safeParse({ groupId: uuid(1), section: 'move-targets', userId: uuid(2) }).success, true, 'what the read sends passes the route\'s contract');
  assert.match(dialog, /groupCall<GroupMoveResult>\('transfer', group\.id, \{ userId: student\.userId, targetGroupId: chosen\.id, \.\.\.\(text \? \{ reason: text \} : \{\}\) \}, source\.version\)/);
  assert.match(dialog, /const \{ rows, exams, student: who, group: source \} = read\.value/, 'the version is the one the read returned, not the page\'s');
  assert.equal(contract.groupMove.safeParse({ userId: uuid(2), targetGroupId: uuid(3) }).success, true, 'no reason: nothing is sent for it');
  assert.equal(contract.groupMove.safeParse({ userId: uuid(2), targetGroupId: uuid(3), reason: 'x'.repeat(1000) }).success, true);
  assert.equal(contract.groupMove.safeParse({ userId: uuid(2), targetGroupId: uuid(3), reason: 'x'.repeat(1001) }).success, false);
  assert.match(dialog, /maxLength=\{1000\}/, 'the box stops at what the contract allows');
  assert.match(dialog, /const text = reason\.trim\(\)/, 'a reason of spaces is not sent');
});

test('owner rule 1: no notice to the student; the dialog adds no notification of its own', () => {
  assert.doesNotMatch(dialog, /notif|emit|push|announce/i);
  assert.match(en['tg.move.effects'], /not sent a notice about the move/);
});

test('owner rule 3: only the Groups the database lists are shown, in the order it gives; the screen filters nothing in and adds none', () => {
  assert.match(dialog, /<Targets rows=\{rows\}/);
  assert.match(dialog, /\{rows\.map\(r => <Target key=\{r\.id\}/, 'every row the database gave is drawn');
  assert.doesNotMatch(dialog, /rows\.(sort|concat)|\[\.\.\.rows|rows\.filter\(r => (!r\.canMove|r\.canMove === false)/, 'none is dropped, added or reordered');
  assert.doesNotMatch(dialog, /action: 'list'|section: 'groups'|section: 'overview'|groupCall\(['"]view['"], null/, 'no second read of other Groups');
});

test('a Group that cannot take the student is shown with its reason and cannot be chosen; a full or archived Group is never sent', () => {
  assert.match(dialog, /aria-disabled=\{blocked \|\| undefined\}/);
  assert.match(dialog, /onClick=\{\(\) => \{ if \(!blocked\) onChoose\(\); \}\}/);
  assert.match(dialog, /usable = rows\.filter\(r => r\.canMove\)/, 'the arrow keys visit only Groups that can take the student');
  assert.match(dialog, /rows\.some\(r => r\.id === chosen && r\.canMove\)/, 'a Group that filled up while the list was open is no longer chosen');
  assert.match(dialog, /disabled=\{busy \|\| !chosen\}/, 'Move waits for a choice');
  assert.match(dialog, /row\.reason === 'full' \? 'tg\.move\.full' : 'tg\.move\.archived'/);
});

test('owner rule 4: an open exam window is named in the dialog and never blocks the move', () => {
  assert.match(dialog, /exams\.length > 0 && <div role="note" data-move-exam-warning/);
  assert.match(dialog, /x\.tryInProgress \? 'tg\.move\.exam_try' : 'tg\.move\.exam_open'/);
  assert.match(dialog, /row\.examOpen && <StatusPill[^>]*data-move-exam-pill/, 'a target whose window is open now is marked');
  const submit = dialog.slice(dialog.indexOf('data-confirm-move'), dialog.indexOf('data-confirm-move') + 160);
  assert.doesNotMatch(submit, /exams/, 'the warning is not a condition of Move');
});

test('a student who lost access is told before anything is tried, and no Group is offered', () => {
  assert.match(dialog, /!who\.access\s*\?[\s\S]{0,260}data-move-no-access[\s\S]{0,300}tg\.students\.move_failed\.no_access/);
  assert.match(dialog, /who\.access && rows\.length > 0 && <Button type="submit"/);
});

test('"already moved" is a success; a refusal that makes the list stale reads it again; each refusal has its own sentence', () => {
  assert.match(dialog, /already: Boolean\(o\.result\.already\)/);
  assert.match(view, /moved\.already \? 'tg\.students\.moved_already' : 'tg\.move\.done'/);
  assert.match(dialog, /staleAfter: GroupRefusal\[\] = \['full', 'target_unavailable', 'target_not_allowed'\]/);
  assert.match(dialog, /x\.reason && staleAfter\.includes\(x\.reason\)\) load\(true\)/);
  for (const reason of ['full', 'no_access', 'target_not_allowed', 'target_unavailable', 'changed']) assert.match(dialog, new RegExp(`${reason}: 'tg\\.students\\.move_failed\\.${reason}'`), reason);
  assert.match(dialog, /error\.kind === 'changed'/, 'a 409 without a reason (the student\'s Groups changed) offers Reload');
});

test('the one 403 a move can get carries its reason, so its own sentence shows (not the general "no access")', () => {
  const api = read('frontend/features/teacher-groups/api.ts');
  assert.match(api, /response\.status === 400 \|\| response\.status === 403\) try \{ const body = await response\.json\(\) as \{ reason\?: unknown \}; if \(isGroupRefusal\(body\.reason\)\)/, 'only a known reason is ever taken from the answer');
  assert.match(dialog, /if \(error\.reason\) return <div role="alert"[^\n]*data-move-error=\{error\.reason\}/, 'the reason is checked before the kind');
  assert.match(dialog, /scrollIntoView\?\.\(\{ block: 'nearest' \}\)/, 'a refusal is brought into view');
  assert.match(dialog, /isolate\(who\.name\)/); assert.match(view, /isolate\(moved\.group\)/, 'names inside sentences are isolated');
});

test('the Students tab offers the move to staff of an active Group only, beside Remove, and tells the teacher where the student went', () => {
  assert.match(view, /\{canChange && <ActionMenu[^\n]*\n\s*\{ key: 'move'[^\n]*data: \{ 'data-move-student': '' \} \},\n\s*\{ key: 'remove'/);
  assert.match(view, /const canChange = group\.status === 'active' && group\.staff/);
  assert.match(view, /\{canChange && <Dialog open=\{moving\}/);
  assert.match(view, /data-move-done=/); assert.match(view, /role="status"/);
  assert.match(view, /focusedFor\.current !== moved/, 'focus goes to that line once the row is gone');
  assert.doesNotMatch(view, /\{canChange && <ActionMenu[^\n]*'tg\.students\.remove_named'/, 'the menu is no longer named "Remove"');
});

test('the strings: every key the dialog uses exists in English and Arabic with the same placeholders, in teacher words', () => {
  const used = [...new Set([...(dialog + view).matchAll(/(?:id|label)="(tg\.[a-z_.]+)"|'(tg\.[a-z_.]+)'/g)].map(m => m[1] || m[2]).filter(Boolean)), 'tg.students.move', 'tg.students.menu_named', 'tg.students.moved_already'];
  assert.ok(used.length >= 15, 'the scan finds the keys: ' + used.length);
  const forbidden = /organi[sz]ation|tenant|\bslug\b|program(me)?s?\b|\bstages?\b|\bmodules?\b|\boffering|منظمة|مؤسسة|وحدة|برنامج|مرحلة/i;
  for (const key of used) {
    assert.ok(en[key] && ar[key], key);
    assert.deepEqual((en[key].match(/\{\w+\}/g) || []).sort(), (ar[key].match(/\{\w+\}/g) || []).sort(), key);
    assert.doesNotMatch(en[key], forbidden, key); assert.doesNotMatch(ar[key], forbidden, key);
  }
  for (const key of Object.keys(en).filter(k => k.startsWith('tg.move.'))) { assert.notEqual(en[key], ar[key], key); assert.ok(used.includes(key), key + ' is used'); }
  assert.match(en['tg.move.intro'], /Only Groups of this course that you manage/);
  assert.match(en['tg.move.effects'], /Past attendance/); assert.match(en['tg.move.effects'], /Homework does not change/);
});
