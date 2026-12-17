---
"@a11ign/screenreader-worker": patch
---

The wrong-window check now matches the page title's words as whole spoken words, so a capture of the taskbar, the console or the desktop is no longer passed for a page titled "Ask", "Lan" or "Gram". A page word may still end inside a spoken word when the 25-character prefix cut it, and may start where the word before it ended ("W 3C" carries "W3C").
