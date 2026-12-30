// A11-1161: THE LOOK ON REAL WINDOWS, against a real Edge whose window thread is held. A helper process puts a child window of its own inside
// Edge's window, takes the focus there and stops handling messages; bringing the page to the front then makes Edge's window thread send that
// window a message and wait for it. Run with `node --test`, as `powershell.test.ts` is (CI job `powershell-windows`).
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { askDevToolsList, createEdgeWatch, watchAttempt } from "./edge-freeze.ts";
import { lookAtEdgeThread, proveEdgeLook } from "./edge-thread-look.ts";
import { FAULT } from "./capture-faults.ts";

const skip = process.platform === "win32" ? false : "needs Windows";
const PORT = 9333;
type Mode = "focus" | "owned";

/**
 * Holds Edge's window thread: puts a window of its own inside Edge's window (`focus`, which also takes the focus there) or owned by it
 * (`owned`), prints `held` with what Windows said, and then handles no message again.
 */
const HOLD = (pid: number, mode: Mode) => `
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
  [DllImport("user32.dll", SetLastError=true)] static extern IntPtr SetFocus(IntPtr h);
  [DllImport("user32.dll")] static extern IntPtr GetFocus();
  public static bool Hold(uint browser, bool owned) {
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
    // WS_CHILD | WS_VISIBLE inside Edge's window, or WS_POPUP | WS_VISIBLE owned by it (the "parent" of a popup is its owner).
    uint style = owned ? 0x90000000 : 0x50000000;
    IntPtr child = CreateWindowEx(0, "STATIC", "a11y hold", style, 0, 0, 50, 50, window, IntPtr.Zero, IntPtr.Zero, IntPtr.Zero);
    if (child == IntPtr.Zero) return false;
    string said = "held";
    if (!owned) {
      SetFocus(child);
      int error = Marshal.GetLastWin32Error();
      said += " focus=" + (GetFocus() == child) + " error=" + error;
    }
    Console.WriteLine(said);
    Console.Out.Flush();
    System.Threading.Thread.Sleep(120000);
    return true;
  }
}
"@
if (-not [A11yHold]::Hold(${pid}, ${mode === "owned" ? "$true" : "$false"})) { Write-Output 'no window' }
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

/** The helper's first line. It fails, and does not wait for ever, when the helper ends or says nothing. */
const firstLine = (helper: ChildProcess) => new Promise<string>((resolve, reject) => {
  const late = setTimeout(() => reject(new Error("the helper said nothing in 60 s")), 60_000);
  const settle = (line: string) => { clearTimeout(late); resolve(line); };
  helper.stdout!.once("data", (data) => settle(String(data).trim()));
  helper.once("exit", (code) => settle(`ended with ${code}`));
});

/** What the port says within 3 s. */
const portSays = () => fetch(`http://127.0.0.1:${PORT}/json/list`, { signal: AbortSignal.timeout(3_000) })
  .then(() => "answers", (error: Error) => (error.name === "TimeoutError" ? "is silent" : "refuses"));

/** One DevTools call's reply. */
function call(socket: WebSocket, id: number, method: string, params: object = {}) {
  const reply = new Promise<{ result?: { windowId?: number }; error?: unknown }>((resolve) => {
    const hear = (event: MessageEvent) => {
      const message = JSON.parse(String(event.data));
      if (message.id !== id) return;
      socket.removeEventListener("message", hear);
      resolve(message);
    };
    socket.addEventListener("message", hear);
  });
  socket.send(JSON.stringify({ id, method, params }));
  return reply;
}

/** What makes Edge's window thread send the helper's window a message, for each way of holding it. */
const TRIGGER: Record<Mode, (socket: WebSocket, say: (line: string) => void) => Promise<void>> = {
  focus: async (socket) => { socket.send(JSON.stringify({ id: 1, method: "Page.bringToFront" })); },
  // Minimising a window hides the windows it owns, and Windows tells each with a message.
  owned: async (socket, say) => {
    const window = await call(socket, 2, "Browser.getWindowForTarget");
    say(`window ${JSON.stringify(window)}`);
    socket.send(JSON.stringify({ id: 3, method: "Browser.setWindowBounds", params: { windowId: window.result?.windowId, bounds: { windowState: "minimized" } } }));
  },
};

