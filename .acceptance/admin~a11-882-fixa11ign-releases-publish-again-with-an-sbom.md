# A11-882: the keyboard is put back after a Tab walk that leaves the page

A walk that ended `left-page` left the keyboard in the browser's toolbar, and every probe after it pressed there. The capture now loads the page again, or brings the window forward, before any key probe. When neither returns the keyboard, `observed` says so.

Acceptance:
```bash
pnpm exec rstest run src/press-last.test.ts src/browse-mode-guard.test.ts src/off-origin-activation.test.ts
```
