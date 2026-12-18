# A11-704 step 2: a frame the page never renders is not a hung page

The fleet trial of 0.22.3 on page 18143 (job fj-20261218T183357Z-01d215) answered the page's `confirm` and then failed both passes on `Page.captureScreenshot`: the one-pixel render nudge got no reply while the page answered every evaluate. The nudge is now bounded, given up on after one miss, and never fails the capture.

Acceptance:
```bash
npx rstest run src/frozen-page.test.ts
```
