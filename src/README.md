# NVDA capture worker (Windows)

> **Standing up, repairing, or debugging a worker?** Use
> [`docs/nvda-worker-runbook.md`](../../../docs/nvda-worker-runbook.md) and the two
> scripts it drives — `scripts/provision-nvda-worker.ps1` (idempotent setup/repair)
> and `scripts/diagnose-nvda-worker.ps1` (read-only PASS/FAIL per layer, with the
> fix for each). The runbook also carries the error-string → real-cause table; the
> messages NVDA and guidepup emit are actively misleading. This file explains the
> mechanics and the hard-won quirks behind those scripts.

The proven recipe for driving **real NVDA** through a real browser and capturing
what it announces. This is the spike that proved the capture half of the core
bet (see `../../../docs/adr/0001-capture-architecture.md`). It is not yet the
productionised HTTP-service worker; it is the manual recipe that the bootstrap
script and Packer image will encode.

## What runs where

The capture **must run in an interactive desktop session** — NVDA is a GUI app
and needs a real desktop, a foreground browser window, and focus. A bare SSH
session has no interactive desktop, so launching the capture directly over SSH
produces empty announcements. We run it via a Scheduled Task with
`LogonType Interactive`, which executes in the logged-on user's session.

## One-time setup on the VM

Windows 11, an admin user logged into the console (so there is an interactive
session), reachable over SSH.

```powershell
# Node, Git (NVDA itself is optional: Guidepup manages its own portable copy)
winget install --id OpenJS.NodeJS.LTS -e --silent --accept-source-agreements --accept-package-agreements
winget install --id Git.Git -e --silent --accept-source-agreements --accept-package-agreements

# Project + deps
git clone https://github.com/a11ign/a11ign.git
cd a11y-witness; npm install

# `setup` zeroes ForegroundLockTimeout so the browser can take focus during
# capture; `install nvda` downloads the portable NVDA build pinned in
# @guidepup/guidepup's manifest.json into %LOCALAPPDATA%\guidepup.
npx --yes @guidepup/setup setup
npx --yes @guidepup/setup install nvda   # run from the repo: it reads the LOCAL guidepup's manifest

# Guidepup ships the Speech Viewer ON, and that window's focus event lands in the
# spokenPhraseLog delta — so every interaction probe records "NVDA Speech Viewer"
# instead of the page's response, making accessible and inaccessible pages
# indistinguishable. Turn it off in the installed config (see the gotcha below).
```

> **Version pairing is not optional.** guidepup starts only the NVDA its own
> `manifest.json` names (0.41.1: NVDA 2026.3.2, under
> `%LOCALAPPDATA%\guidepup\nvda\all\<version>\extracted`; override the root with
> `GUIDEPUP_SCREEN_READERS_PATH`), so upgrading guidepup needs `install nvda`
> again. It hosts the Remote Access relay itself, on `127.0.0.1:6837`, with a new
> key for each session, and needs Node 24 or later.

## How a clean start works

Every capture gets its own NVDA, its own Edge and its own copy of a profile, on both screen-reader backends (A11-1046; the
figures are in [`docs/clean-start-a11-1046.md`](../docs/clean-start-a11-1046.md)).

1. A capture that succeeded answers first, and `busy` is released at once. The worker then ends that capture's NVDA and Edge and
   prepares the next pair (`prepared-start.ts`). A request that arrives meanwhile waits, and the wait is counted.
2. A prepared start is taken only if it is unused, made for the same backend and browser launch line, both its processes run, and
   it is at most 2 minutes old. Otherwise it is ended and the capture makes a new one. An idle worker never restarts NVDA on a timer.
3. A profile is made once per Edge version (`seed-profile.ts`); each capture gets its own copy in a folder that is never used
   again, removed after the capture and, if that failed, at boot.
4. NVDA+F5 is not pressed on the first document. It is still pressed for a document that replaced it.
5. `cleanStart` on the record says what happened: whether the start was prepared (and why not), its age, the wait for it and the
   seconds of each part.

An authenticated capture still ends its session and browser before it answers (ADR 0038).

## Running a capture (in the interactive session)

`run-capture.cmd <url>` runs `capture.ts`, which launches Edge maximized, starts
NVDA, reads the page in browse mode (`nvda.next()`), and writes `transcript.json`.
Trigger it as an interactive scheduled task:

