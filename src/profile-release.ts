/**
 * End the capture profile's browser, and say who holds a file when one still will not go (A11-679).
 *
 * A11-667's clean-state step deletes the profile's page-state stores before Edge launches. On 2026-12-17 an
 * earlier Edge was still running on the profile, held `Default/History` and `Default/Sessions` open, and two
 * captures in a row failed `browser-state-not-cleared`; the box was dropped. `closeBrowser` does not make sure
 * the browser is gone (an unowned one's `taskkill` is not awaited; an owned one's `kill()` ends the main PID
 * only), so the clean-state step ends the profile's processes itself, AWAITED, before it deletes anything.
 *
 * Every Windows call is a seam, so a Linux test runs the whole order with fakes. No guidepup here.
 */

/** The longest wait for the profile's processes to leave the list, and how often it is read. */
export const PROFILE_RELEASE_MAX_MS = 10_000;
export const PROFILE_RELEASE_POLL_MS = 250;

export type ProfileProcess = { pid: number; type: string };
export type ProcessListing = { ok: true; processes: ProfileProcess[] } | { ok: false; reason: string };

export type ProfileSeams = {
  /** The capture profile's processes (matched on `--user-data-dir`, so another profile's Edge is never listed). */
  list: () => Promise<ProcessListing>;
  /** End these PIDs and their children, and return once `taskkill` has. Nothing matching is not an error. */
  end: (pids: number[]) => Promise<void>;
  /** The fallback when `list` cannot be read: end every process of the browser's image. */
  endImage: () => Promise<void>;
  sleep: (ms: number) => Promise<unknown>;
  now: () => number;
};

/** What `profileProcessesEnded` records. The mark is written even when nothing was found. */
export type ProfileEnded = {
  found: ProfileProcess[];
  remaining: number[];
  waitedMs: number;
  listError?: string;
};

/**
 * End every process of the capture profile and wait, at most `PROFILE_RELEASE_MAX_MS`, for them to leave.
 * The process exiting is what closes its handles. Never throws.
 */
export async function releaseProfile(seams: ProfileSeams): Promise<ProfileEnded> {
  const started = seams.now();
  const first = await seams.list().catch((error): ProcessListing => ({ ok: false, reason: errorReason(error) }));
  if (!first.ok) {
    await seams.endImage().catch(() => undefined);
    return { found: [], remaining: [], waitedMs: seams.now() - started, listError: first.reason };
  }
  if (first.processes.length === 0) return { found: [], remaining: [], waitedMs: seams.now() - started };
  await seams.end(first.processes.map((p) => p.pid)).catch(() => undefined);
  let remaining = first.processes.map((p) => p.pid);
  while (seams.now() - started < PROFILE_RELEASE_MAX_MS) {
    const again = await seams.list().catch((): ProcessListing => ({ ok: false, reason: "unreadable" }));
    // An unreadable list is "unknown", never "gone": keep waiting, and the bound ends it.
    if (again.ok) {
      remaining = again.processes.map((p) => p.pid);
      if (remaining.length === 0) break;
    }
    await seams.sleep(PROFILE_RELEASE_POLL_MS);
  }
  return { found: first.processes, remaining, waitedMs: seams.now() - started };
}

const errorReason = (error: unknown) => (error instanceof Error ? error.message : String(error));

// --- Who holds a file ---------------------------------------------------------------------------------------

export type Holder = { pid: number; name: string };
export type HolderReading = { ok: true; holders: Holder[] } | { ok: false; reason: string };

/**
 * `ConvertTo-Json` writes one holder as an object, several as an array and none as nothing, so all three are
 * read the same, as `parseProcessList` does for the process list.
 */
export function parseHolders(stdout: string): Holder[] {
  const text = stdout.trim();
  if (!text) return [];
  const parsed: unknown = JSON.parse(text);
  const entries = Array.isArray(parsed) ? parsed : [parsed];
  return entries.flatMap((entry) => {
    const { pid, name } = (entry ?? {}) as { pid?: unknown; name?: unknown };
    const id = Number(pid);
    return Number.isFinite(id) && id > 0 ? [{ pid: id, name: typeof name === "string" && name ? name : "unknown" }] : [];
  }).filter((holder, index, all) => all.findIndex((other) => other.pid === holder.pid) === index);
}

/** The clause the refusal ends with. It never invents a holder. */
export function describeHolders(reading: HolderReading): string {
  if (!reading.ok) return `the holder could not be read: ${reading.reason}`;
  if (reading.holders.length === 0) return "no process was found holding them";
  return `held by ${reading.holders.map((h) => `${h.name} (pid ${h.pid})`).join(", ")}`;
}

