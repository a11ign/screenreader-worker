# A11-1046, part of step 4 of 4: the proof and the times, and a browser notice is not taken for an answer

With our NVDA, the title and the current line come only
from speech a key's script made, and an add-on build that does not mark it is refused. No seed setting stopped Edge's notice. The box figures are in
`docs/clean-start-a11-1046.md`. The self-agreement gate waits for a release that holds this change.

Acceptance:

```bash
pnpm exec rstest run src/own-nvda src/own-nvda-build.test.ts scripts/clean-start-table
pnpm run typecheck
```
