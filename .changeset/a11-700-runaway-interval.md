---
"@a11ign/screenreader-worker": patch
---

A frozen-page capture no longer lets a page's own runaway `setInterval` take the renderer past the 2048 MB limit (A11-700). Dev page 18115 re-armed an interval of the same function on every tick, so its live timers doubled each second and the renderer grew about 90 MB/s with a flat JS heap. The frozen prelude now holds at most 8 live intervals of one callback; a page that arms a few is untouched. Each watchdog tick also records a `rendererMemory` mark (`largestMb`, `processType`, `processCount`; `atMs` is the server's, capture-relative) in the capture's diagnostics. The limit's default is unchanged. No `CAPTURE_PROTOCOL_VERSION` change.
