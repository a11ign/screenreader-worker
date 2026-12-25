---
"@a11ign/screenreader-worker": patch
---

A capture with our own NVDA (A11-973) checks that NVDA is in the page's document before reading: without one it asks NVDA to take its focus again, and fails with the new fault `own-nvda-no-document` (retried once) when the focus stays outside the page. Its route probe presses Tab only once the document a link reloaded has arrived, and an Escape in browse mode waits up to 400 ms for the page to move the focus. New marks `documentFocus` and `routeDocument`. It needs a build of our NVDA whose add-on says `focusCommand`; an older one fails with `own-nvda-build-outdated`. guidepup's captures are unchanged. No `CAPTURE_PROTOCOL_VERSION` change.
