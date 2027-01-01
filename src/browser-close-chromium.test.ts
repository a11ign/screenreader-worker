// A11-1046: `Browser.close` against a REAL Chromium. The process exits on its own, which is the signal the worker
// takes in place of searching for the profile's processes. Skips, with its reason, where no Chromium can start.
import { test } from "@rstest/core";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { closeBrowserOverCdp } from "./browser-session.ts";
import { chromiumPath, freePort, SKIP } from "./js-dialog-chromium-harness.ts";

test.skipIf(Boolean(SKIP))("a Chromium asked to close over DevTools exits by itself with code 0", { timeout: 60_000 }, async () => {
  const chromium = (await chromiumPath())!;
  const port = await freePort();
  const profile = mkdtempSync(join(tmpdir(), "browser-close-"));
  const child = spawn(chromium, [
    ...(chromium.includes("headless") ? [] : ["--headless=new"]),
    "--no-sandbox", "--disable-gpu", `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, "about:blank",
  ], { stdio: "ignore" });
  const exited = new Promise<number | null>((resolve) => child.once("exit", (code) => resolve(code)));
  try {
    const deadline = Date.now() + 20_000;
    while (!(await fetch(`http://127.0.0.1:${port}/json/version`).then((r) => r.ok, () => false))) {
      assert.ok(Date.now() < deadline, "Chromium did not open its debugging port");
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    assert.equal(await closeBrowserOverCdp(5_000, port), true);
    assert.equal(await exited, 0);
    assert.equal(await closeBrowserOverCdp(1_000, port), false, "with nothing on the port there is nothing to ask");
  } finally {
    child.kill("SIGKILL");
    await exited;
    rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
