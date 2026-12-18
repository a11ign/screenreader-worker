/**
 * Frozen-page mode (A11-697): two captures of a frozen page must be identical.
 *
 * A capture request may carry `frozenPage`. With it the worker captures a page that is served from a frozen copy:
 * every request to any host but the page's own is blocked and recorded, the page's clock and randomness are fixed
 * before its first script runs, the profile is the empty one, and lazy content is brought in before the first read.
 * Without it nothing in this file runs, and a capture is what it always was.
 *
 * The page's clock stops and moves only by grants (A11-701, `frozen-time.ts`): the guard holds virtual time from the
 * page's commit, so timers, `requestAnimationFrame` (run on timers by the prelude) and `performance.now()` stand still
 * while NVDA walks the page.
 *
 * The pure half (validation, the launch switch, the block decision, the prelude, the record) is tested without a
 * browser; the guard session is tested against a real Chromium (`frozen-page-cdp.test.ts`).
 */

import { runawayIntervalRuleSource } from "./page-memory-rule.ts";

/** The instant `Date` reads when a request names none. A calendar date, not "now": the same on every capture. */
export const DEFAULT_FROZEN_CLOCK = "2026-12-01T00:00:00.000Z";

/** The longest blocked list a record carries; the count beside it is the whole figure. */
export const BLOCKED_LIST_CAP = 100;

/** Network idle: nothing in flight for this long, at most this long in all. */
export const IDLE_QUIET_MS = 500;
export const IDLE_MAX_MS = 10_000;

/** The scroll pass: a step is 90% of the viewport; it ends at the bottom, at this many steps or this many ms. */
export const SCROLL_STEP_FRACTION = 0.9;
export const SCROLL_MAX_STEPS = 60;
export const SCROLL_MAX_MS = 20_000;
/** After each step the page gets up to this long to start and finish what scrolling asked for. */
export const SCROLL_STEP_IDLE_MAX_MS = 300;
export const SCROLL_STEP_QUIET_MS = 100;

import { captureFault, FAULT } from "./capture-faults.ts";
import { createVirtualTime, settleUnderPausedTime, type Grant, type TimeStats } from "./frozen-time.ts";

export type FrozenPage = { clock: string };

/**
 * The request's `frozenPage`, validated at the boundary. Absent is `undefined` (the capture is not frozen); `{}` is
 * frozen at the default clock. A malformed value throws an error naming the field, which `server.ts` answers as a 400.
 */
export function validateFrozenPage(raw: unknown): FrozenPage | undefined {
  // `null` is an option a caller left unset, as `undefined` is: a request that serialises it is not frozen.
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error("frozenPage must be an object, e.g. {} or { \"clock\": \"2026-12-01T00:00:00.000Z\" }");
  }
  const clock = (raw as { clock?: unknown }).clock;
  if (clock === undefined) return { clock: DEFAULT_FROZEN_CLOCK };
  if (typeof clock !== "string" || Number.isNaN(Date.parse(clock))) {
    throw new Error("frozenPage.clock must be an ISO-8601 instant, e.g. 2026-12-01T00:00:00.000Z");
  }
  return { clock: new Date(clock).toISOString() };
}

/**
 * The options a request's `frozenPage` adds. `reuseBrowser` is forced off so the clean start always runs: a reused
 * window carries the earlier capture's storage, which is the one state this mode exists to fix. A frozen copy has no
 * login, and a sign-in would reach identity providers by design, so `auth` is refused beside it.
 */
export function frozenPageOptionsFor(parsed: { frozenPage?: unknown; auth?: unknown }): { frozenPage?: FrozenPage; reuseBrowser?: false } {
  const frozenPage = validateFrozenPage(parsed.frozenPage);
  if (!frozenPage) return {};
  if (parsed.auth !== undefined) {
    throw new Error("frozenPage cannot be combined with auth: a frozen copy has no login, and a sign-in reaches hosts this mode blocks");
  }
  return { frozenPage, reuseBrowser: false };
}

/** The frozen host: the requested URL's host name, any port. Nothing is configured; the request names the copy. */
export function frozenHostOf(url: string): string {
  const host = new URL(url).hostname;
  if (!host) throw new Error(`frozenPage needs a URL with a host, got ${JSON.stringify(url)}`);
  return host;
}

/**
 * The launch switch that makes every other host name fail to resolve, for every target: workers and
 * out-of-process frames included, which the page target's Fetch guard cannot see. It cannot see IP literals,
 * which is what the guard is for.
 */
export function resolverRuleSwitch(host: string): string {
  return `--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE ${host}`;
}

/** Schemes that make no network request. */
const LOCAL_SCHEMES = new Set(["data:", "blob:", "about:"]);

/** Whether a request may go out: the frozen host (any port), or a URL that never leaves the page. */
export function fetchDecision(requestUrl: string, frozenHost: string): "continue" | "block" {
  let parsed: URL;
  try { parsed = new URL(requestUrl); } catch { return "block"; }
  if (LOCAL_SCHEMES.has(parsed.protocol)) return "continue";
  return parsed.hostname === frozenHost ? "continue" : "block";
}

export type BlockedRequest = { origin: string; path: string; type: string };

/** A blocked request as recorded: origin and path, never the query string (it can carry a token) or the fragment. */
export function blockedRequestOf(requestUrl: string, type: string): BlockedRequest {
  try {
    const parsed = new URL(requestUrl);
    const origin = parsed.origin === "null" ? `${parsed.protocol}//${parsed.host}` : parsed.origin;
    return { origin, path: parsed.pathname, type };
  } catch {
    return { origin: "unparseable", path: "", type };
  }
}

/** The whole count, and the distinct requests up to the cap. */
export function summarizeBlocked(all: readonly BlockedRequest[]): { count: number; requests: BlockedRequest[] } {
  const seen = new Set<string>();
  const requests: BlockedRequest[] = [];
  for (const entry of all) {
    const key = `${entry.type} ${entry.origin}${entry.path}`;
    if (seen.has(key)) continue;
    seen.add(key);
    if (requests.length < BLOCKED_LIST_CAP) requests.push(entry);
  }
  return { count: all.length, requests };
}

