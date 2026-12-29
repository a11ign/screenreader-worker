// A11-1133: what a press records for a link that answers after 100, 450, 600 and 1500 ms, and one that stays silent. The
// session, the client's timers, the fake add-on and the press wait all run on one stand-in clock. No NVDA.
import { afterEach, beforeEach, describe, expect, rs, test } from "@rstest/core";
import { pageSpeechAfter } from "./capture-pure.ts";
import { FakeAddon, gesture, nvdaEvent, scriptDone, settled, speech, type Reply } from "./own-nvda/fake-addon.ts";
import { ownNvdaSession } from "./own-nvda/session.ts";
import { checkSilence, heardByFixedWait, PRESS_WAIT, waitForAnnouncement, type PressLog } from "./press-answer.ts";

const OPTIONS = { installDir: "/nvda", stateDir: "/nvda-state", expectedVersion: "2026.3.2" };
const CONTROL = "About, link";

beforeEach(() => { rs.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] }); });
afterEach(() => { rs.useRealTimers(); });

/** Real immediates let the fake add-on's events arrive; the clock moves only when nothing is left to do. */
async function onTheClock<T>(work: Promise<T>): Promise<T> {
  let done = false;
  const finished = work.finally(() => { done = true; });
  finished.catch(() => undefined);
  for (let ms = 0; !done; ms += 1) {
    if (ms > 60_000) throw new Error("the work did not end in a minute of the clock");
    for (let turn = 0; turn < 5; turn += 1) await new Promise((resolve) => setImmediate(resolve));
    await rs.advanceTimersByTimeAsync(1);
  }
  return finished;
}

const sleep = (ms: number) => new Promise((resolve) => { setTimeout(resolve, ms); });

/** An Enter on a link: the browser's focus event at once, and the page's words `afterMs` after the key, or never. */
const link = (afterMs: number | null): Reply[] => [{ ...gesture, t: 1_000 }, scriptDone, nvdaEvent("gainFocus"), settled,
  ...(afterMs === null ? [] : [{ ...speech(["Loading page"], "unknown"), t: 1_000 + afterMs, afterMs }, { ...settled, afterMs }])];

/** The route probe's press, as `activateAndCaptureDelta` waits for it, and the look before its Tab. */
async function press(answersAfterMs: number | null, before: Reply[] = []) {
  const addon = new FakeAddon();
  addon.reply = (key) => key === "control" ? [gesture, { type: "cancel" }, scriptDone, settled] : [...before, ...link(answersAfterMs)];
  const session = ownNvdaSession(OPTIONS, { start: addon.start });
  await session.start();
  const heartbeat = setInterval(() => addon.send({ type: "heartbeat" }), 1_000);
  const io: PressLog = { read: () => session.spokenPhraseLog(), sleep };
  const speaking = session.pressSpeech!;
  const startedAt = Date.now();
  const pressed = async () => {
    await session.act();
    const waited = (await heardByFixedWait(io, 0, { kind: "route", control: CONTROL }));
    const heard = await checkSilence({ phrases: waited, unsettled: speaking.unsettled, reread: io.read });
    const took = Date.now() - startedAt;
    const announced = heard.unmeasured ? null : pageSpeechAfter(CONTROL, heard.phrases) || pageSpeechAfter(CONTROL, await io.read());
    return { announced, unmeasured: heard.unmeasured, took, log: await io.read(), record: session.record() };
  };
  const result = await onTheClock(pressed());
  clearInterval(heartbeat);
  await onTheClock(session.stop());
  return result;
}

