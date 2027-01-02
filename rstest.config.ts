import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defineToolchainConfig } from "@hey-proxie/toolchain/rstest-config";

// `runCapture` appends to the file `A11Y_SERVER_LOG` names (default `worker.log` in the working
// directory). Point it at a per-run temporary folder so a test run never writes into the checkout.
// A run that already set the variable keeps its choice.
function testServerLogEnv(): Record<string, string> {
  if (process.env.A11Y_SERVER_LOG) return {};
  const folder = mkdtempSync(join(tmpdir(), "worker-test-log-"));
  process.on("exit", () => rmSync(folder, { recursive: true, force: true }));
  return { A11Y_SERVER_LOG: join(folder, "worker.log") };
}

const base = defineToolchainConfig({
  root: import.meta.dirname,
  include: ["src/**/*.test.ts", "scripts/*.test.ts"],
});

/** Every test file is given a DevTools port no other test process holds (`src/test-port.ts`). */
export default { ...base, env: { ...base.env, ...testServerLogEnv() }, setupFiles: ["./src/test-port-setup.ts"] };
