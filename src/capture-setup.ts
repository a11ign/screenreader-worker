/**
 * capture-setup.ts — bring the browser and NVDA up, keep them healthy, read the page, tear them down.
 *
 * Split out of `capture-core.ts`, which held this alongside the structural-navigation/probe machinery
 * that reads a live page once both are up. Neither direction called the other except through the two
 * seams `capture-core.ts` and `capture-probes.ts` still use: `captureWithNvda`/`runCapturePhases`
 * sequence phases from both files, and `capture-probes.ts` calls back into a handful of primitives here
 * (`withTimeout`, `anchorToTop`, `waitForSpeechQuiet`, `refreshBrowseBuffer`, `reportedTitle`,
 * `waitForPageToSettle`, `readWithRetry`, `ensureSpeechChannel`) that the browser/NVDA lifecycle needs
 * too. Keeping those here — rather than in `capture-core.ts` or duplicated — is what keeps the import
 * graph a DAG: `capture-probes.ts` depends on this file, this file depends on neither of the other two.
 */
import { activateVerified, focusExistingBrowserWindow } from "./window-focus.ts";
import { askByRefresh, hearingFor, LOAD_LISTEN_MS, NVDA_LOADING_RE, NVDA_REFRESHED_RE, REFRESH_ANSWER_MS } from "./browse-mode-proof.ts";
import { execFile, spawn } from "node:child_process";
import { readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { once } from "node:events";
import { captureFault, FAULT } from "./capture-faults.ts";
import { errorText } from "./error-text.ts";
import { browserArgs, browserFor, browserProfileDir } from "./browsers.ts";
import { pageTitleFromWindowTitle } from "./window-title.ts";
import { readPageTargets } from "./page-targets.ts";
import { clearPageState, writeCleanExit } from "./browser-profile.ts";
import { startCleanCapture } from "./clean-capture.ts";
import { navigateWatched, type JsDialogWatch } from "./js-dialog-watch.ts";
import { NavigationLoadTimeout } from "./navigation-load.ts";
import { frozenHostOf, openFrozenGuard, resolverRuleSwitch, type FrozenGuard, type FrozenPage } from "./frozen-page.ts";
import { readBrowserProcesses } from "./browser-memory.ts";
import { readHolders, releaseProfile, type ProfileSeams } from "./profile-release.ts";
import { powershell } from "./powershell.ts";
import { snapshotWindows } from "./window-snapshot.ts";
import {
  heardOnlyBlank,
  linesHeard,
  censusShape,
  createDiagnostics,
  lastMark,
  phraseAction,
  readThroughDeadline,
  isBrowserErrorTitle,
  landedVerdict,
  pageServedRefusal,
  LANDED_BUDGET_MS,
  speechQuietStep, BUFFER_READY_BUDGET_MS,
  focusTargetIsSuspect, foreignForeground, spokenTitleDisagrees, isShellWindowTitle, type ForeignWindow,
  browserWindowAtStart,
} from "./capture-pure.ts";
import {
  readOpenDialog,
  browserAlive, currentPageUrl, launchReusable, navigateExisting, waitForPageTarget, forgetLaunchPage, navigationOutcome, reusableArgs,
  closeBrowserOverCdp, structuralCensus, bringPageToFront, setExpectedPageUrl, documentTitle, CDP_PORT, endCaptureUrls, documentOrigin, pageHoldsKeyboard, pageVisibility,
} from "./browser-session.ts";
import { pressRefreshKey } from "./browse-buffer-refresh.ts";
import { DEBUG_LEVEL, listsNvda, markNvdaStartStages, NVDA_LIST_ARGS, timed, untilNvdaGone } from "./start-timing.ts";
import { probeWindowOwner, dismissForegroundBlocker, listBrowserWindows } from "./desktop-dialogs.ts";
import { replaceStaleScreenReader, type ForegroundAnswer } from "./stale-screen-reader.ts";
import { escapeHoldFor } from "./pre-walk-dialog-state.ts";
import { guidepupSession } from "./guidepup-session.ts";
import { heldMoves } from "./held-timers.ts";
import { withPageClock } from "./page-clock-session.ts";
import { ownNvdaSession, type OwnSession } from "./own-nvda/session.ts";
import { ensureDocumentFocus, lookAtPageAndDesktop } from "./document-focus.ts";
import { ensureBrowseMode } from "./own-nvda/reading-mode.ts";
import { ownNvdaInstall, readingWith, type ScreenReaderBackend } from "./screen-reader-backend.ts";
import type { ScreenReaderSession } from "./screen-reader-session.ts";
import { existsSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";

// JSON from the browser or the page (a CDP reply, a `page.evaluate` result, a request body): its shape is the other end's, and
// modelling it is a job of its own. Named once here so the boundary is greppable and `no-explicit-any` still bites everywhere else.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Untyped = any;

/**
 * The mark log, threaded through almost every function here. Aliased rather than re-described: this
 * file passes it to forty of them, and forty inline shapes is forty chances to disagree.
 */
type Diag = import("./capture-pure.ts").CaptureDiagnostics;

/**
 * One entry from `browsers.ts`, READ off that file rather than guessed -- the first version of this
 * typedef invented `processImage`, `args` and `profileDir`, none of which exist, and omitted `image`,
 * which two functions here call. `browsers.ts` exists because the browser was spread across EIGHT
 * sites and a change applied at seven of them launches Chrome and kills Edge; a shared type is the same
 * argument, and a shared type describing the wrong fields is that defect wearing the remedy's clothes.
 */
type BrowserPreset = { id: string, name: string, image: string, windowTitle: string, profileName: string,
            suppressedFeatures: string[], extraArgs: string[], exes: () => string[] };


/**
 * `@guidepup/guidepup`'s own `index.js` constructs a module-level `ScreenReader` singleton at IMPORT
 * TIME, throwing `No available supported screen readers` unless it resolves macOS VoiceOver or Windows
 * NVDA -- so a static `import … from "@guidepup/guidepup"` here crashed every consumer of this module on
 * every other host, including the HTTP `--worker` client path, which never drives NVDA locally and never
 * needed the throw to happen at all (#1772). `nvda`/`windowsActivate`/`windowsQuit` start `undefined` and
 * are filled in here, on first real use, so the crash stays where it belongs -- the first attempt to
 * drive a screen reader IN THIS PROCESS, never at import.
 *
 * Exported (with `ensureGuidepup`) so `capture-probes.ts` shares this same lazily-loaded binding rather
 * than importing `@guidepup/guidepup` a second time -- a live `export let` binding, so a caller that reads
 * `nvda` AFTER awaiting `ensureGuidepup()` sees it populated.
 *
 * `nvda` is the worker's own `ScreenReaderSession` (A11-814), under the same method names: over guidepup's object, or
 * OUR NVDA for a capture that asked for it (`selectScreenReader`).
 */
export let nvda: ScreenReaderSession;
let guidepupNvda: ScreenReaderSession;
let ownNvda: OwnSession | null = null;
let backend: ScreenReaderBackend = "guidepup";
let windowsActivate: (applicationPath: string, applicationWindowTitle: string) => Promise<void>;
let windowsQuit: (application: string) => Promise<void>;

/** Every function below that touches `nvda`/`windowsActivate`/`windowsQuit` calls this first. */
export async function ensureGuidepup() {
  if (guidepupNvda) return;
  const guidepup = await import("@guidepup/guidepup");
  ({ windowsActivate, windowsQuit } = guidepup);
  guidepupNvda = guidepupSession(guidepup.nvda);
  if (backend === "guidepup") nvda = guidepupNvda;
}

/**
 * Point `nvda` at the backend this capture asked for. A screen reader the other backend kept running is stopped
 * first: there is one NVDA on a desktop.
 */
async function selectScreenReader(wanted: ScreenReaderBackend, diag: Diag) {
  await ensureGuidepup(); // the window functions are guidepup's for either backend
  if (wanted !== backend) {
    await stopScreenReader(diag);
    backend = wanted;
    diag.mark("screenReaderBackend", { backend: wanted });
  }
  if (wanted === "own") ownNvda ??= ownNvdaSession(ownNvdaInstall());
  const own = wanted === "own" ? ownNvda : null;
  // A11-985: a held page's clock moves with the inputs, for either backend. With no hold this is the session itself.
  nvda = withPageClock(own ?? guidepupNvda, heldMoves);
  readingWith(own);
}

const NVDA_SPEECH_BUDGET_MS = 10_000; // how long a fresh NVDA gets to SPEAK before silence is a fault

const WINDOW_POLL_MS = 400; // between attempts to activate the Edge window

const READY_ATTEMPTS = 3; // re-activate + re-anchor tries before reading anyway

const EDGE_EXIT_TIMEOUT_MS = 8_000; // wait for Edge to actually exit during cleanup

// Recycle NVDA after this many captures even when reuse is on. Reuse saves ~10s per
// capture, but a screen reader held open indefinitely is exactly the long-running-state
// risk the correctness audit warns about, so bound it rather than trusting it forever.
const MAX_CAPTURES_PER_NVDA = 25;

export const STATE_POLL_MS = 100;

// Above the slowest honest navigation, not above a fixture's. A real site is the slow case, and being
// wrong here turns "still loading" into "wrong page" — which destroys a capture rather than costing time.

const ADVANCE_TIMEOUT_MS = 8_000; // moving to the next line/object

const READ_TIMEOUT_MS = 5_000; // reading the phrase after advancing

export const NAV_TIMEOUT_MS = 6_000; // a quick-nav jump (next heading/landmark/field)

export const QUERY_TIMEOUT_MS = 4_000; // reading lastSpokenPhrase / spokenPhraseLog

/**
 * Bounds for the guidepup calls that had none.
 *
 * Every one of these reaches outside this process — `nvda.*` over a TLS socket to NVDA Remote, `windowsQuit`
 * through `cscript` and a WMI process scan — and an unbounded await on the outside world is how a capture ran
 * 342 s past a 280 s budget. Audited as a set rather than one at a time, because fixing them singly is what
 * made this take a night: each fix moved the hang to the next unbounded call and looked like a new bug.
 *
 * Generous rather than tight. A cold NVDA start is ~19 s measured, so 60 s is "something is wrong", not
 * "the guest is busy" — the deadline must exceed the slowest honest answer or a bound turns a slow success
 * into a false failure.
 */
const NVDA_START_TIMEOUT_MS = 60_000;

const BUFFER_POLL_MS = 500;

// Above guidepup's own 30 s limit on `nvda --quit`, so its error surfaces before this bound does. That quit is a
// `spawnSync`: the event loop is blocked while it runs, so no timer here can cut it short.
const NVDA_STOP_TIMEOUT_MS = 35_000;

const BROWSER_QUIT_TIMEOUT_MS = 20_000;

// `errorText` lives in `error-text.ts` now, reachable by subpath so portable modules can use it without
// pulling this file — and therefore guidepup — in with it. This was a private one-liner with 35 call
// sites that nothing else could reach, so every other module narrowed a caught value by hand or not at all.
export const errMsg = errorText;

// Reject if `promise` has not settled within `ms`, naming the step so a timeout
// is self-describing in the diagnostics.
export const withTimeout = (promise: Promise<Untyped>, ms: number, label: string) =>
  Promise.race([
    promise,
    new Promise((_, reject) => setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms)),
  ]);

// --- Setup phases ---------------------------------------------------------

/**
 * Where the configured browser lives on this guest, or null if it is not installed.
 *
 * Resolved so we can spawn it directly and OWN the process: launching via `cmd /c start` returns no
 * handle, which means teardown can only be guessed at. See `closeBrowser`.
 */
/** @param {BrowserPreset} app */
function resolveExe(app: BrowserPreset) {
  return app.exes().find((path: string) => existsSync(path)) ?? null;
}

/**
 * Keep the browser alive between captures and re-point it, rather than cold-starting Chromium every time.
 *
 * **OFF by default since A11-667**, enable with `A11Y_REUSE_BROWSER=1` or `reuseBrowser: true` on a request.
 * A reused window carries every visit of up to 25 captures, so a second pass read links as `visited`. It was
 * ON by default, and gated behind an opt-in until
 * `evidence:check` had answered, and the answer came back better than expected.
 *
 * Throughput, three workers, same page, 7 interleaved rounds each:
 *
 *   cold start per capture   41.5 s median, 0.072 captures/s across the pool
 *   reused browser           11.6 s median, 0.259 captures/s   (windowsActivate 8.9 s -> 1.3 s)
 *
 * The pool went from scaling NEGATIVELY -- one worker beat three -- to scaling linearly, because the
 * shared resource being contended was the SSD and three guests cold-starting Chromium was what
 * saturated it.
 *
 * On evidence, the honest version: `evidence:check` reports CHANGED on a handful of form cases, and it
 * reports the SAME cases with reuse turned OFF. The difference is a pre-existing render race on
 * browser-drawn widgets (`<input type="date">` picker buttons announce as U+FFFC when NVDA reads the
 * field before Edge has painted them), present in 3-31% of affected captures across the corpus
 * depending on environment. Reuse did not introduce it; measured 0 of 14 with reuse against 1 of 6
 * without, which is consistent with a warm renderer painting before the read rather than after it.
 * Small samples, so that is a direction rather than a proof -- watch it.
 */
const REUSE_BROWSER = process.env.A11Y_REUSE_BROWSER === "1";

/**
 * Is the browser reused for THIS capture?
 *
 * Per-request, mirroring `reuseScreenReader`, because the env variable alone made reuse impossible to
 * isolate without editing a scheduled task on the guest — and a diagnosis that costs a ceremony is one
 * nobody performs. It exists for a specific open question: a capture issued after a sequence of others
 * returned the correct document TITLE and the PREVIOUS page's content, and browser reuse is the first
 * suspect precisely because it is on by default. See PLAN.md.
 *
 * The env variable remains the fleet-wide default; the option overrides it for one capture only.
 */
export const reuseBrowserFor = (opts: { reuseBrowser?: boolean; }) =>
  typeof opts?.reuseBrowser === "boolean" ? opts.reuseBrowser : REUSE_BROWSER;

/**
 * Recycle the reused browser this often.
 *
 * Reuse trades a cold start for accumulated state, and accumulated state is an evidence risk, not just
 * a memory one. Across 1,061 different pages one Edge builds up cookies, history and — the one that
 * would actually corrupt a capture — **autofill**: a form page read after two hundred other form pages
 * can be offered suggestions the first one never saw, and NVDA announces those. That is cross-page
 * contamination, it only appears deep into a run, and it looks like a real difference between cases.
 *
 * The same reasoning and the same number as MAX_CAPTURES_PER_NVDA. Bounded reuse keeps nearly all of
 * the saving — one cold start per 25 captures instead of per capture — while capping how far state can
 * drift from a fresh profile.
 */
const MAX_CAPTURES_PER_BROWSER = 25;

/** The live reusable browser, if we started one. Null when reuse is off or it has gone. */
let reusableBrowser: Untyped = null;

let browserCaptures = 0;

/**
 * WHICH browser the live process is, so teardown kills the one we started.
 *
 * Module state rather than a threaded argument because it is describing a fact about the running process,
 * not a choice the caller is making: `closeBrowser` must kill whatever `openPage` actually launched, and a
 * request that asked for Chrome while Edge is still up would otherwise pass "chrome" into a taskkill aimed
 * at an Edge process. The worker serves one capture at a time (`busy`), so there is exactly one of these.
 */
let activeApp: BrowserPreset | null = null;

/**
 * The preset the running browser belongs to, falling back to the guest's configured one.
 *
 * The fallback is not decoration: `closeBrowser` and the activate fallback can both run before any capture
 * has launched anything — teardown at shutdown, a stray left by a previous worker — and `activeApp.image`
 * on a null would be a TypeError thrown from inside a `finally`, which is the shape that leaks a browser
 * process rather than reporting a fault.
 */
function runningApp() {
  return activeApp ?? browserFor();
}

/** The browser the worker is driving now (image, profile name), for the memory guard to look for. */
export const runningBrowserApp = runningApp;

/**
 * Get a window showing `url`, by the cheapest route available.
 *
 * Three cases, in cost order: navigate a browser that is already up (~0 s), start a reusable one
 * (a cold start, paid once per worker rather than once per capture), or the original one-shot launch.
 */
/**
 * Did this capture navigate an ALREADY-OPEN window, rather than launch a fresh browser?
 *
 * The distinction is the whole of the stale-buffer fault. A freshly launched Edge has no previous document,
 * so NVDA's browse-mode buffer can only be the one we asked for. A reused window has a LIVE buffer for the
 * page before it, and rebuilding that buffer is asynchronous — so there is a window in which NVDA reports
 * the new document's title (which comes from the focus object, and updates on navigation) while its buffer
 * still holds the old document's content. That is exactly what was observed: correct title, previous page's
 * text, one phrase kept over 40 advances.
 */
let navigatedExistingWindow = false;

/** Undo the mark, for the login diagnostic's control run only (`loginMarkOverride`): no refresh follows. */
export function unmarkWindowNavigated() {
  navigatedExistingWindow = false;
}

/**
 * An authenticated capture signs in and then re-points the window it launched (ADR 0038): that IS an already-open
 * window whose NVDA buffer may hold the page before the navigation, so `refreshBrowseBuffer` must ask NVDA to
 * re-read. `openPage` resets the flag at the start of every capture, and sets it itself after every navigation.
 */
export function markWindowNavigatedByLogin() {
  navigatedExistingWindow = true;
}

/**
 * Close and forget the reusable browser, recording why.
 *
 * Three call sites reach this — the capture cap, a navigation that failed, and a request that asked for a
 * different browser — and each of them previously repeated the same three lines. Repeating them is how one
 * of them comes to forget `browserCaptures = 0` and recycle every capture thereafter.
 */
/** @param {Diag} diag @param {string} mark @param {Record<string, unknown>} [detail] */
async function discardReusable(diag: Diag, mark: string, detail?: Record<string, unknown>) {
  diag.mark(mark, detail);
  const ending = reusableBrowser;
  if (ending) endedBrowsers.add(ending);
  await closeBrowser(diag, ending);
  reusableBrowser = null;
  browserCaptures = 0;
}

/**
 * Browsers the worker has ended on purpose. An ABANDONED capture cannot be killed, so when it finally unwinds it
 * reaches `stopAndCleanup` holding the handle of a browser that is already gone, and `closeBrowser` would
 * `taskkill` the image: the NEXT capture's browser (A11-650, which now ends the browser of an abandoned capture).
 */
const endedBrowsers = new WeakSet<object>();

/**
 * End the reused browser outright, for the memory guard: the process is closed, `taskkill`ed if it will not
 * exit, and forgotten, so the next capture launches a clean one. Safe when none is running.
 *
 * @param {(event: string, info?: Record<string, unknown>) => void} mark where the closing is recorded
 */
export async function endReusableBrowser(mark: (event: string, info?: Record<string, unknown>) => void) {
  await discardReusable({ mark } as unknown as Diag, "browserDiscarded", { why: "memory guard" });
}

/** Run `taskkill` and wait for it. Exit 128 (nothing matched) rejects, and is not an error here. */
async function taskkill(args: string[]) {
  await new Promise<void>((resolve) => {
    const child = spawn("taskkill", args, { stdio: "ignore", windowsHide: true });
    const timer = setTimeout(() => { child.kill(); resolve(); }, 15_000);
    child.on("exit", () => { clearTimeout(timer); resolve(); });
    child.on("error", () => { clearTimeout(timer); resolve(); });
  });
}

/**
 * The profile whose browser this worker saw exit and has launched nothing on since (A11-1046): the next clean start
 * takes that as the signal the profile is free, instead of asking PowerShell. `null` at boot and after any launch.
 */
let releasedProfile: string | null = null;

/** The clean start's end of the profile's processes: nothing to look for when we saw the browser exit. Used once. */
async function endProfileForCleanStart(app: BrowserPreset) {
  if (releasedProfile !== browserProfileDir(app)) return releaseProfile(profileSeams(app));
  releasedProfile = null; // a second ask means a store would not go, so it looks
  return { found: [], remaining: [], waitedMs: 0, ownedBrowserExited: true };
}

/** The real Windows seams of `releaseProfile`, for the profile of `app`. */
function profileSeams(app: BrowserPreset): ProfileSeams {
  return {
    list: () => readBrowserProcesses({ image: app.image, profileDir: browserProfileDir(app) }),
    end: (pids) => taskkill(["/f", "/t", ...pids.flatMap((pid) => ["/pid", String(pid)])]),
    endImage: () => taskkill(["/im", app.image, "/f", "/t"]),
    sleep, now: Date.now,
  };
}

/**
 * A11-679: end every process of the capture profile and wait (at most 10 s) for it to go. The one code path both a
 * clean start and a capture that landed on the wrong page use, so they end the browser the same way. Marks it.
 */
export async function endCaptureProfile(diag: Diag, why: string, app: BrowserPreset = runningApp()) {
  if (reusableBrowser) await discardReusable(diag, "browserDiscarded", { why });
  diag.mark("profileProcessesEnded", { why, ...await releaseProfile(profileSeams(app)) });
}

/**
 * A11-667: a capture starts clean. Any reused window is closed first, then the profile's browser is ended, so
 * Edge is not running when the stores go, and the launch that follows reads a profile with no history, cookies,
 * storage or cache.
 */
export async function startClean(diag: Diag, app: BrowserPreset) {
  const profileDir = browserProfileDir(app);
  await startCleanCapture({
    closeReusable: async () => { if (reusableBrowser) await discardReusable(diag, "browserDiscarded", { why: "clean capture" }); },
    endProfile: () => endProfileForCleanStart(app),
    clear: () => clearPageState(profileDir),
    recordCleanExit: () => writeCleanExit(profileDir),
    holders: (failed) => readHolders(failed.map((name) => join(profileDir, ...name.split("/"))), powershell),
    mark: (event, detail) => diag.mark(event, detail),
    refuse: (failed, holders) => captureFault(FAULT.BROWSER_STATE_NOT_CLEARED,
      `could not delete ${failed.join(", ")} from the browser profile, so this capture would carry earlier visits: ${holders}`),
  });
}

// `app` defaults rather than being required: every caller passes one, and a future caller that forgets
// should get the guest's configured browser rather than a TypeError inside the capture path.
/**
 * @param {string} url @param {Diag} diag
 * @param {{ reuse?: boolean, app?: BrowserPreset }} [options]
 */
export async function openPage(url: string, diag: Diag, { reuse = REUSE_BROWSER, app = browserFor(), jsDialogWatch }: { reuse?: boolean; app?: BrowserPreset; jsDialogWatch?: JsDialogWatch; } = {}) {
  navigatedExistingWindow = false;
  // A11-879: Chromium does not re-report a dialog that is already open when the watch attaches (see
  // js-dialog-watch-cdp.test.ts), so no launch puts the page on the command line.
  const launchWatchedBrowser = (target: string, sink: Diag, preset: BrowserPreset) =>
    navigateLaunched(target, sink, launchBrowser(BLANK_PAGE, sink, preset), jsDialogWatch);
  // The ONE chokepoint every capture navigates through, reuse or fresh launch alike. Set before any launch, so
  // `pageTarget` knows the requested page before `navigateExisting` asks it which window to drive.
  setExpectedPageUrl(url);
  if (!reuse) {
    await startClean(diag, app);
    return launchWatchedBrowser(url, diag, app);
  }
  diag.mark("browserStateCleared", { skipped: "reuse requested" });
  // A request may name a different browser than the one still running. Reusing that window would capture
  // Edge and label the evidence Chrome — the cache key would be a lie told by the tool about itself, which
  // is worse than a slow capture. Switching costs one cold start and happens only when a run deliberately
  // compares the two.
  if (reusableBrowser && activeApp && activeApp.id !== app.id) {
    await discardReusable(diag, "browserSwitched", { from: activeApp.id, to: app.id });
  }
  if (reusableBrowser && browserCaptures >= MAX_CAPTURES_PER_BROWSER) {
    await discardReusable(diag, "browserRecycle", { after: browserCaptures });
  }
  if (reusableBrowser && await browserAlive()) {
    try {
      const { loadedBy } = await navigateWatched(jsDialogWatch, CDP_PORT, () => navigateExisting(url));
      browserCaptures += 1;
      // NVDA's virtual buffer belongs to the window, not the navigation: re-pointing an existing window
      // over CDP does not rebuild it, so the buffer can still hold the PREVIOUS page while the document
      // title is already the new one. `refreshBrowseBuffer` needs to know it must ask NVDA to re-read,
      // and this assignment is the only thing that tells it. It was missing once, which made the whole
      // remedy dead code that no test and no type-check could see -- the mark it emits is the proof.
      navigatedExistingWindow = true;
      diag.mark("browserReused", { url, captures: browserCaptures, loadedBy });
      return reusableBrowser;
    } catch (error) {
      // A reusable browser that will not navigate is worse than none: fall back to a clean one-shot
      // rather than capturing whatever page happened to be showing. Reading the PREVIOUS page while
      // every check passes is the evidence-rot failure this project has already paid for once.
      await discardReusable(diag, "browserReuseFailed", { error: errMsg(error) });
    }
  }
  const exe = resolveExe(app);
  if (!exe) return launchWatchedBrowser(url, diag, app);
  try {
    releasedProfile = null;
    reusableBrowser = await launchReusable({
      exe, args: reusableArgs(BLANK_PAGE, browserArgs(app, BLANK_PAGE)),
      // `launchReusable` declares `onEvent: (e: object) => void`, so the parameter is typed to match and
      // the shape is read inside. A narrower parameter is not a compatible handler.
      onEvent: (e) => { const event = (e as { type: string }); diag.mark(event.type, event); },
    });
    activeApp = app;
    browserCaptures = 1;
  } catch (error) {
    diag.mark("browserReuseLaunchFailed", { error: errMsg(error) });
    // The process that never opened its port still holds the profile: a second launch would hand off to it and exit,
    // leaving nothing to navigate.
    await endCaptureProfile(diag, "reusable launch failed", app);
    return launchWatchedBrowser(url, diag, app);
  }
  // Outside the `try`: a browser that launched but cannot be navigated fails the capture, it does not launch a second.
  return navigateLaunched(url, diag, reusableBrowser, jsDialogWatch);
}

/** What every cold launch opens on, so that nothing of the page runs before the capture is listening. */
const BLANK_PAGE = "about:blank";

/**
 * A11-879: take a browser launched on a blank page to the requested one, watching for a dialog from before the
 * navigation. The window has then been navigated, so NVDA's buffer is re-read as for a reused window.
 *
 * A page whose load event is late is captured as it stands. Anything else that stops the navigation fails the capture
 * and closes the browser: the blank window must never be read as the page.
 */
async function navigateLaunched(url: string, diag: Diag, browser: Untyped, jsDialogWatch?: JsDialogWatch) {
  try {
    if (!await waitForPageTarget()) throw new Error("the launched browser offered no page to navigate");
    diag.mark("browserAnswering");
    const navigation = navigateWatched(jsDialogWatch, CDP_PORT, () => navigateExisting(url));
    // The dialog fails the navigation at once: it blocks the load event, and an abandoned capture should not wait for it.
    const { loadedBy } = await (jsDialogWatch?.failure ? Promise.race([navigation, jsDialogWatch.failure]) : navigation);
    diag.mark("pageLoaded", { loadedBy });
  } catch (error) {
    if (!(error instanceof NavigationLoadTimeout)) {
      await closeUnnavigated(diag, browser);
      throw error;
    }
    diag.mark("pageLoadTimedOut", { url, error: errMsg(error) });
  }
  await dropLaunchPage(url, diag);
  navigatedExistingWindow = true;
  return browser;
}

/** After the navigation only: the reset keeps the current entry, so any earlier it would keep the blank page. */
async function dropLaunchPage(url: string, diag: Diag) {
  if (!await forgetLaunchPage()) diag.mark("launchPageKeptInHistory", { url });
}

/** `openPage` runs before `captureWithNvda`'s clean-up block, so it closes what it launched itself. */
async function closeUnnavigated(diag: Diag, browser: Untyped) {
  endCaptureUrls();
  await stopAndCleanup(diag, browser, { keepScreenReader: false, reuseBrowser: false })
    .catch((e) => diag.mark("cleanupFailed", { error: errMsg(e) }));
  if (browser === reusableBrowser) {
    reusableBrowser = null;
    browserCaptures = 0;
  }
}

/**
 * Frozen-page mode's open (A11-697): the clean start, then Edge on `about:blank` with every host but the page's own
 * unresolvable, a guard session attached BEFORE any navigation (the prelude, the request guard, the network watch),
 * and only then the page. `--app=<url>` would start the page before any client could attach, so the page's first
 * scripts would run unguarded.
 *
 * The window is navigated after launch, so NVDA's buffer must be re-read exactly as for a reused window.
 */
export async function openFrozenPage(url: string, diag: Diag, { app = browserFor(), frozenPage, jsDialogWatch }: { app?: BrowserPreset; frozenPage: FrozenPage; jsDialogWatch?: JsDialogWatch; }) {
  navigatedExistingWindow = false;
  const host = frozenHostOf(url); // before any state is set: a URL with no host must leave nothing behind
  setExpectedPageUrl(url);
  await startClean(diag, app);
  const browser = launchBrowser("about:blank", diag, app, [resolverRuleSwitch(host)]);
  let guard: FrozenGuard | null = null;
  try {
    guard = await openFrozenGuard({ port: CDP_PORT, host, clock: frozenPage.clock, holdTimers: frozenPage.holdTimers, diag });
    // A11-737: attached before the page's first script runs, so a dialog on load is certain to be seen.
    // A11-726: `loadedBy` says when the page was complete but its load event never came (a blocked navigation cancelled it).
    const { loadedBy } = await navigateWatched(jsDialogWatch, CDP_PORT, () => navigateExisting(url));
    diag.mark("pageLoaded", { loadedBy });
    await dropLaunchPage(url, diag);
    navigatedExistingWindow = true;
  } catch (error) {
    await guard?.close();
    endCaptureUrls();
    await stopAndCleanup(diag, browser, { keepScreenReader: false, reuseBrowser: false })
      .catch((e) => diag.mark("cleanupFailed", { error: errMsg(e) }));
    throw error;
  }
  return { browser, guard };
}

// Open the page in a fresh, maximized Edge window, returning the process when we own it.
//
// Owning it matters: with a dedicated --user-data-dir there is no existing instance to hand
// off to, so this process IS the browser and its "exit" is a real event we can await
// instead of polling the task list. That is what lets the next capture know the previous
// Edge has genuinely gone -- captures run back to back, and starting one while the last is
// still tearing down produced exactly the "blank, blank" transcripts we kept retrying past.
/**
 * Launch Edge the simple way, WITH the DevTools port.
 *
 * The port used to be added only by `reusableArgs`, so any capture that took this path — a failed reusable
 * launch, or reuse turned off — had no DevTools endpoint at all. Everything CDP-based then failed for a reason
 * that reads like a timeout and is really an absence: the structural census came back `null` with
 * "CDP /json/list did not answer", which is true and misleading, because nothing was listening. The census is
 * the AX tree's own count of links, graphics and controls, and it is the ONLY ground truth this capture has
 * against which to state how much of the page a sweep actually reached.
 *
 * Costs nothing to add. Chromium opens the port and ignores it if nobody connects, and this path only runs
 * when there is no reusable browser holding the port already.
 */
/** @param {string} url @param {Diag} diag @param {BrowserPreset} app */
export function launchBrowser(url: string, diag: Diag, app: BrowserPreset, extraArgs: readonly string[] = []) {
  releasedProfile = null;
  const exe = resolveExe(app);
  const args = reusableArgs(url, browserArgs(app, url, extraArgs));
  activeApp = app;
  if (!exe) {
    // Fall back to the old indirect launch rather than failing the capture: an unusual browser
    // install should cost us the exit event, not the whole run.
    diag.mark("browserLaunched",
      { url, owned: false, reason: `${app.image} not found in the standard locations` });
    // The image name comes from an allow-list, never from the request — see `resolveBrowser`. That is
    // what makes interpolating it into a `cmd` line safe.
    // A spawn that fails says so as an event: unheard, it is an uncaught exception and the worker exits.
    spawn("cmd", ["/c", "start", "", app.image, ...args], { detached: true, stdio: "ignore" })
      .on("error", (e) => diag.mark("browserError", { error: errMsg(e) }));
    return null;
  }
  const child = spawn(exe, args, { stdio: "ignore" });
  child.on("error", (e) => diag.mark("browserError", { error: errMsg(e) }));
  diag.mark("browserLaunched", { url, owned: true, pid: child.pid });
  return child;
}

// Bring Edge to the foreground. Relying on the launch to take focus was a source
// of flaky, empty captures, so we focus it explicitly.
//
// POLLS rather than sleeping a fixed 12s first. The old fixed wait was both too slow
// (Edge is usually up in well under a second, and 12s x 90 captures is 18 minutes of
// doing nothing) and too optimistic: under load Edge took longer than the guess, the
// window was activated before it existed, and the capture came back as two "blank"
// phrases with no error anywhere. Waiting for the condition is faster AND correct;
// browserWaitMs is now the upper bound rather than the wait itself.
/**
 * One attempt at guidepup's activate may not exceed this.
 *
 * The deadline below bounded the retry LOOP and not the call inside it, so a single `windowsActivate` that
 * blocked forever meant the deadline was never re-evaluated: measured on a real website, `browserReady` at
 * 13.9 s and the activation still running at 342 s, against a 280 s hard timeout for the whole capture. A
 * timeout on a loop is not a timeout on the work it does.
 */
const ACTIVATE_ATTEMPT_MS = 20_000;

/** What one reactivation attempt inside `waitForDocument` may cost. It retries, so each try stays short. */
const REACTIVATE_BUDGET_MS = 25_000;

/**
 * The cheap focus path gets longer than the default here, and the reason is measured.
 *
 * Enumerating windows costs 2.5 s on an idle guest and exceeded 8 s on one loading a heavy real page — the
 * `Add-Type` compile is the bulk of it. At 8 s it timed out and, worse, consumed nearly the whole focus budget
 * so guidepup's fallback was left 1 s: two bounded attempts that both failed because the budget was spent
 * rather than because focusing was impossible.
 */
const FAST_FOCUS_MS = 15_000;

/**
 * Activate Edge, bounded by a deadline, whichever path gets there.
 *
 * ONE function, because there were two `windowsActivate` call sites and only one of them was bounded. The
 * unbounded one — `waitForDocument`'s reactivation, reached only when NVDA cannot name the document — is
 * exactly where a real website hung for 234 seconds inside a 280-second budget. That is this repo's own
 * recurring shape: a remedy applied at one call site when the behaviour reaches several, so the remedy now
 * lives in the only place either caller can use.
 *
 */
/**
 * @param {number} deadline
 * @returns {Promise<{ok: boolean, via: string, error: string, fastReason: string}>}
 */
async function activateBrowserWithinDeadline(deadline: number): Promise<{ ok: boolean; via: string; error: string; fastReason: string; }> {
  await ensureGuidepup();
  // `activateVerified` holds the sequence and reads the foreground back after EVERY route that claims success:
  // `Page.bringToFront` resolved on build 26200 while the launcher's console kept the foreground (a11ign#5697).
  const preferTitle = await requestedPageTitle();
  return activateVerified({
    bringToFront: bringPageToFront,
    focusWindow: (timeoutMs) => focusExistingBrowserWindow({ timeoutMs: Math.min(FAST_FOCUS_MS, timeoutMs), preferTitle }),
    // guidepup matches `windowTitle` as a REGEX over MainWindowTitle, and an `--app` window is titled with
    // the page title — so this rarely matches for either browser. It is kept because it can LAUNCH a
    // browser that is missing, which the fast path deliberately cannot.
    launchBrowser: async (timeoutMs) => {
      browserMayBeStray = true;
      await withTimeout(
        windowsActivate(runningApp().image, runningApp().windowTitle),
        Math.min(ACTIVATE_ATTEMPT_MS, timeoutMs),
        "windowsActivate",
      );
    },
    now: Date.now,
  }, deadline);
}

/**
 * Put the browser in the foreground, cheaply, and never for longer than we are given.
 *
 * Two paths, fast one first. `focusExistingBrowserWindow` enumerates windows and calls
 * `SetForegroundWindow` — no process enumeration, so a page with fifty Edge renderers costs the same as an
 * empty one. guidepup's `windowsActivate` remains the fallback because it can LAUNCH Edge, which our path
 * deliberately cannot; see `window-focus.ts` for why that launching is exactly what made it slow.
 */
/** @param {number} maxWaitMs @param {Diag} diag */
export async function focusBrowserWindow(maxWaitMs: number, diag: Diag) {
  const deadline = Date.now() + maxWaitMs;
  const startedAt = Date.now();
  let last = { ok: false, via: "none", error: "never attempted", fastReason: "" };
  while (Date.now() < deadline) {
    last = await activateBrowserWithinDeadline(deadline);
    if (last.ok) {
      // Activating a window makes NVDA announce the new foreground, so "speech has gone quiet" IS the
      // condition that the transition finished -- and it is the screen reader's own view of it, which is
      // the only view that matters for a screen-reader capture.
      await waitForSpeechQuiet("windowSettle");
      diag.mark("windowsActivate", { ok: true, via: last.via, waitedMs: Date.now() - startedAt });
      return;
    }
    await sleep(WINDOW_POLL_MS);
  }
  // Both reasons on the failure, so "we never found a window" and "Windows would not give us the foreground"
  // stay distinguishable in the evidence — they have different repairs.
  diag.mark("windowsActivate", {
    ok: false, via: last.via, error: last.error, fastReason: last.fastReason,
    waitedMs: Date.now() - startedAt,
  });
}

// Ask NVDA what document it is in, and re-focus until it names one.
//
// This is the gate that makes a capture self-verifying. `windowsActivate` succeeding only
// means an Edge process owns a window; it does not mean the page is rendered, and reading
// too early yields "blank" lines that look exactly like a page with no content. Rather
// than lengthen a guess, ask the screen reader what it can actually see.
//
// Deliberately does NOT throw when the title never arrives: not every page has a title,
// and the caller (and the dataset capture step) verify content independently. Recording
// documentReady:false makes the cause visible instead of leaving a mystery blank capture.
/**
 * Force NVDA to rebuild its browse-mode buffer for the document actually loaded.
 *
 * Only after navigating an ALREADY-OPEN window, because that is the only case where a live buffer for a
 * different page can exist. This ELIMINATES the stale-buffer state rather than detecting it, which matters
 * because detecting it is what failed: `waitForDocument` gates on NVDA's reported TITLE, and the title comes
 * from the focus object and updates the moment Edge navigates. A correct title is not evidence of a correct
 * buffer — and the gate does not even compare that title to the page requested, so any non-blank title
 * passes.
 *
 * That gate was written for the LAUNCH path, where a fresh Edge process means there is no previous buffer to
 * be stale, so the title arriving IS the document arriving. Browser reuse was added later and turned on by
 * default, introducing a state the gate structurally cannot distinguish. Same shape as the three defects
 * CLAUDE.md records: a remedy correct at one call site, never revisited when the behaviour reached another.
 *
 * `NVDA+F5` is NVDA's own "refresh browse mode document". `perform` rather than `press`, unlike the Escape
 * remedy, because this command needs the NVDA modifier and only `perform` can send it. A failure is recorded
 * rather than thrown: a refresh that did not happen must not fail a capture that may be perfectly fine.
 *
 * In focus mode NVDA has no script for the key, so the browser gets F5 too. NVDA's mode is deliberately NOT changed
 * first (A11-903): guidepup's is not either, and leaving focus mode here made our read of 18181 start differently
 * from guidepup's. The read-through that follows checks the mode.
 *
 * F5 at the browser RELOADS the page (A11-943), so the key goes through `pressRefreshKey`: never outside a browse- or
 * focus-mode document, and a document it replaced anyway is waited for, and reported to the caller.
 *
 * `again` (A11-997) is the second ask, made before the first sweep where NVDA can take the key: it hears more than the first
 * phrase of the answer, counts only what is said after the key, and its marks say where it was made.
 */
/** @param {Diag} diag */
export async function refreshBrowseBuffer(diag: Diag, again?: { where: string }): Promise<{ documentReplaced: boolean | null }> {
  // Always mark, even when there is nothing to do. A silent skip and a silent success are the same
  // absence in the evidence, and that is how this remedy sat here as dead code: the mark was inside the
  // guard, so "the flag was false" was indistinguishable from "the refresh never ran at all".
  if (!navigatedExistingWindow) {
    diag.mark("browseBufferFresh", { reason: "a new window was launched, so NVDA built its buffer here" });
    return { documentReplaced: false };
  }
  await ensureGuidepup();
  try {
    const { readingMode } = nvda;
    const { pressed, why, documentReplaced, answer } = await pressRefreshKey({
      holdsKeyboard: pageHoldsKeyboard,
      bringToFront: bringPageToFront,
      readingMode: readingMode && (() => withTimeout(readingMode.current(), refreshBoundMs(), "readingMode")),
      documentOrigin,
      press: (): Promise<{ ready: boolean | null; refreshed: boolean }> => (again ? pressAndHearAnswer(diag) : pressAndAwaitBuffer(diag)),
    });
    // Its own name when no key went: readers count a `browseBufferRefreshed` mark as a refresh.
    diag.mark(pressed ? "browseBufferRefreshed" : "browseBufferRefreshSkipped", {
      reason: "navigated an already-open window", pressed, why, documentReplaced, ...again,
      ready: answer?.ready ?? null, refreshed: answer?.refreshed ?? false,
    });
    if (documentReplaced) await waitForPageToSettle(diag);
    return { documentReplaced };
  } catch (error) {
    diag.mark("browseBufferRefreshFailed", { error: errMsg(error), ...again });
    return { documentReplaced: null };
  }
}

/** A11-973: our NVDA gets into the page's document, or the capture fails naming what its focus is on. */
export async function markDocumentFocus(diag: Diag): Promise<void> {
  await ensureDocumentFocus(nvda, diag, bringPageToFront, () => lookAtPageAndDesktop({
    askPage: pageVisibility,
    readWindows: snapshotWindows,
    readProcesses: () => readBrowserProcesses({ image: runningApp().image, profileDir: browserProfileDir(runningApp()) }),
  }));
}

/**
 * A11-969: before the read-through, wait for the page's buffer to be quiet, and record how the wait ended. Only our NVDA can
 * say; for guidepup nothing is asked and nothing is marked. A fault of the session fails the capture.
 *
 * `modalOpened`: a modal that was not open as the wait began is open as it ends. The first anchor's Escape would close it
 * before anything read it, so that anchor is told.
 */
export async function markBufferQuiet(diag: Diag): Promise<{ modalOpened: boolean }> {
  if (!nvda.quietBuffer) return { modalOpened: false };
  const before = await readOpenDialog();
  const wait = await nvda.quietBuffer();
  const modalOpened = before?.open === false && (await readOpenDialog())?.open === true;
  diag.mark("bufferQuiet", { ...wait, modalOpened });
  return { modalOpened };
}

/** NVDA+F5, then wait for the buffer it asks for. */
async function pressAndAwaitBuffer(diag: Diag) {
  await withTimeout(
    nvda.perform(nvda.keyboardCommands.refreshBrowseDocument), refreshBoundMs(), "refreshBrowseDocument");
  // Wait for NVDA to finish REBUILDING, not merely for speech to pause. `_loadBufferDone` announces
  // "Refreshed" and then reports the document, and on a large DOM that arrives long after any quiet window
  // would have expired — the old 5 s settle returned while the buffer was still filling, which is precisely
  // how a capture came to read a document NVDA had not finished loading.
  const rebuilt = await waitForBufferReady(diag);
  // The rebuild's announcement must land HERE rather than in the read-through, where `sweepStepFromSpeech`
  // would read new speech as proof of movement.
  await waitForSpeechQuiet("browseRefreshSettle");
  return rebuilt;
}

/**
 * NVDA+F5, hearing what it says in answer (A11-997). guidepup logs only what is said during one of its actions, so while an
 * announced load goes on it is listened to; our NVDA's log fills by itself. A listen that fails leaves the key pressed and
 * unconfirmed, so the document is still told apart. `ready` is `null` when nothing shows a rebuild.
 */
async function pressAndHearAnswer(diag: Diag): Promise<{ ready: true | null; refreshed: boolean }> {
  // guidepup stops speech, then waits for the first phrase, then for quiet: more than one key's own bound.
  const boundMs = backend === "own" ? refreshBoundMs() : LOAD_LISTEN_MS + NAV_TIMEOUT_MS;
  const hear = (command: object, ms: number) =>
    withTimeout(nvda.perform(command, hearingFor(ms)), boundMs, "refreshBrowseDocument");
  const listen = () => (backend === "own" ? sleep(BUFFER_POLL_MS)
    // A command with no key of its own: what is said while it waits is logged.
    : hear({ keyCode: [] }, LOAD_LISTEN_MS).catch((error: unknown) => diag.mark("browseRefreshListenFailed", { error: errMsg(error) })));
  const mode = await askByRefresh({
    refresh: () => hear(nvda.keyboardCommands.refreshBrowseDocument, REFRESH_ANSWER_MS),
    listen,
    spokenLog: async () => ((await withTimeout(nvda.spokenPhraseLog(), QUERY_TIMEOUT_MS, "bufferLog")) || []).map(String),
    now: () => Date.now(),
  });
  await waitForSpeechQuiet("browseRefreshSettle");
  const refreshed = mode === "browse";
  return { ready: refreshed || null, refreshed };
}

/**
 * guidepup answers a refresh at its first phrase. Our NVDA answers when the buffer has loaded, within the page budget
 * (A11-814), so the caller's bound holds that budget and the key's own.
 */
function refreshBoundMs() {
  return backend === "own" ? BUFFER_READY_BUDGET_MS + NAV_TIMEOUT_MS : NAV_TIMEOUT_MS;
}

/**
 * Is NVDA still loading the document into its virtual buffer?
 *
 * Waits for its progress message to STOP, which is the only signal available from outside: `isReady` is
 * internal to NVDA and there is no command that reports it. Returns what it observed rather than a boolean, so
 * "it was never loading" and "it loaded and we saw it finish" stay distinguishable from "we gave up waiting".
 */
/** @param {Diag} diag @param {number} [budgetMs] */
async function waitForBufferReady(diag: Diag, budgetMs: number = BUFFER_READY_BUDGET_MS) {
  await ensureGuidepup();
  const startedAt = Date.now();
  const deadline = startedAt + budgetMs;
  let sawLoading = false;
  while (Date.now() < deadline) {
    const log = (await withTimeout(nvda.spokenPhraseLog(), QUERY_TIMEOUT_MS, "bufferLog").catch(() => [])) || [];
    const recent = log.slice(-6).join(" | ");
    if (NVDA_LOADING_RE.test(recent)) {
      sawLoading = true;
      await sleep(BUFFER_POLL_MS);
      continue;
    }
    // "Refreshed" is `_loadBufferDone`'s completion message on a rebuild, so seeing it is positive proof the
    // buffer finished rather than an absence of evidence.
    const refreshed = NVDA_REFRESHED_RE.test(recent);
    diag.mark("bufferReady", { sawLoading, refreshed, waitedMs: Date.now() - startedAt });
    return { ready: true, sawLoading, refreshed };
  }
  // Still announcing progress when the budget ran out. Reported, never silently treated as an empty page —
  // "the document never finished loading" and "the page has nothing to say" are different findings.
  diag.mark("bufferReady", { sawLoading, refreshed: false, timedOut: true, waitedMs: Date.now() - startedAt });
  return { ready: false, sawLoading, refreshed: false };
}

/** Between two reads of the tree. A poll INTERVAL, not a guess at how long rendering takes. */
const SETTLE_POLL_MS = 400;

/** The ceiling. A page still changing after this is captured as it stands, and the mark says so. */
const SETTLE_BUDGET_MS = 6000;

/**
 * Wait until the page STOPS CHANGING, not until it looks finished.
 *
 * The URL guard proves the browser is showing the right address. It says nothing about whether that
 * document has rendered, and for a client-rendered page the address is correct immediately while the DOM
 * is still a shell. Every other wait in this file is speech-based, and speech settles just as happily on
 * a shell as on a page — measured 2026-08-26 on the Met Office warnings page, captured as `"blank"`, 27
 * announcements of navigation and a census of `heading=0`, while its published HTML carries FORTY
 * headings. That produced two WCAG findings against a page that has none of those faults.
 *
 * SETTLED, never "has content". Waiting for a heading would hang for the whole budget on a page that
 * genuinely has none — which is exactly what `1.3.1:no-headings` exists to catch — and this repo's rule
 * is that a check must never reject evidence whose absence is the finding. Two consecutive identical
 * reads of the tree mean the DOM has stopped moving, whatever it contains.
 *
 * It costs nothing where nothing was wrong: a server-rendered page is already settled, so the first two
 * reads agree and this returns after one interval.
 */
/** @param {Diag} diag */
export async function waitForPageToSettle(diag: Diag) {
  const startedAt = Date.now();
  let previous = null;
  let reads = 0;
  while (Date.now() - startedAt < SETTLE_BUDGET_MS) {
    const census = await structuralCensus();
    reads += 1;
    // A FAILED CENSUS IS NOT A READING, and it used to be treated as one. `structuralCensus` answers
    // `{ error }` when CDP does not reply -- truthy, so the guard below let it through, and reading four
    // absent fields off it produced the string `"undefined/undefined/undefined/undefined"`. Two failures
    // in a row therefore compared EQUAL and this returned "settled" having learnt nothing.
    //
    // The cost is exactly what this function exists to prevent: it is the only non-speech wait in the
    // file, added because speech settles just as happily on a shell as on a page -- the Met Office
    // warnings page captured as `"blank"` with a census of heading=0 against forty in its HTML, and two
    // WCAG findings against a page that has neither. A census that cannot answer skipping the wait puts
    // that back. Found by typechecking this file, not by a failing capture: the outcome of the bug is
    // "we stopped waiting", which looks like success.
    const shape = censusShape(census);
    if (shape !== null && shape === previous) {
      // MARKED whether or not it had to wait, so "settled immediately" and "never ran" can never be the
      // same silence — the `refreshBrowseBuffer` rule, which sat inert while green results vouched for it.
      diag.mark("pageSettled", { reads, waitedMs: Date.now() - startedAt, shape });
      return;
    }
    previous = shape;
    await sleep(SETTLE_POLL_MS);
  }
  // Still moving. Captured as it stands rather than failed: a page that never settles is a real thing
  // (a ticker, a live feed), and refusing it would reject evidence rather than describe it.
  // `settled: false` covers two different things and now says which. A page still moving is a real thing
  // (a ticker, a live feed) and is captured as it stands; a census that never answered means nobody
  // asked, and reading the second as the first is how "we could not tell" becomes "it kept changing".
  diag.mark("pageSettled", { reads, waitedMs: Date.now() - startedAt, settled: false, sawCensus: previous !== null });
}

/** @param {string} url @param {Diag} diag */
export async function assertLandedOnRequestedPage(url: string, diag: Diag) {
  const verdict = await landedVerdict(url, { read: currentPageUrl });
  // Marked whether or not it had to wait, so "matched immediately" and "matched after 4 s" are
  // distinguishable — and so a future reader can tell this ran at all. A remedy with no mark can be inert
  // while green results vouch for it, which is exactly what `refreshBrowseBuffer` did.
  diag.mark("landedOnRequested", { ...verdict, requested: url });
  if (verdict.ok) return;
  // Silence from CDP for the whole budget is not a claim that the page is wrong. Saying it was would be
  // the same conflation FAULT.WRONG_PAGE was split out to remove.
  if (!verdict.actual) return;
  throw captureFault(
    FAULT.WRONG_PAGE,
    `the browser is showing ${JSON.stringify(verdict.actual)}, not the page requested `
      + `(${JSON.stringify(url)}), after waiting ${LANDED_BUDGET_MS} ms for it to navigate`,
  );
}

/**
 * THE URL IS RIGHT AND THE PAGE BEHIND IT IS MISSING -- determinism-plan D6.
 *
 * `assertLandedOnRequestedPage` proves the browser is showing the address we asked for. It cannot see an
 * unserved page, because the address of an error page IS the address requested. That gap has cost this
 * project four captures-that-looked-valid, all of them a page server nobody leased.
 *
 * IT IS DELIBERATELY NOT A DISCIPLINE. The plan's own words: the guarded path is always the ceremonial
 * one, so a five-line diagnostic skips the lease -- and a diagnostic is exactly when you are moving fast
 * and least inclined to doubt the answer. Put here, every ad-hoc script gets the property for free, which
 * is the only way it survives a hurry. The evidence for that framing is that the person who had just
 * fixed it in one script reproduced it in the next two.
 *
 * THREE OUTCOMES, KEPT DISTINCT, because collapsing two of them is how this repo's faults hide:
 *   a status outside 2xx   the server answered and did not serve this page -- REFUSED
 *   status 0               there was no HTTP response at all (connection refused) -- REFUSED
 *   null                   we could not ask -- MARKED, never refused. "Unchecked" is not "clean", and it
 *                          is not "broken" either.
 *
 * @param {string} url @param {Diag} diag
 */
export async function assertPageWasServed(url: string, diag: Diag) {
  // Only HTTP(S) has a status to read. A `file://` capture would report 0 and be refused for having done
  // nothing wrong -- a guard that fires on correct usage is one that gets switched off.
  if (!/^https?:$/i.test(safeProtocol(url))) return;
  const { outcome, waitedMs, polls } = await settledNavigation();
  // Marked whether or not it refused, so "checked, 200" and "never ran" can never be the same silence.
  // `refreshBrowseBuffer` was inert through three green `capture:check` runs for want of exactly this.
  diag.mark("pageServed", { requested: url, waitedMs, polls,
    ...(outcome ?? { status: null, unavailable: "no navigation entry -- nothing was loaded here" }) });
  const refusal = pageServedRefusal(url, outcome);
  if (refusal) throw captureFault(FAULT.PAGE_UNREACHABLE, refusal);
}

/** Between reads of the navigation entry. A poll INTERVAL, not a guess at how long a server takes. */
const SERVED_POLL_MS = 150;

/**
 * The ceiling on waiting for a response to exist.
 *
 * It must exceed the slowest HONEST answer, because expiring early turns "still loading" into "nothing is
 * serving" -- and this guard's whole job is to distinguish those. Expiry is therefore NOT a refusal: the
 * mark says `settled: false` and the capture proceeds to the checks that can judge a document.
 */
const SERVED_BUDGET_MS = 20_000;

/**
 * WAIT FOR A RESPONSE TO EXIST BEFORE JUDGING IT.
 *
 * The first version of this read the navigation entry ONCE, immediately after the URL guard. Measured on
 * `nls.uk/join/` from a fleet worker: `landedOnRequested` matched at 898 ms because CDP reports the target's
 * PENDING url, and 397 ms later `location.href` was still `about:blank` -- so the entry read was the initial
 * blank document's, whose `responseStatus` is 0. A page that was serving perfectly was refused as unserved.
 *
 * WORSE, AND THE REASON THIS IS WRITTEN OUT: the dead-port test that "proved" the guard reported
 * `about:blank` too. It refused for the wrong reason and the green result was read as confirmation -- the
 * `refreshBrowseBuffer` defect exactly, committed inside the fix for it. A remedy must be confirmed by its
 * diagnostic MARK, not by the outcome it was expected to produce.
 *
 * So this polls for the CONDITION -- a navigation entry with `responseEnd > 0`, meaning a response
 * completed -- rather than reading at a moment that happens to be convenient. `about:blank` is never
 * judged: it is the browser's starting document, not an answer about the site.
 */
async function settledNavigation() {
  const startedAt = Date.now();
  let polls = 0;
  let outcome = null;
  while (Date.now() - startedAt < SERVED_BUDGET_MS) {
    polls += 1;
    outcome = await navigationOutcome();
    if (navigationHasAnswered(outcome)) {
      return { outcome: { ...outcome, settled: true }, waitedMs: Date.now() - startedAt, polls };
    }
    await sleep(SERVED_POLL_MS);
  }
  // NOT a refusal. `pageServedRefusal` needs a status to refuse on, and a pending navigation has none --
  // reporting one here would be the early-deadline inversion this whole function exists to remove.
  return {
    outcome: { ...(outcome ?? {}), status: null, settled: false,
      unavailable: `no response completed within ${SERVED_BUDGET_MS} ms` },
    waitedMs: Date.now() - startedAt, polls,
  };
}

/**
 * A navigation entry that describes a real document and a completed response, so it can be judged.
 *
 * MEASURED on the fleet 2026-08-28, both sides, because the first version of this guard was built on a
 * guess about what an error page reports and the guess was wrong:
 *
 *   served     url "https://www.nls.uk/join/"      status 200  responseEnd  405.4  polls 2
 *   dead port  url "chrome-error://chromewebdata/" status   0  responseEnd 2240.9  polls 9
 *
 * So `chrome-error://` IS an answer and must NOT be excluded here — it is the browser telling us it
 * committed a document without a response, which is exactly the finding. Only `about:` is excluded, and
 * only because it is the starting document the browser holds BEFORE navigating. Adding `chrome-error` to
 * that list would restore the original defect while looking like tidying.
 *
 * @param {{url?: string|null, responseEnd?: number} | null} outcome
 */
function navigationHasAnswered(outcome: { url?: string | null; responseEnd?: number; } | null) {
  if (!outcome || typeof outcome !== "object") return false;
  if (typeof outcome.url === "string" && outcome.url.startsWith("about:")) return false;
  return typeof outcome.responseEnd === "number" && outcome.responseEnd > 0;
}

/** A malformed URL is a different fault, reported by the caller; here it simply means "not HTTP". */
function safeProtocol(url: string) {
  try {
    return new URL(url).protocol;
  } catch (error) {
    void error;
    return "";
  }
}

/** `{ pageTitle }` when the spoken title ends in a browser's name, else nothing: absent says "not the window's title". */
const pageTitleField = (spoken: string) => {
  const pageTitle = pageTitleFromWindowTitle(spoken);
  return pageTitle === null ? {} : { pageTitle };
};

/**
 * The page is named: record the spoken title with the page's own title beside it, then the tabs open at that moment.
 * The census is a diagnostic and never throws (`readPageTargets`), so it cannot fail or hold a capture past its bound.
 */
export async function recordDocumentReady(
  title: string, attempt: number, diag: Diag, readTargets: typeof readPageTargets = readPageTargets,
) {
  diag.mark("documentReady", { ok: true, title, attempt, ...pageTitleField(title) });
  diag.mark("pageTargets", { ...(await readTargets()) });
}

/** @param {Diag} diag */
export async function waitForDocument(diag: Diag) {
  // ONE budget for all the buffer waiting this document gets, not one per attempt. Three attempts at 90 s is
  // 270 s inside a 280 s capture, so the retry loop could exhaust the whole capture before reading a word —
  // the same defect as a deadline that bounds a loop rather than the work, committed while fixing it.
  const bufferDeadline = Date.now() + BUFFER_READY_BUDGET_MS;
  for (let attempt = 1; attempt <= READY_ATTEMPTS; attempt++) {
    const title = await reportedTitle(diag);
    if (title && isBrowserErrorTitle(title)) {
      // THE BROWSER'S OWN ERROR PAGE IS NOT THE PAGE. It has a title, headings and text, so every check
      // below passes and the capture is recorded as evidence about the site — measured 2026-08-25, when
      // three fixture captures came back whose first transcript line was
      // `"heading, level 1, Hmmm... can't reach this page"` from a run reporting "2/3 captured".
      //
      // Two separate causes produced it in one afternoon (no page server; a `localhost` URL a remote
      // worker cannot reach), which is the argument for catching it HERE rather than in either fix: the
      // ways to fail to reach a page are open-ended, and what they have in common is the page you get
      // instead.
      //
      // Thrown rather than marked, so the run records a failure and retries, exactly as it does for a
      // page that never loads. A capture of chrome://error is worse than no capture: it looks like data.
      diag.mark("documentReady", { ok: false, title, attempt, browserError: true });
      throw captureFault(FAULT.PAGE_UNREACHABLE,
        `the browser served an error page, not the site: ${JSON.stringify(title)}`
        + " — the URL was not reachable from this worker");
    }
    if (title && title.toLowerCase() !== "blank") {
      // A title is not yet THE PAGE'S title: another window's passes everything above (A11-589).
      if (await retakeFromForeignWindow(title, attempt, diag)) continue;
      await recordDocumentReady(title, attempt, diag);
      return title;
    }
    diag.mark("documentReady", { ok: false, title, attempt });
    // FIRST ask whether NVDA is simply still building its buffer. On a large DOM it is, for as long as it
    // takes, and it says "Loading document..." while it works — so a blank title here means we asked too
    // early, not that the browser lost focus. Reactivating Edge in that window is useless work that also
    // steals the foreground from a screen reader mid-read.
    const buffer = await waitForBufferReady(diag, Math.max(0, bufferDeadline - Date.now()));
    if (buffer.sawLoading && Date.now() < bufferDeadline) continue;

    // Only now is the browser a plausible culprit. Bounded, via the shared helper: this call used to be a bare
    // `windowsActivate`, and it is the one that hung a real capture for 234 s, because guidepup spawns
    // `cscript` with no timeout and its WMI `Win32_Process LIKE '%msedge.exe%'` scan crawls once a heavy page
    // has Edge running dozens of renderers.
    const reactivated = await activateBrowserWithinDeadline(Date.now() + REACTIVATE_BUDGET_MS);
    if (!reactivated.ok) {
      diag.mark("reactivate", { ok: false, error: reactivated.error, via: reactivated.via, attempt });
    }
    // Same condition as the other windowsActivate site: wait for NVDA to finish announcing the
    // foreground change rather than sleeping a guess before trying again.
    await waitForSpeechQuiet("reactivateSettle");
    await anchorToRecover(diag, "documentWait");
  }
}

/**
 * The page's own title, from the document over CDP. `null` when the read cannot be trusted as this page
 * (`focusTargetIsSuspect`, the same test the title verdict uses), so a caller never compares against a guess.
 */
export async function requestedPageTitle() {
  const dom = await documentTitle();
  if (typeof dom.title !== "string" || focusTargetIsSuspect(dom)) return null;
  return dom.title;
}

/** What the foreign-window check reads and does, so its decisions can be driven without Windows or NVDA. */
export type ForegroundIo = {
  documentTitle: typeof documentTitle;
  spokenTitle: (diag: Diag) => Promise<string>;
  probeWindow: (diag: Diag) => ReturnType<typeof probeWindowOwner>;
  /** The running browser's visible windows, or `null` when they cannot be read. */
  browserWindows: (diag: Diag) => ReturnType<typeof listBrowserWindows>;
  /** Minimise, never close: it is not our window. */
  minimise: (handle: string) => Promise<boolean>;
  /** Give the page's window the foreground again and put NVDA back at the top of the document. */
  returnToPage: (diag: Diag) => Promise<void>;
  /** A cold NVDA, answering and speaking (A11-801: the one a kept, stale NVDA is replaced with). */
  restartScreenReader: (diag: Diag) => Promise<void>;
};

const LIVE_FOREGROUND_IO: ForegroundIo = {
  documentTitle,
  spokenTitle: (diag) => reportedTitle(diag),
  probeWindow: (diag) => probeWindowOwner((reason) => diag.mark("foregroundProbe", { error: reason })),
  browserWindows: (diag) => listBrowserWindows(runningApp().image.replace(/\.exe$/, ""),
    (reason) => diag.mark("browserWindows", { error: reason })),
  minimise: (handle) => dismissForegroundBlocker(handle),
  returnToPage: async (diag) => {
    const reactivated = await activateBrowserWithinDeadline(Date.now() + REACTIVATE_BUDGET_MS);
    if (!reactivated.ok) diag.mark("reactivate", { ok: false, error: reactivated.error, via: reactivated.via });
    await waitForSpeechQuiet("reactivateSettle");
    await anchorToRecover(diag, "returnToPage");
  },
  restartScreenReader: async (diag) => {
    if (!await startScreenReader(diag, { reuse: false })) {
      diag.mark("staleScreenReaderKept", { reason: "the stop did not take: the running NVDA was adopted" });
    }
    await ensureSpeechChannel(diag);
    await resetSpeechLogs(diag);
  },
};

async function foreignWindowNow(spokenTitle: string, diag: Diag, io: ForegroundIo) {
  const document = await io.documentTitle();
  if (!spokenTitleDisagrees(spokenTitle, document)) return { document, foreign: null, foreground: null };
  const foreground: ForegroundAnswer = await io.probeWindow(diag);
  const foreign = foreignForeground({ spokenTitle, document, foreground });
  // A title that moved while we asked (a countdown, an unread count) cannot be compared with anything: the page's
  // own window would look foreign for carrying a later one.
  if (foreign && (await io.documentTitle()).title !== document.title) {
    diag.mark("foreignWindowTitleMoved", { before: document.title });
    return { document, foreign: null, foreground };
  }
  return { document, foreign, foreground };
}

function foreignWindowFault(foreign: ForeignWindow, documentName: string | null) {
  return captureFault(FAULT.FOREIGN_WINDOW,
    `another window holds the foreground: ${JSON.stringify(foreign.title)} (${foreign.owner}), not the page `
    + `${JSON.stringify(documentName)} — what the screen reader read is not evidence about the page`);
}

/**
 * A11-910: on arrival, a window of the browser's own that is not the page's (`browserWindowAtStart`) refuses the
 * capture at once. Minimising it would leave Edge asking its question on this box, so the fault says `atStart` and
 * the worker does not retake it: the caller gives the page to another box. A list that cannot be read refuses nothing.
 */
async function refuseBrowserWindowAtStart(
  { spokenTitle, document, foreground }: {
    spokenTitle: string; document: Awaited<ReturnType<typeof documentTitle>>; foreground: ForegroundAnswer;
  }, diag: Diag, io: ForegroundIo) {
  const windows = await io.browserWindows(diag);
  if (!windows) return;
  const found = browserWindowAtStart({ spokenTitle, document, foreground, windows });
  // The same guard as `foreignWindowNow`: the page's own window carries a later title than the one compared.
  if (!found || (await io.documentTitle()).title !== document.title) return;
  diag.mark("browserWindowAtStart", { title: found.title, owner: found.owner, spokenTitle });
  throw Object.assign(foreignWindowFault(found, document.title), { atStart: true });
}

/**
 * On arrival: is the title NVDA reported another window's? If so, minimise it, take the foreground back and say
 * "ask again". `false` means the title may be used.
 *
 * A window of the browser's own is refused at once (`refuseBrowserWindowAtStart`); what follows is for any other.
 * The last attempt refuses the capture, except for a shell window: `failIfCaptureIsOnWrongWindow` cold-starts the
 * screen reader for those (#5699), which is a recovery a refusal here would take away.
 */
export async function retakeFromForeignWindow(spokenTitle: string, attempt: number, diag: Diag, io: ForegroundIo = LIVE_FOREGROUND_IO) {
  const { document, foreign, foreground } = await foreignWindowNow(spokenTitle, diag, io);
  if (foreground) await refuseBrowserWindowAtStart({ spokenTitle, document, foreground }, diag, io);
  // A11-801: no other window in front, yet NVDA names the taskbar: the kept NVDA is stale, not the foreground.
  if (!foreign) {
    return replaceStaleScreenReader({
      spokenTitle, document, foreground, attempt, lastAttempt: READY_ATTEMPTS,
      titleMoved: async () => (await io.documentTitle().catch(() => ({ title: null }))).title !== document.title,
    }, diag, io);
  }
  diag.mark("foreignWindow", { title: foreign.title, owner: foreign.owner, attempt });
  if (attempt >= READY_ATTEMPTS) {
    if (isShellWindowTitle(spokenTitle)) return false;
    throw foreignWindowFault(foreign, document.title);
  }
  await io.minimise(foreign.handle);
  await io.returnToPage(diag);
  return true;
}

/**
 * After the evidence: did another window take over part way through? Some unknown part of what was read then came
 * from it, so the capture is refused (retryably, A11-692: the window is minimised and the browser brought forward first). Marked either way.
 */
export async function refuseForeignWindow(diag: Diag, io: ForegroundIo = LIVE_FOREGROUND_IO) {
  const spokenTitle = await io.spokenTitle(diag);
  const { document, foreign } = await foreignWindowNow(spokenTitle, diag, io);
  diag.mark("foreignWindowCheck", { spokenTitle, documentTitle: document.title, foreign });
  if (!foreign) return;
  // A11-692: the evidence is contaminated, so the capture is refused, and refused as RETRYABLE: the window is put away
  // and the browser brought back first, so the retake the worker runs once starts on the page. Best-effort: a failed
  // minimise must not hide the fault it was meant to help recover from.
  try {
    await io.minimise(foreign.handle);
    await io.returnToPage(diag);
  } catch (error) {
    diag.mark("foreignWindowRecovery", { error: error instanceof Error ? error.message : String(error) });
  }
  throw foreignWindowFault(foreign, document.title);
}

// Polling here is not a shortcut, it is the only option: guidepup's NVDA client is purely
// request/response (start, next, act, lastSpokenPhrase, spokenPhraseLog -- no emitter, no
// async iterator), so there is no "NVDA is ready" event to await. Asking costs one round
// trip and normally answers on the first attempt.
/** @param {Diag} diag */
export async function reportedTitle(diag: Diag) {
  await ensureGuidepup();
  try {
    await withTimeout(nvda.perform(nvda.keyboardCommands.reportTitle), NAV_TIMEOUT_MS, "reportTitle");
    await waitForSpeechQuiet("anchorSettle");
    return ((await withTimeout(nvda.lastSpokenPhrase(), QUERY_TIMEOUT_MS, "reportTitle")) || "").trim();
  } catch (e) {
    diag.mark("reportTitle", { error: errMsg(e) });
    return "";
  }
}

// Is NVDA already running from a previous capture, and how many has it served? Only
// meaningful when the caller asks to reuse it (the HTTP worker does; the one-shot CLI does
// not). Module-level because the screen reader is a single machine-wide resource -- there
// is exactly one of it, so exactly one place tracks it.
let screenReader = { running: false, captures: 0 };

// Start NVDA, or reuse the running instance. This is the one unrecoverable failure: with no
// screen reader there is nothing to capture, so propagate it instead of recording and
// continuing.
//
// Starting NVDA costs ~10s, and doing it per capture was 16 minutes of a 98-minute dataset
// run. Reuse skips it -- but recycles after MAX_CAPTURES_PER_NVDA so drift in a
// long-running screen reader cannot accumulate silently across a whole run.
// Returns true when NVDA was actually started, so the caller can skip the settle it only
// needs on a cold start.
/**
 * Did the last start or spoken probe find NVDA answering? This is `/health.screenReader`.
 *
 * NOT whether NVDA's Remote port is open. Since guidepup 0.41.1 this process hosts that relay itself, so the port
 * stays open with NVDA dead. Only speech shows that it is alive, and `ensureSpeechChannel` asks for it before
 * every capture, which is why a kept NVDA is reused here without a check of its own.
 */
let screenReaderAnswered = false;

/** `backend` and `timeStart` absent mean as already set, which is what a restart in the middle of a capture wants. */
export async function startScreenReader(diag: Diag, { reuse, backend: wanted, timeStart }: { reuse?: boolean; backend?: ScreenReaderBackend; timeStart?: boolean; }) {
  if (timeStart !== undefined) timeNvdaStart(timeStart);
  if (wanted) await selectScreenReader(wanted, diag); // without one, the backend already selected: a restart mid-capture
  if (reuse && screenReader.running && screenReader.captures < MAX_CAPTURES_PER_NVDA) {
    screenReader.captures += 1;
    diag.mark("nvdaStart", { ok: true, reused: true, captures: screenReader.captures });
    return false;
  }
  if (screenReader.running) {
    diag.mark("nvdaRecycle", { after: screenReader.captures });
    await stopScreenReader(diag);
  }
  try {
    await startFreshWithRetry(diag);
    screenReader = { running: true, captures: 1 };
    screenReaderAnswered = true;
    return true;
  } catch (e) {
    // **"Already running" on a session that answers is success, not failure.**
    //
    // guidepup throws it when its own client still holds a session, which this module's `screenReader` state can
    // disagree with. (An NVDA started by anything else is quit by guidepup's `start()` itself.) NVDA being up is
    // the wanted end state, and `ensureSpeechChannel` runs next and catches one that is up and mute.
    //
    // Only if the session answers: a quit that fails leaves guidepup "running" with its client gone and its relay
    // closed, and adopting that would hand every later command an immediate rejection.
    //
    // Matched on message text, reluctantly: guidepup attaches no code to this error. A reworded one is a failed
    // capture rather than silent bad evidence, which is the safe direction for this to break in.
    if (/already running/i.test(errMsg(e)) && await sessionAnswers()) {
      screenReader = { running: true, captures: 1 };
      diag.mark("nvdaStart", { ok: true, adopted: true, reason: "already running" });
      return false;
    }
    forgetScreenReader();
    diag.mark("nvdaStart", { ok: false, error: errMsg(e) });
    await markStartStages(diag);
    throw captureFault(FAULT.SCREEN_READER_START_FAILED, "nvda.start failed: " + errMsg(e), { cause: e });
  }
}

/** Can guidepup's session be used at all? Says nothing about speech: `ensureSpeechChannel` asks for that next. */
async function sessionAnswers() {
  try {
    await withTimeout(nvda.spokenPhraseLog(), QUERY_TIMEOUT_MS, "adoptedSession");
    return true;
  } catch {
    return false;
  }
}

// The FIRST capture after a guest boots very often fails with "Timed out waiting for NVDA to be
// running", and every capture after it succeeds. This was the dominant failure mode on this pool
// and it kept being misread as a broken worker: whichever VM had been up longest worked, freshly
// booted ones did not, so the fault appeared to move between guests. Windows is still settling
// after auto-logon -- the same reason `utmctl exec` does nothing for the first minute or two.
//
// One capture that takes longer beats a run that loses its first case per worker,
// so a failed start is retried once before it becomes an error.
const NVDA_START_ATTEMPTS = 2;
/** The longest wait for a failed NVDA's process to go before the second start (A11-1046: once a set 8 s pause). */
const NVDA_GONE_LIMIT_MS = 8_000;

const nvdaProcessSeams = {
  running: () => new Promise<boolean>((resolve, reject) => {
    execFile("tasklist", [...NVDA_LIST_ARGS], { timeout: QUERY_TIMEOUT_MS, windowsHide: true },
      (error, stdout) => (error ? reject(error) : resolve(listsNvda(String(stdout)))));
  }),
  sleep: (ms: number) => sleep(ms),
  now: Date.now,
};

/** A11-1046: is this capture's NVDA start being timed by NVDA's own log? Set per capture by `startScreenReader`. */
let timingStart = false;
/** Set when a timed start was made and its log has not been read yet. */
let startLogUnread = false;

function timeNvdaStart(on: boolean) {
  timingStart = on;
  startLogUnread = false;
}

/** Guidepup's NVDA writes NVDA's default log, `%TEMP%\\nvda.log`; ours is told where. */
const nvdaLogPath = () => (backend === "own" ? join(ownNvdaInstall().stateDir, "start-timing.log") : join(tmpdir(), "nvda.log"));

/** What `nvda.start` is given: what it always was, plus the debug log when the start is being timed. */
async function startOptions(diag: Diag): Promise<Record<string, unknown>> {
  if (timingStart) {
    await rm(nvdaLogPath(), { force: true }).catch((e) => diag.mark("nvdaStartLogKept", { error: errMsg(e) })); // no earlier start's lines
    startLogUnread = true;
  }
  if (backend === "own") return { onSpawned: () => diag.mark("nvdaSpawned"), ...(timingStart ? { logFile: nvdaLogPath() } : {}) };
  return timingStart ? { ...CAPTURE_OPTIONS, settings: { general: { loggingLevel: DEBUG_LEVEL.name } } } : CAPTURE_OPTIONS;
}

/** Read the timed start's stages once NVDA has spoken, or once the start has failed. */
async function markStartStages(diag: Diag) {
  if (!startLogUnread) return;
  startLogUnread = false;
  await markNvdaStartStages(diag.mark, () => readFile(nvdaLogPath(), "utf8"));
}

/** One `nvda.start`, marked as asked: `nvdaStart` marks its end. */
async function askNvdaToStart(diag: Diag) {
  const options = await startOptions(diag);
  diag.mark("nvdaStartAsked");
  await withTimeout(nvda.start(options), NVDA_START_TIMEOUT_MS, "nvda.start");
}

/** @param {Diag} diag */
async function startFreshWithRetry(diag: Diag) {
  let lastError;
  for (let attempt = 1; attempt <= NVDA_START_ATTEMPTS; attempt += 1) {
    try {
      await startFreshScreenReader(diag);
      return;
    } catch (e) {
      lastError = e;
      diag.mark("nvdaStartAttempt", { attempt, error: errMsg(e) });
      if (attempt < NVDA_START_ATTEMPTS) diag.mark("nvdaGoneWait", await untilNvdaGone(nvdaProcessSeams, NVDA_GONE_LIMIT_MS));
    }
  }
  throw lastError;
}

/**
 * The capture mode stays guidepup's default, `"initial"`: an action is recorded from the first phrase it hears.
 * `capture: true` waits out a 1 s debounce on every keystroke and was measured at 58-60 s a capture against 19-20 s;
 * the truncation it prevents is flagged by `structureCrossCheck` instead.
 *
 * `initialTimeout` is how long an action waits for that FIRST phrase (guidepup's default: 1000 ms). 500 ms is the
 * smallest of 250, 300, 400, 500 and 750 that loses no Tab, Enter, arrow or letter phrase 1000 ms would have kept
 * (`docs/guidepup-0-41-1-a11-813.md`).
 *
 * `restoreUserScreenReader: false`: an NVDA installed on the machine is quit and never started again.
 */
const CAPTURE_OPTIONS = { restoreUserScreenReader: false, captureOptions: { initialTimeout: 500 } };

// Start NVDA, clearing guidepup's own leftover session out of the way if it is blocking us.
//
// "NVDA is already running" is a dead end otherwise: every later capture fails with it while the worker
// keeps answering /health. An NVDA left by another process (a killed worker) is quit by guidepup's `start()`.
//
// This is still Guidepup owning the lifecycle (nvda.stop(), never taskkill).
/** @param {Diag} diag */
async function startFreshScreenReader(diag: Diag) {
  await ensureGuidepup();
  try {
    await askNvdaToStart(diag);
    diag.mark("nvdaStart", { ok: true, reused: false });
    return;
  } catch (e) {
    if (!/already running/i.test(errMsg(e))) throw e;
    diag.mark("nvdaLeftover", { error: errMsg(e) });
  }
  await withTimeout(nvda.stop(), NVDA_STOP_TIMEOUT_MS, "nvda.stop")
      .catch((e) => diag.mark("nvdaStopLeftover", { error: errMsg(e) }));
  await askNvdaToStart(diag);
  diag.mark("nvdaStart", { ok: true, reused: false, afterClearingLeftover: true });
}

// Clear NVDA's speech logs so every capture starts from the same state, reused or not.
//
// Two things go wrong without this once NVDA persists across captures, and both look like
// flakiness rather than a bug:
//
//   1. `spokenPhraseLog` is cumulative. Over 90 captures it grows without bound, and every
//      probe that reads it marshals a bigger array across the wire until the 4s query
//      timeout starts firing late in a run.
//   2. `lastSpokenPhrase` still holds the PREVIOUS capture's final phrase. The read-through
//      seeds its no-movement guard from it, so a stale phrase can be mistaken for "the
//      cursor did not move" -- the same class of bug as the phantom elements the NVDA
//      correctness audit already fixed once.
//
// Run unconditionally, not only when reusing: a reused capture should begin in exactly the
// state a cold one does, or the dataset quietly depends on which it got.
/**
 * Does NVDA speak? A different question from "is it running", and the difference is this pipeline's most expensive
 * fault: speech is pushed back over guidepup's relay, so a keystroke into a dead or mute session still succeeds
 * while nothing comes back. One round trip BEFORE committing a capture to it, against ~86 s for a capture that was
 * never going to produce evidence.
 */
/** guidepup's own default for the first phrase, kept for the one command whose silence restarts NVDA. */
const LIVENESS_OPTIONS = { captureOptions: { initialTimeout: 1_000 } };

/** @param {Diag} diag */
async function screenReaderIsSpeaking(diag: Diag) {
  await ensureGuidepup();
  try {
    await withTimeout(nvda.clearSpokenPhraseLog(), QUERY_TIMEOUT_MS, "livenessClear");
    // Reading the current line is the cheapest command that MUST produce speech: no navigation, no
    // side effects on the page, and it works wherever the cursor happens to be.
    // Its own, longer wait for the first phrase: a slow answer read as silence here costs an NVDA restart.
    await withTimeout(nvda.perform(nvda.keyboardCommands.readLine, LIVENESS_OPTIONS), NAV_TIMEOUT_MS, "livenessRead");
    await waitForSpeechQuiet("anchorSettle");
    const heard = ((await withTimeout(nvda.lastSpokenPhrase(), QUERY_TIMEOUT_MS, "livenessHeard")) || "").trim();
    screenReaderAnswered = !!heard;
    diag.mark("speechChannel", { alive: screenReaderAnswered, heard: heard.slice(0, 60) });
  } catch (e) {
    // A throwing probe means the channel is not usable either, which is the same answer.
    screenReaderAnswered = false;
    diag.mark("speechChannel", { alive: false, error: errMsg(e) });
  }
  return screenReaderAnswered;
}

/**
 * Make sure we are about to capture through a channel that can actually carry speech.
 *
 * A restart here is bounded (one) and evidence-triggered, which is what separates it from the idle
 * warm-up loop that put modal dialogs on guest desktops: that one restarted NVDA on a timer with nothing
 * wrong. This restarts it only when the channel has been *measured* dead, during a capture, which
 * capture-core already treats as its own business.
 */
/** @param {Diag} diag */
export async function ensureSpeechChannel(diag: Diag) {
  try {
    await speakOrRestart(diag);
  } finally {
    await markStartStages(diag); // A11-1046: after the first speech, so NVDA has logged the whole of its start
  }
}

async function speakOrRestart(diag: Diag) {
  if (await screenReaderIsSpeaking(diag)) return;

  diag.mark("speechChannelRestart", { reason: "no speech" });
  // Through `startScreenReader`, NOT `stopScreenReader` + `startFreshWithRetry` directly.
  //
  // Those two lines bypassed the "already running" adoption that `startScreenReader`'s catch performs,
  // and guidepup 0.31 throws when `start()` is called on a live NVDA. So whenever a stop did not take,
  // this path threw the BARE message with no fault attached — which meant `worker-recovery.ts` and
  // `capture-decisions.mjs` could not match it, nothing recovered, and every capture afterwards returned
  // `500 {"error":"NVDA is already running","fault":null}` while `/health` still reported `ready: true`
  // with every check green. Measured on this guest: `failures: 35` against `captures: 24`, and
  // `gate:stability` degrading 5/5 -> 3/5 -> 0/5 across three runs on unchanged pages.
  //
  // The adoption fix was written for one call site when the behaviour can reach two, which is the same
  // mistake as applying the browse-mode Escape only to the post-submit re-read. `startScreenReader` with
  // `reuse: false` already stops a live instance first, so this is strictly the same work plus the guard.
  await startScreenReader(diag, { reuse: false });
  // POLL, because what follows is a thrown fault. A fixed 3s wait then ONE probe means a screen reader
  // that needed 3.1s is reported as "running but not speaking" -- a false capture failure that the run
  // classifies transient and pays for with a whole retry. Keep asking until the budget is spent; only
  // then is silence a finding.
  const freshDeadline = Date.now() + NVDA_SPEECH_BUDGET_MS;
  while (Date.now() < freshDeadline) {
    if (await screenReaderIsSpeaking(diag)) return;
    // A probe that is refused outright returns at once: without a pause the loop never lets a timer run.
    await sleep(STATE_POLL_MS);
  }
  throw captureFault(FAULT.SCREEN_READER_MUTE,
    "NVDA is running but not speaking: the speech channel produced nothing before this capture, and " +
    "a fresh screen reader did not fix it. Failing now rather than capturing an empty page.");
}

/** @param {Diag} diag */
export async function resetSpeechLogs(diag: Diag) {
  await ensureGuidepup();
  try {
    await withTimeout(nvda.clearSpokenPhraseLog(), QUERY_TIMEOUT_MS, "clearSpeechLog");
    await withTimeout(nvda.clearItemTextLog(), QUERY_TIMEOUT_MS, "clearItemLog");
  } catch (e) {
    // Not fatal, but it means the probes' deltas start from a dirty baseline, so say so.
    diag.mark("resetSpeechLogs", { ok: false, error: errMsg(e) });
  }
}

/** @param {Diag} diag */
async function stopScreenReader(diag: Diag) {
  if (!screenReader.running) return;
  await ensureGuidepup();
  try {
    await timed(diag.mark, ["nvdaQuitAsked", "nvdaGone"], () => withTimeout(nvda.stop(), NVDA_STOP_TIMEOUT_MS, "nvda.stop"));
  } catch (e) { diag.mark("nvdaStop", { error: errMsg(e) }); }
  forgetScreenReader();
}

/** Stop the shared screen reader. The HTTP worker calls this on shutdown; without it a
 * reused NVDA would outlive the process that started it. */
// Forget the reused NVDA without touching the process.
//
// Guidepup's NVDA client reports a dropped speech channel by emitting on its TLS socket, which
// surfaces as an UNHANDLED rejection ("Cannot connect to NVDA / ECONNREFUSED 127.0.0.1:6837")
// outside any await we control. The worker used to exit on that and rely on the scheduled task
// for a clean restart -- but the task demonstrably does NOT always restart it: one worker sat
// dead for over three minutes with its VM up and RestartCount 5 configured, and stayed dead.
//
// A worker that stays up and cold-starts NVDA on the next capture beats one that exits hoping
// for a babysitter. This just clears the belief that NVDA is reusable; startFreshScreenReader
// already knows how to clear a leftover instance out of the way.
// --- Readiness ------------------------------------------------------------
//
// `/health` used to answer `ok: true` unconditionally, which is exactly how the worst failure of
// this pool hid: a worker answered health while NVDA could not start, so the dispatcher handed it
// the first case and the capture died on `nvda.start`.
//
// The worker starts NVDA once at boot, which moves the cold start off the first capture's critical path.
// Neither that warm-up nor `screenReader` gates `/health.ready`: see `readiness()` in `server.ts`.

/** `/health.screenReader`: did the last start or spoken probe find NVDA answering? */
export async function screenReaderReady() {
  return screenReaderAnswered;
}

/**
 * Is there a browser to drive at all? Cheap, and a missing browser is otherwise a mid-capture error.
 *
 * Answers for the browser this guest is CONFIGURED for, and deliberately does not fall back to another
 * one that happens to be installed. A tiny11 image ships without Edge, so a silent fallback would put two
 * browsers' evidence into one corpus — the failure the cache key exists to prevent, arriving by a
 * different door. `A11Y_BROWSER=chrome` is how such a guest says so.
 */
export function browserAvailable() {
  return resolveExe(browserFor()) !== null;
}

/**
 * Start NVDA before any capture asks for it, so the first capture reuses a warm one.
 * Never throws: a worker that cannot warm up must report why, not crash on boot.
 */
export async function warmUpScreenReader() {
  const diag = createDiagnostics();
  try {
    // No backend is named: a warm-up runs beside captures (`/health` retries it), and selecting one here would stop
    // the NVDA a capture is reading with.
    await startScreenReader(diag, { reuse: true });
    return { ok: true, error: null, diagnostics: diag.entries };
  } catch (e) {
    return { ok: false, error: errMsg(e), diagnostics: diag.entries };
  }
}

/**
 * NVDA's effective configuration, as guidepup reports it.
 *
 * Recorded, deliberately NOT changed. `virtualBuffers.useScreenLayout` is the obvious candidate to
 * tweak -- it is what places a field, an embedded object and a button on one line, and turning it off
 * would tidy the transcript. But it is NVDA's DEFAULT, and this project exists to capture the lived
 * assistive-technology experience: configuring NVDA away from its defaults makes the evidence less
 * representative of what a user actually hears, not more. Tidier transcripts are not the goal.
 *
 * What the configuration IS worth doing is documenting. Two guests with different NVDA settings produce
 * different evidence for the same page, exactly as two different guidepup versions did, and until now
 * nothing recorded or compared it.
 *
 * Available from guidepup 0.30.0 (`getSettings`); returns null on anything older, which is a real
 * answer rather than an error.
 *
 * SYNC, so it cannot await `ensureGuidepup()` -- and must not: a diagnostics endpoint can be asked this
 * before anything in this process has ever driven a screen reader, and loading guidepup just to answer it
 * would put the import-time crash back behind a request nobody expected to touch NVDA. `nvda` is
 * `undefined` until then, which is the same "nothing to report yet" this function already returns for a
 * guidepup too old to have `getSettings` -- one more real answer, not an error.
 */
export function screenReaderSettings() {
  if (!nvda) return null;
  try {
    return nvda.getSettings();
  } catch (error) {
    // Reading configuration must never be able to fail a capture or the diagnostics endpoint.
    return { error: String((error as Error)?.message ?? error).split("\n")[0].slice(0, 200) };
  }
}

export function forgetScreenReader() {
  screenReader = { running: false, captures: 0 };
  screenReaderAnswered = false;
}

export async function shutdownScreenReader() {
  const diag = createDiagnostics();
  await stopScreenReader(diag);
  return diag.entries;
}

// What does NVDA announce right after starting? Empty here means it is not
// reading the page, and the whole capture will be empty — this field is the
// first thing to check when a result comes back blank.
/** @param {Diag} diag */
export async function recordStartupHealth(diag: Diag) {
  await ensureGuidepup();
  try {
    const spoken = await withTimeout(nvda.lastSpokenPhrase(), QUERY_TIMEOUT_MS, "afterStart");
    diag.mark("afterStart", { lastSpoken: spoken || "" });
  } catch (e) {
    diag.mark("afterStart", { error: errMsg(e) });
  }
}

/**
 * @param {{ steps: number, navStrategy: string, deadline: number, diag: Diag,
 *           silentAtStart?: boolean }} request
 */
async function readPageInOrder({ steps, navStrategy, deadline, diag, silentAtStart = false }: {
        steps: number; navStrategy: string; deadline: number; diag: Diag;
        silentAtStart?: boolean;
    }) {
  const transcript = [];
  const firstItem = await readFirstItem(diag);
  if (firstItem) transcript.push(firstItem);

  const tracker = { seen: new Set<string>(), previous: null as string | null, repeated: 0, wrapRun: 0, silentRun: 0, silentAtStart };
  let stopReason = "maxSteps", firstStepError = null;
  for (let i = 0; i < steps; i++) {
    if (Date.now() > deadline) { stopReason = "deadline"; break; }
    let phrase;
    try {
      phrase = await advanceAndRead(navStrategy);
    } catch (e) {
      if (i === 0) firstStepError = errMsg(e);
      stopReason = "stepError";
      break;
    }
    const action = phraseAction(phrase, transcript.length, tracker);
    if (action === "keep") transcript.push(phrase);
    else if (action !== "skip") { stopReason = action; break; }
  }
  diag.mark("readThrough", { count: transcript.length, stopReason, firstStepError });
  return transcript;
}

// `nvda.next()` moves then reads, so the very first item must be read in place
// or the top line (often the first heading) is skipped.
/** @param {Diag} diag */
async function readFirstItem(diag: Diag) {
  await ensureGuidepup();
  try {
    const item = ((await withTimeout(nvda.itemText(), QUERY_TIMEOUT_MS, "itemText")
      .catch(() => "")) || "").trim();
    if (item) return item;

    // On a loaded Edge document NVDA can know the title while the virtual cursor has not
    // exposed an item to Guidepup's itemText() yet. Treating that as an empty page loses the
    // whole transcript, and waiting longer is not a state check. Ask NVDA to read the current
    // line explicitly; this is the user-visible operation we need and gives the virtual cursor
    // one more chance to materialise the first item after the anchor.
    await withTimeout(nvda.perform(nvda.keyboardCommands.readLine), NAV_TIMEOUT_MS, "readLine");
    await waitForSpeechQuiet("anchorSettle");
    const line = ((await withTimeout(nvda.lastSpokenPhrase(), QUERY_TIMEOUT_MS, "readLine")) || "").trim();
    diag.mark("readFirstItemFallback", { phrase: line });
    return line;
  } catch (e) {
    diag.mark("itemText", { error: errMsg(e) });
    return "";
  }
}

// Advance one step (line or object) and return what was announced.
/** @param {string} navStrategy */
async function advanceAndRead(navStrategy: string) {
  await ensureGuidepup();
  if (navStrategy === "object") await withTimeout(nvda.perform(nvda.keyboardCommands.moveToNextObject), ADVANCE_TIMEOUT_MS, "advance");
  else await withTimeout(nvda.next(), ADVANCE_TIMEOUT_MS, "advance");
  return ((await withTimeout(nvda.lastSpokenPhrase(), READ_TIMEOUT_MS, "read")) || "").trim();
}

// Read the page, and if all we heard was its title, anchor again and read once more.
//
// A degenerate capture -- transcript exactly `["<document title>"]`, no headings, no cells -- means
// the browse-mode caret was never in the document: `waitForDocument` leaves the title as the last
// spoken phrase, and a read-through that begins before the anchor takes effect reads that instead of
// the page's first line, then has nowhere to advance to. Measured on a live worker: 2 of 5 captures
// of one page.
//
// The verification layer now rejects these (captureHasSubstance), but rejecting costs the whole
// capture. A second anchor is ~3 s and usually recovers it, so it is worth trying before giving up.
// A read of only `blank` lines is the same failure with more than one line (A11-903), and gets the same one retry.
// Each pass starts in browse mode, where the backend can say which mode it is in.
//
// Only ONE retry: if re-anchoring did not put the caret in the document, something else is wrong and
// the capture should fail honestly rather than loop.
/**
 * @param {{ steps: number, navStrategy: string, deadline: number, diag: Diag, title: string,
 *           silentAtStart?: boolean }} request
 */
export async function readWithRetry({ steps, navStrategy, deadline, diag, title, silentAtStart = false }: {
        steps: number; navStrategy: string; deadline: number; diag: Diag; title: string;
        silentAtStart?: boolean;
    }) {
  // The read-through stops EARLY, holding back `POST_READ_RESERVE_MS` for the phases after it.
  //
  // Measured on the W3C survey page: the read-through took 61 s of a 120 s budget and the formField sweep
  // another 43 s, so link, list and postSubmit each returned `deadline` having examined nothing — and
  // postSubmit is where 3.3.1 and 4.1.3 evidence lives. Sharing one first-come-first-served deadline meant
  // the phases carrying the criteria this tool uniquely covers were the ones that starved, purely because
  // they run last.
  //
  // Applied HERE rather than at the caller so the retry read below inherits it too. A retry that ignored
  // the reserve would spend it, which is the same starvation by a different route.
  const readDeadline = readThroughDeadline(deadline);
  diag.mark("readBudget", { readDeadlineInMs: readDeadline - Date.now(), reservedMs: deadline - readDeadline });
  await ensureGuidepup(); // `nvda` is the backend's session from here
  await ensureBrowseMode(nvda, diag);
  const transcript = await readPageInOrder({ steps, navStrategy, deadline: readDeadline, diag, silentAtStart });
  // ONE phrase means the read never advanced, whatever that phrase was.
  //
  // The first version of this required the phrase to EQUAL the document title, and so it never fired
  // -- the kept captures proved it. The real degenerate shape was
  // `["heading, level 1, Aquarium 001 schedule"]`: the h1 announcement, not the bare title, with
  // stopReason `maxSteps`, meaning every advance produced nothing and the loop simply ran out. The
  // content of the one phrase was never the point; the failure to move was.
  const onlyBlank = heardOnlyBlank(transcript);
  if (transcript.length > 1 && !onlyBlank) return transcript;

  // Do not re-read a screen reader that has already been established as silent.
  //
  // The retry below exists for a caret that never entered the document, which re-anchoring fixes. It
  // cannot fix a mute NVDA -- and measured, the wasted second read-through was most of the ~150 s a
  // mute capture cost, because every one of its 150 advances answers with silence. failIfScreenReaderIsMute
  // is about to throw on exactly this state, so returning now loses nothing and saves the whole pass.
  if (lastMark(diag, "readThrough")?.stopReason === "silent") {
    diag.mark("readThroughRetry", { skipped: "screen reader is silent; re-anchoring cannot help" });
    return transcript;
  }

  const reason = onlyBlank ? "read-through heard only blank" : "read-through produced one phrase";
  diag.mark("readThroughRetry", { reason, got: transcript[0] ?? null, title });
  await anchorToRecover(diag, "readThroughRetry");
  await ensureBrowseMode(nvda, diag);
  const second = await readPageInOrder({ steps, navStrategy, deadline: readDeadline, diag });
  // More lines that are not `blank` first, then more lines: a longer run of `blank` never replaces a line that was read.
  const recovered = (linesHeard(second) - linesHeard(transcript) || second.length - transcript.length) > 0;
  diag.mark("readThroughRetry", { recovered, count: second.length });
  return recovered ? second : transcript;
}

// How long the speech log must stay UNCHANGED before NVDA counts as finished speaking, and how long we
// are willing to wait for that.
const SPEECH_QUIET_WINDOW_MS = 300;

const SPEECH_QUIET_BUDGET_MS = 5_000;

/**
 * Wait until NVDA stops talking, rather than sleeping a guessed duration.
 *
 * The five call sites this replaces each slept a fixed 400-500ms after a keystroke, and the repo's own
 * rule says a fixed sleep is wrong in both directions -- too long in the common case, and too short in
 * the tail, where being wrong DESTROYS evidence rather than merely costing time.
 *
 * They were not redundant, and CLAUDE.md said they were. guidepup resolves `press`/`perform` on the
 * FIRST spoken phrase, not after speech settles, because `DEFAULT_CAPTURE` is `"initial"`:
 *
 *     if ((options?.capture ?? this.#capture) === "initial") {
 *         clearTimeout(timeoutId); speakPromiseResolver();   // resolves on the first phrase
 *     } else { timeoutId = setTimeout(timeoutHandler, SPEAK_DEBOUNCE_TIMEOUT); }
 *
 * So later utterances of the same announcement can still be in flight when the call returns. The claim
 * that "nvda.perform() returning already means speech has settled" holds only for `{capture: true}`,
 * which this project does not use -- switching to it would change every log entry from the first phrase
 * to all phrases joined, which is an evidence change and a full recapture.
 *
 * Polling is the only option: the client is request/response with no emitter to await.
 *
 */
/**
 * @param {string} label
 * @param {number} [budgetMs]
 * @returns {Promise<{quiet: boolean, waitedMs: number, reads: number, readFailures: number}>}
 *   `quiet: false` means the budget ran out with NVDA still talking, OR the channel could not be read
 *   for the whole window -- both recorded, never silently treated as settled.
 */
export async function waitForSpeechQuiet(label: string, budgetMs: number = SPEECH_QUIET_BUDGET_MS): Promise<{ quiet: boolean; waitedMs: number; reads: number; readFailures: number; }> {
  await ensureGuidepup();
  const startedAt = Date.now();
  const deadline = startedAt + budgetMs;
  let length = -1;
  let lastChange = startedAt;
  let reads = 0;
  let readFailures = 0;
  while (Date.now() < deadline) {
    // #635: a FAILED read is not silence -- see `speechQuietStep`'s own header for why folding it into
    // `length` via a bare `.catch(() => [])` (this function's original shape) is the "a dead speech
    // channel looks like a healthy silent NVDA" defect docs/adr/0034 exists to eliminate.
    let readOk = true;
    let now = length;
    try {
      now = (await withTimeout(nvda.spokenPhraseLog(), QUERY_TIMEOUT_MS, label)).length;
    } catch {
      readOk = false;
      readFailures += 1;
    }
    reads += 1;
    const step = speechQuietStep({ readOk, now, length, lastChange, at: Date.now(), quietWindowMs: SPEECH_QUIET_WINDOW_MS });
    length = step.length;
    lastChange = step.lastChange;
    if (step.quiet) return { quiet: true, waitedMs: Date.now() - startedAt, reads, readFailures };
  }
  return { quiet: false, waitedMs: Date.now() - startedAt, reads, readFailures };
}

// Return NVDA to a known starting point. Per the NVDA user guide: Escape
// "switches back to browse mode if focus mode was previously switched to
// automatically" (single-letter quick-nav and caret reading are browse-mode
// features, inert in focus mode); Ctrl+Home is a standard Windows caret key that
// browse mode passes through (not an NVDA command) to move to the document top.
// Moving the caret also cancels NVDA's "Automatic say all on page load" (on by
// default), so its auto-read can't race our line-stepping.
//
// `holdEscape` (A11-724): the probes before the Tab walk pass it so the Escape does not close a modal the capture began in; the caret
// still goes to the top.
export async function anchorToTop(holdEscape?: () => Promise<boolean>) {
  await ensureGuidepup();
  await anchorWith({
    press: (key, label) => withTimeout(nvda.press(key), NAV_TIMEOUT_MS, label).catch(() => undefined),
    settle: () => waitForSpeechQuiet("anchorSettle"),
  }, holdEscape);
}

/** A11-820: an anchor made to recover a read. It never closes the dialog the capture began in: see `pre-walk-dialog-state.ts`. */
async function anchorToRecover(diag: Diag, where: "documentWait" | "returnToPage" | "readThroughRetry") {
  const hold = escapeHoldFor(diag.entries, { readOpen: readOpenDialog, readFocus: "anyFocus" },
    (fields) => diag.mark("escapeHeld", { where, ...fields }));
  await anchorToTop(hold.shouldHold);
}

/** `anchorToTop` over its two seams, so a test can see which keys it presses. */
export async function anchorWith(io: { press: (key: string, label: string) => Promise<unknown>; settle: () => Promise<unknown> }, holdEscape?: () => Promise<boolean>) {
  if (!(await holdEscape?.())) await io.press("Escape", "esc");
  await io.press("Control+Home", "ctrlHome");
  await io.settle();
}

// --- Teardown phase -------------------------------------------------------

// Stop NVDA and close the browser so the next capture starts fresh.
/**
 * @param {Diag} diag @param {any} browser
 * @param {{ keepScreenReader?: boolean, reuseBrowser?: boolean }} options
 */
export async function stopAndCleanup(diag: Diag, browser: Untyped, { keepScreenReader, reuseBrowser = REUSE_BROWSER }: { keepScreenReader?: boolean; reuseBrowser?: boolean; }) {
  if (!keepScreenReader) await stopScreenReader(diag);
  timeNvdaStart(false); // A11-1046: the capture's end, so no later start (a warm-up) logs at debug
  // Ended on purpose already (the memory guard, after an abandonment): closing it again would `taskkill` the
  // image, which by now may be the next capture's browser.
  if (browser && endedBrowsers.has(browser)) {
    diag.mark("browserAlreadyEnded", {});
    return;
  }
  // Leaving Edge up is the entire point of reuse: closing it here would put the cold start back on
  // every capture. It is still closed on a failed capture (see captureWithNvda's finally) and when the
  // worker shuts down, so a wedged browser is never inherited indefinitely.
  if (reuseBrowser && browser && browser === reusableBrowser) {
    diag.mark("browserKeptAlive", {});
    return;
  }
  await closeBrowser(diag, browser);
}

// Close Edge and do not return until it has actually gone.
//
// The old version asked it to quit and moved on. Because captures run back to back, the
// next one could launch into a browser that was still terminating -- and NVDA then read an
// empty document, producing "blank, blank" with no error. That is the race the host-side
// retry was papering over.
//
// When we own the process this is an event, not a poll: await its "exit". The taskkill is
// the escalation for a browser that ignores the request, and the unowned fallback path.
/** @param {Diag} diag @param {any} browser */
async function closeBrowser(diag: Diag, browser: Untyped) {
  await ensureGuidepup();
  // Whatever `openPage` actually launched, which is not necessarily what this request asked for.
  const app = runningApp();
  diag.mark("browserCloseAsked");
  // A process that has already gone emits no further `exit` to wait for.
  const gone = !!browser && (typeof browser.exitCode === "number" || typeof browser.signalCode === "string");
  const exited = browser && !gone ? once(browser, "exit") : null;
  if (exited && await closedByRequest(diag, app, exited)) return;
  await quitByImage(diag, app);
  if (gone) {
    // Its `exit` came and went, so it says nothing about what it left or handed off to: end those and wait for them.
    diag.mark("profileProcessesEnded", { why: "browser had already exited", ...await releaseProfile(profileSeams(app)) });
    diag.mark("browserClosed", { owned: true, forced: false, alreadyExited: true });
    return;
  }
  if (!exited) {
    // A spawn that fails says so as an event: unheard, it is an uncaught exception and the worker exits.
    spawn("cmd", ["/c", "taskkill", "/im", app.image, "/f"], { stdio: "ignore", windowsHide: true })
      .on("error", (e) => diag.mark("browserQuit", { ok: false, error: errMsg(e) }));
    diag.mark("browserClosed", { owned: false });
    return;
  }
  const timedOut = Symbol("timeout");
  const outcome = await Promise.race([exited, sleep(EDGE_EXIT_TIMEOUT_MS, timedOut)]);
  if (outcome === timedOut) {
    browser.kill();
    diag.mark("browserClosed", { owned: true, forced: true });
    return;
  }
  diag.mark("browserClosed", { owned: true, forced: false });
}

/** Ask Windows to close every window of the image, through guidepup. */
async function quitByImage(diag: Diag, app: BrowserPreset) {
  try {
    // Bounded: `windowsQuit` runs through `cscript`, as `windowsActivate` does, which took 342 s on a loaded guest.
    // This runs on the capture path too — `openPage` closes a browser it is recycling — so an unbounded quit hangs
    // the capture before it starts, not merely on the way out.
    await withTimeout(windowsQuit(app.image), BROWSER_QUIT_TIMEOUT_MS, "windowsQuit");
  } catch (e) {
    diag.mark("browserQuit", { ok: false, error: errMsg(e) });
  }
}

/**
 * Whether a browser may be open that `Browser.close` on the capture's port does not reach, so only the close by image
 * name ends it: true at boot (an earlier worker, or Windows, may have left one), and after guidepup's activate, which
 * can start one on the default profile.
 */
let browserMayBeStray = true;

/**
 * A11-1046: close our own browser by asking it, and take the process's `exit` as the signal it has gone. False when it
 * would not take the request or did not leave in time, which is recorded, and the caller closes it by image name.
 */
async function closedByRequest(diag: Diag, app: BrowserPreset, exited: Promise<unknown>) {
  const asked = await closeBrowserOverCdp();
  const timedOut = Symbol("timeout");
  const timer = new AbortController();
  const outcome = asked ? await Promise.race([exited, sleep(EDGE_EXIT_TIMEOUT_MS, timedOut, { signal: timer.signal })]) : timedOut;
  timer.abort();
  if (outcome === timedOut) {
    diag.mark("browserCloseRequestFailed", { asked, limitReached: asked });
    return false;
  }
  if (browserMayBeStray) {
    browserMayBeStray = false;
    await quitByImage(diag, app);
  }
  releasedProfile = browserProfileDir(app);
  diag.mark("browserClosed", { owned: true, forced: false, by: "Browser.close" });
  return true;
}
