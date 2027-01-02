/**
 * The page-side watch for a dialog that opens or closes DURING a capture (A11-743), and the pure step that turns its log into
 * `DialogEvent`s (`capture-events.ts`). Built like the focus event log in `browser-session.ts`: installed once, read once at the end.
 * A native `alert`/`confirm` is not in the DOM and is never seen here (A11-737 fails the capture for it).
 */
import type { DialogEvent, DialogTrigger } from "./capture-events.ts";

/** A page that opens and closes a dialog in a loop must not fill the record. */
export const DIALOG_EVENT_LIMIT = 50;
/** The page-side log's own cap, so a looping page cannot grow the renderer. */
const PAGE_LOG_LIMIT = 500;
/** An input this close before a dialog appears is the guess for its trigger. */
export const TRIGGER_WINDOW_MS = 250;
/** A11-969: how far back an opened dialog's entry looks for scrolls, and how many it keeps, the newest. */
export const SCROLL_LOG_MS = 2_000;
export const SCROLL_LOG_LIMIT = 300;

/**
 * A11-969: what led up to a dialog's opening, as milliseconds before the entry's time, so no clock has to be converted.
 * `null` where the document never saw one. Diagnostics only: a `DialogEvent` does not carry it.
 */
export type BeforeDialog = {
  scrolls: { msBefore: number; target: string; x: number; y: number }[];
  scrollMsBefore: number | null; keyMsBefore: number | null; focusMsBefore: number | null;
};

/** How often a frame's watch looks without a mutation to tell it to. */
const FRAME_SCAN_MS = 100;

/** One entry of the page-side log. */
export type DialogWatchEntry = {
  kind: "opened" | "closed"; id: number; role: "dialog" | "alertdialog"; name: string | null; modal: boolean;
  atEpochMs: number; trigger: DialogTrigger; focusMovedIn: boolean | null;
  /** Set on an entry from a frame (A11-867): the top document's entries take the event limit first. */
  inFrame?: true;
  /** On an `opened` entry whose dialog was not there at load. */
  before?: BeforeDialog;
};

/**
 * A watch inside a frame (A11-867, `dialog-frame-watch.ts`) applies the same rules and differs in what it cannot know or keep:
 * it sends each change through `binding` as it happens (a removed frame takes its log with it), calls a trigger it saw no input
 * for `unknown` (it cannot see input in other documents), and counts focus only while its document has it.
 * `initial`: this install is part of the capture's own, so a dialog already there was open at `load`.
 * It also looks on a timer: a frame preloaded under `display: none` lays nothing out, and being shown mutates nothing in it.
 */
export type FrameDialogWatch = { binding: string; initial: boolean };

/** Which elements are dialogs, what each is called and whether it is modal: page source, the same in every document. */
const DIALOG_RULES_SOURCE = `  const nameOf = (el) => {
    let name = (el.getAttribute("aria-label") || "").trim();
    if (!name) {
      const refs = (el.getAttribute("aria-labelledby") || "").split(/\\s+/).filter(Boolean);
      name = refs.map((ref) => { const t = document.getElementById(ref); return t ? (t.textContent || "").trim() : ""; }).filter(Boolean).join(" ");
    }
    return (name || (el.getAttribute("id") || "").trim() || el.tagName.toLowerCase()).slice(0, 80);
  };
  // The modal rule of dialog-at-start.ts (FIND_OPEN_MODAL_SOURCE), applied to one element: aria-modal="true" or a :modal <dialog>.
  const isModal = (el) => {
    if (el.getAttribute("aria-modal") === "true") return true;
    try { return el.matches(":modal"); } catch (error) { return false; }
  };
  const findDialogs = () => [...document.querySelectorAll("[role='dialog'], [role='alertdialog'], [aria-modal='true'], dialog[open]")]
    .filter((el) => el.isConnected && !el.closest("[aria-hidden='true']") && (typeof el.checkVisibility !== "function" || el.checkVisibility({ visibilityProperty: true })));
`;

/** A11-969: every scroller's events, and what led up to a moment: page source, run after the watch's state is set up. */
const SCROLL_LOG_SOURCE = `  const scrolls = [];
  const beforeAt = (now) => {
    const since = (at) => at === never ? null : now - at;
    return {
      scrolls: scrolls.filter((s) => now - s.at <= ${SCROLL_LOG_MS}).map(({ at, ...s }) => ({ msBefore: now - at, ...s })),
      scrollMsBefore: since(last.scroll), keyMsBefore: since(last.key), focusMsBefore: since(last.focusin),
    };
  };
  const onScroll = (event) => {
    last.scroll = clock();
    const el = event.target;
    const whole = el === document;
    // A form's control named "getAttribute" stands in for the method, so it is not called off the element.
    const classes = whole ? "" : (Element.prototype.getAttribute.call(el, "class") || "").trim();
    const target = whole ? "document" : (el.localName + (el.id ? "#" + el.id : "") + (classes ? "." + classes.split(/\\s+/).join(".") : "")).slice(0, 80);
    scrolls.push({ at: last.scroll, target, x: Math.round(whole ? window.scrollX : el.scrollLeft), y: Math.round(whole ? window.scrollY : el.scrollTop) });
    if (scrolls.length > ${SCROLL_LOG_LIMIT}) scrolls.shift();
  };
`;

