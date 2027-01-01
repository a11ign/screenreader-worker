/**
 * The clock of a held page (A11-985), as page source. `setTimeout`, `setInterval`, `requestAnimationFrame`, `Date`,
 * `performance.now` and `Event.timeStamp` read one page clock that stands still until the worker moves it, so two
 * readers of different speed meet the same page at the same input. The browser itself is never paused: its frames,
 * layout, network and accessibility tree go on in real time (virtual time did not survive NVDA, A11-707).
 *
 * A string in parts that share one function's scope, for `Page.addScriptToEvaluateOnNewDocument`.
 */

import { CALM_STYLE_ID } from "./clean-capture.ts";

/** How many waiting delays and changes a document's record lists; the counts beside them are whole. */
export const HELD_LIST_CAP = 20;
/** A move runs this much page time, then waits for a real frame (hidden: one real task), so observers keep up. */
export const SLICE_MS = 100;
/** The longest wait for that frame: a window that does not paint has none, and nor has a frame that is not rendered. */
const FRAME_WAIT_MAX_MS = 100;
/** A change this soon (real time) after a trusted input answers it. */
const INPUT_ANSWER_MS = 1_000;
/** The events of one action with no key down (a focus, its click, its input) arrive this close together (real time). */
const ONE_ACTION_MS = 50;
/** What an interval turn costs at least, and what one animation frame lasts. */
const MIN_INTERVAL_MS = 4;
const FRAME_MS = 16;
/** A script that reads a standing clock this many times is spinning on it, and gets one more millisecond. */
const SPIN_READS = 1_000;
/** Over this many frame callbacks waiting at once, a document's have piled up: a move that does not end is theirs. */
export const FRAMES_PILED_OVER = 1_000;
/** How many of one frame's callbacks run in one real task. */
export const FRAME_CALLBACKS_PER_TASK = 1_000;
/** The longest a move waits for a media load to end, in real time. */
export const MEDIA_WAIT_MAX_MS = 1_000;

/** The function each document reports through (`Runtime.addBinding`). */
export const HELD_BINDING = "__a11yHeldReport";
/** Where the page keeps the real timers, the move and the change watch. */
export const PAGE_KEY = "__a11yHeld";

export const TIMER_NAMES = ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "requestAnimationFrame", "cancelAnimationFrame"];

/** The real timers and `performance`, then the page's own clock and what reads it. */
const clockSource = (clock: string) => `  const real = {};
  for (const name of ${JSON.stringify(TIMER_NAMES)}) if (typeof globalThis[name] === "function") real[name] = globalThis[name].bind(globalThis);
  const realNow = performance.now.bind(performance);
  // The browser's own answer: a page that redefines 'document.hidden' cannot change a move.
  const hiddenOf = Object.getOwnPropertyDescriptor(Document.prototype, "hidden").get;
  const hidden = () => hiddenOf.call(document);
  real.performance = {
    now: realNow, timeOrigin: performance.timeOrigin,
    getEntriesByType: performance.getEntriesByType.bind(performance), getEntriesByName: performance.getEntriesByName.bind(performance),
  };
  const send = (message) => { try { globalThis[${JSON.stringify(HELD_BINDING)}](JSON.stringify(message)); } catch (error) { void error; } };
  let now = 0, spun = 0, lastRead = -1, reads = 0;
  const read = () => {
    if (now !== lastRead) { lastRead = now; reads = 0; } else if (++reads >= ${SPIN_READS}) { now += 1; spun += 1; }
    return now;
  };
  Object.defineProperty(performance, "now", { value: read, configurable: true, writable: true });
  const BaseDate = Date;
  const base = BaseDate.parse(${JSON.stringify(clock)});
  const dateNow = () => base + read();
  globalThis.Date = new Proxy(BaseDate, {
    construct: (target, args, newTarget) => Reflect.construct(target, args.length ? args : [dateNow()], newTarget),
    apply: () => new BaseDate(dateNow()).toString(),
    get: (target, key, receiver) => key === "now" ? dateNow : Reflect.get(target, key, receiver),
  });
  const stampOf = Object.getOwnPropertyDescriptor(Event.prototype, "timeStamp");
  const stamps = new WeakMap();
  Object.defineProperty(Event.prototype, "timeStamp", { configurable: true, enumerable: true, get() {
    stampOf.get.call(this);
    if (!stamps.has(this)) stamps.set(this, read());
    return stamps.get(this);
  } });
`;

