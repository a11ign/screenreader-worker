---
"@a11ign/screenreader-worker": patch
---

A login with a one-time code types only codes of the worker's own (odd) time windows, and never one window twice, so it no longer sends the code the CLI's login sent at the same moment. It can wait up to about 35 s for its window (about 60 s after a code it has just typed), which the 90 s login budget does not count; the wait comes out of the capture's own budget instead. With `A11Y_WORKER_AUTH_TRAIL_FILE` set, every login loop is written to that file, with no typed value (A11-61).
