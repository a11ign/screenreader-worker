// The harness of the real-Chromium tests itself: a browser it gives up on is not left running. The "browser" is a shell
// script that opens no port, so no Chromium is needed.
import { expect, test } from "@rstest/core";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { launch } from "./js-dialog-chromium-harness.ts";
import * as standInTimers from "./stand-in-clock.ts";

const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };

test.skipIf(process.platform === "win32")("a browser that never opens its port is ended with the launch that gave up", async () => {
  const dir = mkdtempSync(join(tmpdir(), "harness-"));
  const exe = join(dir, "browser.sh");
  const pidFile = join(dir, "pid");
  writeFileSync(exe, `#!/bin/sh\necho $$ > "${pidFile}"\nexec sleep 30\n`);
  chmodSync(exe, 0o755);
  let pid = 0;
  try {
    standInTimers.useStandInClock("real-pace");
    const launching = launch("about:blank", undefined, [], exe);
    const gaveUp = expect(launching).rejects.toThrow("did not open its debugging port");
    while (!existsSync(pidFile) || !readFileSync(pidFile, "utf8").trim()) await standInTimers.realPause(20);
    pid = Number(readFileSync(pidFile, "utf8"));
    await standInTimers.advanceUntil(launching.catch(() => undefined), 1_000);
    await gaveUp;
    for (let tries = 0; alive(pid) && tries < 100; tries += 1) await standInTimers.realPause(20);
    expect(alive(pid)).toBe(false);
  } finally {
    standInTimers.useRealClock();
    if (pid && alive(pid)) process.kill(pid, "SIGKILL");
    rmSync(dir, { recursive: true, force: true });
  }
});
