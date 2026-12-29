---
"@a11ign/screenreader-worker": patch
---

After any probe the worker brings NVDA back to browse mode in the page's own document, also when the focus was left in a
frame or in the browser's own tab bar (A11-1112). It brings the page to the front, takes the focus out of the frame, and
only then presses NVDA+Space, once, where NVDA has no mode. An NVDA+F5 that reloaded the page is no longer read as focus
mode. Browse mode is not proven while a frame has the focus.
