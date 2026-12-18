---
"@a11ign/screenreader-worker": patch
---

A Tab walk that has no exact element identity to end its lap on (focus inside a cross-origin frame, a failed read, or a first stop with no identity) now ends when the returning stop has the first stop's control name and the stops after it match word for word. The returning stop's state may read differently (crates.io's search field: `required, parser`, then `required, selected parser`). Before, such a walk ran to the 150-stop cap. The walk records its first lap only, as an identity-ended walk does.

`CAPTURE_PROTOCOL_VERSION` moves from 27 to 28. Captures cached at 27 are not reused.
