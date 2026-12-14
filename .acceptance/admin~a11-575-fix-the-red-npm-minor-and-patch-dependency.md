Takes the Dependabot group bump (a11ign/screenreader-worker#109, `@a11ign/toolchain` 0.15.0 to 0.17.0) and does the migration toolchain 0.16.0 asks of
each consumer: `dependabot-auto.yml` is regenerated to run on `workflow_run` of `ci`, both Octo STS policies are rewritten to match, and the
`pull_request_target` guard in `scripts/auto-arm-octo-sts.test.ts` loses its exemption for the generated file. No shipped code changes.

Acceptance:

```bash
pnpm install --frozen-lockfile
pnpm run build
# the generated files and the two trust policies are what the installed toolchain requires
pnpm exec dependabot-config --check
# regenerating changes nothing: the committed workflow is byte for byte the generator's
pnpm exec dependabot-config --write
git diff --exit-code -- .github
# the guard with no exemption, and the check as a test
pnpm exec rstest run scripts/auto-arm-octo-sts.test.ts scripts/dependabot-config.test.ts
pnpm run lint
pnpm run typecheck
# the whole suite is the `gate` check's `checks` job
```
