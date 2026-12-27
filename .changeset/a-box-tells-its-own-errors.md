---
"@a11ign/screenreader-worker": minor
---

`/health` tells the errors only the box knows as `recentErrors`, the newest 50 of `[{ id, at, kind, reader }]`: a reader or
browser that died or did not start, a crash of the server itself (read from the launcher's `server.log` at start) and a disk
under 5 GB free. They are kept in `box-errors.json` beside the log, at most 200, and hold no message or page address
(A11-1061). What a capture records is unchanged.
