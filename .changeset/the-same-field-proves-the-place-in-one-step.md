---
"@a11ign/screenreader-worker": patch
---

A sweep that loses its place a second time at the same item, to the same field, confirms it in one step instead of reading away and back. A page that focuses its field each time it is scrolled to the top no longer uses up the sends of one key, so the items beyond the field are listed. The focus read now names the element (`identity`, seen in the `browseModeCheck` mark).
