/**
 * Keep one Edge alive across captures and re-point it, instead of cold-starting Chromium every time.
 *
 * ## Why
 *
 * `windowsActivate` — which is really "wait for Edge to exist and take focus" — is the largest single
 * phase of a capture, and it is Chromium's cold start. Measured on this fleet:
 *
 *   one guest running     windowsActivate  8.9 s of a 12.6 s capture
 *   three guests running  windowsActivate ~15.2 s on ALL THREE, uniformly
 *
 * That uniform inflation is the signature of a SHARED resource, and it is not RAM: guest residency is
 * 0.9-1.6 GB and cold pages compress fine. Three guests cold-starting Chromium contend on one SSD. The
 * consequence measured end to end is that the pool does not scale at all — 1 worker gives 0.079
 * captures/s, 2 give 0.076, 3 give 0.072. **Adding workers made throughput worse.** Removing the cold
 * start attacks the per-capture cost and the contention that caps the pool, in one change.
 *
 * ## Why the DevTools Protocol rather than reusing the window
 *
 * Captures run `--app`, which is a chromeless window with no address bar, so there is no UI route to
 * navigate an existing window — and abandoning `--app` resurfaces the browser chrome that NVDA used to
 * wander into (the "Welcome to Microsoft Edge" phantoms). Opening a second `--app` window per capture
 * and closing it again would work, but closing the LAST window exits the process, so it needs a keeper
 * window and Alt+F4 aimed at the right target. That is window-focus juggling, which this project's own
 * notes call the #1 flakiness fix — not somewhere to be clever.
 *
 * `Page.navigate` re-points the window that already exists. No new window, no focus transition, no
 * process start.
 *
 * ## Not used to launch a capture
 *
 * A11-1046: every capture gets a new browser and profile, so no browser is carried from one to the next. The census and
 * `currentPageUrl` need the DevTools port, which every launch opens.
 */
import { openCdpSocket } from "./cdp-calls.ts";
import { setMaxListeners } from "node:events";
import type { DomNode, TopDocumentNodes } from "./browser-session.types.ts";
import type { LiveTextSnapshot } from "./page-speech.ts";
import { ANCHOR_MARK, PAGE_WATCH_INSTALL_EXPRESSION, PAGE_WATCH_RESTORE_EXPRESSION } from "./page-state-watch.ts";
import { samePath , resolvedNavigationUrl } from "./capture-pure.ts";
import { captureFault, FAULT } from "./capture-faults.ts";
import { pageContentExpression, readPageContentAnswer, whyNeverDrew, type PageContent } from "./page-content.ts";
import { CONNECTION_CLOSED, NAVIGATE_TIMEOUT_MS, waitForNavigationLoaded, NavigationLoadTimeout } from "./navigation-load.ts";
import { FOCUS_DESCRIPTOR_EXPRESSION, focusTypesIntoPage, type FocusDescriptor } from "./browse-mode-guard.ts";
import { DIALOG_AT_START_EXPRESSION, FIND_OPEN_MODAL_SOURCE, FOCUS_IN_MODAL_SOURCE, MODAL_NAME_SOURCE, SEALED_MODAL_STATE_EXPRESSION, SEALING_MODAL_SOURCE, WALK_BEGAN_INSIDE_EXPRESSION, enterSealedModalExpression, readDialogAtStart, type DialogAtStart } from "./dialog-at-start.ts";
import { COLLECT_DIALOG_WATCH_EXPRESSION, PEEK_DIALOG_WATCH_EXPRESSION, INSTALL_DIALOG_WATCH_EXPRESSION, SINCE_SCROLL_EXPRESSION, PAGE_CLOCK_EXPRESSION, mergeDialogEntries, onWorkerClock, sampleClockOffset, type DialogWatchEntry } from "./dialog-watch.ts";
import { startDialogFrameWatch, type DialogFrameWatch, type FrameWatchReport } from "./dialog-frame-watch.ts";
import { CALM_PAGE_EXPRESSION, SCROLL_SETTLE_EXPRESSION, type ScrollSettleRead } from "./clean-capture.ts";
import { withRealTimers } from "./held-timers.ts";

// JSON from the browser or the page (a CDP reply, a `page.evaluate` result, a request body): its shape is the other end's, and
// modelling it is a job of its own. Named once here so the boundary is greppable and `no-explicit-any` still bites everywhere else.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Untyped = any;

/** Chromium's DevTools endpoint. Loopback only — it is never reachable off the guest. */
// 9222 unless `A11Y_CDP_PORT` names another: a test that drives a real Chromium through the capture path cannot assume 9222 is free (A11-743).
export const CDP_PORT = Number(process.env.A11Y_CDP_PORT) || 9222;
const AX_TREE_TIMEOUT_MS = 5_000;
// How long a `DOM.describeNode` reply may take (#1507). The requests go out together, so this bounds the whole describe
// step rather than each of up to twelve; a reply that never comes leaves that graphic's `element` null.
const DESCRIBE_NODE_TIMEOUT_MS = 2_000;
const CDP_HOST = "127.0.0.1";

/**
 * How long Edge gets to open its DevTools port.
 *
 * Was 20 s, which is generous for a dataset page and far too tight for a real one: launching with `--app=URL`
 * starts LOADING the page, so on a heavy site on a 3 GB guest the port opened well past 20 s and the reusable
 * launch was declared failed — after which the fallback relaunched Edge and paid the cost twice, inside a
 * 280 s capture budget. Raised deliberately, and it is still a bound: an Edge that has not answered in a
 * minute is broken, not busy.
 */
export const CDP_READY_TIMEOUT_MS = 60_000;
const CDP_POLL_MS = 200;

export const endpoint = (path: string) => `http://${CDP_HOST}:${CDP_PORT}${path}`;

/**
 * Arguments for a reusable Edge.
 *
 * Identical to the one-shot launch except for the debugging port, deliberately: every other flag is
 * load-bearing for what NVDA hears, and changing any of them would confound an evidence comparison.
 *
 * @param {string} url
 * @param {string[]} baseArgs the flags the one-shot launch already uses
 */
export function reusableArgs(url: string, baseArgs: string[]) {
  return [...baseArgs, `--remote-debugging-port=${CDP_PORT}`];
}

/** Is a reusable browser answering on the DevTools port? */
export async function browserAlive() {
  try {
    const response = await fetch(endpoint("/json/version"), { signal: AbortSignal.timeout(2_000) });
    return response.ok;
  } catch {
    return false; // not running, or not listening yet — both mean "launch one"
  }
}

/** How long `Browser.close` may take to be answered before the caller closes the browser another way. */
const CDP_CLOSE_TIMEOUT_MS = 5_000;

/**
 * Ask the browser on the DevTools port to close itself (A11-1046), instead of looking its windows up by image name.
 * True when it took the request: an answer, or the socket going with it. Never throws. The caller still waits for
 * the process to exit, which is what says the browser has gone.
 */
export async function closeBrowserOverCdp(timeoutMs = CDP_CLOSE_TIMEOUT_MS, port = CDP_PORT): Promise<boolean> {
  try {
    const version = await (await fetch(`http://${CDP_HOST}:${port}/json/version`, { signal: AbortSignal.timeout(timeoutMs) })).json() as { webSocketDebuggerUrl?: unknown };
    if (typeof version.webSocketDebuggerUrl !== "string") return false;
    const socket = openCdpSocket(version.webSocketDebuggerUrl);
    try {
      return await new Promise<boolean>((resolve) => {
        let asked = false;
        const timer = setTimeout(() => resolve(false), timeoutMs);
        const settle = (taken: boolean) => { clearTimeout(timer); resolve(taken); };
        socket.addEventListener("open", () => { asked = true; socket.send(JSON.stringify({ id: 1, method: "Browser.close" })); });
        socket.addEventListener("message", (event) => {
          try {
            const reply = JSON.parse(String(event.data)) as { id?: number; error?: unknown };
            if (reply.id === 1) settle(!reply.error);
          } catch {
            settle(false); // thrown from a listener it would end the worker
          }
        });
        socket.addEventListener("close", () => settle(asked));
        // No `error` listener: a socket that fails also closes, and a browser that goes before its reply does both.
      });
    } finally {
      socket.close();
    }
  } catch {
    return false; // no DevTools port to ask: the caller closes it another way
  }
}

/**
 * The URL `openPage` most recently pointed the browser at, so `choosePageTarget` can tell a genuine
 * capture target from a third-party widget's own CDP target — see the finding this fixes, recorded in
 * `docs/backlog.md`: two unrelated real sites returned a byte-identical census because a Cookiebot
 * consent iframe surfaced its own `type: "page"` target and `choosePageTarget` took the first one.
 *
 * Module-level rather than threaded as a parameter through the ~8 functions that call `pageTarget` and
 * the 14 places in `capture-core.ts` that call THOSE — every one of them already means "what is CDP
 * showing me right now, for the capture `openPage` most recently started", so a parameter would repeat
 * the same value at every call site for no reader's benefit. `setExpectedPageUrl` is the one seam that
 * needs to know it, and it already receives the URL.
 *
 * @type {string | null}
 */
/**
 * #1200: BOTH URLS HAVE THE LIFETIME OF ONE CAPTURE, AND ONLY ONE OF THEM WAS CLEARED AT THAT BOUNDARY.
 *
 * They lived as two separate module-level bindings. `expectedPageUrl` had a capture-boundary reset --
 * `captureWithNvda`'s `finally` -- with a comment naming exactly why: *"an expectation set by THIS
 * capture and never cleared is not an edge case, it is the normal state between requests"*.
 * `resolvedPageUrl` had no such reset. It was cleared only as the first statement of
 * `navigateExisting`, which is per-NAVIGATION, not per-capture, and does not run at all on a capture
 * that never navigates (a fresh `--app=` launch, or a capture that throws before it gets there). Every
 * `pageTarget()` call between captures -- `/diagnostics`, a `bringPageToFront` between cases -- then read
 * the PREVIOUS capture's resolved URL. That is the same sentence the `expectedPageUrl` reset was written
 * to prevent, for the value sitting next to it.
 *
 * ONE RECORD RATHER THAN A ONE-FIELD WRAPPER AROUND EACH. Wrapping `resolvedPageUrl` alone in an object
 * would satisfy "not module-level" as a grep and change nothing: it is still module-level state with the
 * same lifetime problem, wearing a box. What actually fixes it is that the two values with one lifetime
 * now have one reset, so neither can be cleared while the other is forgotten.
 *
 * STILL NOT THREADED AS A PARAMETER, and that is deliberate rather than unconsidered -- the original
 * comment's reasoning holds and is kept: threading it through the ~8 functions that call `pageTarget`
 * and the 14 places in `capture-core.ts` that call THOSE would repeat the same value at every call site
 * for no reader's benefit. Every one of them means "what is CDP showing me right now, for the capture
 * `openPage` most recently started". `setExpectedPageUrl` is the one seam that needs to set it, and it
 * already receives the URL.
 *
 * @type {{ expected: string | null, resolved: string | null }}
 */
const captureUrls: { expected: string | null; resolved: string | null; } = { expected: null, resolved: null };

/**
 * Record which URL the capture believes it is showing.
 *
 * Called from `openPage` on BOTH paths — reuse (`navigateExisting`) and a fresh launch — because a fresh
 * launch never calls anything in this module to get there: the URL is a `--app=` command-line flag, so
 * this module cannot infer it from a navigation it did not perform.
 *
 * @param {string | null | undefined} url
 */
export function setExpectedPageUrl(url: string | null | undefined) {
  captureUrls.expected = url || null;
}

/**
 * Read the current value, for the one thing `pageTarget` cannot be unit-tested through: it does a real
 * `fetch` to CDP, so the reset `captureWithNvda`'s `finally` now performs on every capture -- the fix for
 * "a worker is long-lived, so the PREVIOUS capture's URL was never cleared" -- has to be asserted here
 * instead, on the state itself, the way `comparableNamesForTest` exposes a rule-layer internal for the
 * same reason.
 */
export function expectedPageUrlForTest() {
  return captureUrls.expected;
}

/**
 * Do two URLs identify the same document, allowing for the differences a real capture actually sees?
 *
 * Deliberately compares PATH AND QUERY ONLY — never scheme, host or port. Two facts from this repo's own
 * corpus made that the right line to draw, not a guess:
 *
 *   - Every synthetic fixture is declared against `localhost:5050` in `case-matrix.mjs` and served from
 *     whichever lab box runs the capture, e.g. `<the lab's address>:5050` — a real, permanent host mismatch on
 *     every synthetic capture this project has ever taken, not a hypothetical.
 *   - The contaminating target is never confusable by PATH: a Cookiebot consent panel's own document has
 *     a path like `/what-is-behind-powered-by-cookiebot`, nothing close to `/action-weve-taken/enforcement/`
 *     or `/council-tax`. Path is the dimension that actually discriminates a widget from the page under
 *     test; host and port are the dimensions this project has already proven unreliable.
 *
 * PATHS ARE COMPARED WITH `samePath`, not a bespoke normalisation, and this was a real gap until
 * 2026-09-05: every synthetic page is REQUESTED with `.html` and the page server serves the extensionless
 * path the browser then reports, so this function tagged `fallback` on every synthetic capture ever
 * taken -- undetected because a single-target page still falls back onto the right document, so no
 * evidence was ever wrong. `samePath` (`capture-pure.ts`) already exists to solve exactly this: it was
 * written for `landedVerdict`/`addressesSamePage` after an identical incident (`serve` logging
 * `GET /route-title-stale/bad` for a request to `/bad.html`) and already normalises the extension, a
 * trailing slash AND an `/index` suffix -- a superset of "tolerate `.html`", proven against a real
 * incident rather than invented for this file. Writing a second, narrower normaliser here would be this
 * repo's own "a fact stated twice" shape: two hand-rolled answers to "is this the same document" that
 * could disagree the next time the page server's rewrite rule changes. Reusing it keeps the comparison
 * against the REQUESTED `expectedUrl`, never the browser's own report of where it landed -- CDP's
 * `target.url` is exactly the value this function exists to doubt, so trusting it as the oracle would
 * remove the check it is performing.
 *
 * The hash is ignored because an in-page anchor never changes which document is showing.
 *
 * @param {string | undefined} actualUrl @param {string} expectedUrl
 */
function sameDocument(actualUrl: string | undefined, expectedUrl: string) {
  if (!actualUrl) return false;
  if (actualUrl === expectedUrl) return true;
  try {
    const actual = new URL(actualUrl);
    const expected = new URL(expectedUrl);
    return samePath(actual.pathname, expected.pathname) && actual.search === expected.search;
  } catch {
    return false; // either URL failed to parse -- not a match, never a crash
  }
}

/**
 * The page target to drive.
 *
 * Pure so the selection rule is testable. Chromium lists more than pages — service workers, extension
 * backgrounds, the DevTools UI itself, and (the defect this now guards against) a third-party widget's own
 * navigable document — and picking the wrong one either does nothing to the visible window (a stale
 * navigate) or, for `structuralCensus`/`domCensus`, silently reads a different document's numbers as the
 * page's own.
 */
/**
 * How many candidate target URLs a census records when the choice was ambiguous.
 *
 * A cap rather than all of them: this rides on every census mark of every capture, and the question it
 * answers -- "which OTHER document was Edge offering?" -- is answered by the first few. Four covers the
 * measured worst case (2) with room, and a page with forty targets is a different investigation.
 */
const CANDIDATE_URLS_RECORDED = 4;

type CdpTarget = { type?: string, url?: string, webSocketDebuggerUrl?: string };

/**
 * The `filter` below already REQUIRES `typeof webSocketDebuggerUrl === "string"`, so a returned target
 * always has one -- but a predicate inside `find`/`filter` cannot narrow the result, and every caller then
 * reads a possibly-undefined URL straight into `new WebSocket`. The second typedef states what the filter
 * has already established rather than re-checking it at four call sites.
 *
 * `targetMatch` is additive on the existing shape rather than a wrapper object, so none of the ~8 existing
 * callers that only ever read `.webSocketDebuggerUrl` or `.url` need to change. It exists so a caller that
 * DOES care — `structuralCensus` and `domCensus`, which write a diagnostic mark — can record which of the
 * three things happened, because a fallback that looks identical to a match is the same defect this fixes,
 * wearing a different coat: "matched" (found the page we navigated to), "fallback" (nothing matched, so we
 * took the first usable target, exactly as before this fix — a page that redirected or normalised its own
 * URL is the expected reason, not a wrong document), "no-expected-url" (nothing was recorded to compare
 * against, e.g. a call before `openPage` ever ran).
 *
 * `candidates` (`pages.length`) travels for the same reason `targetUrl` does on `evaluateOnPageTarget`'s
 * result: `targetMatch: "fallback"` alone cannot say whether the fallback was FORCED (two page-type
 * targets, a vendor widget among them, neither one confirmed) or VACUOUS (exactly one target existed, so
 * the fallback and the only correct answer are the same target). `docs/backlog.md`'s own account of the
 * bathingwaters/lbhf contamination makes this the whole difference: a consumer reading `targetMatch` alone
 * cannot tell a genuinely suspect census from a perfectly safe one, and would either accuse too much or
 * too little. `candidates <= 1` is what makes "fallback" safe; `> 1` is what makes it worth doubting.
 */
type UsablePageTarget = CdpTarget & { webSocketDebuggerUrl: string,
  targetMatch: "matched" | "fallback" | "no-expected-url", candidates: number,
  candidateUrls: (string | null)[], resolvedUrl?: string };

/**
 * @param {CdpTarget[] | null | undefined} targets
 * @param {string | null} [expectedUrl]
 * @returns {UsablePageTarget | null}
 */
export function choosePageTarget(targets: CdpTarget[] | null | undefined, expectedUrl?: string | null, resolvedUrl = (null as string | null)): UsablePageTarget | null {
  const pages = (targets ?? []).filter((t) =>
    t.type === "page" && typeof t.webSocketDebuggerUrl === "string" && !t.url?.startsWith("devtools://")
  ) as (CdpTarget & { webSocketDebuggerUrl: string })[];
  if (!pages.length) return null;
  const candidates = pages.length;
  // THE URLS, NOT JUST THE COUNT -- added 2026-09-06 because an investigation stopped on the count.
  //
  // `rules:real-pages` reported 30 of 85 conformant real pages with a census it does not trust, each
  // saying `targetMatch: "fallback", candidates: 2` and nothing else. That is enough to REFUSE the census,
  // which is the right call and is why the number is 30 rather than a corpus of wrong documents. It is not
  // enough to FIX anything: the whole question is WHICH second target Edge was offering -- a consent
  // vendor's iframe promoted to a page target, an about:blank the `--app` window left behind, or the real
  // page under a URL it normalised itself -- and those need three different remedies.
  //
  // This is `graphicUnnamed`'s defect exactly, one field along: a count with no identity, which tells you
  // an investigation cannot proceed rather than letting it proceed. That one was fixed the same way, by
  // recording `graphicUnnamedDetail` beside the number, and it is what made the ONS 1.1.1 finding
  // adjudicable in one read instead of a live-site expedition.
  //
  // Bounded and diagnostic-only: the FIRST FEW urls, never the target objects (a `webSocketDebuggerUrl`
  // is a live handle, not evidence), and every consumer already treats this whole block as a diagnostic
  // rather than as evidence -- `capture-probes.ts` takes `.elements` only, saying so at its own call site.
  const candidateUrls = pages.slice(0, CANDIDATE_URLS_RECORDED).map((t) => t.url ?? null);
  if (!expectedUrl) return { ...pages[0], targetMatch: "no-expected-url", candidates, candidateUrls };
  const match = pages.find((t) => sameDocument(t.url, expectedUrl));
  if (match) return { ...match, targetMatch: "matched", candidates, candidateUrls };
  // THE REDIRECT CASE. Nothing matched what we ASKED for, so ask where our own navigation actually landed
  // -- the chain bracketed by `Page.navigate` and its `loadEventFired` (`resolvedNavigationUrl`). A page
  // that redirects is not a page we failed to find, and reporting it as `fallback` is what makes
  // `censusTargetIsSuspect` suppress a census of the right document.
  //
  // `matched` WITH `resolvedUrl` ALONGSIDE, rather than a new `matched-after-redirect` state, and the
  // reason is scope rather than preference. A distinct state is arguably the better model -- "the URL we
  // asked for" and "the URL our request resolved to" are different facts, and this repo's rule is not to
  // collapse states. But `targetMatch` is read by `censusSuspectReason` (packages/evidence/src/verify.ts)
  // and by `focusTargetIsSuspect` (capture-pure.ts), which are pinned equal by
  // `focus-target-suspect-parity.test.ts`; a fourth value changes SUPPRESSION SEMANTICS in another package
  // and would have to land with both twins and the parity table at once.
  //
  // So the redirect is not hidden, it is RECORDED: `resolvedUrl` rides on the target and reaches the mark,
  // so `targetMatch: "matched"` beside a `resolvedUrl` that differs from the requested URL says exactly
  // what happened. A reader can tell the two apart; no downstream trust rule has to learn a new word.
  // `sameDocument` rather than `!==`, for consistency with every other URL comparison here -- but NOT as a
  // bug fix, and the difference matters enough to record.
  //
  // It was reported as one: a raw `!==` calls a page "redirected" when the resolved URL differs only by
  // NORMALISATION, which on the dataset page server is a same-every-time difference. Plausible, and
  // REFUTED by the branch ordering directly above. `pages.find(sameDocument(t.url, expectedUrl))` returns
  // at the line before this one, so this branch is reached ONLY when nothing matched what we asked for --
  // and if `resolvedUrl` is the same document as `expectedUrl`, anything matching it would have matched
  // there. `!==` could be true here and still find nothing. Mutation-checked: restoring `!==` fails no
  // test, because there is no case where it changes the answer.
  //
  // So the `postSubmitNames` movement is NOT explained by this line. See `captureUrls.resolved`'s reset below,
  // which reaches this branch for real.
  if (resolvedUrl && !sameDocument(resolvedUrl, expectedUrl)) {
    const afterRedirect = pages.find((t) => sameDocument(t.url, resolvedUrl));
    if (afterRedirect) {
      return (
        { ...afterRedirect, targetMatch: "matched", candidates, candidateUrls, resolvedUrl } as UsablePageTarget);
    }
  }
  return { ...pages[0], targetMatch: "fallback", candidates, candidateUrls };
}

/**
 * Wait for a freshly launched browser to list a page that can be navigated (A11-879): a one-shot launch returns before
 * the DevTools port is open. False when none appears in time.
 */
