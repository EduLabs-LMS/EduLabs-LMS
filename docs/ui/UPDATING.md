# Bringing in a new version of the teacher UI

The partner works on `teacher-ui-redesign`. We never edit or push that branch. This branch holds his work and ours together, joined by a real merge,
so git only asks about lines that both sides changed since the last time.

Last version brought in: `e7fe6b2` (2026-12-27). Update this line each time.

## Steps

```bash
git config rerere.enabled true      # once per clone: git repeats answers you already gave
git fetch origin teacher-ui-redesign
git merge --no-ff origin/teacher-ui-redesign      # never squash, rebase or cherry-pick: that loses the history the next merge needs
```

1. Settle the clashes with the table below. The rule for everything else: **his side decides how a teacher screen looks and is arranged; our side decides behaviour,
   data, permissions, security and server rules.** Never drop a check to fit a screen.
2. See what he touched outside his area. This must print nothing (docs/ui/RULES.md, rule 1); if it does, keep our version of those files and tell him:
   ```bash
   git diff --name-only HEAD...origin/teacher-ui-redesign -- server supabase app/api shared/contracts middleware.ts next.config.js infra package-lock.json
   ```
3. `node scripts/ui-pins.cjs` (the word files are pinned by their hash in `scripts/teacher-foundation.test.cjs`; this writes the new ones).
4. Run the checks below, then commit the merge.

## Files that usually clash, and who wins

| File | Who wins |
| --- | --- |
| `frontend/locales/en.ts`, `ar.ts` | His wording for a key both changed. Keep every key only we have. A key one side deleted stays only if code still uses it. |
| `frontend/features/teacher-groups/group-view.tsx`, `list-view.tsx` | His layout, with our small edits (next table). |
| `frontend/features/teacher-students/student-view.tsx`, `students-view.tsx`, `invite.tsx` | The same. |
| `frontend/features/teacher-reports/group-report.tsx` | The same. |
| `app/layout.tsx` | Ours. Take only style or look lines from his. No Clerk. |
| `package.json` | Ours. Keep `ui:harness` and `scripts/ui-hooks.test.cjs`; add a new test file of his to `test:files`. No new dependency without asking MT. |
| `README.md` | Ours. |
| `scripts/*.test.cjs` | His when it only describes a look he changed. Ours for behaviour and security: never delete or loosen one to make it pass. |

## Our small edits inside his files

Check that each one is still there after a merge. The code they call is in our own files.

| His file | Our edit | Why | Our code |
| --- | --- | --- | --- |
| `teacher-groups/group-view.tsx` | "Move to another Group" in the student's menu, its dialog and the line that says where the student went | Moving a student | `teacher-groups/move-student.tsx` |
| same | "Restore" on a cancelled Session (`RestoreSession`) | Undo a cancel | in the file |
| same | `<LeftStudents …>` under the student list | A student who moved, was removed or is suspended keeps a record that is reachable from the Group | `teacher-groups/left-students.tsx` |
| `teacher-groups/list-view.tsx` | `canCreate` hides both Create buttons | An assistant may not create a Group; the database refuses it | `shared/teacher-groups.ts` |
| `teacher-reports/group-report.tsx` | `Rows` is exported and shows Removed or Suspended | Used by `left-students.tsx` | |
| `teacher-students/student-view.tsx` | One read by id (`findRow`); the line that says which Group a reactivated student is back in | Long rosters; reactivating | |
| `teacher-students/students-view.tsx` | No "first N students" limit | The roster has no cap any more | `shared/teacher-students.ts` |
| `teacher-students/invite.tsx` | The database makes the link's secret | Security (A3-10) | |
| `teacher-attendance/attendance-view.tsx` | The pages of a long list are read together | Speed | |
| `teacher-course/lesson-editor.tsx` | `useLessonVideos(…)` once; `videos.has(part.id)` in `hasVideo` and around the link and file choices; `<LessonVideoCard …/>`; `<LessonVideoUpload …/>` instead of the MP4 button when `videos.enabled`; `videos.cancel(part.id)` when a part is deleted | A teacher's protected video ([LESSON-VIDEOS.md](../ai/LESSON-VIDEOS.md)) | `teacher-course/lesson-video.tsx` |
| `teacher-settings/notifications-section.tsx` | The switches come from `useOfferedEvents()` | Only someone who can answer tickets gets the ticket switch | `teacher-settings/offered-events.ts` |
| `styles/design-components.css` | `.d-dialog-footer--sticky` | Buttons stay visible in the tall Move dialog | |
| `app/layout.tsx` | Imports `student-join.css` | His sign-in card replaced the layout the student join page was built on | `frontend/styles/student-join.css` |

Put new connecting code in a file of its own and call it from his screen in one line.

## A clean merge can still be wrong

- **Removed code coming back.** Clerk, Prisma and the old exam system are gone. This must print only `shared/support.ts` (an old link check):
  `git grep -lE "@clerk|@prisma|uploadthing" -- app frontend server shared`
- **A button that disappeared.** Compare the `data-*` hooks before and after: `git diff HEAD^1 HEAD -- frontend | grep -oE '^-.*data-[a-z-]+'`. Ask him about anything a teacher can no longer reach.
- **A page that shares his styles.** The student join page, exams, homework, requests, Support and the live class use his `d-` styles and colours. Look at them too.

## Checks

```bash
npm run check
NEXT_PUBLIC_AUTH_BACKEND=firebase-staging npm run build      # with the public values infra/build-config.cjs lists; made-up ones are fine
```

The SQL tests are needed only if step 2 printed something. Arabic, looks and browser checks are the partner's.

## For the partner

Keep working on `teacher-ui-redesign` and push there as usual. To see the new features (Move to another Group, Restore and the rest) inside your screens, merge this
branch into yours once; later updates are then smaller for both sides.
