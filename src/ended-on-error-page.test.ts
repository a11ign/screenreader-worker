/**
 * A CAPTURE THAT ENDS ON THE BROWSER'S ERROR PAGE FAILS (A11-750). The first fixture is the dead-port shape measured on the
 * fleet and cited in `capture-setup.ts`: `chrome-error://chromewebdata/`, status 0, responseEnd 2240.9.
 */
import { strict as assert } from "node:assert";
import { test } from "@rstest/core";

import { createDiagnostics } from "./capture-pure.ts";
import { faultCode, FAULT } from "./capture-faults.ts";
import { isLocallyRecoverable } from "./worker-recovery.ts";
import { endedOnErrorPageRefusal, failIfEndedOnErrorPage } from "./ended-on-error-page.ts";
import type { NavigationOutcome } from "./browser-session.ts";

const REQUESTED = "http://capture-host:18324/";
const served = (over: Partial<NavigationOutcome> = {}): NavigationOutcome =>
  ({ status: 200, type: "navigate", url: REQUESTED, responseEnd: 405.4, readyState: "complete", ...over });
const errorPage = (over: Partial<NavigationOutcome> = {}): NavigationOutcome =>
  served({ status: 0, url: "chrome-error://chromewebdata/", responseEnd: 2240.9, ...over });

test("refuses the dead-port shape: a chrome-error:// document with status 0", () => {
  const refusal = endedOnErrorPageRefusal(REQUESTED, errorPage());
  assert.match(refusal ?? "", /capture-host:18324/);
  assert.match(refusal ?? "", /chrome-error:\/\/chromewebdata/);
});

test("refuses a chrome-error:// document even when its response has not completed", () => {
  assert.notEqual(endedOnErrorPageRefusal(REQUESTED, errorPage({ responseEnd: 0 })), null);
});

for (const status of [404, 500]) {
  test(`refuses a completed response with status ${status}`, () => {
    assert.match(endedOnErrorPageRefusal(REQUESTED, served({ status, url: `${REQUESTED}gone` })) ?? "", new RegExp(`HTTP ${status}`));
  });
}

test("passes a served 200 at a different query: a page may change its own address", () => {
  assert.equal(endedOnErrorPageRefusal(REQUESTED, served({ url: `${REQUESTED}?_as_bfa_retry=1` })), null);
});

test("passes when there is nothing to judge", () => {
  assert.equal(endedOnErrorPageRefusal(REQUESTED, null), null);
  assert.equal(endedOnErrorPageRefusal(REQUESTED, served({ status: null, unavailable: "CDP: no reply" })), null);
  assert.equal(endedOnErrorPageRefusal(REQUESTED, served({ status: 0, responseEnd: 0 })), null, "a pending response is not a refusal");
  assert.equal(endedOnErrorPageRefusal("file:///tmp/page.html", errorPage()), null, "a file:// request has no status");
});

function run(outcomes: (NavigationOutcome | null)[], url = REQUESTED) {
  const diag = createDiagnostics();
  const waits: number[] = [];
  let reads = 0;
  const read = async () => outcomes[Math.min(reads++, outcomes.length - 1)] ?? null;
  const done = failIfEndedOnErrorPage(url, diag, read, async (ms) => { waits.push(ms); });
  const mark = () => diag.entries.find((entry) => entry.event === "endDocument") as Record<string, unknown>;
  return { done, mark, waits, reads: () => reads };
}

test("marks a pass, and does not throw", async () => {
  const r = run([served({ targetMatch: "matched", targetUrl: REQUESTED })]);
  await r.done;
  assert.deepEqual(
    { checked: r.mark().checked, refused: r.mark().refused, status: r.mark().status, targetMatch: r.mark().targetMatch },
    { checked: true, refused: false, status: 200, targetMatch: "matched" });
  assert.equal(r.reads(), 1);
});

test("the mark records where the check ran, and the judge is unchanged by it (A11-760)", async () => {
  const r = run([served()]);
  await r.done;
  assert.equal(r.mark().at, "beforeRouteChange");
  const refused = run([errorPage()]);
  await refused.done.then(() => null, () => null);
  assert.equal(refused.mark().at, "beforeRouteChange");
  assert.equal(refused.mark().refused, true);
});

test("marks a refusal, and throws a fault coded ended-on-error-page that is not recoverable", async () => {
  const r = run([errorPage({ targetMatch: "fallback", targetUrl: "chrome-error://chromewebdata/" })]);
  const error = await r.done.then(() => null, (e: unknown) => e);
  assert.equal(faultCode(error), "ended-on-error-page");
  assert.equal(faultCode(error), FAULT.ENDED_ON_ERROR_PAGE);
  assert.equal(isLocallyRecoverable(error as Error), false);
  assert.deepEqual({ checked: r.mark().checked, refused: r.mark().refused, targetMatch: r.mark().targetMatch },
    { checked: true, refused: true, targetMatch: "fallback" });
});

test("marks no answer as unchecked with its reason, and does not throw", async () => {
  const r = run([{ status: null, type: null, url: null, unavailable: "CDP: no reply to 1 within 5000ms" }]);
  await r.done;
  assert.deepEqual({ checked: r.mark().checked, refused: r.mark().refused, unchecked: r.mark().unchecked },
    { checked: false, refused: false, unchecked: "CDP: no reply to 1 within 5000ms" });
});

test("waits for a pending response, up to three reads, then judges the answer it gets", async () => {
  const pending = served({ status: 0, responseEnd: 0 });
  const r = run([pending, pending, errorPage()]);
  const error = await r.done.then(() => null, (e: unknown) => e);
  assert.equal(faultCode(error), "ended-on-error-page");
  assert.equal(r.reads(), 3);
  assert.deepEqual(r.waits, [500, 500]);
});

test("a response that never completes is unchecked after three reads, not refused", async () => {
  const r = run([served({ status: 0, responseEnd: 0 })]);
  await r.done;
  assert.equal(r.reads(), 3);
  assert.equal(r.mark().unchecked, "the response had not completed");
});