export async function waitForPageTarget(timeoutMs = CDP_READY_TIMEOUT_MS): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(endpoint("/json/list"), { signal: AbortSignal.timeout(2_000) });
      if (response.ok && choosePageTarget(await response.json(), null, null)) return true;
    } catch (error) {
      void error; // not listening yet
    }
    await new Promise((r) => setTimeout(r, CDP_POLL_MS));
  }
  return false;
}

/**
 * How long Edge gets to list its targets, and how many tries.
 *
 * Was a single attempt at 5 s, and that lost the STRUCTURAL CENSUS on the one page that most needed it: 150 s
 * into a capture of a real site, with Edge busy, `/json/list` did not answer in time and the census came back
 * `null` with "fetch failed". The census is the AX tree's own count of links, graphics and controls — the
 * ground truth against which a sweep's coverage can be stated as a number rather than as the word
 * "INCOMPLETE". Losing it exactly when the page is large is losing it exactly when it matters.
 *
 * Retried because a busy Chromium answers late, not never — and still bounded, because this sits inside a
 * capture budget.
 */
const CDP_LIST_TIMEOUT_MS = 15_000;
const CDP_LIST_ATTEMPTS = 3;
const CDP_LIST_RETRY_MS = 750;

/** @returns {Promise<UsablePageTarget>} */
async function pageTarget(): Promise<UsablePageTarget> {
  let last;
  for (let attempt = 1; attempt <= CDP_LIST_ATTEMPTS; attempt += 1) {
    try {
      const response = await fetch(endpoint("/json/list"), {
        signal: AbortSignal.timeout(CDP_LIST_TIMEOUT_MS),
      });
      if (!response.ok) throw new Error(`CDP /json/list returned HTTP ${response.status}`);
      const target = choosePageTarget(await response.json(), captureUrls.expected, captureUrls.resolved);
      if (!target) throw new Error("CDP listed no page target to navigate");
      return target;
    } catch (error) {
      last = error;
      if (attempt < CDP_LIST_ATTEMPTS) await new Promise((r) => setTimeout(r, CDP_LIST_RETRY_MS));
    }
  }
  // Rethrow with the cause, so a caller sees WHY rather than a bare "fetch failed" after three silent tries.
  throw new Error(`CDP /json/list did not answer in ${CDP_LIST_ATTEMPTS} attempts`, { cause: last });
}

/**
 * A11-1151: does the browser on the DevTools port still answer? Any HTTP answer says so; which page it shows is not asked. As
 * patient as `pageTarget`, so a busy browser is not taken for a hung one.
 */
export async function browserAnswers({ port = CDP_PORT, timeoutMs = CDP_LIST_TIMEOUT_MS, retryMs = CDP_LIST_RETRY_MS } = {}): Promise<boolean> {
  for (let attempt = 1; attempt <= CDP_LIST_ATTEMPTS; attempt += 1) {
    try {
      const response = await fetch(`http://${CDP_HOST}:${port}/json/list`, { signal: AbortSignal.timeout(timeoutMs) });
      await response.body?.cancel();
      return true;
    } catch (error) {
      void error; // refused or not in time: asked again
      if (attempt < CDP_LIST_ATTEMPTS) await new Promise((r) => setTimeout(r, retryMs));
    }
  }
  return false;
}

/**
 * Point the existing window at a new URL and wait for the load event.
 *
 * Waiting for `Page.loadEventFired` rather than returning on the navigate acknowledgement matters: the
 * caller's next move is to ask NVDA to read the document, and reading a page that has not finished
 * loading is precisely the "blank, blank" transcript this pipeline already learned to avoid.
 */
/**
 * `resolvedPageUrl` is where the LAST navigation actually landed, and it exists because the requested URL
 * is not always the document being shown.
 *
 * `sameDocument` compares a CDP target against the REQUESTED url, so a page that redirects reads as a
 * different document, `choosePageTarget` returns `targetMatch: "fallback"`, and
 * `censusTargetIsSuspect`/`focusTargetIsSuspect` then suppress census findings and `focusEvents` on a page
 * that was the right one all along.
 *
 * KEPT SEPARATE FROM `expectedPageUrl`, DELIBERATELY, and this is the half that is easy to lose. The
 * requested URL stays the oracle for "did we land on the page we asked for" — `addressesSamePage` and the
 * error-page guards still compare against it, so a redirect to a different host is still caught. This
 * value answers only the narrower question `choosePageTarget` asks: of the targets Edge is offering, which
 * one is the document our own navigation ended on. Overwriting `expectedPageUrl` with it would remove the
 * wrong-page check entirely, which is the objection `sameDocument`'s own comment raises.
 */
/** Where the last navigation resolved to, or null when nothing has navigated in this capture. */
export function lastResolvedPageUrl() {
  return captureUrls.resolved;
}

/**
 * End the capture's URL state -- BOTH values, in one call, because they share one lifetime.
 *
 * `captureWithNvda`'s `finally` calls this. It replaced `setExpectedPageUrl(null)` there, which cleared
 * half of the pair and left `resolvedPageUrl` holding the previous capture's landing URL for every
 * `pageTarget()` call until the next `navigateExisting` happened to run.
 */
export function endCaptureUrls() {
  navigations += 1; // a navigation still waiting belongs to the capture that ended, and records nothing
  captureUrls.expected = null;
  captureUrls.resolved = null;
}

/**
 * How long `Page.enable` gets to be answered before the navigation goes ahead without it. The renderer answers it and the browser
 * process answers `Page.navigate`, so sent together the new page can load before this socket is subscribed to page events (A11-924).
 * Bounded because a page stuck in a script or a dialog answers nothing, and can still be navigated away from.
 */
const PAGE_ENABLE_TIMEOUT_MS = 5_000;

/** How long a `Runtime.evaluate` on the navigation's own socket gets to be answered. */
const PAGE_READ_TIMEOUT_MS = 5_000;

/** Counts navigations and capture ends, so one that was abandoned cannot write into a later capture's state (A11-879). */
let navigations = 0;

/** @param {string} url */
export async function navigateExisting(url: string, timeoutMs: number = NAVIGATE_TIMEOUT_MS) {
  // FIRST STATEMENT, BEFORE `pageTarget()`, and the position is the whole fix.
  //
  // The reset used to sit below, inside the try, after the socket opened -- and its own comment named the
  // exact call it failed to protect: *"`pageTarget()` runs at the TOP of the next `navigateExisting`,
  // before that capture has navigated, so capture N+1 of page B would call `choosePageTarget(expectedUrl =
  // B, resolvedUrl = A)`"*. `pageTarget()` reads this module-level value on its way to `choosePageTarget`,
  // and it ran first. So the comment described the defect and the code was ordered the other way round:
  // a correct diagnosis one line above a statement placed where it could not act on it.
  //
  // THE FAILURE LOOKS LIKE SUCCESS, which is why nothing caught it. A stale `captureUrls.resolved` is a real
  // URL from the previous capture, so it does not throw and does not read as absent -- it makes
  // `choosePageTarget` accept the document the reused window is still showing as a legitimate match for
  // the page we are about to request. A11-1046 ends the browser after every capture, and the reset stays for a failed end.
  //
  // Reset before anything can read it: the value is then only ever "where THIS navigation landed", or
  // null. A statement's POSITION is the property here, and moving it back is a one-line edit that changes
  // nothing a type or a lint check can see.
  //
  // THIS COMMENT USED TO SAY `browser-session.test.ts` PINNED THAT, AND IT DID NOT (#71). Measured
  // 2026-09-09: moving the reset back inside the `try`, exactly where it used to be, failed none of that
  // file's 16 tests. A comment naming a guard that is not there is worse than no comment, because it
  // stops the next reader looking -- the shape #842 exists to catch, here in the file whose whole subject
  // is a guard. `resolved-page-url-reset.test.ts` pins it now, and that mutation is red.
  captureUrls.resolved = null;
  const mine = ++navigations;
  const target = await pageTarget();
  const socket = openCdpSocket(target.webSocketDebuggerUrl);
  // THE BRACKETS ARE THE MECHANISM. Collection starts before `Page.navigate` is sent and the resolved URL
  // is taken no later than its `loadEventFired` -- outside that window a `frameNavigated` is just the
  // browser reporting where a target sits, which is the value `sameDocument`'s comment refuses to trust.
  // Rooted inside it, the chain is the redirect trail of a navigation we ourselves caused.
  const events: { method?: string; params?: { frameId?: string; frame?: { url?: string; parentId?: string; }; }; }[] = [];
  // Deaf until `Page.navigate` is about to be sent: a load event heard before that belongs to the page being left.
  let forwardToLoadWait: (message: (typeof events)[number]) => void = () => undefined;
  socket.addEventListener("message", (event) => {
    try {
      const message = JSON.parse(String(event.data));
      events.push(message);
      forwardToLoadWait(message);
    } catch (error) {
      void error; // not a frame we can read; the resolver treats absence as "no redirect seen"
    }
  });
  const closed = rejectsWhenClosed(socket);
  try {
    await once(socket, "open", CDP_READY_TIMEOUT_MS);
    // The reset that used to be here is now the first statement of this function -- see the comment
    // there. `resolvedNavigationUrl` returns the REQUESTED url when nothing redirected, so this value
    // never becomes null on its own: after a capture of page A it holds A until something clears it.
    await Promise.race([enablePageEvents(socket), closed]);
    // The wait above can outlast the capture, and the window it would re-point is then the next capture's.
    if (mine !== navigations) throw new Error("CDP: the navigation was abandoned before it was sent");
    // A11-726: `Page.loadEventFired` alone never comes for a page whose blocked navigation cancelled it; see navigation-load.ts.
    let frameId: (id: string | null) => void = () => undefined;
    const navigatedFrameId = new Promise<string | null>((resolve) => { frameId = resolve; });
    const loaded = waitForNavigationLoaded({
      socket: { onMessage: (listener) => { forwardToLoadWait = listener; } },
      navigatedFrameId,
      readDocument: async () => {
        const read = await evaluateOn(socket, 3, "({ readyState: document.readyState, href: location.href })");
        return { readyState: read?.readyState ?? null, href: read?.href ?? null };
      },
      requested: url,
      timeoutMs,
    });
    loaded.catch(() => undefined); // surfaced by the await below; a send that throws first must not leave it unhandled
    events.length = 0; // the redirect trail and the load that ends it are this navigation's only
    // A11-1120: listening from here, so a crash is this navigation's and not the page being left.
    const crashed = rejectsWhenCrashed(socket);
    socket.send(JSON.stringify({ id: 2, method: "Page.navigate", params: { url } }));
    waitForResult(socket, 2, timeoutMs).then((r) => frameId(r?.frameId ?? null), () => frameId(null));
    const resolveUrl = () => {
      if (mine === navigations) captureUrls.resolved = resolvedNavigationUrl({ events, requested: url }).url;
    };
    try {
      const { loadedBy } = await Promise.race([loaded, closed, crashed]);
      resolveUrl();
      return { loadedBy };
    } catch (error) {
      if (!(error instanceof NavigationLoadTimeout)) throw error;
      // A11-879: a refused navigation is not a slow page. A missing reply can be one: Chromium replies only when the server does.
      const replyTo = (id: number) => (events as { id?: number; error?: { message?: string } }[]).find((e) => e.id === id);
      const refusal = replyTo(2)?.error;
      if (refusal) throw new Error(`CDP: the browser refused Page.navigate: ${refusal.message}`, { cause: error });
      resolveUrl();
      // A11-1073: a late picture leaves a page to read; HTML that has not arrived does not.
      const read = evaluateOn(socket, 4, withRealTimers(pageContentExpression(RENDERED_SOURCE)));
      const held = await Promise.race([read, closed, crashed]);
      // A11-1120: `held` is null for an error reply too, so silence is read from the messages. An unreadable answer rethrows the timeout.
      if (!replyTo(4)) throw neverAnswered(error, { navigateReplied: replyTo(2) !== undefined });
      const why = whyNeverDrew(readPageContentAnswer(held));
      if (why) throw captureFault(FAULT.PAGE_NEVER_DREW, `${error.message}: the page never drew, ${why}`, { cause: error });
      throw error;
    }
  } finally {
    try {
      socket.close();
    } catch (error) {
      // A socket that will not close is not a failed capture; the navigate already happened.
      void error;
    }
  }
}

/** A11-1120. Chromium holds a read while a navigation is pending, so the reply to `Page.navigate` says which silence this is. */
function neverAnswered(timeout: NavigationLoadTimeout, { navigateReplied }: { navigateReplied: boolean }): Error {
  const said = navigateReplied
    ? `its document was reached, and then its renderer gave no reply for ${PAGE_READ_TIMEOUT_MS / 1000} s`
    : "the server had not answered the request for it";
  const fault = captureFault(FAULT.PAGE_NEVER_ANSWERED, `${timeout.message}: the page never answered: ${said}`, { cause: timeout });
  // With no reply to `Page.navigate` nothing has replaced the document that was there; a reload can go on with it.
  return navigateReplied ? fault : Object.assign(fault, { documentKept: true });
}

/** What the browser says is on the capture's page (A11-1076), or `null` when it cannot say. */
export async function readPageContent(): Promise<PageContent | null> {
  return readPageContentAnswer((await evaluateOnPageTarget(pageContentExpression(RENDERED_SOURCE))).value);
}

/**
 * Landmark roles, per ARIA. `region` is deliberately conditional -- see `censusFromAXTree`.
 */
const LANDMARK_ROLES = ["main", "navigation", "banner", "contentinfo", "complementary", "search", "form", "region"];

/**
 * NVDA'S OWN FORM-FIELD ALPHABET, which is not the DOM's.
 *
 * `dom.formField` counts `input, select, textarea, [role=textbox], [role=combobox]`, and that set is
 * correct for what it does -- it is 2.1.2's denominator of things a dialog can hold. It is the WRONG
 * oracle for `structure.formFields`, because NVDA's `f` quick-nav also walks buttons, checkboxes, radios,
 * sliders and switches. Comparing the sweep against the DOM count would report a phantom on every page
 * carrying a button: two alphabets compared as one, which is the defect `capture-integrity-plan` is about
 * and which this file has already paid for twice (U+FFFC, U+E604).
 *
 * So the oracle is counted HERE, from the accessibility tree, over the roles NVDA actually visits.
 * Deliberately a separate bucket from `dom.formField` rather than a widening of it: that count is load
 * bearing for 2.1.2 and changing it would move a denominator this is not about.
 *
 * ## #844: THIS LIST IS NOT THE FIRST PROBLEM, AND WIDENING IT IS AIMED THE WRONG WAY
 *
 * #800 asked whether IKEA serves 265 form controls or the sweep walks more than is there, and the obvious
 * reading was that this bucket is too narrow. **Measured on the first captures to carry
 * `structureCensus.readAt` (#854), it is not.** The DOM census sitting beside this one is the
 * discriminator:
 *
 *     capture       DOM formField    AX formControl    sweep found    heading ratio
 *     ikea                     51               136            270             1.16
 *     salesforce                7                18             27             1.11
 *     tfl                    1392                15             34             1.00
 *     w3.org                   15                15             15             1.00
 *
 * **On ikea and salesforce this bucket is already WIDER than the DOM's form elements** — 136 against 51.
 * Widening it moves the denominator further from the page, not closer, so the row's first option is
 * refused by measurement rather than by preference.
 *
 * **And the moment comes first, which is why no correction to this list could have settled it.** The
 * census is read at 28–67 s; `formField` walks at 37–280 s and activates every control it finds while it
 * walks. `heading` is the control — no `onItem`, and a heading is a heading to every instrument — and its
 * ratio is exactly 1 on w3.org and tfl while `formField` reads 2.27 on tfl. **A gap that survives a
 * still page is not the page changing, and it is not this list being short.**
 *
 * **The decision, recorded here because this is where the next reader will come looking:** neither
 * widening this list (option 1, refuted above) nor a per-role breakdown (option 2, which costs nothing
 * and attributes nothing) answers the question. **Only recording the role each announcement came from can
 * tell a narrow bucket from a growing page**, because only that compares the two bucket by bucket. That is
 * its own row and it is the successor to this one.
 *
 * Until then `sweep-vs-census.mjs` issues no verdict from a comparison the `heading` control has not
 * cleared, which is #844's acceptance 2 and 4.
 */
const FORM_CONTROL_ROLES: string[] = [
  "textbox", "searchbox", "combobox", "listbox", "checkbox", "radio", "switch",
  "slider", "spinbutton", "button", "menuitemcheckbox", "menuitemradio",
];

/**
 * Role -> which sweep it belongs to. A lookup rather than a branch chain: the chain put this function
 * over the complexity gate, and naming the mapping once is clearer than restating it in `else if`s.
 */
const ROLE_BUCKET: Map<string, string> = new Map([
  ["heading", "heading"], ["link", "link"],
  ["image", "graphic"], ["img", "graphic"], ["graphics-document", "graphic"],
  ...FORM_CONTROL_ROLES.map((role): [string, string] => [role, "formControl"]),
  ...LANDMARK_ROLES.map((role): [string, string] => [role, "landmark"]),
]);

/**
 * Which bucket this node counts toward, and whether it is nameless — or null when it counts toward none.
 *
 * Split out of `censusFromAXTree` because the two jobs are separable: this one classifies a single node,
 * the caller accumulates. It also put the census over the complexity gate, and the honest fix for that is a
 * named function rather than a bigger limit.
 */
/**
 * Is this AX node CSS-generated content rather than an element on the page?
 *
 * `Accessibility.getFullAXTree` gives every DOM-backed node a `backendDOMNodeId`; generated content -- a
 * `<::marker>` bullet, a `::before` with `content:` -- has none, and a negative synthetic `nodeId` instead.
 * Named because the absent field is a CDP implementation detail and "generated content" is the thing being
 * decided; `classifyAXNode` explains WHY it must not be counted.
 */
/** @param {Record<string, any>} node */
function isGeneratedContent(node: Record<string, Untyped>) {
  return node.backendDOMNodeId == null;
}

/**
 * Count an unnamed graphic AND record what was counted — "a count is where an investigation stops".
 *
 * Added 2026-09-04, and it cost a blocked pipeline to learn. `rules-real-pages` refused a run with one new
 * 1.1.1 finding on cqc.org.uk, `graphicUnnamed=2`, and its own output says "Read the evidence for each
 * before doing anything else". There was no evidence: the capture held the NUMBER and nothing about the
 * two nodes, so neither it nor the live page could separate the rule's three causes. The live page cannot
 * in principle — these are sites their publishers edit, so the page today is not the page captured.
 *
 * `ancestorName` is the field that decides the question the finding raises. 1.1.1's Controls/Input
 * exception says "If non-text content is a control or accepts user input, then it has a NAME that
 * describes its purpose", so an image inside a NAMED control already conforms through that control's name
 * and counting it is a false positive — while an exposed unnamed image in NO control is a real finding.
 * Opposite responses, and the count could not tell them apart.
 *
 * Bounded at 12: a diagnostic on a page with hundreds of unnamed images must not become the cost of the
 * capture.
 *
 * @param {Record<string, any>} census @param {any} node @param {Map<string, any>} byId
 */
function recordUnnamedGraphic(census: Record<string, Untyped>, node: Untyped, byId: Map<string, Untyped>) {
  // WHICH NODE, not only where it sits (#1507). `nearestNamedAncestor` says what surrounds the graphic, and tfl's 1.1.1
  // referral (#1043) still could not be tied to an element. `backendDOMNodeId` is the id Chromium's DOM domain answers
  // to -- `null`, never absent, on generated content, which has none. `element` stays null until
  // `describeUnnamedGraphics` reads it, and on an exempted entry for good: the exception already discharged it.
  const found = { ...nearestNamedAncestor(node, byId), backendDOMNodeId: node?.backendDOMNodeId ?? null, element: null };
  // 1.1.1'S CONTROLS/INPUT EXCEPTION, enforced 2026-09-04 rather than merely documented.
  //
  //   "If non-text content is a control or accepts user input, then it has a NAME that describes its
  //    purpose."
  //
  // An image inside a NAMED control already satisfies 1.1.1 through that control's name -- `name` is
  // defined as "text by which software can identify a component within web content to the user", which
  // the image itself need not carry. Counting it is a false positive, and it WAS one: `rules-real-pages`
  // refused two verdict runs on `1.1.1 cqc.org.uk/search/all?query=hospital`, and the capture's own
  // detail says both nameless images sit inside a link named "The Care Quality Commission" -- the site's
  // logo, marked up exactly as it should be.
  //
  // The criterion audit predicted this class from reading the text, hours before an instance arrived. The
  // instance is what let it be FIXED rather than argued: a count could not tell "inside a named control"
  // from "in no control at all", and those need opposite responses.
  //
  // NOT a blanket ancestor test. Only a CONTROL's name discharges the requirement, because that is what
  // the exception says -- an image inside a named `region` or `article` is still an unnamed image the
  // user meets, and is still a finding.
  //
  // `controlRole`/`controlName`, not `ancestorName`/`CONTROL_ROLES.has(ancestorRole)` -- see
  // `nearestNamedAncestor`'s own comment for why the old proxy under-exempted through a named non-control
  // wrapper. The two fields answer the exception's actual question: is there a control ancestor, and is
  // THAT one named.
  if (found.controlRole && found.controlName) {
    // THE EXEMPTED POPULATION, MADE VISIBLE. Added 2026-09-06 for the same reason `graphicUnnamedDetail`
    // was: an image that is correctly exempted left no record at all, so a 92-page search of the
    // ALTERNATIVE (the finding side) could confirm "none of these 19 exhibit the shape" but could not
    // examine the population where the shape would actually hide -- an exemption firing on the WRONG
    // ancestor is invisible unless the exemption itself says which ancestor it used. Bounded for the same
    // reason its sibling is: a page with hundreds of exempted icons must not become the cost of the capture.
    if (census.graphicExemptedDetail.length < 12) census.graphicExemptedDetail.push(found);
    census.graphicExempted += 1;
    return;
  }
  census.graphicUnnamed += 1;
  if (census.graphicUnnamedDetail.length < 12) census.graphicUnnamedDetail.push(found);
}

/**
 * Roles whose accessible NAME can discharge 1.1.1 for an image inside them.
 *
 * The criterion's exception is "if non-text content is a CONTROL or ACCEPTS USER INPUT", so this is the
 * set of things a user operates -- not every named ancestor. A named `region` or `figure` wrapping a
 * nameless image leaves the image unidentifiable, which is the finding rather than an exception to it.
 */
const CONTROL_ROLES = new Set([
  "link", "button", "checkbox", "radio", "menuitem", "menuitemcheckbox", "menuitemradio",
  "option", "tab", "switch", "textbox", "combobox", "searchbox", "slider", "spinbutton",
  "treeitem", "disclosuretriangle",
]);

