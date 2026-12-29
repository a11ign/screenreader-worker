---
"@a11ign/screenreader-worker": patch
---

An `own` capture's key also waits while text is put in, taken out or changed in length before the line it reads: such a change
moves NVDA's place in the page, and links were passed over (18180).
