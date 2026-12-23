---
"@a11ign/screenreader-worker": patch
---

After the dialog, arrow and typing probes, NVDA must prove it is back in browse mode, or the capture fails with
`browse-mode-not-proven` before any further key (A11-913). The focus read before a quick-navigation key waits for a
smooth scroll to come to rest, at most 1.5 s.
