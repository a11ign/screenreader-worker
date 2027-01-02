# A list whose only item sits under the caret is read, and a hidden modal is not an open one

A form-field or landmark sweep that found nothing where the page may hold one is walked from the top; a page that is one
heading, link or graphic lists it from NVDA's line; a `visibility: hidden` `aria-modal` element is not an open modal.
Protocol 74. The eight other parts of A11-1250 are in `docs/only-item-under-the-caret-a11-1250.md`.

Step 1 of 2. Unchecked until a release is on a box: what a real NVDA reads on these pages.

Acceptance:

```bash
npx rstest run src/only-item-under-the-caret.test.ts src/hidden-modal-chromium.test.ts src/start-dialog-stays-open.test.ts src/dialog-at-start.test.ts src/sweep-walk-plan.test.ts src/sweep-budget.test.ts src/sweep-walk.test.ts src/sweep-first-element.test.ts src/code-version.test.ts
```
