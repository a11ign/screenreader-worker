---
"@a11ign/screenreader-worker": patch
---

A Tab walk whose browser stops answering fails the capture as `browser-lost` and the worker retakes it once, instead of recording another window as the page's tab order.
