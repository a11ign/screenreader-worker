Refs A11-814

Step 2 of 13: the seam. `capture-setup.ts`'s exported `nvda` is now a `ScreenReaderSession` (the worker's own interface, 13 operations and `keyboardCommands`) with guidepup behind it, under the same method names. The call sites are unchanged. No box was used and no NVDA ran.

Acceptance:

```bash
pnpm install --frozen-lockfile
# the six scenarios, the three faulty adapters, the 13 operations, and the exported binding
pnpm exec rstest src/screen-reader-session.test.ts
# the call sites did not change, and guidepup is still loaded only on first use
git diff --quiet origin/main...HEAD -- src/capture-probes.ts
! grep -q "@guidepup/guidepup['\"]" src/guidepup-session.ts src/screen-reader-session.ts
pnpm exec rstest src/pure-graph.test.ts src/guidepup-lifecycle.test.ts src/code-version.test.ts
pnpm run typecheck
```
