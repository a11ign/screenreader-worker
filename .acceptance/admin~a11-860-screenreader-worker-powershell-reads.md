The shared PowerShell helper asks Windows PowerShell for UTF-8 output, so non-ASCII text read from a guest comes back as written (A11-860). The two callers that set the encoding themselves no longer do.

Real Windows PowerShell 5.1 is needed for the round trip: the block below skips it off Windows, and CI's `powershell-windows` job runs it. Captures on a real box are unchecked here: step 2 is the one-box smoke on the released version.

Acceptance:

```bash
pnpm exec rstest run src/powershell.test.ts src/own-nvda/lifecycle.test.ts src/desktop-dialogs.test.ts
pnpm run lint
pnpm run typecheck
# the setting lives in one place: fails when any other file under src/ names it
bash -c 'set -euo pipefail; if git grep -n OutputEncoding -- src ":!src/powershell.ts" ":!src/powershell.test.ts"; then exit 1; fi'
```
