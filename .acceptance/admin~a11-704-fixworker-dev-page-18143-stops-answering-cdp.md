# A11-704 step 1: a JavaScript dialog never holds a frozen capture; an unresponsive page fails with a named cause

Frozen-page mode answers every JavaScript dialog (alert/confirm/prompt accepted, beforeunload dismissed) and marks it `pageJavaScriptDialog`. A guard call the page does not answer fails the capture `page-unresponsive` with its cause, instead of `CDP: no reply to <method>`.

Acceptance:
```bash
pnpm exec rstest run src/frozen-page.test.ts src/frozen-page-unresponsive-cdp.test.ts
```

Result: pass. On the base `frozen-page.ts` the confirm test fails with `CDP: no reply to Runtime.evaluate`.

Partial: step 1 of 2: the trial on 18143 needs this release.