```powershell
$action = New-ScheduledTaskAction -Execute "C:\Users\<user>\a11ign\src\capture\nvda\run-capture.cmd" -Argument "https://example.com"
$principal = New-ScheduledTaskPrincipal -UserId "<user>" -LogonType Interactive -RunLevel Limited
Register-ScheduledTask -TaskName "a11ycap" -Action $action -Principal $principal -Force
Start-ScheduledTask -TaskName "a11ycap"
```

Then collect `transcript.json` and feed it to the judge on the control plane:
`npx tsx src/lab/judge-file.ts transcript.json "<the user's task>"`.

### A signed-in capture on the worker's own machine

```
node capture.ts <url> <outFile> [steps] --auth <plan.json>
```

**This runs on the worker's own machine, and its credentials must be fakes belonging to no account.** The login's secrets are read from THIS process's
environment by the names the plan gives (`fromEnv`), and the transcript is written to `<outFile>`: a real account's session would be on that disk.
It is the one authenticated capture that needs no remote channel. The CLI refuses a remote `--worker` for a request carrying `auth`, and the worker
answers `403` to one whose socket peer is not loopback (ADR 0038, Constraint 1), so `npm run witness -- <url> --login-flow … --worker <remote>` can never
run. The page itself may still be served from another machine: the browser opening it is a navigation, not the auth channel.

`plan.json` is the wire `auth` object, the same one a capture request carries: `login` (ending in `expect`, `fromEnv` only, no literals) and optionally
`idpOrigins`. A plan for #4086's fixture, whose IdP is a second port:

```json
{
  "login": [
    { "goto": "/login" },
    { "fill": { "field": "Email", "fromEnv": "IDP_USER" } },
    { "fill": { "field": "Password", "fromEnv": "IDP_PASSWORD" } },
    { "press": { "control": "Sign in" } },
    { "expect": { "kind": "heading", "name": "Account", "timeoutSeconds": 10 } }
  ],
  "idpOrigins": ["http://<fixture-host>:<idp-port>"]
}
```

It prints, in order: whether `A11Y_DIAG_SKIP_LOGIN_MARK` is set in this process (only the exact value `1` is; set, the run is the CONTROL and not a product
reading), then `HEADING NVDA announced: "…"` (the first phrase of the transcript that names a heading; the transcript begins after the login) or
`NO HEADING announced among N phrases`. A variable the plan names that is unset or empty stops the run with a sentence naming it before anything is launched.

### When Edge ends during a capture, and finding out why (A11-1183)

A browser that ends by an exception leaves a dump of Edge's own under its profile, and the profile is removed with the browser.
Before that, the worker reads the exception code, the faulting module, its version and the offset (`edge-crash-dump.ts`, nothing
else is read out). They are in the attempt's `browserCrash` mark, in `earlierAttempts[].crash`, and in the box's
`browser-crashed` entry, with `dump`: `read`, `none` (no dump, as for a hang) or `unreadable`.

After a Tab walk that left the page, the window is brought forward and the page loaded again. Each step of that leaves a
`keyboardReturnStep` mark before it starts, so the last one names the call a crash fell in.

A request with `"walkReturnLoop": { "seconds": 540 }` repeats the walk and that return alone, for finding causes only: the answer
has an empty transcript and says `diagnosticOnly`. `seconds` is 1 to 540, and `"crashBrowser": true` ends the browser once, at the
load, to show that the crash is read. Refused beside `auth` and `formState`.

## Gotchas learned the hard way

- **Interactive session is mandatory.** Over plain SSH, NVDA announces nothing.
- **Browser focus + timing.** Launch the browser maximized and wait ~12s before
  `nvda.start()`, or NVDA reads an empty/unfocused context.
- **Read the current item first.** `nvda.next()` moves *then* reads, so capture
  `itemText()` once at the top or the first heading is skipped.
- **Stop at the bottom, and ask NVDA where it is.** "Read next" re-announces the last
  item forever, but equal lines in a row sound the same. After a few identical phrases the
  line read moves the review cursor to the next line (numpad 9): "Bottom" and one more
  identical step end it `repeatBottom`, other words carry it on, and no answer ends it
  `repeatUnconfirmed`. The object read still stops on the identical phrases.
