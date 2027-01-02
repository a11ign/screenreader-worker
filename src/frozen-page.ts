/**
 * Frozen-page mode (A11-697): two captures of a frozen page must be identical.
 *
 * A capture request may carry `frozenPage`. With it the worker captures a page that is served from a frozen copy:
 * every request to any host but the page's own is blocked and recorded, the page's clock and randomness are fixed
 * before its first script runs, the profile is the empty one, and lazy content is brought in before the first read.
 * Without it nothing in this file runs, and a capture is what it always was.
 *
 * The pure half (validation, the launch switch, the block decision, the prelude, the record) is tested without a
 * browser; the guard session is tested against a real Chromium (`frozen-page-cdp.test.ts`).
 */

import { openCdpSocket } from "./cdp-calls.ts";
import { AFTER_SCROLL_MS, OPENING_MS, createTimerHold, setHoldingTimers, type HeldGuardSeams } from "./held-timers.ts";
import { pageClockSource } from "./page-clock.ts";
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

/** `holdTimers` is present only when true (A11-974): without it the value is what it always was. */
export type FrozenPage = { clock: string; holdTimers?: true };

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
  const { clock, holdTimers } = raw as { clock?: unknown; holdTimers?: unknown };
  if (holdTimers !== undefined && typeof holdTimers !== "boolean") throw new Error("frozenPage.holdTimers must be true or false");
  const held = holdTimers ? { holdTimers } : {};
  if (clock === undefined) return { clock: DEFAULT_FROZEN_CLOCK, ...held };
  if (typeof clock !== "string" || Number.isNaN(Date.parse(clock))) {
    throw new Error("frozenPage.clock must be an ISO-8601 instant, e.g. 2026-12-01T00:00:00.000Z");
  }
  return { clock: new Date(clock).toISOString(), ...held };
}

/**
 * The options a request's `frozenPage` adds. `reuseBrowser: false` changes nothing since A11-1046: every capture has a new
 * browser and profile, so none carries the earlier capture's storage. A frozen copy has no login, and a sign-in would
 * reach identity providers by design, so `auth` is refused beside it.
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
 * - `performance.now` is left alone (A11-697 plan, Key decisions).
 * - With `holdTimers`, timers, `Date` and `performance.now` run on the page's own clock instead (`page-clock.ts`).
 *
 * A string, because that is what `Page.addScriptToEvaluateOnNewDocument` takes and what a test runs in `node:vm`.
 */
