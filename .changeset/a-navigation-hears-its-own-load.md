---
"@a11ign/screenreader-worker": patch
---

A navigation waits (up to 5 s) for `Page.enable` to be answered before it sends `Page.navigate`, so a page that loads quickly is no longer missed: no more 30 s `no Page.loadEventFired` with the wrong landing address when leaving a busy page. A browser that closes its DevTools connection fails at once with `CDP: the browser closed the connection` (`browser-lost` for a capture's own navigation, so it is retaken once), and the login's `Page.navigate` gets the navigation's 30 s rather than 15 s. No `CAPTURE_PROTOCOL_VERSION` change.