/**
 * Fold one ancestor into the two answers being tracked, WITHOUT overwriting one already settled -- each
 * answer is "the FIRST time this became true, walking outward", so a later, more distant ancestor must
 * never replace an earlier one. Split out of `nearestNamedAncestor` purely to keep that function's
 * complexity under gate: two independent trackers updated per step is what pushed it over, not a second
 * concept -- this is the exact same per-ancestor decision, written out where it can be named.
 *
 * @param {{ ancestorName: string|null, ancestorRole: string|null, controlRole: string|null,
 *           controlName: string|null }} found
 * @param {any} ancestor
 */
function noteAncestor(found: {
        ancestorName: string | null; ancestorRole: string | null; controlRole: string | null;
        controlName: string | null;
    }, ancestor: Untyped) {
  const name = String(ancestor.name?.value ?? "").trim();
  const role = String(ancestor.role?.value ?? "").toLowerCase();
  if (found.ancestorName === null && name) {
    found.ancestorName = name.slice(0, 60);
    found.ancestorRole = role;
  }
  if (found.controlRole === null && CONTROL_ROLES.has(role)) {
    found.controlRole = role;
    found.controlName = name ? name.slice(0, 60) : null;
  }
  return found;
}

/**
 * The closest ancestor of an unnamed node that HAS a name, AND separately the closest ancestor whose ROLE
 * is a CONTROL — the exception's own question, asked directly rather than through the "nearest named
 * ancestor happens to be a control" proxy that used to be the only thing computed here.
 *
 * FOUND BY REVIEW, 2026-09-06 (`docs/backlog.md`): the proxy stops the walk at the FIRST named ancestor,
 * whatever its role. An intermediate named NON-control wrapper -- a `<div aria-label="...">` unrelated to
 * the image, which a component library adds routinely -- stops it there, the role test then fails against
 * a node that was never the control the exception is asking about, and a genuinely conforming image (a
 * NAMED control sits further out) is counted as a 1.1.1 finding. **A search of 92 real pages found 19
 * candidate instances and confirmed none exhibited the shape** -- every one has `ancestorRole` `rootwebarea`
 * or `main`, meaning the walk found no named ancestor at all before the document root, so there was no
 * intermediate wrapper to stop at early. Unconfirmed, not refuted: an image that WAS correctly exempted
 * never reaches `graphicUnnamedDetail`, so the exemption's own ancestor chains were the unexamined
 * population -- which is exactly why `graphicExemptedDetail` exists now, on the exempted side.
 *
 * ONE BOUNDED WALK, not two, and not a rename: both questions read the SAME ancestor chain, so tracking
 * both trackers in one pass costs nothing extra and stopping only once BOTH are settled preserves the one
 * safety property that matters -- a malformed tree with a parent cycle cannot hang the capture. Splitting
 * this into a second function would walk the identical chain twice for every unnamed image, for no reader
 * benefit; the function still answers "what's the nearest named ancestor" as its name says, and now ALSO
 * answers the question the exception actually poses.
 *
 * `controlRole` stops at the FIRST ancestor whose role is a control, whether or not it is named --
 * deliberately not the first NAMED control further out. Nested interactive roles are not a shape this
 * exception's wording anticipates ("the content"), and an image belongs to the control it is nearest to;
 * asking whether a farther, unrelated control happens to be named would answer a different question than
 * the one the exception poses about THIS image.
 *
 * Returns the node's own role either way, so a graphic with no named ancestor and no control ancestor at
 * all is still identifiable as "an exposed unnamed image in no control", a real 1.1.1 finding.
 *
 * @param {any} node @param {Map<string, any>} byId
 */
function nearestNamedAncestor(node: Untyped, byId: Map<string, Untyped>) {
  const role = String(node?.role?.value ?? "").toLowerCase();
  // An ABSENT parentId is not a lookup key. Same reason as the map above: `String(undefined)` would find
  // whatever happened to be stored under "undefined".
  let current = node?.parentId == null ? undefined : byId.get(String(node.parentId));
  /** @type {{ ancestorName: string|null, ancestorRole: string|null, controlRole: string|null,
   *           controlName: string|null }} */
  let found: {
      ancestorName: string | null; ancestorRole: string | null; controlRole: string | null;
      controlName: string | null;
  } = { ancestorName: null, ancestorRole: null, controlRole: null, controlName: null };
  // Bounded rather than `while (current)`: a malformed tree with a parent cycle would hang the capture,
  // and this runs inside a page evaluation with no timeout of its own.
  for (let depth = 0; current && depth < 25; depth += 1) {
    found = noteAncestor(found, current);
    // BOTH SETTLED IS THE ONLY EARLY EXIT -- stopping on `ancestorName` alone, as the old walk did, is
    // exactly the defect this rewrite fixes: a named non-control wrapper must not end the search for a
    // control further out.
    if (found.ancestorName !== null && found.controlRole !== null) break;
    current = current.parentId == null ? undefined : byId.get(String(current.parentId));
  }
  return { role, ...found };
}

/** @param {Record<string, any> | null} node */
function classifyAXNode(node: Record<string, Untyped> | null) {
  // Ignored nodes are not in the tree a screen reader walks, so counting them would make the oracle demand
  // elements NVDA could never announce -- a guard that cries wolf gets removed, not heeded.
  if (!node || node.ignored) return null;
  const role = String(node.role?.value ?? "").toLowerCase();
  const named = String(node.name?.value ?? "").trim();
  const bucket = ROLE_BUCKET.get(role);
  // An unnamed `region` is NOT a landmark: ARIA requires an accessible name for `role="region"` to be
  // exposed as one, and NVDA agrees -- named regions are announced ("Latest news, region") while a bare
  // `<section>` is not. Counting them would invent landmarks the page does not have.
  if (bucket === "landmark" && role === "region" && !named) return { named, bucket: null };
  // GENERATED content is not page content, and a CSS bullet is the case that proves it. Chromium exposes a
  // `list-style-image` marker as role=image with a NEGATIVE synthetic nodeId, no properties and no
  // `backendDOMNodeId`, parented to the `<::marker>` pseudo-element. Two of those made this oracle report
  // two unnamed graphics on the W3C BAD "after" pages -- which W3C publishes as fully WCAG 2.0 AA
  // conformant -- and `addUnnamedGraphics` turns that count straight into a 1.1.1 accusation.
  //
  // Note what this was NOT: the four decorative `alt=""` images on that page were ignored by Chromium
  // correctly all along, exactly as the comment below says. 6 real images plus 2 bullets is the 8 the
  // census reported, so the count was never about the `alt=""` images at all.
  //
  // Same reasoning as the `ignored` check above: quick navigation cannot visit a bullet, so demanding the
  // sweep find one makes the oracle cry wolf. Measured over four real pages -- unnamed images fell 2 -> 0
  // on `after/home`, 2 -> 0 on `after/survey`, and stayed at ALL 33 on `before/home`, the inaccessible
  // demo, because every real `<img>` carries a `backendDOMNodeId`.
  //
  // If some future Chromium omitted that field for real elements the oracle would UNDER-count, losing a
  // possible finding rather than inventing one. For an accessibility tool that is the correct direction to
  // fail in, and it is the same tradeoff the scorer's abstention makes.
  //
  // Deliberately `bucket: null` rather than `null`: NVDA does announce generated TEXT, and the truncation
  // detector needs every name a capture can produce.
  if (isGeneratedContent(node)) return { named, bucket: null };
  return { named, bucket: bucket ?? null };
}

/**
 * Ask Chromium to bring its own window to the front, over the DevTools Protocol.
 *
 * This is the cheap answer to the phase that has cost the most: `windowsActivate` was ~10 s of a ~25 s capture
 * and did not finish at all on a heavy real website. Every other route goes outside the browser and pays for
 * it — guidepup shells out to `cscript`, which runs a WMI `Win32_Process LIKE '%msedge.exe%'` scan and a nested
 * PowerShell; a hand-rolled `SetForegroundWindow` still needs an `Add-Type` C# compile, which timed out at 15 s
 * on a loaded guest. `Page.bringToFront` asks the process that owns the window, through a socket that is
 * already how this worker drives the browser, and costs one round trip.
 *
 * It is not a complete replacement: it cannot LAUNCH a browser, and Windows can still refuse the foreground,
 * so the callers keep their fallbacks. But it is the right thing to try first, and on the path that matters —
 * a window that already exists — it is the only route that does not enumerate something.
 *
 * @returns {Promise<{ok: boolean, reason?: string}>}
 */
export async function bringPageToFront(): Promise<{ ok: boolean; reason?: string; }> {
  let socket;
  try {
    const target = await pageTarget();
    socket = openCdpSocket(target.webSocketDebuggerUrl);
    await once(socket, "open", CDP_READY_TIMEOUT_MS);
    const done = waitForResult(socket, 1, CDP_READY_TIMEOUT_MS);
    socket.send(JSON.stringify({ id: 1, method: "Page.bringToFront" }));
    // A resolved round trip is the confirmation. `waitForResult` rejects on a CDP error frame, so a refusal
    // arrives here as a throw rather than as a quiet success — the distinction this project keeps having to
    // relearn about verifications that share a failure mode with the action.
    await done;
    return { ok: true };
  } catch (error) {
    return { ok: false, reason: error instanceof Error ? error.message : String(error) };
  } finally {
    try {
      socket?.close();
    } catch (error) {
      // A socket that will not close is not a failed activation; the request already went.
      void error;
    }
  }
}

/**
 * How many structural elements does the PAGE actually expose?
 *
 * This is a completeness ORACLE, never evidence. The distinction is the whole design: what a screen
 * reader announced is the evidence, and `docs/local-model.md` forbids the accessibility tree as a model
 * feature. But a sweep that under-reports is indistinguishable from a page that has nothing -- and that
 * is exactly the defect this exists to catch. `structure.landmarks` misses a `<main>` wrapping the page
 * on 2,063 of 2,064 corpus captures, because quick navigation cannot reach a landmark containing the
 * caret, and nothing could see it.
 *
 * Asking Chromium costs one CDP call on a socket that is already open: milliseconds, no keystrokes, no
 * modal dialog. The alternative -- reading NVDA's own Elements List -- is authoritative but costs ~11s
 * per capture for landmarks alone, because every keystroke waits on guidepup's 1s speech-quiet
 * debounce. At 2,122 captures that is the difference between a verification you run always and one you
 * can never afford.
 */
/**
 * @param {(Record<string, any> | null)[] | null | undefined} nodes
 *   NULL ENTRIES ARE EXPECTED. `ax-census.test.ts` passes `[null, {}]` deliberately -- 'the oracle must
 *   never be the reason a capture fails' -- so a type refusing them would describe a stricter function
 *   than the one that exists, and than the one the pipeline needs.
 */
export function censusFromAXTree(nodes: (Record<string, Untyped> | null)[] | null | undefined) {
  // `graphicUnnamed` is the count of images the page exposes with NO accessible name, and it is a finding
  // the announcements cannot reach on their own. Quick navigation skips a wholly nameless graphic: on
  // pages whose images at least have a filename NVDA says "Unlabeled graphic" and the sweep records it,
  // but for an `<img>` with no alt and a `data:` URI there is nothing to say and the sweep walks past.
  // Measured on the eval fixtures — tree 2 graphics / sweep 1, tree 1 / sweep 0, tree 3 / sweep 2 — which
  // is three 1.1.1 failures the layer could see and did not.
  //
  // Safe as a signal because of TWO guards in `classifyAXNode`, and removing either one turns this counter
  // into a false accusation. Ignored nodes are skipped, so Chromium's decorative `alt=""` images never reach
  // it; GENERATED nodes are skipped, so a CSS `list-style-image` bullet does not either -- that one was
  // found by this counter reporting two unnamed graphics on a page W3C publishes as fully AA conformant.
  // What is left is a non-ignored graphic on the page with no name: an image a screen-reader user meets and
  // cannot identify.
  // TYPED, because `names: []` infers `never[]` and every push of a real name is then an error -- and
  // the bucket increment below indexes this object by a role string. The names array is the truncation
  // detector's input, so an empty inferred type would have made the one field added for that unusable.
  // Every node by id, so an unnamed graphic can be walked back up to the control that names it. Built once
  // rather than searched per node: the tree runs to thousands on a real page.
  //
  // ABOVE the census's `@type` annotation, not between it and the `const` — putting a declaration there
  // orphans the annotation onto the wrong binding, which is the same slip made three times in one session
  // on `export-screenreader-dataset.mjs` and caught here by `tsc` rather than by reading.
  /** @type {Map<string, any>} */
  // ONLY nodes with a real id, and the omission was a live bug for an hour. `String(undefined)` is the
  // string "undefined", so every node lacking a `nodeId` collided on one key and the last one won — then
  // an image with no `parentId` looked it up and was ADOPTED by an unrelated node. In the test fixture
  // that made a nameless image the child of a named link, so the Controls/Input exception fired and the
  // count went to zero. Absent read as a value, which is this repo's oldest defect.
  const byId: Map<string, Untyped> = new Map((nodes ?? [])
    .filter((n: Untyped) => n?.nodeId != null)
    .map((n: Untyped) => [String(n.nodeId), n]));
  /** @type {{ landmark: number, heading: number, link: number, graphic: number,
   *           graphicUnnamed: number, graphicUnnamedDetail: object[],
   *           graphicExempted: number, graphicExemptedDetail: object[], names: string[] }
   *           & Record<string, any>} */
  // EVERY BUCKET NEEDS A TOP-LEVEL COUNTER, because the loop below does `census[bucket] += 1`. Adding
  // `formControl` to ROLE_BUCKET without one made that `undefined + 1` -> NaN, which `JSON.stringify`
  // writes as `null` — so a capture reported `"formControl": null` and it read as "not measured" rather
  // than as arithmetic on an absent field. Found on the first real capture after the deploy, not by a
  // test: the tests asserted the fields they knew about, and an assertion on named fields cannot see a
  // field that was ADDED. Same lesson as `browser-args.test.ts` asserting the whole command line.
  const census: {
      landmark: number; heading: number; link: number; graphic: number;
      graphicUnnamed: number; graphicUnnamedDetail: object[];
      graphicExempted: number; graphicExemptedDetail: object[]; names: string[];
  } & Record<string, Untyped> = { landmark: 0, heading: 0, link: 0, graphic: 0, formControl: 0, graphicUnnamed: 0,
    graphicUnnamedDetail: [], graphicExempted: 0, graphicExemptedDetail: [], names: [],
    // DISTINCT NAMES PER TYPE, because the raw element count is not comparable with what the sweep
    // produces and the cross-check was comparing them anyway.
    //
    // `collectPhrase` DEDUPES: an announcement already seen is dropped, so `structure.links` is a list of
    // DISTINCT announcements. The census counts ELEMENTS. On real pages those are wildly different
    // quantities — measured 2026-08-29 across 106 real captures, 75% of named elements share a name with
    // another element and 100% of pages carry at least one duplicate; ico.org.uk has 15,081 duplicates
    // among 15,356 names. So the sweep read 0.24 of the element count and the cross-check called that a
    // defect on 97% of pages.
    //
    // Against DISTINCT names the ratio is 0.49 — still a real shortfall, and now a comparison of two
    // things that are supposed to be equal. Half the "97% disagreement" was definitional and half is the
    // finding; before this they were indistinguishable.
    distinct: { landmark: 0, heading: 0, link: 0, graphic: 0, formControl: 0 } };
  const seenByType: Record<string, Set<string>> = { landmark: new Set(), heading: new Set(), link: new Set(), graphic: new Set(),
    formControl: new Set() };
  for (const node of nodes ?? []) {
    const classified = classifyAXNode(node);
    if (!classified) continue;
    // Collect the name from EVERY named node, before the role bucketing, because names serve a different
    // purpose from counts. The counts are compared against specific sweeps, so they only cover the roles
    // those sweeps walk; the names exist to catch a TRUNCATED announcement and must therefore cover
    // everything a capture can announce. Restricting them to the bucketed roles left the detector unable to
    // see the case it was built for: a button announced as "o", whose real name was not in the list because
    // `button` is not a bucketed role.
    if (classified.named) census.names.push(classified.named);
    if (!classified.bucket) continue;
    census[classified.bucket] += 1;
    // An UNNAMED element has no name to be distinct from, and the sweep still announces it — so it counts
    // once per element rather than being collapsed. Treating unnamed elements as one would under-count the
    // very thing 1.1.1 and 4.1.2 are about.
    if (classified.named) seenByType[classified.bucket]?.add(classified.named);
    else if (classified.bucket in seenByType) census.distinct[classified.bucket] += 1;
    if (classified.bucket === "graphic" && !classified.named) recordUnnamedGraphic(census, node, byId);
  }
  for (const type of Object.keys(seenByType)) census.distinct[type] += seenByType[type].size;
  return census;
}

/**
 * Announcements whose name looks like a TRUNCATED version of a real accessible name.
 *
 * A proper-prefix match is the signature: "o" against "Open account search". Requiring a proper prefix
 * rather than any substring keeps this from firing on the ordinary case where NVDA announces a shortened
 * or differently-punctuated form -- it only fires when what we heard is the START of a real name and
 * stops short, which is exactly what a partial phrase looks like.
 */
/**
 * @param {string[]} spoken
 * @param {string[] | null | undefined} names
 */
export function truncatedAnnouncements(spoken: string[], names: string[] | null | undefined) {
  const real = (names ?? []).map((n) => n.toLowerCase());
  const suspect = [];
  for (const phrase of spoken ?? []) {
    // The announced NAME is what precedes the role, e.g. "o, button" -> "o".
    const heard = String(phrase).split(",")[0].trim().toLowerCase();
    if (!heard) continue;
    // An exact match is fine, however short: a control genuinely named "o" is not a truncation.
    if (real.includes(heard)) continue;
    const longer = real.find((n) => n.startsWith(`${heard} `) || n.startsWith(heard) && n.length > heard.length);
    if (longer) suspect.push({ heard: String(phrase), name: longer });
  }
  return suspect;
}

/**
 * How a graphic is written for a READER to find it on the page: its tag, its source file and its first class, as in
 * "img logo.png .brand".
 *
 * ONE FORMAT FOR BOTH CENSUSES, STATED ONCE (#1507). The DOM census lists unnamed graphics this way, and each
 * `graphicUnnamedDetail` entry of the tree census now carries the same string, so the two can be matched by eye.
 * `DOM_CENSUS_EXPRESSION` embeds THIS FUNCTION'S OWN SOURCE, so the page cannot drift from the worker.
 *
 * Because it is serialised into the page, its body must stay self-contained: no closure, no import, no backtick (one
 * would end the expression's template literal), and no named inner function -- a test runner that keeps names wraps
 * those in a helper the page does not have. Plain split, not a regex, for the escape reason the DOM census gave.
 *
 * @param {{ tag: string, src: string | null, className: string | null }} element
 * @returns {string}
 */
export function describeElement({ tag, src, className }: { tag: string; src: string | null; className: string | null; }): string {
  const file = src ? src.split("?")[0].split("/").pop() : "";
  const cls = (className || "").trim().split(" ").filter(Boolean)[0];
  return [String(tag).toLowerCase(), file, cls ? "." + cls : ""].filter(Boolean).join(" ").slice(0, 80);
}

/**
 * One attribute from `DOM.Node.attributes`, which CDP sends as a flat `[name1, value1, name2, value2]` array.
 * @param {string[] | undefined} attributes @param {string} name
 * @returns {string | null}
 */
function attributeOf(attributes: string[] | undefined, name: string): string | null {
  const list = attributes ?? [];
  for (let i = 0; i + 1 < list.length; i += 2) if (list[i] === name) return list[i + 1];
  return null;
}

/**
 * Describe each unnamed graphic the tree census recorded, by asking Chromium which DOM node backs it (#1507).
 *
 * WHY THE TREE CANNOT SAY. An AX node carries a role, a name (empty, for these) and `backendDOMNodeId`, and nothing a
 * reader can find on a page. `DOM.describeNode` answers from that id with the tag and attributes. Its protocol
 * description: "does not require domain to be enabled. Does not start tracking any objects" -- a read that changes
 * nothing on the page.
 *
 * BOUNDED BY THE DETAIL'S OWN CAP OF 12, and sent together rather than in turn, because this census also runs at each
 * stop of the focus-reveal walk. A node with no id (generated content) is not asked about. A node gone by the time it
 * is asked, or any CDP error, leaves `element` null and records `elementError` -- never a reason the census fails.
 *
 * @param {Record<string, any>} census
 * @param {(method: string, params: Record<string, unknown>) => Promise<any>} call one CDP request, resolving its result
 */
export async function describeUnnamedGraphics(census: Record<string, Untyped>, call: (method: string, params: Record<string, unknown>) => Promise<Untyped>) {
  const detail: Record<string, Untyped>[] = Array.isArray(census.graphicUnnamedDetail) ? census.graphicUnnamedDetail : [];
  await Promise.all(detail.filter((entry) => entry.backendDOMNodeId != null).map(async (entry) => {
    try {
      const node = (await call("DOM.describeNode", { backendNodeId: entry.backendDOMNodeId }))?.node;
      if (!node) throw new Error("DOM.describeNode answered without a node");
      entry.element = describeElement({ tag: node.nodeName ?? "",
        src: attributeOf(node.attributes, "src"), className: attributeOf(node.attributes, "class") });
    } catch (error) {
      entry.elementError = (error instanceof Error ? error.message : String(error)).slice(0, 120);
    }
  }));
}

/**
 * Numbered CDP requests on an open socket, after the census's own request (id 1), each resolving its result.
 * @param {WebSocket} socket
 * @returns {(method: string, params: Record<string, unknown>) => Promise<any>}
 */
function cdpCaller(socket: WebSocket): (method: string, params: Record<string, unknown>) => Promise<Untyped> {
  let lastId = 1;
  return (method, params) => {
    lastId += 1;
    const reply = waitForResult(socket, lastId, DESCRIBE_NODE_TIMEOUT_MS);
    socket.send(JSON.stringify({ id: lastId, method, params }));
    return reply;
  };
}

/**
 * Fetch the census from the live page over the already-open DevTools socket.
 *
 * Returns null rather than throwing: this is a diagnostic, and a capture must never fail because an
 * oracle was unavailable. A null census means "not checked", which `crossCheckStructure` treats as
 * unverified rather than as agreement.
 */
