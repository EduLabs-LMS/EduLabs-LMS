# Fix track 5, part D1: the lock set of the course-run row and the Group rows (A0-04, A3-02, A4-03, A4-04, A5-04, A5-10, A6a-11)

Branch `claude/fix-05a-run-locks` (from `claude/fix-10-legacy-exams` at `3a81f40`). Status: **fixed in branch, awaiting dev; the migration is a draft, not applied
anywhere except the local test database the SQL runner builds, not merged**. Findings: **A0-04**, **A3-02** (they ship together: a `FOR KEY SHARE` join request still waits
behind a `FOR UPDATE` attendance save), **A4-03**, **A4-04**, **A5-04**, **A5-10**, **A6a-11** (FIX_LIST group 5). This is part D1 only. Part D2 (the course row and the space row:
A0-05, A2a-07, A2a-08, A2a-09, A2b-01 and the rest of the group) is a later session and is not started. **A6a-12** (`lock_timeout`) is group 6 and stays open. **A3-09** is not in this track.

**Scope decision (owner's chat note, 2026-12-14).** Track B made `set_student_stage_preference` unreachable from every client role, so **A0-03, A0-08 and A2b-06** (the student stage
pick: `FOR SHARE ... NOWAIT` on the space, the per-student lock) are moved to "deferred: must be fixed before the website/stage feature is switched back on", the same rule as
A2b-02 to A2b-09. The owner is told in the V0.9-REVIEW and may reverse it.

## What the migration does: `20261218120000_run_locks.sql` (DRAFT)

One transaction, LF, `-text` in `.gitattributes`, one new line in `scripts/migrations.sha256`. Eleven `create or replace function` statements in schema `private`, each starting from
the latest migration that defines it (below), and nothing else: no grant, revoke, policy, table, trigger, column, data, `notify` or `lock_timeout`. Every signature is
unchanged, so the privileges of each function (`postgres` only, plus `authenticated` for `exam_work`, `group_command`, `homework_work`, `live_class_open`, `save_homework` and `student_administration`) are unchanged. Only lock statements, their order, and
a permission check moved before a lock changed; no answer, error text or other behaviour changed (the warning of A6a-11 is the one new message, see below).

None of the four applied migrations nor `20261217120000` is edited: `git diff 3a81f40 HEAD --stat -- supabase/migrations` shows only the new file.

### The mode table

PostgreSQL row locks, weakest to strongest: `FOR KEY SHARE` < `FOR SHARE` < `FOR NO KEY UPDATE` < `FOR UPDATE`. A foreign-key check takes `FOR KEY SHARE` on the referenced row.
`FOR KEY SHARE` conflicts only with `FOR UPDATE`; `FOR SHARE` conflicts with `FOR NO KEY UPDATE` and `FOR UPDATE`; `FOR NO KEY UPDATE` conflicts with `FOR SHARE` and above.

| Path | Before | After |
| --- | --- | --- |
| attendance, finalize, reopen, session, one-off, edit, archive (`group_command`) | run `FOR UPDATE`, Group `FOR UPDATE`, session `FOR UPDATE` | no run lock; Group `FOR NO KEY UPDATE`; session `FOR NO KEY UPDATE` |
| add, remove, staff, unarchive (`group_command`) | run `FOR UPDATE`, Group `FOR UPDATE` | run `FOR NO KEY UPDATE`; Group `FOR NO KEY UPDATE` |
| transfer (`group_command`) | run `FOR UPDATE`, Group, then the target Group `FOR UPDATE` after a state check | run `FOR NO KEY UPDATE`; the two Groups in ascending id order (the target `FOR UPDATE`, taken before its state is read) |
| `create` (`group_command`) | no run lock (its branch skips the prelude) | unchanged: none |
| join request (`student_administration` `request`) | run `FOR UPDATE`, course, space `FOR SHARE`, link `FOR UPDATE` | run, course, space and link `FOR KEY SHARE` |
| the other `student_administration` actions | run `FOR UPDATE` | run `FOR NO KEY UPDATE` (course, space, link as before) |
| enrollment suspension or reactivation trigger | run `FOR UPDATE`, memberships `FOR UPDATE` | run and memberships `FOR NO KEY UPDATE` |
| capacity trigger | run `FOR UPDATE` | run `FOR NO KEY UPDATE` |
| `save_homework` | run `FOR SHARE` (twice) | run `FOR KEY SHARE` (twice) |
| `materialize_group`, `snapshot_group_roster` | Group or session `FOR UPDATE` on every call | an unlocked read first, a return when nothing is due or the roster is saved, the same lock only when there is work |
| `live_class_open` | session `FOR SHARE` | session `FOR KEY SHARE` |
| `exam_work` start | linked session `FOR SHARE` | linked session `FOR KEY SHARE` |
| `homework_work` | submission `FOR UPDATE`, then the permission checks | the permission checks on an unlocked read, then the same lock and the same checks again |

