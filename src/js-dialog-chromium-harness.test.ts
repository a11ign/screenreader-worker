// The harness of the real-Chromium tests itself: a browser it gives up on is not left running. The "browser" is a shell
// script that opens no port, so no Chromium is needed.
import { expect, test } from "@rstest/core";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cdpSeams, launch, type Cdp } from "./js-dialog-chromium-harness.ts";
import type { KeyEvent } from "./js-dialog-chromium-harness.types.ts";
import * as standInTimers from "./stand-in-clock.ts";
import { newWalkState } from "./tab-walk.ts";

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

const unanswered = () => new Promise<never>(() => undefined);
const keyDownOnly = (_method: string, { type }: KeyEvent = {} as KeyEvent) => type === "keyDown" ? Promise.resolve({}) : unanswered();

test("a Tab press whose DevTools call gets no reply names the call", async () => {
  const cases: [string, Partial<Cdp>][] = [
    ["Tab press 1: the keyDown got no reply in 20 ms", { send: unanswered }],
    ["Tab press 1: the keyUp got no reply in 20 ms", { send: keyDownOnly as Cdp["send"] }],
    ["Tab press 1: the read of the focus got no reply in 20 ms", { send: async () => ({}), evaluate: unanswered }],
  ];
  for (const [said, stub] of cases) {
    const seams = cdpSeams(stub as Cdp, async () => undefined, 20);
    await expect(seams.press(newWalkState())).rejects.toThrow(said);
  }
});

test("a dialog wait that never ends is named too, as its own read can get no reply", async () => {
  const answering = { send: async () => ({}), evaluate: async () => ({ name: "Link", id: null, inPage: true }) };
  const seams = cdpSeams(answering as unknown as Cdp, unanswered, 20);
  await seams.press(newWalkState());
  await seams.press(newWalkState());
  await expect(seams.press(newWalkState())).rejects.toThrow("Tab press 3: the wait for the page's dialog got no reply in 20 ms");
});
