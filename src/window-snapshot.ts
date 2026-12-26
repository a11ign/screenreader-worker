/**
 * Every visible top-level window, front first, and the foreground one (A11-990). Read only when a capture is about to
 * fail for want of a document: a page Windows calls hidden may be covered, minimised or never shown, and only the
 * windows tell those apart. `cloaked` is read because Windows calls some windows visible that nobody can see.
 */
import { powershell, USER32 } from "./powershell.ts";

export type WindowRecord = {
  handle: string; title: string; className: string; owner: string;
  rect: { left: number; top: number; right: number; bottom: number } | null;
  minimised: boolean; maximised: boolean;
  /** `null`: Windows would not say, which is not "no". */
  cloaked: boolean | null;
  exStyle: number;
};

/** `ok: false` is never an empty list. */
export type WindowSnapshot =
  | { ok: true; foreground: WindowRecord | null; windows: WindowRecord[] }
  | { ok: false; reason: string };

const COMPLETE = "A11Y-WINDOWS-END";
const WINDOW = "window";
const FOREGROUND = "foreground";
/** DWMWA_CLOAKED and GWL_EXSTYLE. */
const DWM_CLOAKED = 14;
const EX_STYLE = -20;

/** Two `Add-Type` compiles and a process look per window, on a capture that has already failed. */
export const SNAPSHOT_TIMEOUT_MS = 15_000;

/** One JSON line per window, so no title can forge a second line. NO BACKTICKS inside the C#. */
export const WINDOW_SNAPSHOT_SCRIPT = `
${USER32}
if (-not ("A11yWindowState" -as [type])) {
Add-Type @"
using System;
using System.Runtime.InteropServices;
public class A11yWindowState {
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll")] public static extern bool IsZoomed(IntPtr h);
  [DllImport("user32.dll")] public static extern int GetWindowLong(IntPtr h, int index);
  [DllImport("dwmapi.dll")] public static extern int DwmGetWindowAttribute(IntPtr h, int attribute, out int value, int size);
}
"@
}
function Write-A11yWindow($kind, $h) {
  $ownerPid = [uint32]0
  [A11yUser32]::GetWindowThreadProcessId($h, [ref]$ownerPid) | Out-Null
  $owner = 'unknown'
  try { if ($ownerPid -gt 0) { $owner = (Get-Process -Id $ownerPid -ErrorAction Stop).ProcessName } } catch { $owner = 'unknown' }
  $r = New-Object A11yWindowState+RECT
  $rect = $null
  if ([A11yWindowState]::GetWindowRect($h, [ref]$r)) { $rect = @{ left = $r.Left; top = $r.Top; right = $r.Right; bottom = $r.Bottom } }
  $value = 0
  $cloaked = $null
  if ([A11yWindowState]::DwmGetWindowAttribute($h, ${DWM_CLOAKED}, [ref]$value, 4) -eq 0) { $cloaked = $value -ne 0 }
  @{
    kind = $kind; handle = [string]$h.ToInt64(); title = (Get-A11yText $h); className = (Get-A11yClass $h); owner = $owner; rect = $rect
    minimised = [A11yWindowState]::IsIconic($h); maximised = [A11yWindowState]::IsZoomed($h); cloaked = $cloaked
    exStyle = [A11yWindowState]::GetWindowLong($h, ${EX_STYLE})
  } | ConvertTo-Json -Compress
}
$front = [A11yUser32]::GetForegroundWindow()
if ($front -ne [IntPtr]::Zero) { Write-A11yWindow '${FOREGROUND}' $front }
$handles = New-Object System.Collections.ArrayList
$top = [A11yUser32+EnumProc]{
  param($h, $p)
  if ([A11yUser32]::IsWindowVisible($h)) { $handles.Add($h) | Out-Null }
  return $true
}
[A11yUser32]::EnumWindows($top, [IntPtr]::Zero) | Out-Null
foreach ($h in $handles) { Write-A11yWindow '${WINDOW}' $h }
'${COMPLETE}'
`;

export function parseWindowSnapshot(stdout: string): WindowSnapshot {
  const lines = stdout.split(/\r?\n/).filter((line) => line.trim() !== "");
  if (lines.pop()?.trim() !== COMPLETE) return { ok: false, reason: "the window list did not finish" };
  let foreground: WindowRecord | null = null;
  const windows: WindowRecord[] = [];
  try {
    for (const line of lines) {
      const { kind, ...window } = JSON.parse(line) as WindowRecord & { kind: string };
      if (kind === FOREGROUND) foreground = window;
      else if (kind === WINDOW) windows.push(window);
    }
  } catch {
    return { ok: false, reason: "a line of the window list could not be read" };
  }
  return { ok: true, foreground, windows };
}

export async function snapshotWindows(run: typeof powershell = powershell): Promise<WindowSnapshot> {
  const result = await run(WINDOW_SNAPSHOT_SCRIPT, { timeoutMs: SNAPSHOT_TIMEOUT_MS });
  return result.ok ? parseWindowSnapshot(result.stdout) : { ok: false, reason: result.reason };
}
