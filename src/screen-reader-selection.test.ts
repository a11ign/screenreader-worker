// `capture-setup.ts` points `nvda` at the backend a capture asks for (A11-814, step 6), stopping the other one first.
import { afterAll, beforeAll, expect, rs, test } from "@rstest/core";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createDiagnostics } from "./capture-pure.ts";
import { nvda, startScreenReader, warmUpScreenReader } from "./capture-setup.ts";

const calls = rs.hoisted(() => [] as string[]);

rs.mock("@guidepup/guidepup", () => ({
  nvda: { keyboardCommands: {}, start: async () => { calls.push("guidepup start"); }, stop: async () => { calls.push("guidepup stop"); } },
  windowsActivate: async () => undefined,
  windowsQuit: async () => undefined,
}));
rs.mock("./own-nvda/session.ts", () => ({
  ownNvdaSession: () => ({
    start: async () => { calls.push("own start"); },
    stop: async () => { calls.push("own stop"); },
    beginCapture: () => {},
    keyboardCommands: { refreshBrowseDocument: {} },
  }),
}));

const dir = mkdtempSync(join(tmpdir(), "own-nvda-"));
beforeAll(() => {
  writeFileSync(join(dir, "nvda.exe"), "");
  rs.stubEnv("A11Y_OWN_NVDA_DIR", dir);
});
afterAll(() => {
  rs.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

test("each backend is stopped before the other starts, and a restart mid-capture stays on the capture's own", async () => {
  const diag = createDiagnostics();
  await startScreenReader(diag, { reuse: true, backend: "guidepup" });
  await startScreenReader(diag, { reuse: true, backend: "own" });
  await startScreenReader(diag, { reuse: false }); // the mute-channel restart names no backend
  await startScreenReader(diag, { reuse: true, backend: "guidepup" });
  expect(calls).toEqual(["guidepup start", "guidepup stop", "own start", "own stop", "own start", "own stop", "guidepup start"]);
  expect(nvda).toHaveProperty("getSettings");
});

test("a warm-up beside a capture leaves the capture's NVDA running", async () => {
  await startScreenReader(createDiagnostics(), { reuse: true, backend: "own" });
  calls.length = 0;
  expect((await warmUpScreenReader()).ok).toBe(true);
  expect(calls).toEqual([]);
});
