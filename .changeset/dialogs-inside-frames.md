---
"@a11ign/screenreader-worker": minor
---

A capture's `dialogEvents` now holds the dialogs inside the page's frames, same-site and cross-site, as well as the top document's (A11-867). A dialog in a frame counts as open only while the frame is shown, and a frame removed or navigated with a dialog open gives `dialogClosed`. The `DialogEvent` shape is unchanged; the `dialogWatch` mark gains `frames: { watched, failed, error }`. A frozen-page capture now places its dialog events: their times came from the page's fixed `Date`. `CAPTURE_PROTOCOL_VERSION` 48 -> 49.
