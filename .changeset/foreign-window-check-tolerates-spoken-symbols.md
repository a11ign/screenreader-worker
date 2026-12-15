---
"@a11ign/screenreader-worker": patch
---

A capture of a page whose title NVDA says differently ("GOV.UK" is spoken as "GOV dot UK") no longer runs the Windows foreground-window probe on arrival and again after the evidence. Extra spoken words are allowed only where the page title has a symbol, so "Microsoft 365 Copilot" still does not pass for a page titled "Microsoft Copilot".
