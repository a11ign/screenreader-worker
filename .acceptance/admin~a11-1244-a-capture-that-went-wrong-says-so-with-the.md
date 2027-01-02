A capture that went wrong says so, with the right reason: the bottom of the page read on a box (A11-1244, step 4 of 4).
The record of the box reading is `docs/read-end-a11-1244.md`, with the two pages it read.

Acceptance:

```bash
pnpm exec rstest run read-end
test "$(grep -c '<p>Sold out</p>' src/fixtures/read-end/ten-equal-lines.html)" = 10
test "$(grep -c '<p>Sold out</p>' src/fixtures/read-end/ends-on-equal-lines.html)" = 4
```