/** The observer, the listeners, `peek`, and the `collect` that takes them off again: page source, run after the watch's state is set up. */
const OBSERVE_SOURCE = `  // At most one scan per MIN_GAP: a page that animates class or style would otherwise scan the whole document on every frame.
  const MIN_GAP = 50;
  let lastScan = never;
  let pending = null;
  const scan = () => { pending = null; lastScan = clock(); sync(); };
  const observer = new MutationObserver(() => {
    if (pending !== null) return;
    const wait = lastScan + MIN_GAP - clock();
    if (wait <= 0) scan(); else pending = setTimeout(scan, wait);
  });
  sync(!FRAME || FRAME.initial ? "load" : null);
  observer.observe(document, { childList: true, subtree: true,
    attributes: true, attributeFilter: ["role", "aria-modal", "aria-hidden", "open", "hidden", "style", "class"] });
  document.addEventListener("focusin", onFocusIn, true);
  document.addEventListener("keydown", onKeyDown, true);
  document.addEventListener("scroll", onScroll, { capture: true, passive: true });
  const poll = FRAME ? setInterval(() => scan(), ${FRAME_SCAN_MS}) : null;
  const peek = () => {
    sync();
    for (const info of present.values()) entered.set(info.id, info.entered);
    for (const entry of log) entry.focusMovedIn = entered.get(entry.id) === true;
    return log;
  };
  window.__a11yDialogWatch = {
    now: clock,
    sinceScroll: () => last.scroll === never ? null : clock() - last.scroll,
    peek,
    collect: () => {
      if (pending !== null) clearTimeout(pending);
      if (poll !== null) clearInterval(poll);
      peek();
      observer.disconnect();
      document.removeEventListener("focusin", onFocusIn, true);
      document.removeEventListener("keydown", onKeyDown, true);
      document.removeEventListener("scroll", onScroll, { capture: true });
      return log;
    },
  };
`;

/**
 * The source that installs the watch. In the top document it is idempotent and returns `{ installed: true }` or `{ already: true }`;
 * in a frame a watch left by an earlier session is replaced, since its binding no longer reaches anyone.
 *
 * The page's times are `performance`'s, not `Date`: a frozen-page capture fixes `Date` at another instant (A11-697), which put
 * every entry before the capture began. That clock does not follow the machine's, so the worker moves each entry onto its own,
 * by an offset it measures for the document (`sampleClockOffset`). A frame's report also says when it was sent (`sentAtMs`),
 * which with its arrival places the entry when the document gives no offset.
 */
