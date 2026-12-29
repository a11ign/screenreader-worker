// A11-1133: the count of answers a capture lost, which is also step 2's pass rule on a box. Made-up records; no NVDA.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "@rstest/core";
import { captureFiles, lostAnswers } from "./late-answers.ts";

const said = (phrase: string, ms: number, cause = "unknown") => ({ phrase, ms, cause: { kind: cause === "key" ? "key" : "event", name: cause } });
const enter = { key: "enter", kind: "activation", sentAtEpochMs: 10_000, utterances: [] as unknown[], preparation: { ms: 300 } };

type Capture = Parameters<typeof lostAnswers>[0];
const capture = (steps: object[], late: object[] = [], protocol = 68, ...marks: { event: string }[]) =>
  ({ environment: { captureProtocol: protocol }, diagnostics: [...marks, { steps, late }] }) as unknown as Capture;

const lost = async (made: Capture) => (await lostAnswers(made)).map(({ step, phrase, liveText }) => [step, phrase, liveText]);

describe("the answers a capture lost", () => {
  test("a step logged \"\" with late speech, and a step that has its answer or nothing at all", async () => {
    expect(await lost(capture([enter], [{ ...said("Loading page", 600), afterStep: 0 }]))).toEqual([[0, "Loading page", "none seen"]]);
    expect(await lost(capture([{ ...enter, lateAnswer: { phrase: "Loading page", ms: 600 } }], [{ ...said("more", 900), afterStep: 0 }]))).toEqual([]);
    expect(await lost(capture([enter]))).toEqual([]);
  });

  test("before v68 an Enter after act() lost its own speech past 500 ms; from v68 that was logged", async () => {
    const step = { ...enter, utterances: [said("Loading page", 531)] };
    expect(await lost(capture([step], [], 67))).toEqual([[0, "Loading page", "none seen"]]);
    expect(await lost(capture([{ ...enter, utterances: [said("Loading page", 500)] }], [], 67))).toEqual([]);
    expect(await lost(capture([step], [], 68))).toEqual([]);
  });

  test("speech a key caused, live text by its cause, and speech after the next act()'s Control are not the step's", async () => {
    const late = [{ ...said("of a key", 600, "key"), afterStep: 0 }, { ...said("12:00", 700, "liveRegionChange"), afterStep: 0 },
      { ...said("after the Control", 5_000), afterStep: 0 }];
    const next = { ...enter, sentAtEpochMs: 14_000, utterances: [said("second", 100)] };
    expect(await lost(capture([enter, next], late))).toEqual([]);
  });

  test("before a key that is no act(), late speech is the step's however long it took", async () => {
    const tab = { key: "tab", kind: "tab", sentAtEpochMs: 10_100, utterances: [said("About, link", 50)] };
    expect(await lost(capture([enter, tab], [{ ...said("Loading page", 600), afterStep: 0 }]))).toEqual([[0, "Loading page", "none seen"]]);
  });

  test("a capture that may have had live text is counted apart: one that marked it, and one from before the mark", async () => {
    const late = [{ ...said("price", 600), afterStep: 0 }];
    expect(await lost(capture([enter], late, 68, { event: "liveText" }))).toEqual([[0, "price", "not separable"]]);
    expect(await lost(capture([enter], late, 66))).toEqual([[0, "price", "not separable"]]);
  });
});

test("a capture with no protocol number is an old one", async () => {
  const made = capture([{ ...enter, utterances: [said("Loading page", 531)] }]);
  delete (made as { environment?: unknown }).environment;
  expect(await lost(made)).toEqual([[0, "Loading page", "not separable"]]);
});

test("run over a folder, it lists each answer lost and counts them by key", () => {
  const folder = mkdtempSync(join(tmpdir(), "late-answers-"));
  try {
    const made = capture([enter, { key: "tab", kind: "tab", sentAtEpochMs: 11_000, utterances: [said("About, link", 50)] }],
      [{ ...said("Loading page", 600), afterStep: 0 }]);
    writeFileSync(join(folder, "a.p1.json"), JSON.stringify({ capture: made })); // as a fetched job keeps it
    writeFileSync(join(folder, "b.p1.json"), JSON.stringify(capture([enter, enter]))); // and as the worker answers it
    const script = fileURLToPath(new URL("./late-answers.ts", import.meta.url));
    const out = execFileSync(process.execPath, [script, folder], { encoding: "utf8" });
    expect(out).toContain('step 0 enter 600 ms live text none seen: "Loading page"');
    expect(out).toContain("2 captures by our NVDA, 4 steps, 3 activations.");
    expect(out).toContain("enter | 1 | 0");
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

test("the captures of a folder are its <page>.p<pass>.json files, and a file is itself", () => {
  const folder = mkdtempSync(join(tmpdir(), "late-answers-"));
  try {
    mkdirSync(join(folder, "job"));
    for (const name of ["job/b.p2.json", "job/a.p1.json", "job/manifest.json"]) writeFileSync(join(folder, name), "{}");
    expect(captureFiles(folder)).toEqual([join(folder, "job/a.p1.json"), join(folder, "job/b.p2.json")]);
    expect(captureFiles(join(folder, "job/manifest.json"))).toEqual([join(folder, "job/manifest.json")]);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});
