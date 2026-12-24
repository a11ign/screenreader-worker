# A11-943 step 2: six captures of 18182 on one box meet no empty page

Records the trial of worker 0.30.12 on `a11y-worker-7`: six captures of 18182, three with each backend, and the box put
back. The captures themselves need the fleet; the block checks that the record holds six of them and that the fixture
tests behind the other half of the done-when still pass. The Chromium file skips where no Chromium is.

Acceptance:

```bash
test "$(grep -c '^| `fj-.*311 of 311, no error | 105 | true |$' docs/empty-page-after-reload-a11-943.md)" = 6
pnpm exec rstest run src/empty-after-reload-chromium.test.ts src/walk-start-reload.test.ts
```
