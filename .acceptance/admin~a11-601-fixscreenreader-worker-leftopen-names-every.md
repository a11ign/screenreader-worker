`leftOpen` leaves out a combo box, edit or tree view item that NVDA's Enter only focused and that focus then read collapsed.
Every other disclosure not shown closed is named as before. This proves the pure verdict through the real `probeDisclosure`
on a fake page: no fleet capture is run here.

Acceptance:

```bash
pnpm install --frozen-lockfile
# the new cases, the A11-589 ones unchanged, and the record that carries the list
pnpm exec rstest run src/disclosure-restore.test.ts src/record-what-was-asked.test.ts
pnpm run lint
pnpm run typecheck
# the whole suite is the `gate` check's `checks` job
```
