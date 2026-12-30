---
"@a11ign/screenreader-worker": minor
---

A frozen Edge (its process runs, its DevTools port is silent) now fails the capture as `edge-frozen` within a minute and is taken again on a fresh Edge, with an `edgeFrozen` mark saying whether its window is hung, what its thread waits for and which DevTools calls were open. `/health.recentErrors` tells it as `edge-frozen`.