export async function structuralCensus() {
  try {
    const target = await pageTarget();
    const socket = openCdpSocket(target.webSocketDebuggerUrl);
    try {
      await once(socket, "open", CDP_READY_TIMEOUT_MS);
      const result = waitForResult(socket, 1, AX_TREE_TIMEOUT_MS);
      socket.send(JSON.stringify({ id: 1, method: "Accessibility.getFullAXTree" }));
      // targetMatch travels WITH the census it describes, not beside it in a second field nobody joins --
      // the fact-stated-twice shape this repo keeps paying for. "fallback" or "no-expected-url" does not
      // make the census wrong; it makes it a claim worth reading `docs/backlog.md`'s finding over before
      // trusting on a page where NOTHING else corroborates it.
      //
      // ASSIGNED, never spread. `censusFromAXTree`'s own `@type` is an intersection with
      // `Record<string, any>` so every reader of its result -- `distinct` among them -- keeps working;
      // `{...x, targetMatch}` computes a FRESH object type from only x's NAMED properties and silently
      // drops that index signature, which turned `census.distinct` into a type error two call sites away
      // in capture-core.ts for a census that still carries the field at runtime.
      const census = censusFromAXTree((await result)?.nodes);
      // #1507: say WHICH elements the unnamed graphics are, on this same socket -- see `describeUnnamedGraphics`.
      await describeUnnamedGraphics(census, cdpCaller(socket));
      census.targetMatch = target.targetMatch;
      // Travels beside `targetMatch` for the same reason: "fallback" alone cannot say whether it was
      // forced (a real second target, unconfirmed) or vacuous (one target, so it is also the only correct
      // answer). See the typedef on `choosePageTarget`.
      census.candidates = target.candidates;
      // AND WHICH ones, because the count alone stops an investigation rather than starting it -- see
      // `choosePageTarget`. Only recorded when the choice was actually ambiguous: on the ~55 pages where
      // one target existed the urls add nothing the census does not already carry in `targetUrl`.
      if (target.candidates > 1) census.candidateUrls = target.candidateUrls;
      // WHERE the target actually was, and what was wanted — so a fallback's REASON can be READ, not
      // guessed. `evaluateOnPageTarget` already carries `targetUrl` for the identical reason; this census
      // went without it, and a fallback read as "a real second CDP target existed" even when `candidates`
      // said there was only one. See `censusTargetIsSuspect` (`@a11ign/evidence`) for what reads
      // these two fields.
      census.targetUrl = target.url;
      census.expectedUrl = captureUrls.expected;
      return census;
    } finally {
      try { socket.close(); } catch (error) { void error; }
    }
  } catch (error) {
    return { error: (error as Error).message };
  }
}

/**
 * What the DOM contains, counted in the DOM — not in the accessibility tree.
 *
 * THE ONE MEASUREMENT THIS PROJECT DID NOT HAVE. Both existing structure sources are accessibility-layer:
 * the sweep is what NVDA reached, and `structuralCensus` is what Chromium EXPOSES. `crossCheckStructure`
 * compares those two, so it can catch a sweep that stopped early — and can say nothing whatever about
 * markup the tree never exposed.
 *
 * That gap has a cost and a name. On 2026-08-26 the Met Office warnings page captured as 27 announcements
 * with `census.heading = 0`, while its published HTML carries FORTY headings — and it was IMPOSSIBLE to
 * say whether this tool had failed to render the page or the page was failing to expose it. Those are
 * opposite verdicts: one is our defect, the other is a severe genuine finding of the kind this whole
 * project exists to make. The page had to be removed from the corpus because nobody could attribute it.
 *
 * With a DOM count beside the tree count the question answers itself:
 *
 *     dom.heading 0  tree.heading 0   the page did not render — our problem
 *     dom.heading 40 tree.heading 0   forty headings the tree cannot see — THEIR problem, and a finding
 *
 * ## What is counted, and what is deliberately not
 *
 * Only what the accessibility census also counts, so the two are comparable at all. Counting things the
 * tree has no notion of would produce a difference that means nothing.
 *
 * `alt=""` images are EXCLUDED, because Chromium marks a decorative image as ignored and the tree will
 * not count it either — including them would manufacture a permanent disagreement on correct pages. That
 * is the same reasoning `censusFromAXTree` documents for skipping ignored nodes.
 *
 * `aria-hidden` subtrees are excluded for the same reason: hidden from assistive technology by the
 * author's own instruction, so a tree that omits them is obeying, not failing.
 *
 * Returns null on any failure — this is a diagnostic and a capture must never fail because an oracle was
 * unavailable. Null reads as "not checked", never as "nothing there".
 */
export type NavigationOutcome = {
  status: number | null; type: string | null; url: string | null; unavailable?: string;
  responseEnd?: number; readyState?: string;
  /** Which tab was judged (A11-750): a pass against the wrong one of several page targets must not read as a real pass. */
  targetMatch?: string; targetUrl?: string | null;
};

/**
 * WHAT THE SERVER ACTUALLY ANSWERED -- determinism-plan D6.
 *
 * The browser's own error page is not the page under test, and this project has recorded it as evidence
 * about a site FOUR times: a gate before it shipped, two ad-hoc diagnostics, and `stability-gate`. Each
 * time the page server was not running, Edge served `ERR_CONNECTION_REFUSED`, and the capture came back
 * looking valid -- a title, a document, a readable transcript.
 *
 * A GUARD FOR THIS ALREADY EXISTED AND COULD NOT SEE IT. `BROWSER_ERROR_TITLE_RE` matches Chromium's error
 * PHRASES ("can't reach this page", "refused to connect"), but Chromium titles a network-error page with
 * the HOST -- so an unserved `http://<host>:3000/x` is titled with that bare host and matched nothing. The
 * capture read `"<host>, document, read only"` and passed. That is this repo's oldest lesson in a new
 * place: prefer the authoritative answer over an inference about behaviour. The title is a proxy for the
 * status; the status is the status.
 *
 * `responseStatus` on PerformanceNavigationTiming is the HTTP status of the MAIN document, and it is 0 when
 * there was no HTTP response at all -- which is exactly the connection-refused case. Read after the fact
 * from the page itself, so it works identically on both navigation paths: a reused window re-pointed with
 * `Page.navigate`, and a cold launch's navigation from a blank page. A remedy that reached
 * only the reuse path would be the shape this codebase pays for most often.
 *
 * @returns {Promise<{status: number|null, type: string|null, url: string|null, unavailable?: string}|null>}
 *   A null `status` means CDP could not answer, which is NOT a refusal -- see `assertPageWasServed`.
 *   `null` itself means the page has no navigation entry at all (`about:blank`), same treatment.
 */
export async function navigationOutcome(): Promise<NavigationOutcome | null> {
  try {
    const target = await pageTarget();
    const socket = openCdpSocket(target.webSocketDebuggerUrl);
    try {
      await once(socket, "open", CDP_READY_TIMEOUT_MS);
      const result = waitForResult(socket, 1, AX_TREE_TIMEOUT_MS);
      socket.send(JSON.stringify({
        id: 1,
        method: "Runtime.evaluate",
        params: { expression: NAVIGATION_OUTCOME_EXPRESSION, returnByValue: true },
      }));
      const value = (await result)?.result?.value;
      return value && typeof value === "object"
        ? { ...value, targetMatch: target.targetMatch, targetUrl: target.url ?? null } : null;
    } finally {
      try { socket.close(); } catch (error) { void error; }
    }
  } catch (error) {
    // CDP being unreachable is a different fault, reported elsewhere. Returning a status of null rather
    // than throwing keeps "the server said 404" and "we could not ask" distinguishable, which is the whole
    // point of the check -- but it must SAY which, or an unanswerable check and a clean one leave the same
    // silence. `unavailable` carries the reason into the capture's diagnostic, because a guard that stops
    // and explains nothing gets distrusted and then bypassed.
    return { status: null, type: null, url: null,
      unavailable: error instanceof Error ? error.message : String(error) };
  }
}

/**
 * `responseStatus` is Chromium 109+; `?? null` rather than a version check, so an older build reports
 * UNKNOWN instead of a misleading 0. Absence and zero are different answers here: 0 means the browser
 * tried and got no HTTP response, absence means this browser cannot say.
 */
export const NAVIGATION_OUTCOME_EXPRESSION = `(() => {
    const nav = performance.getEntriesByType("navigation")[0];
    if (!nav) return null;
    return {
      status: nav.responseStatus ?? null,
      type: nav.type ?? null,
      url: location.href,
      // WHETHER THERE IS ANYTHING TO JUDGE YET: responseStatus is 0 both when the server never
      // answered and when the response has not arrived, which are opposite conclusions. responseEnd
      // stays 0 until the response completes, so it is the only thing separating them.
      responseEnd: nav.responseEnd ?? 0,
      readyState: document.readyState,
    };
  })()`;

/**
 * IN THE PAGE A VISITOR MEETS, as the browser answers it, stated once (#1549, A11-848, A11-892): what Chromium's
 * accessibility tree holds, which is what NVDA has to find. One predicate for the heading and link counts and, with a box
 * added (`TAB_STOP_SOURCE`), the tab stops, so they cannot drift apart. A page-side arrow function: no closure and no
 * backtick.
 *
 * - An `[inert]` subtree is left out, which `checkVisibility` does not consider.
 * - `visibility: hidden` and `collapse` are left out: the tree does not hold them.
 * - `opacity: 0` is COUNTED, so no opacity option is passed: the tree holds it and Tab reaches it.
 * - `display: contents` has no box, so `checkVisibility` refuses it although its text is on screen. It is counted when it
 *   is visible and its content is laid out: the nearest ancestor with a box is rendered, and no closed `<details>` or
 *   unslotted shadow host stands between. `content-visibility: hidden` on that box hides the content, not the box.
 *   The box is asked without the visibility option: a visible child of a `visibility: hidden` parent is in the tree.
 *   Text of its own that has no rectangle is not laid out either: fallback content of `<progress>` or `<video>`, or a
 *   closed shadow host that does not slot it, neither of which the walk up can see.
 * - `<canvas>` fallback content has no box either, and the tree holds it: it is counted when the canvas is rendered and it
 *   is visible with no `display: none` up to the canvas.
 *
 * A browser without `checkVisibility` counts the element.
 */
export const RENDERED_SOURCE = `(el) => {
  if (typeof el.closest === "function" && el.closest("[inert]")) return false;
  if (typeof el.checkVisibility !== "function" || el.checkVisibility({ visibilityProperty: true })) return true;
  if (typeof getComputedStyle !== "function") return false;
  const own = getComputedStyle(el);
  const canvas = el.parentElement && el.parentElement.closest("canvas");
  if (canvas) {
    for (let node = el; node !== canvas; node = node.parentElement) if (getComputedStyle(node).display === "none") return false;
    return own.visibility === "visible" && canvas.checkVisibility();
  }
  if (own.display !== "contents" || own.visibility !== "visible") return false;
  let box = el;
  while (box && getComputedStyle(box).display === "contents") {
    const parent = box.parentElement;
    if (parent && parent.shadowRoot && !box.assignedSlot) return false;
    if (parent && parent.localName === "details" && !parent.open && box !== parent.querySelector(":scope > summary")) return false;
    box = box.assignedSlot || parent || box.getRootNode().host;
  }
  if (!box || !box.checkVisibility() || getComputedStyle(box).contentVisibility === "hidden") return false;
  const text = [...el.childNodes].find((node) => node.nodeType === 3 && node.nodeValue.trim());
  if (!text) return true;
  const range = document.createRange();
  range.selectNodeContents(text);
  return range.getClientRects().length > 0;
}`;

/**
 * A TAB STOP is in the page (`RENDERED_SOURCE`) AND has a box of its own: Chromium's Tab skips a `display: contents` link,
 * button or `tabindex="0"` element, so counting one would report a control focus can never reach as one it failed to
 * reach. `opacity: 0` keeps its box and its stop.
 */
export const TAB_STOP_SOURCE =
  `(el) => (${RENDERED_SOURCE})(el) && (typeof el.checkVisibility !== "function" || el.checkVisibility({ visibilityProperty: true }))`;

/**
 * HOW THE PAGE COUNTS ITS LINKS, STATED ONCE (A11-661). `DOM_CENSUS_EXPRESSION`'s `link` and `PAGE_EXTENT_EXPRESSION`'s
 * `link` embed this one source, so the count before and after the structure sweep can be compared with `domCensus.link`
 * and `pageState.link`. It counts the links that are not `aria-hidden` and are in the page a visitor meets
 * (`RENDERED_SOURCE`), as the heading count does. Self-contained page-side JS: no closure, no backtick.
 */
export const LINK_COUNT_SOURCE =
  `[...document.querySelectorAll("a[href], [role='link']")].filter((el) => !el.closest("[aria-hidden='true']")).filter(${RENDERED_SOURCE}).length`;

/**
 * The census PROGRAM, as the page will run it.
 *
 * Module-level rather than inside `domCensus` for two reasons. It is the only part of this file that
 * nothing here executes — it is a string handed to another engine — so it deserves to be findable, and
 * `dom-census-expression.test.ts` extracts it by name and runs it against a synthetic DOM, which is the
 * only check it can have. And splitting it kept `domCensus` under the line budget: the page-side program
 * and the CDP round-trip that carries it are two things, which is what the budget was telling me.
 */
// EXPORTED (#969) so a test runs the very string the page receives: the template literal AS EVALUATED, with every
// escape applied. The harness that read this from source and undid two escapes by hand would pass a slash-escaped
// regex that throws on the page -- a second copy of template-literal semantics, one escape short.
export const DOM_CENSUS_EXPRESSION = `(() => {
    ${FIND_OPEN_MODAL_SOURCE}
    ${SEALING_MODAL_SOURCE}
    ${MODAL_NAME_SOURCE}
    const visible = (el) => !el.closest("[aria-hidden='true']");
    const all = (selector) => [...document.querySelectorAll(selector)].filter(visible);
    const rendered = ${RENDERED_SOURCE};
    const tabStop = ${TAB_STOP_SOURCE};
    const headings = all("h1, h2, h3, h4, h5, h6, [role='heading']");
    const links = all("a[href], [role='link']");
    // A11-801: WHAT A MODAL SEALS OFF, by the one rule the entry also asks (\`findSealingModal\`, dialog-at-start.ts). The
    // browser's tree then holds the dialog alone while this DOM census, which counts the document, still counts the page
    // behind it: 18605 read "1 headings and 82 links" with a tree of 1 heading and 1 link. \`heading\` and \`link\` already
    // leave \`[inert]\` ones out, so \`behindModal.link\` is all the links outside and \`linkCounted\` says how many of them
    // \`link\` includes (A11-848). \`null\` when nothing is sealed.
    const seal = findSealingModal();
    const behindModal = seal.modals.length ? {
      heading: headings.filter((el) => rendered(el) && seal.outsideModal(el)).length,
      link: seal.linksOutside.length,
      linkCounted: seal.linksOutside.filter(rendered).length,
    } : null;
    // An image with an EMPTY alt is decorative by the author's instruction; Chromium marks it ignored and
    // the AX census does not count it, so counting it here would invent a disagreement on a correct page.
    // WHAT THIS SELECTOR DOES NOT REACH, recorded rather than widened (#1507). An svg with no role, or with role
    // graphics-document (which the tree census counts as a graphic), an input of type image, a canvas, an object or
    // embed, and an image map's area are never selected, so none of them can appear in unnamedGraphics.
    //
    // Not widened, for two reasons. Widening moves graphic and unnamedGraphicCount, numbers read beside the tree
    // census's, and whether Chromium exposes a role-less svg at all has not been measured -- the alt="" filter below
    // exists because an unmeasured difference once manufactured a disagreement on correct pages. And the tree census
    // no longer needs this list to say what it counted: each graphicUnnamedDetail entry carries its own element.
    const graphics = all("img, svg[role='img'], [role='img']")
      .filter((el) => el.getAttribute("alt") !== "");
    // WHICH graphics carry no accessible name, not just how many.
    //
    // \`graphicUnnamed\` was a COUNT, and this repo's own rule is that a count is where an investigation
    // stops rather than starts. Settling whether cqc.org.uk's two unnamed graphics were real meant
    // fetching the page by hand and counting <svg> elements without a <title> — the exact step this
    // removes. Identified DOM-side because an unnamed node has, by definition, no name to identify it by.
    //
    // Presence, not resolution: an element with \`aria-labelledby\` is treated as named without following
    // the reference. Resolving it correctly is the accessibility tree's job and Chromium already did it —
    // this list exists to point a human at an element, not to second-guess the tree.
    const named = (el) => (el.getAttribute("alt") || "").trim()
      || (el.getAttribute("aria-label") || "").trim()
      || el.getAttribute("aria-labelledby")
      || (el.getAttribute("title") || "").trim()
      || (el.querySelector(":scope > title")?.textContent || "").trim();
    // ONE FORMAT, STATED ONCE (#1507): the worker's own describeElement, serialised in, so an entry of the tree census's
    // graphicUnnamedDetail reads exactly like this list. describeElement's comment says what its source may hold.
    const describeElement = ${describeElement};
    const describe = (el) => describeElement({ tag: el.tagName, src: el.getAttribute("src"),
      className: el.getAttribute("class") });
    return {
      // #1549: HEADINGS A VISITOR MEETS. metoffice's warnings page read 40 DOM headings against 0 in the tree and in NVDA's
      // sweep: an h1 \`display: none\` below 1280px, h2s in closed menu panels. Counted, they read as "forty headings the tree
      // cannot see". The ones the page does not render are left out and COUNTED beside, so a capture says how many.
      heading: headings.filter(rendered).length,
      headingHidden: headings.filter((el) => !rendered(el)).length,
      link: ${LINK_COUNT_SOURCE},
      linkHidden: links.filter((el) => !rendered(el)).length,
      // A11-801: the headings counted above and the links that sit OUTSIDE a sealing modal, or null when none seals.
      // An object, never flat numbers: readers of this mark take its top-level numeric fields as element types.
      behindModal,
      // WHICH LANGUAGES THE PAGE DECLARES, for 3.1.2 Language of Parts.
      //
      // The screen reader alone cannot decide 3.1.2 and the reason is an asymmetry: with
      // \`[speech] reportLanguage\` on, NVDA announces a language when the document language CHANGES, so an
      // announcement CONFIRMS a passage was marked — but silence is equally what a correct monolingual
      // page produces, which is almost every page on the web. A rule firing on silence would accuse every
      // English page of hiding a French one. Deciding needs the text, and the text is here.
      //
      // The DOCUMENT language and the set of OVERRIDES, separately. 3.1.1 asks whether the document
      // declares one at all; 3.1.2 asks whether passages that differ from it say so — and the second is
      // only answerable against the first.
      documentLang: (document.documentElement?.getAttribute("lang") || "").trim().toLowerCase(),
      // Capped and COUNTED, the way \`unnamedGraphics\` is: a truncated list that reads as complete is the
      // defect one layer on. Deduplicated, because a page marking forty quotations in French is one fact.
      partLangs: [...new Set(all("[lang]")
        .filter((el) => el !== document.documentElement)
        .map((el) => (el.getAttribute("lang") || "").trim().toLowerCase())
        .filter(Boolean))].slice(0, 10),
      partLangCount: all("[lang]").filter((el) => el !== document.documentElement).length,
      graphic: graphics.length,
      // Capped, and the cap SAYS so — a truncated list that reads as complete is the defect one layer on.
      unnamedGraphics: graphics.filter((el) => !named(el)).slice(0, 5).map(describe),
      unnamedGraphicCount: graphics.filter((el) => !named(el)).length,
      landmark: all("main, nav, aside, header, footer, [role='main'], [role='navigation'], "
        + "[role='banner'], [role='contentinfo'], [role='complementary']").length,
      formField: all("input:not([type='hidden']), select, textarea, [role='textbox'], "
        + "[role='combobox']").length,
      // HOW MANY TAB STOPS THE PAGE HAS, which is the only truthful denominator for "did focus reach
      // everything". 2.1.2 corroborates a trap by comparing the tab cycle against the page's controls,
      // and it had only \`structure.formFields\` to compare with — so a dialog holding every FORM FIELD
      // while links sit outside it reads as "focus reached everything" and no trap is reported.
      //
      // Counted here rather than from the sweep because the sweep announces things Tab cannot reach:
      // \`vague-link-inert\` is an anchor with \`tabindex="-1"\`, present in the corpus and walked by NVDA's
      // link quick-nav, so counting swept links would fire this rule on every page carrying one. The DOM
      // knows the difference and the sweep cannot.
      //
      // THE EXCLUSIONS ARE IN JS, NOT IN THE SELECTOR, and that is what makes them checkable. They were
      // \`:not(:disabled)\` and \`:not([tabindex='-1'])\` inside the query, which
      // \`dom-census-expression.test.ts\` cannot evaluate — its harness stubs \`querySelectorAll\` and
      // returns whatever it is handed, so the assertion about an inert anchor passed on a stub that had
      // never applied the filter. Page-side code nothing can execute is the defect that test exists for.
      //
      // \`[tabindex]\` is deliberately broad here and narrowed below: it catches a positive or zero
      // tabindex on anything, and \`-1\` is then removed. Disabled and hidden controls take no focus, and
      // reporting a control the browser skips as one focus failed to reach would be this project's oldest
      // defect — a limit of the page read as a finding about it.
      // RENDERED, not merely present. A closed mega-menu is markup a page HAS and Tab cannot reach, and a
      // denominator counting it would report a conformant page as having left most of itself unvisited —
      // the shape of every false positive this project has recorded: a limit of the measurement read as a
      // finding about the page. \`checkVisibility\` is the browser's own answer (Chromium 105+; the fleet
      // pins Edge 151), which beats reimplementing cascade rules here.
      //
      // \`inert\` is checked separately because \`checkVisibility\` does not consider it: an inert subtree
      // renders normally and takes no focus. It is exactly the modal-dialog pattern, so a 2.1.2
      // denominator that ignored it would count the very background a conformant dialog is meant to seal.
      //
      // \`TAB_STOP_SOURCE\` says why an \`opacity: 0\` control is counted and a \`display: contents\` one is not.
      tabbable: all("a[href], button, input:not([type='hidden']), select, textarea, [tabindex]")
        .filter((el) => el.getAttribute("tabindex") !== "-1"
          && !el.hasAttribute("hidden") && !el.hasAttribute("disabled")
          && tabStop(el)).length,
      // WHAT THE QUICK-NAVIGATION CURSOR IS SEALED INSIDE, if anything -- #897.
      //
      // A screen reader's quick navigation is confined to an open modal, and NVDA's "no next link" is
      // then TRUE about the dialog rather than about the page. Measured on
      // \`runs/781-r1-hubspot.json/capture-1\`: the \`landmark\` sweep's last stop was literally
      // "Hub Bot, dialog", and the three sweeps that ran while it was open found 12 chat-widget
      // controls, 2 Hub Bot avatars and 1 link against a census of 79 -- each reporting \`exhausted\`,
      // each correct about the dialog. Nothing on the record said which they had examined.
      //
      // A STRING, NEVER A COUNT, and that is load-bearing rather than stylistic. \`censusElementCounts\`
      // and \`censusFromDiagnostics\` build the element counts from every NUMERIC field on a census mark
      // except two, so a numeric \`openDialogCount\` would arrive downstream as an element type. A label
      // cannot, and it is also the more useful thing: "Hub Bot" names the dialog a reader has to go and
      // look at, where a 1 only says one exists.
      //
      // MODAL ONLY. A non-modal dialog does not seal quick navigation, so reporting one would mark
      // sweeps that were never confined -- the false-accusation direction this project pays most for.
      // \`<dialog open>\` without \`modal\` is deliberately excluded for the same reason: only
      // \`showModal()\` sets \`:modal\`, and only that form is inert-backed.
      openDialog: (() => {
        // ONE RULE (A11-698): the same findOpenModal the focus reset and dialogAtStart use, from dialog-at-start.ts.
        const modal = findOpenModal();
        if (!modal) return null;
        // The dialog's own accessible name where it has one, else a shape a human can find it by.
        return modalName(modal);
      })(),
      // WHICH FRAME HOLDS FOCUS, if any -- #953, the diagnostic #951's remedy waits on.
      //
      // #951 marks a sweep that found far less than the census and does not say why. The hypothesis
      // (worker-capture's, 2026-09-11; not yet a finding) is that a sweep landing on a focusable control
      // inside a chat widget's frame moves DOM focus into it, and NVDA's quick navigation is then held by
      // that frame. No capture records where focus was, so nothing on disk can test it.
      //
      // From the top document, focus anywhere inside a nested browsing context -- cross-origin included --
      // reads as \`activeElement\` being the element that hosts it: an <iframe> or <frame>, and equally an
      // <object>, <embed> or <fencedframe>. So this needs no access to the frame's content. An open shadow
      // root is followed to the element focused inside it: a widget that mounts its frame in one would
      // otherwise read as "focus in the top document", and that would refute the hypothesis falsely.
      //
      // THREE ANSWERS, and the third is why the second can be trusted:
      //   a string                the frame holding focus: its title, name or id, else its source's HOST --
      //                           never a path or query, which can carry a session token
      //   null                    focus is in the top document, or in an OPEN shadow root, on an element
      //                           that holds focus itself
      //   { cannotSay: "..." }    this page cannot say. A CLOSED shadow root reads as \`shadowRoot === null\`
      //                           from outside, so focus inside one lands on its host, and page script cannot
      //                           tell that from a host with no shadow root. So a host that cannot hold focus
      //                           itself, or any custom element with no readable root, is "cannot say", never
      //                           \`null\` -- worker-judge's review of #963. The read throwing is the same answer.
      // Never a count, for \`openDialog\`'s reason: readers of this mark take its numeric fields.
      focusFrame: (() => {
        try {
          let el = document.activeElement;
          while (el && el.shadowRoot && el.shadowRoot.activeElement) el = el.shadowRoot.activeElement;
          if (!el) return null;
          const tag = String(el.tagName || "").toUpperCase();
          if (["IFRAME", "FRAME", "OBJECT", "EMBED", "FENCEDFRAME"].includes(tag)) {
            // String operations, not a regex: this text is a template literal, which turns an escaped slash
            // into a bare one before the page parses it -- a harness reading the source would never see it.
            const src = (el.getAttribute("src") || el.getAttribute("data") || "").trim();
            const scheme = src.indexOf("://");
            const host = scheme > 0
              ? src.slice(scheme + 3).split("/")[0].split("?")[0].split("#")[0].split(":")[0] : "";
            return ((el.getAttribute("title") || "").trim()
              || (el.getAttribute("name") || "").trim()
              || (el.getAttribute("id") || "").trim()
              || host
              || tag.toLowerCase()).slice(0, 80);
          }
          // A <dialog> takes no shadow root, so one that holds focus (A11-820 puts it there) hides nothing.
          if (tag === "BODY" || tag === "HTML" || tag === "DIALOG" || el.shadowRoot) return null;
          const holdsFocusItself = el.hasAttribute("tabindex") || el.isContentEditable === true
            || (typeof el.tabIndex === "number" && el.tabIndex >= 0);
          if (tag.includes("-") || !holdsFocusItself) {
            return { cannotSay: "focus is on <" + tag.toLowerCase().slice(0, 40) + ">, whose shadow root, if it "
              + "has one, page script cannot read" };
          }
          return null;
        } catch (error) {
          return { cannotSay: "reading focus threw: " + String((error && error.message) || error).slice(0, 80) };
        }
      })(),
    };
})()`;

