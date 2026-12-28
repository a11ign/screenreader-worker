/**
 * WHAT CHANGED ON THE PAGE, AND WHERE (A11-1091): the first asker of `page-caught-up.ts`, over one open DevTools session.
 *
 * The watch lives in an isolated world, so the page cannot see it and a held page's replaced timers do not touch it. It
 * notes which elements changed (DOM mutations, open shadow roots too), images not yet loaded, scrolls, and a new document.
 * It is put into a document by the first question there. A scroll holds the answers for two animation frames (100 ms at
 * most): an `IntersectionObserver` reports in the frame after a scroll. A window scroll whose event the watch had
 * `SCROLL_HEARD_MS` or longer ago holds nothing more: the frame it was for has passed.
 *
 * WHAT IT CANNOT SEE: a frame's own document and a closed shadow root. It says whether an element that may hold one
 * (`opaque`) touches the place asked about, and the rule then reads NVDA's buffer for it.
 */
import { openPageSession } from "./browser-session.ts";
import { ANCHOR_MARK } from "./page-state-watch.ts";

/** In the client pixels of the page's window, as NVDA gives it: device pixels, so the page divides by its own ratio. */
export interface PageRect { left: number; top: number; width: number; height: number }

export interface PageQuestion {
  /** The place the next key reads, `null` to ask about the page as a whole. */
  rect: PageRect | null;
  /** How recent a change is that still counts: an older one has had its time to reach NVDA's buffer. */
  recentMs: number;
}

export interface PageAnswer {
  /** The document's `performance.timeOrigin`: another one is another document. */
  origin: number;
  /** `readyState` is `complete`. */
  ready: boolean;
  /** Since the last change or scroll anywhere, or since the watch went in; 0 while an image is loading. */
  stillForMs: number;
  /** Since the last change of an element alone, a scroll not counted; `null` when the watch has seen none. */
  sinceChangeMs: number | null;
  /** Something changed within `recentMs`, or an image is loading. */
  changed: boolean;
  /** Since the last change within `recentMs` that touches `rect`, 0 while an image there is loading; `null` when nothing does. */
  nearStillForMs: number | null;
  /** An element that may hold what the watch cannot see touches `rect`; `false` with no `rect`, which is not looked for. */
  opaque: boolean;
  /** For how long the page held this answer for the frames after a scroll. */
  frameMs: number;
}

export interface PageChanges {
  /** `null` when the page could not be asked within `answerMs`: a dialog, a document being replaced, a lost socket. */
  ask(question: PageQuestion): Promise<PageAnswer | null>;
  /** Remember what the last question found changing as never stopping, for as long as this document is there. */
  ignore(): Promise<void>;
  close(): void;
}

export const PAGE_ANSWER_MS = 1_000;
/** Three frames at 60 Hz: past the frame after a scroll, in which an `IntersectionObserver` reports. */
export const SCROLL_HEARD_MS = 50;

const WORLD = "a11ignCaughtUp";

