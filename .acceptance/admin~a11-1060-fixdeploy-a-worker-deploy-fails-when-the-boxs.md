# A11-1060, step 1 of 2: the release says which builds of our NVDA's add-on it takes

`dist/own-nvda-build.mjs` names the add-on on a box, or in a build's `*.files.sha256` (`--list`), and says whether this release
takes it. A deploy does not run it yet: that is step 2, in `a11ign/control`. The built-package test reads `dist`, so the block
builds first.

Acceptance:

```bash
pnpm run build
pnpm exec rstest run src/own-nvda-build scripts/built-package
pnpm run typecheck
```
