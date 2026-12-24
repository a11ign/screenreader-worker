# A11-943: the refresh key stays off the browser, and an empty reload is reported

Outside a browse-mode document NVDA has no script for NVDA+F5, so Edge took F5 and reloaded the page, and the last
probes of a capture of 18182 read an empty document. The key is now asked for before it is pressed and the document
checked after it, a reload succeeds only with tab stops that stand still, a page that stays empty is reported and not
walked, and the frozen guard forgets a replaced document's requests. The two Chromium files skip where no Chromium is.

Acceptance:

```bash
pnpm exec rstest run src/browse-buffer-refresh.test.ts src/refresh-key-wiring.test.ts src/walk-start-reload.test.ts src/press-last.test.ts src/sealed-modal-capture.test.ts src/empty-after-reload-chromium.test.ts src/frozen-page-cdp.test.ts
```
