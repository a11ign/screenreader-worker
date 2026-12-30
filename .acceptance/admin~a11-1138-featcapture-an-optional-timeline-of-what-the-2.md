# The page timeline's proof on one box (A11-1138, step 2 of 2)

Adds to `docs/page-timeline-a11-1138.md` what the recorder showed on a box: the same words with and without it, the added
time, and what changed 18606's slideshow toggle. Text only. The captures are records of real pages and stay on the host
(ADR 0047), so the block checks the report is there and that the test page it names passes through the recorder's tests.

Acceptance:

```bash
grep -q '^## The proof on one box' docs/page-timeline-a11-1138.md && test -f src/fixtures/page-timeline/changing.html && pnpm exec rstest run src/page-timeline/page-timeline.test.ts
```
