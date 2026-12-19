---
"@a11ign/screenreader-worker": patch
---

The Tab walk resets focus to the document immediately before its first Tab (inside the walk, with nothing awaited between), so a banner that takes focus itself after the probes ran no longer decides where a pass starts. `focusOrder` gains `startedFromAtWalk` (who held focus after that reset) and `heldAtWalk` (who held it when the reset ran). A diagnostic field; no `CAPTURE_PROTOCOL_VERSION` change.
