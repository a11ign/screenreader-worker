// server.ts — NVDA capture worker as an HTTP service.
// MUST run in an interactive desktop session (see run-server.cmd + the README).
//   POST /capture  { url, task?, steps?, probeForms?, probeFocus?, probeTables?, probeNavigation?, captureId?,
//                    async? }   -> async:true returns 202 {captureId} at once and delivers the result to
//                                  the store; poll GET /capture/<id>. Requires captureId.
//                                          -> { url, screenReader, transcript, task }
//                                             `timeStart: true`, for measuring only, starts a new NVDA logging
//                                             at DEBUG and marks its start-up stages (A11-1046).
//                                             `walkReturnLoop: { seconds, crashBrowser? }`, for finding causes only (A11-1183),
//                                             repeats the Tab walk and the keyboard's return; never a reading
//                                             `loadBeforeEveryProbe: true`, for measuring only, loads the page before
//                                             each focus probe and the presses even where it is unchanged (A11-1046).
//   GET  /capture/<captureId>              -> the response that POST returned, replayed verbatim,
//                                             or 202 while it is still running, or 404 if unknown.
//                                             Name a capture in the POST and it survives a lost socket.
//   GET  /health                           -> { ok, screenReader, busy, code, environment }
// NVDA is a single shared resource, so captures are serialized.
import { createServer } from "node:http";
// Kept in their own module so a Linux test can import them without reaching guidepup through
// this file's `capture-core` import — see file-version.ts. Re-exported below, unchanged.
import { createVersionSampler, fileProductVersion, powershellValue } from "./file-version.ts";
// Re-exported so every existing importer of `server.ts` is unchanged by the move.
export { fileProductVersion, powershellValue } from "./file-version.ts";
import { readEdgeUpdaterGuard, unreadEdgeUpdaterGuard } from "./edge-updater-guard.ts";
import { existsSync, openSync, readFileSync } from "node:fs";
import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import { createRequire } from "node:module";
import { freemem, totalmem, uptime as osUptime } from "node:os";
import { dirname, extname, join, resolve } from "node:path";
import { statfs } from "node:fs/promises";
import {
  browserAvailable, CAPTURE_PROTOCOL_VERSION, captureWithNvda, forgetScreenReader,
  screenReaderSettings,
  screenReaderReady, shutdownScreenReader, noteReaderChannelLost, warmUpScreenReader, endCaptureBrowser, runningBrowserApp, prepareNextStart, endPreparedStart,
} from "./capture-core.ts";
import { CAPTURE_WINDOW_SIZE, configuredBrowser, browserProfileDir, resolveBrowser } from "./browsers.ts";
import { createAttemptTracker, createWorkerRelease, endFrozenAttempt, isAbandonment, type LastAbandoned } from "./abandoned-capture.ts";
import { CAPTURE_HARD_TIMEOUT_DEFAULT_MS, PROBE_FLAGS, viewportFromMarks } from "./capture-pure.ts";
import { isLocallyRecoverable } from "./worker-recovery.ts";
import { codeVersion } from "./code-version.ts";
import { probeWindowOwner, foregroundBlocker } from "./desktop-dialogs.ts";
import { dialogCache, foregroundCache, sampleDesktopDialogs, prepareDesktop,
  startForegroundWatch } from "./desktop-prepare.ts";
import { powershell } from "./powershell.ts";
import { askDevToolsList, createEdgeWatch, watchAttempt } from "./edge-freeze.ts";
import { proveEdgeLook } from "./edge-thread-look.ts";
import { CDP_PORT } from "./browser-session.ts";
import { createDisplaySampler } from "./display-sample.ts";
import { closeSurplusTabs } from "./browser-session.ts";
import { createBrowserMemoryWatch, readBrowserProcesses, limitFromEnv, DEFAULT_RENDERER_LIMIT_MB,
  DEFAULT_FREE_MEMORY_FLOOR_MB } from "./browser-memory.ts";
import { createBrowserGuard } from "./browser-guard.ts";
import { createJsDialogWatch, raceWithDialogWatch } from "./js-dialog-watch.ts";
import { faultCode, FAULT } from "./capture-faults.ts";
import { failureAnswer, retryBudget, withHardTimeout } from "./hard-timeout.ts";
import { earlierAttemptsField, setAsideFailedAttempt, type EarlierAttempt } from "./earlier-attempts.ts";
import { createResultStore, isValidCaptureId, storedResultResponse } from "./capture-results.ts";
import { authAcknowledgement, authGate, authOptionsFor, LONGEST_CODE_WAIT_MS, retentionFor } from "./auth-flow.ts";
import { removeLeftovers } from "./seed-profile.ts";
import { frozenPageOptionsFor } from "./frozen-page.ts";
import { pageTimelineOptionFor } from "./page-timeline/request.ts";
import { walkReturnLoopOptionFor } from "./walk-return-loop.ts";
import { pageTimelineLogLine } from "./page-timeline/assemble.ts";
import { treeRecordingField, treeRecordingLogLine } from "./own-nvda/tree-recording.ts";
import { answerClock } from "./start-timing.ts";
import { edgePolicy, guestDiagnostics, guidepupNvdaFolder, processCounts, redactRelaySecrets, screenReaderState,
  screenReaderDefaults, treeSize } from "./diagnostics.ts";
import { killStrayBrowsers, pruneEdgeProfile, reportBrowserPolicyDrift,
  readOrStampProfileIdentity } from "./browser-profile.ts";
import { requestedOwnPace } from "./own-nvda/pace.ts";
import { backendEnvironment, requestedBackend, requestedStepPause, requestedPressAtOnce, requestedPressEnd, requestedPressEndCheck, requestedCatchUp, requestedFocusPlace, requestedTreeRecording } from "./screen-reader-backend.ts";
import { applyRequestedLogLevel, applyCaptureSettings, captureSettingsDigest } from "./nvda-logging.ts";
import { trimAlreadyDone } from "./windows-trim.ts";
import { createLogWriter, silenceStreamErrors } from "./server-log.ts";
import { boxErrors, createDiskWatch, noteCaptureFault, noteServerCrash } from "./box-errors.ts";
import { isEntryPoint } from "./is-entry-point.ts";
import { fileURLToPath } from "node:url";

// JSON from the browser or the page (a CDP reply, a `page.evaluate` result, a request body): its shape is the other end's, and
// modelling it is a job of its own. Named once here so the boundary is greppable and `no-explicit-any` still bites everywhere else.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Untyped = any;

/**
 * Was this file RUN, or merely imported?
 *
 * `createServer` above is inert; `listen` below is what serves and warms up NVDA. Until this predicate
 * existed, importing this module STARTED THE WORKER: measured on a Mac, `node -e "import('./server.ts')"`
 * logged "listening on :8765", began "warming up NVDA (worker start)", and then hung holding the listener
 * until SIGTERM. On a guest that starts a screen reader — and this project's own notes are explicit that
 * repeated NVDA starts are what produce the `nvdaHelperRemote (injection_terminate)` modal that wedges a
 * box, and that "nothing may restart NVDA while a worker is idle".
 *
 * That import is not hypothetical: CLAUDE.md makes it the only real check that an .mjs file still loads,
 * because neither lint nor tsc can see a ReferenceError at import — a fault this repo has already had in
 * `capture-core.ts`. The worker's own entry point was the one file that check could not be run against.
 */
const IS_MAIN = isEntryPoint(import.meta.url, process.argv[1]);
const execFileAsync = promisify(execFile);


const PORT = Number(process.env.A11Y_PORT || 8765);
// `worker.log`, NOT `server.log`, and the split is the whole point.
//
// `run-server.cmd` line 96 is `node server.ts 2>> server.log`, so cmd.exe holds a write handle on that
// file for node's ENTIRE lifetime — and this process was appending to the same path. Measured 2026-09-02
// across all five boxes: a 40-line tail spanning ten restarts over two days contained only launcher
// output, the ForegroundLockTimeout script and node's DEP0190 warning. Not one line from this logger,
// although it demonstrably works — `warming up NVDA` and `warm: NVDA is up and answering` appear on the
// console the same day.
//
// `createLogWriter` wraps its append and falls back to the console — "the console is the file's fallback"
// — so a refused write is invisible BY DESIGN. That is what let this persist, and it is why the fix is to
// stop two processes writing one file rather than to make the failure louder.
//
// The cost of not having it: a capture held `busy` from 03:00 to 06:32 and stalled a corpus recapture for
// three and a half hours. Both bounded timeouts that should have ended it did not fire, and the log that
// would say which contained nothing from the period. That fault is still undiagnosed for this reason
// alone — see known-gaps §24.
//
// The launcher keeps `server.log` and every comment in it stays true: it owns lifecycle and IMPORT-time
// crashes, which happen before this logger exists. This owns runtime. One writer each.
const LOG_PATH = process.env.A11Y_SERVER_LOG || "worker.log";

// Log to the console AND the file, from here rather than by redirecting the launcher.
//
// The launcher used to send everything to server.log, which left the VM's console window
// blank: a worker mid-capture and a wedged worker look identical if neither prints anything,
// and a capture takes ~12s, which reads as a hang to anyone watching the guest.
//
// Doing it in-process rather than piping through PowerShell's Tee-Object, which on Windows
// PowerShell 5.1 has no -Encoding parameter and writes UTF-16 -- that changed the log's
// encoding mid-file and broke every existing reader of it.
//
// The writer itself lives in server-log.ts, where it can be tested: this file needs guidepup, and
// the console write below used to be OUTSIDE the try that guarded the append -- an EPIPE from a parent that
// had gone away then reached the uncaughtException handler, which logged, which wrote to the same broken
// pipe. That loop reached 354 GB. See that module's header.
silenceStreamErrors(process.stdout);
const log = createLogWriter({ path: LOG_PATH });
/** Beside the log: the box's own errors, and the launcher's log that says how the last run ended. */
const besideLog = (name: string) => join(dirname(resolve(LOG_PATH)), name);

// A11-1061. Looked at once a minute and at start, never inside a capture.
const DISK_CHECK_MS = 60_000;
const checkDisk = createDiskWatch({
  freeBytes: async () => {
    const { bavail, bsize } = await statfs(process.cwd());
    return bavail * bsize;
  },
});
let diskTimer: ReturnType<typeof setInterval> | null = null;

/** Only the worker that serves keeps the file: a process that imports this module must write nothing. */
function startBoxErrors() {
  boxErrors.keepIn(besideLog("box-errors.json"), log);
  noteServerCrash(besideLog("server.log"));
  void checkDisk();
  diskTimer = setInterval(() => { if (!busy) void checkDisk(); }, DISK_CHECK_MS);
  diskTimer.unref();
}

/**
 * Roll `server.log` over at boot if it has grown too big.
 *
 * The log never rotated. It is appended to for the life of a guest, survives reboots by design (the
 * record of a worker's death is in the previous run's lines), and the guests have a 64 GB disk they
 * never otherwise fill — so this was a slow-motion outage nobody would notice until a capture failed
 * for a reason unrelated to accessibility.
 *
 * Done at BOOT and nowhere else, so it can never interleave with a capture's own logging.
 */
/**
 * Boot-time hygiene: bound the Edge profile and clear strays from a previous worker.
 *
 * At boot and nowhere else, because a capture owns Edge for its whole duration -- see
 * browser-profile.ts for the measurements that made this necessary (a 511 MB profile and 5 orphaned
 * Edge processes on the slowest of three otherwise identical guests).
 */
const TRIM_MARKER = resolve(process.cwd(), ".windows-trimmed");

/**
 * Strip Windows' background services and apps, once per guest.
 *
 * Detached and unawaited on purpose. The work is minutes of synchronous PowerShell, and this worker has
 * to keep answering `/health` throughout -- `worker-ctl.sh up` and `worker:deploy` both gate on that
 * endpoint, so a blocking trim would look exactly like a failed deploy. The child writes the marker
 * itself, so an interrupted trim simply runs again next boot rather than half-recording success.
 *
 * Opt-out with A11Y_SKIP_TRIM=1 -- worth having on a guest being debugged, where an unattended process
 * removing operating-system components is one variable too many.
 */
function trimWindowsAtBoot() {
  if (process.platform !== "win32" || process.env.A11Y_SKIP_TRIM === "1") return;
  if (trimAlreadyDone(TRIM_MARKER)) return;
  try {
    // The sibling wears this module's own extension: `.ts` when the guest runs the source (Node 24 strips the types), `.mjs`
    // beside `dist/server.mjs`, where Rslib emits `windows-trim` as an `exports` entry and no `.ts` exists.
    const script = fileURLToPath(new URL(`./windows-trim${extname(fileURLToPath(import.meta.url))}`, import.meta.url));
    // Its output goes to a file, not /dev/null. A detached child with stdio "ignore" that dies on
    // startup leaves no trace anywhere, which is exactly how this failed silently on three boots.
    const out = openSync(`${TRIM_MARKER}.log`, "a");
    const child = spawn(process.execPath, [script, TRIM_MARKER],
      { detached: true, stdio: ["ignore", out, out] });
    child.unref();
    log("windows trim started in the background (once per guest; see .windows-trimmed.json)");
  } catch (error) {
    // Trimming is an optimisation, never a precondition for serving captures.
    log(`windows trim could not start: ${(error as Untyped).message}`);
  }
}

