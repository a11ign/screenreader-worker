/**
 * A11-1013: a sweep's `Control+End` waits for our NVDA's buffer to be quiet. Driven through the real `collectByType`,
 * `walkSweep` and `waitForQuietBuffer` over a modelled 18129: "Back to Top", after the footer, reaches the buffer a moment
 * after the key would have gone. NVDA says "content info landmark" only when the caret enters the footer.
 */
import { strict as assert } from "node:assert";
import { setTimeout as sleep } from "node:timers/promises";
import test from "node:test";
import { rs } from "@rstest/core";

import { ANCHOR_QUIET, collectByType, type CollectSeams } from "./capture-probes.ts";
import { waitForQuietBuffer, type BufferQuietBounds } from "./buffer-quiet.ts";

const speech = rs.hoisted(() => ({ log: [] as string[], keys: [] as string[] }));
rs.mock("./capture-setup.ts", () => ({
  nvda: {
    spokenPhraseLog: async () => [...speech.log], press: async (key: string) => { speech.keys.push(key); }, keyboardCommands: {},
    quietBuffer: async () => { speech.keys.push("quietBuffer"); return { endedBy: "quiet" }; },
  },
  withTimeout: <T>(promise: Promise<T>) => promise,
  waitForSpeechQuiet: async () => ({ quiet: true }),
  NAV_TIMEOUT_MS: 1000, QUERY_TIMEOUT_MS: 1000,
}));

type Line = { text: string, footer?: true };
const LINES: Line[] = [{ text: "Link news" }, { text: "Link logo", footer: true }, { text: "Contact number", footer: true }];
const BACK_TO_TOP: Line = { text: "Link Back to Top" };

/**
 * `updateEveryMs` reports a change of the buffer that often, `updates` times; the last one puts "Back to Top" in it.
 * `canSayQuiet` is false for guidepup.
 */
async function sweepLinks({ updateEveryMs = 40, updates = 1, canSayQuiet = true, live = false } = {}) {
  speech.log.length = 0;
  speech.keys.length = 0;
  const lines = [...LINES];
  const asked: (BufferQuietBounds | undefined)[] = [];
  let caret = 0;
  let pending = updates;
  const next = async (ms: number) => {
    if (pending === 0 || updateEveryMs > ms) { await sleep(ms); return null; }
    await sleep(updateEveryMs);
    pending -= 1;
    if (pending === 0) lines.push(BACK_TO_TOP);
    return { type: "bufferChange" };
  };
  const quietBuffer = (bounds?: BufferQuietBounds) => {
    asked.push(bounds);
    return waitForQuietBuffer({ buffer: () => ({ state: "ready", document: 1 }), next }, bounds);
  };
  const move = (step: 1 | -1) => {
    for (let at = caret + step; at >= 0 && at < lines.length; at += step) {
      if (!lines[at]!.text.startsWith("Link")) continue;
      const entered = lines[at]!.footer && !lines[caret]!.footer;
      caret = at;
      speech.log.push(`${entered ? "content info landmark, " : ""}${lines[at]!.text}`);
      return;
    }
    speech.log.push(step === 1 ? "no next link" : "no previous link");
  };
  const marks: Array<[string, Record<string, unknown>]> = [];
  const diag = { mark: (event: string, detail: Record<string, unknown>) => { marks.push([event, detail]); } } as never;
  const seams: CollectSeams = {
    pageState: async () => null, installLiveTextLog: async () => true,
    sweepIo: async () => ({ perform: async (cmd: object) => move((cmd as { step: 1 | -1 }).step), spokenPhraseLog: async () => [...speech.log] }),
    walk: (await import("./capture-probes.ts")).walkSweep,
    ...(live ? {} : { endAnchor: { session: () => (canSayQuiet ? { quietBuffer } : {}), pressEnd: async () => { caret = lines.length - 1; } } }),
  };
  const trips = { count: 0, performMs: 0, logMs: 0, quietMs: 0, itemMs: 0 };
  const out = await collectByType({ prev: { step: -1 }, next: { step: 1 } },
    { label: "link", trips, deadline: Infinity, diag } as never, seams);
  const mark = marks.find(([event]) => event === "sweep")![1] as { anchorQuiet?: { endedBy: string, changes: number, waitedMs: number }[] };
  return { out, mark, asked, trips };
}

test("the anchor waits for the buffer to gain the last element, and the footer's link carries its landmark", async () => {
  const { out, mark, asked, trips } = await sweepLinks();
  assert.equal(out[0], "content info landmark, Link logo");
  assert.ok(asked.every((bounds) => bounds === ANCHOR_QUIET), "the sweep's own bounds, not the read-through's 6 s");
  assert.equal(mark.anchorQuiet?.length, asked.length);
  assert.equal(mark.anchorQuiet?.[0]?.endedBy, "quiet");
  assert.equal(mark.anchorQuiet?.[0]?.changes, 1);
  assert.ok(trips.quietMs >= ANCHOR_QUIET.quietMs, `counted as quiet time: ${trips.quietMs}`);
});

test("a buffer that never goes quiet ends the wait at the limit", async () => {
  const { mark } = await sweepLinks({ updateEveryMs: 30, updates: Infinity });
  const wait = mark.anchorQuiet![0]!;
  assert.equal(wait.endedBy, "ceiling");
  assert.ok(wait.waitedMs >= ANCHOR_QUIET.ceilingMs && wait.waitedMs < 2 * ANCHOR_QUIET.ceilingMs, `waited ${wait.waitedMs}`);
});

test("guidepup's anchor does not wait, and its mark says nothing of a wait", async () => {
  const { out, mark, asked, trips } = await sweepLinks({ canSayQuiet: false });
  assert.equal(asked.length, 0);
  assert.equal(mark.anchorQuiet, undefined);
  assert.equal(trips.quietMs, 0);
  assert.equal(out[0], "Link logo", "the key went before the buffer had the last element");
});

test("a live sweep's end anchor asks the capture's screen reader for quiet, then presses Control+End", async () => {
  await sweepLinks({ live: true });
  assert.deepEqual(speech.keys.slice(0, 2), ["quietBuffer", "Control+End"]);
});
