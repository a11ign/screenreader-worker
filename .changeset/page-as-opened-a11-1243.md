---
"@a11ign/screenreader-worker": minor
---

The worker reads a page once it is drawn, and does not press keys the page hears without need. A page is settled when its
headings, links, graphics, landmarks and tab-stop count have not changed for 1,500 ms (at most 12 s); two equal reads
400 ms apart let half-drawn pages be read. The housekeeping Escape is held while our NVDA is in browse mode, where NVDA
sends it on to the page, which may pause its videos or close a notice. Capture protocol 72: records of protocol 71 and
older may differ.
