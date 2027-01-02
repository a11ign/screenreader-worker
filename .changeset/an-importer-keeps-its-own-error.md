---
"@a11ign/screenreader-worker": patch
---

Importing the server no longer installs its fatal-error handler, so a test keeps its own error (A11-1258).