### The functions, the migration each started from, and the md5 before and after

Expression, to repeat on dev: `md5(replace(pg_get_functiondef(p.oid),chr(13),''))` over `pg_proc p` with `p.oid::regprocedure` as the key; `chr(13)` is stripped so a CRLF working copy gives the same value.

| Function | Started from | md5 before (at `3a81f40`) | md5 after (expected) |
| --- | --- | --- | --- |
| `private.enforce_capacity()` | `20261001230358_lms_integrity.sql` | `bbd14af923e843a1c87c59514483a037` | `971035b299e666791dba8fbfddd033dd` |
| `private.exam_materialize(uuid)` | `20261114120000_exams.sql` | `2d65d4472fea49b96c0614fc4b0202dc` | `abf2a0f578c9ed6a29b23b288dd11c75` |
| `private.exam_work(uuid,text,bigint,jsonb)` | `20261128140000_full_time_rule.sql` | `d06208dbef6f44a1531649c7ec23465c` | `197ee9861eef37cea1bdaf1cb0539dd3` |
| `private.group_command(uuid,text,integer,jsonb)` | `20261018100132_group_presentation_and_session_summary.sql` | `966a646397563201aefbef9f3a2e9a1e` | `75a843bd8c55b31eabb011a8422c5a02` |
| `private.group_enrollment_interval()` | `20261014054726_complete_group_attendance_workflows.sql` | `ec25d6dc0602d71effc40ec73b9ec0e4` | `187a0129e69c15145094f3b0fcf851d3` |
| `private.homework_work(uuid,text,uuid,bigint,jsonb)` | `20261128140000_full_time_rule.sql` | `488a75ae7650ffa4b6fc44275409447e` | `ffeb3ab6d34241948a278bd1d1f42590` |
| `private.live_class_open(uuid,boolean)` | `20261119120000_live_class.sql` | `158e3361fa1dc6bdb43e454186128a40` | `0fac58cf6e8a7ecc939e36872b30bc6c` |
| `private.materialize_group(uuid)` | `20261014054726_complete_group_attendance_workflows.sql` | `272370d39e678b42569a7838bd781778` | `7ceb60369dbaad6d3d3b006336d6f175` |
| `private.save_homework(uuid,uuid,uuid,uuid,bigint,jsonb,boolean)` | `20261127130000_homework_marks_immediate.sql` | `f12c84c480afc131768bf37b1ab21438` | `4fb289e6dab8dcaa49a60f918d38401c` |
| `private.snapshot_group_roster(uuid)` | `20261014054726_complete_group_attendance_workflows.sql` | `307a00858674956d49387502ff01765e` | `72e7dc24ae192256373f9466b990ea7a` |
| `private.student_administration(text,uuid,uuid,bigint,uuid,jsonb)` | `20261106120000_listing_performance.sql` | `86dcf60e7b62ef7c51b0d677d524203f` | `ed86ae1f6aae166a05b503a49e8c5a7f` |

The two `exam_*` values are also pinned in `supabase/tests/legacy-exams-dropped.sql` (its header says a later migration that changes an `exam_*` function updates its line in the same commit).

### Per-function diffs (the definition each started from, against the new one)

#### `private.group_command` (starts from `20261018100132_group_presentation_and_session_summary.sql`)

