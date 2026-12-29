---
"@a11ign/screenreader-worker": patch
---

Our NVDA counts speech that comes late for the key it answers: a key logged `""` takes what NVDA says before the next
key, however long after (A11-1133). A press that cannot be settled is recorded as not measured, never `""`. Protocol 68.