describe("a generated page whose link answers late (A11-1133)", () => {
  test.each([
    [100, "Loading page"],
    [450, "Loading page"],
    [600, "Loading page"],
    [1_500, "Loading page"],
    [null, ""],
  ])("answering after %s ms records %o", async (afterMs, announced) => {
    const result = await press(afterMs);
    expect(result).toMatchObject({ announced, unmeasured: null, log: [announced] });
  });

  test("the record says which answers came after the step had closed", async () => {
    const [{ record: early }, { record: late }] = [await press(450), await press(1_500)];
    expect(early.steps[0]!.lateAnswer).toBeUndefined();
    expect(late.steps[0]).toMatchObject({ lateAnswer: { phrase: "Loading page", ms: 1_500 }, closedMs: expect.any(Number) });
    expect(late.steps[0]!.closedMs).toBeLessThan(1_500);
    expect(late.late).toMatchObject([{ phrase: "Loading page", afterStep: 0 }]);
    expect(late.late[0]!.readMs).toBeGreaterThanOrEqual(1_500);
  });

  test("an answer ends the wait sooner than silence does, which costs what it did: the two waits of 5 s at most", async () => {
    const silent = (await press(null)).took;
    for (const afterMs of [100, 600, 1_500]) expect((await press(afterMs)).took).toBeLessThan(silent);
    expect(silent).toBeLessThan(PRESS_WAIT.waitMs + 2_000);
  });

  test("a document still loading when the wait ends is not measured, with the reason, and never \"\"", async () => {
    const result = await press(null, [{ type: "buffer", state: "loading", document: 2 }]);
    expect(result).toMatchObject({ announced: null, unmeasured: "not measured: a document was still loading" });
  });
});

/** A log that reads `logs` in turn, the last one for good, on the stand-in clock. */
function reading(...logs: string[][]): PressLog {
  let reads = 0;
  return { read: async () => logs[Math.min(reads++, logs.length - 1)]!, sleep };
}

describe("the wait over the phrase log", () => {
  test("goes on while entries since the press gain words, and ends once they stop", async () => {
    const log = await onTheClock(waitForAnnouncement(reading([""], ["", ""], ["answer", ""], ["answer", "more"]), 0));
    expect(log).toEqual(["answer", "more"]);
  });

  test("words filled in during the quiet keep it open, whatever was said before the press", async () => {
    const empty = ["old", ""];
    const filled = ["old", "answer"];
    const logs = [...Array.from({ length: 5 }, () => empty), ...Array.from({ length: 4 }, () => filled), [...filled, "more"]];
    expect(await onTheClock(waitForAnnouncement(reading(...logs), 1))).toEqual(["old", "answer", "more"]);
  });

  test("an unresolved title is waited past, and the title that resolves it is returned", async () => {
    const logs = [...Array.from({ length: 12 }, () => ["unknown"]), ["unknown", "Claim details, document"]];
    expect(await onTheClock(heardByFixedWait(reading(...logs), 0, { kind: "submit", control: "Claim, button" })))
      .toEqual(["unknown", "Claim details, document"]);
  });

  test("words that were there before the press are not the press's", async () => {
    const startedAt = Date.now();
    expect(await onTheClock(waitForAnnouncement(reading(["heading"]), 1))).toEqual(["heading"]);
    expect(Date.now() - startedAt).toBeGreaterThanOrEqual(PRESS_WAIT.waitMs);
  });

  test("a second wait for the page's answer ends when the press's \"\" gains it", async () => {
    const io = reading(...Array.from({ length: 12 }, () => [""]), ["Loading page"]);
    const startedAt = Date.now();
    expect(await onTheClock(heardByFixedWait(io, 0, { kind: "route", control: CONTROL }))).toEqual(["Loading page"]);
    expect(Date.now() - startedAt).toBeLessThan(3_000);
  });
});

describe("silence is checked before it is recorded", () => {
  const check = ({ phrases, why, now }: { phrases: string[]; why: string | null; now: string[] }) =>
    checkSilence({ phrases, unsettled: async () => why, reread: async () => now });

  test.each([
    ["settled and still silent", { phrases: [""], why: null, now: [""] }, { phrases: [""], unmeasured: null }],
    ["not settled and still silent", { phrases: [""], why: "NVDA's queue was not empty", now: [""] },
      { phrases: [""], unmeasured: "not measured: NVDA's queue was not empty" }],
    ["answered during the check", { phrases: [""], why: "a document was still loading", now: ["Loading page"] },
      { phrases: ["Loading page"], unmeasured: null }],
  ])("%s", async (_name, given, expected) => {
    expect(await check(given)).toEqual(expected);
  });

  test("words already heard, and guidepup, which cannot say, are not asked about", async () => {
    let asked = 0;
    const unsettled = async () => { asked += 1; return "busy"; };
    expect(await checkSilence({ phrases: ["checked"], unsettled, reread: async () => [] })).toEqual({ phrases: ["checked"], unmeasured: null });
    expect(await checkSilence({ phrases: [""], unsettled: undefined, reread: async () => [] })).toEqual({ phrases: [""], unmeasured: null });
    expect(asked).toBe(0);
  });
});