```diff
-declare g public.study_groups; s public.group_sessions; old jsonb; u uuid:=(select private.current_app_user_id());
+declare g public.study_groups; s public.group_sessions; old jsonb; u uuid:=(select private.current_app_user_id()); lower_ uuid;
-  perform 1 from public.course_offerings where id=target for update;
-  select * into g from public.study_groups where id=p_group for update;
+  -- A0-04 (track 5): only a command that changes who is in a Group, its staff or its state takes the run, and FOR NO KEY UPDATE: a join request, a
+  -- homework save (FOR KEY SHARE) and an insert that names the run no longer wait behind it. attendance, finalize, reopen, session, one-off, edit
+  -- and archive take only the Group and the session (a roster is dated, so a move that commits just before or after gives the same roster).
+  if p_action in ('add','remove','transfer','staff','unarchive') then perform 1 from public.course_offerings where id=target for no key update; end if;
+  -- A4-04: a transfer locks its two Groups in ascending id order (a Home read takes Groups by id and keeps them). When the target is the lower
+  -- one it is locked first, but only when the caller manages it and it is in this run; every later check is unchanged.
+  if p_action='transfer' then
+   begin lower_:=(p_data->>'targetGroupId')::uuid; exception when invalid_text_representation then lower_:=null; end;
+   if lower_ < p_group and private.can_manage_group(lower_) then perform 1 from public.study_groups where id=lower_ and offering_id=target for update; end if;
+  end if;
+  -- The Group row is locked FOR NO KEY UPDATE (was FOR UPDATE): one writer at a time, but a student's FOR KEY SHARE (a try that names the Group, a
+  -- membership row) no longer waits behind a teacher's session edit or attendance save (A6a-11, A4-03). Every update here is a non-key update.
+  select * into g from public.study_groups where id=p_group for no key update;
+   -- The target is locked BEFORE its state is read: an archive no longer takes the run, so a target archived at this moment must be seen as archived.
+   perform 1 from public.study_groups where id=sid and offering_id=g.offering_id for update;
-   perform 1 from public.study_groups where id=sid for update;
-  select * into s from public.group_sessions where id=(p_data->>'sessionId')::uuid and group_id=g.id for update;
+  select * into s from public.group_sessions where id=(p_data->>'sessionId')::uuid and group_id=g.id for no key update;
```

#### `private.materialize_group` (starts from `20261014054726_complete_group_attendance_workflows.sql`)

```diff
+ -- A4-03: a read of a Group page, Home or a sheet calls this on every open and used to lock the Group each time, though a schedule is topped up only
+ -- once a day. Look without a lock first and leave when nothing is due (the loop below skips a schedule whose first day is past today+90).
+ select * into g from public.study_groups where id=p_group;
+ if g.id is null or g.status<>'active' then return; end if;
+ if not exists(select 1 from public.group_schedules x where x.group_id=g.id and x.active and x.materialized_through<(clock_timestamp() at time zone g.timezone)::date+90) then return; end if;
```

#### `private.snapshot_group_roster` (starts from `20261014054726_complete_group_attendance_workflows.sql`)

```diff
+ -- A4-03: a roster that is saved is never written again; a sheet read of such a session no longer locks it.
+ select * into s from public.group_sessions where id=p_session;
+ if s.roster_at is not null then return; end if;
```

#### `private.live_class_open` (starts from `20261119120000_live_class.sql`)

```diff
- -- Shared lock: a cancel, move or "apply to future sessions" (group_command takes the Session FOR UPDATE) waits for this, and this sees its result.
- select * into s from public.group_sessions where id=p_session for share;
+ -- A4-03: FOR KEY SHARE (was FOR SHARE): this only needs the Session not to be deleted or re-keyed. A cancel, move or "apply to future sessions"
+ -- (group_command takes the Session FOR NO KEY UPDATE) and a student's Join no longer wait for each other; the statement sees the committed row.
+ select * into s from public.group_sessions where id=p_session for key share;
```

#### `private.enforce_capacity` (starts from `20261001230358_lms_integrity.sql`)

```diff
- select o.capacity into cap from public.course_offerings o where o.id=new.offering_id for update;
+ select o.capacity into cap from public.course_offerings o where o.id=new.offering_id for no key update;
```

#### `private.group_enrollment_interval` (starts from `20261014054726_complete_group_attendance_workflows.sql`)

```diff
- perform 1 from public.course_offerings where id=new.offering_id for update;
- for m in select * from public.group_memberships where enrollment_id=new.id and ends_at is null for update loop
+ perform 1 from public.course_offerings where id=new.offering_id for no key update;
+ for m in select * from public.group_memberships where enrollment_id=new.id and ends_at is null for no key update loop
```

