// A11-667: each capture starts clean and reads a calmed page. Every test runs the code or the very string the
// page receives; none needs the fleet.
import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import vm from "node:vm";
import { clearPageState } from "./browser-profile.ts";
import {
  CALM_PAGE_EXPRESSION, CALM_STYLE_ID, calmingIncomplete, PAGE_STATE_STORES, SCROLL_SETTLE_EXPRESSION,
  newScrollSettleTally, recordScrollSettle,
} from "./clean-capture.ts";
import { openPage, reuseBrowserFor } from "./capture-setup.ts";
import { BROWSERS } from "./browsers.ts";
import { authOptionsFor } from "./auth-flow.ts";

const here = import.meta.dirname;
const source = (file: string) => readFileSync(join(here, file), "utf8");

/** A temporary profile holding every store, plus the files that must survive. */
function profileWithStores(skip: string[] = []) {
  const root = mkdtempSync(join(tmpdir(), "a11-667-profile-"));
  const keep = ["Local State", "Default/Preferences", "Default/Web Data"];
  for (const relative of [...PAGE_STATE_STORES, ...keep]) {
    if (skip.includes(relative)) continue;
    const path = join(root, ...relative.split("/"));
    mkdirSync(join(path, ".."), { recursive: true });
    if (relative.endsWith("Storage") || /IndexedDB|Service Worker|Cache$/.test(relative)) {
      mkdirSync(path, { recursive: true });
      writeFileSync(join(path, "entry"), "x");
    } else writeFileSync(path, "x");
  }
  return { root, keep };
}

