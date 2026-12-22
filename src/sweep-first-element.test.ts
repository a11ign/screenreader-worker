/**
 * A11-810: a walk from the top records the page's first element. Driven through the real `collectByType` and `walkSweep`
 * over a modelled page where, unlike a caret above the page, `Control+Home` puts the caret ON its first line.
 */
import { strict as assert } from "node:assert";
import test from "node:test";
import { rs } from "@rstest/core";

import { collectByType, MAX_SWEEP_STEPS, walkSweep, type CollectSeams } from "./capture-probes.ts";

// A silent step waits for late speech, and an echoed one presses Escape: both reach NVDA itself, not the sweep's seam.
const speech = rs.hoisted(() => ({ log: [] as string[] }));
rs.mock("./capture-setup.ts", () => ({
  nvda: { spokenPhraseLog: async () => [...speech.log], press: async () => undefined, keyboardCommands: {} },
  withTimeout: <T>(promise: Promise<T>) => promise,
  waitForSpeechQuiet: async () => ({ quiet: true }),
  NAV_TIMEOUT_MS: 1000, QUERY_TIMEOUT_MS: 1000,
}));

type Dir = "prev" | "next";
type Fault = "silent" | "error" | "echo";

/**
 * `lines` is the page: a string that starts "Link" is a link, anything else is text. Quick navigation goes to the next or
 * previous LINK from the caret's line, never the line it is on. `faults` breaks the nth key pressed after the first `Control+Home`.
 */
function modelled(lines: string[], { faults = {}, onTop, endsOnLastLine = false }: { faults?: Record<number, Fault>, onTop?: () => void, endsOnLastLine?: boolean } = {}) {
  const log = speech.log;
  log.length = 0;
  const m = { caret: 0, tops: 0, keysFromTop: 0, steps: { prev: 0, next: 0 } };
  const isLink = (line: string) => line.startsWith("Link");
  const find = (dir: Dir) => {
    const step = dir === "next" ? 1 : -1;
    for (let at = m.caret + step; at >= 0 && at < lines.length; at += step) if (isLink(lines[at]!)) return at;
    return -1;
  };
  const io = {
    perform: async (cmd: object) => {
      const dir = (cmd as { dir: Dir }).dir;
      m.steps[dir] += 1;
      const fault = m.tops > 0 ? faults[++m.keysFromTop] : undefined;
      if (fault === "error") throw new Error("key lost");
      if (fault === "silent") return;
      if (fault === "echo") { log.push("k"); return; }
      const at = find(dir);
      if (at < 0) log.push(dir === "next" ? "no next link" : "no previous link");
      else { m.caret = at; log.push(lines[at]!); }
    },
    spokenPhraseLog: async () => [...log],
  };
  const marks: Array<[string, Record<string, unknown>]> = [];
  const diag = { mark: (event: string, detail: Record<string, unknown>) => { marks.push([event, detail]); } } as never;
  const seams: CollectSeams = {
    pageState: async () => null, sweepIo: async () => io, installLiveTextLog: async () => true,
    walk: (trips, walks) => walkSweep(trips, {
      ...walks, anchorEnd: async () => { m.caret = endsOnLastLine ? lines.length - 1 : lines.length; }, anchorTop: async () => { m.tops += 1; m.caret = 0; onTop?.(); },
      escape: async () => {}, tailStep: async () => { await io.perform({ dir: "prev" }); },
    }),
  };
  const trips = { count: 0, performMs: 0, logMs: 0, quietMs: 0, itemMs: 0 };
  const run = async (extra: Record<string, unknown> = {}) => {
    const out = await collectByType({ prev: { dir: "prev" }, next: { dir: "next" } },
      { label: "link", trips, deadline: Infinity, diag, ...extra } as never, seams);
    return { out, mark: marks.find(([event]) => event === "sweep")![1], m };
  };
  return { run };
}

const links = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => `Link ${from + i}`);
/** Every row, each exactly once, in any order. */
const once = (out: string[], expected: string[]) => assert.deepEqual([...out].sort(), [...expected].sort());

test("the first element is a link: a cap of 48 lists the last 48 and the first 48, each once", async () => {
  const { out, mark } = await modelled(links(0, 199)).run({ maxSteps: 48, census: 200 });
  assert.deepEqual(out, [...links(152, 199).reverse(), ...links(0, 47)]);
  assert.equal(mark.head, "read");
  assert.equal(mark.headStop, undefined);
  assert.equal(mark.prevStop, "budget");
  assert.equal(mark.nextStop, "budget");
});

