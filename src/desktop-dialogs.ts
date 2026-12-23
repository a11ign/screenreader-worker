/**
 * A modal dialog on the guest desktop blocks input, and therefore blocks every capture.
 *
 * This is the fault that has cost this project the most time while being the least visible. A modal is not a
 * slow capture and not a broken screen reader: `/health` keeps answering, `ready` keeps saying true, and every
 * capture drives NVDA into a desktop that cannot receive input until the hard timeout abandons it. From
 * outside it is indistinguishable from a guest that has run out of CPU — which is exactly how it was
 * misdiagnosed, twice, on the first real website this tool was ever pointed at.
 *
 * The specimen that prompted this module, photographed on the guest desktop:
 *
 *     Error
 *     Couldn't terminate existing NVDA process, abandoning start:
 *     Exception: [WinError 5] Access is denied.                          [ OK ]
 *
 * `CLAUDE.md` already documents ONE dialog of this kind — `nvdaHelperRemote (injection_terminate)` — and the
 * remedy recorded for it is "do not restart NVDA repeatedly". That is advice about a cause. It does nothing
 * about the state once a dialog is up, and it only names one dialog out of however many NVDA and Windows can
 * produce. So this detects the CLASS rather than the message: any visible window of the standard Windows
 * dialog class is a modal that will stop a capture, whatever it says.
 *
 * ## Why detection and dismissal are separate
 *
 * Detection is reported through `/health`, but it is **sampled on a timer, not performed on request** — the
 * first version enumerated windows inside the readiness path and `/health` stopped answering, because
 * `Add-Type` compiles C# and the request was waiting on it. "Safe to poll" was the wrong claim and it broke
 * the endpoint it was meant to improve. Dismissal has a side effect, so it happens where a side effect is
 * expected: at the start of a capture, the one moment we know the desktop must be clear. Putting dismissal in
 * `/health`'s OWN request path would rebuild the health-driven-restart loop this repo's notes blame for
 * wedging a guest.
 *
 * `dismissForegroundBlocker` (below) is the one exception, and it is a narrower one than it looks: #1815
 * added a second caller, `desktop-prepare.ts`'s background watch, which is off-path in exactly the same
 * sense the dialog SAMPLE is -- a timer, never `/health`'s own request handling -- and gates the shell-out
 * on the identical condition `prepareDesktop` already applies: only when a blocker is already cached. It
 * exists because a foreground holder `prepareDesktop` could not clear otherwise sits until the NEXT
 * capture, which a held worker never receives.
 *
 * ## Why it cannot hang
 *
 * Every call is bounded and every failure degrades to "none found", because `/diagnostics` taught this the
 * hard way: it walks the Edge profile and shells out, and on a loaded guest it hangs — so the endpoint meant
 * for diagnosing a wedged worker was unusable precisely when the worker was wedged, and took the worker with
 * it. A detector that can hang is worse than no detector.
 */
import { powershell as runPowershell, USER32 } from "./powershell.ts";
import type { ForeignWindow } from "./capture-pure.ts";

/** Standard Windows dialog class. NVDA's error boxes, Edge's prompts and Windows' own alerts all use it. */
const DIALOG_CLASS = "#32770";

/**
 * Generous, because it is measured: the enumeration costs ~2.5 s on an idle guest and consistently exceeded
 * 8 s on a loaded one — `Add-Type` compiles C#, and the guest is busiest exactly when a dialog is most likely.
 * At 8 s the detector reported "could not enumerate" on every sample of a busy worker, which is a detector
 * that switches itself off under load. It is bounded rather than unbounded because it still must never hang,
 * and it is affordable to wait: the sampler runs on a background timer and the capture-path call happens once.
 */
const PS_TIMEOUT_MS = 25_000;

/** Chromium's top-level window class, `--app` windows included. */
const BROWSER_WINDOW_CLASS = "Chrome_WidgetWin_1";

/** The last line of a complete browser window list. */
const ENUMERATED = "ENUMERATED";

/** Field separator for the PowerShell output. Tab, because dialog text contains almost everything else. */
const SEP = "\t";

/**
 * PowerShell that lists visible dialog windows with their message text.
 *
 * The child-window text matters more than the title: every one of these dialogs is titled "Error" or
 * "NVDA", and the message is what identifies which fault occurred. `EnumChildWindows` collects the static
 * labels, which is where the message lives.
 */
