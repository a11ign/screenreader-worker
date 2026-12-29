/**
 * The page timeline's script in its own isolated world (A11-1138): what the trace cannot say of an event, a scroll and an
 * element that came into view.
 *
 * It reports with `console.timeStamp`, which writes into the browser's trace and nowhere a page can read. So there is no
 * binding and no `Runtime.enable` (which a page can detect), each report is on the trace's clock, and it sits inside the
 * trace event it is about.
 *
 * It listens on `window` only, in the capture phase, passively: a listener on an element would tell assistive technology
 * the element is clickable. An open shadow root is listened to as well, for the focus moves that never leave it.
 * There is NO `MutationObserver`, which changes the order of the page's microtasks, and nothing
 * here queues a task or a microtask of its own.
 */

/** The name of the isolated world. */
export const WORLD = "a11yPageTimeline";

/** The object the recorder calls in that world: `flush()` and `watch()`. */
export const HANDLE = "__a11yPageTimeline";

const EVENTS = ["keydown", "keyup", "focusin", "focusout", "pointerover", "pointerout", "pointerdown", "pointerup",
  "pointermove", "click", "scroll", "play", "pause", "seeking"];

/**
 * The part of the script that says which elements came into view; it uses `say`, `node` and `a11yTimelineRecord` of the
 * part before it.
 */
function watching(limit: number): string {
  return `  const watched = new WeakSet();
  const answered = new WeakSet();
  let watching = 0;
  // The first answer for an element says where it is, not that it came: an element new to the page is said as a change.
  const views = new IntersectionObserver(function a11yTimelineSeen(found) {
    for (const { target, isIntersecting } of found) {
      if (answered.has(target) && isIntersecting) say({ report: "inView", node: node(target) });
      answered.add(target);
    }
  });
  // A focus move inside a shadow root never reaches \`window\`.
  const shadows = new WeakSet();
  const elementsIn = function* (root) {
    for (const element of root.querySelectorAll("*")) {
      yield element;
      const shadow = element.shadowRoot;
      if (!shadow) continue;
      if (!shadows.has(shadow)) {
        shadows.add(shadow);
        for (const type of ["focusin", "focusout"]) shadow.addEventListener(type, a11yTimelineRecord, { capture: true, passive: true });
      }
      yield* elementsIn(shadow);
    }
  };
  const a11yTimelineWatch = () => {
    if (!document.body) return;
    let left = 0;
    for (const element of elementsIn(document.body)) {
      if (watched.has(element)) continue;
      if (watching >= ${limit}) { left += 1; continue; }
      watched.add(element);
      views.observe(element);
      watching += 1;
    }
    if (left) say({ report: "notWatched", count: left, scope });
  };
  if (document.readyState === "loading") addEventListener("DOMContentLoaded", a11yTimelineWatch, { capture: true, once: true });
  else a11yTimelineWatch();
`;
}

/** `token` starts every report, so a page's own `console.timeStamp` is never read as one. */
export function pageScript(token: string, limits: { text: number; watched: number }): string {
  return `(() => {
  if (globalThis.${HANDLE}) return;
  const say = (report) => console.timeStamp(${JSON.stringify(token)} + JSON.stringify(report));
  const cut = (value) => (value ? String(value).slice(0, ${limits.text}) : null);
  const node = (target) => {
    if (!target || !target.nodeName) return { tag: "#window", id: null, classes: null, role: null };
    if (target.nodeType !== 1) return { tag: target.nodeName, id: null, classes: null, role: null };
    return { tag: cut(target.localName), id: cut(target.getAttribute("id")), classes: cut(target.getAttribute("class")), role: cut(target.getAttribute("role")) };
  };
  const scope = Math.random().toString(36).slice(2);
  let count = 0;
  let pending = [];
  // \`defaultPrevented\` is final only once every listener has run, so it is read at a later event or at the end.
  const a11yTimelineFlush = (all) => {
    pending = pending.filter(({ id, event }) => {
      if (!all && event.eventPhase !== 0) return true;
      say({ report: "prevented", id, prevented: event.defaultPrevented });
      return false;
    });
  };
  const detail = (event, target) => {
    if (event.type === "scroll") {
      const box = target.nodeType === 1 ? target : document.scrollingElement;
      return { x: box ? Math.round(box.scrollLeft) : 0, y: box ? Math.round(box.scrollTop) : 0 };
    }
    if (event.type === "play" || event.type === "pause" || event.type === "seeking") return { clock: target.currentTime };
    if (event.type === "focusout") return { leftForNothing: !event.relatedTarget };
    if (event.screenX !== undefined && event.type !== "click") return { x: event.screenX, y: event.screenY };
    return {};
  };
  // The trace names a call by its function: these names are how our own calls are known from the page's.
  const recorded = new WeakSet();
  const a11yTimelineRecord = (event) => {
    // An event that enters a shadow root is heard on \`window\` first and on the root after.
    if (recorded.has(event)) return;
    recorded.add(event);
    a11yTimelineFlush(false);
    if (event.type === "focusout" && event.relatedTarget) return;
    const target = event.composedPath()[0] || event.target;
    const id = scope + ":" + (count += 1);
    say({ report: "event", id, type: event.type, trusted: event.isTrusted, node: node(target), ...detail(event, target) });
    if (event.type === "keydown" || event.type === "keyup") pending.push({ id, event });
  };
  for (const type of ${JSON.stringify(EVENTS)}) addEventListener(type, a11yTimelineRecord, { capture: true, passive: true });

${watching(limits.watched)}  globalThis.${HANDLE} = { flush: () => a11yTimelineFlush(true), watch: a11yTimelineWatch };
})()`;
}
