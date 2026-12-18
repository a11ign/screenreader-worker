A capture never types into the page: browse mode with focus out of any editable field is checked (and marked `browseModeCheck`) before every sweep, focus is read before every quick-navigation key and a sweep that cannot establish it is refused (`browseModeNotEstablished`) without pressing anything, and a trusted `input` on a text field outside a typing window fails the capture (`page-typed-into`).

Acceptance:

```bash
pnpm exec rstest run src/browse-mode-guard.test.ts src/sweep-browse-mode.test.ts src/browse-mode-guard-cdp.test.ts src/off-origin-activation.test.ts src/code-version.test.ts
# optional live check on the real page: A11Y_LIVE_PAGE=http://192.168.1.108:18150/ pnpm exec rstest run src/browse-mode-guard-cdp.test.ts
```
