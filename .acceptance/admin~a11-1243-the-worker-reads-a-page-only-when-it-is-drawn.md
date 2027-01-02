The worker reads a page once it is drawn, and presses no Escape that NVDA does not need (A11-1243, step 1 of 2).

Acceptance:

```bash
pnpm exec rstest run src/page-settle src/escape-in-browse-mode src/pre-walk src/refresh-before-sweeps src/refresh-key-wiring src/dialog-watch-wiring src/frozen-page.test src/document-focus
```
