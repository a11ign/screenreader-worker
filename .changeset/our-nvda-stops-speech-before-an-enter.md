---
"@a11ign/screenreader-worker": patch
---

Our own NVDA: before `act()` presses Enter it brings NVDA to silence as guidepup does (Control, `cancel`, 250 ms, again while anything is spoken), and logs the first phrase only if it came within 500 ms of the key. What is announced after a link is followed is then collected as guidepup collects it (A11-1012). The guidepup backend is unchanged.
