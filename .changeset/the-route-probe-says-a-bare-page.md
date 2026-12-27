---
"@a11ign/screenreader-worker": patch
---

The route-change probe no longer records a bare page as a page with no link. Where the page holds no tab stop and the load held some, it presses no link key and `observed.routeChange` says `asked: false` with both numbers.