/**
 * RETURN FOCUS TO THE TOP DOCUMENT -- #972, run once before the sweeps when focus sits in a frame the page put
 * it in (`focusRestoreDecision`).
 *
 * From the top document a focused frame is `activeElement` itself (the census's `focusFrame` rests on the same
 * fact), and blurring it runs the unfocusing steps for the nested document, cross-origin included. Then the
 * window takes focus, so NVDA's next focus event is the top document's. Nothing is added to the page: no
 * tabindex, no element -- a restore that edited the DOM would change the evidence it exists to rescue.
 *
 * Whether it WORKED is not answered here: the first sweep's own census reads `focusInFrame` a moment later,
 * and `focusRestoredRecord` takes `left` from that, so this costs no second read. `blurred` only says the
 * page accepted the calls.
 *
 * INSIDE AN OPEN MODAL focus stays inside it (A11-820): on the dialog, or, where the dialog cannot take focus (an
 * `aria-modal` element with no tab index), on its first button or link. NVDA's quick navigation does not go into a
 * modal from `body` (A11-801), so a blur alone left every sweep empty on a dialog whose field had focus.
 * A focused frame is still left for the top document (#972). Where the page sends every focus back to a field, the
 * field is blurred again: focus that types would let the Escape through to the dialog.
 *
 * EXPORTED so a test runs the evaluated string the page receives (#969).
 */
export const FOCUS_RESTORE_EXPRESSION = `(() => {${FIND_OPEN_MODAL_SOURCE}${FOCUS_IN_MODAL_SOURCE}
  const el = document.activeElement;
  let modal = null;
  try {
    const open = findOpenModal();
    if (open && el && open !== el && !["IFRAME", "FRAME"].includes(el.tagName) && open.contains(el)) modal = open;
  } catch (error) { modal = null; }
  let blurred = false;
  if (el && typeof el.blur === "function") { el.blur(); blurred = true; }
  if (typeof window.focus === "function") window.focus();
  if (modal && !focusInModal(modal)) document.activeElement?.blur?.();
  return { blurred };
})()`;

/**
 * Run `FOCUS_RESTORE_EXPRESSION` on the page under test. `null` on any failure, which the caller records as
 * "not restored": a diagnostic step must never fail a capture.
 * @returns {Promise<{ blurred: boolean } | null>}
 */
export async function restoreTopDocumentFocus(): Promise<{ blurred: boolean; } | null> {
  try {
    const target = await pageTarget();
    const socket = openCdpSocket(target.webSocketDebuggerUrl);
    try {
      await once(socket, "open", CDP_READY_TIMEOUT_MS);
      const result = waitForResult(socket, 1, AX_TREE_TIMEOUT_MS);
      socket.send(JSON.stringify({
        id: 1,
        method: "Runtime.evaluate",
        params: { expression: FOCUS_RESTORE_EXPRESSION, returnByValue: true },
      }));
      const value = (await result)?.result?.value;
      return value && typeof value === "object" ? { blurred: value.blurred === true } : null;
    } finally {
      try { socket.close(); } catch (error) { void error; }
    }
  } catch (error) {
    void error; // the restore is a remedy, never a reason to fail the capture; null reads as "not restored"
    return null;
  }
}

export async function domCensus() {
  try {
    const target = await pageTarget();
    const socket = openCdpSocket(target.webSocketDebuggerUrl);
    try {
      await once(socket, "open", CDP_READY_TIMEOUT_MS);
      const result = waitForResult(socket, 1, AX_TREE_TIMEOUT_MS);
      socket.send(JSON.stringify({
        id: 1,
        method: "Runtime.evaluate",
        params: { expression: DOM_CENSUS_EXPRESSION, returnByValue: true },
      }));
      const value = (await result)?.result?.value;
      // Same reasoning as `structuralCensus`: the match status, the candidate count, and the actual vs.
      // expected URL all travel WITH the count they describe.
      return value && typeof value === "object"
        ? { ...value, targetMatch: target.targetMatch, candidates: target.candidates,
            ...(target.candidates > 1 ? { candidateUrls: target.candidateUrls } : {}),
            targetUrl: target.url, expectedUrl: captureUrls.expected }
        : null;
    } finally {
      try { socket.close(); } catch (error) { void error; }
    }
  } catch (error) {
    void error; // a diagnostic probe must never fail a capture; null reads as "not checked"
    return null;
  }
}

/**
 * The document's own title, read via CDP -- known-gaps.md §44. NVDA's spoken report of the title
 * (`reportedTitle`, capture-setup.ts) is the LAST THING NVDA SAID, which on a page whose focus lands in a
 * live region (a search autocomplete, say) is that region's announcement, not the title -- measured on
 * `design-system.service.gov.uk/components/checkboxes/`: `titleAfter` read `"No search results"`, missing
 * the ` - Profile 1 - Microsoft Edge` browser-chrome suffix every real title carries. `document.title`
 * cannot be confused with anything else that spoke, because nothing else is being asked.
 *
 * `targetMatch`/`candidates` travel out for the identical reason `domCensus` and `evaluateOnPageTarget`'s
 * other callers already carry them -- a title read against the wrong CDP target is not evidence about the
 * page this capture was asked for, and `focusTargetIsSuspect` (capture-pure.ts) is the one place that
 * decides "wrong target" is already answered elsewhere in this file; this does not invent a second answer.
 */
export async function documentTitle() {
  try {
    const { value, targetMatch, targetUrl, expectedUrl, candidates } = await evaluateOnPageTarget("document.title");
    return {
      title: typeof value === "string" ? value : null, targetMatch, targetUrl, expectedUrl, candidates,
    };
  } catch (error) {
    void error; // a diagnostic-grade read must never fail a capture; null reads as "not checked"
    return { title: null, targetMatch: undefined, targetUrl: undefined, expectedUrl: null, candidates: undefined };
  }
}

/**
 * How big the page is right now (A11-661): the document's scroll height, how far it is scrolled, and its link count.
 * Read before and after the structure sweep, so a page that grew under NVDA's own scrolling (infinite scroll) says so.
 * Exported so a test runs the very string the page receives.
 */
export const PAGE_EXTENT_EXPRESSION = `(() => ({
    documentHeight: (document.scrollingElement || document.documentElement).scrollHeight,
    scrollY: window.scrollY,
    link: ${LINK_COUNT_SOURCE},
  }))()`;

/**
 * One reading of `PAGE_EXTENT_EXPRESSION`. `targetMatch`/`targetUrl` travel out as `documentTitle`'s do, so a reading
 * taken from the wrong target can be told apart. Never throws: `null` reads as "not measured".
 */
export async function pageExtent() {
  try {
    const { value, targetMatch, targetUrl } = await evaluateOnPageTarget(PAGE_EXTENT_EXPRESSION);
    const read = value && typeof value === "object" ? value : null;
    if (!read) return null;
    const { documentHeight, scrollY, link } = read;
    if (![documentHeight, scrollY, link].every((n) => typeof n === "number" && Number.isFinite(n))) return null;
    return { documentHeight, scrollY, link, targetMatch, targetUrl };
  } catch (error) {
    void error; // a diagnostic-grade read must never fail a capture
    return null;
  }
}

/**
 * Calm the page (A11-667): run `CALM_PAGE_EXPRESSION` on the page target. Idempotent, so it is run after the page
 * settles and again before the Tab walk. Never fails a capture; `null` fields read as "not calmed".
 */
export async function calmPage() {
  try {
    const { value, targetMatch } = await evaluateOnPageTarget(CALM_PAGE_EXPRESSION);
    const read = value && typeof value === "object" ? value : {};
    return {
      animationsPaused: read.animationsPaused ?? null, animationsFailed: read.animationsFailed ?? null,
      error: read.error ?? null, styleApplied: read.styleApplied ?? null, targetMatch,
    };
  } catch (error) {
    // Reported, not thrown: the caller decides whether an incomplete calming refuses the capture.
    return { animationsPaused: null, animationsFailed: null, error: error instanceof Error ? error.message : String(error), styleApplied: null, targetMatch: undefined };
  }
}

/**
 * The text of every live region as it changes (A11-693). A polite live region that updates while a quick-nav sweep
 * runs is spoken after the step's own speech and, being last, was recorded in place of the element
 * (`withoutLiveRegionSpeech`). Installed once per document, idempotent; read back as the strings the regions were seen
 * to hold. A live region is `aria-live` other than `off`, or role `status`, `alert` or `log`.
 *
 * A11-1122: a full log drops its oldest text, so an endless page's latest is still in it; the changed element's text is
 * kept beside its region's, because NVDA speaks that (`ia2LiveRegions.cpp`); changes and drops are counted; and each
 * region says how long ago its latest changes were, which is how a page that talks by itself is known. A change that
 * leaves a region empty is not counted: clearing before writing is one change.
 */
export const LIVE_TEXT_LOG_INSTALL = `(() => {
  if (window.__a11ignLiveText) return true;
  const MAX_TEXTS = 500, MAX_REGIONS = 50, MAX_REGION_TEXTS = 100, MAX_REGION_CHANGES = 512;
  const seen = new Set();
  window.__a11ignLiveText = seen;
  const regions = new Map();
  let changes = 0, dropped = 0;
  const SELECTOR = '[aria-live]:not([aria-live="off"]), [role="status"], [role="alert"], [role="log"]';
  const keep = (set, max, text) => {
    set.delete(text);
    set.add(text);
    if (set.size <= max) return 0;
    set.delete(set.values().next().value);
    return 1;
  };
  const trimmed = (node) => (node && node.textContent ? node.textContent.trim().slice(0, 300) : "");
  const regionOf = (element) => {
    if (!regions.has(element)) {
      regions.set(element, { texts: new Set(), times: [] });
      if (regions.size > MAX_REGIONS) regions.delete(regions.keys().next().value);
    }
    return regions.get(element);
  };
  const note = (node, changed) => {
    try {
      const el = node && node.nodeType === 1 ? node : node && node.parentElement;
      const region = el && el.closest ? el.closest(SELECTOR) : null;
      const text = trimmed(region);
      if (!text) return;
      const own = regionOf(region);
      for (const said of [text, trimmed(el)]) {
        if (!said) continue;
        dropped += keep(seen, MAX_TEXTS, said);
        keep(own.texts, MAX_REGION_TEXTS, said);
      }
      if (changed) changed.add(own);
    } catch (e) { /* a log must never break the page */ }
  };
  document.querySelectorAll(SELECTOR).forEach((region) => note(region));
  new MutationObserver((records) => {
    const changed = new Set();
    records.forEach((r) => {
      note(r.target, changed);
      r.addedNodes.forEach((added) => note(added, changed));
    });
    const now = performance.now();
    changed.forEach((own) => {
      changes += 1;
      own.times.push(now);
      if (own.times.length > MAX_REGION_CHANGES) own.times.shift();
    });
  }).observe(document.documentElement, { subtree: true, childList: true, characterData: true });
  window.__a11ignLiveTextState = () => ({
    texts: Array.from(seen), changes, dropped,
    regions: Array.from(regions.values(), (own) => ({ texts: Array.from(own.texts), agesMs: own.times.map((at) => performance.now() - at) })),
  });
  return true;
})()`;

export const LIVE_TEXT_LOG_READ = `(() => Array.from(window.__a11ignLiveText || []))()`;
export const LIVE_TEXT_SNAPSHOT_READ = `(() => (window.__a11ignLiveTextState ? window.__a11ignLiveTextState() : null))()`;

/** The live-text log with each region's changes (A11-1122); `null` when there is no log or the page cannot answer. */
export async function readLiveTextSnapshot(): Promise<LiveTextSnapshot | null> {
  try {
    return (await evaluateOnPageTarget(LIVE_TEXT_SNAPSHOT_READ)).value ?? null;
  } catch (error) {
    void error;
    return null;
  }
}

/** Install the live-text log. Never throws: a page that cannot be asked simply has no log. */
export async function installLiveTextLog(): Promise<boolean> {
  try {
    return (await evaluateOnPageTarget(LIVE_TEXT_LOG_INSTALL)).value === true;
  } catch (error) {
    void error;
    return false;
  }
}

/** The page-side watches a new document needs before the first key: the live-text log, then the dialog watch. */
export async function installDocumentWatches(): ReturnType<typeof installDialogWatch> {
  await installLiveTextLog();
  return installDialogWatch();
}

/** What the page's live regions were seen to say; `[]` when there is no log or the page cannot answer. */
export async function readLiveTexts(): Promise<string[]> {
  try {
    const { value } = await evaluateOnPageTarget(LIVE_TEXT_LOG_READ);
    return Array.isArray(value) ? value.filter((t): t is string => typeof t === "string") : [];
  } catch (error) {
    void error;
    return [];
  }
}

/**
 * Wait until scrolling has settled (A11-667): `SCROLL_SETTLE_EXPRESSION`, awaited in the page. `null` when the page
 * could not answer, which the caller counts as a wait that did not settle. Never throws.
 */
export async function waitForScrollToSettle(): Promise<ScrollSettleRead | null> {
  try {
    const { value } = await evaluateOnPageTarget(SCROLL_SETTLE_EXPRESSION, { awaitPromise: true });
    return value && typeof value.settledMs === "number" ? { settledMs: value.settledMs, timedOut: value.timedOut === true, place: value.place ?? null } : null;
  } catch (error) {
    void error; // a settle that cannot run must not fail the walk
    return null;
  }
}

/**
 * The CSS viewport the page is being read at -- #1513. One `Runtime.evaluate` on the page target, the same shape as
 * `documentTitle`: `innerWidth`/`innerHeight` in CSS pixels and `devicePixelRatio`, read FROM THE PAGE rather than
 * assumed from launch flags, because Windows clamps a window to the display and a flag says only what was asked for.
 * Never fails a capture; nulls read as "not measured" (`viewportFromMarks` records nothing for them).
 */
export async function viewportMeasure() {
  try {
    const { value, targetMatch } = await evaluateOnPageTarget("({ innerWidth, innerHeight, devicePixelRatio })");
    const read = value && typeof value === "object" ? value : {};
    return {
      innerWidth: read.innerWidth ?? null, innerHeight: read.innerHeight ?? null,
      devicePixelRatio: read.devicePixelRatio ?? null, targetMatch,
    };
  } catch (error) {
    void error; // a diagnostic-grade read must never fail a capture
    return { innerWidth: null, innerHeight: null, devicePixelRatio: null, targetMatch: undefined };
  }
}

/**
 * Run one `Runtime.evaluate` expression against the page target, with the same open/send/close shape
 * `structuralCensus` and `domCensus` already use.
 *
 * Extracted for `installFocusEventLog`/`collectFocusEventLog`, which need TWO round trips bracketing one
 * probe rather than one -- duplicating the socket dance a third time is how the two would drift the way
 * this repo's own history warns about ("a fact stated twice"). `structuralCensus`/`domCensus` are left
 * exactly as they are: they are validated on the fleet as of this branch, and refactoring code that is
 * mid-validation to share a helper is a second, unvalidated change riding on the first one's evidence.
 *
 * `target.url` travels out alongside `targetMatch` for the same reason `targetMatch` itself exists: a
 * "fallback" tag says a match failed, never WHICH document was used instead, and a diagnostic that names
 * the tag without the URL leaves the reader unable to tell "fallback onto a widget" from "fallback onto
 * the right page anyway, for a reason `sameDocument` doesn't yet account for" -- two causes needing
 * opposite fixes, the same shape as the census's own "matched"/"fallback" ambiguity this exists to resolve.
 *
 * `expectedUrl` travels out too, read directly off this module's own state rather than through
 * `expectedPageUrlForTest` (which exists for a unit test asserting the RESET, not for a live diagnostic) —
 * so "fallback" can be read beside what it fell back FROM, not just what it fell back TO.
 *
 * `candidates` travels out too, for the identical reason `domCensus` attaches it to its own result: a
 * "fallback" `targetMatch` alone cannot tell "one page open, so fallback is the only page there was" (safe)
 * from "several pages open and this fell back rather than matching one" (worth doubting) — see
 * `censusTargetIsSuspect` (`packages/evidence/src/verify.ts`) and `focusEventVerdict`'s worker-side twin of
 * it below, which is what actually reads this field.
 *
 * @param {string} expression
 * @returns {Promise<{ value: any, targetMatch: UsablePageTarget["targetMatch"], targetUrl: string | undefined,
 *                      expectedUrl: string | null, candidates: number }>}
 */
async function evaluateOnPageTarget(expression: string, { awaitPromise = false }: { awaitPromise?: boolean } = {}): Promise<{
    value: Untyped; targetMatch: UsablePageTarget["targetMatch"]; targetUrl: string | undefined;
    expectedUrl: string | null; candidates: number;
}> {
  const target = await pageTarget();
  const socket = openCdpSocket(target.webSocketDebuggerUrl);
  try {
    await once(socket, "open", CDP_READY_TIMEOUT_MS);
    const result = waitForResult(socket, 1, AX_TREE_TIMEOUT_MS);
    socket.send(JSON.stringify({ id: 1, method: "Runtime.evaluate", params: { expression: withRealTimers(expression), returnByValue: true, ...(awaitPromise ? { awaitPromise: true } : {}) } }));
    return {
      value: (await result)?.result?.value, targetMatch: target.targetMatch, targetUrl: target.url,
      expectedUrl: captureUrls.expected, candidates: target.candidates,
    };
  } finally {
    try { socket.close(); } catch (error) { void error; }
  }
}

/**
 * Best-effort label for a focus-event log entry, computed IN THE PAGE rather than from the accessibility
 * tree -- an injected script has no CDP `Accessibility` domain access, only the DOM. Not an accessible-name
 * algorithm; a cheap approximation good enough to read back in a diagnostic, the way `nearestNamedAncestor`
 * (browser-session.ts, 1.1.1) is a DOM-side approximation for the same reason.
 */
