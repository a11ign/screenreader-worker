# The first pass of the caught-up rule on the boxes (A11-1091, step 3 of 3, part 1)

- Documentation only: what the captures and timings on six boxes showed, and what remains.
- The step is not passed: 18141 missed once, the still pages are over 3% slower, and 18182 differed once and failed once.

Acceptance:

```bash
grep -q "^## The boxes (step 3" docs/page-caught-up-a11-1091.md && grep -q "^### What remains" docs/page-caught-up-a11-1091.md && git diff --quiet origin/main...HEAD -- src
```
