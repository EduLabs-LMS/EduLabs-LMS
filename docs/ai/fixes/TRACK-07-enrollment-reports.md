# Fix track 7: enrollment and report rules (A3-03, A3-04, A3-08, A3-09, A3-10, A3-11, A8-01, A8-03, A8-05, A8-06)

Branch `claude/fix-07-enrollment-reports` (from `claude/fix-06-time-limits-fanout` at `4e67f80`). Status: **fixed in branch, awaiting dev; the migration is a draft, not applied
anywhere except the local test database the SQL runner builds, not merged**. FIX_LIST group 7. Every decision is the one recorded in `docs/ai/audit/FIX_LIST.md`
(A3-03, A3-04, A3-11: 2026-11-16; A8-03, A8-05: 2026-11-23).

## What the migration does: `20261221120000_enrollment_reports.sql` (DRAFT)

One transaction, LF, `-text` in `.gitattributes`, one new line in `scripts/migrations.sha256`. No earlier migration is edited: `git diff 4e67f80 HEAD --stat -- supabase/migrations` shows only the
new file. In order:

1. **Periods** (private only): the table `private.enrollment_periods` (one row per stretch in which an enrollment counted: status `active` or `completed`; row level security on, no
   policy, nothing granted to a client role), the trigger function `private.enrollment_periods_track()` (security definer, `search_path=''`, no execute for client roles; trigger
   `enrollment_periods_track` after insert and after update of `status`, `expires_at`, `enrolled_at` on `public.enrollments`; it takes no lock), and a backfill: the first period of every
   existing enrollment starts at its first enrollment date (for a student suspended and reactivated before this migration the first date is read from the audit row of the first
   reactivation, which kept the date that was overwritten), and earlier suspensions and reactivations in `enrollment_audit` become closed gaps.
2. **`public.enrollment_requests.asked_at`** and a column grant: `authenticated` can read `id, offering_id, user_id, status, version, created_at, updated_at, asked_at` and nothing else (A3-11:
   no `reason`, `reviewed_by`, `reviewed_at`). `private.student_admin_refusals` (a private table of refused calls, for the rate limit).
