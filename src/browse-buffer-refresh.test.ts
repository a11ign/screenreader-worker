/** The refresh key is pressed only where NVDA can take it (A11-943). Scripted seams: no browser, no NVDA. */
import { test } from "node:test";
import assert from "node:assert/strict";

import { pressRefreshKey, type RefreshKeySeams } from "./browse-buffer-refresh.ts";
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
