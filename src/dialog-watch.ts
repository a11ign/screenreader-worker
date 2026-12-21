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

/** One entry of the page-side log. */
export type DialogWatchEntry = {
  kind: "opened" | "closed"; id: number; role: "dialog" | "alertdialog"; name: string | null; modal: boolean;
  atEpochMs: number; trigger: DialogTrigger; focusMovedIn: boolean | null;
};

/** Installs the watch; idempotent. Returns `{ installed: true }` or `{ already: true }`. */
export const INSTALL_DIALOG_WATCH_EXPRESSION = `(() => {
  if (window.__a11yDialogWatch) return { already: true };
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
  const nameOf = (el) => {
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
    .filter((el) => el.isConnected && !el.closest("[aria-hidden='true']") && (typeof el.checkVisibility !== "function" || el.checkVisibility()));
  const triggerAt = (now) => {
    if (now - last.focusin <= WINDOW && now - last.tab <= WINDOW) return "focus";
    if (now - last.key <= WINDOW) return "key";
    if (now - last.scroll <= WINDOW) return "scroll";
    return "timer";
  };
  const push = (entry) => { if (log.length < LIMIT) log.push(entry); };
  const markEntered = (el) => {
    for (const [dialog, info] of present) if (dialog.contains(el)) info.entered = true;
  };
  const sync = (trigger) => {
    const now = Date.now();
    const current = new Set(findDialogs());
    for (const el of current) {
      if (present.has(el)) continue;
      const info = { id: idOf(el), role: el.getAttribute("role") === "alertdialog" ? "alertdialog" : "dialog", name: nameOf(el), modal: isModal(el),
        entered: !!document.activeElement && el.contains(document.activeElement) };
      present.set(el, info);
      push({ kind: "opened", id: info.id, role: info.role, name: info.name, modal: info.modal, atEpochMs: now, trigger: trigger || triggerAt(now), focusMovedIn: null });
    }
    for (const [el, info] of [...present]) {
      if (current.has(el)) continue;
      present.delete(el);
      entered.set(info.id, info.entered);
      push({ kind: "closed", id: info.id, role: info.role, name: info.name, modal: info.modal, atEpochMs: now, trigger: triggerAt(now), focusMovedIn: null });
    }
  };
  const onFocusIn = (event) => { last.focusin = Date.now(); markEntered(event.target); };
  const onKeyDown = (event) => { last.key = Date.now(); if (event.key === "Tab") last.tab = last.key; };
  const onScroll = () => { last.scroll = Date.now(); };
  // At most one scan per MIN_GAP: a page that animates class or style would otherwise scan the whole document on every frame.
  const MIN_GAP = 50;
  let lastScan = never;
  let pending = null;
  const scan = () => { pending = null; lastScan = Date.now(); sync(); };
  const observer = new MutationObserver(() => {
    if (pending !== null) return;
    const wait = lastScan + MIN_GAP - Date.now();
    if (wait <= 0) scan(); else pending = setTimeout(scan, wait);
  });
  sync("load");
  observer.observe(document, { childList: true, subtree: true,
    attributes: true, attributeFilter: ["role", "aria-modal", "aria-hidden", "open", "hidden", "style", "class"] });
  document.addEventListener("focusin", onFocusIn, true);
  document.addEventListener("keydown", onKeyDown, true);
  document.addEventListener("scroll", onScroll, { capture: true, passive: true });
  window.__a11yDialogWatch = {
    collect: () => {
      if (pending !== null) clearTimeout(pending);
      sync();
      for (const info of present.values()) entered.set(info.id, info.entered);
      observer.disconnect();
      document.removeEventListener("focusin", onFocusIn, true);
      document.removeEventListener("keydown", onKeyDown, true);
      document.removeEventListener("scroll", onScroll, { capture: true });
      for (const entry of log) entry.focusMovedIn = entered.get(entry.id) === true;
      return log;
    },
  };
  return { installed: true };
})()`;

/** Reads the log and removes the observer and listeners in one round trip. `{ entries: null }` when nothing was installed on this document. */
export const COLLECT_DIALOG_WATCH_EXPRESSION = `(() => {
  const watch = window.__a11yDialogWatch;
  if (!watch) return { entries: null, error: "not installed" };
  try { const entries = watch.collect(); delete window.__a11yDialogWatch; return { entries }; }
  catch (error) { delete window.__a11yDialogWatch; return { entries: null, error: String(error && error.message || error) }; }
})()`;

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

/** Page entries to `DialogEvent`s: capture-relative `atMs`, `step` from the walk's clock, at most `DIALOG_EVENT_LIMIT`. `events: null` when the log could not be read. */
export function dialogEventsFromWatch(
  entries: readonly DialogWatchEntry[] | null, walk: WalkClock | null, captureStartEpochMs: number,
): { events: DialogEvent[] | null; dropped: number } {
  if (!entries) return { events: null, dropped: 0 };
  const events = entries.slice(0, DIALOG_EVENT_LIMIT).map((entry): DialogEvent => ({
    event: entry.kind === "opened" ? "dialogOpened" : "dialogClosed",
    step: stepAt(entry.atEpochMs, walk),
    atMs: Math.max(0, entry.atEpochMs - captureStartEpochMs),
    role: entry.role, name: entry.name, modal: entry.modal, focusMovedIn: entry.focusMovedIn, trigger: entry.trigger,
  }));
  return { events, dropped: Math.max(0, entries.length - DIALOG_EVENT_LIMIT) };
}
