The lint is every recommended rule of `@hey-proxie/clean-code-lint`, those that need types included, and no comment can turn a rule off. The reports of today's code are counted for each file and rule in `eslint-suppressions.json`. A report above its count fails the lint, and so does a count that is too high.

No file of `src` changes, so the hash of the worker's code is the same as on `main`.

The last step adds one `any` to a new file and expects the lint to fail.

Acceptance:

```bash
set -euo pipefail
git diff --quiet origin/main...HEAD -- src launcher
pnpm run build
pnpm run lint
pnpm run typecheck
probe=src/zz-lint-probe.ts
trap 'rm -f "$probe"' EXIT
echo 'export const probe: any = 1;' > "$probe"
if pnpm exec eslint "$probe"; then echo "the lint let an any through"; exit 1; fi
```