- **OpenSSH via Windows Update can hang.** Installing OpenSSH with
  `Add-WindowsCapability` may stall on Windows Update; installing the
  Win32-OpenSSH release from GitHub is the reliable path.
- **Focus the browser window explicitly — the #1 flakiness fix.** Do NOT rely on
  the launched browser taking the foreground. Call Guidepup's
  `windowsActivate("msedge.exe", "Edge")` before `nvda.start()`, or captures come
  back empty/partial. Use `windowsQuit` to close cleanly. This was a root cause
  of flaky captures.
- **A modal dialog silently freezes the session.** A whole-capture outage (0
  phrases even on a known-good page) was a Windows permission dialog blocking the
  interactive session, not an NVDA fault. Accept it on the console; it will not
  surface over SSH. The structured diagnostics (`afterStart.lastSpoken` empty +
  every read empty with no error) are what pinpointed it.
- **Do not manually `taskkill nvda.exe`.** Let Guidepup own NVDA's lifecycle via
  `nvda.start()` / `nvda.stop()`; killing it out from under Guidepup destabilises
  the speech-capture channel.
- **NVDA can go mute — still answering keystrokes, simply not speaking.**
  Stochastic, on a survival curve: across 1,939 corpus captures, when the worker
  kept NVDA for up to 25 of them, ~45% of instances reached that recycle. Since
  A11-1046 every capture starts a new NVDA, and nothing is carried to the next.
  The worker still retries once on a fresh NVDA before
  answering, unless the fault came too late in the hard-timeout budget for a retry to fit. If you edit this file, the thing to know is that
  `failIfScreenReaderIsMute` needs **two** signals — nothing spoken at startup
  *and* nothing heard in the read — because an empty read alone is not proof of a mute NVDA. A read of no line fails
  all the same, whatever NVDA said at the start, as `page-not-read` (`src/page-not-read.ts`, A11-1076).