const FOCUS_EVENT_NAME_OF = `(el) => {
  try {
    return String((el.getAttribute && el.getAttribute("aria-label"))
      || (el.labels && el.labels[0] && el.labels[0].textContent && el.labels[0].textContent.trim())
      || (el.getAttribute && el.getAttribute("placeholder"))
      || (el.getAttribute && el.getAttribute("title"))
      || el.id || el.tagName || "unknown").slice(0, 60);
  } catch (e) { return "unknown"; }
}`;

/**
 * F55 — "using script to remove focus when focus is received" — produces a tab-stop list IDENTICAL to a
 * control that was never focusable at all: `probeFocusOrder` presses Tab, NVDA has nothing new to
 * announce (focus already moved on, or fell back to the document), and the loop either skips the control
 * silently or reads its OWN prior stop again and calls the ring a trap. Both readings are 2.1.1's
 * signature, and F55 is also — but only also — a failure of 2.4.7 (the indicator was never visible because
 * focus never RESTED) and 3.2.1 (see W3C's own listing: F55 names 2.1.1, 2.4.7, 2.4.13 AND 3.2.1 together,
 * not 2.1.1 alone). Nothing in this pipeline can currently tell "never reached" from "reached and
 * immediately expelled", and only the second is F55.
 *
 * A `focusin`/`focusout` LOG, captured at the DOM level, is the one channel that can: the browser fires
 * BOTH events on any focus change, spec-ordered, and F55's signature is `focusin(X)` followed IMMEDIATELY
 * by `focusout(X)` for the SAME element with no intervening user action — never `focusout(A)` then
 * `focusin(B)`, which is what an ORDINARY Tab press produces (A losing focus and B gaining it are the same
 * browser-level change, not two separate ones). `focusEventVerdict` (capture-pure.ts) is the pure function
 * that tells the two apart; this only produces the raw log.
 *
 * Installed for the DURATION OF ONE PROBE, not the capture — `probeFocusOrder`, the only probe that moves
 * real focus. A listener recording nothing but push-to-array should not change anything else a capture
 * observes, but "should not" is not "shown not to": this is scoped as tightly as the evidence it exists to
 * gather allows, so that question is answerable by comparing evidence WITH and WITHOUT it on the same
 * pages, on the fleet, rather than argued from the source.
 *
 * Every element seen is assigned a per-page sequential id (a `WeakMap`, reset on install), so events can
 * be matched by IDENTITY rather than by name — two controls sharing a name must not be confused, and a
 * name is display-only here, never the join key.
 */
export const INSTALL_FOCUS_EVENT_LOG_EXPRESSION = `(() => {
  if (window.__a11yFocusLog) return { already: true };
  window.__a11yFocusLog = [];
  window.__a11yFocusIds = new WeakMap();
  window.__a11yFocusNextId = 0;
  const nameOf = ${FOCUS_EVENT_NAME_OF};
  const idOf = (el) => {
    if (!window.__a11yFocusIds.has(el)) window.__a11yFocusIds.set(el, window.__a11yFocusNextId++);
    return window.__a11yFocusIds.get(el);
  };
  const start = performance.now();
  const record = (type) => (e) => {
    window.__a11yFocusLog.push({ type, id: idOf(e.target), name: nameOf(e.target),
      atMs: Math.round(performance.now() - start) });
  };
  window.__a11yFocusIn = record("focusin");
  window.__a11yFocusOut = record("focusout");
  document.addEventListener("focusin", window.__a11yFocusIn, true);
  document.addEventListener("focusout", window.__a11yFocusOut, true);
  // WHAT ALREADY HELD FOCUS when the listener attached (#2587, protocol 22). The log otherwise opens on
  // whatever the page does NEXT, so a control that held focus first (a consent widget, on 8 of 100
  // protocol-21 real pages) surfaces as a bare focusout no rule can tell from F55. Recorded as the log's
  // first entry, from the SAME id map and nameOf, and marked initial: true because its atMs is the
  // INSTALL moment, not the moment focus arrived: no consumer may read a hold time off it. Nothing is
  // pushed while focus rests on the body, so that log is byte-identical to protocol 21's.
  const held = document.activeElement;
  if (held && held !== document.body && held !== document.documentElement) {
    window.__a11yFocusLog.push({ type: "focusin", id: idOf(held), name: nameOf(held),
      atMs: Math.round(performance.now() - start), initial: true });
  }
  return { installed: true };
})()`;

/**
 * @returns {Promise<{ installed: boolean, targetMatch: UsablePageTarget["targetMatch"] | null,
 *                      targetUrl: string | undefined, expectedUrl: string | null,
 *                      already?: boolean, error?: string }>}
 */
export async function installFocusEventLog(): Promise<{
    installed: boolean; targetMatch: UsablePageTarget["targetMatch"] | null;
    targetUrl: string | undefined; expectedUrl: string | null;
    already?: boolean; error?: string;
}> {
  try {
    const { value, targetMatch, targetUrl, expectedUrl } =
      await evaluateOnPageTarget(INSTALL_FOCUS_EVENT_LOG_EXPRESSION);
    return {
      installed: !!value?.installed || !!value?.already, targetMatch, targetUrl, expectedUrl,
      already: !!value?.already,
    };
  } catch (error) {
    // A diagnostic probe must never fail a capture. `focusEventVerdict` reads `installed: false` as
    // "cannot say", never as "F55 absent" -- absence of the oracle and absence of the finding must not
    // collapse into the same silence, the same rule `structuralCensus`'s own comment states.
    return {
      installed: false, targetMatch: null, targetUrl: undefined, expectedUrl: null,
      error: (error as Error).message,
    };
  }
}

/**
 * Read the log AND remove the listeners, in one round trip -- so a capture that throws between
 * `installFocusEventLog` and here still only leaves the listeners attached for the one CDP call it takes
 * to tear them down, which `captureWithNvda`'s `finally` calls unconditionally (see its comment for why
 * that has to be unconditional: the same reasoning as `setExpectedPageUrl(null)`).
 *
 * Returns `events: null` — never `[]` — when nothing was installed to read, so "the page had no focus
 * activity" and "we never asked" cannot be mistaken for each other.
 *
 * `candidates` travels alongside `targetMatch` for the same reason `evaluateOnPageTarget` attaches it:
 * `focusEventVerdict` reads both to refuse a verdict from a log installed on the wrong document, the same
 * way `censusTargetIsSuspect` already refuses a census from one.
 *
 * @returns {Promise<{ events: Array<{type: string, id: number, name: string, atMs: number, initial?: true}> | null,
 *                      targetMatch: UsablePageTarget["targetMatch"] | null, targetUrl: string | undefined,
 *                      expectedUrl: string | null, candidates: number | undefined, error?: string }>}
 */
export async function collectFocusEventLog(): Promise<{
    events: Array<{ type: string; id: number; name: string; atMs: number; initial?: true; }> | null;
    targetMatch: UsablePageTarget["targetMatch"] | null; targetUrl: string | undefined;
    expectedUrl: string | null; candidates: number | undefined; error?: string;
}> {
  try {
    const { value, targetMatch, targetUrl, expectedUrl, candidates } = await evaluateOnPageTarget(`(() => {
      if (!window.__a11yFocusLog) return { events: null, error: "not installed" };
      const events = window.__a11yFocusLog;
      document.removeEventListener("focusin", window.__a11yFocusIn, true);
      document.removeEventListener("focusout", window.__a11yFocusOut, true);
      delete window.__a11yFocusLog; delete window.__a11yFocusIn; delete window.__a11yFocusOut;
      delete window.__a11yFocusIds; delete window.__a11yFocusNextId;
      return { events };
    })()`);
    return {
      events: value?.events ?? null, targetMatch, targetUrl, expectedUrl, candidates, error: value?.error,
    };
  } catch (error) {
    return {
      events: null, targetMatch: null, targetUrl: undefined, expectedUrl: null, candidates: undefined,
      error: (error as Error).message,
    };
  }
}

/** The watch over the frames of the page (A11-867): one at a time, from the install to the collect. */
let dialogFrames: DialogFrameWatch | null = null;

/**
 * A11-743: install the dialog watch (`dialog-watch.ts`), and beside it the one over the page's frames (`dialog-frame-watch.ts`).
 * A failure never fails a capture: it returns `installed: false` with the error. A frame watch that cannot start leaves the top
 * document's watch in place and says why in the collect's `frames`.
 */
export async function installDialogWatch(openSession: typeof openPageSession = openPageSession): Promise<{ installed: boolean; targetMatch: UsablePageTarget["targetMatch"] | null; error?: string }> {
  try {
    await dialogFrames?.stop();
    dialogFrames = null;
    keptDialogLog = null;
    const { value, targetMatch } = await evaluateOnPageTarget(INSTALL_DIALOG_WATCH_EXPRESSION);
    const installed = !!value?.installed || !!value?.already;
    if (installed) dialogFrames = await startDialogFrameWatch(openSession);
    return { installed, targetMatch };
  } catch (error) {
    return { installed: false, targetMatch: null, error: (error as Error).message };
  }
}

/** A11-969: milliseconds since anything in the top document scrolled, `null` for never, `undefined` when it could not be asked. */
export async function msSinceScroll(): Promise<number | null | undefined> {
  return evaluateOnPageTarget(SINCE_SCROLL_EXPRESSION, { awaitPromise: true })
    .then(({ value }) => (value ? value.sinceMs as number | null : undefined), () => undefined);
}

/** The offset of the top document's clock (A11-1021), over one socket of its own. */
async function measureClockOffset(openSession: typeof openPageSession): Promise<number | null> {
  const session = openSession();
  try {
    return await sampleClockOffset(() => session.evaluate(withRealTimers(PAGE_CLOCK_EXPRESSION)));
  } finally {
    session.close();
  }
}

/** The page's entries, moved onto the worker's clock: by the measured offset, or else by when the reply arrived. */
async function watchedEntries(value: Untyped, openSession: typeof openPageSession): Promise<DialogWatchEntry[] | null> {
  const entries = value?.entries as DialogWatchEntry[] | null | undefined;
  if (!entries) return null;
  const repliedAtMs = Date.now();
  const offset = entries.length > 0 ? await measureClockOffset(openSession) : null;
  return entries.map((entry) => ({
    ...entry,
    atEpochMs: offset === null ? onWorkerClock(entry.atEpochMs, value.nowMs, repliedAtMs) : entry.atEpochMs + offset,
  }));
}

/** A11-903: the top document's log as it stood before a press that may load another document, which takes the watch with it. */
let keptDialogLog: DialogWatchEntry[] | null = null;

/** Keeps a copy of the top document's log, the watch left on. A failure keeps nothing: the collect then says what it could read. */
export async function keepDialogWatchLog(openSession: typeof openPageSession = openPageSession): Promise<void> {
  keptDialogLog = await evaluateOnPageTarget(PEEK_DIALOG_WATCH_EXPRESSION).then(({ value }) => watchedEntries(value, openSession), () => null);
}

/** The top document's log, read and removed in one round trip. On a document that was never watched, the kept one. */
async function collectTopDialogWatch(openSession: typeof openPageSession): Promise<{ entries: DialogWatchEntry[] | null; targetMatch: UsablePageTarget["targetMatch"] | null; error?: string }> {
  const kept = keptDialogLog;
  keptDialogLog = null;
  try {
    const { value, targetMatch } = await evaluateOnPageTarget(COLLECT_DIALOG_WATCH_EXPRESSION);
    const entries = await watchedEntries(value, openSession);
    if (!entries && kept && value?.error === "not installed") return { entries: kept, targetMatch };
    return { entries, targetMatch, error: value?.error };
  } catch (error) {
    return { entries: null, targetMatch: null, error: (error as Error).message };
  }
}

/**
 * A11-743: read the dialog watch's log and remove it, the frames' entries merged in time order (A11-867). `entries: null`, never `[]`,
 * when nothing was installed on this document. `frames: null` when no frame watch was started.
 */
export async function collectDialogWatch(openSession: typeof openPageSession = openPageSession): Promise<{ entries: DialogWatchEntry[] | null; targetMatch: UsablePageTarget["targetMatch"] | null; error?: string; frames?: FrameWatchReport | null }> {
  const watch = dialogFrames;
  dialogFrames = null;
  const top = await collectTopDialogWatch(openSession);
  const inFrames = await watch?.stop();
  return { ...top, entries: mergeDialogEntries(top.entries, inFrames?.entries ?? []), frames: inFrames?.report ?? null };
}

/**
 * #1918: did pressing this button SUBMIT A FORM? Counted from the browser's own `submit` event, not from
 * the button's name.
 *
 * `probeKindFor` can only read what NVDA announced, so `kind` is the button's NAME: a
 * `<button type="submit">` called "Apply for a berth" misses `SUBMIT_RE`, is pressed as a task button, and
 * every consumer asking "was a form submitted?" reads `kind === "submit"` and answers no. Measured
 * 2026-09-22: 3 of the 14 held-out 3.3.1 positives in each acceptance repeat, all read 0 by
 * `validation_error_missing`. Widening the consumers to trust `taskButton` is not the fix, because that kind
 * exists for filter buttons that submit nothing. Accepting it would have made 26 silent 4.1.3 filter
 * positives in the training corpus read as silent validation errors, so the evidence has to say which is
 * which.
 *
 * A CAPTURE-PHASE LISTENER ON `window`, so it runs before any handler the page attached to the form, and
 * a page that calls `preventDefault()` (every synthetic page in this corpus) is still counted: the event
 * was dispatched, which is the fact this records. It does NOT count a submit the browser's own constraint
 * validation blocked before dispatch (`required` with no `novalidate`). That case is undetermined, not
 * "no submit", and it reads the same as before this field existed.
 *
 * Installed immediately before one activation and read immediately after it, for the same scoping reason
 * as `installFocusEventLog`. A submit that NAVIGATED replaces the document, and with it the counter, so
 * the read answers "not installed". That is `submits: null`, never 0: we could not ask.
 */
const INSTALL_SUBMIT_EVENT_LOG_EXPRESSION = `(() => {
  if (window.__a11ySubmitListener) window.removeEventListener("submit", window.__a11ySubmitListener, true);
  window.__a11ySubmitCount = 0;
  window.__a11ySubmitListener = () => { window.__a11ySubmitCount++; };
  window.addEventListener("submit", window.__a11ySubmitListener, true);
  return { installed: true };
})()`;

/** @returns {Promise<{ installed: boolean, error?: string }>} */
export async function installSubmitEventLog(): Promise<{ installed: boolean; error?: string; }> {
  try {
    const { value } = await evaluateOnPageTarget(INSTALL_SUBMIT_EVENT_LOG_EXPRESSION);
    return { installed: !!value?.installed };
  } catch (error) {
    // A diagnostic probe must never fail a capture; `submittedVerdict` reads this as "cannot say".
    return { installed: false, error: (error as Error).message };
  }
}

/**
 * Read the count AND remove the listener, in one round trip, for the reason `collectFocusEventLog` gives.
 *
 * @returns {Promise<{ submits: number | null, targetMatch: UsablePageTarget["targetMatch"] | null,
 *                      candidates: number | undefined, error?: string }>}
 */
export async function collectSubmitEventLog(): Promise<{
    submits: number | null; targetMatch: UsablePageTarget["targetMatch"] | null;
    candidates: number | undefined; error?: string;
}> {
  try {
    const { value, targetMatch, candidates } = await evaluateOnPageTarget(`(() => {
      if (!window.__a11ySubmitListener) return { submits: null, error: "not installed" };
      const submits = window.__a11ySubmitCount;
      window.removeEventListener("submit", window.__a11ySubmitListener, true);
      delete window.__a11ySubmitListener; delete window.__a11ySubmitCount;
      return { submits };
    })()`);
    return { submits: typeof value?.submits === "number" ? value.submits : null, targetMatch, candidates,
      error: value?.error };
  } catch (error) {
    return { submits: null, targetMatch: null, candidates: undefined, error: (error as Error).message };
  }
}

/**
 * The page-side script that puts the walk at the document start (A11-666). Exported so a test can run the
 * string the page receives.
 *
 * blur() alone leaves Chromium's sequential focus navigation starting point where focus last was, so the next
 * Tab starts after the element an earlier probe left focused. Focusing a temporary tabindex="-1" element that
 * is body's first child, and removing it, moves the starting point to the top of the document.
 *
 * Both focus listeners of the event log are detached around the blur and the temporary focus, inside this one
 * script, and reattached in a finally: this is capture bookkeeping and must not read as the page's F55.
 */
export const FOCUS_RESET_EXPRESSION = `(() => {
  const el = document.activeElement;
  const hadFocus = !!el && el !== document.body;
  // Who held focus at this instant, in the page's own words (tag, role, label, id), so a walk that began with a banner holding focus can be told
  // from one that began on the document (A11-724: the final reset, immediately before the first Tab, reports both ends).
  const describe = (node) => {
    if (!node || node === document.body || node === document.documentElement) return null;
    try {
      const label = node.getAttribute("aria-label") || (node.textContent || "").trim().replace(/\\s+/g, " ").slice(0, 60);
      return [node.tagName.toLowerCase(), node.getAttribute("role"), node.id ? "#" + node.id : null, label || null].filter(Boolean).join(" ");
    } catch (error) {
      return "unreadable";
    }
  };
  const heldBefore = describe(el);
  const onIn = window.__a11yFocusIn;
  const onOut = window.__a11yFocusOut;
  if (onIn) document.removeEventListener("focusin", onIn, true);
  if (onOut) document.removeEventListener("focusout", onOut, true);
  let startMoved = false;
  // ALWAYS the document (A11-724, the Owner's 04:45 decision). A11-698 started the walk at the top of an open modal; on 18112 a cookie banner then
  // decided where each pass began: inside it on the pass where it was still open, at the document on the pass where it had closed, so the two
  // walked 5 and 150 stops. The walk starts where the page starts on every pass, and \`dialogAtStart\` still records whether a modal was open.
  const scope = "document";
  try {
    if (hadFocus) el.blur();
    // A frameset, SVG or XML document has no body to put the anchor in: the blur above is all it gets.
    if (!document.body) return { blurred: hadFocus, logSuppressed: !!(onIn || onOut), startMoved, scope, heldBefore, heldAfter: describe(document.activeElement) };
    const anchor = document.createElement("span");
    anchor.setAttribute("tabindex", "-1");
    anchor.setAttribute("${ANCHOR_MARK}", "");
    document.body.insertBefore(anchor, document.body.firstChild);
    try {
      anchor.focus({ preventScroll: true });
      startMoved = document.activeElement === anchor;
      anchor.blur();
    } finally {
      anchor.remove();
    }
  } finally {
    if (onIn) document.addEventListener("focusin", onIn, true);
    if (onOut) document.addEventListener("focusout", onOut, true);
  }
  return { blurred: hadFocus, logSuppressed: !!(onIn || onOut), startMoved, scope, heldBefore, heldAfter: describe(document.activeElement) };
})()`;

function resetScope(scope: unknown): "dialog" | "document" | "unreadable" | null {
  return scope === "dialog" || scope === "document" || scope === "unreadable" ? scope : null;
}

/**
 * Take DOM FOCUS off whatever a PREVIOUS probe left it on, so the next Tab press starts from the FIRST
 * tabbable element rather than from wherever focus happens to be — architecture-audit.md §43.
 *
 * `probeFocusReveal` walks the tab order with Tab, and Tab moves focus RELATIVE to whatever currently
 * holds it. `anchorToTop` (Ctrl+End) resets NVDA's own quick-navigation CARET, which is a completely
 * separate piece of state from DOM focus — so a probe that ran earlier and left a form field focused (a
 * disclosure probe, a form fill) left it focused THROUGH the anchor, and every Tab after that walked from
 * THAT control rather than from the top. Measured on one real page, one URL, two capture paths: the
 * corpus path happened to leave focus on "Security question" (panel reachable in 1 Tab); the real-page
 * path left it on "Daytime telephone" (8 Tabs never reached it) — the SAME page, reported two different
 * verdicts, because of a precondition established by an earlier, unrelated probe.
 *
 * DELIBERATELY NOT THE SAME FIX AS THE CARET'S. Moving the CARET to a known position costs an element —
 * "quick navigation can never reach the element the caret is on" — which is why the anchor is `Control+End`
 * and not `Control+Home`. DOM focus has no such defect: `document.activeElement.blur()` produces the
 * identical `focusout` a real Tab-away would. `blur()` ALONE does not give this probe what it needs, though:
 * it puts `document.activeElement` on `<body>`, but Chromium keeps its sequential focus navigation starting
 * point on the blurred control, so its own next Tab goes to the control AFTER it (A11-746). What moves the
 * starting point to the top is the temporary anchor `FOCUS_RESET_EXPRESSION` focuses and removes (A11-666),
 * and `focus-reset-mid-page-cdp.test.ts` is the proof: from b, c and e, reached by Tab, one Tab after the
 * reset lands on the first control, and a blur-only reset from c lands on d. What NVDA does on that Tab is
 * recorded in `docs/focus-reset-under-nvda-a11-746.md`.
 *
 * A DIAGNOSTIC ACTION, not evidence: blurring is something THIS PROBE does to establish a known starting
 * condition, the same status `anchorToTop`/`parkPointer` already have. It runs once, before the very
 * first Tab of `walkToReveal`'s loop, so it cannot retroactively change what an EARLIER probe observed.
 *
 * **THIS `el.blur()` FIRES A REAL `focusout`, AND THAT IS THE WHOLE RISK.** `known-gaps.md` §42 moved the
 * focus-event listener install to before the capture's own first `anchorToTop()` and deleted
 * `focusLossEvidence`'s (`packages/judge/src/rules.ts`) `i === 0` exception, on the reasoning that a real
 * listener is now watching from the very start — so `log[0]` no longer needs a special case. That reasoning
 * is right about every OTHER blur on the page and wrong about THIS one: this blur is not a page behaviour,
 * it is capture-side bookkeeping (`installFocusEventListenerBeforeFirstFocus`, `capture-core.ts`, is what
 * connects the two files, and neither names the other). An orphaned `focusout` with no matching `focusin`
 * is F55's exact signature, so without the bracket below this probe's OWN diagnostic action would be
 * reported as a WCAG 2.4.7 failure against a page that did nothing wrong -- worse than the false positives
 * §42 fixed, because it is caused by us and indistinguishable from a real one. So the listener is detached
 * immediately before the blur and reattached immediately after, INSIDE the same page-side expression --
 * an omission rather than a marker, so no future reorder of the probes or of §42's own fix can silently
 * reopen this. Since A11-666 the script also focuses and removes a temporary element to move the
 * sequential-focus starting point (`FOCUS_RESET_EXPRESSION`), which DOES fire `focusin`, so both listeners are
 * bracketed now.
 *
 * `startMoved` says whether that temporary element took focus, so the starting point actually moved; it is
 * passed on unchanged and `focusResetOutcome` (capture-pure.ts) records it on the mark with the `why`.
 *
 * @returns {Promise<{ blurred: boolean | null, logSuppressed: boolean, startMoved?: boolean | null, targetMatch: UsablePageTarget["targetMatch"] | null,
 *                      targetUrl: string | undefined, expectedUrl: string | null, candidates: number | undefined,
 *                      error?: string }>}
 */
