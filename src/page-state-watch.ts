/**
 * IS THE PAGE STILL AS ITS LAST LOAD LEFT IT? (A11-1046)
 *
 * `focusContext`, `focusReveal` and the press step each want a page nothing has touched, and each load costs 3 to 6 s. So every
 * load is followed by a watch, and before the next of the three the worker puts focus and scroll back and asks the watch what
 * changed. Nothing: go on without a load. Anything, or a signal that cannot be read: load.
 *
 * WHAT IT READS: DOM mutations (open shadow roots too), the address, the window's scroll, scrolls of anything inside the page,
 * the focused element, the selection, form and media state, the style sheets' rule counts, and `input`, `change`, `submit`
 * and popover `toggle` events.
 * WHAT IT CANNOT READ, so a page holding one is loaded: a frame, and a custom element with no open shadow root (it may hold a
 * closed one). WHAT NO READING SHOWS: a script's own variables, its storage and its timers, a rule rewritten in place, a
 * running animation and a canvas. A comparison of captures with and
 * without the loads answers for those, not this file (`docs/clean-start-a11-1046.md`).
 */

/** Why the page is not known to be as loaded. Names of signals, never words of the page (ADR 0047). */
export type PageSinceLoad = { asLoaded: boolean; changed: string[] };

/**
 * On the worker's own temporary elements, which move Chromium's sequential-focus start back to the top: here, and in
 * `FOCUS_RESET_EXPRESSION`, which the Tab walk and both probes run. Their insertion is not the page changing.
 */
export const ANCHOR_MARK = "data-a11y-watch-anchor";

/** What a watch compares, read the same way when it is installed and when it is asked. */
const READINGS = `
  const roots = () => {
    const found = [document];
    for (const root of found) for (const el of root.querySelectorAll("*")) if (el.shadowRoot) found.push(el.shadowRoot);
    return found;
  };
  const all = (selector) => roots().flatMap((root) => Array.from(root.querySelectorAll(selector)));
  const focused = () => {
    let el = document.activeElement;
    while (el && el.shadowRoot && el.shadowRoot.activeElement) el = el.shadowRoot.activeElement;
    return el === document.body || el === document.documentElement ? null : el;
  };
  const selection = () => {
    const s = document.getSelection();
    return s && s.rangeCount && !s.isCollapsed ? [s.anchorNode, s.anchorOffset, s.focusNode, s.focusOffset] : [];
  };
  const values = () => all("input, select, textarea, video, audio").flatMap((el) =>
    [el, el.value, el.checked, el.indeterminate, el.selectedIndex, el.selectionStart, el.selectionEnd, el.validationMessage,
      el.selectedOptions ? Array.from(el.selectedOptions, (option) => option.index).join() : "", el.paused, el.currentTime, el.muted, el.volume]);
  // A rule added from script shows or hides content with no mutation. A sheet of another origin refuses to be read.
  const rules = (sheet) => { try { return sheet.cssRules.length; } catch (e) { return -1; } };
  const styles = () => roots().flatMap((root) => [...root.styleSheets, ...(root.adoptedStyleSheets || [])])
    .flatMap((sheet) => [sheet, rules(sheet), sheet.disabled]);
  // Read, not only heard: a scroll or a popover's event is dispatched after the change, and the question may come first.
  const scrolled = () => all("*").filter((el) => el !== document.documentElement && (el.scrollTop || el.scrollLeft))
    .flatMap((el) => [el, el.scrollTop, el.scrollLeft]);
  const open = () => all(":popover-open, :modal");
  const unreadable = () => [
    ...(all("iframe, frame, object, embed").length ? ["frames"] : []),
    ...(all("*").some((el) => el.localName.includes("-") && !el.shadowRoot) ? ["custom-element"] : []),
  ];
  const same = (a, b) => a.length === b.length && a.every((item, i) => item === b[i]);
`;

