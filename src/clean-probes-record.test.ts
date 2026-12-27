// A11-1046: `focusContext` and `focusReveal` each load the page first. A load that failed, or no time, leaves the page
// unasked, and `observed` says so instead of reading as a page that answered nothing.
import { expect, test } from "@rstest/core";
import { recordLandingsNotMade } from "./capture-probes.ts";

type Observed = Parameters<typeof recordLandingsNotMade>[0];

test.each([
  ["focusContext", { skipped: "reloadFailed", why: "navigation timed out" }, "the page could not be loaded again before the probe: navigation timed out"],
  ["focusReveal", { skipped: "emptyAfterReload", why: "no tab stops" }, "the page could not be loaded again before the probe: no tab stops"],
  ["focusReveal", { skipped: "deadline" }, "the capture ran out of time before the probe could ask the page"],
])("%s skipped as %o is recorded as not observed", (channel, fields, why) => {
  const observed: Observed = { [channel]: { asked: true } };
  recordLandingsNotMade(observed, [{ event: channel, ...fields }]);
  expect(observed[channel]).toEqual({ asked: false, why });
});