- **Suppress Edge's first-run experience on a fresh profile.** A brand-new Edge
  profile shows a welcome/sign-in surface despite `--no-first-run`. On a page
  with no headings (or no controls), NVDA quick-nav escapes the empty document
  into that browser UI and records it as a phantom element ("Welcome to
  Microsoft Edge…", "Sign in to sync data"). Set the documented Edge policies
  before capturing: `HideFirstRunExperience=1` and `BrowserSignin=0` under
  `HKLM\SOFTWARE\Policies\Microsoft\Edge`. An established profile (like a
  long-used VM) doesn't show it, which is why this only bit a fresh CI runner —
  see `.github/workflows/capture-regression.yml`.
- **Operate controls in place during the form-field sweep.** A separate
  next/previous sweep to find a control fails on sparse pages: after the
  structural sweep the cursor sits at the end, so "next form field" returns
  nothing — the only control is the *current* position. Activate via the sweep's
  on-item callback instead. (Also: NVDA's "B" button quick-nav misses plain
  `<button>`s that "F"/form-field nav reaches.)
- **Turn the NVDA Speech Viewer OFF, or every interaction probe is worthless.**
  Guidepup's bundled `nvda.ini` sets `[speechViewer] showSpeechViewerAtStartup =
  True`. That window's focus event is announced, so it lands in the
  `spokenPhraseLog` delta captured right after activating a control: the
  disclosure and form-submit probes both came back `after: "NVDA Speech Viewer"`
  on *every* page, so an accessible page (which announces its error) and an
  inaccessible one (which is silent) looked identical — the 3.3.1 / 4.1.3 signal
  was destroyed while `capture-check` still reported all-pass, because it asserts
  the probe *fired*, not what it heard. Set it to `False` in
  `%LOCALAPPDATA%\guidepup\nvda\all\<version>\extracted\userConfig\nvda.ini`
  after installing; a reinstall resets it. With it off: `disclosure-good` →
  `"expanded"`, `disclosure-bad` → `""`, `forms-validation-good` → `"There is a
  problem. Email address is required."`, `forms-validation-bad` → `""`.
- **A screen reader without UIAccess cannot read elevated windows.** Guidepup runs
  `nvda_noUIAccess.exe`, so do NOT "fix" permission problems by running the worker
  or the browser elevated — NVDA would go silent on that window. Elevation is also
  what summons UAC, and with `PromptOnSecureDesktop=1` that dialog lands on the
  secure desktop, where it is both unreadable by NVDA and unclickable by
  automation: fatal on a headless VM. Nothing in the capture path needs elevation.
  Set the firewall profiles' `NotifyOnListen` to `False` so a listening program can
  never raise the "allow this app" dialog either.
- **Capture the `spokenPhraseLog` delta, not just `lastSpokenPhrase`, after
  activating something.** A live-region alert (e.g. a form error) is often
  immediately followed by a focus move or document re-announce that overwrites
  `lastSpokenPhrase`, hiding the alert. Snapshot the log length before, then take
  everything announced after.

## Guidepup API reference

The authoritative API is the Guidepup docs, not the bundled `.d.ts`:
[intro](https://www.guidepup.dev/docs/intro),
[NVDA class](https://www.guidepup.dev/docs/api/class-nvda),
[Guidepup class](https://www.guidepup.dev/docs/api/class-guidepup).
Methods we rely on: `nvda.start/stop`, `next/previous` (arrow read), `perform(command)`
(quick-nav via `keyboardCommands`, e.g. `moveToNextHeading`/`moveToPreviousHeading`,
no `moveToTop`), `press(key)` (key on the focused control, e.g. "Tab"/"Space"/"Control+Home"),
`act` (Enter on the focused item), `lastSpokenPhrase`/`spokenPhraseLog`. For NVDA,
`itemText` equals `lastSpokenPhrase`. Top-level helpers: `windowsActivate`, `windowsQuit`.

## Portable NVDA: caveats (from the official NVDA user guide)

Guidepup installs and drives a **portable** copy of NVDA. Per the
[official NVDA user guide](https://download.nvaccess.org/releases/2026.1.1/documentation/userGuide.html#NavigatingWithNVDA),
portable/temporary copies have restrictions, notably **no browse mode in Windows
Store (UWP) apps**. We drive **desktop (Win32) Edge**, where browse mode works
(every capture confirms it), so this does not affect us — but the worker must
**not** be pointed at a UWP/Store-app browser, where the read-through would be
empty.

Also, a warning learned the hard way: older `@guidepup/setup` installed the
portable NVDA under `%TEMP%`, and Windows temp cleanup **silently gutted it** —
`library.zip`, `nvda_slave.exe` and `nvdaHelperLocal.dll` deleted, leaving
`nvda.exe` as a 77 KB stub that launches and dies. The symptom was
`Timed out waiting for NVDA to be running` with no `nvda.log` at all, three days
after the last good capture. guidepup 0.29.2 installs to `%LOCALAPPDATA%\guidepup`
instead, which cleanup does not touch; use `GUIDEPUP_SCREEN_READERS_PATH` if you
need it somewhere else. The old `--nvda-install-dir` flag no longer exists — the
CLI was rewritten into `setup` / `install` subcommands in 0.24.0.

Navigation model (same guide): NVDA has **browse mode** (single-letter quick-nav
by element type — h headings, d landmarks, f form fields, etc.), **focus mode**
(keystrokes go to the control; toggle with **NVDA+Space**), and **object
navigation**. The structural passes use browse-mode quick-nav; operating
controls (Layer 2 part 2) will use focus mode.

## Sample output

`../../spike/fixtures/nvda-w3c-bad-before.json` is a real capture of the W3C WAI
"Before" (deliberately inaccessible) demo. It audibly contains the real defects:
unlabelled graphics, "Click here" links, and visual headings not marked up as
headings.

## Running `capture-check` on a live worker

It refuses, and that is deliberate: NVDA is a single machine-wide resource, so the check and
the worker would drive the same screen reader and whichever finished first would stop the
other's. Stop the worker, run the check **in the interactive session** (a scheduled task —
`utmctl exec` and SSH are session 0 and report the missing desktop as `NVDA is not supported`),
then **start the worker again**, which the check does not do for you.

```powershell
Stop-ScheduledTask -TaskName a11ysrv
Get-Process node -EA SilentlyContinue | Stop-Process -Force   # note: this orphans NVDA
Start-ScheduledTask -TaskName capcheck                        # LogonType Interactive
# ... read C:\Users\<user>\capcheck.log ...
Start-ScheduledTask -TaskName a11ysrv
```