#### `private.student_administration` (starts from `20261106120000_listing_performance.sql`)

```diff
- select * into f from public.course_offerings where id=f.id for update;
- select * into course_row from public.courses where id=f.course_id for share;
+ -- A3-02: a join request needs these rows not to change key or disappear, so it takes the run, the course, the space and its link FOR KEY SHARE and
+ -- 200 students on one link no longer queue; every other action takes the run FOR NO KEY UPDATE (the course, the space and a claimed link as before).
+ if p_action='request' then select * into f from public.course_offerings where id=f.id for key share; else select * into f from public.course_offerings where id=f.id for no key update; end if;
+ if p_action='request' then select * into course_row from public.courses where id=f.course_id for key share; else select * into course_row from public.courses where id=f.course_id for share; end if;
- perform 1 from public.organizations where id=course_row.organization_id for share;
+ if p_action='request' then perform 1 from public.organizations where id=course_row.organization_id for key share; else perform 1 from public.organizations where id=course_row.organization_id for share; end if;
-  select * into link from private.student_access_links where id=link.id for update;
+  if p_action='request' then select * into link from private.student_access_links where id=link.id for key share; else select * into link from private.student_access_links where id=link.id for update; end if;
```

#### `private.save_homework` (starts from `20261127130000_homework_marks_immediate.sql`)

```diff
-  select * into o from public.course_offerings where id=p_offering for share;
+  select * into o from public.course_offerings where id=p_offering for key share;
+  -- A5-04: FOR KEY SHARE (was FOR SHARE), which does not wait behind a membership change's FOR NO KEY UPDATE on the run.
-  perform 1 from public.course_offerings x where x.id in (v_from,p_offering) order by x.id for share;
+  perform 1 from public.course_offerings x where x.id in (v_from,p_offering) order by x.id for key share;
```

#### `private.homework_work` (starts from `20261128140000_full_time_rule.sql`)

```diff
+ -- A5-10: the caller's right to this submission is checked on an unlocked read BEFORE the row is locked, so a person who only knows a submission id
+ -- cannot make its owner's save wait. The same refusals, with the same words, are made again under the lock below, as before.
+ select * into s from public.homework_submissions where id=p_submission and assignment_id=a.id;
+ if s.id is null then raise exception 'Submission unavailable' using errcode='42501';end if;
+ if p_action in ('save','submit') then
+  if s.user_id<>u or not private.homework_enrolled(a.id) then raise exception 'Student work denied' using errcode='42501';end if;
+ elsif p_action not in ('grade','release','annotate') or not private.homework_staff(a.id,case when p_action='release' then 'release' else 'correct' end) then raise exception 'Correction denied' using errcode='42501';end if;
```

#### `private.exam_work` (starts from `20261128140000_full_time_rule.sql`)

```diff
-    if sess is not null then perform 1 from public.group_sessions s where s.id=sess for share;select * into w from private.exam_student_window(e.id,u);end if;
+    -- A6a-11: FOR KEY SHARE (was FOR SHARE): a teacher editing the Session (FOR NO KEY UPDATE) no longer holds up a start; the opened times are kept by the freeze trigger.
+    if sess is not null then perform 1 from public.group_sessions s where s.id=sess for key share;select * into w from private.exam_student_window(e.id,u);end if;
```

#### `private.exam_materialize` (starts from `20261114120000_exams.sql`)

```diff
-declare g uuid;
+declare g uuid; n integer:=0;
- for g in select s.id from public.study_groups s join private.exams e on e.offering_id=s.offering_id where e.id=p_exam and s.status='active' order by s.id limit 100 loop
+ -- A6a-11: the stop at 100 Groups says so (a warning; nothing else changes: the first 100 Groups, by id, are still prepared).
+ for g in select s.id from public.study_groups s join private.exams e on e.offering_id=s.offering_id where e.id=p_exam and s.status='active' order by s.id limit 101 loop
+  n:=n+1;
+  if n>100 then raise warning 'Exam %: only the first 100 active Groups of the run were prepared; the others were not', p_exam; exit; end if;
```

### Why some changes go beyond the finding's literal text

