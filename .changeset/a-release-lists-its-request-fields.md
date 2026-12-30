---
"@a11ign/screenreader-worker": minor
---

The release says which fields a capture request may hold: `CAPTURE_REQUEST_FIELDS` of
`@a11ign/screenreader-worker/request-fields`, with `FIELDS_WITHOUT_EFFECT` for the two that are accepted and change nothing.
The worker still ignores a field it does not know; the fleet can now refuse one before a box is used (A11-1160).