async function tidyBrowserAtBoot() {
  try {
    reportBrowserPolicyDrift(edgePolicy(), log);
    // Opt-in, and at boot so it is in force before NVDA warms up. Unset by default: NVDA writes a lot at
    // DEBUG and this pipeline measures per-capture timing.
    // NOT opt-in, unlike the log level below, and the difference is what each costs. Debug logging changes
    // TIMING on a pipeline that measures timing. This changes what NVDA SAYS — the thing being measured —
    // so it must hold for every capture, or the corpus carries two kinds of evidence.
    const nvdaConfigs = nvdaConfigPaths();
    applyCaptureSettings(nvdaConfigs, log);
    applyRequestedLogLevel(nvdaConfigs, log);
    // Only OUR browser's strays. Killing every Chromium image would take out a browser somebody had open
    // on the guest for a reason, and at boot we can only justify killing what a previous worker left.
    const image = BROWSER.image.replace(/\.exe$/i, "");
    const strays = processCounts([image])?.[image] ?? 0;
    killStrayBrowsers({ count: strays, image: BROWSER.image }, log);
    // `treeSize` walks up to 200,000 directory entries SYNCHRONOUSLY, and the prune then deletes recursively.
    // Both ran inside the `listen` callback, so the port was bound while the event loop could not turn — the
    // worker accepted connections and answered none, which is indistinguishable from a dead one. Yielding
    // first is what makes the "hygiene is not a precondition for serving" comment below actually true: the
    // walk still costs what it costs, but `/health` can answer while it happens.
    await new Promise((resolve) => setImmediate(resolve));
    const profileDir = browserProfileDir(BROWSER);
    const leftovers = await removeLeftovers(profileDir); // A11-1046: capture profiles an earlier worker could not delete
    if (leftovers.removed || leftovers.failed) log(`capture profiles left at boot: ${leftovers.removed} removed, ${leftovers.failed} not`);
    await pruneEdgeProfile(profileDir, treeSize(profileDir)?.megabytes ?? null, log);
  } catch (error) {
    // Hygiene is not a precondition for serving. Say what went wrong and carry on.
    log(`browser tidy-up at boot failed: ${(error as Untyped).message}`);
  }
}

/**
 * THE STATE INVENTORY — architecture audit §6.2, "700 lines of policy and fifteen loose state variables".
 *
 * Below this comment is every module-level mutable this file owns (a second, smaller group — `dialogCache`
 * and `foregroundCache` — lives in `desktop-prepare.ts` and is only READ here; see the comment above
 * `readiness()`). Sixteen touchpoints in total, inventoried by what writes each, what reads it, and —
 * the question that actually mattered, per the `prepareDesktop` fence this mirrors — whether an abandoned
 * or concurrent operation can reach it while stale.
 *
 * | state | scope | why |
 * |---|---|---|
 * | `busy` | per-capture | Claimed and released around exactly one capture; the ordering itself is `busy-claim.test.ts`'s whole subject. Correct. |
 * | `inFlight` | per-capture | **WAS THE BUG.** Set at the start of a capture, never reset — so it silently answered `/progress` as "still capturing the last one" forever after every worker's first capture, on an idle box reporting `busy: false`. Measured in production (see `fleet-status.mjs`'s own defensive comment). Fixed 2026-09-06: cleared in the same `finally` as `busy`. This is the `dialogCache` shape exactly — per-capture data surviving in module scope past the capture's own lifetime — found by asking the same question of every variable rather than of this one by accident. |
 * | `results` | per-process, by design | A bounded (8-entry) history across MANY captures — that persistence is the feature (`GET /capture/<id>` surviving a lost socket), not a hazard, and `capture-results.ts`'s own header argues the bound and the eviction policy. |
 * | `browserMemory` (`browser-memory.ts`) | per-process sample | The capture browser's process list, read on a timer and after each capture, never on `/health`'s path; it reports its own age. Its over-limit verdict is acted on, not remembered: the browser is ended and the next sample sees a clean one (A11-650). |
 * | `capture` (the watchdog's armed promise, `browser-guard.ts`) | per-capture | Armed by `beginCapture`, disarmed in `runCapture`'s `finally` and once it has fired, so a late tick cannot end the NEXT capture's browser. |
 * | `worked` (`captures`/`failures`/`recoveries`) | per-process, by design | Cumulative counters across the worker's whole life — `/health.vitals` and the pool's degradation detection need exactly this, not a per-capture reset. |
 * | `consecutiveRecoveries` | per-process, by design | A rolling window ACROSS captures on purpose — it is the circuit breaker's memory, and resetting it per-capture would delete the thing it exists to count (a STREAK). |
 * | `environmentCache` / `environmentMeasuredAt` | per-process | A 5 s TTL cache of facts that do not change per capture (guidepup version, digest, profile, protocol) — never per-capture data. Neither the display nor the three PowerShell-read versions are in it: `displaySampler` (`display-sample.ts`) and `versionSampler` (below) hold them, and `currentEnvironment` merges each one's last sample in with its age on every call (#2673, #2684). |
 * | `bootConstants` (Map) | per-process | `windowsVersion`'s memo, read by `versionSampler` alone since #2684 — never on `/health`'s request path. Fixed until whatever would restart this process anyway (a reboot). |
 * | `fltCache` | per-process | `ForegroundLockTimeout`, applied once per session by `run-server.cmd` before this process starts; cannot change under a running worker. |
 * | `warm` / `warming` / `warmAttempts` / `lastWarmAttempt` | per-process, by design | NVDA's warm-up lifecycle spans the whole process — `warming` is a mutex against two concurrent warm attempts fighting over one screen reader, and the attempt budget/cooldown are explicitly meant to survive across captures (see the comment above `MAX_WARM_ATTEMPTS`). |
 *
 * **The one hazard this shape can hide is a per-capture value that nothing ever clears — `inFlight` was
 * exactly that, and it is the only one found.** Every other mutable here is per-process because the
 * feature it serves genuinely spans the process's life, not because nobody asked the question.
 *
 * **No split follows from this table, and that is a finding rather than a default.** The state groups
 * cleanly by the CONCERN that already owns it elsewhere in this package (`capture-results.ts` for
 * `results`, `desktop-prepare.ts` for the dialog/foreground pair, `diagnostics.ts`/`file-version.ts`
 * for the environment facts) — what remains here is irreducibly the HTTP-request and process-lifecycle
 * policy that ties those concerns to the five routes this file serves, which is one cohesive job, not
 * several unrelated ones sharing a file by accident. The routing being nine lines is not the defect the
 * audit asks about; this table is the answer to whether the other 700 are one policy or several.
 */
let busy = false;
// The browser cleanup after the last capture, while it runs. A request that has claimed `busy` waits for it, so it
// never meets a half-ended browser, and is never refused for it (A11-650).
let cleaning: Promise<void> | null = null;

/**
 * Recent capture outcomes, so a lost response does not destroy a finished capture.
 *
 * In this process rather than in `capture-results.ts` as module state, because a store owned by the module
 * would be shared by any test that imported it and the leakage between cases would be invisible.
 */
const results = createResultStore();

const ENVIRONMENT_CACHE_MS = 5_000;

// Every probe is opt-in over the wire and defaults to off, so an old client keeps the old
// behaviour and no capture pays for a probe it did not ask for. Extracted from the handler
// because each default is a branch and the handler sat at the complexity ceiling.
// The worker reports its own code over the channel it serves on — see `code-version.ts` for why that
// channel, and not `utmctl exec`. Wrapped here because a worker that cannot hash itself can still capture,
// and saying so beats refusing to start.
function reportedCodeVersion() {
  try {
    return codeVersion();
  } catch (e) {
    log(`could not compute code version: ${(e as Untyped).message}`);
    return "unknown";
  }
}

const CODE_VERSION = reportedCodeVersion();

/**
 * The browser this guest is configured to drive. One lookup, so /health and the capture path agree.
 *
 * `configuredBrowser` never throws — a typo in `A11Y_BROWSER` must not stop this process binding its port,
 * because a worker that does not answer /health is indistinguishable from a dead machine and this project
 * has already spent two days on that mistake. It falls back and reports instead, and the report is what
 * `/health` carries below.
 */
const { app: BROWSER, error: BROWSER_CONFIG_ERROR } = configuredBrowser();

/**
 * BOUNDED, because this is synchronous and `/health` depends on it.
 *
 * It had no timeout, and that is why this worker has repeatedly "looked dead": `execFileSync` blocks Node's
 * event loop for as long as the child runs, `/health` calls this for the Edge and NVDA version strings, and on
 * a guest where PowerShell was slow the loop stopped turning altogether. The port stayed open and nothing ever
 * answered — which reads as a hung worker rather than a blocked one, and sent this session chasing guest
 * memory, the browser and the screen reader in turn.
 *
 * Bounded was a mitigation, not the fix: a bounded call still blocks for its whole bound, and `/health`
 * still called it whenever the memo below had nothing to give -- an "unknown" read, or a file that had just
 * changed on disk. #2684 is that fix: `windowsVersion`, `screenReaderVersion` and `browserVersion` are all
 * sampled on a timer now (`versionSampler`, below `displaySampler`), and none of the three is read from
 * `/health`'s request path any more.
 */

/**
 * `windowsVersion`'s memo. Fixed for the life of the process -- a reboot is what changes the Windows build,
 * and a reboot restarts this process. See `versionSampler` for where it is read now, and why asynchronously.
 */
const bootConstants = new Map();

function packageVersion(name: Untyped) {
  try {
    const require = createRequire(import.meta.url);
    const packagePath = require.resolve(`${name}/package.json`);
    return JSON.parse(readFileSync(packagePath, "utf8")).version || "unknown";
  } catch {
    return "unknown";
  }
}

function runtimeEnvironment() {
  return {
    measuredAt: new Date().toISOString(),
    screenReader: "NVDA",
    // `screenReaderVersion` (#1953-adjacent) and `browserVersion` are NOT built here, for the same reason
    // `displayMode`/`displayAdapter` are not (#2673): each is a PowerShell round trip that used to re-run
    // on THIS function's 5 s rebuild whenever the read had not yet succeeded or the binary had changed on
    // disk. `versionSampler` reads them on a timer and `currentEnvironment` merges the last sample in, with
    // its age (#2684).
    //
    // The capture cache keys on this pair, exactly as it keys on `os` and `architecture`, and for the same
    // reason: a fleet can have more than one image, and now more than one BROWSER. It was the literal
    // string "Microsoft Edge" while there was only ever one — a constant standing in for a variable, which
    // is only correct until it is not.
    browser: BROWSER.name,
    guidepupVersion: packageVersion("@guidepup/guidepup"),
    // WHICH NVDA SETTINGS THIS GUEST CAPTURES UNDER, as a digest — a cache-key input for the same reason
    // `browserVersion` is one, and the reason is not that defaults are sacred.
    //
    // `reportLanguage` is ON by decision (see `CAPTURE_SETTINGS`): at NVDA's default, a 3.1.2 failure is
    // announced as a CHANGE OF VOICE and no text, so a pipeline capturing speech as text cannot see it.
    // Turning it on makes NVDA speak the language. That CHANGES WHAT NVDA SAYS, which is the definition of
    // an evidence change — so two guests disagreeing about it must never share a cache entry, and a
    // capture taken before it must never be reused after it.
    //
    // A digest rather than the settings themselves: the key wants one comparable value, and the full
    // settings are already on `/diagnostics.screenReaderSettings` for anyone asking what changed.
    screenReaderSettings: captureSettingsDigest(),
    // WHICH PROFILE THIS GUEST CAPTURES AGAINST (#561), a cache-key input for the same reason
    // `screenReaderSettings` is: it changes what NVDA says. A cold `--user-data-dir` shows Edge's
    // first-run surface, which NVDA's quick-nav escapes into and records as page content, and a LEARNING
    // profile is what drove the U+FFFC artefact from 3% to 31% of affected captures.
    //
    // `adopted` for a profile that predates the stamp -- and that literal is exactly what
    // `environmentKey` defaults an absent field to, so every capture already on disk keeps its key. Not
    // memoised: a profile can be wiped under a running worker, and noticing that is the whole point.
    browserProfile: readOrStampProfileIdentity(browserProfileDir(BROWSER), { log }).identity,
    nodeVersion: process.version,
    // `windowsVersion` is NOT built here, for the same reason as `screenReaderVersion`/`browserVersion`
    // above: it is half of the capture cache's `os` field, and reading it here is what silently changed a
    // capture's environment key on a loaded guest, measured at 8 s and then 25 s on this fleet. `versionSampler`
    // reads it on a timer instead, so a capture's key still cannot depend on how loaded the guest was, and
    // now also never blocks a `/health` rebuild while it retries (#2684).
    // The guest's architecture, from the worker process itself -- free, and no PowerShell round trip.
    // Part of the capture cache key: an ARM64 guest and an x64 one are different environments, and
    // without this the cache treats their evidence as interchangeable.
    architecture: process.arch,
    workerCode: CODE_VERSION,
    // What the evidence means, and what the host's capture cache keys on. See capture-core.ts.
    captureProtocol: CAPTURE_PROTOCOL_VERSION,
    // Which provisioning built this guest. Written by provision-nvda-worker.ps1 rather than
    // hashed on the host, so it describes what the guest ACTUALLY has -- provisioning changes
    // NVDA's config, Edge's policies and ForegroundLockTimeout, all of which change the evidence.
    provisionRevision: provisionRevision(),
    // `displayMode` (#1953) and `displayAdapter` (#2063) are NOT built here: each is a PowerShell round trip,
    // and this function runs on `/health`'s path. `displaySampler` reads them on a timer and
    // `currentEnvironment` merges the last sample in, with its age (#2673).
    // THE SIZE OF THE WINDOW THIS WORKER ASKS EDGE FOR (#1561), which is a different fact from the line
    // above: the desktop is an upper bound and this is the request. What the page was actually laid out
    // at is a third fact again, measured per capture and merged in further down (#1513) -- deliberately
    // NOT here, since this object is also /health's answer and a page's width is not the worker's.
    //
    // A cache key AND a `MUST_MATCH` field, because deployment is rolling: a guest still on the pre-pin
    // code launches `--start-maximized` at the same `captureProtocol`, and the protocol cannot tell the
    // two apart. Absent reads as `"maximized"` (`environmentKey`), which is exactly what such a guest is.
    //
    // A CONSTANT, not a read: the window is what this worker's own launch flags say, so the honest source
    // is the flag list itself. A read of the live window would report whatever Edge was CLAMPED to, which
    // is the same number `displayMode` already gives and not the one that separates two code versions.
    windowSize: CAPTURE_WINDOW_SIZE,
  };
}

