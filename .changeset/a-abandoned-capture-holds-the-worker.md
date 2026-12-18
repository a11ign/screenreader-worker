---
"@a11ign/screenreader-worker": patch
---

An abandoned capture (a renderer over the memory limit, or the hard timeout) holds the worker busy until it has ended, so it can no longer drive the next capture's NVDA or end its browser. A request that arrives meanwhile gets the usual 429, and `/health` reports `busy: true` and `lastAbandoned` (`url`, `fault`, `waitedMs`, `settled`). When the capture's own hard timeout passes with the orphan still running, the worker logs it and stays busy until it ends. A capture that is not abandoned frees the worker as before. No `CAPTURE_PROTOCOL_VERSION` change: an abandoned capture still answers 500 with the same `fault` and `error`.