/** The page's timers, kept on the page's clock, and the one runner that calls them. */
const TIMERS_SOURCE = `  const waiting = new Map();
  let nextId = 1, running = false, executing = false, pumping = false;
  // The browser's own events are nobody's callback, even when they come between a callback and its real task.
  for (const type of ["DOMContentLoaded", "load", "scroll"]) addEventListener(type, () => { if (!executing) running = false; }, true);
  const channel = new MessageChannel();
  let taskDone = () => {};
  channel.port1.onmessage = () => taskDone();
  // A real task after each callback, so the promises it resolved have settled before the next one.
  const realTask = () => new Promise((resolve) => { taskDone = resolve; channel.port2.postMessage(0); });
  let last = Promise.resolve();
  const exclusively = (work) => { const result = last.then(work); last = result.catch(() => {}); return result; };
  const earliest = (edge) => {
    let found = null;
    for (const timer of waiting.values()) {
      if (timer.due <= edge && (!found || timer.due < found.due || (timer.due === found.due && timer.id < found.id))) found = timer;
    }
    return found;
  };
  // How many of the waiting are frame callbacks; the worker is told each time they pass the limit, either way.
  let frames = 0;
  const countFrames = (by) => {
    const piled = frames > ${FRAMES_PILED_OVER};
    frames += by;
    if (piled !== frames > ${FRAMES_PILED_OVER}) send({ kind: "frames", piled: !piled });
  };
  const drop = (id) => {
    if (waiting.get(id)?.type === "frameLoops") countFrames(-1);
    waiting.delete(id);
  };
  const call = (callback) => {
    running = executing = true;
    try {
      callback();
    } catch (error) {
      reportError(error);
    } finally {
      executing = false;
    }
  };
  const afterCallbacks = async () => {
    await realTask();
    running = false;
  };
  const run = async (timer) => {
    if (timer.every) timer.due += timer.every; else drop(timer.id);
    call(() => {
      if (typeof timer.handler === "function") timer.handler.apply(globalThis, timer.args);
      else (0, eval)(String(timer.handler));
    });
    await afterCallbacks();
  };
  // A frame's callbacks (A11-1251), as Chromium's 'ExecuteFrameCallbacks' runs them: those due, in one pass, in the order
  // asked, with one timestamp; what is asked for meanwhile waits for the next frame. Each has a listener's turn of one
  // message, for the browser settles its promises before the next listener. The listeners are a fixed set: Chromium
  // compares a new one with all before it. A longer frame goes on in the next message.
  let frameTurn = () => false;
  const frameChannel = new MessageChannel();
  for (let turn = 1; turn <= ${FRAME_CALLBACKS_PER_TASK}; turn++) frameChannel.port1.addEventListener("message", (event) => {
    if (!frameTurn(turn === ${FRAME_CALLBACKS_PER_TASK})) event.stopImmediatePropagation();
  });
  frameChannel.port1.start();
  const isFrame = (timer) => timer.type === "frameLoops";
  const dueNow = () => [...waiting.values()].filter((timer) => timer.due <= now).sort((a, b) => a.due - b.due || a.id - b.id);
  // Answers whether the frame ran to its end: 'late' stops it, and what has not run goes on waiting.
  const runFrame = async (callbacks, { late = () => false, before = () => {} } = {}) => {
    const at = now;
    let next = 0, firstOfTask = true;
    const ran = await new Promise((resolve) => {
      frameTurn = (lastOfTask) => {
        while (next < callbacks.length && !waiting.has(callbacks[next].id)) next++;
        if (next === callbacks.length || late()) { resolve(next === callbacks.length); return false; }
        const { id, handler } = callbacks[next++];
        before(firstOfTask);
        firstOfTask = lastOfTask;
        drop(id);
        call(() => handler.call(globalThis, at));
        if (lastOfTask) frameChannel.port2.postMessage(0);
        return true;
      };
      frameChannel.port2.postMessage(0);
    });
    await afterCallbacks();
    return ran;
  };
  // What is due without the clock moving: a zero delay, also while the page loads, and before it whatever else is due.
  // Only what is due when it starts: on a page that spins on the clock more falls due as it runs, and a run that never
  // ended would hold every move behind it.
  const pump = () => exclusively(async () => {
    pumping = false;
    const due = dueNow();
    for (const timer of due) {
      if (waiting.has(timer.id)) await (isFrame(timer) ? runFrame(due.filter(isFrame)) : run(timer));
    }
  });
  const add = (type, delay, handler, args, every) => {
    const id = nextId++;
    waiting.set(id, { id, type, delay, due: now + delay, handler, args, every });
    if (type === "frameLoops") countFrames(1);
    if (delay === 0 && !pumping) { pumping = true; real.setTimeout(pump, 0); }
    return id;
  };
  // As the browser reads a delay: a 32-bit integer, so \`Infinity\` and 3e9 fire at once.
  const delayOf = (delay) => Math.max(0, Number(delay) | 0);
  globalThis.setTimeout = (handler, delay, ...rest) => running
    ? add("chains", Math.max(delayOf(delay), 1), handler, rest)
    : add("timeouts", delayOf(delay), handler, rest);
  globalThis.setInterval = (handler, delay, ...rest) => {
    const every = Math.max(delayOf(delay), ${MIN_INTERVAL_MS});
    return add("intervals", every, handler, rest, every);
  };
  // One id space, and either call stops either kind.
  globalThis.clearTimeout = globalThis.clearInterval = (id) => { drop(Number(id)); };
  if (real.requestAnimationFrame) {
    globalThis.requestAnimationFrame = (handler) => typeof handler !== "function"
      ? real.requestAnimationFrame(handler)
      : add("frameLoops", (Math.floor(now / ${FRAME_MS}) + 1) * ${FRAME_MS} - now, handler, []);
    globalThis.cancelAnimationFrame = (id) => { drop(Number(id)); };
  }
`;

