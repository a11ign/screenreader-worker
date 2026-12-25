# A11-973 step 2: our NVDA gets its document or says why not, and two keys stop outrunning the page

Against the fake add-on. Our NVDA without a document takes its focus again or fails `own-nvda-no-document`; the route
probe's Tab waits for a reloaded document; a browse-mode Escape waits up to 400 ms for the page's focus. guidepup gets no
new call, wait or mark.

Acceptance:

```bash
pnpm exec rstest run src/document-focus.test.ts src/route-document.test.ts src/own-nvda src/worker-recovery.test.ts src/sealed-modal-capture.test.ts src/start-dialog-stays-open.test.ts
pnpm run typecheck
```
