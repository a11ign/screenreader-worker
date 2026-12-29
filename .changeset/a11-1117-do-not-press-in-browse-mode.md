---
"@a11ign/screenreader-worker": patch
---

guidepup's NVDA is not pressed for its mode when its last mode sound was browse mode, or it has played none since it
started: a press from browse mode moves the page's focus. The restore mark then says `provenBy: "lastModeSound"`.