3. **`private.student_administration`** replaced (starting from track E's definition, `lock_timeout` set again at the end, see below).
4. **Eight report functions replaced**, each starting from the latest definition: `report_sessions`, `report_homework`, `report_exams` (the six-argument ones), `report_stats` (seven
   arguments), `report_groups`, `report_group`, `report_attention`, `report_student`. `report_moved_out` (track M) and the three-argument wrappers are not touched.
5. `alter function private.student_administration(text,uuid,uuid,bigint,uuid,jsonb) set lock_timeout = '3s'` (a `create or replace` drops the SET clause that track E put on it; it is the
   only one of E's 70 functions this migration replaces; `time-limits-fanout.sql` still passes with 30 checks). The report functions were not on E's list.

## The findings

**A3-04 + A8-01: suspend then reactivate.** `enrolled_at` is no longer overwritten. `enrollment_periods_track` closes a period when the student is suspended or removed and opens
a new one on reactivation, and notes the Group the student left. On reactivation the function brings the student back to that Group if it exists, is active and has room, otherwise
they have no Group; the answer carries `group: {status: 'returned' | 'none' | 'archived' | 'full', groupId, groupName}` and a `group_audit` row `reactivate_return` is written. The screen shows
one line. The reports read the periods, not `enrolled_at`. Test: `enrollment-reports.sql` suspends and reactivates a student and the student page still lists the earlier homework
and exams (and the attendance).

**A8-05: removed and suspended students.** An item counts for a student only inside one of their periods (a session before the first period, or one of a person with no enrollment, still
counts as before: the lenient session rule, so a student whose `enrolled_at` was moved by hand is not emptied). Nothing after removal and nothing during a suspension counts: no absences,
no missing homework, no absent exams. `report_group` lists them with `status` (`active`, `suspended`, `removed`) and `report_student` carries `status` and accepts a cancelled
(removed) enrollment, so run staff open a removed student's page, read-only (the page's write buttons already depend on the enrollment).

**A8-03: open homework.** A homework's figure counts everyone it was given to, also before the deadline. Open and not handed in is "not yet" (`open`), never "missing"; "missing"
starts after the deadline plus the A5-12 grace as before.

**A8-06: Missed N.** `report_attention` rows carry `missedByGroup: [{id, name, n}]` (the same miss rule as the Group pages, grouped by the Group each miss belongs to); the sum is the
"Missed N" in `reasons`. Track M's `report_moved_out` rule is untouched and `group-move` (82) and `reports` pass.

**A3-03: ask again.** A rejected student sending the same link again: the request goes back to `pending` (version + 1, reason and review fields cleared, `asked_at` set). Approve is allowed
on a rejected request; reject needs a pending one (`PT409 Request already decided`).

**A3-09: refusals before locks.** `can_manage_offering`, the replay check, the rate limit and the cheap refusals (`42501 Instructor required`, `23514 Unknown action`, `23514 Invalid link`,
`23514 Course must be published`, wrong link type, `42501 Enrollment unavailable`, `23514 Contact teacher about existing enrollment`) are decided before the first lock, and the
replay and rate checks run again under the lock. **Refused calls count toward the hourly limit** (2000 for managers, 100 otherwise): a raised exception rolls its own row back, so the app
asks for a non-raising answer (`p_data.softRefusal = true`, `server/services/student-administration.ts`) and gets `{refused: true, code, message}`, which the service turns back into the same
error and status. A direct caller still gets the exception (cheap, uncounted). D1's lock modes are kept (run row `FOR NO KEY UPDATE`, then the Group).

**A3-10: link.** Refused unless the course is published (`23514 Course must be published`). The database makes the secret (two `gen_random_uuid()`, 244 random bits), saves only its hash, and
returns `{id, token}` once; a replay of the same request returns `{id}`. A client that still sends a `token` gets `23514 Invalid link`.

**A3-11: reason.** `mine` no longer returns `reason`, and the student cannot select it or `reviewed_by` (column grant). The page shows "Your teacher did not approve this request."

**A3-08: students beyond 1,000.** A `student` read by id (`{manage, row}`) and keyset paging by `(name, id)` (`afterName`, `afterId`, page 0 only). The 1,000 cap and the "truncated" notice are gone.

## Deploying it (order matters)

Migration, server and the screens go out together: the new server sends no link token and asks for refusals as answers, the new database refuses a client token.
Old server + new migration: creating a link fails (`Invalid link`). New server + old database: the link has no token to show.

## Proof (the same probe or race on the parent `4e67f80`, then on this branch)

| Finding | Before (parent) | After |
| --- | --- | --- |
| A8-01 | student with 4 homework: `{done 1, given 4, missing 3}`; after suspend and reactivate `{0, 0, 0}`, `enrolled_at` moved, no Group | unchanged by the round trip; `enrollment-reports` pins it |
| A3-04 | reactivated student has no Group | returned to the former Group; full, archived and none each answer their status |
| A8-05 | a removed student's page: `42501 Student unavailable`; a suspended student's gap counted (4 missing) | page opens with `status`; after-removal and suspension items do not count; before-items unchanged |
| A8-03 | whole-course homework `given 4` (open one left out); student c `given 4, missing 4` | `given 5`; the open one is "not yet" |
| A8-06 | m (moved Group) row: `missed_sessions n=3`, no breakdown | `missedByGroup` splits the 3 by Group and agrees with the Group pages |
| A3-03 | k asks again: answered `rejected`; approve of a rejected row: `PT409` | `pending`; approve works |
| A3-10 | a client token and a draft course both accepted | draft refused; token made in the database; client token refused |
| A3-11 | `mine` returns `reason`; `select reason` works | no `reason`; column select refused |
| A3-09 (`scripts/enrollment-reports-concurrency.cjs`) | ER.1: a refused assistant WAITED 723 ms behind a held run lock, then `42501`; ER.3a: reactivated student not back in the Group | ER.1: no wait, 27-30 ms; ER.2 (control, a second teacher) WAITED 736 ms; ER.3a/3b (reactivation against a Group edit, both orders) WAITED 712 / 714 ms and no deadlock (40P01) |

## Existing tests changed, and why

- `supabase/tests/student-administration.sql` (80 checks): link calls take the token the function returns; the "repeat request does not reset" check is now A3-03.
- `supabase/tests/demo-students-screen.sql`: the link call sends no token and uses the one in the answer.
- `supabase/tests/lock-set-run.sql`: the pinned lock order gains a trailing `no key update` (the former Group of a reactivated student), with the reason in the label. **A pin moved.**
- `supabase/tests/reports.sql` (A8-03): whole-course homework `given` 6; `g4` summary `given` 2 and pct 25; student `given` 2.
- `supabase/tests/reports-scope.sql`: after the fixture is built (it inserts with triggers off) it inserts the periods the trigger would have made; the `_before` reference copies take the intended new keys
  (`status`, `enrollment_state`, `missedByGroup`, open homework counted as given). Same compared counts as before, `first_difference` null.
- Race scripts `student-administration-concurrency`, `time-limits-concurrency`, `run-locks-concurrency`, `content-locks-concurrency`: the link token comes from the answer.
- `scripts/exam-sql-local.cjs`: suite `enrollment-reports` (before `live-class`) and race `enrollment-reports-concurrency` registered. `content-locks.test.cjs`, `run-locks.test.cjs`, `time-limits.test.cjs`:
  the pinned runner lists allow the new entries; `time-limits.test.cjs` also lets later migrations follow the newest one.
- `scripts/teacher-students.test.cjs`, `student-administration.test.cjs`, `swr-cache.test.cjs` (`READS` has `student`), `teacher-invitation.test.cjs` (the empty `git diff` of the contract became a pin of the baseline plus the
  six pairs above), `teacher-foundation.test.cjs` (a `track07` hash pin of `server/services/student-administration.ts`, `shared/contracts/student-administration.ts`,
  `supabase/tests/student-administration.sql`, superseding the Track 06 pin of the SQL suite).
- Browser harnesses (not in `npm test`; **not run here**, they need a Firebase-mode build): `student-access-browser.cjs` (no reason shown), `teacher-students-browser.cjs` and `teacher-reports-browser.cjs` (the mock serves `student`,
  the keyset cursor and a server-made link token). `scripts/reports-scope-proof.cjs` (a manual proof, not in `npm test`) builds its fixture without periods and needs the same backfill if it is run again.

## Functions changed (md5 of `pg_get_functiondef` with CR removed, keyed on the signature)

| Function | Before (`4e67f80`) | After |
| --- | --- | --- |
| `private.student_administration(text,uuid,uuid,bigint,uuid,jsonb)` | `919b64d00a0d22e26ef91b030a8bf676` | `4f6b871b26d768d3e666e890d5c48950` (`lock_timeout=3s` kept) |
| `private.report_sessions(uuid[],timestamptz,timestamptz,uuid[],uuid,boolean)` | `a3a19115ea6b243ec9e38994748459f5` | `67d3e89fc52af3a389c725277beeeab2` |
| `private.report_homework(uuid[],timestamptz,timestamptz,uuid[],uuid,boolean)` | `a778f1da1db59a8b9781bcf8a3a50d38` | `77e80b840db805579694b264d9e3e091` |
| `private.report_exams(uuid[],timestamptz,timestamptz,uuid[],uuid,boolean)` | `d4e71a6b43bcd48f123d825aaa64cf89` | `00ec8e25577ad3b2881f864b7fe96fea` |
| `private.report_stats(uuid[],timestamptz,timestamptz,boolean,uuid[],uuid,boolean)` | `a942860a1d4a2e3e286c10e129a5df6d` | `d90867677d95ab76bcc8f8a377681842` |
| `private.report_groups(uuid[])` | `31d0eb0c19ac10a6d4c63d0561d2cd32` | `1479fae038aef0f40e7029d918048161` |
| `private.report_group(uuid,text)` | `d9eaa1500085f668ba0b8a00f83f0d74` | `cf3ae4bbddcb2b3a6344801b39e751e8` |
| `private.report_attention(uuid,integer)` | `8da5448a6ab37ea330cf7d9c41342ffb` | `011dd9a64a359e5ebd2d818b9f841c34` |
| `private.report_student(uuid,uuid,text)` | `8bb75eabeef979b153109d3d96ba0ad8` | `cda4627a54b35ae749a22aa0e597168c` |
| `private.enrollment_periods_track()` (new) | none | `4e27577a5642a9880267c3183de27de9` |

No test pins any of these md5 values.

## Strings and buttons for the partner (teacher screens are theirs)

Added (English and Arabic): `join.ask_again` (a button "Ask again" on the join page, `data-access-action="request-again"`), `ts.student.group_returned`, `ts.student.group_none`, `ts.student.group_full`,
`ts.student.group_archived` (one line on the student page after Reactivate, `data-reactivate-group`), `rp.missed_by_group` (a line under the reasons on the Students "Needs attention" rows, `data-missed-by-group`),
`rp.state.removed`, `rp.state.suspended` (a label after the name in the Group report's rows, `data-enrollment-state`). Changed: `join.rejected` ("Your teacher did not approve this request."). Removed:
`ts.students.truncated`, `access.reason`. **Not built:** an Approve button on a rejected row of the requests list (the database and the `requests` read's `rejected` filter are ready), and a read-only
look for a removed student's page beyond what the existing page shows.

## What the owner's chat does outside the repository

Review the draft; apply it on dev with the server and screens of this branch (one release); then check on dev:
1. Suspend a student with homework and exams, reactivate: the student page still lists them; the date shown is the first enrollment date; the answer says which Group they returned to (try a full and an archived Group).
2. A suspended student's Group row says Suspended and nothing after the suspension counts; a removed student's page opens read-only.
3. An open homework shows "N of M handed in" rising, and a student who has not handed in is not "missing" before the deadline plus grace.
4. A student who changed Group: Missed N on the Students screen lists each Group's share and agrees with the two Group pages.
5. A rejected student opens the same link and sees "Ask again"; the teacher sees the request pending again.
6. Create a link for a draft course: refused. For a published one: the link works and the page sent no secret.
7. A student's network tab for their requests shows no `reason`.
8. An assistant who may not manage a course gets the refusal at once while a teacher holds a long action (no 700 ms wait).

## Questions for the owner

- **A3-09 counting.** Refused calls are counted for calls from the app (a non-raising answer); a direct database caller's refusals are cheap but uncounted. The 100 an hour for non-managers now includes refusals. OK?
- **A3-10.** A client-chosen token is refused (`Invalid link`) rather than ignored. Prefer ignoring?
- **Sessions of a student with no period** still count (lenient rule). Prefer strict (no period, no count)? It would empty a student whose `enrolled_at` was edited by hand.
- **Rejected requests row with Approve** is partner work; confirm.
