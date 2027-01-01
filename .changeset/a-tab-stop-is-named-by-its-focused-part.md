---
"@a11ign/screenreader-worker": minor
---

The Tab walk goes on past media, date and time controls and closed components (A11-1257). Capture protocol 71.

- A stop inside such a control is named by the part that has the focus, so its stops no longer look like one element that holds Tab.
- A stop whose part cannot be named has no identity, and the walk decides by NVDA's words there.
- A control that does keep Tab still ends the walk `stalled`.