// run-server.cmd changes into the checkout before starting Node, so resolve the stamp from the
// actual checkout rather than assuming the account is named `witness`. Prebuilt VMs and a manual
// bootstrap may use any Windows username; a hardcoded profile path silently turned every such
// worker into an `unstamped` cache environment.
const PROVISION_STAMP = resolve(process.cwd(), "provision-revision.txt");

function provisionRevision() {
  try {
    return readFileSync(PROVISION_STAMP, "utf8").trim() || "unstamped";
  } catch {
    // A guest provisioned before the stamp existed. Named rather than blank so a cache miss
    // caused by re-provisioning is explainable after the fact.
    return "unstamped";
  }
}

/**
 * WHICH GRAPHICS ADAPTER THIS GUEST IS RUNNING ON -- the second half of the seam #1953 found (#2063).
 *
 * Measured on this fleet: workers 2-6 on the Intel adapter at 1024x768, workers 7-11 on `Microsoft Basic
 * Display Adapter` after the driver install failed rc 1014, and every other reported field identical
 * across all ten -- including `provisionRevision`, because that stamp is written by the provisioning
 * script and so records which run happened rather than what it achieved.
 *
 * ## `Win32_VideoController`, every controller, SORTED
 *
 * A box can have more than one, and `Select-Object -First 1` would make this value depend on CIM's
 * enumeration order -- two identical boxes reporting different adapters is the failure mode a consistency
 * field is least able to survive. All of them, sorted, joined: one comparable string per box whatever the
 * order the objects arrive in.
 *
 * ## Not memoised, and `"unknown"` rather than absent
 *
 * Both for `displayMode`'s reasons, one paragraph down from here: a driver install is exactly what
 * changes this value under a running worker, so a `bootConstant` would report the adapter the worker
 * booted with for the rest of its life -- which is the state this field exists to make visible. And
 * `fleetConsistency` skips an absent value, so a guest whose adapter cannot be read would silently rejoin
 * the "nobody disagrees" population; `"unknown"` is comparable, and visibly not the Intel adapter.
 *
 * ## REPORTED, NEVER GATED
 *
 * It is in `fleet-consistency`'s `REPORTED_ONLY` rather than `MUST_MATCH`, so a guest that does not send it
 * reads as `unreported` and names a gap instead of refusing every capture. Deployed 2026-09-23T18:02Z; the
 * fleet then split on hardware (`UHD` against `HD`), which is a second reason not to gate it. `ceo`'s ruling
 * on #2063. On 2026-09-22 workers 7-11 sat at 640x480 under a `provisionRevision` identical to their peers':
 * a stamp records which provisioning ran, never what it achieved, so the adapter is the only field that can
 * tell those two boxes apart. It is a different fact from `displayMode`: that is what the screen currently
 * holds, and this is what could hold it.
 *
 * ## Sampled on a timer, never on a request (#2673)
 *
 * `async`, and read by `displaySampler` beside `displayMode`. See `display-sample.ts` for why a request must
 * not run PowerShell and why the sample carries its age.
 *
 * NOT the driver VERSION, which is a different field: `ceo` ruled on #1567 that workers 2-6 on
 * 31.0.101.2115 against 7-11 on 31.0.101.2141 does not split the fleet. This is the adapter's NAME, and
 * `Microsoft Basic Display Adapter` against an Intel part is not a version difference.
 */
async function displayAdapter() {
  const value = await sampledValue(
    "(Get-CimInstance Win32_VideoController | Select-Object -ExpandProperty Name | Sort-Object) "
    + "-join ' + '");
  // Shape-checked rather than trusted, exactly as `displayMode` is: a PowerShell warning on stdout would
  // otherwise become this guest's adapter and read as a fleet split for a reason that is not the adapter.
  // Printable single-line ASCII is what an adapter name is -- `Intel(R) UHD Graphics 630`.
  return /^[\x20-\x7e]+$/.test(value) ? value : "unknown";
}

/**
 * The primary monitor's size, as `"<width>x<height>"` -- the one environment fact the fleet was
 * claiming uniformity over without ever reading it (#1953).
 *
 * `fleet:status` printed "fleet CONSISTENT across 10 of 10 -- these workers are interchangeable for
 * capture" at 2026-09-22T18:21Z over a fleet running 1024x768 on five guests and 640x480 on the other
 * five. `MUST_MATCH` had nine fields and none of them was the screen, and it could not have had one:
 * this environment block reported the browser, the screen reader, the OS, the architecture, the
 * protocol, the profile, the settings and the provision stamp, and nothing about the display.
 *
 * ## Read from THIS process, which is the only place it can honestly be read from
 *
 * A display call made over the fleet's Ansible/SSH path lands in session 0, which has no interactive
 * window station and therefore answers for no desktop (#1955) -- that is why `set-display-mode.ps1` is
 * invoked through `tasks/run-interactive.yml` at all. The worker does not have that problem: the
 * `a11ysrv` task is registered with `logon_type: interactive_token` (`roles/worker/tasks/tasks.yml`),
 * mandatory because NVDA needs a real logged-on desktop. So this read runs in the same session the
 * capture runs in, and returns the screen the capture actually got. A host-side read would have
 * reported "no monitor" for workers 7-11, which is wrong in the one direction that matters -- it
 * describes the SSH session rather than the guest.
 *
 * ## GetSystemMetrics, deliberately, and not EnumDisplaySettings
 *
 * #1955 measured on this fleet that every GDI call naming a NULL device refuses -- `EnumDisplaySettings`
 * and `EnumDisplayDevices` alike, ANSI and Unicode -- while the device-less metric answers:
 * `GetSystemMetrics screen=1024x768 monitors=1` inside the interactive task on a11y-worker-2, and
 * `640x480` on a11y-worker-7. `SystemInformation.PrimaryMonitorSize` IS `SM_CXSCREEN`/`SM_CYSCREEN`, so
 * this reports the same numbers the row's measurements are stated in, and it loads a shipped assembly
 * rather than compiling C# with `Add-Type -MemberDefinition` on every read.
 *
 * ## NOT memoised, and that is a choice rather than a copy
 *
 * `windowsVersion` is a `bootConstant` because it is a CAPTURE-CACHE-KEY input and a slow PowerShell
 * moment silently changing a key fragmented the corpus once already. Neither half of that applies here:
 * the display is not in `environmentKey` (this row deliberately does not put it there -- see the
 * changeset), so a bad read cannot mis-key a capture, and the display DOES change under a running
 * worker. A provisioning run sets the mode, and a driver install is what changes what the adapter can
 * do; a `bootConstant` would report the mode the worker booted with for the rest of its life, which is
 * exactly the state #1953 is about being unable to see. So this is re-read rather than memoised, because
 * noticing the change is the whole point.
 *
 * **It used to pay that round trip ON `/health`'s request path**, "one per environment refresh, bounded to
 * one per 5 s" -- which counted the calls and not the cost: `execFileSync` blocks the event loop for the whole
 * call, 0.6 s on most boxes and 2.9 s on three, during which the worker answered nothing on any route
 * (#2673). It is now `async` and re-read by `displaySampler` on a timer; a request reads the last sample.
 *
 * ## Why an unreadable display reads "unknown" rather than being left absent
 *
 * `fleetConsistency` skips an absent field, so returning nothing would put this field back in the state
 * the row is about: a property nobody compares, reported as agreement. `"unknown"` is comparable, so a
 * guest whose display cannot be read is visibly NOT known-interchangeable with one reading 1024x768.
 * `"0x0"` is passed through for the same reason: a desktop with no size is a real answer and a real
 * mismatch, not a failed read.
 *
 * Not to be confused with #1561's pinned WINDOW width, which is a different value with a different fate:
 * that one is what Edge's window holds and joins the cache key, this one is what the screen holds and
 * does not.
 */
async function displayMode() {
  const value = await sampledValue(
    "Add-Type -AssemblyName System.Windows.Forms; " +
    "$s = [System.Windows.Forms.SystemInformation]::PrimaryMonitorSize; \"$($s.Width)x$($s.Height)\"");
  // Shape-checked rather than trusted: an assembly-load warning on stdout would otherwise become this
  // guest's display mode and mismatch against every other guest for a reason that is not the display.
  return /^\d+x\d+$/.test(value) ? value : "unknown";
}

/** The bound `powershellValue` has always had; a slow guest measured 8 s and then 25 s, so it is not generous. */
const DISPLAY_READ_TIMEOUT_MS = 5_000;

/**
 * One bounded, ASYNCHRONOUS PowerShell read: the trimmed stdout, or `"unknown"` for a failed, timed-out or
 * empty read -- what `powershellValue` answers, minus the event-loop block. Shared by `displaySampler`
 * below and by `bootConstantAsync` (#2684): both are timer-driven readers with the same bound and the same
 * degrade-to-`"unknown"` contract.
 */
async function sampledValue(script: string) {
  const result = await powershell(script, { timeoutMs: DISPLAY_READ_TIMEOUT_MS });
  return (result.ok && result.stdout.trim()) || "unknown";
}

/**
 * The display facts, re-read on a timer OFF the request path (#2673). Started with the listener, exactly as
 * `foregroundWatchTimer` is, so a process that merely imports this module runs no timer.
 */
const displaySampler = createDisplaySampler({ readMode: displayMode, readAdapter: displayAdapter });
if (IS_MAIN) displaySampler.start();

/**
 * The two executables `screenReaderVersion` and `browserVersion` report on -- resolved fresh on every
 * sample, since a provisioning run or a reinstall can move either. Each is an `existsSync` or a few, so doing
 * this on a 5 s timer costs nothing a request would have noticed either.
 */
function discoverExecutables() {
  // The NVDA guidepup starts, not the first `nvda.exe` under its cache: an upgrade leaves the old one beside it.
  const nvdaFolder = guidepupNvdaFolder();
  const nvdaExe = nvdaFolder ? join(nvdaFolder, "nvda.exe") : "";
  return {
    nvdaPath: existsSync(nvdaExe) ? nvdaExe : undefined,
    browserPath: BROWSER.exes().find((path) => existsSync(path)),
  };
}

const WINDOWS_VERSION_SCRIPT =
  "$os = Get-CimInstance Win32_OperatingSystem; \"$($os.Caption) $($os.Version)\"";

/**
 * `windowsVersion`'s read, ASYNCHRONOUS (#2684) and called only by `versionSampler`'s timer. Same memo,
 * same retry-only-on-`"unknown"` rule the old synchronous `bootConstant` had -- see `bootConstants` above.
 */
async function bootConstantAsync(script: string) {
  if (bootConstants.has(script)) return bootConstants.get(script);
  const value = await sampledValue(script);
  // Only a real answer is memoised. Caching "unknown" forever would make a transient PowerShell failure
  // permanent for the life of the worker, and the version is reported as evidence.
  if (value !== "unknown") bootConstants.set(script, value);
  return value;
}

/**
 * The registry reading behind `windowsBuild` (#4433): `CurrentBuild` and `UBR` under `CurrentVersion`.
 * `windowsVersion` (`Win32_OperatingSystem.Version`, `10.0.<build>`) does not move when a monthly cumulative
 * update lands and the revision, `UBR`, does -- so two boxes one update apart read as the SAME
 * `windowsVersion` and the fleet read as consistent.
 */
const WINDOWS_BUILD_SCRIPT =
  "$k = Get-ItemProperty 'HKLM:\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion'; \"$($k.CurrentBuild).$($k.UBR)\"";

/**
 * `"<build>.<ubr>"` or `"unknown"`, never a guess. A key without a `UBR` value makes the script print
 * `"26100."`, and that must not be reported as a build: `fleetConsistency` compares strings, so a half
 * reading would read as DRIFT against every box that answered properly.
 */
function windowsBuildFrom(raw: string): string {
  const reading = raw.trim();
  return /^\d+\.\d+$/.test(reading) ? reading : "unknown";
}

/**
 * `windowsBuild` is a SEPARATE field from `windowsVersion` on purpose: `windowsVersion` is half of the
 * capture cache's `os` key, and appending the revision to it would invalidate every cached capture. This
 * one is REPORTED, never keyed (`fleet-consistency`'s `REPORTED_ONLY`), and is read beside `windowsVersion`
 * in the same sample, so it is also off `/health`'s request path. Memoised like `windowsVersion`, and
 * only on a real answer: a cumulative update takes effect at a reboot, which restarts this process.
 */
let windowsBuild = "unknown";
async function refreshWindowsBuild() {
  if (bootConstants.has(WINDOWS_BUILD_SCRIPT)) return;
  windowsBuild = windowsBuildFrom(await sampledValue(WINDOWS_BUILD_SCRIPT).catch(() => "unknown"));
  if (windowsBuild !== "unknown") bootConstants.set(WINDOWS_BUILD_SCRIPT, windowsBuild);
}

/**
 * `edgeUpdaterGuard` (#5021): the elevated guard task's record, which this unelevated process can open and the
 * updater's own tasks it cannot (`edge-updater-guard.ts`). Same placement as `windowsBuild` -- sampled on the
 * version timer, REPORTED and never keyed -- with the opposite memo rule: the guard rewrites its record every
 * run, so nothing is cached, and it starts `unknown` because a worker that has not read it yet has not seen it
 * `ok`. `readEdgeUpdaterGuard` never rejects.
 */
let edgeUpdaterGuard = unreadEdgeUpdaterGuard();
async function refreshEdgeUpdaterGuard() {
  edgeUpdaterGuard = await readEdgeUpdaterGuard();
}

/**
 * `windowsVersion`, `screenReaderVersion` and `browserVersion`: the #2673 stall again, for the other three
 * PowerShell reads (#2684). `runtimeEnvironment`'s 5 s rebuild called `bootConstant`/`fileProductVersion`
 * straight from `/health`'s request path, and a read that had not yet succeeded -- or a binary that had
 * changed on disk -- re-ran `powershell.exe` SYNCHRONOUSLY on every such rebuild. `createVersionSampler`
 * (`file-version.ts`) is the generic timer; these three closures are the real readers it drives -- kept
 * here rather than in that guidepup-free module because `bootConstants`, `discoverExecutables` and `log`
 * are all this process's own state.
 */
