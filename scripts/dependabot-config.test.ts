import { test } from "@rstest/core";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { checkDependabotConfig } from "@hey-proxie/toolchain/dependabot-config";

// THIS REPOSITORY'S `.github/dependabot.yml` AND `.github/workflows/dependabot-auto.yml` ARE THE OUTPUT OF `dependabot-config --write` (A11-253, under
// A11-251), not hand-written files. The check generates them in memory from the toolchain this repository installs and compares them with the committed
// ones, and reads the two hand-written Octo STS policies `.github/chainguard/dependabot-{approve,guard}.sts.yaml` field by field. It asserts nothing about
// versions. To fix a drifted generated file, run `pnpm exec dependabot-config --write` and commit the result; a policy is edited by hand.
test("`dependabot-config --check` passes: the generated files and the two trust policies are what the installed toolchain requires", () => {
  const result = checkDependabotConfig({ root: fileURLToPath(new URL("..", import.meta.url)) });
  assert.ok(result.ok, result.message);
});