test("with no step plan the backward walk stops on cap and all 200 links are listed once", async () => {
  const { out, mark } = await modelled(links(0, 199)).run();
  once(out, links(0, 199));
  assert.equal(mark.prevStop, "cap");
  assert.equal(mark.head, "read");
});

test("the first element is a link and the walks meet: all 80 once", async () => {
  const { out, mark } = await modelled(links(0, 79)).run({ maxSteps: 48, census: 80 });
  once(out, links(0, 79));
  assert.equal(mark.nextStop, "met");
  assert.equal(mark.head, "read");
});

test("the first element is a paragraph: the first link is recorded once, nothing twice, head notFirst", async () => {
  const { out, mark } = await modelled(["Intro", ...links(0, 99)]).run({ maxSteps: 30 });
  assert.deepEqual(out, [...links(70, 99).reverse(), ...links(0, 29)]);
  assert.equal(mark.head, "notFirst");
  assert.equal(mark.headStop, undefined);
});

test("a single link, first on the page, with a cap of 1 is recorded once", async () => {
  const { out, mark, m } = await modelled(["Link 0", "Intro"]).run({ maxSteps: 1 });
  assert.equal(mark.forward, "fromTop");
  assert.deepEqual(out, ["Link 0"]);
  assert.equal(mark.head, "unknown");
  assert.equal(mark.headStop, "exhausted");
  assert.equal(m.tops, 2);
});

test("a first link announced like a later one is one row, and the walk goes on", async () => {
  const page = ["Link home", ...links(1, 98), "Link home"];
  const { out, mark } = await modelled(page).run({ maxSteps: 10 });
  assert.deepEqual(out, ["Link home", ...links(90, 98).reverse(), ...links(1, 9)]);
  assert.equal(mark.head, "read");
});

for (const [key, step] of [[1, "off"], [2, "back"]] as const) {
  for (const fault of ["silent", "error", "echo"] as const) {
    test(`the step ${step} is ${fault}: head unknown with its headStop, and the walk still runs from the top`, async () => {
      const { out, mark, m } = await modelled(links(0, 99), { faults: { [key]: fault } }).run({ maxSteps: 30 });
      assert.equal(mark.head, "unknown");
      assert.equal(mark.headStop, fault);
      assert.equal(m.tops, 2);
      assert.deepEqual(out, [...links(70, 99).reverse(), ...links(1, 30)]);
    });
  }
}

test("a cap stop of the walk from the top is still reported as cap", async () => {
  const { out, mark } = await modelled(links(0, 2 * MAX_SWEEP_STEPS + 9)).run();
  assert.equal(mark.head, "read");
  assert.equal(mark.nextStop, "cap");
  assert.equal(out.length, 2 * MAX_SWEEP_STEPS);
});

test("a deadline that passes at the top: no second Control+Home, and head unknown", async () => {
  const real = Date.now;
  let late = 0;
  const clock = rs.spyOn(Date, "now").mockImplementation(() => real() + late);
  try {
    const { mark, m } = await modelled(links(0, 99), { onTop: () => { late = 120_000; } }).run({ maxSteps: 30, deadline: real() + 60_000 });
    assert.equal(mark.head, "unknown");
    assert.equal(mark.headStop, "deadline");
    assert.equal(mark.nextStop, "deadline");
    assert.equal(m.tops, 1);
  } finally {
    clock.mockRestore();
  }
});

test("an exhausted sweep takes no head steps and has no head", async () => {
  const { out, mark, m } = await modelled(links(0, 9)).run({ maxSteps: 30 });
  once(out, links(0, 9));
  assert.equal(mark.forward, "tail");
  assert.equal(mark.head, undefined);
  assert.equal(m.tops, 0);
});

test("a form-field sweep that reads only and stops on cap records a first field once", async () => {
  const { out, mark } = await modelled(links(0, 199)).run({ label: "formField" });
  once(out, links(0, 199));
  assert.equal(mark.forward, "fromTop");
  assert.equal(mark.head, "read");
});

test("A11-819: the only link ends the page, under the caret: the census sends the sweep to the top, which records it", async () => {
  const { out, mark } = await modelled(["Intro", "Accept", "Link 0"], { endsOnLastLine: true }).run({ census: 1 });
  assert.equal(mark.forward, "fromTop");
  assert.deepEqual(out, ["Link 0"]);
});
