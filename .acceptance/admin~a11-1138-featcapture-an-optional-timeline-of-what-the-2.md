# The page timeline's proof on one box (A11-1138, step 2 of 2)

Adds to `docs/page-timeline-a11-1138.md` what the recorder showed on a box: the same words with and without it, the added
time, and what changed 18606's slideshow toggle. Text only. The captures are records of real pages and stay on the host
(ADR 0047), so the block only checks that the report and the test page it names are there and that the record's own
tests (no browser) still pass. It does not re-check the box figures.

Acceptance:

```bash
grep -q '^## The proof on one box' docs/page-timeline-a11-1138.md && test -f src/fixtures/page-timeline/changing.html && pnpm exec rstest run src/page-timeline/page-timeline.test.ts
```
