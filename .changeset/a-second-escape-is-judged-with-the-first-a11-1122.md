---
'@a11ign/screenreader-worker': patch
---

On a page whose live region never stops, the second of the dialog probe's two Escapes no longer records the page's own text as what Escape announced, and the live-text log is marked before the route probe's link can replace the document (A11-1122).
