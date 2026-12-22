The page census counts only the links a visitor can meet, by the rule the heading count already uses: rendered and not in an `[inert]` subtree (A11-848).
A page whose only links are hidden is no longer failed as `structure-sweeps-skipped`. The capture protocol is 45.

The real-Chromium tests skip, with a reason, where no Chromium starts: the run must show them passing, not skipped (`npx playwright install chromium`).

Acceptance:

```bash
bash -c 'set -euo pipefail; pnpm install --frozen-lockfile; pnpm exec rstest run src/link-count-chromium.test.ts src/dom-census-expression.test.ts src/structure-self-check.test.ts src/sweep-page-extent.test.ts src/dialog-watch-wiring.test.ts'
bash -c 'set -euo pipefail; grep -q "CAPTURE_PROTOCOL_VERSION = 45" src/protocol-version.ts'
```