// NO BACKTICKS ANYWHERE BELOW, including in comments. This is PowerShell inside a JS TEMPLATE LITERAL,
// so a backtick ends the string and the module fails to parse. Made this mistake twice in ten minutes on
// 2026-09-01, both times while writing a comment about something else -- and `npm run lint` and `tsc` were
// green for both, because this is .mjs. `node -e "import('./desktop-dialogs.ts')"` is the only check that
// sees it. (PowerShell also uses backtick as ITS escape character, so one here is ambiguous even when it
// does parse.)
const LIST_SCRIPT = `
${USER32}
$out = New-Object System.Collections.ArrayList
$top = [A11yUser32+EnumProc]{
  param($h, $p)
  if ((Get-A11yClass $h) -eq '${DIALOG_CLASS}' -and [A11yUser32]::IsWindowVisible($h)) {
    $parts = New-Object System.Collections.ArrayList
    $kid = [A11yUser32+EnumProc]{
      param($k, $q)
      $t = Get-A11yText $k
      if ($t -and $t.Length -gt 1) { $parts.Add($t) | Out-Null }
      return $true
    }
    [A11yUser32]::EnumChildWindows($h, $kid, [IntPtr]::Zero) | Out-Null
    $msg = ($parts -join ' ') -replace '\\s+', ' '
    # The owning process, so "we opened it" and "the image came with it" are distinguishable. Resolved
    # here rather than reported as a bare pid, because a pid is dead by the time anyone reads the report.
    # NOT $pid: that is a READ-ONLY AUTOMATIC VARIABLE in PowerShell (the current process id), so
    # assigning to it throws -- and it would have thrown inside the enumerator, which runs on the
    # readiness path, only ONCE A DIALOG EXISTED. That is the worst possible timing: the code that
    # explains a blocked desktop would itself fail exactly when the desktop was blocked, and every worker
    # would report "could not enumerate desktop dialogs" instead of naming the dialog.
    #
    # The whole resolution is wrapped, not just Get-Process: if the P/Invoke signature is wrong this must
    # degrade to 'unknown' rather than take the fleet's readiness check down with it. A diagnostic that
    # can break the thing it reports on is worse than no diagnostic.
    $owner = 'unknown'
    try {
      $ownerPid = 0
      [A11yUser32]::GetWindowThreadProcessId($h, [ref]$ownerPid) | Out-Null
      if ($ownerPid -gt 0) { $owner = (Get-Process -Id $ownerPid -ErrorAction Stop).ProcessName }
    } catch { $owner = 'unknown' }
    $out.Add(("{0}${SEP}{1}${SEP}{2}${SEP}{3}" -f $h.ToInt64(), (Get-A11yText $h), $msg, $owner)) | Out-Null
  }
  return $true
}
[A11yUser32]::EnumWindows($top, [IntPtr]::Zero) | Out-Null
$out -join "\`n"
`;

// Same two calls as the per-dialog body above, against a window that always exists. NO BACKTICKS -- see
// the warning on LIST_SCRIPT.
//
// The handle rides along beside title/owner so a caller that finds a blocker can act on the SAME window
// it just identified, rather than probing a second time and risking a different window by then.
const OWNER_PROBE_SCRIPT = `
${USER32}
$h = [A11yUser32]::GetForegroundWindow()
$owner = 'unknown'
try {
  $ownerPid = 0
  [A11yUser32]::GetWindowThreadProcessId($h, [ref]$ownerPid) | Out-Null
  if ($ownerPid -gt 0) { $owner = (Get-Process -Id $ownerPid -ErrorAction Stop).ProcessName }
} catch { $owner = 'unknown' }
"{0}${SEP}{1}${SEP}{2}" -f (Get-A11yText $h), $owner, $h.ToInt64()
`;

// Every visible top-level window of one process name in Chromium's window class (A11-910). The closing line tells an
// empty list from a shell-out that failed. NO BACKTICKS -- see the warning on LIST_SCRIPT.
export const browserWindowsScript = (processName: string) => `
${USER32}
$out = New-Object System.Collections.ArrayList
$top = [A11yUser32+EnumProc]{
  param($h, $p)
  if ((Get-A11yClass $h) -eq '${BROWSER_WINDOW_CLASS}' -and [A11yUser32]::IsWindowVisible($h)) {
    $ownerPid = 0
    [A11yUser32]::GetWindowThreadProcessId($h, [ref]$ownerPid) | Out-Null
    if ((Get-Process -Id $ownerPid -ErrorAction SilentlyContinue).ProcessName -eq '${processName}') {
      $out.Add(("{0}${SEP}{1}" -f $h.ToInt64(), (Get-A11yText $h))) | Out-Null
    }
  }
  return $true
}
[A11yUser32]::EnumWindows($top, [IntPtr]::Zero) | Out-Null
$out
"${ENUMERATED}"
`;

