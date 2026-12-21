---
"@a11ign/screenreader-worker": minor
---

The worker drives NVDA through guidepup 0.41.1 (NVDA 2026.3.2), which fixes GHSA-pgj9-93hp-rgjq and GHSA-39p5-r5x9-2v8x and keeps the speech relay on loopback with a key for each session. Node 24 or later is now required. `/health.screenReader` reports the last start or spoken probe instead of an open port, and `/diagnostics` redacts the relay key and certificate fingerprint.