export async function resetFocusToDocumentStart(): Promise<{
    blurred: boolean | null; logSuppressed: boolean; startMoved?: boolean | null; heldBefore?: string | null; heldAfter?: string | null; scope?: "dialog" | "document" | "unreadable" | null; targetMatch: UsablePageTarget["targetMatch"] | null;
    targetUrl: string | undefined; expectedUrl: string | null; candidates: number | undefined;
    error?: string;
}> {
  try {
    const { value, targetMatch, targetUrl, expectedUrl, candidates } = await evaluateOnPageTarget(FOCUS_RESET_EXPRESSION);
    return {
      blurred: value?.blurred ?? null, logSuppressed: !!value?.logSuppressed, startMoved: value?.startMoved ?? null,
      heldBefore: value?.heldBefore ?? null, heldAfter: value?.heldAfter ?? null,
      scope: resetScope(value?.scope),
      targetMatch, targetUrl, expectedUrl, candidates,
    };
  } catch (error) {
    // A failed reset is not a claim that focus is still wherever it was -- it is a claim that NOTHING is
    // known, and `focusResetOutcome` (capture-pure.ts) reads `blurred: null` as exactly that: `applied:
    // false`, distinct from `blurred: false` ("confirmed nothing needed blurring").
    return {
      blurred: null, logSuppressed: false, targetMatch: null, targetUrl: undefined, expectedUrl: null,
      candidates: undefined, error: (error as Error).message,
    };
  }
}

/** Watch the loaded page from here (A11-1046). Never throws: a page with no watch answers "not as loaded". */
export async function installPageStateWatch(): Promise<void> {
  try {
    await evaluateOnPageTarget(PAGE_WATCH_INSTALL_EXPRESSION);
  } catch (error) {
    void error;
  }
}

/**
 * Put focus and scroll back where the last load left them, and ask whether the page is as that load left it (A11-1046). The
 * page's answer is returned unread and a failure is thrown: `reloadUnlessAsLoaded` (walk-start-reload.ts) decides.
 */
export async function restorePageAsLoaded(): Promise<unknown> {
  return (await evaluateOnPageTarget(PAGE_WATCH_RESTORE_EXPRESSION)).value;
}

/** Is a modal dialog open right now (A11-698)? `null` when the page cannot be read: never "no dialog". */
export async function readOpenDialog(): Promise<DialogAtStart | null> {
  try {
    const { value } = await evaluateOnPageTarget(DIALOG_AT_START_EXPRESSION);
    return readDialogAtStart(value);
  } catch {
    return null;
  }
}

/** Is focus inside the open modal dialog (A11-698)? `null` when none is open or the read failed. */
export async function focusIsInsideOpenDialog(): Promise<boolean | null> {
  try {
    const { value } = await evaluateOnPageTarget(WALK_BEGAN_INSIDE_EXPRESSION);
    return typeof value === "boolean" ? value : null;
  } catch {
    return null;
  }
}

export type SealedModalEntry = {
  /** `null` when the page could not be read: never "not sealed". */
  sealed: boolean | null;
  /** Focus was read back inside the sealing modal. */
  entered: boolean;
  moved: boolean;
  name: string | null;
  focused: string | null;
  why: string;
  /** Whether the page was still sealed when read after the entry (A11-1244): `false` no longer, or never; `null` unread. */
  sealedAfter: boolean | null;
};

type SealedModalState = { sealed: boolean; inside: boolean; name: string | null; focused: string | null };

async function readSealedModal(): Promise<SealedModalState | null> {
  try {
    const { value } = await evaluateOnPageTarget(SEALED_MODAL_STATE_EXPRESSION);
    return typeof value?.sealed === "boolean" ? value as SealedModalState : null;
  } catch {
    return null;
  }
}

/** Is what has focus somewhere NVDA types into? An unread focus is not `clear`. */
async function focusIsClear(): Promise<boolean> {
  try {
    const { value } = await evaluateOnPageTarget(FOCUS_DESCRIPTOR_EXPRESSION);
    return focusTypesIntoPage(value as FocusDescriptor) === "clear";
  } catch {
    return false;
  }
}

/**
 * Put focus inside a modal that seals the page, so NVDA can read it (A11-819): from `body` it reaches neither the page
 * nor the dialog (A11-801). Moves nothing on a page that is not sealed, or when focus is already inside and types
 * nothing. `entered` is what the read back says, never what the move claimed. Never throws.
 */
export async function enterSealedModal(): Promise<SealedModalEntry> {
  const unmoved = { entered: false, moved: false, name: null, focused: null };
  const before = await readSealedModal();
  if (!before) return { ...unmoved, sealed: null, sealedAfter: null, why: "the page could not be read" };
  if (!before.sealed) return { ...unmoved, sealed: false, sealedAfter: false, focused: before.focused, why: "no modal seals the page" };
  const clear = await focusIsClear();
  if (before.inside && clear) {
    return { sealed: true, sealedAfter: true, entered: true, moved: false, name: before.name, focused: before.focused, why: "focus was already inside" };
  }
  let moved = false;
  try {
    moved = (await evaluateOnPageTarget(enterSealedModalExpression(!clear))).value?.moved === true;
  } catch (error) {
    void error; // the read back below says where focus is, whether or not the move answered
  }
  const after = await readSealedModal();
  const entered = after?.sealed === true && after.inside;
  return { sealed: true, sealedAfter: after?.sealed ?? null, entered, moved, name: after?.name ?? before.name, focused: after?.focused ?? null, why: whyAfterMove(after, moved) };
}

/** Why the entry ended as it did, from the read back after the move. */
function whyAfterMove(after: SealedModalState | null, moved: boolean): string {
  if (!after) return "focus could not be read back";
  if (!after.sealed) return "the page was no longer sealed";
  if (!after.inside) return "nothing in the modal took focus";
  return moved ? "focus was moved inside" : "focus was inside and nothing else in the modal took it";
}

const TABBABLE_SELECTOR = "a[href],area[href],button:not([disabled]),input:not([disabled]):not([type=hidden]),select:not([disabled]),textarea:not([disabled]),summary,iframe,[contenteditable=true],[tabindex]:not([tabindex^='-'])";

/**
 * Page side: every element `selector` finds in `root` and in the open shadow roots under it, nested ones too (A11-1244). A
 * closed root is not seen by any page script.
 */
const DEEP_MATCHES_SOURCE = `function deepMatches(root, selector) {
  const found = [...root.querySelectorAll(selector)];
  for (const host of root.querySelectorAll("*")) if (host.shadowRoot) found.push(...deepMatches(host.shadowRoot, selector));
  return found;
}`;

/**
 * How many elements match the walk's selector (A11-666), hidden ones and those in open shadow roots included. A CHANGE DETECTOR, not a count of stops:
 * the walk-start reload compares it with its value at load (A11-762), and a control that only scrolling reveals (a
 * back-to-top button) must not read as a changed page. `tabStopCount` answers what Tab can reach. Null when unreadable.
 */
export async function tabbableCount(): Promise<number | null> {
  return pageNumber(`(${DEEP_MATCHES_SOURCE})(document, ${JSON.stringify(TABBABLE_SELECTOR)}).length`);
}

/**
 * The walk's tab stops, as the page counts them: the census's `TAB_STOP_SOURCE` over the walk's wider selector (A11-892).
 * An `<area>` and a control in a `<canvas>`'s fallback content have no box yet take Tab, so they are counted as the
 * selector finds them. An `[inert]` host takes out what is in its shadow root too, which `closest` there cannot see.
 */
export const TAB_STOP_COUNT_EXPRESSION = `(() => {
  const tabStop = ${TAB_STOP_SOURCE};
  const inInertHost = (el) => {
    const host = el.getRootNode().host;
    return Boolean(host) && (Boolean(host.closest("[inert]")) || inInertHost(host));
  };
  return (${DEEP_MATCHES_SOURCE})(document, ${JSON.stringify(TABBABLE_SELECTOR)})
    .filter((el) => !inInertHost(el) && (el.localName === "area" || el.closest("canvas") || tabStop(el))).length;
})()`;

/** How many elements Tab can reach: says an empty walk's page has none. Null when unreadable. */
export async function tabStopCount(): Promise<number | null> {
  return pageNumber(TAB_STOP_COUNT_EXPRESSION);
}

/** `performance.timeOrigin`, which differs once the document is replaced (A11-943). Null when unreadable. */
export async function documentOrigin(): Promise<number | null> {
  return pageNumber("performance.timeOrigin");
}

/** `false` only when the page says it does not hold the keyboard (A11-943); an unreadable page is not a "no". */
export async function pageHoldsKeyboard(): Promise<boolean> {
  try {
    return (await evaluateOnPageTarget("document.hasFocus()")).value !== false;
  } catch (error) {
    void error; // no answer is not "the keyboard is elsewhere"
    return true;
  }
}

/** What the page says of itself right now (A11-990): the record of its `visibility` messages may be out of date. */
export async function pageVisibility(): Promise<{ visibilityState: string; hasFocus: boolean } | { error: string }> {
  try {
    const { value } = await evaluateOnPageTarget("({ visibilityState: document.visibilityState, hasFocus: document.hasFocus() })");
    return value ?? { error: "the page gave no answer" };
  } catch (error) {
    return { error: (error as Error).message };
  }
}

async function pageNumber(expression: string): Promise<number | null> {
  try {
    const { value } = await evaluateOnPageTarget(expression);
    return typeof value === "number" ? value : null;
  } catch {
    return null;
  }
}

/**
 * Where does focus sit RIGHT NOW (A11-666)? Read over CDP after each Tab of the walk.
 *
 * inPage is document.hasFocus(): false exactly when focus has left the page's document and its frames for the
 * browser's own UI. identity is `<frame path>|<host id>`: the backendNodeId of the deepest active element the page's
 * own scripts see (through open shadow roots and same-origin frames). Where the focus is further inside it, in a
 * closed or a browser-made shadow root (a media or a date control), it is `<frame path>|<host id>><part id>`, with the
 * innermost part (A11-1257), so that the walk tells the control's stops apart. null where it cannot be named exactly: in
 * a cross-origin frame, in a frame inside a closed or browser-made shadow root, and where reading the inside fails.
 * Never throws: a failed read is { inPage: null, identity: null, pageAnswered }, which the walk treats as unknown while
 * the page answered.
 */
export const FOCUS_IDENTITY_EXPRESSION = `(() => {
  const path = [];
  let el = document.activeElement;
  let crossOrigin = false;
  for (let guard = 0; el && guard < 50; guard += 1) {
    if (el.shadowRoot && el.shadowRoot.activeElement) { el = el.shadowRoot.activeElement; continue; }
    if (el.tagName === "IFRAME" || el.tagName === "FRAME") {
      const inner = el.contentDocument;
      if (!inner) { crossOrigin = true; break; }
      path.push(Array.prototype.indexOf.call(el.ownerDocument.querySelectorAll("iframe,frame"), el));
      if (!inner.activeElement || inner.activeElement === inner.body) break;
      el = inner.activeElement; continue;
    }
    break;
  }
  return { el, path: path.join("/"), crossOrigin, hasFocus: document.hasFocus() };
})()`;

export async function focusedElementIdentity(): Promise<{ inPage: boolean | null; identity: string | null; pageAnswered: boolean }> {
  // pageAnswered (A11-692): false only while there is no page to ask (no target, or the socket never opened).
  let pageAnswered = false;
  try {
    const target = await pageTarget();
    const socket = openCdpSocket(target.webSocketDebuggerUrl);
    try {
      await once(socket, "open", CDP_READY_TIMEOUT_MS);
      pageAnswered = true;
      const send = pageSender(socket);
      const flags = await send("Runtime.evaluate", {
        expression: `(() => { const r = ${FOCUS_IDENTITY_EXPRESSION}; return { hasFocus: r.hasFocus, path: r.path, crossOrigin: r.crossOrigin }; })()`,
        returnByValue: true,
      });
      const { hasFocus, path, crossOrigin } = flags?.result?.value ?? {};
      if (typeof hasFocus !== "boolean") return { inPage: null, identity: null, pageAnswered };
      if (!hasFocus || crossOrigin) return { inPage: hasFocus, identity: null, pageAnswered };
      const element = await send("Runtime.evaluate", { expression: `${FOCUS_IDENTITY_EXPRESSION}.el`, returnByValue: false });
      const objectId = element?.result?.objectId;
      if (!objectId) return { inPage: true, identity: null, pageAnswered };
      const named = await nameElement(send, objectId);
      return { inPage: true, identity: named === null ? null : `${path}|${named}`, pageAnswered };
    } finally {
      try { socket.close(); } catch (error) { void error; }
    }
  } catch {
    return { inPage: null, identity: null, pageAnswered };
  }
}

/** How many shadow roots deep a focused part is looked for. */
const PART_DEPTH_LIMIT = 50;

/** The name of the stop whose element `objectId` holds, asked over `send`; null when DevTools names no node for it. */
async function nameElement(send: PageSend, objectId: string): Promise<string | null> {
  const described = await send("DOM.describeNode", { objectId });
  const host: DomNode | undefined = described?.node;
  return typeof host?.backendNodeId === "number" ? nameWithin(send, host) : null;
}

/**
 * The name of the stop whose element is `host`, asked over `send`: `<host id>`, or `<host id>><part id>` when the focus is
 * further inside. Null when it cannot be named exactly or the inside cannot be read, never the host alone: every stop of
 * that control would then look like the same element (A11-1257).
 */
async function nameWithin(send: PageSend, host: DomNode): Promise<string | null> {
  try {
    const part = await innermostFocused(send, host, PART_DEPTH_LIMIT);
    return part ? partName(host, part) : null;
  } catch {
    return null;
  }
}

/** The name of `part`, which had the focus inside `host` or is `host`; null for a frame, whose own focus is not followed. */
function partName(host: DomNode, part: DomNode): string | null {
  if (part === host) return String(host.backendNodeId);
  return part.localName === "iframe" || part.localName === "frame" ? null : `${host.backendNodeId}>${part.backendNodeId}`;
}

/**
 * The innermost element with the focus inside `node`, through shadow roots of every type; `node` itself when nothing inside
 * has it, null below `rootsLeft` roots. Read over `send`.
 */
async function innermostFocused(send: PageSend, node: DomNode, rootsLeft: number): Promise<DomNode | null> {
  const inner = await focusedInShadowRoot(send, node);
  if (!inner) return node;
  return rootsLeft > 0 ? innermostFocused(send, inner, rootsLeft - 1) : null;
}

/**
 * The element with the focus in the shadow root of `node`; null when it has no root or nothing there has it. A page's
 * scripts cannot see into a closed or a browser-made root; DevTools can, over `send`. Throws when the root cannot be read.
 */
async function focusedInShadowRoot(send: PageSend, node: DomNode): Promise<DomNode | null> {
  const [root] = node.shadowRoots ?? [];
  if (!root) return null;
  const active = await activeElementOf(send, root);
  return active.subtype === "null" ? null : describedNode(send, active.objectId);
}

/** What `document.activeElement` is to a page, for the shadow root `root`, read over `send`. */
async function activeElementOf(send: PageSend, root: DomNode) {
  const resolved = await send("DOM.resolveNode", { backendNodeId: root.backendNodeId });
  const reply = await send("Runtime.callFunctionOn", { objectId: resolved?.object?.objectId, functionDeclaration: "function () { return this.activeElement; }" });
  return reply?.result ?? {};
}

/** What DevTools says, over `send`, of the element `objectId` holds. Throws when it names no node. */
async function describedNode(send: PageSend, objectId: string | undefined): Promise<DomNode> {
  const described = await send("DOM.describeNode", { objectId });
  const node = described?.node;
  if (typeof node?.backendNodeId !== "number") throw new TypeError("the focused part of a shadow root could not be read");
  return node;
}

/**
 * Page side: the rendered, non-inert elements `selector` finds in `doc`, in tab order (positive `tabindex` first, then document
 * order). The one rule for both counts below.
 */
const TAB_ORDER_SOURCE = `(doc, selector) => {
  const rendered = (e) => {
    if (e.closest("[inert]")) return false;
    const style = getComputedStyle(e);
    return style.visibility !== "hidden" && style.display !== "none" && e.getClientRects().length > 0;
  };
  const index = (e) => { const n = parseInt(e.getAttribute("tabindex"), 10); return Number.isNaN(n) ? 0 : n; };
  const all = Array.prototype.filter.call(doc.querySelectorAll(selector), rendered);
  const positive = all.filter((e) => index(e) > 0).sort((a, b) => index(a) - index(b));
  return positive.concat(all.filter((e) => index(e) <= 0));
}`;

/**
 * Page side, run on an element (A11-1220): how many rendered tab stops come before it. Null when the element is not one
 * `TABBABLE_SELECTOR` finds, as `TABBABLE_AFTER_FUNCTION` answers, and where "none before" cannot be said: a shadow root ahead of it holds
 * what the selector does not see.
 */
export const TABBABLE_BEFORE_FUNCTION = `function (selector) {
  const at = (${TAB_ORDER_SOURCE})(this.ownerDocument, selector).indexOf(this);
  if (at !== 0) return at < 0 ? null : at;
  const unseen = Array.prototype.some.call(this.ownerDocument.querySelectorAll("*"),
    (host) => host.shadowRoot && (host.compareDocumentPosition(this) & Node.DOCUMENT_POSITION_FOLLOWING));
  return unseen ? null : 0;
}`;

/**
 * Page side, run on the last recorded stop's element (A11-710): how many rendered, non-inert tabbable elements follow it in tab
 * order (positive `tabindex` first, then document order). Null when the element is not one `TABBABLE_SELECTOR` finds, so the
 * walk is never told "nothing ahead" about a page this read cannot see into (shadow roots, cross-origin frames).
 */
export const TABBABLE_AFTER_FUNCTION = `function (selector) {
  const order = (${TAB_ORDER_SOURCE})(this.ownerDocument, selector);
  const at = order.indexOf(this);
  return at < 0 ? null : order.length - 1 - at;
}`;

/** Page side, run on an element: focus it with the F55 focus-event listeners detached, as `FOCUS_RESET_EXPRESSION` does. */
export const FOCUS_ELEMENT_QUIETLY_FUNCTION = `function () {
  const onIn = window.__a11yFocusIn;
  const onOut = window.__a11yFocusOut;
  if (onIn) document.removeEventListener("focusin", onIn, true);
  if (onOut) document.removeEventListener("focusout", onOut, true);
  try { this.focus({ preventScroll: true }); } finally {
    if (onIn) document.addEventListener("focusin", onIn, true);
    if (onOut) document.addEventListener("focusout", onOut, true);
  }
  return this.matches(":focus");
}`;

const LEFT_PAGE_FOCUS_EXPRESSION = `(() => {
  const el = document.activeElement;
  const name = el && el.getAttribute ? (el.getAttribute("aria-label") || el.getAttribute("title") || (el.textContent || "").trim().slice(0, 60)) : null;
  return {
    tag: el && el.tagName ? el.tagName.toLowerCase() : null,
    role: el && el.getAttribute ? el.getAttribute("role") : null,
    name: name || null,
    visibility: document.visibilityState,
  };
})()`;

/**
 * The nodes a recorded stop's `identity` names, when they are in the top document: `host`, which the page's tab stops can be
 * counted from, and `part`, which had the focus (the host itself when nothing inside it did).
 */
function topDocumentNodes(identity: string | null): TopDocumentNodes | null {
  const match = identity === null ? null : /^\|(\d+)(?:>(\d+))?$/.exec(identity);
  return match ? { host: Number(match[1]), part: Number(match[2] ?? match[1]) } : null;
}

/** One CDP command on an open page socket. */
type PageSend = Parameters<Parameters<typeof withPageSocket<number | null>>[0]>[0];

/** Sends commands over an open page `socket`, each under its own id, and gives each reply. */
function pageSender(socket: WebSocket) {
  if (socket instanceof EventTarget) setMaxListeners(0, socket);
  let id = 0;
  return (method: string, params: object) => {
    id += 1;
    const reply = waitForResult(socket, id, AX_TREE_TIMEOUT_MS);
    socket.send(JSON.stringify({ id, method, params }));
    return reply;
  };
}

/** One short-lived CDP socket on the page target, for the walk reads below. Never throws: `null` when it could not be used. */
async function withPageSocket<T>(use: (send: (method: string, params: object) => Promise<any>) => Promise<T>): Promise<T | null> { // eslint-disable-line @typescript-eslint/no-explicit-any -- CDP replies are untyped JSON
  try {
    const target = await pageTarget();
    const socket = openCdpSocket(target.webSocketDebuggerUrl);
    try {
      await once(socket, "open", CDP_READY_TIMEOUT_MS);
      return await use(pageSender(socket));
    } finally {
      try { socket.close(); } catch (error) { void error; }
    }
  } catch {
    return null;
  }
}

/** Rendered tab stops before the element a recorded stop's `identity` names (A11-1220); null when that cannot be read. */
export async function readTabStopsBefore(identity: string | null): Promise<number | null> {
  return withPageSocket((send) => countTabStopsAt(send, identity, TABBABLE_BEFORE_FUNCTION));
}

/** What the page says when its document has lost focus (A11-710): where focus sits, and how many tabbable elements follow the last stop. */
export async function readLeftPageEvidence(lastIdentity: string | null) {
  const read = await withPageSocket(async (send) => {
    const focus = (await send("Runtime.evaluate", { expression: LEFT_PAGE_FOCUS_EXPRESSION, returnByValue: true }))?.result?.value ?? null;
    return { focus, tabbableAfter: await countTabStopsAt(send, lastIdentity, TABBABLE_AFTER_FUNCTION) };
  });
  return read ?? { focus: null, tabbableAfter: null };
}

