---
"@a11ign/screenreader-worker": patch
---

A capture whose Tab walk left the page puts the keyboard back before anything is pressed (A11-882). The walk ended in the browser's own controls, every later key went there, and a page with 12 form fields reported none. When the keyboard does not come back, `observed` says so.
