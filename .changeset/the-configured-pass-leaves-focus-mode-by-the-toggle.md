---
"@a11ign/screenreader-worker": patch
---

The configured pass leaves focus mode by the same NVDA+Space it entered it with, and sends Escape only when NVDA may be in focus mode: once per focus move, never on landing by quick navigation, and not in the re-read after the submit (A11-852).
