<!-- UI pull requests go into `ui-base`. The rules: docs/ui/RULES.md. One screen or one shared part per pull request. -->

## What changed

<!-- The screen or shared part, and what a teacher or student now sees differently. -->

## Screenshots

<!-- Before and after. `npm run ui:harness -- <name> --matrix` writes every combination to .local/design-screens/<screen>/. -->

- [ ] English and Arabic (right-to-left)
- [ ] Classic and New look
- [ ] Light and dark
- [ ] Phone and desktop

## Checklist (docs/ui/RULES.md)

- [ ] **UI only:** no file under `server/`, `supabase/`, `shared/contracts/` or `app/api/`; no change to `middleware.ts`,
      `next.config.js`, `infra/` or `package.json` dependencies
- [ ] **Hooks:** every `data-tour` and `data-*` hook kept, or moved together with `frontend/features/teacher-helper/steps.ts` and the
      tests (list any you moved or removed below)
- [ ] **No weakened test:** no deleted assertion, skipped test or looser match; any changed test is explained below
- [ ] **Strings** in `frontend/locales/en.ts` and `frontend/locales/ar.ts`, same key and placeholders; Arabic wording checked with MT
- [ ] **Accessibility:** labels, visible focus, targets at least 44 px (48 px for phone actions), reduced motion, AA contrast in both themes
- [ ] **Teacher words only** on teacher screens
- [ ] **Design components** and `--d-` tokens used; any new shared component added to the table in `docs/ui/README.md`
- [ ] `npm run check` is green
- [ ] Browser harnesses run for the changed screens: <!-- which ones, and the result -->

## Hooks moved or removed, tests changed, and why

<!-- "None", or each one with its reason. -->