/** `null` when the list is not complete, which a caller must never read as "no windows". */
export function parseBrowserWindows(stdout: string, owner: string): ForeignWindow[] | null {
  const lines = stdout.split(/\r?\n/).filter((line) => line !== "");
  if (lines.pop() !== ENUMERATED) return null;
  return lines.map((line) => {
    const [handle = "", ...title] = line.split(SEP);
    return { title: title.join(SEP), owner, handle };
  });
}

/**
 * The browser's visible top-level windows. `processName` is a preset's image without `.exe`, never a request's
 * word, which is what makes putting it in a script safe.
 */
export async function listBrowserWindows(processName: string, onError?: (reason: string) => void) {
  return parseBrowserWindows(await powershell(browserWindowsScript(processName), onError), processName);
}

/** WM_CLOSE to each handle. Equivalent to clicking the dialog's X or its default OK button. */
/** @param {string[]} handles */
const closeScript = (handles: string[]) => `
${USER32}
$closed = 0
foreach ($h in @(${handles.join(",")})) {
  $r = [IntPtr]::Zero
  # SendMessageTimeout, not SendMessage: a hung dialog would block a plain send forever, and this code runs
  # on the capture path. WM_CLOSE = 0x0010, SMTO_ABORTIFHUNG = 0x0002.
  [A11yUser32]::SendMessageTimeout([IntPtr]$h, 0x0010, [IntPtr]::Zero, [IntPtr]::Zero, 0x0002, 2000, [ref]$r) | Out-Null
  $closed += 1
}
"CLOSED $closed"
`;

/**
 * Parse the lister's output into dialog records.
 *
 * Pure, and separated from the shelling out so it can be tested without Windows — the only part of this
 * module a unit test can reach, and the part most likely to be wrong.
 *
 * @param {string} stdout
 * @returns {{handle:string,title:string,message:string,owner:string}[]}
 */
export function parseDialogList(stdout: string): { handle: string; title: string; message: string; owner: string; }[] {
  return String(stdout ?? "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .map((line) => {
      const [handle, title = "", message = "", owner = ""] = line.split(SEP);
      // `unknown` when the process died between enumerating the window and resolving its pid — a real
      // outcome on a busy desktop, and different from a worker too old to report an owner at all, which
      // yields "". Absent must not read as a value; that is this repo's most-recorded defect.
      return { handle: handle.trim(), title: title.trim(), message: message.trim(), owner: owner.trim() };
    })
    // A handle is always a positive integer. Anything else is PowerShell noise (a warning, a progress
    // record) and must not be reported as a dialog — a false "the desktop is blocked" would take a healthy
    // worker out of service.
    .filter((d) => /^\d+$/.test(d.handle));
}

/**
 * Run PowerShell, bounded, ASYNCHRONOUSLY, and never throw. Returns "" if it could not be run.
 *
 * Async is not a style preference here, it is the whole reason this works. The first version used
 * `execFileSync`, which blocks Node's event loop for as long as PowerShell takes — and `Add-Type` compiles C#
 * on first use, which on this guest is seconds. Wiring that into the readiness path made `/health` stop
 * answering altogether: the worker was not busy, it was blocked inside a synchronous child process. That is
 * the same defect `/diagnostics` has, reproduced faithfully, one endpoint later. Nothing on a polled path may
 * ever block the loop.
 */
/** @param {string} script @param {((reason: string) => void) | undefined} [onError] */
async function powershell(script: string, onError?: ((reason: string) => void) | undefined) {
  const result = await runPowershell(script, { timeoutMs: PS_TIMEOUT_MS });
  if (result.ok) return result.stdout;
  // Degrade to "nothing found" rather than failing the caller: this is a diagnostic aid, and a capture
  // must still be attempted on a guest whose window enumeration did not work.
  onError?.(result.reason);
  return "";
}