/**
 * The prelude: runs in every document before its own scripts.
 *
 * - `Date` reads the frozen instant until the document's `load` event, then the instant plus the time since load.
 *   Until load a script reads one value however long it takes, so everything a page renders while loading is the
 *   same on every capture; after load time passes, so timers and debounces behave. A page that spins on the clock
 *   before load would hang, so a value read a thousand times running moves on by a millisecond.
 * - `Math.random`, `crypto.getRandomValues` and `crypto.randomUUID` draw from one seeded generator (mulberry32).
 * - A callback may have at most a few live intervals (`runawayIntervalRuleSource`, A11-700).
 * - `requestAnimationFrame` runs on `setTimeout` (a 16 ms frame), so it follows the page's virtual time (A11-701): the
 *   browser's own frames do not stop when virtual time is paused, and a rAF carousel would keep moving.
 * - `performance.now` is left alone: it is the page's virtual clock, which `frozen-time.ts` holds (A11-697, A11-701).
 *
 * A string, because that is what `Page.addScriptToEvaluateOnNewDocument` takes and what a test runs in `node:vm`.
 */
export function preludeSource(clock: string): string {
  return `(() => {
  const perf = performance;
  const RealDate = Date;
  const base = RealDate.parse(${JSON.stringify(clock)});
  let loadedAt = null;
  let lastValue = -1, repeats = 0, nudge = 0;
  const nowMs = () => {
    const elapsed = loadedAt === null ? 0 : Math.max(0, Math.floor(perf.now() - loadedAt));
    const value = base + elapsed + nudge;
    if (value === lastValue) { if (++repeats >= 1000) { nudge += 1; repeats = 0; } } else { lastValue = value; repeats = 0; }
    return base + elapsed + nudge;
  };
  if (typeof addEventListener === "function") addEventListener("load", () => { loadedAt = perf.now(); }, { once: true });
  const FrozenDate = new Proxy(RealDate, {
    construct: (target, args, newTarget) => args.length === 0 ? new target(nowMs()) : Reflect.construct(target, args, newTarget),
    apply: () => new RealDate(nowMs()).toString(),
    get: (target, key, receiver) => key === "now" ? () => nowMs() : Reflect.get(target, key, receiver),
  });
  globalThis.Date = FrozenDate;
  let state = 0x9e3779b9 | 0;
  const next = () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  Math.random = next;
  // Counts the document's DOM mutations, so "settled" can mean "quiet for a fixed virtual interval" (A11-701).
  globalThis.__frozenMutations = 0;
  if (typeof MutationObserver === "function" && typeof document === "object" && document) {
    new MutationObserver((records) => { globalThis.__frozenMutations += records.length; })
      .observe(document, { subtree: true, childList: true, attributes: true, characterData: true });
  }
  if (typeof requestAnimationFrame === "function" && typeof setTimeout === "function") {
    globalThis.requestAnimationFrame = (callback) => setTimeout(() => callback(perf.now()), 16);
    globalThis.cancelAnimationFrame = (handle) => clearTimeout(handle);
  }
  const byte = () => Math.floor(next() * 256);
  const define = (object, name, value) => Object.defineProperty(object, name, { value, configurable: true, writable: true });
  if (typeof crypto !== "undefined") {
    const owner = typeof Crypto === "function" ? Crypto.prototype : crypto;
    define(owner, "getRandomValues", function (array) {
      const bytes = new Uint8Array(array.buffer, array.byteOffset, array.byteLength);
      for (let i = 0; i < bytes.length; i++) bytes[i] = byte();
      return array;
    });
    define(owner, "randomUUID", function () {
      const b = Array.from({ length: 16 }, byte);
      b[6] = (b[6] & 0x0f) | 0x40; b[8] = (b[8] & 0x3f) | 0x80;
      const h = b.map((x) => x.toString(16).padStart(2, "0")).join("");
      return h.slice(0, 8) + "-" + h.slice(8, 12) + "-" + h.slice(12, 16) + "-" + h.slice(16, 20) + "-" + h.slice(20);
    });
  }
})();
${runawayIntervalRuleSource()}`;
}

// ---- the preparation: network idle, then a scroll pass --------------------------------------------------------

export type IdleResult = { waitedMs: number; timedOut: boolean };
export type ScrollResult = { steps: number; reachedBottom: boolean; waitedMs: number };

export type PreparationSeams = {
  inFlight: () => number;
  now: () => number;
  sleep: (ms: number) => Promise<void>;
  /** Scrolls the page one step and answers where it is. */
  scrollStep: () => Promise<{ y: number; height: number; viewport: number; atBottom: boolean }>;
  scrollToTop: () => Promise<void>;
};

const POLL_MS = 50;

/** Resolves once nothing has been in flight for `quietMs`, or at `maxMs`. */
export async function waitForNetworkIdle(seams: Pick<PreparationSeams, "inFlight" | "now" | "sleep">, quietMs: number, maxMs: number): Promise<IdleResult> {
  const start = seams.now();
  let quietSince: number | null = null;
  for (;;) {
    const now = seams.now();
    if (seams.inFlight() === 0) {
      quietSince ??= now;
      if (now - quietSince >= quietMs) return { waitedMs: now - start, timedOut: false };
    } else quietSince = null;
    if (now - start >= maxMs) return { waitedMs: now - start, timedOut: true };
    await seams.sleep(POLL_MS);
  }
}

/**
 * Scroll down a viewport at a time until the bottom stops moving (it is reached and the page did not grow), the step
 * or time cap, waiting for the page to go quiet after each step so lazy content is in before the next one. Then back
 * to the top.
 */
