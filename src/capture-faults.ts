// The faults a capture can end with, as CODES rather than as prose to be pattern-matched.
//
// Recovery used to be decided by running a regex over `error.message` -- on the guest in
// worker-recovery.ts, and on the host in capture-decisions.mjs. That couples behaviour to wording:
// rewording the mute error silently disables the retry, and because the unit tests hardcode the old
// wording they keep passing while production quietly stops recovering. A check that cannot
// discriminate is this project's recurring defect, and that was one of them.
//
// Two references say the same thing. *Secure by Design* (9.2.2, "Designing for failures") argues that
// failures which are expected in the domain should be modelled as explicit results rather than
// exceptions, so callers can inspect the failure TYPE. *The Product-Minded Engineer* ("Repackage
// Errors") is more direct: make runtime errors programmable by using specific error types and
// attaching structured metadata "rather than forcing callers to parse messages".
//
// A mute screen reader is not exceptional here -- it recurs often enough across a run that the corpus
// shows ~55% of NVDA instances dying before their 25-capture recycle -- so it is exactly the "expected
// domain failure" both books describe, rather than something to model as an exception.
export const FAULT = {
  /** NVDA is running and answering keystrokes, but has stopped speaking. Clears on a fresh NVDA. */
  SCREEN_READER_MUTE: "screen-reader-mute",
  /** NVDA would not start. Usually a guest still settling after auto-logon. */
  SCREEN_READER_START_FAILED: "screen-reader-start-failed",
  /** `screenReaderBackend: "own"` on a worker with no build of our NVDA (A11-814). Refused before anything starts. */
  OWN_NVDA_NOT_INSTALLED: "own-nvda-not-installed",
  // Our NVDA's faults (A11-814). Each ends the session and fails the capture: a step that went on would be read as
  // NVDA saying nothing.
  /** The add-on's socket closed, failed or went silent. */
  OWN_NVDA_SOCKET_CLOSED: "own-nvda-socket-closed",
  /** NVDA did not press the key: no `gesture` for it, or the add-on refused it. */
  OWN_NVDA_NO_GESTURE: "own-nvda-no-gesture",
  /** The key was pressed and its script never finished. */
  OWN_NVDA_NO_SCRIPT_DONE: "own-nvda-no-script-done",
  /** NVDA's main thread did not answer a ping, while its add-on still sends heartbeats. */
  OWN_NVDA_FROZEN: "own-nvda-frozen",
  /** The add-on's buffer overflowed, so events are missing from a step. */
  OWN_NVDA_EVENTS_LOST: "own-nvda-events-lost",
  /** Our NVDA's add-on lacks something this worker reads or asks (queued strings, mode, buffer changes, focus), so its build is older than this worker; a retry meets the same build. */
  OWN_NVDA_BUILD_OUTDATED: "own-nvda-build-outdated",
  /**
   * Our NVDA stayed in focus mode through every toggle back to browse mode, so a read-through would move inside one
   * field (A11-903). NOT in `RECOVERABLE`: a fresh NVDA is not known to help.
   */
  OWN_NVDA_FOCUS_MODE: "own-nvda-focus-mode",
  /**
   * Our NVDA has no browse or focus mode, and asked twice for its focus again it names one outside any web document: it
   * would read something that is not the page (A11-973). In `RECOVERABLE`: the state arises as NVDA starts.
   */
  OWN_NVDA_NO_DOCUMENT: "own-nvda-no-document",
  /**
   * NVDA was not proven to be back in browse mode after the dialog, arrow or typing probe, so the next
   * quick-navigation key could be typed into the page (A11-913). Either backend; nothing was typed. NOT in
   * `RECOVERABLE`, like `PAGE_TYPED_INTO`: the same page would leave the same field focused.
   */
  BROWSE_MODE_NOT_PROVEN: "browse-mode-not-proven",
  /**
   * Every line of the read-through was `blank`, twice, in the right window: the cursor was never in the page's content
   * (A11-903). Either backend. NOT in `RECOVERABLE`: a fresh NVDA is not known to help.
   */
  READ_ONLY_BLANK: "read-only-blank",
  /**
   * The read-through held nothing of the page (no line, or only its title, address or `blank`) and the browser did not say
   * there was nothing else to hear (A11-1076). In `RECOVERABLE`: a fresh NVDA is the known cure for one that stopped speaking.
   */
  PAGE_NOT_READ: "page-not-read",
  /**
   * The page was not there to read (A11-1073): the load event did not come and the HTML was still arriving, or the browser
   * shows nothing. In `RECOVERABLE`: a second load of the same page has drawn it.
   */
  PAGE_NEVER_DREW: "page-never-drew",
  /**
   * Nobody could ask the page (A11-1120), unlike `page-never-drew`: its renderer crashed while it loaded, or the load
   * event did not come and the read of what the page holds went unanswered too. In `RECOVERABLE`: the same page loads
   * on most tries.
   */
  PAGE_NEVER_ANSWERED: "page-never-answered",
  /**
   * NVDA read the page through UIA, so it read other lines and lists than a person's NVDA does (A11-1046, either backend).
   * In `RECOVERABLE`: it is a race at the start of NVDA and Edge, and the retry starts both again.
   */
  READ_THROUGH_UIA: "read-through-uia",
  /**
   * The browser served its own error page instead of the site.
   *
   * NOT a screen-reader fault, and the distinction matters to what the host does next: retrying on a
   * fresh NVDA cannot help, because the URL is wrong or unreachable FROM THIS WORKER. Measured
   * 2026-08-25 in two different ways within one afternoon — no page server running, and a `localhost`
   * URL sent unchanged to a remote worker — both of which recorded Edge's "can't reach this page" as
   * evidence about the site.
   */
  PAGE_UNREACHABLE: "page-unreachable",
  /**
   * The browser is showing a DIFFERENT page from the one requested — reachable, just not this one.
   *
   * A separate code from PAGE_UNREACHABLE, and the split is not cosmetic. Both were reported as
   * `page-unreachable` until 2026-08-25, when five captures failed with it and the name sent the
   * diagnosis straight at the network: the page server was serving perfectly, and the `actual` URL in
   * every failure was a real page it was serving at that moment. "The address could not be reached" and
   * "the browser is on the wrong document" need opposite remedies, and this repo's most-named defect is
   * producing one answer where the other is true.
   *
   * NOT recoverable by a fresh NVDA — nothing about the screen reader is wrong — so it stays out of
   * `RECOVERABLE` for the same reason PAGE_UNREACHABLE does.
   */
  WRONG_PAGE: "wrong-page",
  /**
   * Another window held the worker's foreground, so the screen reader read that window and not the page — A11-589:
   * Edge's "Copilot" and "Microsoft 365 Copilot" windows on both captures of nidirect.gov.uk.
   *
   * Separate from WRONG_PAGE because the remedies differ: the site is fine and the worker's desktop is not. NOT in
   * `RECOVERABLE` for the screen reader's sake (a fresh NVDA does not move a window), but the worker retakes the whole
   * capture once (A11-692): the retake starts with the arrival retake (`waitForDocument`), which puts the window away.
   */
  FOREIGN_WINDOW: "foreign-window",
  /**
   * The capture ran past `CAPTURE_HARD_TIMEOUT_MS` and was abandoned mid-flight — issue #336.
   *
   * The documented failure mode of the documented page shape: #311 measured a real marketing page
   * "abandoned at the 280 s hard timeout", and `docs/try-it.md` sends a first reader at exactly that
   * kind of page (heavy, many images and headings, probably a form). Before this code existed the
   * rejection was a bare `Error` with no `.code`, so `remediationFor` had nothing to key on and a
   * first reader's likeliest failure got the generic path instead of an explanation.
   *
   * NOT put in `RECOVERABLE`: the capture has already spent its whole budget, so retrying locally
   * on this worker cannot help -- same reasoning `worker-recovery.ts` already gives for excluding
   * the hard timeout from local recovery.
   */
  HARD_TIMEOUT: "hard-timeout",
  /**
   * A browser process of the capture profile passed the memory limit mid-capture, and the worker ended the
   * browser rather than let one page take the box (A11-650: one renderer reached 5.3 GB on an 8 GB guest).
   *
   * NOT in `RECOVERABLE`: the page is what grew, so retrying the same page on a fresh browser would grow it
   * again. The message names the process type, PID and MB.
   */
  RENDERER_OVER_LIMIT: "renderer-over-limit",
  /**
   * The page opened a JavaScript dialog (`alert`, `confirm`, `prompt`, `beforeunload`) during the capture (A11-737).
   * A dialog blocks the renderer: CDP gets no reply and NVDA reads the dialog, not the page. The capture fails at
   * once, naming the dialog, and the dialog is never answered (accepting navigates away).
   *
   * NOT in `RECOVERABLE`: the same page opens the same dialog again on a fresh browser.
   */
  PAGE_JS_DIALOG: "page-js-dialog",
  /**
   * The guest is below its free-memory floor and recovery did not bring it back, so the worker refused the
   * capture instead of starting one that would fail (A11-650). Answered as a 503, never a 429: "busy" and
   * "sick" are different facts, and a caller that re-queues a 429 elsewhere must treat this box as faulty.
   */
  LOW_MEMORY: "low-memory",
  /**
   * A page-state store (history, cookies, storage, cache) could not be deleted before the capture's browser
   * launched (A11-667), so the capture would have carried an earlier capture's visits and read links as `visited`.
   * Refused rather than recorded: evidence that depends on what was captured before it is not evidence.
   */
  BROWSER_STATE_NOT_CLEARED: "browser-state-not-cleared",
  /**
   * The page could not be calmed (A11-667): its calming style would not apply, or its animations could not be listed or
   * paused. Reading it anyway would record a page that moves between two reads, which is what calming exists to stop.
   */
  PAGE_NOT_CALMED: "page-not-calmed",
  /**
   * The page's browser stopped answering during the capture, so NVDA was reading whatever window was left (the
   * worker's console on A11-673's gate job, A11-692). Recoverable: a fresh capture launches a fresh browser and NVDA
   * (retried only while the hard-timeout budget allows, A11-849).
   */
  BROWSER_LOST: "browser-lost",
  /**
   * The page's browser is frozen: its process runs and its DevTools port is silent (A11-1161, `edge-freeze.ts`). The attempt is still
   * running when it is failed, so its browser is ended and it is waited for before the retry on a fresh browser and NVDA.
   */
  EDGE_FROZEN: "edge-frozen",
  /**
   * The Tab walk did not end on the page: one press did not answer within `STOP_LIMIT_MS`, or the walk could no longer end before the
   * hard timeout (`walkLimitAt`; A11-710, A11-1071). Refused rather than recorded: a walk
   * the clock cut short differs in length from one that was not, and nothing downstream could tell them apart. Recoverable: a
   * fresh capture walks again (retried only while the hard-timeout budget allows, A11-849).
   */
  FOCUS_WALK_DEADLINE: "focus-walk-deadline",
  /**
   * The page has headings or links (its DOM census) and the capture found none of its structure: every sweep ended
   * `browseModeNotEstablished`, or the structure came back empty (A11-711; the v0.22.5 gate, 126 of 130 captures).
   * Refused rather than recorded: an empty structure agrees with any other empty one, and agreement is not correctness.
   *
   * NOT in `RECOVERABLE`: a fresh NVDA is not known to restore browse mode, and the capture is to FAIL, not be retried.
   */
  STRUCTURE_SWEEPS_SKIPPED: "structure-sweeps-skipped",
  /**
   * The page was reached and served, and the window then left it for the browser's own error page (A11-750: space.com in the
   * A11-641 production exam, `fj-20261216T130117Z-298e9a`; its script sent the window to `/?_as_bfa_retry=1`, which failed,
   * and the Tab walk read `Refresh, button` and a tab named `... - Network error` as if it were the page).
   *
   * Separate from PAGE_UNREACHABLE (the URL is not reachable from this worker: false here, it was served) and from WRONG_PAGE
   * (the browser is on a different page, which sends a reader looking for a redirect): the page navigated itself mid-capture.
   *
   * NOT in `RECOVERABLE`: the page's own script caused it, so a fresh NVDA would read the same sequence.
   */
  ENDED_ON_ERROR_PAGE: "ended-on-error-page",
  // ADR 0038's authenticated capture (`auth-flow.ts`). The seven faults THIS worker can raise; the CLI
  // raises these and its own (`packages/cli/src/auth/auth-faults.ts`), and both lists share `FAULT_REMEDIATION`'s entries. NONE is
  // in `RECOVERABLE`: a wrong password, a missing variable or a refused peer is not cured by a fresh NVDA, and
  // retrying a login is exactly what trips an account lockout.
  /** An auth request from a peer that is not on this machine: refused before anything is read (clause 1). */
  AUTH_REFUSED_REMOTE_WORKER: "auth-refused-remote-worker",
  /** The login could not be completed: `expect-not-met`, `unbindable-field` or `left-origin`. */
  AUTH_LOGIN_FAILED: "auth-login-failed",
  /** A variable the login reads is not set, or is empty, in THIS worker's environment. */
  AUTH_CREDENTIAL_MISSING: "auth-credential-missing",
  /** A literal typed into a password-type input. */
  AUTH_LITERAL_SECRET: "auth-literal-secret",
  /** The login succeeded and the requested page then showed the login form: the session did not hold (#2563). */
  AUTH_SESSION_LOST: "auth-session-lost",
  /**
   * A trusted input event reached a form field outside a typing window the worker opened (A11-702): a quick-navigation
   * key was typed into the page. NOT in `RECOVERABLE`: a retry on the same page would type again.
   */
  PAGE_TYPED_INTO: "page-typed-into",
  /** A login step failed and a CAPTCHA widget is on the page that failed it: named, never solved (#2564). */
  AUTH_CHALLENGE_DETECTED: "auth-challenge-detected",
  /** A saved storage state was loaded instead of a login and the page it was meant to sign in is not the signed-in page (#2566, amendment 7). */
  AUTH_STATE_EXPIRED: "auth-state-expired",
};

