---
"@a11ign/screenreader-worker": patch
---

A kept NVDA that names the taskbar or desktop while the page's own window is in front is replaced with a fresh one, once, before the title is accepted (mark `staleScreenReader`, with the foreground probe's answer). When a capture is retried after a recoverable fault, the failed attempt's marks move from `diagnostics` to a new additive `earlierAttempts` field, so a reader of the first `documentReady` no longer reads the discarded attempt. No `CAPTURE_PROTOCOL_VERSION` change: no evidence field changes.