/**
 * A page acts on a media load's end, which comes in real time, while its timers run on the held clock: which is first
 * would differ from reading to reading. So the clock does not pass a load that is under way (A11-1251).
 */
const MEDIA_SOURCE = `  const loading = new Set(), ended = new WeakSet(), givenUp = new WeakSet(), deadlines = new WeakMap();
  let loadEnded = () => {};
  const isMedia = (node) => Boolean(globalThis.HTMLMediaElement) && node instanceof HTMLMediaElement;
  addEventListener("loadstart", (event) => {
    if (!isMedia(event.target)) return;
    ended.delete(event.target);
    loading.add(event.target);
  }, true);
  const endLoad = (media) => {
    ended.add(media);
    loading.delete(media);
    loadEnded();
  };
  // 'suspend' is an end only where no data follows it: Chromium also sends it before the data of a file it has whole.
  const rests = (media) => media.readyState > 0 || media.preload === "none";
  // The browser's event and not 'networkState', which changes before the page hears of it. A load whose last 'source'
  // child fails ends on that child, and leaves the element at NETWORK_NO_SOURCE.
  for (const type of ["error", "abort", "emptied", "suspend", "loadeddata"]) addEventListener(type, ({ target }) => {
    if (isMedia(target)) {
      if (type === "suspend" && !rests(target)) return;
      // Only a load that got somewhere earns the next one a new limit: a page that retries a failing one has one.
      if (type === "suspend" || type === "loadeddata") { deadlines.delete(target); givenUp.delete(target); }
      endLoad(target);
    } else if (isMedia(target.parentNode) && target.localName === "source" && target.parentNode.networkState === 3) {
      endLoad(target.parentNode);
    }
  }, true);
  const loadsUnderWay = () => {
    // 'loadstart' is a task of its own, which may not have run yet.
    for (const media of document.querySelectorAll?.("video, audio") ?? []) {
      if (media.networkState === 2 && !ended.has(media)) loading.add(media);
    }
    return [...loading].filter((media) => media.isConnected && !givenUp.has(media));
  };
  const endOrDeadline = (ms) => new Promise((resolve) => {
    const guard = real.setTimeout(resolve, ms);
    loadEnded = () => { real.clearTimeout(guard); resolve(); };
  });
  // Waits for what is under way, each load up to its limit, and answers whether there was anything to wait for.
  const mediaLoads = async (late) => {
    let waited = false;
    for (let loads; !late() && (loads = loadsUnderWay()).length > 0;) {
      waited = true;
      for (const media of loads) if (!deadlines.has(media)) deadlines.set(media, realNow() + ${MEDIA_WAIT_MAX_MS});
      const over = loads.filter((media) => deadlines.get(media) <= realNow());
      for (const media of over) {
        givenUp.add(media);
        send({ kind: "mediaGivenUp" });
      }
      if (over.length) continue;
      await endOrDeadline(Math.min(...loads.map((media) => deadlines.get(media))) - realNow());
      // The page's own listeners for the event that ended it come after ours, in the same task.
      await realTask();
    }
    return waited;
  };
`;

