---
"@a11ign/screenreader-worker": patch
---

Frozen-page mode renders frames while the page's clock is held, so the screen reader and the focus report see the page again (A11-707). Since 0.22.0 the held clock stopped the page's frames, and Chromium sends accessibility updates to the browser (what NVDA reads) at a frame: every capture failed with `reportFocus timed out` or `NVDA read "" rather than the page`. A pump now asks for one one-pixel frame every 100 ms of wall time while time is held; a frame moves no virtual time, so the page's clock is as deterministic as before. A `frozenPageFrames` mark records `frames`, `frameErrors` and `pumpMs`. No `CAPTURE_PROTOCOL_VERSION` change.
