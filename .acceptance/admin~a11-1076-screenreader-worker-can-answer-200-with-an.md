# A11-1076 and A11-1073: a capture that read nothing of its page fails

An empty or title-only read is `page-not-read` where the browser has content, and a page that never drew is
`page-never-drew`; both are tried once more. No fleet job. The Chromium tests need a Chromium, and say so when they skip.

Acceptance:

```bash
pnpm exec rstest run src/page-not-read src/page-content-chromium src/sealed-modal-capture src/navigate-acknowledged src/walk-start-reload src/worker-recovery src/earlier-attempts-run-capture src/js-dialog-watch-openers src/worker-files src/frozen-page.test src/dialog-watch-wiring
pnpm run typecheck
```