/**
 * What an input is: one keydown with all it causes until its keyup, or a click, input or focus with no key down.
 * A modifier alone is none, and nor is a focus the page made.
 */
const INPUT_SOURCE = `  let keyDown = null, lastInput = -Infinity, focusing = 0, action = null, lastFocused = null;
  const ownFocus = (owner, name) => {
    const original = owner && owner.prototype[name];
    if (original) owner.prototype[name] = function (...args) {
      focusing++;
      try { return original.apply(this, args); } finally { focusing--; }
    };
  };
  ownFocus(globalThis.HTMLElement, "focus");
  ownFocus(globalThis.SVGElement, "focus");
  ownFocus(globalThis.HTMLDialogElement, "show");
  ownFocus(globalThis.HTMLDialogElement, "showModal");
  // A focus the page made: by a method above, or before anything was pressed, while it loads or by \`autofocus\`.
  const pageFocused = (target) => focusing > 0
    || (lastInput === -Infinity && (document.readyState !== "complete" || target.autofocus === true));
  const MODIFIERS = ["Shift", "Control", "Alt", "Meta"];
  const input = (activation) => { lastInput = realNow(); send({ kind: "input", activation }); };
  // In a field a space is a character; anywhere else it presses something.
  const typesText = (el) => el && (el.isContentEditable === true || el.localName === "textarea"
    || (el.localName === "input" && !["button", "submit", "reset", "checkbox", "radio", "image"].includes(el.type)));
  addEventListener("keydown", (event) => {
    if (!event.isTrusted || event.repeat || MODIFIERS.includes(event.key)) return;
    keyDown = { code: event.code };
    action = null;
    input(event.key === "Enter" || event.key === "Escape" || (event.key === " " && !typesText(event.composedPath()[0])));
  }, true);
  // Space clicks in the keyup's own default action, so the key is let go a task later.
  addEventListener("keyup", (event) => {
    const released = keyDown;
    if (event.isTrusted && released && released.code === event.code) real.setTimeout(() => { if (keyDown === released) keyDown = null; }, 0);
  }, true);
  addEventListener("blur", (event) => { if (event.target === globalThis) keyDown = null; });
  const withoutKey = (activation) => {
    if (!action) {
      action = { activation };
      real.setTimeout(() => { action = null; }, ${ONE_ACTION_MS});
      input(activation);
    } else if (activation && !action.activation) {
      action.activation = true;
      send({ kind: "activated" });
    }
  };
  for (const type of ["click", "input", "focusin"]) addEventListener(type, (event) => {
    if (!event.isTrusted) return;
    // A window that is activated again focuses the element that had the focus: nothing was done to the page.
    const refocused = type === "focusin" && event.target === lastFocused;
    if (type === "focusin") lastFocused = event.target;
    if (refocused || keyDown || (type === "focusin" && pageFocused(event.target))) return;
    // A script cannot make a trusted click, but in a timer's own callback it can cause these two.
    if (type !== "click" && running) return;
    withoutKey(type !== "focusin");
  }, true);
`;

