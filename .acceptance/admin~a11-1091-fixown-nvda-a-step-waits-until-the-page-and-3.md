# What each question before a key answered, and a scroll already heard of holds nothing (A11-1091, step 3 of 3, part 2)

- Every step of `ownNvdaRecord` carries `question`: what the page and NVDA answered before its key, waited for or not.
- A window scroll whose event the page watch had 50 ms or longer ago no longer holds the next answer for two frames.
- The step is not passed: the boxes have to be run again on a release with this.

Acceptance:

```bash
npx rstest run src/page-caught-up.test.ts src/page-caught-up-chromium.test.ts src/own-nvda/session.test.ts
```
