---
"@a11ign/screenreader-worker": patch
---

guidepup's NVDA is asked for its mode with NVDA+Space and answers with its mode sound, in place of NVDA+F5: the question
never reaches the browser and does not wait for NVDA to stop speaking. A `browse-mode-not-proven` failure says why.
