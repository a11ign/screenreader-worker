---
"@a11ign/screenreader-worker": minor
---

The worker guards its capture browser's memory (A11-650). After every capture it closes the capture's tabs, and ends the browser when a capture-profile process is over `A11Y_RENDERER_LIMIT_MB` (2048) or the capture was abandoned. A watchdog fails a capture `renderer-over-limit` when one passes the limit mid-capture. `/health` gains `checks.freeMemory`: below `A11Y_FREE_MEMORY_FLOOR_MB` (1536) the worker is `ready: false` with the numbers in its reason, recovers before taking work, and refuses a capture it cannot make room for with a 503 `low-memory` (not a 429).
