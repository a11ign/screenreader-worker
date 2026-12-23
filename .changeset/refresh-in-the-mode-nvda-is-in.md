---
"@a11ign/screenreader-worker": patch
---

An `own` capture no longer leaves focus mode before NVDA's buffer refresh. The key is pressed in the mode NVDA is in, as with guidepup, so both start the read from the same place. The mode is still checked and corrected before each read-through.
