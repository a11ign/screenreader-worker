The configured pass leaves focus mode with the NVDA+Space it entered it with and sends Escape only when NVDA may be in focus mode (A11-852). On the four `escape-closes-panel` page shapes, against a fake NVDA that follows NVDA's own mode rules, both fields are filled, the form is submitted, the walk types nothing and no Escape reaches the page. Real NVDA is step 2 of the plan and is not checked here.

Acceptance:

```bash
pnpm exec rstest run src/configured-*.test.ts src/browse-mode-guard.test.ts src/probe-browse-mode-restore.test.ts
pnpm run typecheck
```