/**
 * An Error carrying a fault code, without losing the message or the cause.
 *
 * The message stays human-readable because it is what lands in the run's failure list and in
 * server.log; the code is what behaviour keys on. Both, not either.
 *
 * @param {string} code one of FAULT
 * @param {string} message
 * @param {{ cause?: unknown }} [options]
 * @returns {Error & { code: string }}
 */
export function captureFault(code: string, message: string, options?: { cause?: unknown; }): Error & { code: string; } {
  // REFUSED rather than accepted, because the arguments are two strings and swapping them is silent.
  //
  // Two call sites had them the wrong way round — `captureFault(new Error("the browser is showing X, not
  // the page requested Y"), FAULT.WRONG_PAGE)` — so the rich diagnostic went into `.code` and the bare
  // code became the message. Measured 2026-08-26: seven real-page captures failed and the log read
  // `wrong-page` seven times, naming neither what was shown nor what was asked for, which is the whole
  // question. Worse, `faultCode()` then returned an Error OBJECT, so nothing keyed on fault codes —
  // `worker-recovery.ts`, `capture-decisions.mjs` — could classify these two faults at all.
  //
  // This repo chose codes over message-matching precisely so recovery could not be broken by a reworded
  // string; a swap that turns the code into an object defeats that from the other end.
  if (!KNOWN_FAULTS.has(code)) {
    throw new TypeError(`captureFault(code, message): first argument must be a FAULT code, got `
      + `${typeof code === "object" ? "an Error — the arguments are swapped" : JSON.stringify(code)}`);
  }
  // Built with the property rather than assigned after, because `code` IS this helper's purpose — its
  // absence from the constructed type is what let the swapped-argument call typecheck for so long.
  return Object.assign(new Error(message, options), { code });
}

/** Every declared code, so an argument swap or a typo is refused at the throw site rather than shipped. */
const KNOWN_FAULTS = new Set(Object.values(FAULT));

/**
 * The fault code on an error, or null if it carries none.
 *
 * @param {unknown} error
 * @returns {string | null}
 */
export function faultCode(error: unknown): string | null {
  const code = (error as { code?: unknown })?.code;
  return typeof code === "string" ? code : null;
}