/**
 * Visible modal dialogs on the guest desktop, if any.
 *
 * @param {(reason: string) => void} [onError]
 * @returns {Promise<{handle:string,title:string,message:string,owner:string}[]>}
 */
export async function listBlockingDialogs(onError?: (reason: string) => void): Promise<{ handle: string; title: string; message: string; owner: string; }[]> {
  return parseDialogList(await powershell(LIST_SCRIPT, onError));
}

/**
 * Resolve the owner of the FOREGROUND window, using the identical two calls the dialog lister uses.
 *
 * This exists to make the owner resolution PROVABLE. The lister only reaches those calls when a visible
 * modal dialog exists, which a healthy guest never has -- so the code that names a blocking dialog's owner
 * is, on every green run, the one part of this module nothing executes. Three passing `action-smoke` runs
 * and five ready workers said nothing about it, and the bug it already carried was found by reading:
 * `$pid` is a read-only automatic variable, so the assignment would have thrown -- inside the readiness
 * path, only once a dialog appeared, which is the moment it was needed.
 *
 * A window is always in the foreground, so this always runs. It answers a diagnostic question worth having
 * anyway (what is in front of the desktop right now, and whose is it?) and, in doing so, exercises
 * `GetWindowThreadProcessId` and the `Get-Process` resolution on every call to `/diagnostics`.
 *
 * ON-DEMAND ONLY, never on a polled path. `/health` may not shell out -- the comment on `powershell` above
 * records what happened when window enumeration was wired into readiness: `Add-Type` compiles C# on first
 * use and the worker stopped answering altogether.
 *
 * @param {(reason: string) => void} [onError]
 * @returns {Promise<{title:string,owner:string,handle:string,ok:boolean}>}
 */
export async function probeWindowOwner(onError?: (reason: string) => void): Promise<{ title: string; owner: string; handle: string; ok: boolean; }> {
  // TRIM THE FIELDS, NEVER THE LINE. Caught on this probe's first run against a real worker, which is
  // what it is for: the foreground window there has NO TITLE, so PowerShell emitted "<TAB>explorer",
  // `.trim()` ate the leading tab, and the split put the OWNER in the title slot -- reported as
  // {"title":"explorer","owner":"","ok":false}, which reads as "the resolution failed" when it had in
  // fact worked perfectly. A separator-delimited line must be split before it is trimmed, or an empty
  // leading field silently shifts every field after it.
  const out = (await powershell(OWNER_PROBE_SCRIPT, onError)).replace(/[\r\n]+$/, "");
  const [title = "", owner = "", handle = ""] = out.split(SEP).map((part) => part.trim());
  // `ok` is the point: it says the two calls RAN, which is the thing three green smoke runs could not say.
  // An empty result means the shell-out itself degraded, which `powershell` reports as "" by design.
  return { title, owner, handle, ok: owner !== "" };
}

/**
 * Foreground owners that HOLD focus and will not yield it to a launching browser.
 *
 * A list, and a deliberate one. The tempting predicate -- "the foreground does not belong to Edge" --
 * takes every IDLE worker offline, because an idle guest's foreground legitimately belongs to explorer
 * and a capture launches Edge into the foreground perfectly well from there. What breaks a capture is a
 * window that refuses the transition, and only some windows do that.
 *
 * `ShellExperienceHost` is here because it cost 3.5 hours on a11y-worker-6 on 2026-09-02: a notification
 * toast held the foreground, Edge could never take focus, and because a toast is NOT A MODAL the
 * `noBlockingDialog` check stayed true and the worker advertised itself ready for the whole outage. From
 * outside that is indistinguishable from a slow page, so the run waited on it and a corpus recapture made
 * no progress at all.
 *
 * The others are the same class of shell surface -- Windows search and the Start menu both take the
 * foreground and hold it. They are INFERRED from sharing the mechanism, not observed here, and the
 * distinction is kept on purpose: only the first entry has an incident behind it.
 */
export const FOREGROUND_BLOCKERS = Object.freeze([
  "ShellExperienceHost",
  "SearchHost",
  "StartMenuExperienceHost",
]);

