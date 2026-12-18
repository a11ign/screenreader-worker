# Minimise the console window this script runs in (A11-692).
#
# `run-server.cmd` is started by the a11ysrv scheduled task inside the logged-on desktop session, so the worker lives
# in a visible cmd.exe console. On a box's first capture that console held the foreground when Edge did not take it,
# and NVDA read "C: WINDOWS SYSTEM 32 cmd dot exe" as the page. SW_MINIMIZE rather than SW_HIDE: the window stays in
# the taskbar for an operator, and nothing is closed.
#
# powershell inherits run-server.cmd's console, so GetConsoleWindow returns that window. Best-effort: with no console
# window (a pseudo-console host) the handle is zero and this does nothing. Always exits 0.
# Style note: `#` line comments and no param() block, matching the other scripts here.

$ErrorActionPreference = 'Stop'
try {
  if (-not ('A11y.ConsoleWindow' -as [type])) {
    Add-Type -Namespace 'A11y' -Name 'ConsoleWindow' -MemberDefinition @'
      [DllImport("kernel32.dll")] public static extern IntPtr GetConsoleWindow();
      [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
'@
  }
  $handle = [A11y.ConsoleWindow]::GetConsoleWindow()
  if ($handle -ne [IntPtr]::Zero) {
    [void][A11y.ConsoleWindow]::ShowWindow($handle, 6)
    Write-Output "[minimise-own-console] minimised console window $handle"
  } else {
    Write-Output "[minimise-own-console] no console window to minimise"
  }
} catch {
  Write-Output "[minimise-own-console] not minimised: $($_.Exception.Message)"
}
exit 0
