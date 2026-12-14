# Fix track 11: teacher websites, custom domains and the stage selector are off in V1 (A2b-10)

Branch `claude/fix-11-website-off` (from `claude/student-move-01` at `f04cac0`). Status: **done in the branch; migration applied on dev (2026-12-14), not merged**. The owner confirmed dev's grants before the apply
matched the brief, and that the sub-paths `/api/teacher/website/*` and `/api/student-academics/*` stay closed.
Nothing was applied to any hosted project, merged or deployed. Finding: **A2b-10** (FIX_LIST group 11). The owner's decision (2026-11-16):
teacher websites, custom domains and the student stage selector have no screen in V1, so their live surface is closed instead of fixing unused
code. **The code stays**: A2b-02 to A2b-05 and A2b-07 to A2b-09 stay "deferred, must be fixed before the feature returns".

## What was closed

### Routes (every mode, every method, before any sign-in check)

- `/t`, `/t/<anything>` (the site, a course page, `sitemap.xml`): 404, `Cache-Control: no-store`, `X-Robots-Tag: noindex, nofollow`, a plain
  body ("Not found").
- `/api/teacher/website` and `/api/student-academics` (and anything under them): 404 JSON `{"error":"Not found."}`, `Cache-Control: no-store`.
- Two locks, so one mistake cannot reopen them: `middleware.ts` answers first (like the retired exam runner, in Firebase staging mode and in the
  legacy sign-in mode), and the five route files answer the same 404 themselves for GET, POST, PUT, PATCH, DELETE, HEAD and OPTIONS and no
  longer import their handlers. Before, with Firebase staging on, the `/t` pages and both APIs passed through and were live.
- Left in the repository: `app/t/_render.tsx`, `server/http/website-editor.ts`, `server/http/student-academics.ts`, the services,
  `shared/public-website.ts`, `frontend/lib/website-editor.ts`, the selector component. One boundary exception: `scripts/check-boundaries.cjs` lets exactly `app/api/teacher/website/route.ts` and `app/api/student-academics/route.ts` answer themselves instead of delegating to `server/http/`, and only while they import nothing (comment names A2b-10; `website-off.test.cjs` covers it). No lint exception.
- `studentAcademicSelectionEnabled` stays `false`; `scripts/website-off.test.cjs` pins it and checks that no menu, link, Helper tour step,
  sitemap or fetch from a rendered screen names a closed route (the only files that do are the closed route files, the editor client and the
  selector that nothing renders, and the closed `/t` renderer).

### Database: migration `20261216120000_website_off.sql` (applied on dev 2026-12-14)

One transaction, only `revoke` statements and `notify pgrst,'reload schema'`. Revoked from `public`, `anon` and `authenticated`:

| Function | Kind | Was granted to |
| --- | --- | --- |
| `public.public_teacher_catalog(text,uuid,uuid,integer,uuid)` | invoker | anon, authenticated, service_role |
| `public.resolve_teacher_website(text)` | invoker | anon, authenticated, service_role |
| `public.public_teacher_asset(text,uuid)` | invoker | anon, authenticated, service_role |
| `website_public.catalog(text,uuid,uuid,integer,uuid)` | definer | anon, authenticated |
| `website_public.domain_lookup(text)` | definer | anon, authenticated |
| `website_public.asset(text,uuid)` | definer | anon, authenticated |
| `public.set_student_stage_preference(uuid,uuid,bigint)` | invoker | authenticated, service_role |
| `public.teacher_website_command(text,uuid,bigint,jsonb)` | invoker | authenticated, service_role |
| `private.set_student_stage_preference(uuid,uuid,bigint)` | definer body behind the stage preference | authenticated |
| `private.website_command(text,uuid,bigint,jsonb)` | definer body behind `teacher_website_command` | authenticated |

And `USAGE` on schema `website_public` from `public`, `anon`, `authenticated`.

- The two `private` definers are the bodies the invoker wrappers call as the caller, so `authenticated` held EXECUTE on them too; they are closed with the wrappers.
- Nothing else is touched: no function body, table, policy or other grant, and nothing is granted. `service_role` and `postgres` keep theirs.
  `public.review_website_resource` and `private.review_website_resource` were `service_role` only already and are left alone.
- Other functions only these features use that a client role can execute: none. The helper functions `private.website_hostname_allowed`
  (definer) and `private.website_text`, `website_config_valid` and `website_hostname_valid` are not executable by clients (checked on the
  migrated local database: after this migration the only `anon` or `authenticated` function privileges on `website_public`, and on
  `public`/`private` names containing website, domain, catalog or asset, are none). `academic_command`, `course_stage_classification`,
  `can_view_academic_*` belong to the teacher's academic programs, which stay on, and are not touched.
