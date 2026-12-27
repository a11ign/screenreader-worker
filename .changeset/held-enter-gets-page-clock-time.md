---
"@a11ign/screenreader-worker": patch
---

On a page captured with `frozenPage.holdTimers`, every activation now has 5 s more: the Enter that follows a link, opens or closes a disclosure, submits, presses a task button or toggles has 10 s instead of 5 s, and a configured fill's Enter and Space have 11 s instead of 6 s. The call also carries the page clock's moves, and guidepup timed out on a link that was followed (A11-1038). Without a hold every bound stays as it was. No `CAPTURE_PROTOCOL_VERSION` bump.
