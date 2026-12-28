---
"@a11ign/screenreader-worker": patch
---

Each capture's diagnostics now say what held the box's memory (A11-1095): a `boxMemory` mark with `freeMb` when the capture starts, and on each `rendererMemory` mark `freeMb`, `programs` (the 6 largest by image name), `tracked` (Edge, NVDA and node, however small) and `programsMb` (all of them). `/health.browserMemory` gains `largestProgram`. The process list is the same one PowerShell call, now of every process; only the capture profile's browser processes can still be ended. No `CAPTURE_PROTOCOL_VERSION` change.
