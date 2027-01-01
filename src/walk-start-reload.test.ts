/** The walk starts from the page as it loaded (A11-762). Scripted seams: no browser, no NVDA. */
import { test } from "@rstest/core";
import assert from "node:assert/strict";
import { captureFault, FAULT } from "./capture-faults.ts";
import { emptyPageLeftBy, preparationFor, reloadBeforeWalk, reloadUnlessAsLoaded, tabbableAtLoadFrom, walkStartReloadNeeded, type WalkStartReloadSeams } from "./walk-start-reload.ts";

const URL_AT_LOAD = "http://192.168.1.108:18139/home.html";

/** A page whose count is read from `counts` in order; every other seam logs its call. */
function seams(counts: (number | null)[], over: Partial<WalkStartReloadSeams> = {}) {
  const calls: string[] = [];
  const reads = [...counts];
  let last: number | null = null;
  let clock = 0;
  const s: WalkStartReloadSeams = {
    tabbableCount: async () => { if (reads.length) last = reads.shift()!; return last; },
    currentPageUrl: async () => URL_AT_LOAD,
    navigate: async (url) => { calls.push(`navigate ${url}`); },
    settle: async () => { calls.push("settle"); },
    prepare: async () => { calls.push("prepare"); },
    calm: async () => { calls.push("calm"); return { error: null }; },
    installFocusListener: async () => { calls.push("focus-listener"); return { installed: true }; },
    installDialogWatch: async () => { calls.push("dialog-watch"); return { installed: true }; },
    installPageWatch: async () => { calls.push("page-watch"); },
    refreshBuffer: async () => { calls.push("refresh-buffer"); },
    sleep: async (ms) => { clock += ms; },
    now: () => clock,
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
  assert.deepEqual(calls, [`navigate ${URL_AT_LOAD}`, "settle", "prepare", "calm", "focus-listener", "dialog-watch", "refresh-buffer", "page-watch"]);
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

test("a reloaded page that is still filling is read once it stands still (A11-943)", async () => {
  const { s } = seams([217, 0, 0, 290, 290]);
  const record = await reloadBeforeWalk({ count: 311, url: URL_AT_LOAD }, s);
  assert.deepEqual(record, { atLoad: 311, atWalk: 217, afterReload: 290, reloaded: true, error: null });
});

test("a reloaded page that stays empty is not a success: the error says so at the limit (A11-943)", async () => {
  const { s } = seams([0]);
  const record = await reloadBeforeWalk({ count: 311, url: URL_AT_LOAD }, s);
  assert.equal(record.error, "the reloaded page held 0 tab stops after 10 s, where the load held 311");
  assert.equal(record.stayedEmpty, true);
  assert.equal(record.afterReload, 0);
  assert.equal(s.now(), 10_000);
});

test("a count that never stands still, or cannot be read, is an error but not an empty page (A11-943)", async () => {
  let n = 0;
  const moving = await reloadBeforeWalk({ count: 311, url: URL_AT_LOAD }, seams([], { tabbableCount: async () => ++n }).s);
  assert.match(moving.error ?? "", /did not stand still \(last \d+\) within 10 s, where the load held 311/);
  assert.equal(moving.stayedEmpty, undefined);
  const unread = await reloadBeforeWalk({ count: 311, url: URL_AT_LOAD }, seams([217, null]).s);
  assert.match(unread.error ?? "", /could not be counted within 10 s/);
});

test("a load that held no tab stop waits for none (A11-943)", async () => {
  const { s } = seams([3, 0]);
  const record = await reloadBeforeWalk({ count: 0, url: URL_AT_LOAD }, s);
  assert.equal(record.error, null);
  assert.equal(s.now(), 0);
});

test("a key that replaced the document: it is made ready again once, with no second key (A11-943)", async () => {
  let pressed = 0;
  const { s, calls } = seams([217, 278], { refreshBuffer: async () => { pressed += 1; calls.push("refresh-buffer"); return { documentReplaced: true }; } });
  await reloadBeforeWalk({ count: 278, url: URL_AT_LOAD }, s);
  const ready = ["settle", "prepare", "calm", "focus-listener", "dialog-watch"];
  assert.deepEqual(calls, [`navigate ${URL_AT_LOAD}`, ...ready, "refresh-buffer", ...ready, "page-watch"]);
  assert.equal(pressed, 1);
});

test("an empty page is remembered until a later reload fills it (A11-943)", () => {
  const empty = { event: "walkStartReload", reloaded: true, stayedEmpty: true, error: "empty" };
  assert.equal(emptyPageLeftBy({ entries: [] }), null);
  assert.equal(emptyPageLeftBy({ entries: [empty] }), "empty");
  assert.equal(emptyPageLeftBy({ entries: [empty, { event: "pressStartReload", reloaded: false, error: null }] }), "empty");
  assert.equal(emptyPageLeftBy({ entries: [empty, { event: "pressStartReload", reloaded: true, error: null }] }), null);
  assert.equal(emptyPageLeftBy({ entries: [{ event: "keyboardReturn", reload: empty }] }), "empty");
});

test("a reloaded page that cannot be calmed still gets its dialog watch back (A11-1013)", async () => {
  const { s, calls } = seams([217], { calm: async () => ({ error: "busy" }) });
  const record = await reloadBeforeWalk({ count: 278, url: URL_AT_LOAD }, s);
  assert.equal(record.reloaded, false);
  assert.match(record.error!, /could not be calmed: busy/);
  assert.ok(calls.includes("dialog-watch"), calls.join());
});

test("a reveal reload that left the page empty is why the page is not read as the page (A11-1013)", () => {
  const entries = [{ event: "revealStartReload", reloaded: true, stayedEmpty: true, error: "0 tab stops" }];
  assert.equal(emptyPageLeftBy({ entries } as never), "0 tab stops");
});

test("a reload that never drew is an empty page until a later reload fills it; another failure is not (A11-1073)", async () => {
  const atLoad = { count: 278, url: URL_AT_LOAD };
  const neverDrew = seams([217], { navigate: async () => { throw captureFault(FAULT.PAGE_NEVER_DREW, "the page never drew"); } });
  const record = await reloadBeforeWalk(atLoad, neverDrew.s);
  assert.deepEqual([record.reloaded, record.stayedEmpty, record.error], [true, true, "the page never drew"]);
  const marks = [{ event: "walkStartReload", ...record }];
  assert.equal(emptyPageLeftBy({ entries: marks }), "the page never drew");
  const good = await reloadBeforeWalk(atLoad, seams([217, 278]).s);
  assert.equal(emptyPageLeftBy({ entries: [...marks, { event: "pressStartReload", ...good }] }), null);
  const other = await reloadBeforeWalk(atLoad, seams([217], { navigate: async () => { throw new Error("navigation timed out"); } }).s);
  assert.deepEqual([other.reloaded, other.stayedEmpty], [false, undefined]);
});

test("a reload whose page never answered is an empty page too (A11-1120)", async () => {
  const silent = seams([217], { navigate: async () => { throw captureFault(FAULT.PAGE_NEVER_ANSWERED, "the page never answered"); } });
  const record = await reloadBeforeWalk({ count: 278, url: URL_AT_LOAD }, silent.s);
  assert.deepEqual([record.reloaded, record.stayedEmpty, record.error], [true, true, "the page never answered"]);
  assert.equal(emptyPageLeftBy({ entries: [{ event: "walkStartReload", ...record }] }), "the page never answered");
});

test("a reload whose server never replied replaced no document, so the walk goes on (A11-1120)", async () => {
  const noReply = Object.assign(captureFault(FAULT.PAGE_NEVER_ANSWERED, "the server had not answered"), { documentKept: true });
  const stalled = seams([217], { navigate: async () => { throw noReply; } });
  const record = await reloadBeforeWalk({ count: 278, url: URL_AT_LOAD }, stalled.s);
  assert.deepEqual([record.reloaded, record.stayedEmpty, record.error], [false, undefined, "the server had not answered"]);
});

test("a load that failed, or landed elsewhere, is not watched: a later step may not be spared its load (A11-1046)", async () => {
  const cases: Partial<WalkStartReloadSeams>[] = [
    { calm: async () => ({ error: "no style" }) },
    { prepare: async () => { throw new Error("no idle"); } },
    { currentPageUrl: async () => "http://elsewhere/" },
  ];
  for (const over of cases) {
    const { s, calls } = seams([217, 278], over);
    assert.notEqual((await reloadBeforeWalk({ count: 278, url: URL_AT_LOAD }, s)).error, null);
    assert.equal(calls.includes("page-watch"), false, calls.join());
  }
});

// --- A11-1046: the one decision whether a probe's load is made -----------------------------------------------------------

const AT_LOAD = { count: 278, url: URL_AT_LOAD };
const decide = async (ask: () => Promise<unknown>, over: { heldBecause?: string; owed?: boolean; counts?: number[] } = {}) => {
  const { s, calls } = seams(over.counts ?? [278]);
  const { reload, said } = await reloadUnlessAsLoaded(AT_LOAD, s, { ask, ...over });
  assert.equal(calls.includes(`navigate ${URL_AT_LOAD}`), reload.reloaded);
  return { reloaded: reload.reloaded, ...said };
};

test("only a watch that answers 'nothing changed' leaves the load out", async () => {
  assert.deepEqual(await decide(async () => ({ asLoaded: true, changed: [] })), { reloaded: false, changed: [], skipped: "pageAsLoaded" });
});

for (const [answer, ask, changed] of [
  ["the page changed", async () => ({ asLoaded: false, changed: ["dom"] }), ["dom"]],
  ["no watch was installed", async () => ({ asLoaded: false, changed: ["no-watch"] }), ["no-watch"]],
  ["the question failed", async () => { throw new Error("Inspected target navigated or closed"); }, ["watch-failed"]],
  ["there is no answer", async () => undefined, ["unreadable"]],
] as const) {
  test(`${answer}: the page is loaded, and the mark says why`, async () => {
    assert.deepEqual(await decide(ask), { reloaded: true, changed: [...changed] });
  });
}

test("a reason to load without asking is obeyed, and a load nobody owes follows the count alone", async () => {
  const never = async () => assert.fail("the watch was asked");
  assert.deepEqual(await decide(never, { heldBecause: "asked" }), { reloaded: true, changed: ["asked"] });
  assert.deepEqual(await decide(never, { owed: false }), { reloaded: false });
  assert.deepEqual(await decide(never, { owed: false, counts: [217, 278] }), { reloaded: true, changed: ["tab-count"] });
});

// A11-1151: nothing after a load that lost the browser can be read, so the capture is taken again instead of going on.
test("a load that lost the browser comes through; a load that timed out is still text in the record", async () => {
  const lost = captureFault(FAULT.BROWSER_LOST, "CDP: the browser closed the connection");
  await assert.rejects(reloadBeforeWalk({ count: 278, url: URL_AT_LOAD }, seams([217], { navigate: async () => { throw lost; } }).s), (error) => error === lost);
  const timedOut = await reloadBeforeWalk({ count: 278, url: URL_AT_LOAD },
    seams([217], { navigate: async () => { throw captureFault(FAULT.PAGE_NEVER_ANSWERED, "no Page.loadEventFired within 30000ms"); } }).s);
  assert.match(timedOut.error ?? "", /no Page\.loadEventFired/);
});
