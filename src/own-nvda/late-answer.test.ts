// A11-1133: a key with no answer stays open to one until the next key. What closes it, what does not count, and the two
// records that showed it, replayed. The add-on is a fake: this proves the worker's rule, not what NVDA says.
import { readFileSync } from "node:fs";
import { describe, expect, test } from "@rstest/core";
import type { LiveTextSnapshot } from "../page-speech.ts";
import { FakeAddon, focusRetaken, gesture, nvdaEvent, says, scriptDone, settled, speech, type Reply } from "./fake-addon.ts";
import { ownNvdaSession, type OwnSession, type StepBounds } from "./session.ts";

const OPTIONS = { installDir: "/nvda", stateDir: "/nvda-state", expectedVersion: "2026.3.2" };
const BOUNDS: Partial<StepBounds> = { gestureMs: 200, scriptMs: 200, tabMs: 120, activationMs: 120, firstSpeechMs: 40, pingMs: 60,
  cancelSettleMs: 10, stopReadingMs: 200 };

/** An Enter whose step saw its event and heard nothing. */
const silentEnter: Reply[] = [gesture, scriptDone, nvdaEvent("gainFocus"), settled];

async function started(reply: FakeAddon["reply"] = () => silentEnter) {
  const addon = new FakeAddon();
  addon.reply = reply;
  const session = ownNvdaSession(OPTIONS, { start: addon.start, bounds: BOUNDS });
  await session.start();
  return { addon, session };
}

const arrive = () => new Promise((resolve) => setTimeout(resolve, 20));

/** Speech after the step has closed, then the log. */
async function late(addon: FakeAddon, session: OwnSession, ...events: Reply[]) {
  for (const event of events) addon.send(event);
  await arrive();
  return session.spokenPhraseLog();
}

const answer = speech(["Loading page"], "unknown");

describe("a key with no answer (A11-1133)", () => {
  test("takes speech that comes after its step closed, in the entry that was \"\", and only the first", async () => {
    const { addon, session } = await started();
    await session.press("Enter");
    expect(await session.spokenPhraseLog()).toEqual([""]);
    expect(await late(addon, session, answer)).toEqual(["Loading page"]);
    expect(await late(addon, session, speech(["more"], "unknown"))).toEqual(["Loading page"]);
    expect(session.record().steps[0]!.lateAnswer).toMatchObject({ phrase: "Loading page" });
  });

  test("a step that answered takes nothing later", async () => {
    const { addon, session } = await started(() => says(["heading"]));
    await session.press("h");
    expect(await late(addon, session, answer)).toEqual(["heading"]);
    expect(session.record().steps[0]!.lateAnswer).toBeUndefined();
  });

  test("speech from before the next key's gesture is the closed key's, however late it is judged", async () => {
    const { session } = await started((key) => (key === "enter" ? silentEnter : [answer, ...says(["next"])]));
    await session.press("Enter");
    await session.press("h");
    expect(await session.spokenPhraseLog()).toEqual(["Loading page", "next"]);
  });

  test("speech after the next key's gesture is not", async () => {
    const { addon, session } = await started((key) => (key === "enter" ? silentEnter : [gesture, scriptDone, settled]));
    await session.press("Enter");
    await session.press("h");
    expect(await session.spokenPhraseLog()).toEqual(["", ""]);
    expect(await late(addon, session)).toEqual(["", ""]);
  });

  test("after the Control of the next act(), nothing is the key's", async () => {
    let enters = 0;
    const { session } = await started((key) => {
      if (key === "control") return [gesture, { type: "cancel" }, answer, scriptDone, settled];
      return (enters += 1) === 1 ? silentEnter : says(["second"]);
    });
    await session.press("Enter");
    await session.act();
    expect(await session.spokenPhraseLog()).toEqual(["", "second"]);
  });

  test("what NVDA says for a focus it was asked to take again is not the key's", async () => {
    const { addon, session } = await started();
    await session.press("Enter");
    addon.focus = () => [focusRetaken(true), speech(["the document"], "event", false), nvdaEvent("gainFocus"), settled];
    await session.documentFocus!.takeAgain();
    expect(await session.spokenPhraseLog()).toEqual([""]);
  });

  test("late speech is judged before the next key is sent, against the page it was said on", async () => {
    const { addon, session } = await started((key) => (key === "enter" ? silentEnter : says(["next"])));
    const readAt: number[] = [];
    session.beginCapture({ liveText: async () => { readAt.push(addon.keys.length); return { texts: ["12:00"], regions: [], changes: 0, dropped: 0 }; } });
    await session.press("Enter");
    addon.send(speech(["ticker"], "unknown"));
    await arrive();
    await session.press("h");
    expect(readAt).toEqual([1]);
  });

  test("speech the key itself caused is its answer, however late", async () => {
    const { addon, session } = await started();
    await session.press("Enter");
    expect(await late(addon, session, speech(["of this key"]))).toEqual(["of this key"]);
  });

  test("speech another key caused is that key's", async () => {
    const { addon, session } = await started();
    await session.press("Enter");
    expect(await late(addon, session, { ...speech(["of another"]), trigger: { kind: "key", commandId: 99 } })).toEqual([""]);
  });

});

