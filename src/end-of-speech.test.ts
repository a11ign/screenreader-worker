// A11-1049: the two-signal rule, on a clock of its own. No browser and no NVDA: what each says, and when, is scripted.
import { describe, expect, test } from "@rstest/core";
import { startPressWait, untilSpeechEnds, END_OF_SPEECH_BOUNDS, type EndOfSpeechIo, type PageWatch } from "./end-of-speech.ts";
import type { PressSpeech } from "./screen-reader-session.ts";

/** When each thing happens, in ms on the fake clock. */
interface Script {
  speech?: number[];
  changes?: number[];
  bufferChanges?: number[];
  /** The page is busy from the first to the second. */
  busy?: [number, number][];
  /** How long NVDA takes to answer a marker; `null`: it never does (the marker then takes 2,000 ms to give up). */
  markerMs?: number | null;
}

function world(script: Script) {
  let now = 0;
  const pass = (ms: number) => {
    now += ms;
    if (!(now < 4 * END_OF_SPEECH_BOUNDS.guardMs)) throw new Error(`the wait ran past its guard: ${now}`);
  };
  const count = (times: number[] = []) => times.filter((at) => at <= now).length;
  const markers: number[] = [];
  const io: EndOfSpeechIo = {
    page: async () => ({ busy: (script.busy ?? []).some(([from, to]) => now >= from && now < to), revision: String(count(script.changes)) }),
    heard: async () => ({ speech: count(script.speech), bufferChanges: count(script.bufferChanges) }),
    marker: async () => {
      markers.push(now);
      const takes = script.markerMs === undefined ? 10 : script.markerMs;
      pass(takes ?? 2_000);
      return takes !== null;
    },
    now: () => now,
    sleep: async (ms) => { pass(ms); },
  };
  return { io, markers, clock: () => now };
}

const QUIET = END_OF_SPEECH_BOUNDS.quietMs;

describe("the two signals", () => {
  test("a silent control ends once the page was still for the quiet time and two markers were answered", async () => {
    const { io, markers, clock } = world({});
    expect(await untilSpeechEnds(io)).toEqual({ endedBy: "signals", browserAt: QUIET, nvdaAt: QUIET + 20 });
    expect(markers).toEqual([QUIET, QUIET + 10]);
    expect(clock()).toBe(QUIET + 20);
  });

  test("words that arrive behind the first marker start it again, so they are not left behind", async () => {
    // Behind the control's own words: the page's arrive between the two markers.
    const { io, markers } = world({ speech: [0, QUIET + 15] });
    const end = await untilSpeechEnds(io);
    expect(end.endedBy).toBe("signals");
    expect(end.nvdaAt!).toBeGreaterThan(QUIET + 20);
    expect(markers.length).toBe(4);
  });

  test("a live region that changes the page after the first marker waits for the page to be still again", async () => {
    const { io } = world({ changes: [QUIET + 5], speech: [QUIET + 15] });
    const end = await untilSpeechEnds(io);
    expect(end.browserAt!).toBeGreaterThanOrEqual(QUIET + 5 + QUIET);
  });

  test("a change under the markers that says nothing is not the signal either", async () => {
    const { io, markers } = world({ changes: [QUIET + 5] });
    await untilSpeechEnds(io);
    expect(markers.length).toBe(4);
  });

  test.each<[string, Script]>([
    ["a DOM change", { changes: [300] }],
    ["our add-on's buffer change, for a frame or a shadow root", { bufferChanges: [300] }],
  ])("%s restarts the quiet time", async (_name, script) => {
    const { io, markers } = world(script);
    await untilSpeechEnds(io);
    expect(markers[0]).toBeGreaterThanOrEqual(300 + QUIET);
  });

  test("a navigation is waited for until the document has loaded, and then for the quiet time", async () => {
    const { io, markers } = world({ busy: [[0, 2_000]] });
    await untilSpeechEnds(io);
    expect(markers[0]).toBeGreaterThanOrEqual(2_000 + QUIET - END_OF_SPEECH_BOUNDS.pollMs);
  });

  test("a navigation that begins late, under the markers, is waited for", async () => {
    const { io } = world({ busy: [[QUIET + 5, 3_000]] });
    const end = await untilSpeechEnds(io);
    expect(end).toMatchObject({ endedBy: "signals" });
    expect(end.browserAt!).toBeGreaterThanOrEqual(3_000);
  });
});

