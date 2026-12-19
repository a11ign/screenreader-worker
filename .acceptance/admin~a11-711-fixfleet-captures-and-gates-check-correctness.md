Step 2 of 3 of A11-711. The worker fails a capture whose page has headings or links but whose structure sweeps were all skipped (`browseModeNotEstablished`) or whose structure is empty, with the fault `structure-sweeps-skipped`; it marks `structureSelfCheck` on every capture. The one-box smoke in `CLAUDE.md` also requires the correctness report to read `CORRECTNESS: ok`.

Acceptance:

```bash
bash -c 'set -euo pipefail; pnpm exec rstest run src/structure-self-check.test.ts src/structure-self-check-is-wired.test.ts'
bash -c 'set -euo pipefail; grep -q "CORRECTNESS: ok" CLAUDE.md && grep -q "structure-sweeps-skipped" src/capture-faults.ts'
```