/** Start watching the loaded document. A second install replaces the first: the newest load is the one compared with. */
export const PAGE_WATCH_INSTALL_EXPRESSION = `(() => {
  ${READINGS}
  if (window.__a11yPageWatch) window.__a11yPageWatch.stop();
  const seen = new Set();
  const ours = (nodes) => Array.from(nodes).every((n) => n.nodeType === 1 && n.hasAttribute("${ANCHOR_MARK}"));
  const note = (records) => {
    if (records.some((r) => r.type !== "childList" || !ours([...r.addedNodes, ...r.removedNodes]))) seen.add("dom");
  };
  const observer = new MutationObserver(note);
  const watched = roots();
  for (const root of watched) observer.observe(root, { subtree: true, childList: true, attributes: true, characterData: true });
  const onScroll = (e) => { if (e.target !== document) seen.add("inner-scroll"); };
  const onEvent = (e) => seen.add(e.type + "-event");
  const EVENTS = ["input", "change", "submit", "toggle"];
  for (const root of watched) {
    root.addEventListener("scroll", onScroll, true);
    for (const type of EVENTS) root.addEventListener(type, onEvent, true);
  }
  window.__a11yPageWatch = {
    seen, note, observer, rootCount: watched.length, address: location.href, x: window.scrollX, y: window.scrollY,
    focus: focused(), selection: selection(), values: values(), scrolled: scrolled(), open: open(), styles: styles(),
    stop: () => {
      observer.disconnect();
      for (const root of watched) {
        root.removeEventListener("scroll", onScroll, true);
        for (const type of EVENTS) root.removeEventListener(type, onEvent, true);
      }
    },
  };
  return true;
})()`;

/**
 * Put focus and scroll back where the load left them, check that they are back, and say what else differs. The focus-event log's
 * listeners are taken off around the move, as `FOCUS_RESET_EXPRESSION` does: our own focus change is not the page's.
 */
export const PAGE_WATCH_RESTORE_EXPRESSION = `(() => {
  ${READINGS}
  const watch = window.__a11yPageWatch;
  if (!watch) return { asLoaded: false, changed: ["no-watch"] };
  const onIn = window.__a11yFocusIn;
  const onOut = window.__a11yFocusOut;
  if (onIn) document.removeEventListener("focusin", onIn, true);
  if (onOut) document.removeEventListener("focusout", onOut, true);
  try {
    const held = focused();
    if (held && held !== watch.focus) held.blur();
    if (watch.focus) watch.focus.focus({ preventScroll: true });
    else if (document.body) {
      const anchor = document.createElement("span");
      anchor.setAttribute("tabindex", "-1");
      anchor.setAttribute("${ANCHOR_MARK}", "");
      document.body.insertBefore(anchor, document.body.firstChild);
      anchor.focus({ preventScroll: true });
      anchor.blur();
      anchor.remove();
    }
    window.scrollTo({ left: watch.x, top: watch.y, behavior: "instant" });
  } finally {
    if (onIn) document.addEventListener("focusin", onIn, true);
    if (onOut) document.addEventListener("focusout", onOut, true);
  }
  // The observer's callback has not run yet for what the lines above did.
  watch.note(watch.observer.takeRecords());
  const changed = new Set(watch.seen);
  if (location.href !== watch.address) changed.add("address");
  if (window.scrollX !== watch.x || window.scrollY !== watch.y) changed.add("scroll");
  if (focused() !== watch.focus) changed.add("focus");
  if (!same(selection(), watch.selection)) changed.add("selection");
  if (!same(values(), watch.values)) changed.add("form-value");
  if (!same(scrolled(), watch.scrolled)) changed.add("inner-scroll");
  if (!same(open(), watch.open)) changed.add("popover-or-modal");
  if (!same(styles(), watch.styles)) changed.add("style-sheet");
  if (roots().length !== watch.rootCount) changed.add("shadow-root");
  for (const why of unreadable()) changed.add(why);
  return { asLoaded: changed.size === 0, changed: Array.from(changed).sort() };
})()`;

/** The page's answer as a record; anything but a well-formed one is a signal that could not be read. */
export function readPageSinceLoad(value: unknown): PageSinceLoad {
  const answer = value as Partial<PageSinceLoad> | null | undefined;
  if (typeof answer?.asLoaded !== "boolean" || !Array.isArray(answer.changed)) return { asLoaded: false, changed: ["unreadable"] };
  return { asLoaded: answer.asLoaded && answer.changed.length === 0, changed: answer.changed.filter((why) => typeof why === "string") };
}
