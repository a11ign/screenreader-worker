// A11-1126: the pace made from two kept captures. Made-up captures: a second load, a typed run, a mark only one reader has.
import { test } from "@rstest/core";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { requestedOwnPace } from "../src/own-nvda/pace.ts";
import { makePace, type KeptCapture } from "./own-pace.ts";

const ZERO = Date.parse("2026-12-29T10:00:00.000Z");
const mark = (event: string, atMs: number, more: object = {}) => ({ event, atMs, ...more });
const captured = (diagnostics: ReturnType<typeof mark>[]): KeptCapture =>
  ({ capturedAt: new Date(ZERO + diagnostics.find((entry) => entry.event === "done")!.atMs).toISOString(), diagnostics });
const key = (name: string, atMs: number) => ({ key: name, sentAtEpochMs: ZERO + atMs });

const guidepup = () => captured([
  mark("boxMemory", 50), mark("pageSettled", 1_000, { waitedMs: 400 }), mark("rendererMemory", 1_500),
  mark("onlyGuidepup", 2_000), mark("readThrough", 9_000), mark("sweep", 12_000, { type: "heading" }),
  mark("pageSettled", 20_000, { waitedMs: 500 }), mark("typedFeedback", 26_000), mark("done", 30_000),
]);
const ours = () => captured([
  mark("boxMemory", 40), mark("pageSettled", 800, { waitedMs: 300 }), mark("rendererMemory", 900),
  mark("readThrough", 4_000), mark("onlyOurs", 4_500), mark("sweep", 6_000, { type: "heading" }),
  mark("pageSettled", 9_000, { waitedMs: 600 }), mark("typedFeedback", 12_000), mark("done", 13_000),
  mark("ownNvdaRecord", 13_000, { steps: [
    key("downarrow", 1_000), key("downarrow", 2_000), key("shift+h", 5_000),
    key("typed", 10_000), key("typed", 10_100), key("enter", 10_200), key("typed", 10_300),
  ] }),
]);

test("the moments are guidepup's, the ages from its latest load, and the keys ours, a typed run counted once", () => {
  assert.deepEqual(makePace(guidepup(), ours()).checkpoints, [
    { event: "pageSettled", nth: 1, ageMs: 400, spanMs: 8_000, keys: 2 },
    { event: "readThrough", nth: 1, ageMs: 8_400, spanMs: 3_000, keys: 1 },
    { event: "sweep", type: "heading", nth: 1, ageMs: 11_400, spanMs: 8_000, keys: 0 },
    { event: "pageSettled", nth: 2, ageMs: 500, spanMs: 6_000, keys: 3 },
    { event: "typedFeedback", nth: 1, ageMs: 6_500, spanMs: 4_000, keys: 0 },
    { event: "done", nth: 1, ageMs: 10_500, spanMs: 0, keys: 0 },
  ]);
});

test("`--until` ends the pace at a part, which holds nothing after it", () => {
  const { checkpoints } = makePace(guidepup(), ours(), "sweep");
  assert.equal(checkpoints.length, 3);
  assert.deepEqual(checkpoints[2], { event: "sweep", type: "heading", nth: 1, ageMs: 11_400, spanMs: 0, keys: 0 });
  assert.throws(() => makePace(guidepup(), ours(), "focusOrder"), /--until focusOrder/);
  assert.throws(() => makePace(guidepup(), ours(), "onlyOurs"), /--until onlyOurs/);
});

test("a capture with fewer loads than the other broke off and makes no pace; one without our record makes none", () => {
  const short = { ...ours(), diagnostics: ours().diagnostics.filter((entry) => entry.atMs !== 9_000) };
  assert.throws(() => makePace(guidepup(), short), /2 load\(s\) and ours 1/);
  assert.throws(() => makePace(short, ours()), /1 load\(s\) and ours 2/);
  assert.throws(() => makePace(guidepup(), guidepup()), /ownNvdaRecord/);
});

test("marks in another order pair as the longest run both have", () => {
  const marks = (...events: string[]) => captured([mark("pageSettled", 0, { waitedMs: 0 }), ...events.map((event, at) => mark(event, at + 1)),
    mark("done", 9), mark("ownNvdaRecord", 9, { steps: [] })]);
  assert.deepEqual(makePace(marks("c", "b", "a", "d"), marks("a", "b", "c", "d")).checkpoints.map((checkpoint) => checkpoint.event),
    ["pageSettled", "c", "d", "done", "ownNvdaRecord"]);
});

test("a load with no wait of its own starts the page's age there; a capture that never finished makes no pace", () => {
  const unwaited = (capture: KeptCapture) => ({ ...capture,
    diagnostics: capture.diagnostics.map((entry) => (entry.event === "pageSettled" ? mark(entry.event, entry.atMs) : entry)) });
  assert.equal(makePace(unwaited(guidepup()), ours()).checkpoints[1]!.ageMs, 8_000);
  const unfinished = { ...ours(), diagnostics: ours().diagnostics.filter((entry) => entry.event !== "done") };
  assert.throws(() => makePace(guidepup(), unfinished), /no `done` mark/);
});

test("run as a script it prints what the request's `ownPace` takes, from a job's record or a bare capture", () => {
  const dir = mkdtempSync(join(tmpdir(), "own-pace-"));
  try {
    writeFileSync(join(dir, "g.json"), JSON.stringify({ capture: guidepup() }));
    writeFileSync(join(dir, "o.json"), JSON.stringify(ours()));
    const out = execFileSync(process.execPath,
      [join(import.meta.dirname, "own-pace.ts"), join(dir, "g.json"), join(dir, "o.json"), "--until", "sweep"], { encoding: "utf8" });
    assert.deepEqual(requestedOwnPace(JSON.parse(out), "own"), makePace(guidepup(), ours(), "sweep"));
    assert.throws(() => execFileSync(process.execPath, [join(import.meta.dirname, "own-pace.ts"), join(dir, "g.json")], { stdio: "pipe" }),
      /usage: node scripts\/own-pace\.ts/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
