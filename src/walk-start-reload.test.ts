/** The walk starts from the page as it loaded (A11-762). Scripted seams: no browser, no NVDA. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { preparationFor, reloadBeforeWalk, tabbableAtLoadFrom, walkStartReloadNeeded, type WalkStartReloadSeams } from "./walk-start-reload.ts";

const URL_AT_LOAD = "http://192.168.1.108:18139/home.html";

/** A page whose count is read from `counts` in order; every other seam logs its call. */
function seams(counts: (number | null)[], over: Partial<WalkStartReloadSeams> = {}) {
  const calls: string[] = [];
  const reads = [...counts];
  const s: WalkStartReloadSeams = {
    tabbableCount: async () => reads.shift() ?? null,
    currentPageUrl: async () => URL_AT_LOAD,
    navigate: async (url) => { calls.push(`navigate ${url}`); },
    settle: async () => { calls.push("settle"); },
    prepare: async () => { calls.push("prepare"); },
    calm: async () => { calls.push("calm"); return { error: null }; },
    installFocusListener: async () => { calls.push("focus-listener"); return { installed: true }; },
    installDialogWatch: async () => { calls.push("dialog-watch"); return { installed: true }; },
    refreshBuffer: async () => { calls.push("refresh-buffer"); },
    ...over,
  };
  return { s, calls };
}

test("the decision: equal counts, different counts and an unreadable count", () => {
  assert.equal(walkStartReloadNeeded({ atLoad: 278, atWalk: 278 }), false);
  assert.equal(walkStartReloadNeeded({ atLoad: 278, atWalk: 217 }), true);
  assert.equal(walkStartReloadNeeded({ atLoad: null, atWalk: 217 }), false);
  assert.equal(walkStartReloadNeeded({ atLoad: 278, atWalk: null }), false);
});

test("a changed page is loaded again, calmed, and given its listeners back before the walk", async () => {
  const { s, calls } = seams([217, 278]);
  const record = await reloadBeforeWalk({ count: 278, url: URL_AT_LOAD }, s);
  assert.deepEqual(calls, [`navigate ${URL_AT_LOAD}`, "settle", "prepare", "calm", "focus-listener", "dialog-watch", "refresh-buffer"]);
  assert.deepEqual(record, { atLoad: 278, atWalk: 217, afterReload: 278, reloaded: true, error: null });
});

test("a failed reload leaves the walk as it was and says why", async () => {
  const { s } = seams([217], { navigate: async () => { throw new Error("navigation timed out"); } });
  const record = await reloadBeforeWalk({ count: 278, url: URL_AT_LOAD }, s);
  assert.deepEqual(record, { atLoad: 278, atWalk: 217, afterReload: null, reloaded: false, error: "navigation timed out" });
});

test("a reload that cannot calm the page or restore the listener is an error, not a quiet success", async () => {
  const calm = await reloadBeforeWalk({ count: 278, url: URL_AT_LOAD }, seams([217], { calm: async () => ({ error: "no style" }) }).s);
  assert.match(calm.error ?? "", /could not be calmed: no style/);
  const listener = await reloadBeforeWalk({ count: 278, url: URL_AT_LOAD }, seams([217], { installFocusListener: async () => ({ installed: false, error: "gone" }) }).s);
  assert.match(listener.error ?? "", /listener was not reinstalled: gone/);
});

test("a reload that lands on another URL is recorded", async () => {
  const { s } = seams([217, 12], { currentPageUrl: async () => "http://elsewhere/" });
  const record = await reloadBeforeWalk({ count: 278, url: URL_AT_LOAD }, s);
  assert.equal(record.reloaded, true);
  assert.match(record.error ?? "", /landed on http:\/\/elsewhere\/, not on /);
});

test("a capture whose counts match does not reload", async () => {
  const { s, calls } = seams([278]);
  const record = await reloadBeforeWalk({ count: 278, url: URL_AT_LOAD }, s);
  assert.deepEqual(calls, []);
  assert.deepEqual(record, { atLoad: 278, atWalk: 278, afterReload: null, reloaded: false, error: null });
});

test("no tabbableAtLoad mark, or no URL in it, means no reload and a reason", async () => {
  const none = seams([217]);
  assert.match((await reloadBeforeWalk(null, none.s)).error ?? "", /no tabbableAtLoad/);
  assert.deepEqual(none.calls, []);
  const noUrl = seams([217]);
  assert.match((await reloadBeforeWalk({ count: 278, url: null }, noUrl.s)).error ?? "", /no URL at load/);
  assert.deepEqual(noUrl.calls, []);
});

test("tabbableAtLoad is read from the last mark, and a malformed one reads as nulls", () => {
  const entries = [{ event: "tabbableAtLoad", count: 1, url: "a" }, { event: "x" }, { event: "tabbableAtLoad", count: 2, url: "b" }];
  assert.deepEqual(tabbableAtLoadFrom({ entries }), { count: 2, url: "b" });
  assert.deepEqual(tabbableAtLoadFrom({ entries: [{ event: "tabbableAtLoad", count: "x" }] }), { count: null, url: null });
  assert.equal(tabbableAtLoadFrom({ entries: [] }), null);
});

test("a prepare that throws is recorded and the reloaded page still gets calmed and its listeners back", async () => {
  const { s, calls } = seams([217, 278], { prepare: async () => { throw new Error("network never idled"); } });
  const record = await reloadBeforeWalk({ count: 278, url: URL_AT_LOAD }, s);
  assert.deepEqual(record, { atLoad: 278, atWalk: 217, afterReload: 278, reloaded: true, error: "the reloaded page could not be prepared: network never idled" });
  assert.deepEqual(calls, [`navigate ${URL_AT_LOAD}`, "settle", "calm", "focus-listener", "dialog-watch", "refresh-buffer"]);
});

test("equal counts never prepare", async () => {
  const { s, calls } = seams([278]);
  await reloadBeforeWalk({ count: 278, url: URL_AT_LOAD }, s);
  assert.ok(!calls.includes("prepare"));
});

test("a frozen capture's guard preparation reaches the walk's reload; a plain capture's is a no-op", async () => {
  let prepared = 0;
  await preparationFor({ prepare: async () => { prepared += 1; } })();
  assert.equal(prepared, 1);
  assert.equal(await preparationFor(null)(), undefined);
  assert.equal(prepared, 1);
});