- **The Group row and the session row in `group_command` are `FOR NO KEY UPDATE`**, not `FOR UPDATE`. A student's exam start inserts an attempt that names the Group (a foreign-key
  `FOR KEY SHARE`), and a join reads the session: with `FOR UPDATE` they would still queue behind a teacher's session edit or attendance save, and A4-03 (3) and A6a-11 would not
  take effect with real teacher calls (proven: A6a-11.1 still waited 725 ms until the Group lock was weakened). Every update `group_command` makes is a non-key update.
- **The enrollment trigger locks the memberships `FOR NO KEY UPDATE`.** Without the run lock an attendance save holds the Group and then needs a `FOR KEY SHARE` foreign-key check on the
  student's membership, while the trigger holds that membership and then needs the Group's version bump: a cycle. Proven: with the trigger's membership lock left `FOR UPDATE` the pair
  gives `40P01` (proof A0-04.6, run on the naive form). `FOR NO KEY UPDATE` does not conflict with the `KEY SHARE` check, so the cycle cannot close.
- **A transfer locks its target before it reads the target's state.** Archive no longer takes the run, so a target archived at this moment must be seen as archived: the lock comes first,
  the `Target offering mismatch` check after it (proof A0-04.7: refused `23514`, as before).
- **`staff` and `unarchive` keep the run**, at `FOR NO KEY UPDATE`: the finding names neither list. The safer choice. **`create` never took a run lock** (the FIX_LIST wording implied it did); none was added.
- **Attendance without the run lock stays correct** because the roster is dated: `snapshot_group_roster` takes members by `starts_at` and `ends_at`, so a move that commits just before or just after
  gives the same roster as before. The group-move suite passes unchanged.

## Does `group_command 'transfer'` change? (the student move)

Yes, its body changed in lock statements only (the diff above): the run lock is `FOR NO KEY UPDATE`; when the target Group has a lower id than the caller's it is locked first (only when the
caller manages it and it is in this run, so a refused request refuses with the same words); the target is locked before its state is read. A malformed `targetGroupId` still answers
`22P02`, the same Group still answers its own error. `supabase/tests/group-move.sql` is **unchanged and passes**; the move's two-membership result, the notice and the counts are as before
(`supabase/tests/lock-set-run.sql` also moves to a lower and a higher Group id).

## Proofs: before and after

`scripts/run-locks-concurrency.cjs` (a race in the SQL runner, mapped to `lock-set-run`, `groups-attendance`, `student-administration`, `group-move`, `live-class`) holds a real function's locks
in an open transaction for 700 ms and runs the next call from a second connection; it measures the wait, reads `pg_blocking_pids`, and (outside `LMS_LOCKS_MEASURE=1`) asserts that the controls wait and the
fixed paths do not. "Before" was measured on the migrations at `3a81f40`, "after" with the new migration. Numbers vary run to run; the shape (about 700 ms against about 20 ms) does not.

| Proof | The two calls | Before | After |
| --- | --- | --- | --- |
| A0-04.1 | attendance in Group 1, then attendance in Group 2 of the same run | waited 722 ms | no wait, 17 ms |
| A0-04.2 | attendance in Group 1, then a teacher edit of Group 2 | waited 730 ms | no wait, 21 ms |
| A0-04.3 | attendance in Group 1, then a new one-off session in Group 2 | waited 735 ms | no wait, 39 ms |
| A0-04.4 | control: two attendance saves in the same Group | waited 715 ms, `PT409` | waited 708 ms, `PT409` |
| A0-04.5 | control: add, then another add in the run | waited 713 ms, `23514` | waited 707 ms, `23514` |
| A0-04.6 | a first attendance save against an enrollment suspension | ok, ok | ok, ok (no deadlock; the naive trigger form gave `40P01`) |
| A0-04.7 | a transfer into a Group being archived | refused `23514` | refused `23514` |
| A3-02.1 | a join request held, then another student's request | waited 722 ms | no wait, 21 ms |
| A3-02.2 | a join request held, then an attendance save | waited 716 ms | no wait, 13 ms |
| A3-02.3 | a join request held, then an add in the run | waited 722 ms | no wait, 15 ms |
| A3-02.4 | a join request held, then a new homework in the run | waited 731 ms | no wait, 21 ms |
| A3-02.5 | a join request held, then a teacher's approval | waited 730 ms | no wait, 25 ms |
| A3-02.6 | 48 students use one link at once, 5 attendance saves meanwhile | total 258 ms, p50 75, max 103; saves max 76 ms | total 55 ms, p50 14, max 27; saves max 11 ms |
| A5-04.1 | a membership change held, then a new homework in the run | waited 727 ms | no wait, 20 ms |
| A5-04.2 | control: a membership change, then a second one | waited 711 ms, `23514` | waited 705 ms, `23514` |
| A4-03.1 | attendance held, then a student opens the Group page | waited 720 ms | no wait, 15 ms |
| A4-03.2 | attendance held, then the teacher opens a saved sheet | waited 714 ms | no wait, 10 ms |
| A4-03.3 | attendance held, then a student presses Join | waited 723 ms | no wait, 13 ms |
| A4-03.4 | control: attendance held, then an edit of the same Group | waited 714 ms, `PT409` | waited 711 ms, `PT409` |
| A4-04.1 | a Home read holding the lower Group asking for the higher, against a transfer high to low | transfer `40P01` after about 1000 ms | both succeed in 1 ms |
| A5-10.1 | another student saves with a submission id that is not theirs | waited 709 ms, `42501` | no wait, 11 ms, `42501` |
| A5-10.2 | control: the same student from a second tab | waited 715 ms, `PT409` | waited 711 ms, `PT409` |
| A6a-11.1 | a teacher cancelling a Group session held, then a student starts the exam | waited 727 ms | no wait, 21 ms |
| A6a-11.2 | publishing an exam in a run with 101 active Groups | no message | a warning: only the first 100 active Groups of the run were prepared |

