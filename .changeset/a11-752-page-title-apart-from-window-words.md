---
"@a11ign/screenreader-worker": patch
---

The `documentReady` mark gains `pageTitle`, the spoken title without the browser's window words (` and 1 more page`, ` - Profile 1`, ` - Microsoft Edge`); it is absent when the spoken title does not end in a browser's name. `title` stays as NVDA spoke it. A `pageTargets` mark follows with how many page tabs the browser listed and each one's `url` and `attached`, or `unreadable` with the reason (A11-752).