export async function scrollPass(seams: PreparationSeams): Promise<ScrollResult> {
  const start = seams.now();
  let steps = 0;
  let reachedBottom = false;
  let lastHeight = -1;
  while (steps < SCROLL_MAX_STEPS && seams.now() - start < SCROLL_MAX_MS) {
    const where = await seams.scrollStep();
    steps += 1;
    await waitForNetworkIdle(seams, SCROLL_STEP_QUIET_MS, SCROLL_STEP_IDLE_MAX_MS);
    if (where.atBottom && where.height === lastHeight) { reachedBottom = true; break; }
    lastHeight = where.height;
  }
  await seams.scrollToTop();
  return { steps, reachedBottom, waitedMs: seams.now() - start };
}

// ---- JavaScript dialogs and an unresponsive page (A11-704) ----------------------------------------------------------

export type DialogType = "alert" | "confirm" | "prompt" | "beforeunload";
export type DialogAnswer = { accept: boolean; promptText?: string; label: "accept" | "dismiss" };

/**
 * How the guard answers a dialog, chosen so the page stays on its frozen document. `alert`, `confirm` and `prompt` are
 * accepted: a page that dismisses its own `confirm` reloads the frozen host, which nothing holds, and would open the
 * dialog again; accepting leaves for another host, which the guard answers with a 204. `beforeunload` is dismissed,
 * which cancels the departure.
 */
export function dialogAnswerFor(type: string): DialogAnswer {
  if (type === "beforeunload") return { accept: false, label: "dismiss" };
  if (type === "prompt") return { accept: true, promptText: "", label: "accept" };
  return { accept: true, label: "accept" };
}

export type JavaScriptDialog = {
  type: string; messageLength: number; origin: string; path: string; answer: "accept" | "dismiss"; phase: string; frame: "top" | "frame";
};

export type UnresponsiveCause = "dialog" | "script" | "renderer-crashed" | "renderer-unresponsive";
export type SourceFrame = { functionName: string; origin: string; path: string; line: number; column: number };
export type Unresponsive = { cause: UnresponsiveCause; frames?: SourceFrame[]; dialog?: { type: string; messageLength: number } };

/** The fault's message: what did not answer, when, and what held it. Names the function and place for a script. */
export function unresponsiveMessage({ method, phase, step, why, timeoutMs = CALL_TIMEOUT_MS }: { method: string; phase: string; step: number | null; why: Unresponsive; timeoutMs?: number }): string {
  const where = `the frozen ${phase}${step === null ? "" : ` (step ${step})`}`;
  const head = `the page did not answer ${method} for ${Math.round(timeoutMs / 1000)} s during ${where}`;
  if (why.cause === "dialog") return `${head}: a JavaScript ${why.dialog?.type ?? "dialog"} is open and was not closed`;
  if (why.cause === "script") {
    const top = why.frames?.[0];
    const at = top ? `${top.functionName || "(anonymous)"} at ${top.origin}${top.path}:${top.line}:${top.column}` : "a script";
    return `${head}: busy in ${at}`;
  }
  if (why.cause === "renderer-crashed") return `${head}: the renderer crashed`;
  return `${head}: the renderer did not answer a debugger interrupt either`;
}

/** The phases `prepare()` runs, in order. */
export const PREPARE_PHASES = ["settleLoad", "settle", "idle", "scroll", "idleAfter", "pauseTime"] as const;

type PreparationResults<T> = { [K in keyof T]: T[K] extends () => Promise<infer R> ? R : never };

/**
 * Runs each phase in order, announcing it first (the scroll pass starts at step 0), and answers what each returned.
 * The one place the order lives, so a test can drive it with fakes.
 */
export async function runPreparation<T extends Record<(typeof PREPARE_PHASES)[number], () => Promise<unknown>>>(
  setPhase: (phase: string, step: number | null) => void, phases: T,
): Promise<PreparationResults<T>> {
  const results: Record<string, unknown> = {};
  for (const phase of PREPARE_PHASES) {
    setPhase(phase, phase === "scroll" ? 0 : null);
    results[phase] = await phases[phase]();
  }
  return results as PreparationResults<T>;
}

/** What a debugger pause saw: the top call frames, with each script's origin and path only (never its query string). */
export function framesOfPause(callFrames: readonly Untyped[], urlOf: (scriptId: string) => string | undefined = () => undefined, limit = 5): SourceFrame[] {
  return callFrames.slice(0, limit).map((frame) => {
    const { origin, path } = blockedRequestOf(String(frame.url || urlOf(String(frame.location?.scriptId ?? "")) || ""), "Script");
    return { functionName: String(frame.functionName ?? ""), origin, path, line: Number(frame.location?.lineNumber ?? 0) + 1, column: Number(frame.location?.columnNumber ?? 0) + 1 };
  });
}

// ---- the guard session -----------------------------------------------------------------------------------------

type Untyped = any; // eslint-disable-line @typescript-eslint/no-explicit-any -- CDP's JSON, shaped by the other end

type Marker = { mark: (event: string, detail?: Record<string, unknown>) => void };

export type FrozenGuard = {
  /** Network idle, a scroll pass, idle again; records the `frozenPage` mark. */
  prepare: () => Promise<void>;
  /** Closes the session and records the whole capture's blocked list. Safe to call twice. */
  close: () => Promise<void>;
  blocked: () => BlockedRequest[];
  /** Stops the page's virtual time (the last act of `prepare`); recorded on the `frozenPage` mark. */
  pauseTime: () => Promise<TimePause>;
  /** Grants the paused page `ms` of virtual time; `false` when it could not (not paused, or timed out and re-paused). */
  grant: Grant;
  /** What the page's clock was granted so far. */
  timeStats: () => TimeStats;
};

export type TimePause = { timePaused: boolean; timePauseError: string | null; randomSeeded: boolean; animationRate: 0 | null };

/** The prelude's running count of DOM mutations. */
export const MUTATION_COUNT_EXPRESSION = "globalThis.__frozenMutations ?? 0";

