/** The refresh key is pressed only where NVDA can take it (A11-943). Scripted seams: no browser, no NVDA. */
import { test } from "@rstest/core";
import assert from "node:assert/strict";

import { captureFault, FAULT } from "./capture-faults.ts";
import { BUFFER_READY_BUDGET_MS } from "./capture-pure.ts";
import { heardRefreshed, pressRefreshKey, type RefreshKeySeams } from "./browse-buffer-refresh.ts";
import type { ReadingMode } from "./screen-reader-session.ts";

type Script = {
  /** Read in order; the last one repeats. */
  held?: boolean[];
  modes?: (ReadingMode | null)[];
  origins?: (number | null)[];
};

function seams({ held = [true], modes, origins = [1] }: Script) {
  const calls: string[] = [];
  const next = <T>(values: T[]) => (values.length > 1 ? values.shift()! : values[0]!);
  const s: RefreshKeySeams<string> = {
    holdsKeyboard: async () => next(held),
    bringToFront: async () => { calls.push("front"); },
    readingMode: modes && (async () => next(modes)),
    documentOrigin: async () => next(origins),
    press: async () => { calls.push("key"); return "answered"; },
  };
  return { s, calls };
}

test("no key while the page lacks the keyboard, after bringing it to the front", async () => {
  const { s, calls } = seams({ held: [false], modes: ["browse"] });
  const result = await pressRefreshKey(s);
  assert.deepEqual(calls, ["front"]);
  assert.equal(result.pressed, false);
  assert.match(result.why!, /does not hold the keyboard/);
});

test("a page brought to the front that then holds the keyboard gets the key", async () => {
  const { s, calls } = seams({ held: [false, true], modes: ["browse"] });
  assert.equal((await pressRefreshKey(s)).pressed, true);
  assert.deepEqual(calls, ["front", "key"]);
});

test("no key while NVDA is in no document mode, after asking once more", async () => {
  const { s, calls } = seams({ modes: [null] });
  const result = await pressRefreshKey(s);
  assert.deepEqual(calls, ["front"]);
  assert.match(result.why!, /no browse-mode or focus-mode document/);
});

test("the key in browse mode, in focus mode, and after a second ask found the mode", async () => {
  for (const modes of [["browse"], ["focus"], [null, "browse"]] as (ReadingMode | null)[][]) {
    const { s, calls } = seams({ modes: [...modes] });
    const result = await pressRefreshKey(s);
    assert.equal(result.answer, "answered");
    assert.equal(result.documentReplaced, false);
    assert.equal(calls.at(-1), "key");
  }
});

test("a changed time origin says the document was replaced, and an unreadable one says it is not known", async () => {
  assert.equal((await pressRefreshKey(seams({ origins: [1, 2] }).s)).documentReplaced, true);
  assert.equal((await pressRefreshKey(seams({ origins: [1, null] }).s)).documentReplaced, null);
});

test("a backend that cannot say its mode presses when the page holds the keyboard", async () => {
  const { s, calls } = seams({});
  assert.equal((await pressRefreshKey(s)).pressed, true);
  assert.deepEqual(calls, ["key"]);
});

test("an old \"Refreshed\" in the log is not an answer to this NVDA+F5", async () => {
  const heard = await heardRefreshed({
    refresh: async () => undefined, listen: async () => undefined, spokenLog: async () => ["Refreshed"], now: () => 0,
  });
  assert.equal(heard, false);
});

test("an announced load is listened to until NVDA says Refreshed; silence is not listened to", async () => {
  const log: string[] = [];
  let listened = 0;
  const ask = (first: string) => heardRefreshed({
    refresh: async () => { log.push(first); }, spokenLog: async () => [...log], now: () => 0,
    listen: async () => { listened += 1; log.push(listened === 2 ? "Refreshed" : ""); },
  });
  assert.equal(await ask("Loading document..."), true);
  assert.equal(listened, 2);
  assert.equal(await ask(""), false);
  assert.equal(listened, 2);
});

test("a load still announced when the page budget is spent is not listened to again", async () => {
  const log: string[] = [];
  let at = 0;
  let listened = 0;
  const heard = await heardRefreshed({
    refresh: async () => { log.push("Loading document..."); },
    spokenLog: async () => [...log],
    listen: async () => { listened += 1; if (listened > 1) log.push("Refreshed"); },
    now: () => (at++ === 0 ? 0 : BUFFER_READY_BUDGET_MS),
  });
  assert.deepEqual([heard, listened], [false, 0]);
});

const failing = (answers: (ReadingMode | null | Error)[]) => {
  const run = seams({});
  run.s.readingMode = async () => {
    const answer = answers.length > 1 ? answers.shift()! : answers[0]!;
    if (answer instanceof Error) throw answer;
    return answer;
  };
  return run;
};

test("an ask that failed brings the page to the front once more, and a second failure is why no key was pressed", async () => {
  const { s, calls } = failing([new Error("no document in 5000 ms: NVDA found no focus object")]);
  const result = await pressRefreshKey(s);
  assert.deepEqual(calls, ["front"]);
  assert.deepEqual([result.pressed, result.why], [false, "no document in 5000 ms: NVDA found no focus object"]);
});

test("an ask that failed and then found the mode gets the key", async () => {
  const { s, calls } = failing([new Error("no document in time"), "browse"]);
  assert.equal((await pressRefreshKey(s)).pressed, true);
  assert.deepEqual(calls, ["front", "key"]);
});

test("a fault from the mode question is the capture's own", async () => {
  for (const answers of [[captureFault(FAULT.OWN_NVDA_FROZEN, "frozen")], [null, captureFault(FAULT.OWN_NVDA_FROZEN, "frozen")]]) {
    const { s, calls } = failing([...answers]);
    await assert.rejects(pressRefreshKey(s), { code: FAULT.OWN_NVDA_FROZEN });
    assert.equal(calls.includes("key"), false);
  }
});
