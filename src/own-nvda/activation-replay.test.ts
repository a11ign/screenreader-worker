// A11-1012: the five pages of A11-1005 where our NVDA's `announced` differed from guidepup's after Enter on a link,
// replayed, and two where both already said "Loading page". The add-on is a fake: these prove that our key sequence
// and our reading are guidepup's, NOT that NVDA answers in the `prepared` order after a Control press. The captures
// after merge test that.
//
// Each fixture holds the speech of one Enter, `unprepared` (the run of ours that differed) and `prepared` (after a
// Control round with no speech), with times in ms after the key from the job named. `modelled: true` is speech no
// capture of ours recorded: it is guidepup's words (18122), or a page that goes on talking (18114, `busy`). The
// browser events are not from the captures, whose records dropped them: a step here ends on one `stateChange`.
import { readFileSync } from "node:fs";
import { describe, expect, test } from "@rstest/core";
import { pageSpeechAfter } from "../capture-pure.ts";
import { FakeAddon, gesture, nvdaEvent, scriptDone, settled, speech, type Reply } from "./fake-addon.ts";
import { ownNvdaSession, type StepBounds } from "./session.ts";

const OPTIONS = { installDir: "/nvda", stateDir: "/nvda-state", expectedVersion: "2026.3.2" };

interface Said { ms: number; phrase: string; trigger: "event" | "unknown"; event?: string }
interface Answer { job: string | null; modelled?: boolean; speech: Said[] }
interface Page { control: string; guidepup: string; busy?: boolean; prepared: Answer; unprepared: Answer }

const page = (name: string): Page => JSON.parse(readFileSync(new URL(`./fixtures/activation/${name}.json`, import.meta.url), "utf8"));

const PRESSED_AT = 1_000;
const enter = ({ speech: said }: Answer): Reply[] => [{ ...gesture, t: PRESSED_AT }, scriptDone, nvdaEvent("stateChange"), settled,
  ...said.map(({ ms, phrase, trigger }) => ({ ...speech([phrase], trigger), t: PRESSED_AT + ms, afterMs: ms })),
  ...said.map(({ ms }) => ({ ...settled, afterMs: ms }))];

/** The worker's bound on an Enter, and the preparation's, both at a fifth: 18114 would else take 10 s. */
const CALLER_MS = 1_000;
const SCALED: Partial<StepBounds> = { cancelMs: 200, cancelSettleMs: 50, stopReadingMs: 2_000 };

/** What the route probe records for `announced`: the Enter's phrase, or "" when the call outlasts the caller's bound. */
async function announced(name: string, bounds: Partial<StepBounds> = SCALED) {
  const { control, busy, prepared, unprepared } = page(name);
  const addon = new FakeAddon();
  addon.reply = (key) => {
    if (key === "control") return [gesture, { type: "cancel" }, ...(busy ? [speech(["more"], "event")] : []), scriptDone, settled];
    return enter(addon.keys.at(-2) === "control" ? prepared : unprepared);
  };
  const session = ownNvdaSession(OPTIONS, { start: addon.start, bounds });
  await session.start();
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<"late">((resolve) => { timer = setTimeout(() => resolve("late"), CALLER_MS); });
  const act = session.act();
  const ended = await Promise.race([act.then(() => "ended" as const), late]);
  clearTimeout(timer);
  const words = ended === "late" ? "" : pageSpeechAfter(control, await session.spokenPhraseLog());
  await act;
  await session.stop();
  return { words, keys: addon.keys, record: session.record() };
}

describe("an Enter's `announced` is guidepup's", () => {
  test.each(["18122", "18123", "18157", "18176"])("page %s", async (name) => {
    const { words, keys } = await announced(name);
    expect(words).toBe(page(name).guidepup);
    expect(keys).toEqual(["control", "enter"]);
  });

  test("page 18114: a page that never stops talking outlasts the caller's bound, as under guidepup", async () => {
    const { words, keys, record } = await announced("18114");
    expect(words).toBe(page("18114").guidepup);
    expect(keys.at(-1)).toBe("enter");
    expect(record.steps[0]!.preparation).toMatchObject({ gaveUp: true });
  });

  // A rule that put focus speech before Edge's notification would break these two.
  test.each(["18108", "18132"])("page %s, which already agreed, still says it", async (name) => {
    expect((await announced(name)).words).toBe("Loading page");
  });
});
