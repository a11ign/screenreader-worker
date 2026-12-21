import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defineToolchainConfig } from "@a11ign/toolchain/rstest-config";

// `runCapture` appends to the file `A11Y_SERVER_LOG` names (default `worker.log` in the working
// directory). Point it at a per-run temporary folder so a test run never writes into the checkout.
// A run that already set the variable keeps its choice.
const logFolder = process.env.A11Y_SERVER_LOG
  ? undefined
  : mkdtempSync(join(tmpdir(), "worker-test-log-"));
if (logFolder) process.on("exit", () => rmSync(logFolder, { recursive: true, force: true }));

const base = defineToolchainConfig({
  root: import.meta.dirname,
  include: ["src/**/*.test.ts", "scripts/*.test.ts"],
});

export default logFolder
  ? { ...base, env: { ...base.env, A11Y_SERVER_LOG: join(logFolder, "worker.log") } }
  : base;
