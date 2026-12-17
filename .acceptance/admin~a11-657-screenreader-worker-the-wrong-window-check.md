The wrong-window gate matches the page title's words as whole spoken words, so "taskbar", "blank" and "Program Manager" no longer carry the page titles "Ask", "Lan" and "Gram" (A11-657). The 25-character prefix cut and "W 3C" = "W3C" still match.

Acceptance:

```bash
pnpm install --frozen-lockfile
# the three reported false matches are refused, the gate faults on "Taskbar"/"Ask", and every existing case still passes
pnpm exec rstest run src/capture-pure.test.ts
pnpm run typecheck
pnpm exec eslint src/capture-pure.ts src/capture-pure.test.ts
```
