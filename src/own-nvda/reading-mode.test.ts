/** `ensureBrowseMode` against an ask that waits for the page (A11-1116). Scripted seams: no NVDA. */
import { describe, expect, test } from "@rstest/core";
import { captureFault, faultCode, FAULT } from "../capture-faults.ts";
import type { ReadingMode, ScreenReaderSession } from "../screen-reader-session.ts";
import { ensureBrowseMode } from "./reading-mode.ts";

function reader(...answers: (ReadingMode | null | Error)[]) {
  const expected: unknown[] = [];
  const marks: Record<string, unknown>[] = [];
  const current = async (asked?: unknown) => {
    expected.push(asked);
    const answer = answers.shift()!;
    if (answer instanceof Error) throw answer;
    return answer;
  };
  const session = { readingMode: { current, leaveFocusMode: async () => undefined } } as unknown as ScreenReaderSession;
  const run = () => ensureBrowseMode(session, { mark: (_event, fields) => { marks.push(fields ?? {}); } });
  return { run, expected, marks };
}

describe("browse mode before a read", () => {
  test("tells NVDA the page is expected, at every ask", async () => {
    const { run, expected } = reader("focus", "browse");
    await run();
    expect(expected).toEqual([{ pageExpected: true }, { pageExpected: true }]);
  });

  test("a wait that failed is marked with its reason, and the read goes on", async () => {
    const { run, marks } = reader(new Error("no document in 5000 ms: NVDA found no focus object"));
    await run();
    expect(marks).toEqual([{ found: null, tries: 0, mode: null, reason: "no document in 5000 ms: NVDA found no focus object" }]);
  });

  test("an answered ask marks no reason", async () => {
    const { run, marks } = reader("browse");
    await run();
    expect(marks).toStrictEqual([{ found: "browse", tries: 0, mode: "browse" }]);
  });

  test("a fault is the capture's own", async () => {
    const { run, marks } = reader(captureFault(FAULT.OWN_NVDA_FROZEN, "frozen"));
    expect(await run().catch(faultCode)).toBe(FAULT.OWN_NVDA_FROZEN);
    expect(marks).toEqual([]);
  });
});