const versionSampler = createVersionSampler({
  readWindowsVersion: async () => {
    // `windowsBuild` (#4433) and `edgeUpdaterGuard` (#5021) ride the same timer tick; neither refresh rejects.
    const [version] = await Promise.all([
      bootConstantAsync(WINDOWS_VERSION_SCRIPT), refreshWindowsBuild(), refreshEdgeUpdaterGuard(),
    ]);
    return version;
  },
  readScreenReaderVersion: () => {
    const { nvdaPath } = discoverExecutables();
    return nvdaPath ? fileProductVersion(nvdaPath, { log }) : Promise.resolve("unknown");
  },
  readBrowserVersion: () => {
    const { browserPath } = discoverExecutables();
    return browserPath ? fileProductVersion(browserPath, { log }) : Promise.resolve("unknown");
  },
});
if (IS_MAIN) versionSampler.start();

let environmentCache: Untyped = null;
let environmentMeasuredAt = 0;

function currentEnvironment() {
  if (!environmentCache || Date.now() - environmentMeasuredAt > ENVIRONMENT_CACHE_MS) {
    environmentCache = runtimeEnvironment();
    environmentMeasuredAt = Date.now();
  }
  // Merged on EVERY call and never cached with the rest: the age of a sample is a property of the moment it
  // is read, so a value frozen into the 5 s cache would overstate how fresh the sample is by up to 5 s.
  return { ...environmentCache, ...displaySampler.current(), ...versionSampler.current(), edgeUpdaterGuard, windowsBuild };
}

/**
 * The request boundary: which fields of a POST body the worker will act on.
 *
 * **Enumerated on purpose** — this decides what the machine DOES, and an unknown field must be ignored
 * rather than obeyed. That is what lets an older worker take a request from a newer host and simply not do
 * the new thing (`captureId` shipped that way deliberately).
 *
 * **And enumerating has a cost that has now been paid three times**: a probe flag added to a case reaches
 * the guest through five places that each name their fields by hand — `pair()`, the generator's manifest,
 * the host runner's `captureOptions`, THIS function, and `capture-core`'s own option read. `probeFocus` was
 * dropped at the second and `probeNavigation` at this one, and both failures look identical from outside:
 * the field the probe writes is simply absent, which is indistinguishable from a page that had nothing to
 * report. `probe-chain.test.ts` now walks all five, so a sixth hop cannot be added silently either.
 */
/**
 * The plain opt-in probe flags, read as booleans.
 *
 * SPLIT OUT WHEN `probeFocusReveal` TOOK `captureOptions` PAST THE COMPLEXITY GATE (16 of a permitted 15),
 * and the gate was right: ten `?? false` reads are one decision made ten times, and the function around
 * them does several other things — the declared form state, the probe ORDER, the step budget. Listing the
 * flags by name here rather than forwarding `probe*` by prefix is deliberate and is NOT the enumeration
 * defect recorded elsewhere: this is the REQUEST BOUNDARY, so an unknown `probe*` key from the wire must
 * not become an option the capture acts on.
 *
 * @param {any} parsed @returns {Record<string, boolean>}
 */
function probeFlags(parsed: Untyped): Record<string, boolean> {
  return Object.fromEntries(PROBE_FLAGS.map((flag) => [flag, parsed[flag] ?? false]));
}

function captureOptions(parsed: Untyped) {
  // A binding, not `env: process.env` inline: `wire-request-describes-the-wire.test.ts` reads the `name:` pairs of the
  // object below as the request's fields, and `env` is not one — it is this process's own environment.
  const env = process.env;
  return {
    steps: parsed.steps,
    nav: parsed.nav,
    task: parsed.task ?? null,
    ...probeFlags(parsed),
    // ONE declared state per capture (ADR 0024). Not a flag: it carries the author's own values, and the
    // consent to submit is the fact that they supplied them. Shape-checked only for the two fields this
    // worker dispatches on — the CLI validated it against the schema before sending, and re-deriving the
    // rules here would be the second spelling of a contract that already exists.
    formState: formStateOf(parsed.formState),
    // Which order the two position-dependent probes run in. A NAME, never a caller-supplied list — see
    // `probeSequence`. Absent means the order that has always run, so no cached capture is affected.
    probeOrder: parsed.probeOrder === "focus-first" ? "focus-first" : undefined,
    // Per-request, so comparing Edge against Chrome is one run against one guest with one NVDA rather than
    // a redeploy — the only way to hold everything else constant. Validated HERE, at the boundary, so a
    // bad value is a 400 rather than a string reaching a `taskkill` command line.
    browser: typeof parsed.browser === "string" ? resolveBrowser(parsed.browser).id : undefined,
    // Late, so what an authenticated request sets wins over whatever the request said (ADR 0038).
    ...authOptionsFor({ parsed, env }),
    ownTreeRecording: requestedTreeRecording(parsed.ownTreeRecording, requestedBackend(parsed.screenReaderBackend), parsed.auth),
    // A11-814: which screen-reader stack reads the page. Refused when it is neither name.
    screenReaderBackend: requestedBackend(parsed.screenReaderBackend),
    // A11-903: a slower read by our NVDA, for an experiment. Refused without `own`.
    ownStepPauseMs: requestedStepPause(parsed.ownStepPauseMs, requestedBackend(parsed.screenReaderBackend)),
    // A11-969: no rest before a press, for the recording that shows what scrolls. Refused without `own`.
    ownPressAtOnce: requestedPressAtOnce(parsed.ownPressAtOnce, requestedBackend(parsed.screenReaderBackend)),
    ownCatchUp: requestedCatchUp(parsed.ownCatchUp, requestedBackend(parsed.screenReaderBackend)),
    // A11-1124: where the focus is before each NVDA+Tab, recorded or waited for. Refused without `own`.
    ownFocusPlace: requestedFocusPlace(parsed.ownFocusPlace, requestedBackend(parsed.screenReaderBackend)),
    // A11-1126: our NVDA's keys held to another capture's moments, for measuring only. Refused without `own`.
    ownPace: requestedOwnPace(parsed.ownPace, requestedBackend(parsed.screenReaderBackend), parsed.frozenPage),
    // A11-1049: the two-signal wait after a press, and the listening that measures what it missed. Refused without `own`.
    pressEnd: requestedPressEnd(parsed.pressEnd, requestedBackend(parsed.screenReaderBackend)),
    pressEndCheckMs: requestedPressEndCheck(parsed.pressEndCheckMs, requestedBackend(parsed.screenReaderBackend)),
    // A11-697: a frozen copy. Refuses `auth` beside it.
    ...frozenPageOptionsFor(parsed),
    // A11-1138: what the page did, for finding causes only. Off unless `true`; refused beside `auth`.
    ...pageTimelineOptionFor(parsed),
    // A11-1183: the Tab walk and the keyboard's return alone, over and over, for finding causes only. Refused beside `auth` or `formState`.
    ...walkReturnLoopOptionFor(parsed),
    // A11-1046: `reuseBrowser` and `reuseScreenReader` are still accepted and change nothing: every capture starts new.
    // A11-1046: for measuring a start only. Off unless the request says `true`.
    timeStart: parsed.timeStart === true,
    // A11-1046: loads the page before each focus probe and the presses even where it is unchanged, to compare the two.
    loadBeforeEveryProbe: parsed.loadBeforeEveryProbe === true,
  };
}

function send(res: Untyped, code: Untyped, obj: Untyped) {
  res.writeHead(code, { "content-type": "application/json" });
  res.end(JSON.stringify(obj));
}

// What this guest has done, and what it has left.
//
// "The workers degrade over time" was a hunch nobody could check, because /health described the
// ENVIRONMENT -- versions, NVDA up, lock timeout -- and said nothing about how hard the guest had been
// worked. A pool cannot manage a lifecycle it cannot measure, and every recycling threshold written
// without these numbers would be a guess.
//
// `recoveries` is the one to watch: it counts faults the worker papered over for the caller, so a
// worker whose recoveries climb is degrading even while every capture still succeeds. That is exactly
// the failure this pool has hidden before.
const worked = { captures: 0, failures: 0, recoveries: 0 };
// Consecutive recoveries, reset by any capture that needed none. Total recoveries accumulate
// legitimately over a long run; a RUN of them is the spiral worth breaking. See the circuit breaker in
// captureWithLocalRecovery.
const MAX_CONSECUTIVE_RECOVERIES = 3;
let consecutiveRecoveries = 0;

const MB = 1024 * 1024;

// os.freemem/os.uptime are syscalls, so this needs none of the caching foregroundLockTimeout() does.
function vitals() {
  return {
    uptimeMinutes: Math.round(osUptime() / 60),
    freeMemoryMb: Math.round(freemem() / MB),
    totalMemoryMb: Math.round(totalmem() / MB),
    ...worked,
  };
}

// ForegroundLockTimeout, read ONCE.
//
// Two reasons for the cache: PowerShell startup is ~0.5 s and /health is polled, and the value
// cannot change under us -- run-server.cmd applies it to this session before node starts and
// nothing else touches it for the worker's lifetime.
//
// It has to be read with SystemParametersInfo, not from the registry: the registry value is not
// what the session uses (that is the whole reason apply-foreground-lock-timeout.ps1 exists). Left
// non-zero, Edge is refused the foreground and every capture returns 0 phrases with no error.
const FLT_GET = 0x2000; // SPI_GETFOREGROUNDLOCKTIMEOUT
let fltCache: Untyped;

function foregroundLockTimeout() {
  if (fltCache !== undefined) return fltCache;
  const raw = powershellValue(`
    Add-Type -Namespace W -Name Spi -MemberDefinition '
      [DllImport("user32.dll", SetLastError=true)]
      public static extern bool SystemParametersInfo(uint a, uint b, ref uint c, uint d);' | Out-Null
    $v = 0
    if ([W.Spi]::SystemParametersInfo(${FLT_GET}, 0, [ref]$v, 0)) { $v } else { "unknown" }`);
  const parsed = Number.parseInt(raw, 10);
  // null means "could not read", which must NOT block the worker: a broken diagnostic taking the
  // whole pool offline is worse than the fault it looks for. A value we DID read and dislike does
  // block.
  fltCache = Number.isFinite(parsed) ? parsed : null;
  return fltCache;
}

// --- The capture browser's memory (A11-650) -----------------------------------------------------------------
//
// One renderer of the capture profile reached 5.3 GB on an 8 GB guest, outlived its capture, and the box
// reported `ready: true` at 480 MB free. Three limits, each overridable and each reported on `/health`:
const RENDERER_LIMIT_MB = limitFromEnv("A11Y_RENDERER_LIMIT_MB", DEFAULT_RENDERER_LIMIT_MB);
const FREE_MEMORY_FLOOR_MB = limitFromEnv("A11Y_FREE_MEMORY_FLOOR_MB", DEFAULT_FREE_MEMORY_FLOOR_MB);
const LOW_MEMORY_RECOVERY_MS = limitFromEnv("A11Y_LOW_MEMORY_RECOVERY_MS", 30_000);
const RENDERER_WATCH_MS = limitFromEnv("A11Y_RENDERER_WATCH_MS", 10_000);
const IDLE_MEMORY_WATCH_MS = 30_000;

// The process list is a PowerShell call, so it is sampled here and never on `/health`'s path: `/health` reads
// the last sample and its age, and only `freemem()` (a syscall) is read live.
const browserMemory = createBrowserMemoryWatch({
  limitMb: RENDERER_LIMIT_MB,
  read: () => {
    const app = runningBrowserApp();
    return readBrowserProcesses({ image: app.image, profileDir: browserProfileDir(app) });
  },
});

/** The marks of the capture in flight, else the log: `browserEnded` is the proof a guard acted, never a green result. */
function markGuardAction(event: string, info?: Record<string, unknown>) {
  if (inFlight) inFlight.marks.push({ event, atMs: Date.now() - Date.parse(inFlight.startedAt), ...info });
  log(`  ${event} ${JSON.stringify(info ?? {})}`);
}

const browserGuard = createBrowserGuard({
  watch: browserMemory,
  closeTabs: () => closeSurplusTabs(),
  endBrowser: () => endCaptureBrowser(markGuardAction),
  // Asynchronous, unlike boot's `killStrayBrowsers`: this runs while the worker answers `/health`, and a
  // blocking `taskkill` is how a worker comes to look dead. taskkill exits non-zero when nothing matched.
  killStrays: () => execFileAsync("taskkill", ["/im", runningBrowserApp().image, "/f"], { timeout: 30_000, windowsHide: true })
    .catch(() => undefined),
  freeMemoryMb: () => Math.round(freemem() / MB),
  workerMemory: () => process.memoryUsage(),
  floorMb: FREE_MEMORY_FLOOR_MB,
  recoveryMs: LOW_MEMORY_RECOVERY_MS,
  log,
  mark: markGuardAction,
});

// Put the worker back in a usable state after a failed capture.
//
// An ABANDONED capture keeps running -- there is no way to kill it -- and it goes on driving NVDA and
// competing for the foreground. Measured: after two abandonments, the next captures on that worker
// hung in turn, on a host that was NOT CPU-saturated (493% of 1400% used). Stopping the screen reader
// is the one piece of the orphan we can reach; the next capture then cold-starts a clean one.
//
// Extracted from the request handler because the handler was at the complexity ceiling, and because
// "what we do after a failure" deserves a name.

async function recoverFromFailure(error: Untyped) {
  // A CODE, not a regex over the message -- issue #336 gave the hard timeout one specifically so this
  // check could not be broken by a reworded message the way `capture-faults.ts`'s own header describes.
  if (isAbandonment(error)) {
    log("abandoned capture may still be driving NVDA — stopping it so the next capture starts clean");
    await shutdownScreenReader().catch((e) => log("could not stop NVDA after abandonment: " + e.message));
  }
  // Only after the stop: a forgotten NVDA is one `shutdownScreenReader` takes for stopped, and leaves running (A11-1161).
  forgetScreenReader();
}

