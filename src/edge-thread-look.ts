/**
 * ONE LOOK AT THE WINDOW THREAD OF A FROZEN EDGE (A11-1161): does Windows call the window hung, and what does its thread wait for (the
 * Wait Chain Traversal API, `wct.h`). It sends the window no message and reads no title.
 *
 * What comes back is closed words, booleans and process image names. A lock's object name (Windows returns one), a process or thread id and
 * PowerShell's error text are never repeated. The look never throws: a failure is a value.
 *
 * `endsAt: null` means Windows names no thread beyond Edge's own waiting one. Its wait chain does not follow every kind of wait (a plain
 * event, for one), so null clears nobody.
 */
import { powershell } from "./powershell.ts";

export const LOOK_TIMEOUT_MS = 5_000;

/** `WCT_OBJECT_TYPE`, from 1. */
const LINK_KINDS = ["critical-section", "send-message", "mutex", "alpc", "com", "thread-wait", "process-wait", "thread", "com-activation", "unknown", "socket-io", "smb-io"] as const;
/** `WCT_OBJECT_STATUS`, from 1. */
const LINK_STATUSES = ["no-access", "running", "blocked", "pid-only", "pid-only-rpcss", "owned", "not-owned", "abandoned", "unknown", "error"] as const;
const THREAD_KIND = "thread";
/** `WCT_MAX_NODE_COUNT`. */
const MAX_LINKS = 16;

export type ChainLink = { kind: (typeof LINK_KINDS)[number]; status: (typeof LINK_STATUSES)[number]; process?: string };
export type LookFailure = "timed-out" | "no-window" | "not-windows" | "failed" | "unreadable";
export type ThreadLook =
  | { ok: true; ms: number; hung: boolean; chain: ChainLink[]; cycle: boolean; endsAt: string | null }
  | { ok: false; ms: number; reason: LookFailure };

/** No backticks and no `${` inside the C#. */
const LOOK_TYPE = `
$ErrorActionPreference = 'Stop'
Add-Type @"
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;
public static class A11yThreadLook {
  delegate bool EnumProc(IntPtr h, IntPtr p);
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc f, IntPtr p);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetClassName(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] static extern bool IsHungAppWindow(IntPtr h);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("advapi32.dll", SetLastError=true)] static extern IntPtr OpenThreadWaitChainSession(uint flags, IntPtr callback);
  [DllImport("advapi32.dll")] static extern void CloseThreadWaitChainSession(IntPtr session);
  [DllImport("advapi32.dll", SetLastError=true)] static extern bool GetThreadWaitChain(IntPtr session, IntPtr context, uint flags, uint threadId, ref uint count, IntPtr nodes, out int isCycle);
  [DllImport("advapi32.dll")] static extern void RegisterWaitChainCOMCallback(IntPtr callState, IntPtr activationState);
  [DllImport("kernel32.dll", CharSet=CharSet.Unicode)] static extern IntPtr LoadLibrary(string name);
  [DllImport("kernel32.dll", CharSet=CharSet.Ansi)] static extern IntPtr GetProcAddress(IntPtr module, string name);
  // WAITCHAIN_NODE_INFO: two 4-byte enums, then a union whose larger side is WCHAR[128], LARGE_INTEGER, BOOL.
  const int NodeSize = 280;
  const int MaxNodes = 16;
  const uint OutOfProcess = 0x1 | 0x2 | 0x4;

  static string ImageName(int id) {
    try { return Process.GetProcessById(id).ProcessName; } catch { return ""; }
  }

  public static string Look(uint browser) {
    IntPtr window = IntPtr.Zero;
    uint thread = 0;
    bool hung = false;
    EnumWindows(delegate(IntPtr h, IntPtr p) {
      uint pid;
      uint tid = GetWindowThreadProcessId(h, out pid);
      if (pid != browser || !IsWindowVisible(h)) return true;
      StringBuilder name = new StringBuilder(64);
      GetClassName(h, name, 64);
      if (name.ToString() != "Chrome_WidgetWin_1") return true;
      bool isHung = IsHungAppWindow(h);
      if (window == IntPtr.Zero || isHung) { window = h; thread = tid; hung = isHung; }
      return !isHung;
    }, IntPtr.Zero);
    if (window == IntPtr.Zero) return "{\\"reason\\":\\"no-window\\"}";

    IntPtr ole = LoadLibrary("ole32.dll");
    RegisterWaitChainCOMCallback(GetProcAddress(ole, "CoGetCallState"), GetProcAddress(ole, "CoGetActivationState"));
    IntPtr session = OpenThreadWaitChainSession(0, IntPtr.Zero);
    if (session == IntPtr.Zero) return "{\\"reason\\":\\"failed\\"}";
    IntPtr nodes = Marshal.AllocHGlobal(NodeSize * MaxNodes);
    try {
      uint count = MaxNodes;
      int isCycle;
      bool read = GetThreadWaitChain(session, IntPtr.Zero, OutOfProcess, thread, ref count, nodes, out isCycle);
      int error = Marshal.GetLastWin32Error();
      // ERROR_MORE_DATA and ERROR_TOO_MANY_THREADS: the chain returned is still valid.
      if (!read && error != 234 && error != 565) return "{\\"reason\\":\\"failed\\"}";
      List<string> links = new List<string>();
      for (int i = 0; i < Math.Min((int)count, MaxNodes); i++) {
        IntPtr node = IntPtr.Add(nodes, i * NodeSize);
        int kind = Marshal.ReadInt32(node, 0);
        int status = Marshal.ReadInt32(node, 4);
        // Only a thread link's union is a process id. A lock's is its object name, which is never read.
        string process = kind == 8 ? ImageName(Marshal.ReadInt32(node, 8)) : "";
        links.Add("{\\"type\\":" + kind + ",\\"status\\":" + status + ",\\"process\\":\\"" + process.Replace("\\\\", "").Replace("\\"", "") + "\\"}");
      }
      return "{\\"hung\\":" + (hung ? "true" : "false") + ",\\"cycle\\":" + (isCycle != 0 ? "true" : "false") + ",\\"chain\\":[" + string.Join(",", links.ToArray()) + "]}";
    } finally {
      Marshal.FreeHGlobal(nodes);
      CloseThreadWaitChainSession(session);
    }
  }
}
"@
`;

