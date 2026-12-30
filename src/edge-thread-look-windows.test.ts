// A11-1161: THE LOOK ON REAL WINDOWS, against a real Edge whose window thread is held. A helper process puts a child window of its own inside
// Edge's window, takes the focus there and stops handling messages; bringing the page to the front then makes Edge's window thread send that
// window a message and wait for it. Run with `node --test`, as `powershell.test.ts` is (CI job `powershell-windows`).
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { askDevToolsList, createEdgeWatch, watchAttempt } from "./edge-freeze.ts";
import { lookAtEdgeThread, proveEdgeLook } from "./edge-thread-look.ts";
import { FAULT } from "./capture-faults.ts";

const skip = process.platform === "win32" ? false : "needs Windows";
const PORT = 9333;

/** Holds Edge's window thread: prints `held` once its child window has the focus, and then handles no message again. */
const HOLD = (pid: number) => `
$ErrorActionPreference = 'Stop'
Add-Type @"
using System;
using System.Runtime.InteropServices;
using System.Text;
public static class A11yHold {
  delegate bool EnumProc(IntPtr h, IntPtr p);
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc f, IntPtr p);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetClassName(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern IntPtr CreateWindowEx(uint ex, string cls, string name, uint style, int x, int y, int w, int h, IntPtr parent, IntPtr menu, IntPtr instance, IntPtr param);
  [DllImport("user32.dll")] static extern IntPtr SetFocus(IntPtr h);
  public static bool Hold(uint browser) {
    IntPtr window = IntPtr.Zero;
    EnumWindows(delegate(IntPtr h, IntPtr p) {
      uint pid;
      GetWindowThreadProcessId(h, out pid);
      StringBuilder name = new StringBuilder(64);
      GetClassName(h, name, 64);
      if (pid != browser || !IsWindowVisible(h) || name.ToString() != "Chrome_WidgetWin_1") return true;
      window = h;
      return false;
    }, IntPtr.Zero);
    if (window == IntPtr.Zero) return false;
    // WS_CHILD | WS_VISIBLE
    IntPtr child = CreateWindowEx(0, "STATIC", "a11y hold", 0x50000000, 0, 0, 50, 50, window, IntPtr.Zero, IntPtr.Zero, IntPtr.Zero);
    if (child == IntPtr.Zero) return false;
    SetFocus(child);
    Console.WriteLine("held");
    Console.Out.Flush();
    System.Threading.Thread.Sleep(120000);
    return true;
  }
}
"@
if (-not [A11yHold]::Hold(${pid})) { Write-Output 'no window' }
`;

const edgePath = () => [process.env["ProgramFiles(x86)"], process.env.ProgramFiles]
  .map((root) => join(root ?? "", "Microsoft", "Edge", "Application", "msedge.exe")).find((path) => existsSync(path));

async function until<T>(what: string, ms: number, read: () => Promise<T | false>): Promise<T> {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    const value = await read().catch(() => false as const);
    if (value !== false) return value;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`timed out waiting for ${what}`);
}

test("the look's script compiles and runs within its limit", { skip, timeout: 90_000 }, async () => {
  const lines: string[] = [];
  await proveEdgeLook(() => undefined); // a hosted runner's first compile can be slower than the second
  await proveEdgeLook((line) => lines.push(line));
  assert.match(lines.join(), /^edge thread look: ready, \d+ ms$/);
});

test("a held Edge ends the attempt as edge-frozen, and the mark names the hang and the process waited for", { skip, timeout: 180_000 }, async () => {
  const exe = edgePath();
  assert.ok(exe, "no Edge on this machine");
  const profile = mkdtempSync(join(tmpdir(), "edge-held-"));
  const edge = spawn(exe, [`--remote-debugging-port=${PORT}`, `--user-data-dir=${profile}`, "--no-first-run", "--no-default-browser-check", "about:blank"], { stdio: "ignore" });
  let helper: ChildProcess | null = null;
  try {
    const target = await until("Edge's page", 60_000, async () => {
      const targets = await (await fetch(`http://127.0.0.1:${PORT}/json/list`, { signal: AbortSignal.timeout(2_000) })).json() as { type: string; webSocketDebuggerUrl: string }[];
      return targets.find((t) => t.type === "page") ?? false;
    });
    const socket = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise<void>((resolve) => socket.addEventListener("open", () => resolve(), { once: true }));

    const marks: { event: string; info?: Record<string, unknown> }[] = [];
    const watch = createEdgeWatch({ askList: askDevToolsList(PORT), askEveryMs: 500, silenceMs: 10_000 });
    const attempt = watchAttempt(watch, new Promise<never>(() => undefined));
    attempt.catch(() => undefined);
    watch.arm(edge, (event, info) => { marks.push({ event, info }); });
    await new Promise((resolve) => setTimeout(resolve, 2_000));

    const startedAt = Date.now();
    helper = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", HOLD(edge.pid!)], { stdio: ["ignore", "pipe", "inherit"] });
    const said = await new Promise<string>((resolve) => helper!.stdout!.once("data", (data) => resolve(String(data).trim())));
    assert.equal(said, "held");
    socket.send(JSON.stringify({ id: 1, method: "Page.bringToFront" }));

    await assert.rejects(attempt, { code: FAULT.EDGE_FROZEN });
    assert.ok(Date.now() - startedAt < 60_000);
    const look = marks[0]!.info!.look as Awaited<ReturnType<typeof lookAtEdgeThread>>;
    const seen = JSON.stringify(look);
    assert.ok(look.ok, seen);
    assert.equal(look.hung, true, seen);
    assert.ok(look.chain.some((link) => link.kind === "send-message"), seen);
    assert.equal(look.endsAt, "powershell", seen);
  } finally {
    helper?.kill();
    edge.kill();
    rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 });
  }
});