export function dialogWatchExpression(frame: FrameDialogWatch | null = null): string {
  return `(() => {
  const FRAME = ${JSON.stringify(frame)};
  if (window.__a11yDialogWatch) {
    if (!FRAME) return { already: true };
    window.__a11yDialogWatch.collect();
  }
  const clock = () => Math.round(performance.timeOrigin + performance.now());
  const report = (message) => window[FRAME.binding](JSON.stringify({ ...message, sentAtMs: clock() }));
  const WINDOW = ${TRIGGER_WINDOW_MS};
  const LIMIT = ${PAGE_LOG_LIMIT};
  const never = -1e9;
  const last = { focusin: never, tab: never, key: never, scroll: never };
  const log = [];
  const ids = new WeakMap();
  let nextId = 0;
  const idOf = (el) => { if (!ids.has(el)) ids.set(el, nextId++); return ids.get(el); };
  const present = new Map();
  const entered = new Map();
${DIALOG_RULES_SOURCE}${SCROLL_LOG_SOURCE}  const triggerAt = (now) => {
    if (now - last.focusin <= WINDOW && now - last.tab <= WINDOW) return "focus";
    if (now - last.key <= WINDOW) return "key";
    if (now - last.scroll <= WINDOW) return "scroll";
    return FRAME ? "unknown" : "timer";
  };
  const push = (entry) => { if (log.length >= LIMIT) return; log.push(entry); if (FRAME) report(entry); };
  const holdsFocus = (dialog, el) => (!FRAME || document.hasFocus()) && !!el && dialog.contains(el);
  const markEntered = (el) => {
    for (const [dialog, info] of present) {
      if (info.entered || !holdsFocus(dialog, el)) continue;
      info.entered = true;
      if (FRAME) report({ kind: "entered", id: info.id });
    }
  };
  const sync = (trigger) => {
    const now = clock();
    const current = new Set(findDialogs());
    for (const el of current) {
      if (present.has(el)) continue;
      const info = { id: idOf(el), role: el.getAttribute("role") === "alertdialog" ? "alertdialog" : "dialog", name: nameOf(el), modal: isModal(el),
        entered: holdsFocus(el, document.activeElement) };
      present.set(el, info);
      push({ kind: "opened", id: info.id, role: info.role, name: info.name, modal: info.modal, atEpochMs: now, trigger: trigger || triggerAt(now), focusMovedIn: FRAME ? info.entered : null,
        ...(!trigger && log.length < ${DIALOG_EVENT_LIMIT} ? { before: beforeAt(now) } : {}) });
    }
    for (const [el, info] of [...present]) {
      if (current.has(el)) continue;
      present.delete(el);
      entered.set(info.id, info.entered);
      push({ kind: "closed", id: info.id, role: info.role, name: info.name, modal: info.modal, atEpochMs: now, trigger: triggerAt(now), focusMovedIn: null });
    }
  };
  const onFocusIn = (event) => { last.focusin = clock(); markEntered(event.target); };
  const onKeyDown = (event) => { last.key = clock(); if (event.key === "Tab") last.tab = last.key; };
${OBSERVE_SOURCE}  return { installed: true };
})()`;
}

export const INSTALL_DIALOG_WATCH_EXPRESSION = dialogWatchExpression();

/** Reads the log and removes the observer and listeners in one round trip. `{ entries: null }` when nothing was installed on this document. */
export const COLLECT_DIALOG_WATCH_EXPRESSION = `(() => {
  const watch = window.__a11yDialogWatch;
  if (!watch) return { entries: null, error: "not installed" };
  try { const entries = watch.collect(); delete window.__a11yDialogWatch; return { entries, nowMs: watch.now() }; }
  catch (error) { delete window.__a11yDialogWatch; return { entries: null, error: String(error && error.message || error) }; }
})()`;

/** The log so far, the watch left on: for a press that may load another document (A11-903). */
export const PEEK_DIALOG_WATCH_EXPRESSION = `(() => {
  const watch = window.__a11yDialogWatch;
  return watch ? { entries: watch.peek(), nowMs: watch.now() } : { entries: null };
})()`;

/**
 * A11-969: whether anything scrolled lately, `{ sinceMs }` (`null` for never), or `null` with no watch on the document. A scroll
 * event is sent with the next frame, so two frames are let pass first; a page that draws none is asked after 100 ms.
 */
export const SINCE_SCROLL_EXPRESSION = `new Promise((resolve) => {
  const answer = () => resolve(window.__a11yDialogWatch ? { sinceMs: window.__a11yDialogWatch.sinceScroll() } : null);
  requestAnimationFrame(() => requestAnimationFrame(answer));
  setTimeout(answer, 100);
})`;

/**
 * A time the page gave, on the worker's clock: `pageNowMs` is what the page's clock read just before `now`. The time the reply
 * or report took to arrive is added to the result, so this is only the fallback and the upper limit of `clockOffset`.
 */
export const onWorkerClock = (atMs: number, pageNowMs: number, now: number = Date.now()): number => now - (pageNowMs - atMs);

/** What a document's clock reads, on the clock its entries use: never `Date`, which a frozen page fixes. */
export const PAGE_CLOCK_EXPRESSION = "performance.timeOrigin + performance.now()";

/** One asking of the page's clock: the worker's times before the send and after the reply, and the page's own in between. */
export type ClockSample = { sentAtMs: number; repliedAtMs: number; pageMs: number };

/**
 * What to add to a page's time to have the worker's (A11-1021): from the sample with the shortest round trip, taking the page
 * to have read its clock half way through it. So it is wrong by at most half that round trip. `null` with no sample.
 */
export function clockOffset(samples: readonly ClockSample[]): number | null {
  const roundTrip = (sample: ClockSample) => sample.repliedAtMs - sample.sentAtMs;
  const [shortest] = [...samples].sort((a, b) => roundTrip(a) - roundTrip(b));
  return shortest ? Math.round((shortest.sentAtMs + shortest.repliedAtMs) / 2 - shortest.pageMs) : null;
}

/** A11-1021: how many times a page's clock is asked for the offset to the worker's. */
const CLOCK_SAMPLES = 5;

