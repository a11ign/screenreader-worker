// Frozen-page mode, the half that needs no browser (A11-697): the request field, the launch switch, the block
// decision, the record, the prelude run twice in `node:vm`, the preparation loops, and that a request without the
// field gets the launch arguments it always got.
import { test } from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";

import { BROWSERS, browserArgs } from "./browsers.ts";
import {
  BLOCKED_LIST_CAP, DEFAULT_FROZEN_CLOCK, SCROLL_MAX_STEPS,
  blockedRequestOf, dialogAnswerFor, fetchDecision, PREPARE_PHASES, runPreparation, framesOfPause, unresponsiveMessage, frozenHostOf, frozenPageOptionsFor, preludeSource, RANDOM_SEEDED_EXPRESSION, resolverRuleSwitch,
  scrollPass, summarizeBlocked, pageTools, watchResponsiveness, NoReplyError, FRAME_METHOD, validateFrozenPage, waitForNetworkIdle, type PreparationSeams,
} from "./frozen-page.ts";

// ---- the request field ----

test("frozenPage absent is not frozen; {} is frozen at the default clock; a good clock is kept", () => {
  assert.equal(validateFrozenPage(undefined), undefined);
  assert.equal(validateFrozenPage(null), undefined, "an option serialised as null is unset");
  assert.deepEqual(validateFrozenPage({}), { clock: DEFAULT_FROZEN_CLOCK });
  assert.deepEqual(validateFrozenPage({ clock: "2026-01-02T03:04:05Z" }), { clock: "2026-01-02T03:04:05.000Z" });
});

test("a malformed frozenPage is refused, naming the field", () => {
  for (const bad of ["yes", 3, [], { clock: "yesterday" }, { clock: 5 }]) {
    assert.throws(() => validateFrozenPage(bad), /frozenPage/, JSON.stringify(bad));
  }
});

test("frozenPage with auth is refused; frozenPage forces reuseBrowser false; no frozenPage adds nothing", () => {
  assert.throws(() => frozenPageOptionsFor({ frozenPage: {}, auth: { flow: [] } }), /frozenPage cannot be combined with auth/);
  assert.deepEqual(frozenPageOptionsFor({ frozenPage: {} }), { frozenPage: { clock: DEFAULT_FROZEN_CLOCK }, reuseBrowser: false });
  assert.deepEqual(frozenPageOptionsFor({}), {});
  assert.deepEqual(frozenPageOptionsFor({ auth: {} }), {}, "auth alone is not this module's business");
});

// ---- the launch switch and the block decision ----

test("the launch switch maps every host name away and excludes the frozen host, for a name and for an IP literal", () => {
  assert.equal(resolverRuleSwitch(frozenHostOf("http://frozen.lab:8080/p")), "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE frozen.lab");
  assert.equal(resolverRuleSwitch(frozenHostOf("http://192.168.1.108:5050/p")), "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 192.168.1.108");
});

test("the Fetch decision: the frozen host on any port continues, data/blob continue, every other host is blocked", () => {
  const host = "192.168.1.108";
  assert.equal(fetchDecision("http://192.168.1.108:5050/a.css", host), "continue");
  assert.equal(fetchDecision("http://192.168.1.108/a.css", host), "continue");
  assert.equal(fetchDecision("data:image/png;base64,AAAA", host), "continue");
  assert.equal(fetchDecision("blob:http://192.168.1.108:5050/1-2", host), "continue");
  assert.equal(fetchDecision("https://cdn.example.com/lib.js", host), "block");
  assert.equal(fetchDecision("http://10.0.0.1/pixel", host), "block");
  assert.equal(fetchDecision("http://192.168.1.109/x", host), "block");
  assert.equal(fetchDecision("https://192.168.1.108.evil.test/x", host), "block");
  assert.equal(fetchDecision("not a url", host), "block");
});

test("a request without frozenPage gets the launch arguments it always got", () => {
  const edge = BROWSERS.edge;
  const plain = browserArgs(edge, "http://pages/case/good");
  assert.ok(!plain.some((a) => a.startsWith("--host-resolver-rules")));
  assert.equal(plain.at(-1), "--app=http://pages/case/good");
  const frozen = browserArgs(edge, "about:blank", [resolverRuleSwitch("pages")]);
  assert.deepEqual(frozen.filter((a) => !a.startsWith("--user-data-dir") && !a.startsWith("--app=") && !a.startsWith("--host-resolver-rules")),
    plain.filter((a) => !a.startsWith("--user-data-dir") && !a.startsWith("--app=")), "the one extra switch is the only difference");
  assert.equal(frozen.at(-1), "--app=about:blank");
});