describe("the guard", () => {
  test("a page that never stops changing reaches it without the browser's signal", async () => {
    const changes = Array.from({ length: 1_000 }, (_, i) => i * 100);
    const { io, clock } = world({ changes });
    expect(await untilSpeechEnds(io)).toEqual({ endedBy: "guard", missing: "browser", browserAt: null, nvdaAt: null });
    expect(clock()).toBeGreaterThanOrEqual(END_OF_SPEECH_BOUNDS.guardMs);
    expect(clock()).toBeLessThan(END_OF_SPEECH_BOUNDS.guardMs + 100);
  });

  test("an NVDA that never answers reaches it without NVDA's signal", async () => {
    const { io } = world({ markerMs: null });
    expect(await untilSpeechEnds(io)).toMatchObject({ endedBy: "guard", missing: "nvda", nvdaAt: null });
  });

  test("a second marker that is not answered is not the signal", async () => {
    const { io } = world({});
    let asked = 0;
    const once = { ...io, marker: async () => (await io.marker()) && ++asked % 2 === 1 };
    expect(await untilSpeechEnds(once)).toMatchObject({ endedBy: "guard", missing: "nvda" });
  });
});

/** A press whose words are `said`, on the fake clock; `after` come only while it goes on listening. */
function pressed(script: Script, { said = ["page words"], after = [] as string[], signals = true, checkMs = 0, speaks = true } = {}) {
  const { io, clock } = world(script);
  const heard = [...said];
  const seen = { watched: 0, closed: 0, fixed: 0, listened: [] as number[], marks: [] as Record<string, unknown>[] };
  const speech: PressSpeech = {
    mark: async () => 7,
    since: async (mark) => ({ phrases: mark === 7 ? [...heard] : [], keySentAtMs: 0 }),
    revision: () => io.heard(),
    marker: io.marker,
    listen: async (ms) => { seen.listened.push(ms); heard.push(...after); },
    unsettled: async () => null,
  };
  const watchPage = async (): Promise<PageWatch> => { seen.watched += 1; return { read: io.page, close: async () => { seen.closed += 1; } }; };
  const start = () => startPressWait({
    request: { signals, checkMs, mark: (fields) => seen.marks.push(fields) },
    speech: speaks ? speech : undefined, watchPage, now: io.now, sleep: io.sleep,
  });
  const fixedWait = async () => { seen.fixed += 1; await io.sleep(900); return ["first words"]; };
  return { seen, start, fixedWait, clock };
}

describe("one press", () => {
  test("by the signals: every phrase since the key, the watch opened before it and closed, and a mark with no page text", async () => {
    const { seen, start, fixedWait } = pressed({}, { said: ["button", "Loading page"] });
    const press = await start();
    expect(seen.watched).toBe(1);
    expect(await press.end(fixedWait)).toEqual({ phrases: ["button", "Loading page"], unmeasured: null });
    await press.close();
    expect(seen).toMatchObject({ closed: 1, fixed: 0, listened: [] });
    expect(seen.marks).toEqual([{ mode: "signals", endedBy: "signals", browserAt: QUIET, nvdaAt: QUIET + 20, ms: QUIET + 20 }]);
  });

  test("the fixed wait: today's words, no page watch, and the same mark", async () => {
    const { seen, start, fixedWait } = pressed({}, { signals: false });
    const press = await start();
    expect(await press.end(fixedWait)).toEqual({ phrases: ["first words"], unmeasured: null });
    expect(seen).toMatchObject({ watched: 0, fixed: 1 });
    expect(seen.marks).toEqual([{ mode: "fixed", endedBy: "fixed", ms: 900 }]);
  });

  test("a backend that cannot say what it has queued, as guidepup cannot: the fixed wait and its mark", async () => {
    const { seen, start, fixedWait } = pressed({}, { signals: false, speaks: false, checkMs: 100 });
    expect(await (await start()).end(fixedWait)).toEqual({ phrases: ["first words"], unmeasured: null });
    expect(seen.marks).toEqual([{ mode: "fixed", endedBy: "fixed", ms: 900 }]);
    await expect(pressed({}, { speaks: false }).start()).rejects.toThrow(/pressEnd/);
  });

  test("at the guard nothing is measured, and the missing signal is named", async () => {
    const { seen, start, fixedWait } = pressed({ markerMs: null });
    const heard = await (await start()).end(fixedWait);
    expect(heard.unmeasured).toBe("not measured: the guard was reached without the nvda signal");
    expect(seen.marks[0]).toMatchObject({ endedBy: "guard", missing: "nvda", nvdaAt: null });
  });

  test.each([true, false])("pressEndCheckMs listens on (signals: %s), counts what came, and adds none of it", async (signals) => {
    const { seen, start, fixedWait } = pressed({}, { signals, checkMs: 3_000, said: ["one"], after: ["late", "later"] });
    const heard = await (await start()).end(fixedWait);
    expect(seen.listened).toEqual([3_000]);
    expect(heard.phrases).toEqual(signals ? ["one"] : ["first words"]);
    expect(seen.marks[0]).toMatchObject({ checkMs: 3_000, heardAfterEnd: 2 });
  });
});