// A capture that HANGS must not wedge the worker forever.
//
// This is the fault that made workers look dead for two days. `busy` is cleared in a `finally`,
// which only runs if the capture returns or throws -- so when one hung, `busy` stayed true and every
// later request got 429 "a capture is already in progress". From outside that is indistinguishable
// from a dead worker: /health answers, captures are all refused. Observed exactly:
//
//   capture 2/5 ... FAILED The operation was aborted due to timeout   <- client gave up
//   capture 3/5 ... FAILED a capture is already in progress           <- server never finished
//   capture 4/5 ... FAILED a capture is already in progress
//
// capture-core has its own budget (DEFAULT_BUDGET_MS) but it is checked BETWEEN phases, so a single
// guidepup call that never returns is unbounded. This is the backstop: above that budget, so the
// internal deadline still wins in the normal case.
//
// The abandoned capture cannot be killed -- it may still be waiting on NVDA -- so the screen reader
// is treated as untrustworthy afterwards and the next capture cold-starts one.
// startFreshScreenReader already knows how to clear a leftover instance out of the way.
// Default from the shared budget ladder in `capture-pure.ts`, so it cannot drift below the capture
// budget it is supposed to contain — it was 240_000 against a budget of 120_000, and nothing checked.
const CAPTURE_HARD_TIMEOUT_MS =
  Number(process.env.A11Y_CAPTURE_HARD_TIMEOUT_MS || CAPTURE_HARD_TIMEOUT_DEFAULT_MS);

// Every `captureWithNvda` attempt, while it runs. An abandoned attempt keeps running with nothing to kill it, so the
// handler holds `busy` until this is empty again (A11-691): see `abandoned-capture.ts` for what an orphan does.
const attempts = createAttemptTracker();
// How long the handler waits before it SAYS an orphan is still running. It never lets the next capture start beside it.
const ABANDONED_SETTLE_CAP_MS = CAPTURE_HARD_TIMEOUT_MS;
/** The last abandonment and how its wait ended, for `/health`. `settled: false` while the orphan still runs. */
let lastAbandoned: LastAbandoned | null = null;

/** One attempt under the hard timeout, told when it will be abandoned: `ms` is what is left of the one budget (A11-849, A11-1071). */
function attemptCapture(url: Untyped, opts: Untyped, ms: number) {
  opts.abandonsAtMs = Date.now() + ms;
  // A11-1161: under a watch, which fails the attempt as `edge-frozen` while it is still running.
  const watch = createEdgeWatch({ askList: askDevToolsList(CDP_PORT) });
  return withHardTimeout(watchAttempt(watch, attempts.track(captureWithNvda(url, opts))), ms, CAPTURE_HARD_TIMEOUT_MS);
}

/** A11-1161: end a frozen attempt. `false` when it would not stop. */
const endFrozen = () => endFrozenAttempt({
  attempts,
  stopScreenReader: shutdownScreenReader,
  endBrowser: () => endCaptureBrowser(markGuardAction, "edge frozen"),
  log,
});

/** A11-1161: ends a frozen attempt, and says whether it would not stop. */
const frozenAndStillRunning = async (error: unknown) => faultCode(error) === FAULT.EDGE_FROZEN && !await endFrozen();

/**
 * The one retry. A11-801: once it has ended, success or failure, the failed attempt's marks leave `diagnostics`, which
 * first-mark readers take as the result's own. Not before: `/progress` and an abandoned retry's answer read the live list.
 * It gets only what the first attempt left of the one hard-timeout budget (A11-849).
 */
async function retryAndSetAside(url: Untyped, opts: Untyped, failed: { firstMark: number; startedAtMs: number; error: unknown; earlier: EarlierAttempt[] }) {
  const { remainingMs } = retryBudget({ budgetMs: CAPTURE_HARD_TIMEOUT_MS, startedAtMs: failed.startedAtMs, nowMs: performance.now() });
  const retryStart: number = opts.diagnosticsSink?.length ?? 0;
  try {
    return await attemptCapture(url, opts, remainingMs);
  } finally {
    if (opts.diagnosticsSink) {
      setAsideFailedAttempt(opts.diagnosticsSink, { from: failed.firstMark, to: retryStart }, failed.error, failed.earlier);
    }
  }
}

/** A11-61: a retried login types a code again, and may wait for a window the first attempt did not. */
const retryExtraMs = (opts: Untyped): number => (opts.auth?.loginBlock ? LONGEST_CODE_WAIT_MS : 0);

/** The reader a capture asked for; absent means guidepup, as the worker itself decides. */
const readerOf = (opts: Untyped) => (opts.screenReaderBackend === "own" ? "own" as const : "guidepup" as const);

// One capture, plus one local recovery if the fault is one this worker can clear.
//
// The retry happens BEFORE the response, so a caller never sees a fault the guest could have fixed
// itself. capture-core stops the screen reader on any failure (`keepScreenReader` is false unless the
// capture succeeded), so the second attempt necessarily cold-starts a fresh NVDA -- which is precisely
// what made the next capture succeed when this was diagnosed by hand on two guests.
//
// See worker-recovery.ts for why this is bounded at one attempt and why the hard timeout is excluded.
//
// A11-849: CAPTURE_HARD_TIMEOUT_MS starts with the first attempt and covers both. The fleet client waits for one such budget, so a
// second full one answered after it had gone, and the fault and marks reached nobody. A fault that leaves less time than the attempt
// used is not retried: it is answered at once, with `retrySkipped`.
async function captureWithLocalRecovery(url: Untyped, opts: Untyped, abandoned?: AbortSignal, earlier: EarlierAttempt[] = []) {
  // Where this capture's own marks start in the shared sink: what the desktop prepare wrote before stays.
  const firstMark: number = opts.diagnosticsSink?.length ?? 0;
  const startedAtMs = performance.now();
  try {
    const clean = await attemptCapture(url, opts, CAPTURE_HARD_TIMEOUT_MS);
    consecutiveRecoveries = 0;
    return clean;
  } catch (error) {
    // Here for a fault the retry below clears, which no caller ever sees.
    noteCaptureFault(error, readerOf(opts));
    // An abandoned capture's orphan is not retried: its browser was ended, and a retry would launch another one.
    if (abandoned?.aborted || !isLocallyRecoverable(error)) throw error;
    // CIRCUIT BREAKER. Recovering is bounded at one attempt PER CAPTURE, which worker-recovery.ts
    // argued was enough not to become the restart loop that once wedged a guest. It is not: per-capture
    // is unbounded ACROSS captures, so a guest with a high fault rate restarts NVDA again and again.
    // Observed on a real run -- one guest reached 28 recoveries while its healthy peer sat at 0, and it
    // put `nvdaHelperRemote (injection_terminate)` on the desktop. A modal dialog BLOCKS INPUT, so the
    // next capture mutes, which triggers another recovery: the remedy feeding the fault it treats.
    //
    // `recoveries` was already counted here and read by nothing. Consecutive, not total: recovering ten
    // times across two thousand captures is a healthy guest meeting a stochastic fault, while three in a
    // row is a spiral. Refusing lets the fault surface as a real failure, which is what the run's own
    // `shouldRetireWorker` needs in order to retire this guest instead of watching it degrade.
    if (consecutiveRecoveries >= MAX_CONSECUTIVE_RECOVERIES) {
      log(`  refusing to restart NVDA again: ${consecutiveRecoveries} consecutive recoveries on this guest`);
      log("  failing the case so the run can retire this worker rather than restarting NVDA in a loop");
      throw error;
    }
    // A11-1161: the frozen attempt has to have stopped before another may run.
    if (await frozenAndStillRunning(error)) throw error;
    const { fits, ...retrySkipped } = retryBudget({ budgetMs: CAPTURE_HARD_TIMEOUT_MS, startedAtMs, nowMs: performance.now(), extraMs: retryExtraMs(opts) });
    if (!fits) {
      log(`  not retrying: the first attempt used ${retrySkipped.elapsedMs} ms and ${retrySkipped.remainingMs} ms of the hard timeout are left`);
      throw Object.assign(error as object, { retrySkipped });
    }
    log(`  recoverable fault: ${(error && (error as Untyped).message) || error}`);
    log("  retrying once on a fresh screen reader rather than failing the caller's case");
    await recoverFromFailure(error);
    // Abandoned while NVDA was being stopped: a retry now would start after the handler has counted the orphan's attempts.
    if (abandoned?.aborted) throw error;
    const result = await retryAndSetAside(url, opts, { firstMark, startedAtMs, error, earlier });
    worked.recoveries += 1;
    consecutiveRecoveries += 1;
    log(`  retry succeeded (${worked.recoveries} recovered on this guest, ${consecutiveRecoveries} in a row)`);
    return result;
  }
}

// Warm-up state. `error` is kept so a not-ready worker says WHY, which is the difference between
// "give it a moment" and "this guest is broken".
let warm: { ok: boolean; error: string | null; at: string | null; } = { ok: false, error: "not warmed up yet", at: null };
let warming = false;

async function warmUp(reason: Untyped) {
  // One at a time. Readiness polling drives re-warms, and two concurrent NVDA starts would fight
  // over a single machine-wide screen reader.
  if (warming) return;
  warming = true;
  try {
    log(`warming up NVDA (${reason})`);
    const result = await warmUpScreenReader();
    warm = { ok: result.ok, error: result.error, at: new Date().toISOString() };
    // A success re-arms the budget: the next fault deserves its own three attempts.
    if (result.ok) warmAttempts = 0;
    log(result.ok
      ? "warm: NVDA is up and answering; the worker is ready"
      : `warm FAILED: ${result.error} — reporting not ready`);
  } finally {
    warming = false;
  }
}

// Warm up ONCE, and never again while idle.
//
// The aggressive version of this was actively destructive, and the guest console showed it:
//
//     NVDA is up and answering; the worker is ready
//     warming up NVDA (retry 1/3 while not ready)
//     NVDA is up and answering; the worker is ready
//     warming up NVDA (retry 1/3 while not ready)      <- forever, always "1/3"
//
// Always 1/3 because a success reset the attempt budget, so the cap never accumulated -- the
// cooldown limited the RATE of NVDA restarts, not the fact of them. And restarting NVDA repeatedly
// makes it put up a MODAL dialog on the guest desktop ("nvdaHelperRemote (injection_terminate):
// Error waiting for local thread to die"), which blocks input. That is what hung captures, which is
// what wedged `busy`, which is what made workers look dead. One VM took QEMU down with it.
//
// The deeper error was treating a live NVDA as a PRECONDITION. It is not: every capture asks NVDA to speak
// (`ensureSpeechChannel`) and cold-starts a fresh one when it does not, so a capture
// succeeds whether or not NVDA is up right now. Warming at boot only moves that cost off the first
// capture -- a nicety, not a requirement -- so it is done once, with a bounded retry, and then the
// worker leaves NVDA alone. Idle workers must not touch the screen reader.
const MAX_WARM_ATTEMPTS = 3;
const WARM_RETRY_COOLDOWN_MS = 30_000;
let warmAttempts = 0;
let lastWarmAttempt = 0;

function warmUpOnceIfNeeded() {
  if (warm.ok || warming) return;                                 // already warm, or in flight
  if (busy || cleaning) return;                                   // a capture, or the next one's start, has the screen reader
  if (warmAttempts >= MAX_WARM_ATTEMPTS) return;                  // gave up; say so, do not thrash
  if (Date.now() - lastWarmAttempt < WARM_RETRY_COOLDOWN_MS) return;
  lastWarmAttempt = Date.now();
  warmAttempts += 1;
  warmUp(`boot warm-up ${warmAttempts}/${MAX_WARM_ATTEMPTS}`)
    .catch((e) => log("warm-up threw: " + e.message));
}

// `dialogCache`/`foregroundCache`/`sampleDesktopDialogs`/`prepareDesktop` live in `desktop-prepare.ts`,
// imported above -- guidepup-free, so a test can reach them without importing this whole file. See that
// module's own header for why. `readiness()` below reads the two caches as LIVE bindings; only
// `desktop-prepare.ts` itself ever reassigns them.

/**
 * Is this a form state this worker can act on?
 *
 * Deliberately shallow. It checks the two things the worker DISPATCHES on — a submit control to activate
 * and a list of fields to walk — and nothing else. The CLI parsed this against the full schema and
 * refused a bad file there, with a sentence naming the problem; repeating those rules here would put two
 * validators on one contract and they would drift, which is this repo's most-repeated defect.
 *
 * What it does prevent is the worker acting on something structurally absent, where the failure would be
 * a capture that quietly filled nothing.
 */
/**
 * @param {unknown} value
 * @returns {{state?: string, submit: string, fields: unknown[]}|undefined}
 */
function formStateOf(value: unknown): { state?: string; submit: string; fields: unknown[]; } | undefined {
  const candidate = (value && typeof value === "object" ? value : {}) as { submit?: unknown; fields?: unknown };
  const usable = typeof candidate.submit === "string" && candidate.submit !== ""
    && Array.isArray(candidate.fields) && candidate.fields.length > 0;
  return usable ? (value as {state?: string, submit: string, fields: unknown[]}) : undefined;
}

/**
 * Every `nvda.ini` this guest has, so a setting is applied to all of them.
 *
 * ALL of them, not the first: guidepup 0.30+ writes a SESSION config beside the base one, and anything
 * assuming a single `nvda.ini` is wrong — CLAUDE.md records that as a consequence of the 0.31 upgrade.
 * Named because two callers need it and the lookup was written inline for one of them.
 *
 * @returns {string[]}
 */
function nvdaConfigPaths(): string[] {
  return (screenReaderState({
    nvdaRoot: process.env.GUIDEPUP_SCREEN_READERS_PATH ||
      (process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA, "guidepup") : null),
    tempDir: process.env.TEMP || process.env.TMP || ".",
    tailLines: 1,
  }).config ?? []).map((c: { path: string; }) => c.path);
}

// NOT on a timer. The first version sampled every 30 s, and on a 3 GB guest that is a PowerShell process
// compiling C# on a repeating schedule — measured timing out at 8 s, then still at 25 s, on a guest already
// starved by Edge. A detector that loads the machine it is watching makes the condition it looks for more
// likely, which is the opposite of a diagnostic. The sample that matters is the one at the START OF A CAPTURE,
// where a dialog actually blocks work and where the cost is paid once; `/health` reports whatever that last
// sample saw, and says how old it is rather than pretending to be current.
// Gated with the listener: this spawns PowerShell, which the comment above notes "compiles C#" and was
// measured timing out at 25 s on a starved guest. A worker that is booting should pay that once; a process
// that merely imported this module should not pay it at all.
if (IS_MAIN) void sampleDesktopDialogs({ log });

