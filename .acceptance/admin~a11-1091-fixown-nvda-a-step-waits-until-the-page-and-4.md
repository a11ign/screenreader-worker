# What comes into the page is near a line by reading order (A11-1091, step 3 of 3, part 3)

- What the page puts in, or an image still loading, holds a key when it lies between the current line and the next in the document, wherever it is drawn (18141's logo stands beside the heading).
- A change to what was already there still needs the two lines' rectangle.
- The step is not passed: the boxes have to be run again on a release with this, and the still pages are over 3% slower.

Acceptance:

```bash
npx rstest run src/page-caught-up.test.ts src/page-caught-up-chromium.test.ts src/own-nvda/session.test.ts
```
