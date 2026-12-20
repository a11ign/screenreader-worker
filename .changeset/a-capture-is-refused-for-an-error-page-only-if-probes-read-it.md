---
"@a11ign/screenreader-worker": patch
---

A capture is refused for an error page only if the probes read it (A11-760). The end check (`failIfEndedOnErrorPage`, A11-750) now runs right before the route probe, the point `refuseForeignWindow` already uses, instead of after every probe (a page script that moves the window after the route probe is no longer refused): the route probe leaves the page on purpose, and its 404 or blocked target refused 17 captures of 0.23.5 after every channel had read the served page. The `endDocument` mark gains `at: "beforeRouteChange"`. `focusReveal` is also held on a capture that began with a modal dialog open (`focusReveal: { skipped: "dialogAtStart", dialog }`), decided before its deadline, so two passes of one build walk the same page (18114's "Item added to your cart"). No change to the budgets or `CAPTURE_PROTOCOL_VERSION`.
