# A page where nothing changes pays for the page's question only (A11-1091, step 3 of 3, part 4)

- An update of NVDA's buffer with nothing changed on the page asks NVDA nothing, unless a frame or a custom element that may hide a change is drawn.
- The third box pass, on worker 0.37.3, is written down: 18141's logo line is read 3 of 3 with the rule on and missed 3 of 3 with it off.
- The step is not passed: the still pages are over 3% slower, and 18182 has one capture of ours.

Acceptance:

```bash
npx rstest run src/page-caught-up.test.ts src/page-caught-up-chromium.test.ts src/own-nvda/session.test.ts
```