/**
 * Is the desktop's foreground held by something a capture cannot take it from?
 *
 * `null` for FINE and `null` for UNREADABLE. That looks like the ambiguity this repo refuses everywhere
 * and is deliberately the opposite: an unreadable diagnostic must never take a worker offline. It is the
 * rule `foregroundLockTimeout` and `noBlockingDialog` already follow, and breaking it here would let a
 * PowerShell probe that timed out on a busy guest sideline a healthy machine -- trading a fault that
 * happened once for one that happens under load.
 *
 * @param {{title:string,owner:string,ok:boolean}|null|undefined} sample
 * @returns {null | {owner:string,title:string}}
 */
export function foregroundBlocker(sample: { title: string; owner: string; ok: boolean; } | null | undefined): null | { owner: string; title: string; } {
  if (!sample || !sample.ok) return null;
  // Windows reports the owner with and without the extension depending on how it was resolved, and the
  // comparison is case-insensitive because the shell promises no casing.
  const owner = String(sample.owner || "").replace(/\.exe$/i, "").toLowerCase();
  if (!FOREGROUND_BLOCKERS.some((blocker) => blocker.toLowerCase() === owner)) return null;
  return { owner: sample.owner, title: sample.title };
}

/**
 * Close every visible dialog, and report what was there.
 *
 * Returns the dialogs it tried to close, so the caller can record WHICH fault was blocking the desktop. That
 * record is the whole point: dismissing the dialog silently would fix the capture and destroy the evidence of
 * why the guest was stuck, and this project has been bitten by remedies that left no trace.
 *
 * @param {(reason: string) => void} [onError]
 * @returns {Promise<{dismissed:{handle:string,title:string,message:string,owner:string}[]}>}
 */
export async function dismissBlockingDialogs(onError?: (reason: string) => void): Promise<{ dismissed: { handle: string; title: string; message: string; owner: string; }[]; }> {
  const dialogs = await listBlockingDialogs(onError);
  if (dialogs.length === 0) return { dismissed: [] };
  await powershell(closeScript(dialogs.map((d) => d.handle)), onError);
  return { dismissed: dialogs };
}

/**
 * SW_MINIMIZE. Releases the foreground without closing anything -- a toast or a shell surface is not a
 * window this project opened, so `WM_CLOSE` (the dialog remedy above) is not the right verb for it. What a
 * launching browser actually needs is for something else to become the foreground window, and minimising
 * the current holder does exactly that, the same way a user alt-tabbing away from a toast would.
 */
const SW_MINIMIZE = 6;

// THE CHECK IS THE FOREGROUND HANDLE AFTER THE CALL, NOT `ShowWindow`'S OWN RETURN VALUE -- the identical
// trap `window-focus.ts`'s `activateScript` already documents for `SetForegroundWindow`. `ShowWindow`
// returns whether the window was PREVIOUSLY VISIBLE, not whether this call changed anything: a window
// already minimised, or one Windows refused to touch, reports exactly the same nonzero/zero either way.
// Trusting it here would report `cleared: true` for a foreground holder that never moved -- the false
// positive the dialog path avoids by enumerating AFTER dismissing, and the reason a capture pipeline
// keeps rediscovering "the API said yes" is not "the desktop agrees".
/** @param {string} handle */
const clearForegroundScript = (handle: string) => `
${USER32}
[A11yUser32]::ShowWindow([IntPtr]${handle}, ${SW_MINIMIZE}) | Out-Null
Start-Sleep -Milliseconds 120
$fg = [A11yUser32]::GetForegroundWindow()
if ($fg -ne [IntPtr]${handle}) { "CLEARED" } else { "STILL-HELD" }
`;

/**
 * Minimise the window currently holding the foreground, so a launching browser can take it.
 *
 * Bounded and degrade-safe like every other call in this module: a foreground holder this cannot clear is
 * reported, never thrown -- `prepareDesktop` still records what it found (`foregroundBlocker`'s
 * `owner`/`title`) whether or not the clear succeeded, and a capture proceeds on whatever desktop it gets.
 * Refuses a non-numeric handle outright rather than asking PowerShell to `[IntPtr]`-cast garbage.
 *
 * @param {string} handle
 * @param {(reason: string) => void} [onError]
 * @returns {Promise<boolean>} whether the foreground handle actually changed away from this window
 */
export async function dismissForegroundBlocker(handle: string, onError?: (reason: string) => void): Promise<boolean> {
  if (!/^\d+$/.test(String(handle ?? ""))) return false;
  const out = await powershell(clearForegroundScript(handle), onError);
  return out.trim() === "CLEARED";
}