// #1815: a foreground holder `prepareDesktop` could not clear -- or one that arrives after the last
// capture ends -- sits on the desktop indefinitely, because a held worker reports `not ready` and
// `prepareDesktop` runs only at the START of a capture nothing ever dispatches to it. This is `desktop-
// prepare.mjs`'s own off-path shape (see its header on `foregroundWatchTick`), never `readiness()` -- a
// cache read on every tick, a shell-out only when the cache already names a blocker, rate-limited even
// then. Gated with the listener for the identical reason the boot sample above is.
const foregroundWatchTimer = IS_MAIN ? startForegroundWatch({ log }) : null;

// A box below its memory floor frees itself without waiting for a request (A11-650). A syscall per tick and
// nothing else: the process list is NOT sampled here, so an idle guest short of memory is not asked to run
// PowerShell on a schedule. A request arriving meanwhile waits for it (`cleaning`), so it never meets a
// half-ended browser.
// After a recovery that did not help, the cause is not our browser: wait before ending it and killing strays again.
const IDLE_RECOVERY_BACKOFF_MS = 5 * 60_000;
let idleRecoveryResumesAt = 0;
function idleMemoryTick() {
  if (busy || cleaning || Date.now() < idleRecoveryResumesAt || freemem() / MB >= FREE_MEMORY_FLOOR_MB) return;
  // Held as `cleaning`, NOT as `busy`: a request that arrives meanwhile claims `busy`, waits for this, and then
  // recovers or answers 503 `low-memory` itself. Holding `busy` here answered it 429, "busy", which a caller
  // re-queues elsewhere, when this box is sick.
  cleaning = browserGuard.recoverLowMemory()
    .then((outcome) => { if (!outcome.ok) idleRecoveryResumesAt = Date.now() + IDLE_RECOVERY_BACKOFF_MS; })
    .catch((e) => log("  idle memory recovery failed: " + (e as Untyped)?.message))
    .finally(() => { cleaning = null; });
}
const idleMemoryTimer = IS_MAIN ? setInterval(idleMemoryTick, IDLE_MEMORY_WATCH_MS) : null;
idleMemoryTimer?.unref();

/** The free-memory readiness check: the numbers, not a bare boolean, so `/health` can say how far below. */
function freeMemoryCheck() {
  const freeMb = Math.round(freemem() / MB);
  return { ok: freeMb >= FREE_MEMORY_FLOOR_MB, freeMb, floorMb: FREE_MEMORY_FLOOR_MB };
}

async function readiness() {
  warmUpOnceIfNeeded();
  const dialogs = dialogCache.dialogs;
  const checks = {
    // REPORTED, not gated on. A capture cold-starts NVDA when it has gone, so an idle worker with
    // no NVDA is still able to take work -- and gating on it caused the restart loop above.
    screenReader: await screenReaderReady(),
    browser: browserAvailable(),
    // A misconfigured A11Y_BROWSER did not stop this worker booting, and it must not be allowed to pass
    // silently either — the guest is capturing in a browser nobody asked for, and every capture it
    // produces is labelled with that browser in the cache key. `true` means "the setting parsed".
    browserConfigured: BROWSER_CONFIG_ERROR === null,
    // Applied per session by run-server.cmd. Left non-zero, Edge is refused the foreground and
    // every capture returns 0 phrases with NO error at all -- the worst failure mode we have.
    foregroundLockTimeout: foregroundLockTimeout(),
    // A modal dialog blocks INPUT, so it blocks every capture — and unlike a slow guest it never clears
    // itself. Gated on, and it is the only NVDA-adjacent condition that is: the remedy here is closing a
    // window rather than restarting NVDA, so this cannot rebuild the restart loop the comment below warns
    // about. `null` until the first sample lands, and null never fails the gate.
    noBlockingDialog: dialogs === null ? null : dialogs.length === 0,
    // A MODAL blocks input; a foreground holder blocks FOCUS, and only the first was checked. The two
    // fail identically from outside — every capture wedges — but a toast is not a dialog, so the check
    // built for one could not see the other. `null` until sampled, and null never fails the gate.
    noForegroundBlocker: foregroundCache.foreground === null
      ? null
      : foregroundBlocker(foregroundCache.foreground) === null,
    warmedUp: warm.ok,
    // A guest at 480 MB free reported `ready: true` and failed 9 of 13 captures (A11-650). A syscall, so it is
    // read live; the process list behind it is a timer sample (`browserMemory`) and is only REPORTED here.
    freeMemory: freeMemoryCheck(),
  };
  // What actually PREVENTS a capture.
  //
  // Nothing about NVDA gates readiness. Both `screenReader` and `warmedUp` are REPORTED, because a
  // capture starts its own screen reader (with its own retry) and succeeds whether or not one is up
  // beforehand. Gating on them produced the two worst behaviours of this worker: a restart loop that
  // put modal dialogs on the guest desktop, and -- once warm-up gave up -- a healthy guest sidelined
  // for the rest of the session over an optimisation it did not need.
  //
  // Readiness is about the ENVIRONMENT: is there a browser, can it take the foreground, are we free.
  const failed = Object.entries(checks)
    .filter(([name, value]) => {
      if (name === "screenReader" || name === "warmedUp") return false;
      // A number: 0 is good, non-zero is bad, null is unreadable and deliberately not a failure
      // (a broken diagnostic must not take a worker offline -- see foregroundLockTimeout()).
      if (name === "foregroundLockTimeout") return typeof value === "number" && value !== 0;
      // Not sampled yet is not a fault — same reasoning as foregroundLockTimeout's unreadable case.
      if (name === "noBlockingDialog") return value === false;
      // Same contract: not sampled is not a fault, and an unreadable probe must not sideline a worker.
      if (name === "noForegroundBlocker") return value === false;
      if (name === "freeMemory") return value.ok === false;
      return !value;
    })
    .map(([name]) => name);
  return {
    ready: failed.length === 0 && !busy,
    checks,
    // Not an error when it is merely busy: a worker mid-capture is healthy, just not free.
    // Warm-up trouble is worth surfacing even when it does not block work: a worker capturing
    // without a warm NVDA is slower on its first case, and that is useful to know.
    // The dialog's own text, because "not ready: noBlockingDialog" would name the check and not the fault.
    // The specimen this was built for said "Couldn't terminate existing NVDA process ... Access is denied",
    // which tells you an orphaned NVDA is the cause; the check name tells you nothing.
    blockingDialogs: (dialogs ?? []).map((d) => ({ title: d.title, message: d.message, owner: d.owner })),
    // Age, because this is sampled at capture start rather than continuously: "no dialogs, as of 40 minutes
    // ago" is a different claim from "no dialogs now", and conflating them is how a stale check reads as a
    // fresh one.
    dialogsCheckedMsAgo: dialogCache.at ? Date.now() - dialogCache.at : null,
    // WHO holds the foreground, not merely that something does. "not ready: noForegroundBlocker" names
    // the check and not the fault, which is the distinction `blockingDialogs` above already makes.
    foregroundBlockedBy: foregroundBlocker(foregroundCache.foreground),
    foregroundCheckedMsAgo: foregroundCache.at ? Date.now() - foregroundCache.at : null,
    // The message, not just the failed check name: "not ready: browserConfigured" says nothing about
    // WHICH value was wrong, and the whole point of catching it was to make it diagnosable.
    browserConfigError: BROWSER_CONFIG_ERROR,
    // The capture browser's own sample, with its age: "largest process 300 MB, 4 s ago" is a different claim
    // from "now", and the list behind it is read on a timer, never here.
    browserMemory: { limitMb: RENDERER_LIMIT_MB, ...browserMemory.current() },
    reason: failed.length ? `not ready: ${failed.join(", ")}`
      + (checks.freeMemory.ok ? "" : ` — ${checks.freeMemory.freeMb} MB free, below the ${checks.freeMemory.floorMb} MB floor`)
      + (BROWSER_CONFIG_ERROR ? ` — ${BROWSER_CONFIG_ERROR}` : "")
      + (dialogs?.length ? ` — desktop blocked by: ${dialogs.map((d: Untyped) => d.message || d.title).join(" / ")}` : "")
      : busy ? "busy with a capture"
        : warm.ok ? null : `ready, but not warmed up (${warm.error})`,
  };
}

/**
 * The worker's whole HTTP surface: five routes, dispatched here and answered one level down.
 *
 * A function that ONLY routes is where a chain of `if`s belongs — the request shape is the thing being
 * branched on, it happens in exactly one place, and each route is a function so it can do one thing. This IS
 * the API of the package (`CAPTURE_PROTOCOL_VERSION` versions it, not semver), so keeping the surface readable
 * at a glance matters more here than anywhere else in the worker.
 */
/** Exported so a test can serve it and ask over HTTP; only the entry point listens on the worker's port. */
export const server = createServer((req, res) => {
  if (req.method === "GET" && req.url === "/health") return respondWithHealth(res);
  if (req.method === "GET" && req.url === "/progress") return respondWithProgress(res);
  if (req.method === "GET" && req.url === "/diagnostics") return respondWithDiagnostics(res);
  if (req.method === "POST" && req.url === "/capture") return acceptCaptureRequest(req, res);
  // A READ, and deliberately not gated on `busy`: the whole point is to be answerable while a capture runs,
  // and asking about a finished one must never be refused because a new one has started.
  if (req.method === "GET" && (req.url ?? "").startsWith("/capture/")) {
    return respondWithStoredResult(res, decodeURIComponent((req.url ?? "").slice("/capture/".length)));
  }
  send(res, 404, { error: "not found" });
});

/**
 * Replay a capture the host already asked for but may not have received.
 *
 * Three answers, and collapsing any two of them would make the endpoint useless:
 *
 *   404  we have nothing under this id RIGHT NOW  -> safe to re-issue the case
 *   202  we have it and it is still running       -> wait, do NOT start a second capture
 *   200/500  the original response, verbatim      -> use it exactly as if the POST had returned it
 *
 * The middle one is the reason this is worth having at all. "Not finished" and "never happened" produce
 * opposite correct actions, and this project's own history is a list of faults that cost days precisely
 * because two different states were reported as one.
 *
 * **404 is BOUNDED RESULT RECALL, not proof the capture never ran — architecture-audit.md §14.4.** This
 * used to say 404 means "the capture never started", which overclaims what an in-memory, 8-entry-bounded
 * store can actually promise. It means "not retained here", and there are three ways to reach it that are
 * NOT "never started": the id genuinely never arrived (the common case, and the only one re-issuing is
 * free for); it was EVICTED after finishing, because `RESULT_HISTORY` other captures completed on this
 * worker first (`capture-results.ts`'s `evictOldestDone`); or the worker RESTARTED and lost the whole
 * in-memory store. Re-issuing is still the right recovery in all three -- the worst cost is one redundant
 * capture, never a wrong answer -- but "never started" is a claim this endpoint cannot back up, and this
 * comment used to make it anyway. Deliberately NOT closed by payload-fingerprint duplicate suppression:
 * an in-memory store cannot promise exactly-once across a restart regardless, so naming the real,
 * BOUNDED guarantee is more honest than a mechanism that would still fall short of what "idempotent"
 * implies. See `capture-results.ts`'s own header for the retention bound and why it is not persisted.
 */
function respondWithStoredResult(res: Untyped, id: Untyped) {
  const { status, body } = storedResultResponse(results.recall(id), id);
  send(res, status, body);
}

/**
 * What is the running capture doing RIGHT NOW? Cheap by contract, like `/health`.
 *
 * Deliberately NOT part of `/diagnostics`, which walks the Edge profile and shells out to `tasklist` — that
 * endpoint is expensive enough to be unusable on a loaded guest, which is exactly when you need this. Reading
 * an array that is already in memory cannot hang, so this answers whenever the event loop turns at all.
 *
 * #426: `phases` USED TO STRIP EVERY MARK DOWN TO `{event, atMs}`, discarding whatever `diag.mark(event,
 * detail)` recorded alongside it -- and that data was never actually missing, only thrown away here.
 * `capture-core.ts`'s own `mark` already does `entries.push({ event, atMs, ...info })`, so a real
 * capture's `structureCensus` mark (fired before the sweep can be trapped by anything) has always carried
 * the full census -- `{ event: "structureCensus", atMs: 1234, landmark: 3, heading: 0, ... }` -- sitting in
 * memory and unreadable from outside the process. This is the same shape as `sweepLog` recording 604
 * crashes nothing read, or `structureCensus` being stripped at export so no rule could fire on it: a
 * diagnostic that observed something and could not report it.
 *
 * ECHOES WHAT WAS OBSERVED, NEVER A VERDICT COMPUTED FROM IT. The route reports a mark exactly as
 * recorded; deciding what a heading count MEANS (an early "contained" heuristic, #426's own next step)
 * belongs where it can be read and argued with, not baked into what this endpoint returns. A future
 * threshold change should never need a wire-format change here.
 *
 * "NOT RECORDED" STAYS DISTINCT FROM "RECORDED AS ZERO" for free, by construction: a mark only exists in
 * `phases` once `diag.mark` has actually fired, so a capture whose `structureCensus` has not run yet
 * simply has no such entry -- `census.heading === 0` (the AX tree genuinely confirming no headings) and
 * "the probe has not reached that point" read as different things here, which is exactly the distinction
 * `addMissingHeadings` needed and did not have for months (CLAUDE.md's own record of that incident).
 */
