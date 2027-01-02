---
"@a11ign/screenreader-worker": minor
---

A capture request may carry `ownTreeRecording: true`: our NVDA's add-on records the buffer each key was read from, and
`scripts/last-line-nodes.ts` names the node behind the last lines of each sweep. A frozen page's preparation no longer
waits out its limit on a request whose whole body has come and whose end Chromium never reports (A11-1258).