describe("what a late utterance can answer (A11-1133)", () => {
  test("a script's key takes what the browser says for it after its scriptDone", async () => {
    const { addon, session } = await started(() => [gesture, speech(["focus mode"], "event", false), scriptDone, settled]);
    await session.press("NVDA+Space");
    expect(await session.spokenPhraseLog()).toEqual(["focus mode"]);
    expect(session.record().late).toMatchObject([{ phrase: "focus mode", afterStep: 0 }]);
    expect(addon.keys).toEqual(["NVDA+space".toLowerCase()]);
  });

});

describe("what else closes an open key, or does not answer it (A11-1133)", () => {
  test("a cleared log and a new capture have no entry to change", async () => {
    const { addon, session } = await started();
    await session.press("Enter");
    await session.clearSpokenPhraseLog();
    expect(await late(addon, session, answer)).toEqual([]);
    await session.press("Enter");
    session.beginCapture();
    expect(await late(addon, session, answer)).toEqual([""]);
  });

  test("a status message that comes late on a page that changed once is the Enter's answer", async () => {
    const { addon, session } = await started();
    session.beginCapture({ liveText: async () => ({ texts: ["Saved"], regions: [{ texts: ["Saved"], agesMs: [1] }], changes: 1, dropped: 0 }) });
    await session.press("Enter");
    expect(await late(addon, session, speech(["Saved"], "unknown"))).toEqual(["Saved"]);
  });

  test("live text that the page says by itself does not answer it, and the answer after it does", async () => {
    const { addon, session } = await started();
    const changing: LiveTextSnapshot = { texts: ["12:00"], regions: [{ texts: ["12:00"], agesMs: [2_000, 1_000] }], changes: 2, dropped: 0 };
    session.beginCapture({ liveText: async () => changing });
    await new Promise((resolve) => setTimeout(resolve, 5));
    await session.press("Enter");
    expect(await late(addon, session, speech(["12:00"], "unknown"))).toEqual([""]);
    expect(await late(addon, session, speech(["heading, About"], "unknown"))).toEqual(["heading, About"]);
  });
});

interface Said { phrase: string; ms: number; trigger: "unknown" | "event" }
const recorded = (name: string): { key: string; utterances: Said[]; late: Said[] } =>
  JSON.parse(readFileSync(new URL(`./fixtures/late-answer/${name}.json`, import.meta.url), "utf8"));

const PRESSED_AT = 1_000;
const said = ({ phrase, ms, trigger }: Said): Reply => ({ ...speech([phrase], trigger), t: PRESSED_AT + ms });

/** The record's Enter again: what it heard during the step, and what it heard late, read after the step had closed. */
async function replayed(name: string) {
  const { utterances, late: after } = recorded(name);
  const { addon, session } = await started((key) => (key === "control" ? [gesture, { type: "cancel" }, scriptDone, settled]
    : [{ ...gesture, t: PRESSED_AT }, scriptDone, ...utterances.map(said), nvdaEvent("gainFocus"), settled]));
  await session.act();
  return { log: await late(addon, session, ...after.map(said)), step: session.record().steps[0]! };
}

describe("the two records that showed it, replayed", () => {
  test("18100: \"Loading page\" at 531 ms, in the step's own speech, is the Enter's", async () => {
    expect((await replayed("18100")).log).toEqual(["Loading page"]);
  });

  test("18182: the heading stamped at 262 ms but read after the step closed is the Enter's", async () => {
    const { log, step } = await replayed("18182");
    expect(log).toEqual(["heading, level 1, Measuring America's People and Economy"]);
    expect(step.lateAnswer).toEqual({ phrase: log[0], ms: 262 });
  });
});

describe("whether silence can be recorded (A11-1133)", () => {
  const asked = async () => {
    const { addon, session } = await started();
    await session.press("Enter");
    return { addon, unsettled: () => session.pressSpeech!.unsettled() };
  };

  test("once NVDA has answered a marker with an empty queue and nothing loading", async () => {
    expect(await (await asked()).unsettled()).toBeNull();
  });

  test("not where NVDA does not answer the marker", async () => {
    const { addon, unsettled } = await asked();
    addon.answersPings = false;
    expect(await unsettled()).toBe("NVDA did not answer a marker in 60 ms");
  });

  test("not while NVDA's queue holds something; an empty queue a moment later is waited for", async () => {
    const { addon, unsettled } = await asked();
    addon.send(speech(["more"], "unknown"));
    await arrive();
    expect(await unsettled()).toBe("NVDA's queue was not empty");
    setTimeout(() => addon.send(settled), 15);
    expect(await unsettled()).toBeNull();
  });
});