/** The script for the browser with this process id. PURE. */
export const lookScript = (pid: number): string => `${LOOK_TYPE}[A11yThreadLook]::Look(${Math.trunc(pid)})\n`;

/** An image name and nothing that could be a title or a path. */
const IMAGE_NAME = /^[A-Za-z0-9 ._()+-]{1,64}$/;

type RawLink = { type?: unknown; status?: unknown; process?: unknown };

function linkOf({ type, status, process }: RawLink): ChainLink {
  const kind = LINK_KINDS[Number(type) - 1] ?? "unknown";
  const link: ChainLink = { kind, status: LINK_STATUSES[Number(status) - 1] ?? "unknown" };
  if (kind === THREAD_KIND && typeof process === "string" && IMAGE_NAME.test(process)) link.process = process;
  return link;
}

/** What the script printed, rebuilt from known words only. PURE. */
export function readLook(stdout: string, ms: number): ThreadLook {
  const unreadable: ThreadLook = { ok: false, ms, reason: "unreadable" };
  let printed: { reason?: unknown; hung?: unknown; cycle?: unknown; chain?: unknown };
  try {
    printed = JSON.parse(stdout.trim());
    if (printed.reason === "no-window" || printed.reason === "failed") return { ok: false, ms, reason: printed.reason };
    if (typeof printed.hung !== "boolean" || typeof printed.cycle !== "boolean" || !Array.isArray(printed.chain)) return unreadable;
  } catch {
    return unreadable;
  }
  const chain = printed.chain.slice(0, MAX_LINKS).map((link) => linkOf((link ?? {}) as RawLink));
  // The first link is Edge's own waiting thread, which is not where the wait ends.
  const last = chain.slice(1).reverse().find((link) => link.kind === THREAD_KIND);
  return { ok: true, ms, hung: printed.hung, chain, cycle: printed.cycle, endsAt: last?.process ?? null };
}

export type LookSeams = {
  run?: typeof powershell;
  platform?: NodeJS.Platform;
  timeoutMs?: number;
};

/** Ends within `timeoutMs` whatever the child does: a compiler it started can hold its output open past its own end. */
export async function lookAtEdgeThread(pid: number, { run = powershell, platform = process.platform, timeoutMs = LOOK_TIMEOUT_MS }: LookSeams = {}): Promise<ThreadLook> {
  const startedAt = Date.now();
  const ms = () => Date.now() - startedAt;
  if (platform !== "win32") return { ok: false, ms: ms(), reason: "not-windows" };
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), timeoutMs); });
  try {
    const result = await Promise.race([run(lookScript(pid), { timeoutMs }), late]);
    if (result === null) return { ok: false, ms: ms(), reason: "timed-out" };
    if (!result.ok) return { ok: false, ms: ms(), reason: result.reason.startsWith("timed out") ? "timed-out" : "failed" };
    return readLook(result.stdout, ms());
  } catch {
    return { ok: false, ms: ms(), reason: "failed" };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Run the script once against no window, when the worker starts. A freeze comes once in hundreds of captures, so a script that does not compile
 * on a box, or needs more than its limit there, has to show on the day it is deployed.
 */
export async function proveEdgeLook(log: (line: string) => void, seams: LookSeams = {}) {
  const look = await lookAtEdgeThread(0, seams);
  if (look.ok || look.reason === "no-window") log(`edge thread look: ready, ${look.ms} ms`);
  else log(`edge thread look: ${look.reason} after ${look.ms} ms`);
}
