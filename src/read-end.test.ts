/**
 * Where a line-by-line read ends (A11-1244): Down arrow on the last line speaks it again, as it does before an equal one, so
 * after equal lines NVDA is asked for the review cursor's next line. A stand-in NVDA with a line list and both cursors,
 * which speaks as `globalCommands.py`'s `review_nextLine` does. The box reading proves NVDA itself.
 */
import { beforeEach, expect, rs, test } from "@rstest/core";

import { createDiagnostics } from "./capture-pure.ts";
import { readWithRetry } from "./capture-setup.ts";

const world = rs.hoisted(() => {
  const state = { lines: [] as string[], caret: 0, said: "", log: [] as string[], asked: 0, answers: true };
  const say = (phrase: string) => { state.said = phrase; state.log.push(phrase); };
  const line = () => state.lines[state.caret] ?? "";
  const advance = async () => { state.caret = Math.min(state.caret + 1, state.lines.length - 1); say(line()); };
  return Object.assign(state, { say, line, advance });
});

rs.mock("@guidepup/guidepup", () => {
  return {
    nvda: {
      keyboardCommands: { moveToNextLineInReview: "review", moveToNextObject: "object" },
      press: async (key: string) => { if (key === "Control+Home") world.caret = 0; },
      perform: async (command: string) => {
        if (command === "object") return world.advance();
        if (command !== "review") return;
        world.asked += 1;
        if (!world.answers) return;
        const next = world.lines[world.caret + 1];
        world.say(next ?? `Bottom, ${world.line()}`);
      },
      next: world.advance,
      itemText: async () => world.line(),
      lastSpokenPhrase: async () => world.said,
      spokenPhraseLog: async () => [...world.log],
    },
    windowsActivate: async () => undefined,
    windowsQuit: async () => undefined,
  };
});

beforeEach(() => { Object.assign(world, { caret: 0, said: "", log: [], asked: 0, answers: true }); });

async function read(lines: string[], navStrategy = "line") {
  world.lines = lines;
  const diag = createDiagnostics();
  const transcript = await readWithRetry({ steps: 60, navStrategy, deadline: Date.now() + 120_000, diag, title: "Page" });
  const mark = diag.entries.find((entry) => entry.event === "readThrough") as unknown as Record<string, unknown>;
  return { transcript, stopReason: mark.stopReason, endAsked: mark.endAsked };
}

const equal = (count: number) => Array.from({ length: count }, () => "Read more, link");

test("ten equal short lines with others after them are read to the last", async () => {
  const { transcript, stopReason } = await read(["Title", ...equal(10), "Footer"]);
  expect(transcript).toEqual(["Title", "Read more, link", "Footer"]);
  expect(stopReason).toBe("repeatBottom");
});

test("the real bottom ends `repeatBottom` after one question", async () => {
  expect(await read(["Title", "End"])).toEqual({ transcript: ["Title", "End"], stopReason: "repeatBottom", endAsked: 1 });
  expect(world.asked).toBe(1);
});

test("a line that says Bottom after four equal lines is the page's, and the read goes on", async () => {
  const { transcript, stopReason } = await read(["Title", ...equal(4), "Bottom", "Footer"]);
  expect(transcript).toEqual(["Title", "Read more, link", "Bottom", "Footer"]);
  expect(stopReason).toBe("repeatBottom");
});

test("equal lines that themselves start with Bottom are read past", async () => {
  const lines = ["Title", ...Array.from({ length: 6 }, () => "Bottom, button"), "Footer"];
  const { transcript } = await read(lines);
  expect(transcript).toEqual(["Title", "Bottom, button", "Footer"]);
});

test("no answer ends `repeatUnconfirmed`, which is not the bottom", async () => {
  world.answers = false;
  expect(await read(["Title", "End"])).toMatchObject({ stopReason: "repeatUnconfirmed", endAsked: 1 });
});

test("the object read presses no new key", async () => {
  expect(await read(["Title", "End"], "object")).toMatchObject({ stopReason: "repeatBottom", endAsked: 0 });
  expect(world.asked).toBe(0);
});
