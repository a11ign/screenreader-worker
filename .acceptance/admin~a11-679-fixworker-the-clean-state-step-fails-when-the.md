The clean-state step ends every process of the capture profile (awaited, at most 10 s) before it deletes the profile's stores, retries once after ending them again, and only then refuses, naming the holder. A capture that fails before it reads the page ends its browser, and on `wrong-page` the whole profile. Released as a patch (0.19.1). What a real Edge does on a fleet box is unchecked here: the gate trial under A11-673 exercises it once 0.19.1 is pinned.

Acceptance:

```bash
pnpm install --frozen-lockfile
pnpm exec rstest run src/profile-release.test.ts src/clean-capture.test.ts
pnpm run typecheck
pnpm run lint
```
