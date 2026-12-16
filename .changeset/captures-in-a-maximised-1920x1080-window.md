---
"@a11ign/screenreader-worker": minor
---

Captures are taken in a maximised 1920x1080 window (was a 1024x768 window). `windowSize` on `/health` reads `1920x1080`, so captures taken at 1024x768 are not reused. Focusing the browser window now keeps it maximised: it used to restore it, which would have shrunk a maximised window before every capture.
