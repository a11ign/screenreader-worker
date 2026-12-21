After a `budget` stop on a heading, graphic or link sweep, the forward walk starts at the top and stops where it meets the backward walk, so the page's first elements are recorded once each. Form fields keep the walk from where they stopped. The capture protocol is 39. Details: `src/sweep-meeting.ts`, `forwardWalkAfter` in `src/sweep-walk-plan.ts`, the `sweep` mark in `collectByType`.

Acceptance:

```bash
bash -c 'set -euo pipefail; node --test src/sweep-meeting.test.ts src/sweep-walk-plan.test.ts src/sweep-step-plan-wiring.test.ts src/sweep-walk.test.ts'
bash -c 'set -euo pipefail; grep -q "CAPTURE_PROTOCOL_VERSION = 39" src/protocol-version.ts; grep -q "sweep-meeting.ts" src/worker-files.ts'
```
