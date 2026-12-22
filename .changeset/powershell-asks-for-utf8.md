---
"@a11ign/screenreader-worker": patch
---

The shared PowerShell helper asks Windows PowerShell for UTF-8 output, so a window title, a dialog's text or a path that is not ASCII is no longer returned with replacement characters (A11-860).
