---
"@a11ign/screenreader-worker": patch
---

A capture and its one local retry now share one hard timeout, so the worker answers before the fleet client stops waiting. A recoverable fault that comes after more than half the budget is no longer retried: the 500 answer carries that fault, its marks and a new `retrySkipped: { elapsedMs, remainingMs }` field.