/** Whether `Math.random` and `crypto.getRandomValues` are the prelude's: a native function prints `[native code]`. */
export const RANDOM_SEEDED_EXPRESSION = `(() => {
  const own = (fn) => typeof fn === "function" && !/\\[native code\\]/.test(Function.prototype.toString.call(fn));
  return own(Math.random) && typeof crypto !== "undefined" && own(crypto.getRandomValues);
})()`;

const CALL_TIMEOUT_MS = 15_000;
/**
 * The one-pixel screenshot that makes the browser render a frame is a nudge, not a read (A11-704): on page 18143, under Edge
 * on the fleet, it got no reply while `Runtime.evaluate` was answered, so the page was not hung, only its frames. It is
 * given a short bound, it is never a reason to fail the capture, and after one miss no more are asked for.
 */
export const FRAME_METHOD = "Page.captureScreenshot";
export const FRAME_TIMEOUT_MS = 3_000;
const READY_TIMEOUT_MS = 60_000;

const STEP_EXPRESSION = `(() => {
  const el = document.scrollingElement || document.documentElement;
  const viewport = window.innerHeight;
  el.scrollTo({ top: el.scrollTop + Math.max(1, Math.floor(viewport * ${SCROLL_STEP_FRACTION})), behavior: "instant" });
  const height = el.scrollHeight;
  return { y: el.scrollTop, height, viewport, atBottom: el.scrollTop + viewport >= height - 1 };
})()`;
const TOP_EXPRESSION = `(() => { (document.scrollingElement || document.documentElement).scrollTo({ top: 0, behavior: "instant" }); return true; })()`;

/** One look at `GET /json/list`: the page target's socket, or why there is none. */
async function lookForPageTarget(port: number): Promise<{ url?: string; why?: string }> {
  try {
    const response = await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(2_000) });
    if (!response.ok) return { why: `HTTP ${response.status}` };
    const targets = await response.json() as { type?: string; url?: string; webSocketDebuggerUrl?: string }[];
    const page = targets.find((t) => t.type === "page" && !String(t.url).startsWith("devtools://") && t.webSocketDebuggerUrl);
    return page ? { url: page.webSocketDebuggerUrl } : { why: "no page target listed" };
  } catch (error) { return { why: (error as Error).message }; }
}

/** Looks until a page target answers, then returns its socket URL. */
async function pageSocketUrl(port: number): Promise<string> {
  const deadline = Date.now() + READY_TIMEOUT_MS;
  let why = "no answer";
  while (Date.now() < deadline) {
    const found = await lookForPageTarget(port);
    if (found.url) return found.url;
    why = found.why ?? why;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`frozen-page guard: the browser's DevTools port ${port} gave no page target (${why})`);
}

type Send = (method: string, params?: object, sessionId?: string, timeoutMs?: number) => Promise<Untyped>;

type SessionOptions = {
  /** How long a call may go unanswered. A seam for tests only: production keeps `CALL_TIMEOUT_MS`. */
  callTimeoutMs?: number;
  /** Told, as it happens, of a call that got no reply, and on which session (none: the page's own). */
  onNoReply?: (method: string, sessionId?: string) => void;
};

/** The error of a call that got no reply, which names the call (a caller that swallows it never reaches the diagnosis). */
export class NoReplyError extends Error {
  readonly method: string;
  constructor(method: string) { super(`CDP: no reply to ${method}`); this.method = method; }
}

/** A DevTools session on one socket: calls with replies, and every other message handed to `onEvent`. */
async function openSession(url: string, onEvent: (message: Untyped) => void, options: SessionOptions = {}): Promise<{ send: Send; close: () => void }> {
  const socket = new WebSocket(url);
  let nextId = 1;
  const pending = new Map<number, { ok: (v: Untyped) => void; fail: (e: Error) => void }>();
  socket.addEventListener("message", (event) => {
    let message: Untyped;
    try { message = JSON.parse(String(event.data)); } catch { return; }
    const waiting = message.id === undefined ? undefined : pending.get(message.id);
    if (!waiting) return onEvent(message);
    pending.delete(message.id);
    if (message.error) waiting.fail(new Error(`CDP error: ${message.error.message}`));
    else waiting.ok(message.result);
  });
  await new Promise<void>((resolve, reject) => {
    socket.addEventListener("open", () => resolve(), { once: true });
    socket.addEventListener("error", () => reject(new Error("frozen-page guard: the DevTools socket did not open")), { once: true });
  });
  const send: Send = (method, params = {}, sessionId, timeoutMs) => new Promise((ok, fail) => {
    const id = nextId++;
    const timer = setTimeout(() => {
      pending.delete(id);
      options.onNoReply?.(method, sessionId);
      fail(new NoReplyError(method));
    }, timeoutMs ?? options.callTimeoutMs ?? CALL_TIMEOUT_MS);
    pending.set(id, { ok: (v) => { clearTimeout(timer); ok(v); }, fail: (e) => { clearTimeout(timer); fail(e); } });
    socket.send(JSON.stringify(sessionId ? { id, method, params, sessionId } : { id, method, params }));
  });
  return { send, close: () => { try { socket.close(); } catch { /* already gone */ } } };
}

export type NavigationBlocked = { origin: string; path: string; frame: "top" | "frame" };
export type UnguardedTarget = { type: string; origin: string };

/** Target types that run their own requests and are guarded: frames, and the three kinds of worker. */
const GUARDED_TARGET_TYPES = new Set(["iframe", "worker", "shared_worker", "service_worker"]);

/**
 * What the network did, on every session (the page's and each attached frame's or worker's): which requests were
 * blocked (by either layer), and how many are in flight. A request is keyed by its session, since two targets reuse ids.
 * A blocked document is answered with a 204, which Chromium does not commit: the window or frame keeps its document
 * and there is no error page to read.
 */
