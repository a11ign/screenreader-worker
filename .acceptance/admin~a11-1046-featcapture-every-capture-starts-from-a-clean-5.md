# A11-1046, step 3: one page load fewer, and our NVDA's add-on must say which API it reads through

After a Tab walk that left the page, `focusContext` starts on the load that gave the keyboard back. An add-on whose
`hello` lacks `documentApi` is refused. No capture was made on a box.

Acceptance:

```bash
pnpm exec rstest run src/press-last src/own-nvda src/document-focus src/buffer-quiet src/dialog-watch-wiring src/frozen-page.test
pnpm run typecheck
```