function respondWithProgress(res: Untyped) {
  if (!inFlight) return send(res, 200, { busy, capturing: null });
  const marks = inFlight.marks;
  const last = marks.length ? marks[marks.length - 1] : null;
  send(res, 200, {
    busy,
    capturing: inFlight.url,
    startedAt: inFlight.startedAt,
    elapsedMs: Date.now() - Date.parse(inFlight.startedAt),
    // The phase it is IN is the one after the last completed mark, so report the last mark and its age:
    // a phase that has been current for four minutes is the one that is hanging.
    lastPhase: last && last.event,
    lastPhaseAtMs: last && last.atMs,
    // Spread into a fresh object per mark, never the SAME reference `inFlight.marks` holds -- a caller
    // must not be able to mutate this worker's own in-memory diagnostic state through the HTTP response.
    phases: marks.map((m: Untyped) => ({ ...m })),
  });
}

/** Cheap by contract: this is polled, so nothing here may walk a disk or shell out. */
function respondWithHealth(res: Untyped) {
  const environment = currentEnvironment();
  // `ok` is kept for older callers and still means "the HTTP server is answering". `ready` is
  // the one to dispatch on -- see readiness().
  return readiness().then((state) => send(res, 200, {
    ok: true,
    ready: state.ready,
    vitals: vitals(),
    readiness: state,
    screenReader: environment.screenReader,
    busy,
    lastAbandoned,
    recentErrors: boxErrors.recent(),
    code: CODE_VERSION,
    environment,
  })).catch((e) => send(res, 500, { error: String((e && (e as Untyped).message) || e) }));
}

/**
 * On-demand guest facts. Deliberately NOT part of /health, which is polled and must stay cheap: this one
 * walks the Edge profile and shells out to tasklist. See diagnostics.ts for why it exists at all -- the
 * guest agent that used to answer these questions cannot be relied on.
 */
async function respondWithDiagnostics(res: Untyped) {
  try {
    // Redacted as a whole: the session's relay key is in NVDA's settings and may be in its log, and this worker
    // has no authentication.
    return send(res, 200, redactRelaySecrets({
      ...guestDiagnostics({ edgeProfile: browserProfileDir(BROWSER), logPath: LOG_PATH }),
      screenReaderSettings: screenReaderSettings(),
      // NVDA'S OWN DEFAULTS, which `screenReaderSettings` above structurally cannot report: guidepup reads
      // the WRITTEN ini, so a setting at its default has no key and "off" is indistinguishable from "never
      // asked". `reportLanguage` defaulting off hid WCAG 3.1.2 for months on a premise nobody had checked,
      // and this is how the next one gets found by reading rather than by remembering.
      screenReaderDefaults: screenReaderDefaults(guidepupNvdaFolder()),
      // WHAT IS IN FRONT OF THE DESKTOP, and whose it is. Worth having on its own -- a capture driven
      // against a guest whose foreground is not Edge is a capture measuring something else -- and it is
      // also the only thing that EXERCISES the owner resolution `blockingDialogs` reports with. That path
      // runs only when a visible modal exists, so on a healthy fleet it is never executed and three green
      // smoke runs said nothing about it. Here it runs on every call.
      //
      // On-demand only, like the rest of this endpoint: `/health` is polled and may not shell out.
      desktopForeground: await probeWindowOwner((reason) => log(`foreground probe: ${reason}`)),
    }));
  } catch (e) {
    return send(res, 500, { error: String((e && (e as Untyped).message) || e) });
  }
}

/**
 * Read the request, validate it, and hand a well-formed capture on.
 *
 * NVDA is ONE machine-wide resource, so a second concurrent capture cannot be queued, only refused.
 *
 * **`busy` is claimed in the same synchronous step as the check, and that is the whole point.** It used to be
 * checked here and set later, inside `runCapture` — with the body-read callback in between. Node does not
 * preempt mid-statement, so a synchronous check-then-set is atomic; a check and a set separated by an `await`
 * boundary is not. Two requests arriving close together both saw `busy === false`, both read their bodies, and
 * both drove the same NVDA. That does not fail loudly: it produces two captures interleaved on one screen
 * reader, which is contaminated evidence rather than an error, and the pool would never notice.
 *
 * Reachable in practice even though the pool sends one case per worker: CLAUDE.md records that two shells or
 * two agents drive this worker, and a `--no-cache` rerun beside a live run is exactly the shape.
 *
 * Claiming earlier buys a new hazard, so it is handled: a request that dies before `end` would hold `busy`
 * forever, which is the "wedged worker" that once cost two days of misdiagnosis. `releaseOnAbandon` covers it.
 */
function acceptCaptureRequest(req: Untyped, res: Untyped) {
  if (busy) return send(res, 429, { error: "a capture is already in progress" });
  busy = true;
  let body = "";
  releaseOnAbandon(req);
  req.on("data", (c: Untyped) => (body += c));
  req.on("end", async () => {
    let parsed;
    try { parsed = JSON.parse(body || "{}"); }
    catch { busy = false; return send(res, 400, { error: "invalid JSON body" }); }
    if (!parsed.url) { busy = false; return send(res, 400, { error: "url is required" }); }
    // An authentication request from a peer that is not on this machine is refused before anything is read from
    // it (ADR 0038, clause 1). An older worker ignores `auth` entirely, which is why the CLI also insists on
    // `authApplied: true` in the answer.
    const refusal = authGate({ auth: parsed.auth, peer: req.socket.remoteAddress });
    if (refusal) { busy = false; return send(res, refusal.status, refusal.body); }
    // `captureOptions` VALIDATES, so it can throw — an unknown browser name does. Left unhandled that
    // rejection escapes an async listener with `busy` still set, and a worker that answers /health, reports
    // ready and 429s every capture forever is this project's most-misdiagnosed fault. A rejected option is
    // a 400, not a wedge.
    let options;
    try { options = captureOptions(parsed); }
    catch (error) {
      busy = false;
      // `fault` when the refusal has one (a missing variable is `auth-credential-missing`): additive, as on every response.
      return send(res, 400, { error: (error as Untyped).message, ...(faultCode(error) ? { fault: faultCode(error) } : {}) });
    }
    // Optional and validated here, so an older host that sends nothing behaves exactly as before and a
    // malformed id is a 400 rather than a strange Map key that later appears in a URL.
    const captureId = parsed.captureId;
    if (captureId !== undefined && !isValidCaptureId(captureId)) {
      busy = false;
      return send(res, 400, { error: "captureId must be 1-64 characters of [A-Za-z0-9_-]" });
    }
    // BELOW THE FREE-MEMORY FLOOR the worker recovers BEFORE taking work (A11-650), and refuses if recovery did
    // not help rather than start a capture that would fail. 503, never 429: 429 means "busy" and a caller
    // re-queues it elsewhere, whereas this box is sick, which control's runner counts as a box fault.
    let memory;
    const waitFrom = Date.now();
    try {
      await cleaning;
      // A11-1046: the wait for the cleanup and the next start is counted in the capture's time, and said on it.
      Object.assign(options, { preparationWaitMs: Date.now() - waitFrom });
      memory = await browserGuard.recoverLowMemory();
    } catch (error) {
      busy = false;
      return send(res, 500, { error: `memory recovery failed: ${(error as Untyped)?.message}` });
    }
    if (!memory.ok) {
      busy = false;
      return send(res, 503, {
        error: `not enough free memory to capture: ${memory.freeMb} MB free, below the ${FREE_MEMORY_FLOOR_MB} MB floor`,
        fault: FAULT.LOW_MEMORY, freeMemoryMb: memory.freeMb, floorMb: FREE_MEMORY_FLOOR_MB,
      });
    }
    if (captureId) results.begin(captureId);
    // ASYNC IS THE POINT OF THIS ROUTE, and the synchronous path is what it replaces.
    //
    // A capture is 12-720 s of work and the synchronous form holds a connection open, SILENT, for all of
    // it: the worker writes status and body together at the end, so nothing crosses the wire in between.
    // Every NAT, firewall and Wi-Fi power-save in the path reads that as an idle connection and reaps it.
    // Measured 2026-08-28: 9 of 40 responses lost, while the WORKERS reported 0 failures across 242
    // captures. The work completed every time and only the answer was lost.
    //
    // Answering 202 immediately removes the long connection rather than managing it. The result goes to
    // the store, which the caller reads with `GET /capture/<id>` -- the endpoint that already existed for
    // exactly this shape and was only ever reached after a failure.
    if (parsed.async) {
      // A CAPTURE ID IS MANDATORY HERE, and this is not a formality: without one the result is stored
      // nowhere and the caller has no handle to ask for it, so the capture would run to completion and be
      // unreachable. A 400 says so rather than accepting work whose answer can never be collected.
      if (!captureId) {
        busy = false;
        return send(res, 400, { error: "async capture requires a captureId — without one the result "
          + "cannot be fetched, and the capture would run with nowhere to deliver it" });
      }
      send(res, 202, { captureId, state: "running" });
      // NOT awaited by the response, deliberately: the socket is already closed. `runCapture` owns the
      // `busy` flag in its own `finally`, so the slot is released exactly as it is synchronously.
      return void runCapture(null, { url: parsed.url, opts: options, captureId });
    }
    await runCapture(res, { url: parsed.url, opts: options, captureId });
  });
}

/**
 * Release the slot if the request never reaches `end`.
 *
 * A client that disconnects mid-body would otherwise leave `busy` set with no capture running and nothing to
 * time out — a worker that answers /health, reports ready, and 429s every capture forever. That is precisely
 * the wedge this project misdiagnosed as a dead machine, arrived at from the other direction.
 */
function releaseOnAbandon(req: Untyped) {
  let finished = false;
  req.once("end", () => { finished = true; });
  for (const event of ["aborted", "error", "close"]) {
    req.once(event, () => {
      if (finished) return;
      log(`  capture request ${event} before its body arrived; releasing the slot`);
      busy = false;
    });
  }
}

/**
 * The capture currently running, if any — the live view behind `/progress`.
 *
 * A capture is the only long operation this worker performs, and until now it was completely opaque while it
 * ran: the phase marks existed but were unreachable until the response, so a capture that hung for five
 * minutes and then died told you only that it had died. Watching a real website fail was what made that
 * unacceptable — the question "which phase?" had no answer available at any price.
 */
let inFlight: Untyped = null;

/**
 * How long desktop preparation may take before the capture goes ahead without it.
 *
 * Three PowerShell calls. Measured on this fleet, one has taken 8 s and then 25 s on a loaded guest, so
 * the bound is generous against that and still an order of magnitude under the capture's own 720 s —
 * which is sized for reading a page, not for tidying a desktop.
 */
const DESKTOP_PREPARE_TIMEOUT_MS = 60_000;

/**
 * Reject if a promise has not settled in time, WITHOUT leaving a timer holding the process open.
 *
 * @param {Promise<any>} promise
 * @param {number} ms
 * @param {string} label
 */
function withTimeoutMs(promise: Promise<Untyped>, ms: number, label: string) {
  let timer: Untyped;
  const expire = new Promise((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error(`${label} exceeded ${ms} ms`)), ms);
  });
  return Promise.race([promise, expire]).finally(() => clearTimeout(timer));
}

// `prepareDesktop` (and the `abandonedAfter` fence it checks before touching the shared caches) lives in
// `desktop-prepare.ts`, imported above -- see that module's header for why, and its own comment on
// `abandonedAfter` for the abandonment shape `runCapture` guards against below.

/**
 * Clear the desktop before driving it, bounded, with the abandonment fence armed.
 *
 * Extracted from `runCapture` when it crossed the physical-line budget a second time -- once already for
 * `prepareDesktop` itself, and this is the same shape one call site up: a real phase (make the desktop
 * safe to drive AND arm the fence that keeps a losing race from corrupting a later capture's readiness),
 * not a slice taken only to satisfy the budget.
 *
 * INSIDE THE CALLER'S TRY, AND BOUNDED — and it was outside both for as long as this function has existed.
 * This is the 3.5-hour stall on a11y-worker-6, diagnosed 2026-09-03: `busy` is released in `runCapture`'s
 * `finally` and the hard timeout wraps `captureWithNvda` INSIDE `captureWithLocalRecovery`, so desktop
 * preparation sat outside every guard the capture path has. It spawns PowerShell three times, and this
 * repo already records PowerShell timing out at 8 s and then 25 s on a loaded guest -- one that never
 * returns leaves `busy` set for ever with no capture running and nothing to time it out. From outside that
 * is a worker answering `/health`, reporting `ready`, and never taking work, which is exactly what was
 * observed for three and a half hours while every readiness check stayed green.
 *
 * Its own bound, not the capture's: `CAPTURE_HARD_TIMEOUT_MS` is 720 s and is sized for a page read,
 * whereas preparation is three PowerShell calls that are pathological past a few seconds.
 *
 * THE ABANDONED CALL KEEPS RUNNING -- losing the race does not cancel it -- so it is handed a signal it can
 * check before touching `dialogCache`/`foregroundCache` after we have stopped waiting on it. See
 * `desktop-prepare.ts`'s `abandonedAfter` for why a fence, not real cancellation, and why this cannot
 * reach a capture result.
 *
 * @param {Record<string, unknown>[]} marks
 */
async function prepareDesktopBounded(marks: Record<string, unknown>[]) {
  const desktopPrepareAbandon = new AbortController();
  await withTimeoutMs(prepareDesktop(marks, desktopPrepareAbandon.signal, { log }), DESKTOP_PREPARE_TIMEOUT_MS,
    "prepareDesktop")
    .catch((error) => {
      // RECORDED AND CONTINUED, never rethrown. A desktop we could not tidy is not a reason to refuse
      // the capture — the dialogs it clears are usually absent, and the capture's own failure modes are
      // better diagnosed than a refusal here. The mark is what separates "preparation was skipped" from
      // "preparation found nothing", which is this repo's oldest distinction.
      log(`  desktop preparation did not finish: ${error instanceof Error ? error.message : String(error)}`);
      marks.push({ event: "desktopPrepareTimedOut", atMs: 0, afterMs: DESKTOP_PREPARE_TIMEOUT_MS });
      // Fires on a genuine timeout AND on `prepareDesktop` rejecting outright -- both mean the promise
      // has stopped being authoritative, and aborting an already-settled call is a harmless no-op.
      desktopPrepareAbandon.abort();
    });
}

