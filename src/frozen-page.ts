/**
 * Frozen-page mode (A11-697): two captures of a frozen page must be identical.
 *
 * A capture request may carry `frozenPage`. With it the worker captures a page that is served from a frozen copy:
 * every request to any host but the page's own is blocked and recorded, the page's clock and randomness are fixed
 * before its first script runs, the profile is the empty one, and lazy content is brought in before the first read.
 * Without it nothing in this file runs, and a capture is what it always was.
 *
 * After the preparation the page's clock stops and moves only by grants (A11-701, `frozen-time.ts`): the guard pauses
 * virtual time, so timers, `requestAnimationFrame` and `performance.now()` stand still while NVDA walks the page.
 *
 * The pure half (validation, the launch switch, the block decision, the prelude, the record) is tested without a
 * browser; the guard session is tested against a real Chromium (`frozen-page-cdp.test.ts`).
 */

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

import { createVirtualTime, SETTLE_CHUNK_MS, SETTLE_GRANT_MS, type Grant, type TimeStats } from "./frozen-time.ts";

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
 * - `requestAnimationFrame` runs on `setTimeout` (a 16 ms frame), so it follows the page's virtual time (A11-701): the
 *   browser's own frames do not stop when virtual time is paused, and a rAF carousel would keep moving.
 * - `performance.now` is left alone (A11-697 plan, Key decisions).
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
})();`;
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

/** Whether `Math.random` and `crypto.getRandomValues` are the prelude's: a native function prints `[native code]`. */
export const RANDOM_SEEDED_EXPRESSION = `(() => {
  const own = (fn) => typeof fn === "function" && !/\\[native code\\]/.test(Function.prototype.toString.call(fn));
  return own(Math.random) && typeof crypto !== "undefined" && own(crypto.getRandomValues);
})()`;

const CALL_TIMEOUT_MS = 15_000;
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

type Send = (method: string, params?: object) => Promise<Untyped>;

/** A DevTools session on one socket: calls with replies, and every other message handed to `onEvent`. */
async function openSession(url: string, onEvent: (message: Untyped) => void): Promise<{ send: Send; close: () => void }> {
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
  const send: Send = (method, params = {}) => new Promise((ok, fail) => {
    const id = nextId++;
    const timer = setTimeout(() => { pending.delete(id); fail(new Error(`CDP: no reply to ${method}`)); }, CALL_TIMEOUT_MS);
    pending.set(id, { ok: (v) => { clearTimeout(timer); ok(v); }, fail: (e) => { clearTimeout(timer); fail(e); } });
    socket.send(JSON.stringify({ id, method, params }));
  });
  return { send, close: () => { try { socket.close(); } catch { /* already gone */ } } };
}

/** What the network did: which requests were blocked (by either layer), and how many are in flight. */
function watchNetwork(host: string) {
  let reply: Send | null = null;
  const blocked: BlockedRequest[] = [];
  const counted = new Set<string>();
  const known = new Map<string, { url: string; type: string }>();
  const inFlight = new Set<string>();
  const note = (id: string, url: string, type: string) => {
    if (counted.has(id)) return;
    counted.add(id);
    blocked.push(blockedRequestOf(url, type));
  };
  const paused = (p: Untyped) => {
    const url = String(p.request?.url ?? "");
    if (fetchDecision(url, host) === "continue") {
      reply?.("Fetch.continueRequest", { requestId: p.requestId }).catch(() => undefined);
      return;
    }
    note(String(p.networkId ?? p.requestId), url, String(p.resourceType ?? "Other"));
    reply?.("Fetch.failRequest", { requestId: p.requestId, errorReason: "BlockedByClient" }).catch(() => undefined);
  };
  const failed = (p: Untyped) => {
    inFlight.delete(p.requestId);
    const request = known.get(p.requestId);
    const text = String(p.errorText ?? "");
    if (request && (text === "net::ERR_NAME_NOT_RESOLVED" || text === "net::ERR_BLOCKED_BY_CLIENT")) note(p.requestId, request.url, request.type);
  };
  const sent = (p: Untyped) => {
    known.set(p.requestId, { url: String(p.request?.url ?? ""), type: String(p.type ?? "Other") });
    inFlight.add(p.requestId);
  };
  const handlers: Record<string, (p: Untyped) => void> = {
    "Fetch.requestPaused": paused,
    "Network.requestWillBeSent": sent,
    "Network.loadingFinished": (p) => { inFlight.delete(p.requestId); },
    "Network.loadingFailed": failed,
  };
  return {
    /** The session's `send`, once there is one: the guard answers paused requests through it. */
    answerThrough: (send: Send) => { reply = send; },
    handle: (message: Untyped) => handlers[message.method]?.(message.params ?? {}),
    blocked: () => blocked,
    inFlight: () => inFlight.size,
  };
}

/**
 * Opens the guard on the page target, BEFORE any navigation: the prelude is registered for new documents, every
 * request is paused and either continued or failed, and the network is watched for what was blocked and what is in
 * flight. The socket stays open for the capture.
 */
export async function openFrozenGuard({ port, host, clock, diag }: { port: number; host: string; clock: string; diag: Marker }): Promise<FrozenGuard> {
  const network = watchNetwork(host);
  let virtualTime: ReturnType<typeof createVirtualTime> | null = null;
  let onCommit: (() => void) | null = null;
  const session = await openSession(await pageSocketUrl(port), (message) => {
    network.handle(message);
    virtualTime?.handle(message);
    // The page's renderer is replaced when it navigates off about:blank, and a policy set before that does not follow
    // it: time is held as the document commits, before its scripts have run for long.
    if (message.method === "Page.frameNavigated" && !message.params?.frame?.parentId && message.params?.frame?.url !== "about:blank") onCommit?.();
  });
  const { send } = session;
  virtualTime = createVirtualTime({ send });
  const time = virtualTime;
  network.answerThrough(send);
  try {
    await send("Page.enable");
    await send("Page.addScriptToEvaluateOnNewDocument", { source: preludeSource(clock) });
    await send("Network.enable");
    await send("Fetch.enable", { patterns: [{ urlPattern: "*" }] });
  } catch (error) {
    session.close();
    throw error;
  }
  // Time stops before the page starts: its clock then depends only on what the worker grants, never on how long the
  // load took. The preparation grants the page time to start up (`SETTLE_GRANT_MS`).
  let earlyPause: Promise<{ ok: boolean; error: string | null }> = Promise.resolve({ ok: false, error: "no navigation seen" });
  onCommit = () => { earlyPause = time.startLoad(); };
  diag.mark("frozenPageGuard", { host, clock });
  const evaluate = async (expression: string) => (await send("Runtime.evaluate", { expression, returnByValue: true })).result?.value;
  // Time the preparation counts is the time it waited, in steps: a step with nothing in flight is GRANTED to the page
  // (virtual time moves by exactly that much), a step with a request pending is waited out in wall time, during which
  // the page's clock stands still. So the page's clock after the preparation is the same on every pass.
  let waited = 0;
  const seams: PreparationSeams = {
    inFlight: network.inFlight,
    now: () => waited,
    sleep: async (ms) => {
      waited += ms;
      if (network.inFlight() === 0 && await time.grant(ms)) return;
      await new Promise((resolve) => setTimeout(resolve, ms));
    },
    scrollStep: async () => (await evaluate(STEP_EXPRESSION)) ?? { y: 0, height: 0, viewport: 0, atBottom: true },
    scrollToTop: async () => { await evaluate(TOP_EXPRESSION); },
  };
  const pauseTime = async (): Promise<TimePause> => {
    const paused = time.isPaused() ? { ok: true, error: null } : await time.pause();
    // Animations a script starts after the calming ran are held at rate 0; the document timeline stops with virtual time.
    const rate = await send("Animation.enable").then(() => send("Animation.setPlaybackRate", { playbackRate: 0 })).then(() => 0 as const, () => null);
    const randomSeeded = (await evaluate(RANDOM_SEEDED_EXPRESSION).catch(() => false)) === true;
    return { timePaused: paused.ok, timePauseError: paused.error, randomSeeded, animationRate: rate };
  };
  /** Grants the page `SETTLE_GRANT_MS` in chunks; a chunk with a request pending waits for it in wall time instead (capped). */
  const settleStartUp = async (): Promise<{ grantedMs: number }> => {
    let grantedMs = 0;
    const deadline = Date.now() + IDLE_MAX_MS * 2;
    while (grantedMs < SETTLE_GRANT_MS && Date.now() < deadline) {
      if (network.inFlight() > 0 || !(await time.grant(SETTLE_CHUNK_MS))) { await new Promise((resolve) => setTimeout(resolve, 50)); if (!time.isPaused()) break; continue; }
      grantedMs += SETTLE_CHUNK_MS;
    }
    return { grantedMs };
  };
  let closed = false;
  return {
    pauseTime,
    grant: time.grant,
    timeStats: () => time.stats,
    blocked: () => [...network.blocked()],
    async prepare() {
      const load = await time.settleLoad();
      const settle = await settleStartUp();
      const idle = await waitForNetworkIdle(seams, IDLE_QUIET_MS, IDLE_MAX_MS);
      const scroll = await scrollPass(seams);
      const idleAfter = await waitForNetworkIdle(seams, IDLE_QUIET_MS, IDLE_MAX_MS);
      const timePause = await pauseTime();
      diag.mark("frozenPage", {
        host, clock, storage: "empty", ...timePause,
        timePausedEarly: (await earlyPause).ok, loadBudgetExpired: load.expired, settleGrantedMs: settle.grantedMs,
        idle: { waitedMs: idle.waitedMs + idleAfter.waitedMs, timedOut: idle.timedOut || idleAfter.timedOut },
        scroll,
        blocked: summarizeBlocked(network.blocked()),
      });
    },
    async close() {
      if (closed) return;
      closed = true;
      diag.mark("frozenPageBlocked", summarizeBlocked(network.blocked()));
      diag.mark("frozenPageTime", { ...time.stats });
      session.close();
    },
  };
}
