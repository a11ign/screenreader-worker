Refs A11-723

Step 1 of 3 (screenreader-worker): the `release` caller takes hey-proxie/toolchain's fixed `release-per-merge.yml` (toolchain #92, whose `attest` job waits for the registry with `registry-tarball`). Only the 40-hex pin changes.

Acceptance:

```bash
set -e
pin=7b8fe584676232fecce1c3c1e626105b04874b4e
grep -qxF "    uses: hey-proxie/toolchain/.github/workflows/release-per-merge.yml@$pin" .github/workflows/release.yml
! grep -q f9ee32011360acdc62160adf8bd12fef7f50489e .github/workflows/release.yml
pnpm exec rstest run scripts/release-workflow.test.ts
```