// ---- the record ----

test("a blocked request is recorded without its query string or fragment", () => {
  assert.deepEqual(blockedRequestOf("https://t.example.com/pixel.gif?token=abc#frag", "Image"),
    { origin: "https://t.example.com", path: "/pixel.gif", type: "Image" });
});

test("the blocked list is capped at 100 distinct requests with the whole count beside it", () => {
  const all = Array.from({ length: 130 }, (_, i) => blockedRequestOf(`https://h${i}.example.com/x`, "Script"));
  const summary = summarizeBlocked([...all, ...all.slice(0, 5)]);
  assert.equal(summary.count, 135);
  assert.equal(summary.requests.length, BLOCKED_LIST_CAP);
  assert.equal(summarizeBlocked([all[0], all[0]]).requests.length, 1, "the same request twice is listed once");
});

// ---- the prelude ----

type Handler = () => void;
function runPrelude(clock: string) {
  let loadHandler: Handler = () => undefined;
  let perfNow = 5;
  const context: Record<string, unknown> = {
    performance: { now: () => perfNow },
    addEventListener: (_: string, handler: Handler) => { loadHandler = handler; },
    crypto: {},
  };
  context.globalThis = context;
  vm.createContext(context);
  vm.runInContext(preludeSource(clock), context);
  const evaluate = (source: string) => vm.runInContext(source, context);
  return { evaluate, load: () => loadHandler(), advance: (ms: number) => { perfNow += ms; } };
}

