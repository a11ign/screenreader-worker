---
"@a11ign/screenreader-worker": patch
---

The worker no longer presses NVDA+F5 where the browser would take it and reload the page (A11-943). A reload now succeeds only once the page holds tab stops that stand still; a page that stays empty is reported in `error` and `observed`, and the Tab walk and route-change probe are not run on it. The frozen-page guard forgets the requests of a replaced document. `CAPTURE_PROTOCOL_VERSION` is 54.
