# Rules for UI changes

Short and checkable. Every pull request into `ui-base` follows them. The pull request template (`.github/pull_request_template.md`) asks
for each one. The background is in [README.md](README.md).

1. **UI only.**
   - Change nothing under `server/`, `supabase/`, `shared/contracts/` or `app/api/`.
   - Change nothing in `middleware.ts`, `next.config.js`, `infra/` or the dependencies in `package.json`. Ask MT first if you think you
     must.
   - Reading data the page already loads is fine. New data, a new page address or a new action needs a backend track from us. Ask.
   - `npm run check:boundaries` refuses server code that imports UI code, and API routes that do more than point at `server/http/`.

2. **Keep the hooks.**
   - `data-tour="…"` names are what the Helper's steps point at (`frontend/features/teacher-helper/steps.ts`).
   - Other `data-*` attributes (`data-teacher-home`, `data-bottom-tab`, `data-add-session`…) are what the harnesses and tests find
     things by.
   - If you move or rename one, update `steps.ts` and the tests in the **same** pull request. `scripts/helper.test.cjs` fails when a
     Helper step points at a target that no longer exists.
   - When you remove an element on purpose, remove its step too (a tour needs 2 to 5 steps), and say so in the pull request.

3. **Never weaken a test to make it pass.**
   - No deleted assertion, no skipped test, no looser match.
   - Change a test only when the screen deliberately changed, and say why in the pull request.

4. **Both languages, both looks, light and dark, phone and desktop, for every change.**
   - Arabic is right-to-left: logical CSS (start and end, not left and right), `<bdi dir="auto">` around user text.
   - Every new string goes in `frontend/locales/en.ts` and `frontend/locales/ar.ts`, with the same key and placeholders.
     `scripts/ui-hooks.test.cjs` checks this.
   - The Arabic must be real Arabic, not a word-for-word translation. Ask MT for the wording.

5. **Accessibility.**
   - Every control has a label (visible, or `aria-label`).
   - The focus ring stays visible.
   - Touch targets are at least 44 px; phone actions are 48 px.
   - `prefers-reduced-motion` is respected.
   - Colour contrast is at least WCAG AA in both themes. The harness `--matrix` measures targets and contrast.

6. **Teacher words only** on teacher screens: Course, Chapter, Lesson, Group, Session, Students. Never offering, enrolment, segment,
   organization, tenant, slug, program, stage, module, roster or membership. The full list is in [README.md](README.md#what-edulabs-is).

7. **Design components first.**
   - Use and extend `frontend/components/design/` and the `--d-` tokens in `frontend/styles/design-tokens.css`, instead of one-off
     styling or hard-coded colours.
   - A new shared component gets one line in the component table of [README.md](README.md#the-shared-parts).

8. **`npm run check` passes** before you open a pull request: tests, boundaries, typecheck and lint. Also run the browser harnesses for
   the screens you changed (`npm run ui:harness -- <name>`).