/** Free the worker for the next capture, or hold it until an abandoned capture's orphan has ended (A11-691). */
const freeWorkerAfterCapture = createWorkerRelease({
  attempts,
  capMs: ABANDONED_SETTLE_CAP_MS,
  now: Date.now,
  sleep: (ms) => new Promise<void>((r) => setTimeout(r, ms)),
  endBrowser: (abandoned) => {
    cleaning = browserGuard.afterCapture({ abandoned })
      .catch((e) => log("  browser cleanup failed: " + e?.message))
      // A11-1046: after the answer, so no request waits for it unless it arrives early. Nothing is made ready while an
      // abandoned capture may still be driving.
      .then(async () => { await (abandoned ? endPreparedStart("abandoned capture") : prepareNextStart()); })
      .catch((e) => log("  could not make the next start ready: " + e?.message))
      .finally(() => { cleaning = null; });
    return cleaning;
  },
  log,
  setLastAbandoned: (last) => { lastAbandoned = last; },
  // `inFlight` is per-capture data: cleared in the same synchronous step as `busy`, never after an await, or it
  // could erase the NEXT capture's record.
  release: () => { busy = false; inFlight = null; },
});

const sinceAnswer = answerClock();

/**
 * Drive one capture and answer with it. `busy` was claimed by the caller and is released here.
 *
 * Every response goes through `answer`, which REMEMBERS it before sending. That ordering is the whole
 * point: a result stored only after a successful write would be missing in exactly the case the store
 * exists for -- a socket that died before the host read it.
 */
export async function runCapture(res: Untyped, /** @type {any} */ { url, opts, captureId }: Untyped) {
  const { deliverOnce } = retentionFor(opts);
  const answer = (status: Untyped, body: Untyped) => {
    // An authenticated response is kept for ONE delivery only (`capture-results.ts`), and never on the synchronous
    // route once written: what was delivered to its own socket is not held.
    if (captureId) results.finish(captureId, { status, body }, { deliverOnce });
    if (deliverOnce && res && captureId) res.once("close", () => results.evict(captureId));
    // `res` IS NULL IN ASYNC MODE, where the socket was answered 202 long ago and the STORE is how the
    // result reaches the caller. Writing to it again would be a second response on a finished socket.
    // The store call above happens either way, which is what makes the two modes deliver the same bytes.
    if (res) send(res, status, body);
    sinceAnswer.answered();
  };
  const msSinceAnswer = sinceAnswer.msSinceAnswer();
  const startedAt = new Date().toISOString();
  log(`[${startedAt}] capture ${url} (nav=${opts.nav || "object"}, probeForms=${opts.probeForms}, probeFocus=${opts.probeFocus})`);
  // Ours, not the capture's, so an abandoned capture cannot take its own evidence down with it, and
  // `/progress` can read it WHILE the capture runs.
  const marks: Untyped[] = [];
  // A11-1046: what the box had between two captures, which is where a start made ahead would fit.
  if (msSinceAnswer !== null) marks.push({ event: "sinceLastAnswer", atMs: 0, ms: msSinceAnswer });
  const earlierAttempts: EarlierAttempt[] = [];
  inFlight = { url, startedAt, marks };
  // Clear the desktop BEFORE driving it. A modal dialog left by an earlier failure swallows every keystroke
  // this capture is about to send, so the capture would run its full budget and be abandoned with no
  // explanation — which is precisely what happened repeatedly before this existed. Recorded as a mark rather
  // than done silently, because a remedy that leaves no trace is how a recurring fault stays invisible.
  // The watchdog runs for exactly this capture: it samples the browser's processes while the capture drives them.
  const watchdog = browserGuard.beginCapture();
  // A11-737: a page that opens a JavaScript dialog blocks the renderer; the watch fails the capture at once, naming it.
  const dialogWatch = createJsDialogWatch({
    mark: (event, info) => {
      marks.push({ event, atMs: Date.now() - Date.parse(startedAt), ...info });
      log(`  ${event} ${JSON.stringify(info ?? {})}`);
    },
  });
  const watchTimer = setInterval(() => { void browserGuard.watchTick().catch((e) => log("  memory watchdog: " + e?.message)); }, RENDERER_WATCH_MS);
  watchTimer.unref?.();
  let failure: unknown = null;
  const orphan = new AbortController();
  try {
    await prepareDesktopBounded(marks);
    // Raced with the watchdog so a browser it ended fails the capture NOW, as `renderer-over-limit`, instead of
    // leaving it to the hard timeout. The capture itself cannot be cancelled; its browser is gone.
    const result = await raceWithDialogWatch(dialogWatch,
      (jsDialogWatch) => captureWithLocalRecovery(url, { ...opts, finishAfterAnswer: true, diagnosticsSink: marks, jsDialogWatch }, orphan.signal, earlierAttempts), watchdog.failure);
    const environment = backendEnvironment(currentEnvironment(), opts.screenReaderBackend);
    const after = (result.diagnostics || []).find((e: Untyped) => e.event === "afterStart");
    log(`  -> ${result.transcript.length} phrases; afterStart.lastSpoken=${JSON.stringify(after && after.lastSpoken)}`);
    const timeline = pageTimelineLogLine(result.diagnostics);
    if (timeline) log(`  ${timeline}`);
    const tree = treeRecordingField(result.diagnostics);
    const treeLine = treeRecordingLogLine(tree);
    if (treeLine) log(`  ${treeLine}`);
    worked.captures += 1;
    answer(200, {
      ...result,
      ...earlierAttemptsField(earlierAttempts),
      ...tree,
      // The positive acknowledgement the CLI insists on (ADR 0038, clause 1): only after the sign-in ran to its end.
      ...authAcknowledgement({ auth: opts.auth, marks }),
      screenReader: environment.screenReader,
      task: opts.task,
      // #1513: the viewport THIS capture was read at, merged into a copy. `environment` itself is the memoised
      // runtime object `/health` also serves, and a page's width is not the worker's.
      environment: { ...environment, ...viewportFromMarks(result.diagnostics) },
    });
  } catch (e) {
    worked.failures += 1;
    noteCaptureFault(e, readerOf(opts));
    // The orphan of either fault below is still driving its browser, so it is ended, not just emptied.
    failure = e;
    if (isAbandonment(e)) orphan.abort(); // the orphan must not retry on a fresh browser behind the next capture's back
    log("  capture failed: " + ((e && (e as Untyped).stack) || e));
    // `fault` is additive on the wire: an older host ignores it and keeps matching on `error`,
    // a newer one can classify without parsing prose. See capture-faults.ts for why that matters.
    // The phases it DID complete, so a caller can see where it stopped. Without this a hung capture
    // reports only "exceeded the hard timeout", which names the symptom and nothing else — and the marks
    // that would name the phase were being discarded with the abandoned capture.
    const reached = marks.length ? marks[marks.length - 1] : null;
    if (reached) log(`  reached phase '${reached.event}' at ${reached.atMs}ms, ${marks.length} mark(s)`);
    // Stored like a success, and for a stronger reason: the worker is the component that knows WHY a
    // capture failed, so losing this response replaces a diagnosis with "no answer" -- which this project
    // has repeatedly misread as a dead machine.
    answer(500, { ...failureAnswer(e, marks), ...earlierAttemptsField(earlierAttempts) });
    // A capture that died may have left NVDA unusable. Stop claiming readiness and try to get
    // back to it, rather than accepting the next case and failing that one too.
    // Deliberately NOT re-warmed here. The next capture's speech probe asks NVDA and
    // cold-starts a fresh one if needed, which is the same work at a safer moment; warming now
    // would restart NVDA while the guest may still have a modal dialog up from the failure.
    await recoverFromFailure(e);
  } finally {
    clearInterval(watchTimer);
    watchdog.end();
    dialogWatch.end(); // a throw before the race (the desktop prepare) must not leave the watch armed
    // Whatever the outcome (success, failure, a recovered retry, an abandonment) the capture's tabs are closed
    // and an over-limit browser is ended, BEFORE `busy` is released: the next request must find a clean box.
    // For a capture that was not abandoned the cleanup is started here, awaited by the NEXT request, and `busy` is
    // released at once: the answer is already sent, and holding `busy` for a PowerShell sample would 429 a pool that
    // posts its next case the moment it reads this one.
    // An ABANDONED capture is different (A11-691): its orphan is still running and will stop NVDA and drive keys
    // into whatever capture runs next. `busy` is held, and `inFlight` with it, until the orphan has ended.
    await freeWorkerAfterCapture({ url, failure });
  }
}

if (IS_MAIN) server.listen(PORT, () => {
  // No rotate call here: the writer is seeded with the size already on disk and rotates on the append path,
  // so a log inherited from a dead worker is retired by this very line. Rotating only HERE is what let one
  // process write 354 GB without the bound ever being consulted.
  log(`a11ign NVDA worker listening on :${PORT}`);
  startBoxErrors();
  // Hygiene AFTER the log line and deliberately not awaited, for the same reason warm-up is not: a caller
  // must see "not ready yet" rather than silence. These used to run BEFORE the log, synchronously, which is
  // why a guest with a large Edge profile reported NOT ready for three minutes after every deploy.
  void tidyBrowserAtBoot().catch((e) => log("browser tidy-up threw: " + e.message));
  trimWindowsAtBoot();
  void proveEdgeLook(log); // A11-1161: a look that cannot run on this box shows today, not at the next freeze
  // Deliberately not awaited: the port must answer immediately so callers can see "not ready yet"
  // instead of a connection refusal, which reads as a dead worker.
  warmUp("worker start").catch((e) => log("warm-up threw: " + e.message));
});

// An NVDA socket error arrives asynchronously, outside the request handler that caused it,
// so it lands here as an uncaught exception. Without this the worker dies with a bare stack
// trace -- which is exactly what happened when another process stopped the NVDA this one was
// reusing: `Cannot connect to NVDA / ECONNREFUSED 127.0.0.1:6837`, task result 1, no worker.
//
// Exit deliberately non-zero rather than trying to soldier on: the screen reader's state is
// unknown at this point, and a worker that keeps answering /health while unable to capture is
// worse than one that is honestly gone. The scheduled task is configured to restart it.
// A dropped NVDA speech channel is RECOVERABLE and must not kill the worker.
//
// Guidepup reports it asynchronously on its own socket, so it arrives as an unhandled
// rejection: "Cannot connect to NVDA", "connect ECONNREFUSED 127.0.0.1:6837". This used to
// exit(1) on the theory that the scheduled task would restart a clean worker. It does not
// reliably do that -- observed: a worker exited on exactly this error and was still dead three
// minutes later with its VM up and RestartCount 5 configured, and only came back when restarted
// by hand. Exiting therefore traded a recoverable fault for a dead worker.
//
// Now the worker forgets that NVDA and keeps serving; the next capture cold-starts one.
const RECOVERABLE = /Cannot connect to NVDA|ECONNREFUSED[\s\S]*6837/i;

/**
 * Socket errnos that mean "the NVDA speech channel went away", which is EXPECTED and must never be fatal.
 *
 * Node's own `error.code`, not prose — the rule `capture-faults.ts` already establishes for capture faults,
 * applied here where it was missing. The regex above could not match what actually happens: stopping NVDA
 * after an abandoned capture resets the TLS socket to NVDA Remote, Node reports `read ECONNRESET` from
 * `TLSWrap.onStreamRead`, and that stack contains neither "Cannot connect to NVDA" nor the port 6837 the
 * second branch requires. So the worker exited, and the guest then sat there answering nothing — which is the
 * "the worker is dead" symptom this project keeps re-diagnosing. It was a text match that could not
 * discriminate, exactly as the fault-code rule warns.
 *
 * A reset socket is never a reason to take a worker out of service: `forgetScreenReader()` drops the stale
 * handle and the next capture cold-starts a clean NVDA, which is work it was going to do anyway.
 */
const RECOVERABLE_SOCKET_CODES = new Set(["ECONNRESET", "ECONNREFUSED", "ECONNABORTED", "EPIPE", "ETIMEDOUT"]);

/**
 * Handled only as the entry point, like the signals below: a process that merely IMPORTED this module (a test) must see
 * its own error, not a `process.exit(1)` in its place (A11-1258).
 */
const FATAL_EVENTS = IS_MAIN ? ["uncaughtException", "unhandledRejection"] : [];
for (const fatal of FATAL_EVENTS) {
  process.on(fatal, (error) => {
    const detail = (error && error.stack) || String(error);
    log(`${fatal}: ${detail}`);
    if (RECOVERABLE_SOCKET_CODES.has(error?.code) || RECOVERABLE.test(detail)) {
      // Only NVDA's own channel, its TLS relay, says anything of the reader: another socket's reset does not.
      if (RECOVERABLE.test(detail) || detail.includes("TLSWrap")) noteReaderChannelLost();
      forgetScreenReader();
      log("NVDA speech channel lost — forgetting it and staying up; the next capture cold-starts NVDA");
      return;
    }
    log("exiting so the scheduled task can restart a clean worker");
    process.exit(1);
  });
}

// An NVDA made ready ahead, or not yet ended after its answer, would outlive this process, so it has to be stopped when this
// process goes away -- otherwise the scheduled task restarts the worker into a machine that
// already has a screen reader running, which is how the speech channel destabilises.
// Guarded with the listener: a process that merely IMPORTED this module must not have its SIGTERM
// repurposed into `process.exit(0)`, and it has no NVDA of its own to shut down.
// SIGHUP too: guidepup listens for it while NVDA is up, and any listener removes Node's own exit.
for (const signal of IS_MAIN ? ["SIGINT", "SIGTERM", "SIGHUP"] : []) {
  process.on(signal, async () => {
    log(`${signal}: stopping NVDA before exit`);
    if (foregroundWatchTimer) clearInterval(foregroundWatchTimer);
    if (idleMemoryTimer) clearInterval(idleMemoryTimer);
    if (diskTimer) clearInterval(diskTimer);
    displaySampler.stop();
    versionSampler.stop();
    await cleaning;
    await endPreparedStart("shutdown");
    await shutdownScreenReader();
    process.exit(0);
  });
}