/** What changes after the wait. No page text: a kind, an element's name and whether text changed. */
const CHANGES_SOURCE = `  let heldAt = null, movingForInput = false, observer = null;
  const listed = { unprompted: 0, afterInput: 0 };
  const elementName = (node) => {
    const el = node.nodeType === 1 ? node : node.parentElement;
    if (!el) return "#document";
    const classes = (Element.prototype.getAttribute.call(el, "class") || "").trim();
    return (el.localName + (el.id ? "#" + el.id : "") + (classes ? "." + classes.split(/\\s+/).join(".") : "")).slice(0, 80);
  };
  const isCalming = (record) => record.target.id === ${JSON.stringify(CALM_STYLE_ID)}
    || [...record.addedNodes].some((node) => node.id === ${JSON.stringify(CALM_STYLE_ID)});
  const changedText = (record) => record.type === "characterData"
    || [...record.addedNodes, ...record.removedNodes].some((node) => (node.textContent || "").trim() !== "");
  // A node put in and taken out again before anyone could read it (the worker's focus anchor is one) changed nothing.
  const passing = (records) => {
    const added = new Set(records.flatMap((record) => [...record.addedNodes]));
    const gone = new Set(records.flatMap((record) => [...record.removedNodes]).filter((node) => added.has(node) && !node.isConnected));
    return (record) => {
      const nodes = [...record.addedNodes, ...record.removedNodes];
      return nodes.length > 0 && nodes.every((node) => gone.has(node));
    };
  };
  const onChanges = (records) => {
    const passed = passing(records);
    const own = records.filter((record) => !isCalming(record) && !passed(record));
    if (!own.length) return;
    const bucket = movingForInput || realNow() - lastInput < ${INPUT_ANSWER_MS} ? "afterInput" : "unprompted";
    const msAfterHold = Math.round(realNow() - heldAt);
    const first = own.slice(0, ${HELD_LIST_CAP} - listed[bucket]).map((record) => ({
      msAfterHold, kind: record.type, element: elementName(record.target), text: record.type !== "attributes" && changedText(record),
      ...(record.attributeName ? { attribute: record.attributeName } : {}),
    }));
    listed[bucket] += first.length;
    send({ kind: "changed", bucket, count: own.length, first });
  };
`;

