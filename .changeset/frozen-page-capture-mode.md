---
"@a11ign/screenreader-worker": minor
---

A capture request may carry `frozenPage` (`{}`, or `{ "clock": "<ISO instant>" }`) to capture a frozen copy of a page so that two captures of it are identical. The worker starts Edge on a blank page with every host but the page's own unresolvable, blocks and records any other request (IP literals too), fixes `Date` until the page has loaded and seeds `Math.random`, `crypto.getRandomValues` and `crypto.randomUUID` before the page's scripts run, forces the clean start, and waits for network idle and a scroll pass before the first read. The capture records `frozenPage` and `frozenPageBlocked` marks. A request that also carries `auth` is refused with a 400. Without `frozenPage` a capture is unchanged, and `CAPTURE_PROTOCOL_VERSION` does not move.