test("clearPageState deletes exactly the listed stores and keeps what suppresses the first-run surface", () => {
  const { root, keep } = profileWithStores();
  try {
    const result = clearPageState(root);
    assert.deepEqual(result.cleared, [...PAGE_STATE_STORES]);
    assert.deepEqual(result.missing, []);
    assert.deepEqual(result.failed, []);
    for (const relative of PAGE_STATE_STORES) assert.equal(existsSync(join(root, ...relative.split("/"))), false, relative);
    for (const relative of keep) assert.equal(existsSync(join(root, ...relative.split("/"))), true, `${relative} must survive`);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("the list names the history that `visited` is drawn from", () => {
  for (const name of ["Default/History", "Default/History-journal", "Default/Visited Links"]) {
    assert.ok(PAGE_STATE_STORES.includes(name), name);
  }
  for (const never of ["Local State", "Default/Preferences", "Preferences"]) {
    assert.ok(!PAGE_STATE_STORES.includes(never), `${never} suppresses the first-run surface`);
  }
});

test("clearPageState reports a store that is not there as missing", () => {
  const { root } = profileWithStores(["Default/History", "Default/Local Storage"]);
  try {
    const result = clearPageState(root);
    assert.deepEqual(result.missing, ["Default/History", "Default/Local Storage"]);
    assert.equal(result.cleared.length, PAGE_STATE_STORES.length - 2);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("clearPageState reports an unremovable store as failed, does not throw, and clears the rest", { skip: process.platform === "win32" || process.getuid?.() === 0 }, () => {
  const { root } = profileWithStores();
  const locked = join(root, "Default", "Local Storage");
  chmodSync(locked, 0o500); // a directory that cannot have its entries unlinked
  try {
    const result = clearPageState(root);
    assert.deepEqual(result.failed, ["Default/Local Storage"]);
    assert.ok(result.cleared.includes("Default/History"));
  } finally {
    chmodSync(locked, 0o700);
    rmSync(root, { recursive: true, force: true });
  }
});

test("a capture clears the stores and launches fresh by default, and skips both when reuse is requested", () => {
  assert.equal(reuseBrowserFor({}), false, "reuse is off unless a request or A11Y_REUSE_BROWSER=1 asks");
  assert.equal(reuseBrowserFor({ reuseBrowser: true }), true);
  assert.equal(reuseBrowserFor({ reuseBrowser: false }), false);
  const setup = source("capture-setup.ts");
  const open = setup.slice(setup.indexOf("export async function openPage("));
  const body = open.slice(0, open.indexOf("\n}\n"));
  const fresh = body.indexOf("if (!reuse) {");
  const clear = body.indexOf("await startClean(diag, app)");
  const launch = body.indexOf("return launchWatchedBrowser(url, diag, app);", fresh);
  const skipped = body.indexOf('{ skipped: "reuse requested" }');
  assert.ok(fresh >= 0 && clear > fresh && launch > clear, "clear before the fresh launch, on the not-reused path");
  assert.ok(setup.indexOf("discardReusable(diag, \"browserDiscarded\", { why: \"clean capture\" })") < setup.indexOf("clearPageState(profileDir)"), "any reused window is closed before the stores go");
  assert.ok(skipped > launch, "the reused path marks the clearing as skipped");
});

test("an authenticated capture still never reuses the browser", () => {
  const auth = { login: [{ goto: "http://pages/login" }] };
  assert.throws(() => authOptionsFor({ parsed: { url: "http://pages/case/good", auth }, env: {} }), () => true,
    "no credentials in env: the plan is refused before it can reuse anything");
  assert.match(source("auth-flow.ts"), /return \{ auth, reuseBrowser: false \};/);
});

// The page-side expressions, run in a sandbox with a fake DOM.
function fakeDocument({ animations = [] as { pause: () => void }[] } = {}) {
  const elements = new Map<string, { id: string; textContent: string }>();
  const appended: string[] = [];
  const document = {
    getElementById: (id: string) => elements.get(id) ?? null,
    createElement: () => ({ id: "", textContent: "" }),
    head: { appendChild: (el: { id: string; textContent: string }) => { elements.set(el.id, el); appended.push(el.id); } },
    documentElement: { appendChild: () => { throw new Error("head is present"); } },
    getAnimations: () => animations,
    activeElement: null as unknown,
  };
  return { document, appended, elements };
}

test("CALM_PAGE_EXPRESSION parses, adds one style element however often it runs, and pauses every animation", () => {
  let paused = 0;
  const { document, appended, elements } = fakeDocument({ animations: [{ pause: () => { paused += 1; } }, { pause: () => { paused += 1; } }] });
  assert.doesNotThrow(() => new vm.Script(CALM_PAGE_EXPRESSION));
  const first = vm.runInNewContext(CALM_PAGE_EXPRESSION, { document });
  const second = vm.runInNewContext(CALM_PAGE_EXPRESSION, { document });
  assert.deepEqual(appended, [CALM_STYLE_ID], "one style element across two runs");
  assert.equal(paused, 4, "each run pauses the two animations getAnimations returns");
  assert.equal(first.animationsPaused, 2);
  assert.equal(second.styleApplied, true);
  const css = elements.get(CALM_STYLE_ID)!.textContent;
  for (const rule of ["animation-play-state: paused", "transition: none", "scroll-behavior: auto"]) assert.match(css, new RegExp(rule));
});

test("CALM_PAGE_EXPRESSION REPORTS a page whose getAnimations throws, and calmingIncomplete refuses it", () => {
  const { document } = fakeDocument();
  document.getAnimations = () => { throw new Error("no animations API"); };
  const read = vm.runInNewContext(CALM_PAGE_EXPRESSION, { document });
  assert.equal(read.animationsPaused, 0);
  assert.equal(read.error, "no animations API");
  assert.match(calmingIncomplete(read)!, /could not be listed: no animations API/);
});

test("CALM_PAGE_EXPRESSION counts an animation that would not pause, and calmingIncomplete refuses it", () => {
  const stubborn = { pause: () => { throw new Error("locked"); } };
  const { document } = fakeDocument({ animations: [{ pause: () => undefined }, stubborn] });
  const read = vm.runInNewContext(CALM_PAGE_EXPRESSION, { document });
  assert.equal(read.animationsPaused, 1);
  assert.equal(read.animationsFailed, 1);
  assert.match(calmingIncomplete(read)!, /1 animation\(s\) would not pause/);
});

test("calmingIncomplete: complete only when the style is in and every animation paused; a failed CDP read is incomplete", () => {
  assert.equal(calmingIncomplete({ animationsPaused: 3, animationsFailed: 0, error: null, styleApplied: true }), null);
  assert.match(calmingIncomplete({ animationsPaused: null, error: "socket closed", styleApplied: null })!, /style could not be applied/);
  assert.match(calmingIncomplete({ animationsPaused: null, styleApplied: true })!, /did not answer/);
});

test("an incomplete calming refuses the capture before anything is read", () => {
  const core = source("capture-core.ts");
  const calm = core.indexOf("calmingIncomplete(calmed)");
  assert.ok(calm > core.indexOf("calmPage()"), "the read is judged");
  assert.match(core.slice(calm, calm + 200), /throw captureFault\(FAULT\.PAGE_NOT_CALMED/);
  assert.ok(calm < core.indexOf("viewportMeasure()"), "refused before the viewport or any probe reads the page");
});

/** Run SCROLL_SETTLE_EXPRESSION against a fake clock and frame loop; `scrollAt(ms)` is the scroll position then. */
function runSettle(scrollAt: (ms: number) => number, { frames = true } = {}) {
  let now = 0;
  const timers: { at: number; fn: () => void }[] = [];
  const queue: (() => void)[] = [];
  const sandbox = {
    performance: { now: () => now },
    window: { get scrollX() { return 0; }, get scrollY() { return scrollAt(now); } },
    document: { activeElement: null },
    requestAnimationFrame: (fn: () => void) => { if (frames) queue.push(fn); },
    setTimeout: (fn: () => void, ms: number) => { timers.push({ at: now + ms, fn }); },
  };
  let result: { settledMs: number; timedOut: boolean } | undefined;
  (vm.runInNewContext(SCROLL_SETTLE_EXPRESSION, sandbox) as Promise<typeof result>).then((r) => { result = r; });
  return {
    async advance(totalMs: number, step = 16) {
      for (let t = 0; t < totalMs; t += step) {
        now += step;
        for (const timer of timers.filter((x) => x.at <= now)) { timers.splice(timers.indexOf(timer), 1); timer.fn(); }
        const frame = queue.splice(0);
        frame.forEach((fn) => fn());
        await Promise.resolve();
      }
      await Promise.resolve();
      return result;
    },
  };
}

test("SCROLL_SETTLE_EXPRESSION resolves after 100 ms of stable positions", async () => {
  const run = runSettle(() => 400);
  const result = await run.advance(300);
  assert.equal(result?.timedOut, false);
  assert.ok(result!.settledMs >= 100 && result!.settledMs < 150, `settled at ${result!.settledMs}`);
});

test("SCROLL_SETTLE_EXPRESSION waits out a scroll that moves, then settles 100 ms after it stops", async () => {
  const run = runSettle((ms) => Math.min(ms, 400));
  const result = await run.advance(900);
  assert.equal(result?.timedOut, false);
  assert.ok(result!.settledMs >= 500, `moved until 400 ms, so not before 500 ms; got ${result!.settledMs}`);
});

test("SCROLL_SETTLE_EXPRESSION resolves at 1 s with timedOut when positions keep changing", async () => {
  const run = runSettle((ms) => ms);
  const result = await run.advance(1_200);
  assert.equal(result?.timedOut, true);
  assert.ok(result!.settledMs >= 1_000 && result!.settledMs <= 1_100, `settled at ${result!.settledMs}`);
});

test("SCROLL_SETTLE_EXPRESSION still resolves when no animation frame ever fires", async () => {
  const run = runSettle(() => 0, { frames: false });
  const result = await run.advance(1_200);
  assert.equal(result?.timedOut, true);
});

test("the scroll tally counts waits, timeouts and the longest wait", () => {
  const tally = newScrollSettleTally();
  recordScrollSettle(tally, { settledMs: 110, timedOut: false });
  recordScrollSettle(tally, { settledMs: 1_000, timedOut: true });
  recordScrollSettle(tally, null);
  assert.deepEqual(tally, { waits: 3, timedOut: 2, maxMs: 1_000 });
});

test("the Tab walk waits for scrolling to settle between the Tab press and reading the focused control", () => {
  const probes = source("capture-probes.ts");
  const start = probes.indexOf("async function pressTabAndObserve(");
  const body = probes.slice(start, probes.indexOf("\n}\n", start));
  const press = body.indexOf('nvda.press("Tab")');
  const settle = body.indexOf("waitForScrollToSettle()");
  const read = body.indexOf("reportFocusedControl()");
  assert.ok(press >= 0 && press < settle && settle < read, "Tab, then settle, then NVDA's read");
});

test("the page is calmed once it settles and again right before the Tab walk", () => {
  const core = source("capture-core.ts");
  assert.ok(core.indexOf("await waitForPageToSettle(diag)") < core.indexOf("calmPage()"), "calm after the page settles");
  const probes = source("capture-probes.ts");
  const start = probes.indexOf("async function probeFocusOrder(");
  const body = probes.slice(start, probes.indexOf("\n}\n", start));
  assert.ok(body.indexOf("calmPage()") >= 0 && body.indexOf("calmPage()") < body.indexOf("walkOrFault()"),
    "calm before the walk");
  assert.match(body, /scrollSettle,\n/, "the focusOrder mark carries the scroll-settle tally");
});

test("the new module ships with the worker", () => {
  assert.match(source("worker-files.ts"), /"clean-capture\.ts"/);
  assert.match(source("worker-files.ts"), /"profile-release\.ts"/);
});

test("openPage's fresh path launches only after the clean start, so a refusal stops the launch", () => {
  const setup = source("capture-setup.ts");
  const open = setup.slice(setup.indexOf("export async function openPage("));
  const body = open.slice(0, open.indexOf("\n}\n"));
  const clean = body.indexOf("await startClean(diag, app);");
  assert.ok(clean >= 0 && clean < body.indexOf("return launchWatchedBrowser(url, diag, app);"), "startClean is awaited before the launch");
  // A11-1046: the end is skipped only for a profile whose browser was seen to exit, and is otherwise the real one.
  assert.match(setup, /endProfile: \(\) => endProfileForCleanStart\(app\),\n\s+clear: \(\) => clearPageState\(profileDir\)/,
    "the real end and the real clear are what startClean runs");
  assert.match(setup, /if \(releasedProfile !== browserProfileDir\(app\)\) return releaseProfile\(profileSeams\(app\)\);/);
  assert.match(setup, /startCleanCapture\(\{[\s\S]*?refuse: \(failed, holders\) => captureFault\(FAULT\.BROWSER_STATE_NOT_CLEARED/);
});

test("openPage itself refuses a capture whose store cannot be deleted, and launches nothing", { skip: process.platform === "win32" || process.getuid?.() === 0, timeout: 20_000 }, async () => {
  const { root } = profileWithStores();
  const locked = join(root, "Default", "Local Storage");
  chmodSync(locked, 0o500);
  const saved = process.env.A11Y_EDGE_PROFILE;
  process.env.A11Y_EDGE_PROFILE = root;
  const marks: string[] = [];
  try {
    await assert.rejects(
      () => openPage("http://pages/case/good", { mark: (event: string) => { marks.push(event); } } as never, { reuse: false, app: BROWSERS.edge }),
      (error: Error & { code?: string }) => error.code === "browser-state-not-cleared");
    assert.ok(marks.includes("browserStateCleared"), "the refusal still says which store");
    assert.ok(!marks.includes("browserLaunched"), "nothing was launched");
  } finally {
    if (saved === undefined) delete process.env.A11Y_EDGE_PROFILE; else process.env.A11Y_EDGE_PROFILE = saved;
    chmodSync(locked, 0o700);
    rmSync(root, { recursive: true, force: true });
  }
});

test("openPage's real clean start ends the profile first, then refuses naming why the holder is unknown, and launches nothing", { skip: process.platform === "win32" || process.getuid?.() === 0, timeout: 60_000 }, async () => {
  const { root } = profileWithStores();
  const locked = join(root, "Default", "Local Storage");
  chmodSync(locked, 0o500);
  const saved = process.env.A11Y_EDGE_PROFILE;
  process.env.A11Y_EDGE_PROFILE = root;
  const marks: { event: string; detail?: Record<string, unknown> }[] = [];
  try {
    await assert.rejects(
      () => openPage("http://pages/case/good", { mark: (event: string, detail?: Record<string, unknown>) => { marks.push({ event, detail }); } } as never, { reuse: false, app: BROWSERS.edge }),
      (error: Error & { code?: string }) => error.code === "browser-state-not-cleared"
        && /Default\/Local Storage/.test(error.message) && /the holder could not be read/.test(error.message));
    const events = marks.map((m) => m.event);
    assert.deepEqual(events.filter((e) => e === "profileProcessesEnded").length, 2, "ended once, and again before the one retry");
    assert.ok(events.indexOf("profileProcessesEnded") < events.indexOf("browserStateCleared"), "ended before the stores are judged");
    const ended = marks[events.indexOf("profileProcessesEnded")]!.detail as { listError?: string };
    assert.ok(ended.listError, "no PowerShell here, so the awaited image-wide fallback ran and said why");
    const cleared = marks.find((m) => m.event === "browserStateCleared")!.detail as { attempts: number; holders: { ok: boolean } };
    assert.equal(cleared.attempts, 2);
    assert.equal(cleared.holders.ok, false);
    assert.ok(!events.includes("browserLaunched"), "nothing was launched");
  } finally {
    if (saved === undefined) delete process.env.A11Y_EDGE_PROFILE; else process.env.A11Y_EDGE_PROFILE = saved;
    chmodSync(locked, 0o700);
    rmSync(root, { recursive: true, force: true });
  }
});
