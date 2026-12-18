Closes A11-693

Before the first probe the worker presses Control+End, so the structure sweep's list starts from the document's end on every pass and does not depend on where the read-through stopped. A live region that updates during a sweep step (page 18107's rotating `aria-live="polite"` text) no longer replaces that step's element.

Acceptance:

```bash
pnpm exec rstest run src/probe-sequence-plan.test.ts src/probe-navigation-order.test.ts src/tab-probe-start-position.test.ts src/sweep-step.test.ts
```