/** Page-side. Installs `globalThis.a11ign` once a document; every name is the isolated world's own. */
export const PAGE_CHANGES_INSTALL = `(() => {
  if (globalThis.a11ign) return;
  const now = () => performance.now();
  /** element -> { at, holder, beside, put }: \`holder\` is the parent an element was put into, so a slot that replaces its
   *  children is known; \`put\` says it came into the page, and stays said while its later changes are still remembered. */
  const changed = new Map();
  const ignored = new WeakSet();
  const ignoredHolders = new WeakSet();
  const roots = new Set();
  let activityAt = now();
  let changedAt = null;
  let scrollSeen = [scrollX, scrollY];
  /** Where the window stood at its last scroll event, and when. */
  let windowScroll = null;
  let frames = null;
  let last = { near: [], images: [] };

  const elementOf = (node) => !node ? null : node.nodeType === 1 ? node : node.nodeType === 11 ? node.host ?? null : node.parentElement ?? (node.parentNode && node.parentNode.host) ?? null;
  const ours = (node) => node.nodeType === 1 && node.hasAttribute("${ANCHOR_MARK}");
  /** \`beside\`: the element did not change itself, a neighbour of it was removed. */
  const note = (element, holder, beside = false) => {
    if (!element || ignored.has(element) || (holder && ignoredHolders.has(holder))) return;
    changedAt = activityAt = now();
    const put = (holder !== null && !beside) || changed.get(element)?.put === true;
    changed.set(element, { at: changedAt, holder, beside, put });
  };

  const childList = (record) => {
    const added = [...record.addedNodes].filter((n) => !ours(n));
    const removed = [...record.removedNodes].filter((n) => !ours(n));
    for (const node of added) {
      if (node.nodeType === 1) { note(node, record.target); watchWithin(node); } else note(elementOf(record.target), null);
    }
    if (!removed.length) return;
    // What a removal leaves is where its neighbours are: the parent may be the whole body.
    const beside = [record.previousSibling, record.nextSibling].filter((n) => n && n.nodeType === 1);
    for (const element of beside.length ? beside : [elementOf(record.target)]) note(element, record.target, true);
  };
  const take = (records) => {
    for (const record of records) {
      if (record.type === "childList") childList(record);
      else if (record.type === "characterData") note(elementOf(record.target), null);
      else if (record.attributeName !== "${ANCHOR_MARK}" && record.target.getAttribute(record.attributeName) !== record.oldValue) note(record.target, null);
    }
  };
  const observer = new MutationObserver(take);

  const scrolled = () => {
    activityAt = now();
    if (frames) return;
    const wait = new Promise((resolve) => {
      // Called by both: the one that comes second must not end a later scroll's wait.
      const done = () => { if (frames === wait) frames = null; resolve(); };
      requestAnimationFrame(() => requestAnimationFrame(done));
      setTimeout(done, 100);
    });
    frames = wait;
  };
  const onScroll = (event) => {
    if (event.target === document) windowScroll = { x: scrollX, y: scrollY, at: now() };
    scrolled();
  };
  const heardLongAgo = () => windowScroll !== null && windowScroll.x === scrollX && windowScroll.y === scrollY && now() - windowScroll.at >= ${SCROLL_HEARD_MS};
  const watch = (root) => {
    if (roots.has(root)) return;
    roots.add(root);
    observer.observe(root, { subtree: true, childList: true, attributes: true, attributeOldValue: true, characterData: true });
    root.addEventListener("scroll", onScroll, true);
  };
  const watchWithin = (element) => {
    for (const el of [element, ...element.querySelectorAll("*")]) {
      if (!el.shadowRoot) continue;
      watch(el.shadowRoot);
      for (const child of el.shadowRoot.children) watchWithin(child);
    }
  };
  watch(document);
  if (document.documentElement) watchWithin(document.documentElement);

  /** \`anyColumn\`: only the height is compared. What comes into the page at a line's height may be read between it and the
   *  next from a column beside them (18141), so its left and right say nothing of when NVDA reads it. */
  const touches = (element, rect, anyColumn = false) => {
    const r = element.getBoundingClientRect();
    if (!shown(r)) return false; // no box
    const d = devicePixelRatio;
    const edge = r.width && r.height ? 0 : 1; // an image with no size yet is a point, which may sit on the rectangle's edge
    return (anyColumn || (r.left < (rect.left + rect.width) / d + edge && r.right > rect.left / d - edge))
      && r.top < (rect.top + rect.height) / d + edge && r.bottom > rect.top / d - edge;
  };
  /** A lazy image far out of view is not loading, and will not until something scrolls to it. */
  const shown = (r) => r.width || r.height || r.x || r.y;
  const loading = () => [...roots].flatMap((root) => [...root.querySelectorAll("img")]).filter((img) => {
    if (img.complete || ignored.has(img)) return false;
    if (img.loading !== "lazy") return true;
    const r = img.getBoundingClientRect();
    return shown(r) && r.bottom > -innerHeight && r.top < 2 * innerHeight;
  });
  // A custom element given its shadow root after the watch went in made no mutation: found here, and watched from now on.
  const mayHide = (el) => {
    if (el.shadowRoot && !roots.has(el.shadowRoot)) {
      watchWithin(el);
      return true;
    }
    return el.localName === "iframe" || el.localName === "frame" || el.localName === "object" || (el.localName.includes("-") && !el.shadowRoot);
  };
  const opaque = (rect) => [...roots].flatMap((root) => [...root.querySelectorAll("*")]).filter(mayHide)
    .some((el) => touches(el, rect));

  const answer = ({ rect, recentMs }) => {
    take(observer.takeRecords());
    const at = now();
    for (const [element, entry] of changed) if (entry.at < at - recentMs) changed.delete(element);
    const images = loading();
    const near = rect ? [...changed].filter(([element, entry]) => element.isConnected && touches(element, rect, entry.put)) : [...changed];
    const nearImages = rect ? images.filter((img) => touches(img, rect, true)) : images;
    last = { near, images: nearImages };
    return {
      origin: performance.timeOrigin, ready: document.readyState === "complete",
      stillForMs: images.length ? 0 : at - activityAt,
      sinceChangeMs: changedAt === null ? null : at - changedAt,
      changed: changed.size > 0 || images.length > 0,
      nearStillForMs: nearImages.length ? 0 : near.length ? Math.min(...near.map(([, entry]) => at - entry.at)) : null,
      // Read only when it can matter: it walks the whole page.
      opaque: rect ? opaque(rect) : false,
    };
  };

  globalThis.a11ign = {
    ask: (question) => {
      const askedAt = now();
      if (scrollX !== scrollSeen[0] || scrollY !== scrollSeen[1]) {
        scrollSeen = [scrollX, scrollY];
        if (!heardLongAgo()) scrolled(); // its event may still be to come: the frames are counted from here
      }
      const reply = () => {
        const frameMs = now() - askedAt;
        return { ...answer(question), frameMs };
      };
      return frames ? frames.then(reply) : reply();
    },
    ignore: () => {
      for (const [element, entry] of last.near) {
        if (!entry.beside) ignored.add(element);
        // Never the whole page: a widget that keeps appending to the body must not hide a dialog put there later.
        if (entry.holder && entry.holder !== document.body && entry.holder !== document.documentElement) ignoredHolders.add(entry.holder);
        changed.delete(element);
      }
      for (const img of last.images) ignored.add(img);
    },
  };
})()`;