/**
 * The Windows Restart Manager, built into Windows (nothing to install on the fleet): it names the processes
 * that hold a set of files. It runs only when a delete has failed twice, so a normal capture pays nothing.
 * Directories are expanded to the files under them, since Restart Manager registers files only.
 */
export const RESTART_MANAGER_TYPE = `
$ErrorActionPreference = 'Stop'
if (-not ("A11yRestartManager" -as [type])) {
Add-Type @"
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
public class A11yRestartManager {
  [StructLayout(LayoutKind.Sequential)] public struct RM_UNIQUE_PROCESS { public int dwProcessId; public System.Runtime.InteropServices.ComTypes.FILETIME ProcessStartTime; }
  [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)] public struct RM_PROCESS_INFO {
    public RM_UNIQUE_PROCESS Process;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst=256)] public string strAppName;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst=64)] public string strServiceShortName;
    public int ApplicationType; public uint AppStatus; public uint TSSessionId;
    [MarshalAs(UnmanagedType.Bool)] public bool bRestartable;
  }
  [DllImport("rstrtmgr.dll", CharSet=CharSet.Unicode)] static extern int RmStartSession(out uint h, int flags, string key);
  [DllImport("rstrtmgr.dll", CharSet=CharSet.Unicode)] static extern int RmRegisterResources(uint h, uint nFiles, string[] files, uint nApps, RM_UNIQUE_PROCESS[] apps, uint nSvc, string[] svc);
  [DllImport("rstrtmgr.dll")] static extern int RmGetList(uint h, out uint needed, ref uint count, [In, Out] RM_PROCESS_INFO[] info, out uint reasons);
  [DllImport("rstrtmgr.dll")] static extern int RmEndSession(uint h);
  public static int[] Holders(string[] files) {
    uint h; var key = Guid.NewGuid().ToString();
    int rc = RmStartSession(out h, 0, key);
    if (rc != 0) throw new Exception("RmStartSession " + rc);
    try {
      rc = RmRegisterResources(h, (uint)files.Length, files, 0, null, 0, null);
      if (rc != 0) throw new Exception("RmRegisterResources " + rc);
      uint needed = 0, count = 0, reasons = 0;
      rc = RmGetList(h, out needed, ref count, null, out reasons);
      if (rc == 0) return new int[0];
      if (rc != 234) throw new Exception("RmGetList " + rc);
      var info = new RM_PROCESS_INFO[needed]; count = needed;
      rc = RmGetList(h, out needed, ref count, info, out reasons);
      if (rc != 0) throw new Exception("RmGetList " + rc);
      var pids = new List<int>();
      for (int i = 0; i < count; i++) pids.Add(info[i].Process.dwProcessId);
      return pids.ToArray();
    } finally { RmEndSession(h); }
  }
}
"@
}
`;

/** One PowerShell string literal: single-quoted, with its quotes doubled. */
const psQuote = (value: string) => `'${value.replace(/'/g, "''")}'`;

/** The command that prints `[{ pid, name }]` for the processes holding any of `paths`. */
export function holdersCommand(paths: string[]): string {
  return `${RESTART_MANAGER_TYPE}
$files = @(${paths.map(psQuote).join(",")}) | ForEach-Object {
  if (Test-Path -LiteralPath $_ -PathType Container) { Get-ChildItem -LiteralPath $_ -Recurse -File -Force -ErrorAction SilentlyContinue | Select-Object -First 200 -ExpandProperty FullName }
  elseif (Test-Path -LiteralPath $_) { $_ }
}
if (-not $files) { return }
$pids = [A11yRestartManager]::Holders([string[]]@($files))
@($pids | Sort-Object -Unique | ForEach-Object {
  $name = try { (Get-Process -Id $_ -ErrorAction Stop).ProcessName + '.exe' } catch { 'unknown' }
  [pscustomobject]@{ pid = $_; name = $name }
}) | ConvertTo-Json -Compress`;
}

type Run = (command: string, options?: { timeoutMs?: number }) => Promise<{ ok: true; stdout: string } | { ok: false; reason: string }>;

/** Ask Restart Manager who holds `paths`. Reports instead of throwing: a broken enquiry never hides the refusal. */
export async function readHolders(paths: string[], run: Run): Promise<HolderReading> {
  const result = await run(holdersCommand(paths), { timeoutMs: 15_000 });
  if (!result.ok) return { ok: false, reason: result.reason };
  try {
    return { ok: true, holders: parseHolders(result.stdout) };
  } catch (error) {
    return { ok: false, reason: `unreadable holder list: ${errorReason(error)}` };
  }
}
