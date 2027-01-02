/** The wait's own code, run over a clock that only moves when the next timer is due. Not a test, and not deployed. */
import type { RestedSize } from "./capture-window.types.ts";
import type { Due, FakeTimers, FakeWindow, HasEnded, Listener, NoteSize, Rested, Timer } from "./capture-window-stand-in.types.ts";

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