type Session = ReturnType<typeof openPageSession>;

/** The watch over one DevTools session, opened at the first question and again if its socket goes. */
export function watchPageChanges({ open = openPageSession, answerMs = PAGE_ANSWER_MS }: { open?: () => Session; answerMs?: number } = {}): PageChanges {
  let session: Session | null = null;
  let context: number | null = null;
  /** A question the page has not answered: no other is asked until it is over. */
  let pending: Promise<unknown> | null = null;
  let closed = false;

  const world = async (live: Session): Promise<number> => {
    if (context !== null) return context;
    const frameId = (await live.send("Page.getFrameTree", {})).frameTree.frame.id;
    context = (await live.send("Page.createIsolatedWorld", { frameId, worldName: WORLD })).executionContextId as number;
    return context;
  };

  const evaluate = async (expression: string): Promise<unknown> => {
    if (closed) throw new Error("the page watch is closed"); // a question under way must not open a socket again
    if (session?.dropped()) drop();
    session ??= open();
    const live = session;
    const contextId = await world(live);
    const reply = await live.send("Runtime.evaluate", { expression, contextId, returnByValue: true, awaitPromise: true });
    if (reply?.exceptionDetails) throw new Error("the page watch threw");
    return reply?.result?.value;
  };

  /** A context goes with its document: a second try makes the new document's world. */
  const inPage = async (expression: string): Promise<unknown> => {
    try {
      return await evaluate(expression);
    } catch (error) {
      void error;
      context = null;
      return await evaluate(expression);
    }
  };

  function drop(): void {
    session?.close();
    session = null;
    context = null;
  }

  async function bounded<T>(run: () => Promise<T>): Promise<T | null> {
    if (closed || pending) return null;
    const work = run().catch(() => null);
    pending = work.finally(() => { pending = null; });
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), answerMs); });
    try {
      return await Promise.race([work, late]);
    } finally {
      clearTimeout(timer);
    }
  }

  return {
    ask: (question) => bounded(async () => {
      const call = `globalThis.a11ign ? globalThis.a11ign.ask(${JSON.stringify(question)}) : null`;
      let value = await inPage(call);
      if (value === null) {
        await inPage(PAGE_CHANGES_INSTALL);
        value = await inPage(call);
      }
      return (value ?? null) as PageAnswer | null;
    }),
    ignore: async () => {
      await bounded(() => inPage("globalThis.a11ign?.ignore()"));
    },
    close: () => {
      closed = true;
      drop();
    },
  };
}