function watchNetwork(host: string) {
  let reply: Send | null = null;
  const blocked: BlockedRequest[] = [];
  const navigationsBlocked: NavigationBlocked[] = [];
  const counted = new Set<string>();
  const known = new Map<string, { url: string; type: string }>();
  const inFlight = new Set<string>();
  /** The main frame's id per session, so a blocked document says whether the top window tried to leave. */
  const topFrameId = new Map<string, string>();
  const keyOf = (sessionId: string | undefined, id: string) => `${sessionId ?? ""}:${id}`;
  const note = (key: string, url: string, type: string) => {
    if (counted.has(key)) return;
    counted.add(key);
    blocked.push(blockedRequestOf(url, type));
  };
  const paused = (p: Untyped, sessionId?: string) => {
    const url = String(p.request?.url ?? "");
    if (fetchDecision(url, host) === "continue") {
      reply?.("Fetch.continueRequest", { requestId: p.requestId }, sessionId).catch(() => undefined);
      return;
    }
    const type = String(p.resourceType ?? "Other");
    note(keyOf(sessionId, String(p.networkId ?? p.requestId)), url, type);
    if (type === "Document") {
      const { origin, path } = blockedRequestOf(url, type);
      inFlight.delete(keyOf(sessionId, String(p.networkId ?? p.requestId))); // a 204 navigation ends with no network event
      inFlight.delete(keyOf(sessionId, String(p.requestId)));
      if (navigationsBlocked.length < BLOCKED_LIST_CAP) navigationsBlocked.push({ origin, path, frame: p.frameId && p.frameId === topFrameId.get(sessionId ?? "") ? "top" : "frame" });
      reply?.("Fetch.fulfillRequest", { requestId: p.requestId, responseCode: 204, responseHeaders: [] }, sessionId).catch(() => undefined);
      return;
    }
    reply?.("Fetch.failRequest", { requestId: p.requestId, errorReason: "BlockedByClient" }, sessionId).catch(() => undefined);
  };
  const failed = (p: Untyped, sessionId?: string) => {
    const key = keyOf(sessionId, p.requestId);
    inFlight.delete(key);
    const request = known.get(key);
    const text = String(p.errorText ?? "");
    if (request && (text === "net::ERR_NAME_NOT_RESOLVED" || text === "net::ERR_BLOCKED_BY_CLIENT")) note(key, request.url, request.type);
  };
  const sent = (p: Untyped, sessionId?: string) => {
    const key = keyOf(sessionId, p.requestId);
    known.set(key, { url: String(p.request?.url ?? ""), type: String(p.type ?? "Other") });
    inFlight.add(key);
  };
  const handlers: Record<string, (p: Untyped, sessionId?: string) => void> = {
    "Fetch.requestPaused": paused,
    "Network.requestWillBeSent": sent,
    "Network.loadingFinished": (p, sessionId) => { inFlight.delete(keyOf(sessionId, p.requestId)); },
    "Network.loadingFailed": failed,
    "Page.frameNavigated": (p, sessionId) => { if (!sessionId && !p.frame?.parentId) topFrameId.set("", String(p.frame.id)); },
  };
  return {
    /** The session's `send`, once there is one: the guard answers paused requests through it. */
    answerThrough: (send: Send) => { reply = send; },
    /**
     * A frame that attached already showing another host: its document request was refused by the resolver rule before
     * any Fetch pause could see it (a frame that becomes its own process is navigated by the browser, not the page). Counted
     * here, once per target.
     */
    refusedFrame: (sessionId: string, url: string) => {
      note(keyOf(sessionId, "frame-document"), url, "Document");
      const { origin, path } = blockedRequestOf(url, "Document");
      if (navigationsBlocked.length < BLOCKED_LIST_CAP) navigationsBlocked.push({ origin, path, frame: "frame" });
    },
    /** A target that went away takes its unfinished requests with it: none of them will ever report back. */
    forgetSession: (sessionId: string) => { for (const key of inFlight) if (key.startsWith(`${sessionId}:`)) inFlight.delete(key); },
    /** The page's main frame, known before its first navigation. */
    topFrame: (sessionId: string | undefined, frameId: string) => { topFrameId.set(sessionId ?? "", frameId); },
    handle: (message: Untyped) => handlers[message.method]?.(message.params ?? {}, message.sessionId),
    blocked: () => blocked,
    navigationsBlocked: () => navigationsBlocked,
    inFlight: () => inFlight.size,
  };
}

/**
 * Puts the guard on every other target the browser starts for this page: out-of-process frames and workers. Each
 * arrives paused (`waitForDebuggerOnStart`), is given the same network watch and request pause, and only then runs.
 * `Target.attachedToTarget` carries the flattened session's id, and its messages come on the page's socket.
 */
