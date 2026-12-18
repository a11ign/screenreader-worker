---
"@a11ign/screenreader-worker": patch
---

Frozen-page mode no longer holds the page's virtual clock or runs a frame pump (A11-707): it is put back to what 0.21.0 and 0.20.1 did, so a frozen capture's screen reader reads the page and the focus report returns. Release 0.22.0 (A11-701) held the clock from commit, and every smoke capture then failed (`reportFocus timed out`, `NVDA read ""`); 0.22.4's frame pump (A11-707) did not cure it (the page did not answer `Page.captureScreenshot` for 15 s, and NVDA stayed silent). The clock hold (A11-701), the frame pump, and the unresponsive-page handling built on the held clock (A11-704) are reverted forward; the runaway-interval cap (A11-700), the guard on every target (A11-703) and the browse-mode check (A11-702) stay. No `CAPTURE_PROTOCOL_VERSION` change.
