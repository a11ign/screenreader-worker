# A11-1020: the route-change probe says when the page it met was bare

Where the probe's first-link read finds no link, the page holds 0 tab stops and the load held some, no link key is pressed and
`observed.routeChange` says `asked: false` with both numbers. The cause of the two captures that showed this (A11-943's, fixed
in 0.30.12) is recorded in `docs/empty-page-after-reload-a11-943.md`.

Acceptance:

```bash
pnpm exec rstest run heading-from-top
pnpm run typecheck
grep -n "The third comparison's two captures (A11-1020)" docs/empty-page-after-reload-a11-943.md
```
