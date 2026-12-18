Refs A11-693

Before the first probe the worker presses Control+End, so the structure sweep's list starts from the document's end on every pass and does not depend on where the read-through stopped.

Acceptance:

```bash
pnpm exec rstest run src/probe-sequence-plan.test.ts src/probe-navigation-order.test.ts src/tab-probe-start-position.test.ts
```
