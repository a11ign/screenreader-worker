/** The wait's own code, run over a clock that only moves when the next timer is due. Not a test, and not deployed. */
import type { RestedSize } from "./capture-window.types.ts";
import type {
  Asked, DevelopmentToolsPlan, DevelopmentToolsRun, DevelopmentToolsSeen, Due, FakeTimers, FakeWindow, HasEnded, Listener, NoteSize, Rested, Timer, UseDevelopmentTools,
} from "./capture-window-stand-in.types.ts";

/**
 * Run `expression` in a window that is resized at each of `resizesAtMs`.
 *
 * @param expression the wait, as the holding page is given it
 * @param resizesAtMs when a `resize` comes
 */
export async function restingWindow(expression: string, resizesAtMs: readonly number[]): Promise<Rested> {
  const timers = fakeTimers();
  const window = fakeWindow();
  for (const at of resizesAtMs) timers.set(() => resize(window), at);
  const run = new Function("window", "setTimeout", "clearTimeout", `return ${expression}`);
  const ended: Rested[] = [];
  const done = noteEnd(run(window, timers.set, timers.clear) as Promise<RestedSize>, (size) => {
    ended.push({ ...size, atMs: timers.now(), listening: window.listeners.size });
  });
  await runUntil(() => ended.length > 0, timers, done);
  return ended[0] as Rested;
}

async function runUntil(hasEnded: HasEnded, timers: FakeTimers, done: Promise<void>) {
  while (!hasEnded()) {
    timers.runNext();
    await Promise.race([done, Promise.resolve()]);
  }
}

async function noteEnd(resting: Promise<RestedSize>, note: NoteSize) {
  note(await resting);
}

function resize(window: FakeWindow) {
  Object.assign(window, { innerHeight: window.innerHeight + 1 });
  for (const listener of window.listeners) listener();
}

function fakeWindow(): FakeWindow {
  const listeners = new Set<Listener>();
  return {
    innerWidth: 1896,
    innerHeight: 954,
    listeners,
    addEventListener: (_, listener) => { listeners.add(listener); },
    removeEventListener: (_, listener) => { listeners.delete(listener); },
  };
}

function fakeTimers(): FakeTimers {
  const due: Due = { timers: new Map<number, Timer>(), now: 0, nextId: 0 };
  return {
    now: () => due.now,
    set: (run, ms) => { due.nextId += 1; due.timers.set(due.nextId, { at: due.now + ms, run }); return due.nextId; },
    clear: (id) => { due.timers.delete(id); },
    runNext: () => runEarliest(due),
  };
}

function runEarliest(due: Due) {
  const next = takeEarliest(due.timers);
  Object.assign(due, { now: next.at });
  next.run();
}

function takeEarliest(due: Map<number, Timer>): Timer {
  let earliest: [number, Timer] | null = null;
  for (const entry of due) if (earliest === null || entry[1].at < earliest[1].at) earliest = entry;
  if (earliest === null) throw new Error("no timer is due, so the wait never ends");
  due.delete(earliest[0]);
  return earliest[1];
}

/** A look past this one finds the page loaded, so a wait with no guard ends and fails its test instead of hanging. */
const LAST_LOOK = 50;

/**
 * Run `use` against a stand-in DevTools port, whose tab finds its page loaded at look number `loadedAtLook`.
 *
 * @param plan where the tab is, when it is loaded, and how far each look moves the clock
 * @param use what to do while the stand-in is up
 */
export async function withDevelopmentTools(plan: DevelopmentToolsPlan, use: UseDevelopmentTools) {
  const seen: DevelopmentToolsSeen = { looks: 0, navigations: [], now: 0 };
  const restore = standIn({ ...plan, seen });
  try {
    await use(seen);
  } finally {
    restore();
  }
}

function standIn(run: DevelopmentToolsRun) {
  const saved = { fetch, WebSocket, now: Date.now };
  Object.assign(globalThis, { fetch: async (url: string) => Response.json(listing(url)), WebSocket: fakeSocket(run) });
  Object.assign(Date, { now: () => run.seen.now });
  return () => {
    Object.assign(globalThis, { fetch: saved.fetch, WebSocket: saved.WebSocket });
    Object.assign(Date, { now: saved.now });
  };
}

function listing(url: string) {
  const webSocketDebuggerUrl = "ws://stand-in";
  if (url.endsWith("/json/version")) return { webSocketDebuggerUrl };
  return [{ type: "page", id: "page", url: "about:blank", webSocketDebuggerUrl }];
}

function fakeSocket(run: DevelopmentToolsRun) {
  return class extends EventTarget {
    constructor() {
      super();
      queueMicrotask(() => this.dispatchEvent(new Event("open")));
    }
    send(text: string) { reply(this, run, JSON.parse(text) as Asked); }
    close() { this.dispatchEvent(new Event("close")); }
  };
}

function reply(socket: EventTarget, run: DevelopmentToolsRun, asked: Asked) {
  const data = JSON.stringify({ id: asked.id, result: answerTo(run, asked) });
  queueMicrotask(() => socket.dispatchEvent(new MessageEvent("message", { data })));
}

function answerTo(run: DevelopmentToolsRun, { method, params }: Asked) {
  if (method === "Browser.getWindowForTarget") return { windowId: 1 };
  if (method === "Page.navigate") run.seen.navigations.push(params.url ?? "");
  if (method !== "Runtime.evaluate") return {};
  return { result: { value: params.expression === "location.href" ? run.href : look(run) } };
}

function look({ seen, loadedAtLook, msPerLook }: DevelopmentToolsRun) {
  Object.assign(seen, { looks: seen.looks + 1, now: seen.now + msPerLook });
  return seen.looks >= loadedAtLook || seen.looks > LAST_LOOK;
}
