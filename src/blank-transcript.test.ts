/**
 * A READ-THROUGH OF ONLY `blank` IS NEVER A SUCCESS (A11-903), with either backend: here guidepup's, stubbed, which has
 * no mode to ask, so the worker's read is the only thing under test.
 */
import { beforeEach, expect, rs, test } from "@rstest/core";
import { faultCode, FAULT } from "./capture-faults.ts";
import { createDiagnostics, failIfCaptureIsOnWrongWindow, failIfReadOnlyBlank } from "./capture-pure.ts";
import { readWithRetry } from "./capture-setup.ts";

const world = rs.hoisted(() => ({ reads: [] as string[][], line: [] as string[], said: "", calls: [] as string[] }));

/** Each `Control+Home` starts the next of `reads`; past the last line a move says nothing. */
rs.mock("@guidepup/guidepup", () => ({
  nvda: {
    keyboardCommands: {},
    press: async (key: string) => {
      world.calls.push(`press ${key}`);
      if (key === "Control+Home") world.line = [...(world.reads.shift() ?? world.line)];
    },
    perform: async () => { world.calls.push("perform"); },
    next: async () => { world.said = world.line.shift() ?? ""; },
    itemText: async () => { world.said = world.line.shift() ?? ""; return world.said; },
    lastSpokenPhrase: async () => world.said,
    spokenPhraseLog: async () => [],
  },
  windowsActivate: async () => undefined,
  windowsQuit: async () => undefined,
}));

beforeEach(() => { Object.assign(world, { reads: [], line: [], said: "", calls: [] }); });

/** The worker's read of a page whose first read is `first` and, after one more anchor, `second`, then its verdict. */
async function read(first: string[], second: string[] = first) {
  world.line = [...first];
  world.reads = [second];
  const diag = createDiagnostics();
  const transcript = await readWithRetry({ steps: 10, navStrategy: "line", deadline: Date.now() + 120_000, diag, title: "Page" });
  let fault: string | null = null;
  try {
    failIfReadOnlyBlank(transcript, diag);
  } catch (error) {
    fault = faultCode(error);
  }
  const retried = diag.entries.some((entry) => entry.event === "readThroughRetry");
  return { transcript, fault, retried };
}

test.each([
  ["two lines", ["blank", "blank"]],
  ["one line", ["blank"]],
])("an all-blank transcript of %s is read once more, and fails as `read-only-blank`", async (_name, lines) => {
  const { fault, retried } = await read(lines);
  expect({ fault, retried }).toEqual({ fault: FAULT.READ_ONLY_BLANK, retried: true });
});

test("an all-blank read that recovers on the second passes with the second, even when it is shorter", async () => {
  expect(await read(["blank", "blank"], ["heading, level 1, Home"])).toEqual(
    { transcript: ["heading, level 1, Home"], fault: null, retried: true });
});

test("a longer run of blank does not replace a line that was read", async () => {
  expect(await read(["Home"], ["blank", "blank"])).toMatchObject({ transcript: ["Home"], fault: null });
});

test("one real line among blanks passes, with no second read", async () => {
  expect(await read(["blank", "Home", "blank"])).toMatchObject({ fault: null, retried: false });
});

test("guidepup, which cannot say its mode, gets no new key or call", async () => {
  await read(["Home", "About"]);
  expect(world.calls).toEqual([]);
});

test("a console window read as blank still fails as the wrong window, which the worker checks first", () => {
  const diag = createDiagnostics();
  diag.mark("documentReady", { title: "C:\\Windows\\system32\\cmd.exe" });
  const verdicts = () => {
    failIfCaptureIsOnWrongWindow(["blank", "blank"], diag, "Home page");
    failIfReadOnlyBlank(["blank", "blank"], diag);
  };
  expect(verdicts).toThrow(expect.objectContaining({ code: FAULT.SCREEN_READER_MUTE }));
});