function guardTargets(send: Send, network: ReturnType<typeof watchNetwork>, host: string) {
  const attachedByType: Record<string, number> = {};
  const unguarded: UnguardedTarget[] = [];
  const autoAttach = (sessionId?: string) => send("Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: true, flatten: true }, sessionId);
  const onAttached = async (params: Untyped) => {
    const sessionId = String(params.sessionId);
    const info = params.targetInfo ?? {};
    const type = String(info.type ?? "other");
    attachedByType[type] = (attachedByType[type] ?? 0) + 1;
    try {
      if (GUARDED_TARGET_TYPES.has(type)) {
        // A frame's own dialogs open on its own session (A11-704).
        if (type === "iframe") await send("Page.enable", {}, sessionId).catch(() => undefined);
        await send("Network.enable", {}, sessionId);
        try {
          await send("Fetch.enable", { patterns: [{ urlPattern: "*" }] }, sessionId);
        } catch {
          const { origin } = blockedRequestOf(String(info.url ?? ""), type);
          unguarded.push({ type, origin }); // the resolver rule still blocks its names
        }
        await autoAttach(sessionId).catch(() => undefined);
      }
    } catch { /* a target that went away while attaching has nothing to guard */ }
    await send("Runtime.runIfWaitingForDebugger", {}, sessionId).catch(() => undefined);
    // A frame that arrives on another host holds Chromium's error page (a focusable document titled with the host):
    // record the refusal, and put the frame on an empty document, the same on every pass.
    const url = String(info.url ?? "");
    if (type === "iframe" && url !== "" && fetchDecision(url, host) === "block") {
      network.refusedFrame(sessionId, url);
      await send("Page.navigate", { url: "about:blank" }, sessionId).catch(() => undefined);
    }
  };
  return {
    start: () => autoAttach(),
    handle: (message: Untyped) => {
      if (message.method === "Target.attachedToTarget") void onAttached(message.params ?? {});
      if (message.method === "Target.detachedFromTarget") network.forgetSession(String(message.params?.sessionId));
    },
    targets: () => ({ attached: Object.values(attachedByType).reduce((a, b) => a + b, 0), byType: { ...attachedByType } }),
    unguarded: () => unguarded.slice(0, BLOCKED_LIST_CAP),
  };
}

type Network = ReturnType<typeof watchNetwork>;
type VirtualTime = ReturnType<typeof createVirtualTime>;

/** The session, the network watch and the page's virtual clock, with the prelude registered and every request paused. */
async function attachGuard({ port, host, clock, events, session: sessionOptions }: {
  port: number; host: string; clock: string; events: (message: Untyped) => void; session: SessionOptions;
}) {
  const network = watchNetwork(host);
  let targets: ReturnType<typeof guardTargets> | null = null;
  let time: VirtualTime | null = null;
  const commit: { run: () => void } = { run: () => undefined };
  const session = await openSession(await pageSocketUrl(port), (message) => {
    network.handle(message);
    targets?.handle(message);
    events(message);
    // Virtual time and the commit belong to the page's own session; a frame's events must not drive them.
    if (message.sessionId) return;
    time?.handle(message);
    // The page's renderer is replaced when it navigates off about:blank, and a policy set before that does not follow
    // it: time is held as the document commits, before its scripts have run for long.
    if (message.method === "Page.frameNavigated" && !message.params?.frame?.parentId && message.params?.frame?.url !== "about:blank") commit.run();
  }, sessionOptions);
  const { send } = session;
  time = createVirtualTime({ send, readClock: async () => Number((await send("Runtime.evaluate", { expression: "performance.now()", returnByValue: true })).result?.value) });
  network.answerThrough(send);
  try {
    await send("Page.enable");
    // On from the start so a hung script can be paused and named later (`pauseAndLook`); a `debugger;` statement is resumed.
    await send("Debugger.enable").catch(() => undefined);
    await send("Page.addScriptToEvaluateOnNewDocument", { source: preludeSource(clock) });
    network.topFrame(undefined, String((await send("Page.getFrameTree")).frameTree?.frame?.id ?? ""));
    targets = guardTargets(send, network, host);
    await targets.start();
    await send("Network.enable");
    await send("Fetch.enable", { patterns: [{ urlPattern: "*" }] });
  } catch (error) {
    session.close();
    throw error;
  }
  return { session, send, network, time, commit, targets };
}

/** The preparation's seams over the page: time it counts is time it granted (or waited for a request), never wall time. */
export function pageTools(send: Send, network: Network, time: VirtualTime, { frameTimeoutMs = FRAME_TIMEOUT_MS, onFrameMissed = () => {} }: { frameTimeoutMs?: number; onFrameMissed?: (waitedMs: number) => void } = {}) {
  const evaluate = async (expression: string) => (await send("Runtime.evaluate", { expression, returnByValue: true })).result?.value;
  // A step with nothing in flight is GRANTED to the page (virtual time moves by exactly that much); a step with a
  // request pending is waited out in wall time, during which the page's clock stands still. So the page's clock after
  // the preparation is the same on every pass.
  let waited = 0;
  // A paused page makes no frames of its own, and an IntersectionObserver (what lazy content waits on) is only told at
  // a frame: a one-pixel screenshot makes the browser render one.
  let framesGivenUp = false;
  const renderFrame = async () => {
    if (framesGivenUp) return;
    await send(FRAME_METHOD, { format: "jpeg", quality: 1, clip: { x: 0, y: 0, width: 1, height: 1, scale: 1 } }, undefined, frameTimeoutMs).catch((error: Error) => {
      if (!(error instanceof NoReplyError)) return;
      framesGivenUp = true;
      onFrameMissed(frameTimeoutMs);
    });
  };
  /** A grant, then a frame, so what the granted time (or a scroll) set going on the rendering step runs too. */
  const grant: Grant = async (ms) => {
    const granted = await time.grant(ms);
    if (granted) await renderFrame();
    return granted;
  };
  const seams: PreparationSeams = {
    inFlight: network.inFlight,
    now: () => waited,
    sleep: async (ms) => {
      waited += ms;
      if (network.inFlight() === 0 && await grant(ms)) return;
      await new Promise((resolve) => setTimeout(resolve, ms));
    },
    scrollStep: async () => {
      const where = (await evaluate(STEP_EXPRESSION)) ?? { y: 0, height: 0, viewport: 0, atBottom: true };
      await renderFrame();
      return where;
    },
    scrollToTop: async () => { await evaluate(TOP_EXPRESSION); await renderFrame(); },
  };
  const pauseTime = async (): Promise<TimePause> => {
    const paused = time.isPaused() ? { ok: true, error: null } : await time.pause();
    // Animations a script starts after the calming ran are held at rate 0; the document timeline stops with virtual time.
    const rate = await send("Animation.enable").then(() => send("Animation.setPlaybackRate", { playbackRate: 0 })).then(() => 0 as const, () => null);
    const randomSeeded = (await evaluate(RANDOM_SEEDED_EXPRESSION).catch(() => false)) === true;
    return { timePaused: paused.ok, timePauseError: paused.error, randomSeeded, animationRate: rate };
  };
  const settle = () => settleUnderPausedTime({
    inFlight: network.inFlight,
    mutations: async () => Number(await evaluate(MUTATION_COUNT_EXPRESSION)) || 0,
    grant,
    waitWall: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    wallNow: () => Date.now(),
  });
  return { seams, pauseTime, settle, grant };
}

/** Answers every JavaScript dialog the moment it opens, on the session it opened on, and keeps the record. */
function watchDialogs(diag: Marker, currentPhase: () => string) {
  let reply: Send | null = null;
  const answered: JavaScriptDialog[] = [];
  let count = 0;
  /** Dialogs open and not yet closed, per session: what holds a page whose answer did not land. */
  const open = new Map<string, { type: string; messageLength: number }>();
  const handlers: Record<string, (p: Untyped, sessionId: string) => void> = {
    "Page.javascriptDialogOpening": (p, sessionId) => {
      const type = String(p.type ?? "alert");
      const messageLength = String(p.message ?? "").length;
      const answer = dialogAnswerFor(type);
      open.set(sessionId, { type, messageLength });
      const { origin, path } = blockedRequestOf(String(p.url ?? ""), "Document");
      count += 1;
      const entry: JavaScriptDialog = { type, messageLength, origin, path, answer: answer.label, phase: currentPhase(), frame: sessionId === "" ? "top" : "frame" };
      if (answered.length < BLOCKED_LIST_CAP) { answered.push(entry); diag.mark("pageJavaScriptDialog", entry); } // a loop of alerts is counted, not each marked
      reply?.("Page.handleJavaScriptDialog", { accept: answer.accept, ...(answer.promptText === undefined ? {} : { promptText: answer.promptText }) }, sessionId || undefined)
        .then(() => open.delete(sessionId), () => undefined);
    },
    "Page.javascriptDialogClosed": (_p, sessionId) => { open.delete(sessionId); },
  };
  return {
    answerThrough: (send: Send) => { reply = send; },
    handle: (message: Untyped) => handlers[message.method]?.(message.params ?? {}, message.sessionId ?? ""),
    /** A dialog that opened and was not closed. */
    stillOpen: () => [...open.values()][0],
    summary: () => ({ count, list: answered }),
  };
}

/**
 * What a debugger pause saw: the top call frames, or null when the thread did not stop. The debugger is enabled at
 * attach (`attachGuard`): a busy main thread answers nothing, not even `Debugger.enable`, but a V8 interrupt delivers
 * `Debugger.pause` to a debugger that is already on.
 */
async function pauseAndLook(send: Send, urlOf: (scriptId: string) => string | undefined, onPaused: (listener: (frames: readonly Untyped[]) => void) => void, boundMs: number): Promise<SourceFrame[] | null> {
  try {
    const paused = new Promise<readonly Untyped[]>((resolve, reject) => {
      onPaused(resolve);
      setTimeout(() => reject(new Error("no pause")), boundMs);
    });
    paused.catch(() => undefined);
    void send("Debugger.pause", {}, undefined, boundMs).catch(() => undefined);
    const frames = framesOfPause(await paused, urlOf);
    await send("Debugger.resume", {}, undefined, boundMs).catch(() => undefined);
    return frames;
  } catch { return null; }
}

const DIAGNOSIS_MAX_MS = 5_000;
const MAX_SCRIPTS_KEPT = 5_000;

/** Where the capture is, and what to do when a guard call gets no reply: diagnose, mark, throw the named fault. */
export function watchResponsiveness({ dialogs, diag, callTimeoutMs }: { dialogs: ReturnType<typeof watchDialogs>; diag: Marker; callTimeoutMs?: number }) {
  const where: { phase: string; step: number | null } = { phase: "capture", step: null };
  let send: Send | null = null;
  let crashed = false;
  /** Script ids to URLs, from `Debugger.scriptParsed`: a call frame names its script by id only. */
  const scripts = new Map<string, string>();
  let onPaused: ((frames: readonly Untyped[]) => void) | null = null;
  /** The page's own calls that got no reply while a grant ran. */
  let watching = false;
  let watched: string | null = null;
  let raised: Error | null = null;
  const raise = async (method: string, cause?: Error): Promise<Error> => {
    const why = await diagnose();
    const { phase, step } = where;
    diag.mark("pageUnresponsive", { phase, step, method, cause: why.cause, ...(why.frames ? { frames: why.frames } : {}), ...(why.dialog ? { dialog: why.dialog } : {}) });
    return captureFault(FAULT.PAGE_UNRESPONSIVE, unresponsiveMessage({ method, phase, step, why, timeoutMs: callTimeoutMs }), cause ? { cause } : undefined);
  };
  const diagnose = async (): Promise<Unresponsive> => {
    try {
      const dialog = dialogs.stillOpen();
      if (dialog) return { cause: "dialog", dialog };
      if (crashed) return { cause: "renderer-crashed" };
      const frames = await pauseAndLook(send!, (id) => scripts.get(id), (listener) => { onPaused = listener; }, DIAGNOSIS_MAX_MS);
      return frames ? { cause: "script", frames } : { cause: "renderer-unresponsive" };
    } finally { onPaused = null; }
  };
  return {
    where,
    bindSend: (bound: Send) => { send = bound; },
    session: { callTimeoutMs, onNoReply: (method: string, sessionId?: string) => { if (watching && !sessionId && method !== FRAME_METHOD) watched ??= method; } },
    /** The page session's events: a crash, a script's url, a pause (resumed unless a diagnosis asked for it). */
    events: (message: Untyped) => {
      dialogs.handle(message);
      if (message.sessionId) return;
      if (message.method === "Inspector.targetCrashed") crashed = true;
      if (message.method === "Debugger.scriptParsed" && message.params?.url && scripts.size < MAX_SCRIPTS_KEPT) scripts.set(String(message.params.scriptId), String(message.params.url));
      if (message.method === "Debugger.paused") {
        if (onPaused) onPaused(message.params?.callFrames ?? []);
        else void send?.("Debugger.resume").catch(() => undefined); // a `debugger;` statement must not hold the capture
      }
    },
    /**
     * Runs `work` (the preparation); a call of the page's own session that got no reply meanwhile fails it as
     * `page-unresponsive`, whether or not the call's own caller swallowed the timeout. The first such call is the one named.
     */
    named: async <T>(work: () => Promise<T>): Promise<T> => {
      watching = true; watched = null;
      let result: T;
      try { result = await work(); } catch (error) {
        watching = false;
        if (!(error instanceof NoReplyError)) throw error;
        throw await raise(watched ?? error.method, error);
      } finally { watching = false; }
      if (watched !== null) throw await raise(watched);
      return result;
    },
    /**
     * A grant is NVDA's wait after each input and swallows its own timeouts (`frozen-time.ts`), so a hang during the
     * walk shows only as a call with no reply on the page's session while it ran. That is raised as the same fault, and
     * kept: every later grant throws it again, so a probe that swallows it once cannot carry on against a hung page.
     */
    guardGrant: (grant: Grant): Grant => async (ms) => {
      if (raised) throw raised;
      watching = true; watched = null;
      let granted: boolean;
      try { granted = await grant(ms); } finally { watching = false; }
      if (watched === null) return granted;
      raised = await raise(watched);
      throw raised;
    },
  };
}

/** How the frame nudge is bounded, and where a miss is recorded. */
function frameOptions(diag: Marker, where: { phase: string; step: number | null }, callTimeoutMs?: number) {
  return {
    frameTimeoutMs: Math.min(FRAME_TIMEOUT_MS, callTimeoutMs ?? FRAME_TIMEOUT_MS),
    onFrameMissed: (waitedMs: number) => diag.mark("frozenPageFrameMissed", { phase: where.phase, step: where.step, method: FRAME_METHOD, waitedMs }),
  };
}

/**
 * Opens the guard on the page target, BEFORE any navigation: the prelude is registered for new documents, every
 * request is paused and either continued or failed, and the network is watched for what was blocked and what is in
 * flight. The socket stays open for the capture. JavaScript dialogs are answered as they open (A11-704), and a call
 * the page does not answer fails the capture with `page-unresponsive` and the cause, never a bare timeout.
 * `callTimeoutMs` is a seam for tests.
 */
export async function openFrozenGuard({ port, host, clock, diag, callTimeoutMs }: { port: number; host: string; clock: string; diag: Marker; callTimeoutMs?: number }): Promise<FrozenGuard> {
  const dialogs = watchDialogs(diag, () => where.phase);
  const responsive = watchResponsiveness({ dialogs, diag, callTimeoutMs });
  const { where, named } = responsive;
  const { session, send, network, time, commit, targets } = await attachGuard({ port, host, clock, events: responsive.events, session: responsive.session });
  dialogs.answerThrough(send); responsive.bindSend(send);
  const setPhase = (next: string, step: number | null = null) => {
    where.phase = next; where.step = step;
    if (next !== "capture") diag.mark("frozenPagePhase", { phase: next, step });
  };
  /** The blocked list, and what the guard reached: every target, and every attempt to leave the frozen page. */
  const guardRecord = () => ({
    ...summarizeBlocked(network.blocked()),
    targets: targets.targets(),
    navigationsBlocked: network.navigationsBlocked(),
    unguardedTargets: targets.unguarded(),
    javaScriptDialogs: dialogs.summary(),
  });
  // Time stops as the page commits: its clock then depends only on what the worker grants, never on how long the load
  // took in wall time.
  let earlyPause: Promise<{ ok: boolean; error: string | null }> = Promise.resolve({ ok: false, error: "no navigation seen" });
  // The first commit is the page's. A later top-level navigation (a link NVDA pressed, a redirect) is a new document:
  // its parser stalls under a plain pause, so it gets the same load budget, then time stops again. Counted.
  let navigations = 0;
  commit.run = () => {
    navigations += 1;
    const started = time.startLoad();
    if (navigations === 1) earlyPause = started;
  };
  diag.mark("frozenPageGuard", { host, clock });
  const tools = pageTools(send, network, time, frameOptions(diag, where, callTimeoutMs));
  const { pauseTime, settle } = tools;
  let scrollSteps = 0;
  const seams: PreparationSeams = { ...tools.seams, scrollStep: async () => { scrollSteps += 1; where.step = scrollSteps; return tools.seams.scrollStep(); } };
  let closed = false;
  return {
    pauseTime,
    grant: responsive.guardGrant(tools.grant),
    timeStats: () => time.stats,
    blocked: () => [...network.blocked()],
    async prepare() {
      await named(async () => {
        const done = await runPreparation(setPhase, {
          settleLoad: async () => {
            const load = await time.settleLoad();
            // No commit seen, or the budget could not start: hold time now, or no grant could run and the settle would only wait.
            if (!time.isPaused()) await time.pause();
            return load;
          },
          settle,
          idle: () => waitForNetworkIdle(seams, IDLE_QUIET_MS, IDLE_MAX_MS),
          scroll: () => scrollPass(seams),
          idleAfter: () => waitForNetworkIdle(seams, IDLE_QUIET_MS, IDLE_MAX_MS),
          pauseTime,
        });
        diag.mark("frozenPage", {
          host, clock, storage: "empty", ...done.pauseTime,
          timePausedEarly: (await earlyPause).ok, loadBudgetExpired: done.settleLoad.expired, settle: done.settle,
          idle: { waitedMs: done.idle.waitedMs + done.idleAfter.waitedMs, timedOut: done.idle.timedOut || done.idleAfter.timedOut },
          scroll: done.scroll,
          blocked: summarizeBlocked(network.blocked()),
          targets: targets.targets(), navigationsBlocked: network.navigationsBlocked(), unguardedTargets: targets.unguarded(),
          javaScriptDialogs: dialogs.summary(),
        });
      }).finally(() => setPhase("capture"));
    },
    async close() {
      if (closed) return;
      closed = true;
      diag.mark("frozenPageBlocked", guardRecord());
      diag.mark("frozenPageTime", { ...time.stats, navigations });
      session.close();
    },
  };
}