- `service_role` never had `USAGE` on `website_public` or `EXECUTE` on the `private` definers, so calling the `public` wrappers as `service_role`
  already failed inside before this migration. That is unchanged, and no grant is added.
- The demo seed does not call any of these functions (it only reads the website tables to refuse clearing a course on a published site).

### Grants to restore when the feature returns (also in the migration's header)

```sql
grant usage on schema website_public to anon,authenticated;
grant execute on function website_public.catalog(text,uuid,uuid,integer,uuid),website_public.domain_lookup(text),website_public.asset(text,uuid) to anon,authenticated;
grant execute on function public.public_teacher_catalog(text,uuid,uuid,integer,uuid),public.resolve_teacher_website(text),public.public_teacher_asset(text,uuid) to anon,authenticated;
grant execute on function private.website_command(text,uuid,bigint,jsonb),private.set_student_stage_preference(uuid,uuid,bigint) to authenticated;
grant execute on function public.teacher_website_command(text,uuid,bigint,jsonb),public.set_student_stage_preference(uuid,uuid,bigint) to authenticated;
```

Also restore the routes (the five route files re-export their handlers; remove the two middleware lines) and flip
`studentAcademicSelectionEnabled`, and fix the deferred A2b rows first.

## Tests

- `scripts/website-off.test.cjs` (15 tests, in `npm test` via `test:files`): the migration (LF, pinned, registered once, one transaction, only revokes and the
  notify, the function list exact, every signature exists in earlier migrations, the header's restore list names the same ten); the real
  `middleware.ts` in Firebase staging mode and in the other mode (every page and API path, headers, body, the sign-in handler never runs); the five
  route files for all seven methods; the handler modules still exist; the flag is false; nothing visible names a closed route.
- `supabase/tests/website-off.sql` (33 checks, registered in `SUITES` before `group-move`): `anon` and `authenticated` get 42501 on every
  revoked function; neither role nor PUBLIC holds EXECUTE or schema USAGE; `postgres` and `service_role` keep theirs and no grant was added; the
  review function and the teacher academics are untouched; the migration header's restore list, run in the transaction, brings back exactly the old
  grants and the public reads work again. Rolls back.
- Existing tests that called the functions as client roles keep testing the bodies: the four SQL suites (`teacher-websites`, `website-domains`,
  `academic-programs-stages`, `platform-admin-provisioning`) and the three race scripts (`website-concurrency`, `domain-concurrency`,
  `academic-programs-concurrency`) start by running the restore list (in the suite's own transaction, or in the script's throwaway clone). No
  check was deleted or weakened; the "anon cannot call commands" checks still hold because the restore never grants `anon` a command.
- Four existing JS tests changed (see the final report): `public-website` (middleware: the two `/t` paths now 404), `teacher-website-gate`
  (`/api/teacher/website` and `/t/...` now answer 404), `course-content-screen` and `teaching-space-name` (their regexes on the middleware
  line lost the `website|` word). `teacher-foundation` pins the two route files and four SQL suites by hash, in the existing pattern.

## What the owner's chat must check on dev (after applying the migration)

For each function, `select proacl from pg_proc where oid='<signature>'::regprocedure` must show **no `anon`, no `authenticated` and no
PUBLIC entry**:

| Function | Expected `proacl` after the apply |
| --- | --- |
| `public.public_teacher_catalog(text,uuid,uuid,integer,uuid)` | `postgres`, `service_role` |
| `public.resolve_teacher_website(text)` | `postgres`, `service_role` |
| `public.public_teacher_asset(text,uuid)` | `postgres`, `service_role` |
| `public.set_student_stage_preference(uuid,uuid,bigint)` | `postgres`, `service_role` |
| `public.teacher_website_command(text,uuid,bigint,jsonb)` | `postgres`, `service_role` |
| `website_public.catalog(text,uuid,uuid,integer,uuid)` | `postgres` only (it listed none for `service_role` before) |
| `website_public.domain_lookup(text)` | `postgres` only |
| `website_public.asset(text,uuid)` | `postgres` only |
| `private.set_student_stage_preference(uuid,uuid,bigint)` | `postgres` only |
| `private.website_command(text,uuid,bigint,jsonb)` | `postgres` only |

And: `has_schema_privilege('anon','website_public','usage')` and the same for `authenticated` are `false`; `public.review_website_resource(...)`
is still `service_role` only. If dev's `proacl` already differs from the table's "Was granted to" column, say so before applying.

Then, over HTTP: `/t/<any-slug>`, `/t/<slug>/courses/<id>`, `/t/<slug>/sitemap.xml` answer 404 with `no-store` and `noindex, nofollow`;
`/api/teacher/website` and `/api/student-academics` answer 404 JSON, signed in or not; the student Self Learning page and the teacher Settings
pages work as before; the teacher academic programs (`/api/teacher/academics`) still work.