/** The move, and what the worker asks the document. */
const MOVE_SOURCE = `  // An animation with an end is put there, so \`animationend\` fires; an endless one stands at the page's clock.
  const settleAnimations = () => {
    for (const animation of document.getAnimations()) {
      try {
        if (Number.isFinite(animation.effect.getComputedTiming().endTime)) {
          if (animation.playState !== "finished") animation.finish();
        } else {
          animation.pause();
          animation.currentTime = now;
        }
      } catch (error) { void error; }
    }
  };
  // A hidden page has no frames, and the browser runs its timers about once a second: there, one real task is the wait.
  // A frame Chromium does not render has none either and is not 'hidden' (A11-1104): found by a frame that did not come
  // within the guard, and believed until the one asked for does. The guard counts tasks of a channel of its own, which
  // Chromium does not throttle there as it does a timer.
  let endFrame = () => {}, frameless = false, waited = () => {};
  const guard = new MessageChannel();
  guard.port1.onmessage = () => waited();
  const realFrame = () => hidden() || frameless ? realTask() : new Promise((resolve) => {
    const since = realNow();
    let over = false, framed = false;
    const done = () => { over = true; resolve(); };
    endFrame = done;
    real.requestAnimationFrame(() => { framed = true; frameless = false; real.setTimeout(done, 0); });
    waited = () => {
      if (over || framed) return;
      if (realNow() - since < ${FRAME_WAIT_MAX_MS}) guard.port2.postMessage(0);
      else { frameless = true; done(); }
    };
    guard.port2.postMessage(0);
  });
  addEventListener("visibilitychange", () => {
    // Hidden with a frame under way: that frame never comes.
    if (hidden()) endFrame();
    send({ kind: "visibility", hidden: hidden() });
  }, true);
  const waitingNow = () => {
    const counts = { intervals: 0, chains: 0, frameLoops: 0, timeouts: 0, delays: [] };
    for (const timer of waiting.values()) {
      counts[timer.type] += 1;
      if (timer.type !== "frameLoops" && counts.delays.length < ${HELD_LIST_CAP}) counts.delays.push(timer.delay);
    }
    return { waiting: counts, spunMs: spun };
  };
  // A document whose scripts cannot run (a sandboxed frame without 'allow-scripts') can be asked, but none of its
  // callbacks is ever called, so a move there would never answer (A11-1104). Dispatch is synchronous and touches no DOM.
  const Target = EventTarget, Probe = Event, listen = EventTarget.prototype.addEventListener, dispatch = EventTarget.prototype.dispatchEvent;
  const scriptsRun = () => {
    let ran = false;
    const target = new Target();
    listen.call(target, "probe", () => { ran = true; });
    dispatch.call(target, new Probe("probe"));
    return ran;
  };
  const advance = (ms, ceilingMs, forInput) => exclusively(async () => {
    const from = now, end = from + ms, started = realNow();
    const ended = (ceiling) => ({ ceiling, movedMs: ceiling ? now - from : ms, ...waitingNow() });
    movingForInput = forInput;
    // The worker counts from these, not from the answer: a document replaced during the move never gives one (A11-1012).
    // Sent before each callback, so what the page shows after a callback is never ahead of what the worker was told.
    let told = from, callbacks = 0;
    const late = () => realNow() - started > ceilingMs;
    const tell = () => {
      const at = Math.min(now, end), ran = forInput ? callbacks : 0;
      if (at === told && !ran) return;
      send({ kind: "moved", ms: at - told, ran });
      told = at;
      callbacks = 0;
    };
    const count = () => { callbacks += 1; tell(); };
    // A frame's are told once for each of its tasks: a report for each of 50,000 would hold back the move's answer.
    const countInFrame = (firstOfTask) => {
      callbacks += 1;
      if (firstOfTask) tell();
    };
    // Runs what falls due up to 'edge'; 'false' at the move's ceiling.
    const runUpTo = async (edge) => {
      for (;;) {
        const timer = earliest(edge);
        // What a load's end makes the page do may fall due first, so the next is picked again.
        if ((timer ? timer.due : edge) > now && await mediaLoads(late) && !late()) continue;
        if (!timer) return true;
        if (late()) return false;
        now = Math.max(now, timer.due);
        if (isFrame(timer)) {
          const ran = await runFrame(dueNow().filter(isFrame), { late, before: countInFrame });
          tell();
          if (!ran) return false;
        } else {
          count();
          await run(timer);
        }
      }
    };
    try {
      if (!scriptsRun()) {
        now = end;
        tell();
        settleAnimations(); // CSS animates without scripts
        return ended(false);
      }
      for (let edge = Math.min(end, from + ${SLICE_MS}); ; edge = Math.min(end, edge + ${SLICE_MS})) {
        if (!await runUpTo(edge)) return ended(true);
        now = Math.max(now, edge);
        tell();
        settleAnimations();
        await realFrame();
        if (edge >= end) return ended(false);
      }
    } finally {
      movingForInput = false;
    }
  });
  Object.defineProperty(globalThis, ${JSON.stringify(PAGE_KEY)}, { value: {
    real,
    advance,
    waiting: waitingNow,
    // \`again\`: the preparation has ended, and what it caused is not the page's own doing (A11-1104).
    watch: (again) => {
      if (heldAt !== null && !again) return;
      if (!observer) {
        observer = new MutationObserver(onChanges);
        observer.observe(document, { subtree: true, childList: true, attributes: true, characterData: true });
      }
      heldAt = realNow();
      listed.unprompted = 0;
      send({ kind: "watching" });
    },
  } });
  send({ kind: "document", origin: location.origin, path: location.pathname, hidden: hidden() });
  addEventListener("load", () => send({ kind: "loaded" }), { once: true });
`;

/** Runs in every new document, BEFORE the runaway-interval rule wraps the timers, so that rule still sees the page's own callbacks. */
export function pageClockSource(clock: string): string {
  return `(() => {
${clockSource(clock)}${TIMERS_SOURCE}${MEDIA_SOURCE}${INPUT_SOURCE}${CHANGES_SOURCE}${MOVE_SOURCE}})();`;
}
