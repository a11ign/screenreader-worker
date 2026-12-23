# A11-892: the census counts the headings and links the browser's tree holds, and the tab stops that can take focus

A `display: contents` or `<canvas>` fallback heading or link is now counted, a `visibility: hidden` or `collapse` one is not, tab stops leave out
both, and `opacity: 0` stays counted. Capture protocol 48. The new tests run in a real Chromium against its accessibility
tree and real Tab presses; they make no claim about NVDA.

The run must report 5 tests passed in the new file. A skip means there was no Chromium, and the block fails.

Acceptance:

```bash
pnpm install --frozen-lockfile
out=$(pnpm exec rstest run src/rendered-rule-chromium.test.ts 2>&1); status=$?
echo "$out"
[ "$status" -eq 0 ] && echo "$out" | grep -qE "VERDICT pass: 5 tests in 1 file|Tests 5 passed" && ! echo "$out" | grep -q "skipped)" &&
pnpm exec rstest run src/link-count-chromium.test.ts src/dom-census-expression.test.ts src/sweep-page-extent.test.ts src/structure-self-check.test.ts src/dialog-watch-wiring.test.ts src/sealed-modal-capture.test.ts
```