What still waits (by design): two writers of one Group; two membership changes of one run (the capacity check needs them in line); a request still waits behind a lesson save, which locks the **course** row `FOR UPDATE`
until D2 (A0-05). The 100-Group stop is a **warning only** (a refusal would change behaviour and needs an owner decision); the 3.4 s first check of a new Group is not addressed here.

## Tests

- `supabase/tests/lock-set-run.sql` (new, 52 checks, rolls back; registered after `group-move` and before `live-class`): pins each function's ordered lock statements through `prosrc` and the eleven grants, then checks behaviour
  (transfer to a lower and a higher Group, the refusals, schedule top-up when due and not due, the roster made once, attendance with a dated roster, the stale and finalized refusals, the suspension and capacity triggers).
- `scripts/run-locks-concurrency.cjs` (new race, the 24 proofs above) and `node --test scripts/run-locks.test.cjs` (9 static tests, no git, in `npm test`).
- Existing tests changed, and why:
  - `supabase/tests/legacy-exams-dropped.sql`: the md5 pins of `exam_materialize` and `exam_work` (both changed here).
  - `scripts/exams-concurrency.cjs`: three places asserted that a session move waits for an exam start's `FOR SHARE`. A start now holds `FOR KEY SHARE`, which a move does not wait for; the same checks (the opened window keeps its times, the try keeps its deadline) run without the wait.
  - `scripts/group-concurrency.cjs`: the materialization wait now happens only when a schedule is due, so the two tests make one due; the suspension test holds the run with a `staff` command (a one-off no longer takes the run).
  - `scripts/group-notification-concurrency.cjs`: the two reads of the same Group race only when a schedule is due, so it makes one due.
  - `scripts/student-move.test.cjs` is not edited; the runner's `SUITES` order changed so the suite still runs before `live-class` (its pin passes).
  - `supabase/tests/group-move.sql` is **not** edited.

## What the owner's chat checks on dev (after it applies the draft)

1. `select p.oid::regprocedure::text, md5(replace(pg_get_functiondef(p.oid),chr(13),'')) from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='private' and p.proname in ('group_command','materialize_group','snapshot_group_roster','live_class_open','enforce_capacity','group_enrollment_interval','student_administration','save_homework','homework_work','exam_work','exam_materialize') order by 1;` must equal the "after" column.
2. The grants are unchanged: `postgres` executes all eleven, `authenticated` also executes `exam_work`, `group_command`, `homework_work`, `live_class_open`, `save_homework` and `student_administration` (as `lock-set-run.sql` checks).
3. With two sessions: an attendance save held open in one Group does not hold up an attendance save in another Group of the run, a join request on a link, or a student's Group page; two saves in the same Group still queue.
4. Publish an exam in a run with more than 100 active Groups and read the database notice (none on dev has that many).