export function preludeSource(clock: string, holdTimers = false): string {
  const held = holdTimers ? `${pageClockSource(clock)}\n` : "";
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
${held}${runawayIntervalRuleSource()}`;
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
  /** Network idle, a scroll pass, idle again; records the `frozenPage` mark. With a hold, moves the page's clock. */
  prepare: () => Promise<void>;
  /** Closes the session and records the whole capture's blocked list. Safe to call twice. */
  close: () => Promise<void>;
  blocked: () => BlockedRequest[];
};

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

/** The worker's own time, which a hold does not touch. */
const realClock = { now: () => Date.now(), sleep: (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)) };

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

type Send = (method: string, params?: object, sessionId?: string) => Promise<Untyped>;

/** A DevTools session on one socket: calls with replies, and every other message handed to `onEvent`. */
async function openSession(url: string, onEvent: (message: Untyped) => void): Promise<{ send: Send; close: () => void }> {
  const socket = openCdpSocket(url);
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
  const send: Send = (method, params = {}, sessionId) => new Promise((ok, fail) => {
    const id = nextId++;
    const timer = setTimeout(() => { pending.delete(id); fail(new Error(`CDP: no reply to ${method}`)); }, CALL_TIMEOUT_MS);
    pending.set(id, { ok: (v) => { clearTimeout(timer); ok(v); }, fail: (e) => { clearTimeout(timer); fail(e); } });
    socket.send(JSON.stringify(sessionId ? { id, method, params, sessionId } : { id, method, params }));
  });
  return { send, close: () => { try { socket.close(); } catch { /* already gone */ } } };
}

export type NavigationBlocked = { origin: string; path: string; frame: "top" | "frame" };
export type UnguardedTarget = { type: string; origin: string };
/** One document the main frame took, as `frozenPageBlocked` lists it (A11-943): never a query string. */
export type MainNavigation = { at: string; loaderId: string; origin: string; path: string };

/** Target types that run their own requests and are guarded: frames, and the three kinds of worker. */
const GUARDED_TARGET_TYPES = new Set(["iframe", "worker", "shared_worker", "service_worker"]);

/**
 * The main frame's documents (A11-943). A document that was replaced takes its unfinished requests with it: a reload
 * interrupted by a navigation reports no end for them, so they stayed in flight for ever and every later idle wait ran to
 * its limit. `forget` drops those of `sessionId` that are not the new document's.
 */
function watchDocuments(forget: (sessionId: string | undefined, loaderId: string) => void) {
  const navigations: MainNavigation[] = [];
  /** The main frame's id per session, so a blocked document says whether the top window tried to leave. */
  const topFrameId = new Map<string, string>();
  const topFrame = (sessionId: string | undefined, frameId: string) => { topFrameId.set(sessionId ?? "", frameId); };
  return {
    navigations: () => navigations,
    topFrame,
    isTop: (sessionId: string | undefined, frameId: unknown) => Boolean(frameId) && frameId === topFrameId.get(sessionId ?? ""),
    took: (frame: Untyped, sessionId?: string) => {
      if (!frame || frame.parentId) return;
      topFrame(sessionId, String(frame.id));
      const loaderId = String(frame.loaderId ?? "");
      forget(sessionId, loaderId);
      if (navigations.length >= BLOCKED_LIST_CAP) return;
      const { origin, path } = blockedRequestOf(String(frame.url ?? ""), "Document");
      navigations.push({ at: new Date().toISOString(), loaderId, origin, path });
    },
  };
}

type SeenRequest = { url: string; type: string; loaderId: string };

/** How long a request must have been in flight, when a whole idle wait runs out, to be taken for one that never ends. */
const ENDLESS_AFTER_MS = IDLE_MAX_MS / 2;

/** The requests each session has reported, and which of them are still in flight. */
export function requestBook(now: () => number = Date.now) {
  const known = new Map<string, SeenRequest & { sentAt: number }>();
  const inFlight = new Set<string>();
  /** Addresses a whole idle wait ran out on: the page is not waited for again for them in this capture. */
  const endless = new Set<string>();
  const keyOf = (sessionId: string | undefined, id: string) => `${sessionId ?? ""}:${id}`;
  /** Drop what matches from the in-flight set. */
  const drop = (matches: (key: string) => boolean) => { for (const key of inFlight) if (matches(key)) inFlight.delete(key); };
  const due = new Map<string, number>();
  const answers = answerClock(now);
  const silentCount = () => [...inFlight].filter((key) => answers.isSilent(key)).length;
  const end = (id: string, sessionId?: string): string => {
    const key = keyOf(sessionId, id);
    if (known.has(key)) inFlight.delete(key);
    else drop((other) => other.endsWith(`:${id}`));
    return key;
  };
  return {
    keyOf,
    seen: (key: string) => known.get(key),
    sent(key: string, request: SeenRequest) {
      known.set(key, { ...request, sentAt: now() });
      due.delete(key);
      answers.forget(key);
      if (isPartOfArriving(request) && !endless.has(request.url)) inFlight.add(key);
    },
    /**
     * A11-1046: a dedicated worker's own script is reported sent on the page's session and finished on the worker's, so
     * an end this session never sent is the end of that request. Matched on the session too, it stayed in flight for ever
     * and every idle wait of a page with a worker ran to its limit. A session that did send the id keeps its own.
     */
    ended: end,
    answered(id: string, headers: Record<string, unknown>, sessionId?: string) {
      const key = keyOf(sessionId, id);
      announceBody(due, key, headers);
      answers.heard(key, known.get(key));
    },
    received(id: string, bytes: number, sessionId?: string) {
      const key = keyOf(sessionId, id);
      answers.heard(key, known.get(key));
      if (isBodyComplete(due, key, bytes)) end(id, sessionId);
    },
    /** A document that was replaced takes its unfinished requests with it (A11-943). */
    forgetDocument(sessionId: string | undefined, loaderId: string) {
      drop((key) => key.startsWith(keyOf(sessionId, "")) && known.get(key)?.loaderId !== loaderId);
    },
    /** A target that went away takes its unfinished requests with it: none of them will ever report back. */
    forgetSession: (sessionId: string) => drop((key) => key.startsWith(`${sessionId}:`)),
    size: () => inFlight.size - silentCount(),
    unread: silentCount,
    /**
     * After a whole idle wait ran out: what has long been in flight is a poll or a stream, and holds no later wait. A fetch
     * silent for two quiet periods did not hold that wait, so its address is waited for when it is next asked for.
     */
    giveUp() {
      for (const key of inFlight) {
        const request = known.get(key);
        if (!request || now() - request.sentAt < ENDLESS_AFTER_MS || answers.isSilent(key, 2 * IDLE_QUIET_MS)) continue;
        endless.add(request.url);
        inFlight.delete(key);
      }
    },
  };
}

/**
 * A11-1277: Chromium reports no end for a `fetch` whose body the page does not read, so an answered one holds the idle
 * wait only while its answer still says something. Notes when, by the clock `now`, each one's headers or last body part
 * came: `isSilent` is never true of a request with no noted answer.
 */
function answerClock(now: typeof Date.now) {
  const heardAt = new Map<string, number>();
  return {
    heard: (key: string, request: SeenRequest | undefined) => { if (request?.type === "Fetch") heardAt.set(key, now()); },
    forget: (key: string) => { heardAt.delete(key); },
    isSilent: (key: string, quietMs = IDLE_QUIET_MS) => now() - (heardAt.get(key) ?? Infinity) >= quietMs,
  };
}

/**
 * Does `request`, once sent, say the page is still arriving? A stream stays open for as long as the page does, so it does
 * not. Nor does an address of `LOCAL_SCHEMES`, which needs no network: a `blob:` one of an ended worker is never
 * reported ended (A11-1245).
 */
function isPartOfArriving(request: SeenRequest) {
  return request.type !== "EventSource" && !LOCAL_SCHEMES.has(request.url.slice(0, request.url.indexOf(":") + 1));
}

/**
 * A11-1258: Chromium does not always report the end of a request whose whole body has come (a second, identical fetch
 * of 18170's, answered 412), so the answer's `Content-Length` says when it has. Notes in `due`, under the request's
 * `key`, the length its `headers` announce.
 */
function announceBody(due: Map<string, number>, key: string, headers: Record<string, unknown>) {
  const length = contentLengthOf(headers);
  if (length > 0) due.set(key, length);
}

/**
 * Counts `bytes` off what `due` says is still to come of the request `key`: true once nothing is. They are the bytes as
 * they came over the wire, so that a compressed body is measured against its compressed length.
 */
function isBodyComplete(due: Map<string, number>, key: string, bytes: number): boolean {
  const left = (due.get(key) ?? Infinity) - bytes;
  if (due.has(key)) due.set(key, left);
  return left <= 0;
}

/** The body length the answer's `headers` name, whatever their case; 0 where they name none. */
function contentLengthOf(headers: Record<string, unknown>): number {
  const named = Object.entries(headers).find(([name]) => name.toLowerCase() === "content-length");
  const length = Number(named?.[1]);
  return Number.isSafeInteger(length) ? length : 0;
}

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
  const requests = requestBook();
  const { keyOf } = requests;
  const documents = watchDocuments(requests.forgetDocument);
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
      requests.ended(String(p.networkId ?? p.requestId), sessionId); // a 204 navigation ends with no network event
      requests.ended(String(p.requestId), sessionId);
      if (navigationsBlocked.length < BLOCKED_LIST_CAP) navigationsBlocked.push({ origin, path, frame: documents.isTop(sessionId, p.frameId) ? "top" : "frame" });
      reply?.("Fetch.fulfillRequest", { requestId: p.requestId, responseCode: 204, responseHeaders: [] }, sessionId).catch(() => undefined);
      return;
    }
    reply?.("Fetch.failRequest", { requestId: p.requestId, errorReason: "BlockedByClient" }, sessionId).catch(() => undefined);
  };
  const failed = (p: Untyped, sessionId?: string) => {
    const key = requests.ended(p.requestId, sessionId);
    const request = requests.seen(key);
    const text = String(p.errorText ?? "");
    if (request && (text === "net::ERR_NAME_NOT_RESOLVED" || text === "net::ERR_BLOCKED_BY_CLIENT")) note(key, request.url, request.type);
  };
  const sent = (p: Untyped, sessionId?: string) => {
    requests.sent(keyOf(sessionId, p.requestId), { url: String(p.request?.url ?? ""), type: String(p.type ?? "Other"), loaderId: String(p.loaderId ?? "") });
  };
  const handlers: Record<string, (p: Untyped, sessionId?: string) => void> = {
    "Fetch.requestPaused": paused,
    "Network.requestWillBeSent": sent,
    "Network.responseReceived": (p, sessionId) => { requests.answered(p.requestId, p.response?.headers ?? {}, sessionId); },
    "Network.dataReceived": (p, sessionId) => { requests.received(p.requestId, Number(p.encodedDataLength), sessionId); },
    "Network.loadingFinished": (p, sessionId) => { requests.ended(p.requestId, sessionId); },
    "Network.loadingFailed": failed,
    "Page.frameNavigated": (p, sessionId) => documents.took(p.frame, sessionId),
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
    forgetSession: requests.forgetSession,
    /** The page's main frame, known before its first navigation. */
    topFrame: documents.topFrame,
    handle: (message: Untyped) => handlers[message.method]?.(message.params ?? {}, message.sessionId),
    blocked: () => blocked,
    navigationsBlocked: () => navigationsBlocked,
    navigations: documents.navigations,
    inFlight: requests.size,
    unread: requests.unread,
    giveUpOnInFlight: requests.giveUp,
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

/** One whole idle wait; what outlasted it is not waited for again in this capture (A11-1046). */
async function wholeIdleWait(seams: PreparationSeams, giveUp: () => void): Promise<IdleResult> {
  const result = await waitForNetworkIdle(seams, IDLE_QUIET_MS, IDLE_MAX_MS);
  if (result.timedOut) giveUp();
  return result;
}

/**
 * Opens the guard on the page target, BEFORE any navigation: the prelude is registered for new documents, every
 * request is paused and either continued or failed, and the network is watched for what was blocked and what is in
 * flight. The socket stays open for the capture.
 */
export async function openFrozenGuard({ port, host, clock, holdTimers = false, diag }: { port: number; host: string; clock: string; holdTimers?: boolean; diag: Marker }): Promise<FrozenGuard> {
  const network = watchNetwork(host);
  let held: ReturnType<typeof createTimerHold> | null = null;
  let targets: ReturnType<typeof guardTargets> | null = null;
  const session = await openSession(await pageSocketUrl(port), (message) => {
    network.handle(message);
    targets?.handle(message);
    held?.handle(message);
  });
  const { send } = session;
  network.answerThrough(send);
  try {
    await send("Page.enable");
    if (holdTimers) held = createTimerHold({ send, ...realClock });
    await held?.install();
    await send("Page.addScriptToEvaluateOnNewDocument", { source: preludeSource(clock, holdTimers) });
    network.topFrame(undefined, String((await send("Page.getFrameTree")).frameTree?.frame?.id ?? ""));
    targets = guardTargets(send, network, host);
    await targets.start();
    await send("Network.enable");
    await send("Fetch.enable", { patterns: [{ urlPattern: "*" }] });
  } catch (error) {
    setHoldingTimers(false);
    session.close();
    throw error;
  }
  diag.mark("frozenPageGuard", { host, clock });
  const guardRecord = () => ({
    ...summarizeBlocked(network.blocked()),
    targets: targets!.targets(),
    navigationsBlocked: network.navigationsBlocked(),
    unguardedTargets: targets!.unguarded(),
    navigations: network.navigations(),
  });
  const evaluate = async (expression: string) => (await send("Runtime.evaluate", { expression, returnByValue: true })).result?.value;
  const seams: PreparationSeams = {
    inFlight: network.inFlight,
    ...realClock,
    scrollStep: async () => (await evaluate(STEP_EXPRESSION)) ?? { y: 0, height: 0, viewport: 0, atBottom: true },
    scrollToTop: async () => { await evaluate(TOP_EXPRESSION); },
  };
  const heldSeams: HeldGuardSeams = { ...seams, send, targetsByType: () => targets!.targets().byType, mark: diag.mark };
  let closed = false;
  return {
    blocked: () => [...network.blocked()],
    async prepare() {
      const idle = await wholeIdleWait(seams, network.giveUpOnInFlight);
      // An answer to what a timer asked for lands at the same page time, whatever the machine.
      const settled = () => waitForNetworkIdle(seams, SCROLL_STEP_QUIET_MS, SCROLL_STEP_IDLE_MAX_MS);
      await held?.clock.openingMove(OPENING_MS, settled);
      const scroll = await scrollPass(seams);
      const idleAfter = await wholeIdleWait(seams, network.giveUpOnInFlight);
      const unread = network.unread();
      diag.mark("frozenPage", {
        host, clock, storage: "empty",
        idle: { waitedMs: idle.waitedMs + idleAfter.waitedMs, timedOut: idle.timedOut || idleAfter.timedOut, ...(unread > 0 && { unread }) },
        scroll,
        blocked: summarizeBlocked(network.blocked()),
        targets: targets!.targets(), navigationsBlocked: network.navigationsBlocked(), unguardedTargets: targets!.unguarded(),
      });
      await held?.clock.openingMove(OPENING_MS + AFTER_SCROLL_MS, settled);
      await held?.clock.startWatching();
    },
    async close() {
      if (closed) return;
      closed = true;
      await held?.writeMark(heldSeams);
      diag.mark("frozenPageBlocked", guardRecord());
      session.close();
    },
  };
}