for (const mode of ["focus", "owned"] as const) test(`a held Edge (${mode}) ends the attempt as edge-frozen, and the mark names the hang and the process waited for`, { skip, timeout: 180_000 }, async (t) => {
  const exe = edgePath();
  assert.ok(exe, "no Edge on this machine");
  const profile = mkdtempSync(join(tmpdir(), "edge-held-"));
  const edge = spawn(exe, [`--remote-debugging-port=${PORT}`, `--user-data-dir=${profile}`, "--no-first-run", "--no-default-browser-check", "about:blank"], { stdio: "ignore" });
  let helper: ChildProcess | null = null;
  // Whatever fails, everything that would keep this process alive is closed.
  const closers: (() => void)[] = [];
  try {
    const target = await until("Edge's page", 60_000, async () => {
      const targets = await (await fetch(`http://127.0.0.1:${PORT}/json/list`, { signal: AbortSignal.timeout(2_000) })).json() as { type: string; webSocketDebuggerUrl: string }[];
      return targets.find((t) => t.type === "page") ?? false;
    });
    const socket = new WebSocket(target.webSocketDebuggerUrl);
    closers.push(() => socket.close());
    await until("the page's socket", 10_000, async () => socket.readyState === WebSocket.OPEN || false);
    t.diagnostic("Edge is up");

    const marks: { event: string; info?: Record<string, unknown> }[] = [];
    const watch = createEdgeWatch({ askList: askDevToolsList(PORT), askEveryMs: 500, silenceMs: 10_000 });
    const attempt = watchAttempt(watch, new Promise<never>(() => undefined));
    attempt.catch(() => undefined);
    closers.push(watch.disarm);
    watch.arm(edge, (event, info) => { marks.push({ event, info }); });
    await new Promise((resolve) => setTimeout(resolve, 2_000));

    const startedAt = Date.now();
    helper = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", HOLD(edge.pid!, mode)], { stdio: ["ignore", "pipe", "inherit"] });
    const said = await firstLine(helper);
    t.diagnostic(`the helper says: ${said}`);
    assert.match(said, /^held/);
    await TRIGGER[mode](socket, (line) => t.diagnostic(line));
    // Past the 5 s after which Windows calls a window hung, and before the watch's verdict: what is so, whatever the watch does.
    await new Promise((resolve) => setTimeout(resolve, 7_000));
    t.diagnostic(`after 7 s the port ${await portSays()}; the look: ${JSON.stringify(await lookAtEdgeThread(edge.pid!))}`);

    const notFrozen = new Promise<never>((_resolve, reject) => {
      const late = setTimeout(() => reject(new Error("no verdict in 60 s: the port went on answering")), 60_000);
      closers.push(() => clearTimeout(late));
    });
    await assert.rejects(Promise.race([attempt, notFrozen]), { code: FAULT.EDGE_FROZEN });
    assert.ok(Date.now() - startedAt < 60_000);
    const look = marks[0]!.info!.look as Awaited<ReturnType<typeof lookAtEdgeThread>>;
    const seen = JSON.stringify(look);
    t.diagnostic(seen);
    assert.ok(look.ok, seen);
    assert.equal(look.hung, true, seen);
    assert.ok(look.chain.some((link) => link.kind === "send-message"), seen);
    assert.equal(look.endsAt, "powershell", seen);
  } finally {
    for (const close of closers) close();
    helper?.kill();
    // The whole tree: Edge's other processes hold the profile.
    spawnSync("taskkill", ["/pid", String(edge.pid), "/t", "/f"], { stdio: "ignore" });
    rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 });
  }
});
