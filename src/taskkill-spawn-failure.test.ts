// A `taskkill` that cannot be started is marked, not thrown: unheard, the spawn's `error` event ended the worker.
import { expect, rs, test } from "@rstest/core";
import { createDiagnostics } from "./capture-pure.ts";
import { stopAndCleanup } from "./capture-setup.ts";

rs.mock("@guidepup/guidepup", () => ({ nvda: {}, windowsActivate: async () => undefined, windowsQuit: async () => undefined }));
rs.mock("node:child_process", () => ({
  // A spawn that fails: it says so as an `error` event to whoever listens, and nothing else follows.
  spawn: () => ({
    on(event: string, listener: (error: Error) => void) {
      if (event === "error") setImmediate(() => listener(new Error("spawn cmd ENOENT")));
      return this;
    },
  }),
  execFile: () => undefined,
  execFileSync: () => "",
  spawnSync: () => ({ status: 1 }),
}));

test("a browser it did not start is closed by taskkill, and a taskkill that cannot start is a mark", async () => {
  const diag = createDiagnostics();
  await stopAndCleanup(diag, null, { keepScreenReader: false, reuseBrowser: false });
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(diag.entries).toContainEqual(expect.objectContaining({ event: "browserQuit", error: "spawn cmd ENOENT" }));
});