/**
 * `clockOffset` of a document, from asking `readPageClock` (`PAGE_CLOCK_EXPRESSION`) for as long as `goOn` says. A failure ends
 * the sampling and the samples already taken still count; `null` when there is none. Never rejects.
 */
export async function sampleClockOffset(readPageClock: () => Promise<unknown>, goOn: () => boolean = () => true): Promise<number | null> {
  const samples: ClockSample[] = [];
  try {
    while (samples.length < CLOCK_SAMPLES && goOn()) {
      const sentAtMs = Date.now();
      const pageMs = await readPageClock();
      if (typeof pageMs !== "number") throw new Error("the page gave no time");
      samples.push({ sentAtMs, repliedAtMs: Date.now(), pageMs });
    }
  } catch (error) {
    void error; // with no sample, the caller places the entries from the report's or reply's arrival
  }
  return clockOffset(samples);
}

/** When the walk's Tab presses were sent, and when it ended. */
export type WalkClock = { pressTimes: readonly number[]; walkEndedAtMs: number | null };

/** The number of Tab presses sent at or before `t`; `null` outside the walk. */
export function stepAt(t: number, walk: WalkClock | null): number | null {
  if (!walk || walk.pressTimes.length === 0) return null;
  if (t < walk.pressTimes[0] || (walk.walkEndedAtMs !== null && t > walk.walkEndedAtMs)) return null;
  return walk.pressTimes.filter((pressedAt) => pressedAt <= t).length;
}

/**
 * One log from the logs of the documents a capture watched: `earlier` are those a reload replaced (A11-808). A later
 * document is the same page loaded again, so what it holds at load was already reported. `null` when the last document
 * could not be read, as with one.
 */
export function joinDialogLogs(earlier: readonly (readonly DialogWatchEntry[] | null)[], last: DialogWatchEntry[] | null): DialogWatchEntry[] | null {
  if (!last) return null;
  const logs = [...earlier.filter((log) => log !== null), last];
  return logs.flatMap((log, index) => log.filter((entry) => index === 0 || entry.trigger !== "load"));
}

/** The top document's log and the frames' entries (A11-867) as one, in time order. `null` when the top document's could not be read. */
export function mergeDialogEntries(top: DialogWatchEntry[] | null, inFrames: readonly DialogWatchEntry[]): DialogWatchEntry[] | null {
  if (!top || inFrames.length === 0) return top;
  return [...top, ...inFrames].sort((a, b) => a.atEpochMs - b.atEpochMs);
}

/** Page entries to `DialogEvent`s: capture-relative `atMs`, `step` from the walk's clock, at most `DIALOG_EVENT_LIMIT`. `events: null` when the log could not be read. */
export function dialogEventsFromWatch(
  entries: readonly DialogWatchEntry[] | null, walk: WalkClock | null, captureStartEpochMs: number,
): { events: DialogEvent[] | null; dropped: number } {
  if (!entries) return { events: null, dropped: 0 };
  const events = withinLimit(entries).map((entry): DialogEvent => ({
    event: entry.kind === "opened" ? "dialogOpened" : "dialogClosed",
    step: stepAt(entry.atEpochMs, walk),
    atMs: Math.max(0, entry.atEpochMs - captureStartEpochMs),
    role: entry.role, name: entry.name, modal: entry.modal, focusMovedIn: entry.focusMovedIn, trigger: entry.trigger,
  }));
  return { events, dropped: entries.length - events.length };
}

/**
 * A11-969: for each opened dialog that says what led up to it, the scrolls of the `SCROLL_LOG_MS` before it and how long before
 * it the last scroll, key and focus came. Times are epoch ms on the worker's clock, as `ownNvdaRecord`'s `sentAtEpochMs`.
 */
export function beforeDialogs(entries: readonly DialogWatchEntry[] | null) {
  return withinLimit(entries ?? []).flatMap(({ name, atEpochMs, trigger, before }) => before ? [{
    name, atEpochMs, trigger,
    sinceScrollMs: before.scrollMsBefore, sinceKeyMs: before.keyMsBefore, sinceFocusMs: before.focusMsBefore,
    scrolls: before.scrolls.map(({ msBefore, ...scroll }) => ({ atEpochMs: atEpochMs - msBefore, ...scroll })),
  }] : []);
}

/** At most `DIALOG_EVENT_LIMIT` entries, in their order; the top document's first, so a busy frame never pushes one out. */
function withinLimit(entries: readonly DialogWatchEntry[]): DialogWatchEntry[] {
  const kept = new Set([...entries.filter((entry) => !entry.inFrame), ...entries.filter((entry) => entry.inFrame)].slice(0, DIALOG_EVENT_LIMIT));
  return entries.filter((entry) => kept.has(entry));
}
