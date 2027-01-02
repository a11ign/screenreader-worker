// A11-1183: THE DUMP ON REAL WINDOWS, from a real Edge crashed on purpose: Crashpad writes it under the profile, it carries the browser's process
// ID, and a module, its version and an offset come out. Run with `node --test`, as `powershell.test.ts` is (CI job `powershell-windows`).
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isCrashExit } from "./box-errors.ts";
import { browserArgs as launchArguments,BROWSERS } from "./browsers.ts";
import { dumpFolder, readEdgeDump } from "./edge-crash-dump.ts";
import { removeProfile } from "./seed-profile.ts";
import { crashBrowserOverCdp } from "./walk-return-loop.ts";

const skip = process.platform === "win32" ? false : "needs Windows";
const PORT = 9334;

const edgePath = () => [process.env["ProgramFiles(x86)"], process.env.ProgramFiles]
  .map((root) => join(root ?? "", "Microsoft", "Edge", "Application", "msedge.exe")).find((path) => existsSync(path));

async function answering() {
  for (const until = Date.now() + 60_000; Date.now() < until;) {
    const up = await fetch(`http://127.0.0.1:${PORT}/json/version`, { signal: AbortSignal.timeout(2_000) }).then((r) => r.ok, () => false);
    if (up) return;
    await new Promise((done) => setTimeout(done, 250));
  }
  throw new Error("Edge's port never answered");
}

test("a crashed Edge's dump is found by process ID and read, and goes with the profile", { skip, timeout: 180_000 }, async (t) => {
  const exe = edgePath();
  assert.ok(exe, "no Edge on this machine");
  const profile = mkdtempSync(join(tmpdir(), "edge-crash-"));
  const edge = spawn(exe, [`--remote-debugging-port=${PORT}`, ...launchArguments(BROWSERS.edge, "about:blank", [], profile)], { stdio: "ignore" });
  try {
    await answering();
    const exited = once(edge, "exit");
    await crashBrowserOverCdp(PORT);
    const [code] = await exited;
    t.diagnostic(`exit 0x${(Number(code) >>> 0).toString(16)}`);
    assert.equal(isCrashExit(code as number), true, "the worker reads a dump only for such an exit");
    t.diagnostic(`dumps: ${existsSync(dumpFolder(profile)) ? readdirSync(dumpFolder(profile)).join(" ") : "no folder"}`);
    const read = await readEdgeDump({ profileDir: profile, pid: edge.pid });
    t.diagnostic(JSON.stringify(read));
    assert.equal(read.dump, "read");
    assert.match(read.exceptionCode!, /^0x[0-9a-f]{8}$/);
    assert.ok(read.module, "a module");
    assert.match(read.moduleVersion!, /^\d+\.\d+\.\d+\.\d+$/);
    assert.match(read.offset!, /^0x[0-9a-f]+$/);
    // The handler's own process may still hold the profile for a moment.
    for (let tries = 0; tries < 20 && await removeProfile(profile) !== null; tries += 1) await new Promise((done) => setTimeout(done, 500));
    assert.equal(existsSync(profile), false, "the profile, and the dump in it, are gone");
  } finally {
    spawnSync("taskkill", ["/pid", String(edge.pid), "/t", "/f"], { stdio: "ignore" });
    rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 });
  }
});