test("run twice, the prelude gives the same Date, Math.random, getRandomValues and randomUUID sequences", () => {
  const read = () => {
    const page = runPrelude(DEFAULT_FROZEN_CLOCK);
    return page.evaluate(`JSON.stringify({
      now: Date.now(), iso: new Date().toISOString(), made: new Date(2020, 0, 1).getFullYear(),
      random: [Math.random(), Math.random(), Math.random()],
      bytes: Array.from(crypto.getRandomValues(new Uint8Array(6))),
      uuid: [crypto.randomUUID(), crypto.randomUUID()],
    })`);
  };
  const first = read();
  assert.equal(first, read());
  const parsed = JSON.parse(first as string);
  assert.equal(parsed.now, Date.parse(DEFAULT_FROZEN_CLOCK));
  assert.equal(parsed.made, 2020, "Date with arguments is untouched");
  assert.match(parsed.uuid[0], /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  assert.notEqual(parsed.uuid[0], parsed.uuid[1]);
  assert.ok(parsed.random.every((r: number) => r >= 0 && r < 1));
});

test("Date holds still until load, then advances with real time", () => {
  const page = runPrelude(DEFAULT_FROZEN_CLOCK);
  const start = Date.parse(DEFAULT_FROZEN_CLOCK);
  page.advance(500);
  assert.equal(page.evaluate("Date.now()"), start, "before load a script reads one value however long it takes");
  page.load();
  page.advance(250);
  assert.equal(page.evaluate("Date.now()"), start + 250);
  assert.equal(page.evaluate("new Date().getTime()"), start + 250);
});

test("a page that spins on the clock before load is not hung: a value read 1000 times moves on", () => {
  const page = runPrelude(DEFAULT_FROZEN_CLOCK);
  const moved = page.evaluate(`(() => { const s = Date.now(); let n = 0; while (Date.now() === s) n++; return n; })()`);
  assert.ok((moved as number) <= 1001);
});

// ---- the preparation ----

function fakeSeams(over: Partial<PreparationSeams> & { inFlightAt?: (t: number) => number } = {}) {
  let t = 0;
  const seams: PreparationSeams = {
    inFlight: () => over.inFlightAt?.(t) ?? 0,
    now: () => t,
    sleep: async (ms) => { t += ms; },
    scrollStep: async () => ({ y: 0, height: 1000, viewport: 800, atBottom: true }),
    scrollToTop: async () => undefined,
    ...over,
  };
  return { seams, time: () => t };
}

test("network idle needs a quiet period, and gives up at its cap, saying so", async () => {
  const quiet = fakeSeams();
  assert.deepEqual(await waitForNetworkIdle(quiet.seams, 500, 10_000), { waitedMs: 500, timedOut: false });
  const busy = fakeSeams({ inFlightAt: () => 1 });
  const result = await waitForNetworkIdle(busy.seams, 500, 10_000);
  assert.equal(result.timedOut, true);
  assert.ok(result.waitedMs >= 10_000);
  const late = fakeSeams({ inFlightAt: (t) => (t < 2_000 ? 1 : 0) });
  const settled = await waitForNetworkIdle(late.seams, 500, 10_000);
  assert.equal(settled.timedOut, false);
  assert.ok(settled.waitedMs >= 2_500);
});

test("the scroll pass stops at the bottom once the page stops growing, then returns to the top", async () => {
  let step = 0;
  let top = false;
  const heights = [3000, 3000, 3400, 3400, 3400];
  const { seams } = fakeSeams({
    scrollStep: async () => { const height = heights[Math.min(step, heights.length - 1)]; step += 1; return { y: step * 700, height, viewport: 800, atBottom: step >= 3 }; },
    scrollToTop: async () => { top = true; },
  });
  const result = await scrollPass(seams);
  assert.equal(result.reachedBottom, true);
  assert.equal(result.steps, 4, "the bottom was reached at step 3, but the page grew; it stops when a step shows no growth");
  assert.equal(top, true);
});

test("the scroll pass is capped by steps, and says it did not reach the bottom", async () => {
  const { seams } = fakeSeams({ scrollStep: async () => ({ y: 1, height: Math.random(), viewport: 800, atBottom: false }) });
  const result = await scrollPass(seams);
  assert.equal(result.steps, SCROLL_MAX_STEPS);
  assert.equal(result.reachedBottom, false);
});

test("A11-701: the prelude runs requestAnimationFrame on setTimeout, so it follows the page's virtual time", () => {
  const timers: { ms: number; callback: () => void }[] = [];
  const context: Record<string, unknown> = {
    performance: { now: () => 5 },
    setTimeout: (callback: () => void, ms: number) => { timers.push({ ms, callback }); return timers.length; },
    clearTimeout: () => undefined,
    requestAnimationFrame: () => { throw new Error("the native requestAnimationFrame must not be reached"); },
    cancelAnimationFrame: () => undefined,
  };
  context.globalThis = context;
  vm.runInNewContext(preludeSource(DEFAULT_FROZEN_CLOCK), context);
  let seen: number | null = null;
  (context.requestAnimationFrame as (cb: (t: number) => void) => number)((t) => { seen = t; });
  assert.equal(timers.length, 1);
  assert.equal(timers[0]!.ms, 16);
  assert.equal(seen, null, "no frame runs until the page's timers do");
  timers[0]!.callback();
  assert.equal(seen, 5);
});

test("A11-701: randomSeeded is true for a script's Math.random and false for a native one", () => {
  const script = { random: () => 0.5, getRandomValues: () => 0 };
  assert.equal(vm.runInNewContext(RANDOM_SEEDED_EXPRESSION, { Math: { random: script.random }, crypto: { getRandomValues: script.getRandomValues }, Function }), true);
  assert.equal(vm.runInNewContext(RANDOM_SEEDED_EXPRESSION, { Math, crypto: { getRandomValues: crypto.getRandomValues.bind(crypto) }, Function }), false);
});

// ---- A11-704: dialogs and an unresponsive page ----

test("A11-704: alert, confirm and prompt are accepted (prompt with empty text) and beforeunload is dismissed", () => {
  assert.deepEqual(dialogAnswerFor("alert"), { accept: true, label: "accept" });
  assert.deepEqual(dialogAnswerFor("confirm"), { accept: true, label: "accept" });
  assert.deepEqual(dialogAnswerFor("prompt"), { accept: true, promptText: "", label: "accept" });
  assert.deepEqual(dialogAnswerFor("beforeunload"), { accept: false, label: "dismiss" });
});

test("A11-704: the fault message names the call, the phase, the step and the cause", () => {
  const frames = framesOfPause([{ functionName: "spin", url: "http://h:1/build/x.js?token=1", location: { lineNumber: 11, columnNumber: 39 } }]);
  assert.deepEqual(frames, [{ functionName: "spin", origin: "http://h:1", path: "/build/x.js", line: 12, column: 40 }]);
  assert.equal(unresponsiveMessage({ method: "Runtime.evaluate", phase: "scroll", step: 1, why: { cause: "script", frames } }),
    "the page did not answer Runtime.evaluate for 15 s during the frozen scroll (step 1): busy in spin at http://h:1/build/x.js:12:40");
  assert.match(unresponsiveMessage({ method: "Runtime.evaluate", phase: "idle", step: null, why: { cause: "dialog", dialog: { type: "confirm", messageLength: 3 } } }), /during the frozen idle: a JavaScript confirm is open and was not closed$/);
  assert.match(unresponsiveMessage({ method: "Runtime.evaluate", phase: "capture", step: null, why: { cause: "renderer-crashed" } }), /the renderer crashed$/);
  assert.match(unresponsiveMessage({ method: "Runtime.evaluate", phase: "capture", step: null, why: { cause: "renderer-unresponsive" } }), /did not answer a debugger interrupt either$/);
});

test("A11-704: call frames take a script's url from its id when the frame names none, and keep five", () => {
  const many = Array.from({ length: 8 }, (_, i) => ({ functionName: `f${i}`, url: "", location: { scriptId: "7", lineNumber: 0, columnNumber: 0 } }));
  const frames = framesOfPause(many, (id) => (id === "7" ? "http://h:1/a.js" : undefined));
  assert.equal(frames.length, 5);
  assert.equal(frames[0].path, "/a.js");
});

test("A11-704: prepare runs its phases in order, announcing each before it starts, and hands each result on", async () => {
  const log: string[] = [];
  const phase = (name: (typeof PREPARE_PHASES)[number]) => async () => { log.push(`run ${name}`); return name.toUpperCase(); };
  const results = await runPreparation((name, step) => { log.push(`phase ${name} step=${step}`); }, {
    settleLoad: phase("settleLoad"), settle: phase("settle"), idle: phase("idle"), scroll: phase("scroll"), idleAfter: phase("idleAfter"), pauseTime: phase("pauseTime"),
  });
  assert.deepEqual(log, [
    "phase settleLoad step=null", "run settleLoad", "phase settle step=null", "run settle", "phase idle step=null", "run idle",
    "phase scroll step=0", "run scroll", "phase idleAfter step=null", "run idleAfter", "phase pauseTime step=null", "run pauseTime",
  ]);
  assert.equal(results.scroll, "SCROLL");
});

test("A11-704: a failing phase stops the preparation there", async () => {
  const seen: string[] = [];
  const ok = async () => 1;
  await assert.rejects(runPreparation((name) => { seen.push(name); }, {
    settleLoad: ok, settle: ok, idle: async () => { throw new Error("stuck"); }, scroll: ok, idleAfter: ok, pauseTime: ok,
  }), /stuck/);
  assert.deepEqual(seen, ["settleLoad", "settle", "idle"]);
});

// ---- A11-704: a frame the page never renders is not a hung page ----

const toolsOver = (send: (method: string, params?: object, session?: string, timeoutMs?: number) => Promise<unknown>, onFrameMissed: (ms: number) => void = () => {}) =>
  pageTools(send as never, { inFlight: () => 0 } as never, { grant: async () => true } as never, { frameTimeoutMs: 7, onFrameMissed });

test("A11-704: a one-pixel screenshot nobody answers is given up on once, with its short bound, and the grant still counts", async () => {
  const asked: Array<{ method: string; timeoutMs?: number }> = [];
  const missed: number[] = [];
  const tools = toolsOver(async (method, _params, _session, timeoutMs) => { asked.push({ method, timeoutMs }); throw new NoReplyError(method); }, (ms) => missed.push(ms));
  assert.equal(await tools.grant(10), true, "the page's clock moved, and that is what the grant reports");
  assert.equal(await tools.grant(10), true);
  assert.deepEqual(asked, [{ method: FRAME_METHOD, timeoutMs: 7 }], "one screenshot, asked with the short bound, and no second one");
  assert.deepEqual(missed, [7], "one record of the miss");
});

test("A11-704: a screenshot that errors for another reason is asked for again", async () => {
  let asked = 0;
  const tools = toolsOver(async () => { asked += 1; throw new Error("CDP error: not attached"); });
  await tools.grant(1); await tools.grant(1);
  assert.equal(asked, 2);
});

test("A11-704: the preparation does not fail for an unanswered frame, and still fails for any other unanswered call", async () => {
  const guard = watchResponsiveness({ dialogs: { stillOpen: () => undefined } as never, diag: { mark: () => {} } as never, callTimeoutMs: 5 });
  guard.bindSend((async () => ({})) as never);
  assert.equal(await guard.named(async () => { guard.session.onNoReply(FRAME_METHOD); return "prepared"; }), "prepared");
  await assert.rejects(guard.named(async () => { guard.session.onNoReply("Runtime.evaluate"); return "prepared"; }), /did not answer Runtime\.evaluate/);
});
