/**
 * A capture that ENDS on the browser's own error page fails, instead of being saved as a success (A11-750).
 *
 * The page is space.com from the A11-641 production exam (`fj-20261216T130117Z-298e9a`). Every start check passed
 * (the address, HTTP 200, a real title); later the page's own script sent the window to `/?_as_bfa_retry=1`, that load
 * failed, and every probe after it read `Refresh, button` and a tab named `... - Network error`. The record was saved
 * `status: 200`. The start checks (`assertLandedOnRequestedPage`, `assertPageWasServed`) run once, at arrival, and the title
 * guard cannot see a title that is only the host.
 *
 * This asks the question once more, at the last moment the capture is still reading the requested document: right
 * BEFORE `probeRouteChange` (A11-760), the same point A11-589 chose for `refuseForeignWindow`. Asked at the very end it
 * refused navigations the capture made itself: the route probe activates a link on purpose, the frozen server answers
 * 404 (or the guard blocks the origin), and 17 captures of 0.23.5 were refused after every channel had read the served
 * page. That navigation is recorded by `routeChange` and `leftSite`, never refused. The page's own script moving the
 * window before or during the probes (the space.com case) is still refused.
 *
 * It keys on the DOCUMENT, never on the address. A served page that changes its own query, path or hash is still the
 * page (a change of address is recorded in the mark and never refused). Only a document with no response, a non-2xx
 * status, or a `chrome-error://` URL is refused.
 *
 * "No answer" is not a refusal: a CDP that does not reply (a native dialog holds the renderer) is marked `unchecked`
 * and the capture proceeds, the same rule as `pageServedRefusal` ("unchecked is not broken").
 *
 * Guidepup-free, like `structure-self-check.ts`, so a Linux test can import it. NOT in `RECOVERABLE`: the page's own
 * script caused it, so a retry on a fresh NVDA reads the same sequence.
 */
import { setTimeout as sleep } from "node:timers/promises";
import { captureFault, FAULT } from "./capture-faults.ts";
import { navigationOutcome, type NavigationOutcome } from "./browser-session.ts";
import { pageServedRefusal, type CaptureDiagnostics } from "./capture-pure.ts";

const CHROME_ERROR_SCHEME = "chrome-error://";
/** Reads of the end document while its response is still pending, and the gap between them. */
const END_READS = 3;
const END_READ_GAP_MS = 500;

/** Only HTTP(S) has a status to read; a `file://` capture would report 0 and be refused for doing nothing wrong. */
function isHttpRequest(url: string): boolean {
  try {
    return /^https?:$/i.test(new URL(url).protocol);
  } catch (error) {
    void error; // a malformed URL is a different fault, reported elsewhere; here it means "not HTTP"
    return false;
  }
}

/** Why there is nothing to judge, or `null` when there is. Recorded in the mark as `unchecked`. */
export function uncheckedReason(requestedUrl: string, outcome: NavigationOutcome | null): string | null {
  if (!isHttpRequest(requestedUrl)) return "the requested address is not http(s), so there is no status to read";
  if (!outcome) return "no navigation entry was read";
  if (outcome.status === null || outcome.status === undefined) return outcome.unavailable ?? "the status could not be read";
  if (typeof outcome.url === "string" && outcome.url.startsWith(CHROME_ERROR_SCHEME)) return null;
  if (!(typeof outcome.responseEnd === "number" && outcome.responseEnd > 0)) return "the response had not completed";
  return null;
}

/**
 * The refusal message, or `null` to proceed. `outcome` is `navigationOutcome()` for the page target when the check runs (before the route probe).
 * Refuses when the document's URL is `chrome-error://`, or when its response completed (`responseEnd > 0`) and
 * `pageServedRefusal` refuses its status (0, or outside 2xx).
 */
export function endedOnErrorPageRefusal(requestedUrl: string, outcome: NavigationOutcome | null): string | null {
  if (!isHttpRequest(requestedUrl) || !outcome) return null;
  const ended = JSON.stringify(outcome.url ?? null);
  if (typeof outcome.url === "string" && outcome.url.startsWith(CHROME_ERROR_SCHEME)) {
    return `the capture of ${JSON.stringify(requestedUrl)} ended on the browser's own error page (${ended}); every probe after the `
      + "window left the page read that error page, not the site";
  }
  if (outcome.status === null || outcome.status === undefined) return null;
  if (!(typeof outcome.responseEnd === "number" && outcome.responseEnd > 0)) return null;
  const refusal = pageServedRefusal(requestedUrl, outcome);
  return refusal && `the capture of ${JSON.stringify(requestedUrl)} ended at ${ended}, and ${refusal}; the capture's later probes read that `
    + "error page, not the site";
}

type Verdict = { refusal: string | null; unchecked: string | null };

/** The one judgement of an outcome: refused, unchecked (with its reason), or a plain pass. */
function judge(url: string, outcome: NavigationOutcome | null): Verdict {
  const refusal = endedOnErrorPageRefusal(url, outcome);
  return { refusal, unchecked: refusal ? null : uncheckedReason(url, outcome) };
}

/** Reads the end document, again while its response is pending, up to `END_READS` times. */
async function readSettledEnd(
  url: string, read: () => Promise<NavigationOutcome | null>, wait: (ms: number) => Promise<unknown>,
): Promise<NavigationOutcome | null> {
  let outcome = await read();
  for (let attempt = 1; attempt < END_READS; attempt += 1) {
    const { refusal, unchecked } = judge(url, outcome);
    if (refusal !== null || unchecked === null) break;
    await wait(END_READ_GAP_MS);
    outcome = await read();
  }
  return outcome;
}

/**
 * Throws `ended-on-error-page` when the end document was not served. Reads up to `END_READS` times, `END_READ_GAP_MS`
 * apart, while the response has not completed. Marks `endDocument` every time, pass, refusal or no answer.
 */
export async function failIfEndedOnErrorPage(
  url: string,
  diag: CaptureDiagnostics,
  read: () => Promise<NavigationOutcome | null> = navigationOutcome,
  wait: (ms: number) => Promise<unknown> = sleep,
): Promise<void> {
  const outcome = await readSettledEnd(url, read, wait);
  const { refusal, unchecked } = judge(url, outcome);
  diag.mark("endDocument", {
    checked: unchecked === null, refused: refusal !== null, requested: url,
    url: outcome?.url ?? null, status: outcome?.status ?? null, responseEnd: outcome?.responseEnd ?? null,
    targetMatch: outcome?.targetMatch ?? null, targetUrl: outcome?.targetUrl ?? null,
    at: "beforeRouteChange",
    ...(unchecked ? { unchecked } : {}),
  });
  if (refusal) throw captureFault(FAULT.ENDED_ON_ERROR_PAGE, refusal);
}
