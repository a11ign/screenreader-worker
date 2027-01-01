/** A focus read that degrades (A11-726), driven by fakes: no NVDA. */
import { test } from "@rstest/core";
import assert from "node:assert/strict";
import { readFocusOrUnread } from "./focus-read.ts";
import { withTimeout } from "./capture-setup.ts";

test("a reader that never answers is unread with the timeout's reason, and does not throw", async () => {
  let calls = 0;
  const never = () => { calls += 1; return withTimeout(new Promise<string>(() => undefined), 20, "reportFocus") as Promise<string>; };
  const read = await readFocusOrUnread(never, { attempts: 2 });
  assert.equal(read.phrase, null);
  assert.match(read.unread ?? "", /reportFocus timed out after 20ms/);
  assert.equal(calls, 2);
});

test("a reader that rejects with the fault's message gives that message, after exactly `attempts` calls", async () => {
  let calls = 0;
  const read = await readFocusOrUnread(async () => { calls += 1; throw new Error("reportFocus timed out after 6000ms"); }, { attempts: 1 });
  assert.deepEqual(read, { phrase: null, unread: "reportFocus timed out after 6000ms" });
  assert.equal(calls, 1);
});

test("a reader that fails once then answers gives the phrase, and reports the retry", async () => {
  let calls = 0;
  const retries: [number, string][] = [];
  const read = await readFocusOrUnread(async () => { calls += 1; if (calls === 1) throw new Error("slow"); return "Home, link, focused"; },
    { attempts: 2, onRetry: (attempt, reason) => retries.push([attempt, reason]) });
  assert.deepEqual(read, { phrase: "Home, link, focused", unread: null });
  assert.deepEqual(retries, [[1, "slow"]]);
});

test("an empty answer stays an empty phrase: silence is not unread", async () => {
  assert.deepEqual(await readFocusOrUnread(async () => "", { attempts: 1 }), { phrase: "", unread: null });
});
