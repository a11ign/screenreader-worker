Closes A11-867

The dialog watch now sees dialogs inside the page's frames, same-site and cross-site: a DevTools session beside the top document's watch installs the same page-side rules in every frame (`src/dialog-frame-watch.ts`). The `DialogEvent` shape is unchanged. The tests drive a real Chromium with `--site-per-process` and skip, saying so, where none can start: read the run for skips.

Acceptance:

```bash
pnpm exec rstest run dialog-frame-watch dialog-watch
pnpm run typecheck
git diff --exit-code origin/main...HEAD -- src/capture-events.ts
```