/** Over `send`, what `countFunction` counts for the element `identity` names; null when it is in a frame or cannot be resolved. */
async function countTabStopsAt(send: PageSend, identity: string | null, countFunction: string): Promise<number | null> {
  const nodeId = topDocumentNodes(identity)?.host;
  if (nodeId === undefined) return null;
  const objectId = (await send("DOM.resolveNode", { backendNodeId: nodeId }))?.object?.objectId;
  if (!objectId) return null;
  const counted = await send("Runtime.callFunctionOn", {
    objectId, functionDeclaration: countFunction, arguments: [{ value: TABBABLE_SELECTOR }], returnByValue: true,
  });
  const value = counted?.result?.value;
  return typeof value === "number" ? value : null;
}

/** Put DOM focus back on the last recorded stop, out of the F55 focus-event log (A11-710). True when the element took focus. */
export async function refocusStop(identity: string | null): Promise<boolean> {
  const nodeId = topDocumentNodes(identity)?.part;
  if (nodeId === undefined) return false;
  const took = await withPageSocket(async (send) => {
    const objectId = (await send("DOM.resolveNode", { backendNodeId: nodeId }))?.object?.objectId;
    if (!objectId) return false;
    const done = await send("Runtime.callFunctionOn", { objectId, functionDeclaration: FOCUS_ELEMENT_QUIETLY_FUNCTION, returnByValue: true });
    return done?.result?.value === true;
  });
  return took === true;
}

/**
 * What URL is the browser showing RIGHT NOW?
 *
 * Needed because a form probe on a real site can NAVIGATE. Submitting Wikipedia's search moved the browser
 * to a different page, and the post-submit field re-read then described that page instead — which
 * `validationErrorIsSilent` read as "a form was submitted and no error was announced", i.e. a 3.3.1
 * failure, on a form that had worked perfectly.
 *
 * Every synthetic page in this corpus calls `preventDefault()`, so submitting never navigated and the
 * distinction never arose. In the wild it is the ordinary case.
 *
 * Returns null rather than throwing: not knowing the URL must degrade the evidence, never fail a capture.
 */
export async function currentPageUrl() {
  try {
    return (await pageTarget()).url ?? null;
  } catch {
    return null;
  }
}

/** Sends `Page.enable` and waits for its reply. No reply, or a refused one, leaves the navigation to go ahead. */
async function enablePageEvents(socket: WebSocket): Promise<void> {
  const reply = waitForResult(socket, 1, PAGE_ENABLE_TIMEOUT_MS);
  socket.send(JSON.stringify({ id: 1, method: "Page.enable" }));
  try { await reply; } catch (error) { void error; /* navigate anyway: the load wait has its own limit */ }
}

/** Never resolves: rejects when the socket closes, so a dead browser is not waited for as a slow page. */
function rejectsWhenClosed(socket: WebSocket): Promise<never> {
  const closed = new Promise<never>((_resolve, reject) => {
    // `browser-lost`, so the worker retakes it on a fresh browser, as it does one lost later in the capture.
    socket.addEventListener("close", () => reject(captureFault(FAULT.BROWSER_LOST, CONNECTION_CLOSED)), { once: true });
  });
  closed.catch(() => undefined); // our own close, after the navigation, has nobody waiting
  return closed;
}

/**
 * Never resolves: rejects when the browser says the tab's renderer crashed (A11-1120). The socket stays open and nothing sent
 * to the page is answered after it, so without this the crash is waited for as a slow page.
 */
function rejectsWhenCrashed(socket: WebSocket): Promise<never> {
  const crashed = new Promise<never>((_resolve, reject) => {
    socket.addEventListener("message", (event) => {
      if (!String(event.data).includes("Inspector.targetCrashed")) return;
      if (JSON.parse(String(event.data)).method !== "Inspector.targetCrashed") return;
      reject(captureFault(FAULT.PAGE_NEVER_ANSWERED, "the page never answered: its renderer crashed while it loaded"));
    });
  });
  crashed.catch(() => undefined); // a crash after the navigation ended has nobody waiting
  return crashed;
}

/** `Runtime.evaluate` of a by-value expression on an open socket, answering null when it fails (A11-726: a failed read keeps the load wait going). */
async function evaluateOn(socket: WebSocket, id: number, expression: string): Promise<Untyped> {
  const reply = waitForResult(socket, id, PAGE_READ_TIMEOUT_MS);
  socket.send(JSON.stringify({ id, method: "Runtime.evaluate", params: { expression, returnByValue: true } }));
  try { return (await reply)?.result?.value ?? null; } catch { return null; }
}

/**
 * Resolve the reply whose `id` matches, as opposed to an EVENT (navigation-load.ts).
 * @param {WebSocket} socket @param {number} id @param {number} timeoutMs
 * @returns {Promise<any>}
 */
function waitForResult(socket: WebSocket, id: number, timeoutMs: number): Promise<Untyped> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`CDP: no reply to ${id} within ${timeoutMs}ms`)), timeoutMs);
    socket.addEventListener("message", (event) => {
      const message = JSON.parse(String(event.data));
      if (message.id !== id) return;
      clearTimeout(timer);
      if (message.error) reject(new Error(`CDP error: ${message.error.message}`));
      else resolve(message.result);
    });
  });
}

/**
 * @param {WebSocket} socket @param {string} event @param {number} timeoutMs
 * @returns {Promise<void>}  the hint `new Promise()` needs for a `resolve()` taking no argument
 */
function once(socket: WebSocket, event: string, timeoutMs: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`CDP: no '${event}' within ${timeoutMs}ms`)), timeoutMs);
    socket.addEventListener(event, () => { clearTimeout(timer); resolve(); }, { once: true });
    socket.addEventListener("error", () => { clearTimeout(timer); reject(new Error("CDP socket error")); }, { once: true });
  });
}

/**
 * A11-879: drop the blank page a cold launch opened on from the window's history, so that Back on the requested page
 * leads nowhere, as it did when the page was on the command line. False when the browser would not.
 */
export async function forgetLaunchPage(): Promise<boolean> {
  return await withPageSocket((send) => send("Page.resetNavigationHistory", {})) !== null;
}

/**
 * Close every page target of the reused browser except one, over the DevTools port (A11-650).
 *
 * A capture leaves the browser up for the next one, and whatever tabs a page opened (a popup, a window.open)
 * stay with it, each holding a renderer. The first listed page is the window the next capture navigates, so
 * it is the one kept. Best effort and bounded: a browser that will not answer is the over-limit check's
 * business, which ends it outright.
 *
 * @returns how many tabs it asked to close
 */
export async function closeSurplusTabs(
  { fetchImpl = fetch, timeoutMs = 3_000 }: { fetchImpl?: typeof fetch; timeoutMs?: number } = {},
): Promise<number> {
  const listed = await fetchImpl(endpoint("/json/list"), { signal: AbortSignal.timeout(timeoutMs) });
  if (!listed.ok) throw new Error(`CDP /json/list returned HTTP ${listed.status}`);
  const targets: { id?: string; type?: string; url?: string; webSocketDebuggerUrl?: string }[] = await listed.json();
  // The same eligibility `choosePageTarget` applies: a devtools page or one nothing can attach to is never the window kept.
  const pages = targets.filter((t) => t.type === "page" && typeof t.id === "string"
    && !t.url?.startsWith("devtools://") && typeof t.webSocketDebuggerUrl === "string");
  const surplus = pages.slice(1);
  await Promise.all(surplus.map((t) =>
    fetchImpl(endpoint(`/json/close/${t.id}`), { signal: AbortSignal.timeout(timeoutMs) })));
  return surplus.length;
}

/**
 * Where `FORM_INPUT_CENSUS_EXPRESSION` stops listing -- #170. A real page's form rarely passes a hundred controls
 * (IKEA's 100 is the largest measured); ten times that bounds the payload without ever truncating one we
 * have seen, and `total` on the mark says when it did.
 */
export const FORM_INPUT_CAP = 1000;

/** One control as `FORM_INPUT_CENSUS_EXPRESSION` reports it; the optional keys are absent, never `false`, when not examined. */
export type FormInputEntry = {
  tag: string; type: string | null; autocomplete: string | null;
  form?: number; required: boolean; pasteCancelled?: boolean; populatedFromEarlier?: boolean;
};

/**
 * The value `populatedFromEarlier` writes into the earlier email field. Not a plausible address, so a page that
 * validates or autocorrects on `input` has no reason to keep it, and a copy of it into the later field is
 * recognisable. It is written, announced and then put back (`FORM_INPUT_CENSUS_EXPRESSION`).
 */
export const FORM_INPUT_SENTINEL = JSON.stringify("a11ign-census-sentinel@invalid");

/**
 * EVERY FORM CONTROL'S `autocomplete` ATTRIBUTE -- #170, the census 1.3.5's rule has been waiting for.
 *
 * `addUnidentifiedInputPurpose` (`packages/judge/src/rules.ts`) reads `formInputs` and has never had
 * anything to read: `autocomplete` is an HTML attribute with no accessibility-tree equivalent, so NVDA
 * cannot report it, exactly as `media`'s `autoplay` cannot be. Same channel, same reasoning, different
 * attribute.
 *
 * THE ATTRIBUTE, NEVER THE PROPERTY. `el.autocomplete` is the IDL value, which the browser normalises and
 * returns as "" for a token it does not recognise -- the malformed `fname` F107's syntactic half exists to
 * catch would read as no value at all. `getAttribute` returns what the author wrote, and `null` when
 * there is no attribute: the rule treats null, "", "on" and "off" as making no claim about purpose.
 *
 * ONE ENTRY PER CONTROL, WITH OR WITHOUT THE ATTRIBUTE. A control with no `autocomplete` is reported with
 * `autocomplete: null`, never skipped: "no control carries the attribute" and "no control was examined"
 * must come back as different values, and skipping would make them the same empty list. `total` counts
 * every control and `elements` is capped, so a truncated list says so (`FORM_INPUT_CAP`).
 *
 * `input` (not `type=hidden`, which collects nothing from the user), `select` and `textarea` -- the
 * controls `autocomplete` applies to. `type` is the attribute lower-cased, "text" when absent (the
 * browser's own default), and `null` for `select`/`textarea`, which have no type attribute.
 *
 * `pasteCancelled`, ON PASSWORD FIELDS ONLY -- #4314, the evidence 3.3.8's `addPasteCancelledPassword` (#4259) reads.
 * A cancelable `paste` event is dispatched at the field and `defaultPrevented` is the answer: that reads the
 * OUTCOME of `onpaste="return false"` and of `addEventListener("paste", ...)` alike, where a markup scan sees
 * only the first. `dispatchEvent` returns false exactly when a listener cancelled it. The event carries no
 * clipboard data and inserts no text. Every other control has NO `pasteCancelled` key: absent means not
 * examined, and is never `false`. A listener the page registers still runs, so a page that logs pastes logs one.
 *
 * `form`, `required` AND `populatedFromEarlier` -- #4361, the evidence 3.3.7's `addRedundantEntry` (#4355) reads.
 * `form` is the index of the control's owning form in `document.forms`, ABSENT (never -1) for a control with none: absent
 * is not known, and the rule then pairs nothing. `required` is the `required` property, which reflects the attribute
 * and nothing else (not `aria-required`, not script). `populatedFromEarlier` is on an `input[type=email]` that has an
 * earlier one in the SAME form, and nowhere else (absent = not examined, never `false`): the earlier field is given
 * `FORM_INPUT_SENTINEL` through the native value setter (a framework's controlled input only notices that route),
 * `input` and `change` are dispatched, one task passes, and the answer is whether the later field's value became
 * non-empty and differs from what it held. A field the server pre-filled does not count: it was not populated FROM
 * the earlier one. `true` is the criterion's "auto-populated" branch, `false` a field that stayed empty. Both fields
 * are restored afterwards.
 *
 * THIS ONE WRITES to the page's fields, which `autocomplete` and `pasteCancelled` do not (the paste event inserts
 * nothing). It is confined to email pairs in one form, restores in a `finally`, and presses no button
 * (`probeForms` does). A page listener runs on the sentinel: a page that logs input events logs two.
 * The expression is therefore ASYNC and `formInputCensus` evaluates it with `awaitPromise`.
 *
 * THE TOP DOCUMENT ONLY, like `domCensus`: a control inside a frame or a shadow root is not in
 * `querySelectorAll`'s reach. Named rather than discovered later.
 *
 * EXPORTED so `form-input-census.test.ts` runs the very string the page receives -- the evaluated literal,
 * not its source text with escapes undone by hand (#969's shape).
 */
export const FORM_INPUT_CENSUS_EXPRESSION = `(async () => {
  const controls = [...document.querySelectorAll("input, select, textarea")]
    .filter((el) => (el.getAttribute("type") || "").trim().toLowerCase() !== "hidden");
  const typeOf = (el) => el.tagName.toLowerCase() === "input"
    ? ((el.getAttribute("type") || "").trim().toLowerCase() || "text") : null;
  const listed = controls.slice(0, ${FORM_INPUT_CAP});
  const forms = [...document.forms];
  const entries = listed.map((el) => {
    const entry = { tag: el.tagName.toLowerCase(), type: typeOf(el), autocomplete: el.getAttribute("autocomplete") };
    const formIndex = el.form ? forms.indexOf(el.form) : -1;
    if (formIndex !== -1) entry.form = formIndex;
    entry.required = el.required === true;
    if (entry.type === "password") entry.pasteCancelled = !el.dispatchEvent(
      new ClipboardEvent("paste", { cancelable: true, bubbles: true }));
    return entry;
  });
  const setNative = (el, value) => Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(el, value);
  const announce = (el) => { for (const type of ["input", "change"]) el.dispatchEvent(new Event(type, { bubbles: true })); };
  const oneTask = () => new Promise((resolve) => setTimeout(resolve, 0));
  const probeEarlier = async (earlier, later) => {
    const earlierBefore = earlier.value;
    const laterBefore = later.value;
    try {
      setNative(earlier, ${FORM_INPUT_SENTINEL});
      announce(earlier);
      await oneTask();
      return later.value !== "" && later.value !== laterBefore;
    } finally {
      setNative(earlier, earlierBefore);
      announce(earlier);
      await oneTask();
      setNative(later, laterBefore);
      announce(later);
    }
  };
  for (const [index, el] of listed.entries()) {
    if (entries[index].type !== "email" || !el.form) continue;
    const earlier = listed.slice(0, index).filter((c) => typeOf(c) === "email" && c.form === el.form).at(-1);
    if (earlier) entries[index].populatedFromEarlier = await probeEarlier(earlier, el);
  }
  return { total: controls.length, elements: entries };
})()`;

/**
 * Form controls' `autocomplete` attributes, for 1.3.5 -- the `mediaCensus` of that criterion, and read at
 * the same moment (`censusBeforeNavigating`). See `FORM_INPUT_CENSUS_EXPRESSION` for what it reads and
 * why the attribute rather than the property.
 *
 * Returns `null` rather than throwing on total failure, and `null` means NOT CHECKED -- the rule makes no
 * claim on it. Carries `targetMatch`/`candidates`/`targetUrl`/`expectedUrl` like every
 * `pageTarget()`-dependent read, so a capture can say which document the list describes.
 *
 * @returns {Promise<{ elements: FormInputEntry[] | null,
 *   total: number | null, targetMatch: unknown, candidates: unknown, targetUrl: unknown, expectedUrl: unknown }
 *   | null>}
 */
export async function formInputCensus(): Promise<{
    elements: FormInputEntry[] | null;
    total: number | null; targetMatch: unknown; candidates: unknown; targetUrl: unknown; expectedUrl: unknown;
} |
    null> {
  try {
    const target = await pageTarget();
    const socket = openCdpSocket(target.webSocketDebuggerUrl);
    try {
      await once(socket, "open", CDP_READY_TIMEOUT_MS);
      const result = waitForResult(socket, 1, AX_TREE_TIMEOUT_MS);
      socket.send(JSON.stringify({
        id: 1,
        method: "Runtime.evaluate",
        params: { expression: withRealTimers(FORM_INPUT_CENSUS_EXPRESSION), returnByValue: true, awaitPromise: true },
      }));
      const value = (await result)?.result?.value;
      return {
        elements: Array.isArray(value?.elements) ? value.elements : null,
        total: typeof value?.total === "number" ? value.total : null,
        targetMatch: target.targetMatch, candidates: target.candidates,
        targetUrl: target.url, expectedUrl: captureUrls.expected,
      };
    } finally {
      try { socket.close(); } catch (error) { void error; }
    }
  } catch (error) {
    void error; // a diagnostic probe must never fail a capture; null reads as "not checked"
    return null;
  }
}

/**
 * Media elements the page declares, for 1.4.2 Audio Control.
 *
 * The DOM, not the accessibility tree, and that is not a shortcut: `autoplay` and `muted` are HTML
 * attributes with no accessibility-tree equivalent, so no screen reader can report them. This is the only
 * evidence in the pipeline that is not something NVDA said, which its ACT description states plainly.
 *
 * Worth the one extra CDP call because 1.4.2 is a NON-INTERFERENCE criterion under WCAG §5.2.5 — it applies
 * to all content whether or not it is relied upon — and because audio that starts on its own competes with
 * the synthetic speech a screen-reader user is listening to. It masks the interface rather than merely
 * annoying.
 *
 * Returns `null` rather than throwing on total failure, and `null` means NOT CHECKED.
 *
 * **Carries `targetMatch`/`candidates`/`targetUrl`/`expectedUrl`, exactly like `structuralCensus`/
 * `domCensus` — added 2026-09-06, and the gap it closes was worse than either of those two.** This is a
 * `pageTarget()`-dependent read like both of them, and until now it was the ONE census with no way to tell
 * a confirmed page from a fallback: 1.4.2's evidence could describe whatever document a navigating probe
 * (`probeRouteChange`) had left the tab on, with nothing recorded that could ever detect it, unlike the
 * other two censuses which at least reported `fallback` and were mistrusted only by an unrelated `candidates`
 * heuristic. See `known-gaps.md` §40.
 *
 * The caller (`navigateByStructureThenAudit`) still exports `.elements` to `result.media` unconditionally —
 * this function does not decide whether the read is trustworthy, matching `structuralCensus`/`domCensus`'s
 * own split between recording (here) and judging (`censusTargetIsSuspect`, `@a11ign/evidence`, which
 * this worker cannot import — see `field-match.ts`'s header for why).
 */
export async function mediaCensus() {
  const EXPRESSION = `Array.from(document.querySelectorAll("audio,video")).slice(0, 20).map((el) => ({
    tag: el.tagName.toLowerCase(),
    autoplay: el.autoplay === true,
    muted: el.muted === true || el.hasAttribute("muted"),
    controls: el.hasAttribute("controls"),
    loop: el.hasAttribute("loop"),
  }))`;
  try {
    const target = await pageTarget();
    const socket = openCdpSocket(target.webSocketDebuggerUrl);
    try {
      await once(socket, "open", CDP_READY_TIMEOUT_MS);
      const result = waitForResult(socket, 1, AX_TREE_TIMEOUT_MS);
      socket.send(JSON.stringify({
        id: 1,
        method: "Runtime.evaluate",
        // `returnByValue` so the result arrives as JSON rather than a remote object handle that would
        // need a second round trip to read.
        params: { expression: EXPRESSION, returnByValue: true },
      }));
      const value = (await result)?.result?.value;
      return {
        elements: Array.isArray(value) ? value : null,
        targetMatch: target.targetMatch, candidates: target.candidates,
        targetUrl: target.url, expectedUrl: captureUrls.expected,
      };
    } finally {
      try { socket.close(); } catch (error) { void error; }
    }
  } catch (error) {
    void error; // a diagnostic probe must never fail a capture; null reads as "not checked"
    return null;
  }
}

/**
 * One CDP socket on the page target, kept open for a whole capture (A11-702). The guard reads focus before EVERY
 * quick-navigation key, hundreds a capture; a socket per read (as every other read here does) would add seconds.
 * Opened lazily on the first `evaluate`, reopened if it dropped, closed by `close`. `evaluate` rejects on any failure.
 */
export function openPageSession(): {
  evaluate: (expression: string) => Promise<Untyped>;
  /** `sessionId` sends to a child target attached with `flatten: true` (A11-867); without it, to the page. */
  send: (method: string, params: Record<string, unknown>, sessionId?: string) => Promise<Untyped>;
  /** `sessionId` is the child target an event came from; `undefined` for the page's own. */
  onEvent: (handler: (method: string, params: Untyped, sessionId?: string) => void) => void;
  /** True once the first socket has gone: what was subscribed on it went with it, and another `send` would open a new one. */
  dropped: () => boolean;
  close: () => void;
} {
  let socket: WebSocket | null = null;
  let nextId = 1;
  let opened = 0;
  const handlers: Array<(method: string, params: Untyped, sessionId?: string) => void> = [];
  const connect = async (): Promise<WebSocket> => {
    if (socket && socket.readyState === WebSocket.OPEN) return socket;
    const target = await pageTarget();
    const fresh = openCdpSocket(target.webSocketDebuggerUrl);
    await once(fresh, "open", CDP_READY_TIMEOUT_MS);
    // Events (no id) go to the handlers; replies are matched by `send` itself.
    fresh.addEventListener("message", (event) => {
      const message = JSON.parse(String(event.data));
      if (message.id === undefined && message.method) for (const handler of handlers) handler(message.method, message.params, message.sessionId);
    });
    opened += 1;
    setMaxListeners(0, fresh); // one listener per reply awaited, and a page's frames are asked together (A11-867)
    socket = fresh;
    return fresh;
  };
  const send = async (method: string, params: Record<string, unknown>, sessionId?: string): Promise<Untyped> => {
    const live = await connect();
    const id = nextId++;
    // Its own listener, removed on reply: `waitForResult` never removes its own, and hundreds of them on one socket warn.
    const reply = new Promise<Untyped>((resolve, reject) => {
      const timer = setTimeout(() => { live.removeEventListener("message", onMessage); reject(new Error(`CDP: no reply to ${id}`)); }, AX_TREE_TIMEOUT_MS);
      const onMessage = (event: MessageEvent) => {
        const message = JSON.parse(String(event.data));
        if (message.id !== id) return;
        clearTimeout(timer);
        live.removeEventListener("message", onMessage);
        if (message.error) reject(new Error(`CDP error: ${message.error.message}`)); else resolve(message.result);
      };
      live.addEventListener("message", onMessage);
    });
    live.send(JSON.stringify({ id, method, params, sessionId }));
    return reply;
  };
  return {
    evaluate: async (expression) => (await send("Runtime.evaluate", { expression, returnByValue: true }))?.result?.value,
    send,
    onEvent: (handler) => { handlers.push(handler); },
    dropped: () => opened > 1 || (opened === 1 && socket?.readyState !== WebSocket.OPEN),
    close() {
      try { socket?.close(); } catch (error) { void error; }
      socket = null;
    },
  };
}
