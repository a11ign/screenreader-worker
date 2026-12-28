---
"@a11ign/screenreader-worker": patch
---

After a Tab walk that left the page, the window is brought to the front before the page is loaded again. Where the page then holds the keyboard and no key probe ran, `focusContext` starts on that load instead of loading the page a second time (A11-1046).
