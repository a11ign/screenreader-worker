/**
 * WHAT CHANGED ON THE PAGE, AND WHERE (A11-1091): the first asker of `page-caught-up.ts`, over one open DevTools session.
 *
 * The watch lives in an isolated world, so the page cannot see it and a held page's replaced timers do not touch it. It
 * notes which elements changed (DOM mutations, open shadow roots too), where the text got longer or shorter, images not yet
 * loaded, scrolls, and a new document.
 * It is put into a document by the first question there. A scroll holds the answers for two animation frames (100 ms at
 * most): an `IntersectionObserver` reports in the frame after a scroll. A window scroll whose event the watch had
 * `SCROLL_HEARD_MS` or longer ago holds nothing more: the frame it was for has passed.
 *
 * WHAT IT CANNOT SEE: a frame's own document and a closed shadow root. It says whether an element that may hold one
 * (`opaque`) touches the place asked about, and the rule then reads NVDA's buffer for it.
 */
import { openPageSession } from "./browser-session.ts";
import { ANCHOR_MARK } from "./page-state-watch.ts";
import { FOCUS_PLACE_EXPRESSION, type PageFocus } from "./focus-place.ts";

/** In the client pixels of the page's window, as NVDA gives it: device pixels, so the page divides by its own ratio. */
export interface PageRect { left: number; top: number; width: number; height: number }

export interface PageQuestion {
  /** The place the next key reads, `null` to ask about the page as a whole. */
  rect: PageRect | null;
  /** How recent a change is that still counts: an older one has had its time to reach NVDA's buffer. */
  recentMs: number;
  /** With no `rect`: say in `opaque` whether an element that may hold what the watch cannot see is drawn anywhere. */
  anywhere?: boolean;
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
  /** An element that may hold what the watch cannot see touches `rect`, or with no `rect` is drawn and `anywhere` was asked. */
  opaque: boolean;
  /** No element of the two lines was found, so what came into the page, and what moves NVDA's place, was judged by height. */
  byHeight: boolean;
  /** For how long the page held this answer for the frames after a scroll. */
  frameMs: number;
}

export interface PageChanges {
  /** `null` when the page could not be asked within `answerMs`: a dialog, a document being replaced, a lost socket. */
  ask(question: PageQuestion): Promise<PageAnswer | null>;
  /** Where the focused element is and whether it is off screen (A11-1124); `null` as for `ask`. */
  focused(): Promise<PageFocus | null>;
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
  /** element -> { at, holder, beside, putAt }: \`holder\` is the parent an element was put into, so a slot that replaces its
   *  children is known; \`putAt\` is when it came into the page, kept through its later changes. */
  const changed = new Map();
  /** One batch's changes of text length in one place: \`{ key, element, at, parts: [{ anchor, by }] }\`. */
  let moves = [];
  const ignoredMoves = new WeakSet();
  const ignored = new WeakSet();
  const ignoredHolders = new WeakSet();
  const roots = new Set();
  let activityAt = now();
  let changedAt = null;
  let scrollSeen = [scrollX, scrollY];
  /** Where the window stood at its last scroll event, and when. */
  let windowScroll = null;
  let frames = null;
  let last = { near: [], images: [], shifting: [] };

  const elementOf = (node) => !node ? null : node.nodeType === 1 ? node : node.nodeType === 11 ? node.host ?? null : node.parentElement ?? (node.parentNode && node.parentNode.host) ?? null;
  const ours = (node) => node.nodeType === 1 && node.hasAttribute("${ANCHOR_MARK}");
  /** \`beside\`: the element did not change itself, a neighbour of it was removed. */
  const note = (element, holder, beside = false) => {
    if (!element || ignored.has(element) || (holder && ignoredHolders.has(holder))) return;
    changedAt = activityAt = now();
    const putAt = holder !== null && !beside ? changedAt : changed.get(element)?.putAt;
    changed.set(element, { at: changedAt, holder, beside, putAt });
  };

  // WHAT MOVES NVDA'S PLACE (the ticket's Decision; 18180 types into an editor above a list of links). NVDA's place is an offset
  // into its buffer (\`VBufStorage_buffer_t::replaceSubtrees\`, \`nvdaHelper/vbufBase/storage.cpp\`), and a quick key moves to the
  // offset its item had before it was spoken (\`browseMode.py\` \`_quickNavScript\`, #8831). So text that makes what stands before
  // the line longer or shorter while a key runs moves the place. A same length, a style and a picture do not.
  const SILENT = "script,style,noscript,template,svg";
  /** A change older than any question counts as recent is dropped, asked about or not. */
  const MOVES_KEPT_MS = 5000;
  const rendered = (el) => el.checkVisibility({ visibilityProperty: true }) || getComputedStyle(el).display === "contents";
  const read = (el) => !el.closest(SILENT + ",[aria-hidden=true]") && rendered(el);
  /** What can still be told of an element that is out of the page: whether its own markup kept it from being read. */
  const unreadByMarkup = (el) => el.matches(SILENT + ",[hidden],[aria-hidden=true]") || el.style?.display === "none";
  const lengthOf = (text) => (text.trim() ? text.length : 0);
  const textLength = (node) => {
    if (node.nodeType === 3) return lengthOf(node.data);
    if (node.nodeType !== 1 || ours(node) || unreadByMarkup(node)) return 0;
    return [...(node.shadowRoot?.childNodes ?? []), ...node.childNodes].reduce((sum, child) => sum + textLength(child), 0);
  };
  /** The nodes that are new to the page with this batch: first seen put in, not taken out. A node moved is not one. */
  const newNodes = (records) => {
    const first = new Map();
    for (const record of records) {
      for (const node of record.removedNodes) if (!first.has(node)) first.set(node, false);
      for (const node of record.addedNodes) if (!first.has(node)) first.set(node, true);
    }
    return new Set([...first].filter(([, isNew]) => isNew).map(([node]) => node));
  };
  const within = (node, nodes) => {
    for (let at = node; at; at = at.parentNode) if (nodes.has(at)) return true;
    return false;
  };
  /**
   * Each text put in or taken out, with where: \`anchor\` is a node in the page. A removal right before the line needs no more:
   * its neighbour is then a change at the line. What was put in and taken out again within the batch is neither.
   */
  const lengthParts = (records) => {
    const fresh = newNodes(records);
    const parts = [];
    const putIn = new Map();
    const takeOut = (record, node) => {
      const came = putIn.get(node);
      putIn.delete(node);
      if (came) came.by = 0;
      else {
        const anchor = record.nextSibling ?? record.previousSibling ?? record.target;
        parts.push({ key: record.target, element: record.target, anchor, by: -textLength(node) });
      }
    };
    const putNode = (record, node) => {
      const shown = node.nodeType !== 1 || (node.isConnected && rendered(node));
      const part = { key: record.target, element: record.target, anchor: node, by: shown ? textLength(node) : 0 };
      parts.push(part);
      putIn.set(node, part);
    };
    for (const record of records) {
      // What happens inside a node that is new with this batch is already in that node's length.
      if (record.type === "attributes" || within(record.target, fresh)) continue;
      if (record.type === "childList") {
        for (const node of record.removedNodes) takeOut(record, node);
        for (const node of record.addedNodes) putNode(record, node);
      } else if (record.target.nodeType === 3) {
        const by = lengthOf(record.target.data) - lengthOf(record.oldValue);
        parts.push({ key: record.target, element: record.target.parentNode, anchor: record.target, by });
      }
    }
    return parts;
  };
  const noteMoves = (records) => {
    const at = now();
    const byKey = new Map();
    for (const { key, element: node, ...part } of lengthParts(records)) {
      const element = elementOf(node);
      if (!part.by || !element || ignoredMoves.has(key)) continue;
      if (!byKey.has(key)) byKey.set(key, { key, element, at, parts: [] });
      byKey.get(key).parts.push(part);
    }
    moves = moves.filter((move) => move.at >= at - MOVES_KEPT_MS).concat([...byKey.values()].filter((move) => read(move.element)));
  };

  /** A field's text set by a script makes no mutation: its length is read at each question, against the last one's. */
  const fieldLengths = new WeakMap();
  const noteFields = () => {
    const at = now();
    for (const field of [...roots].flatMap((root) => [...root.querySelectorAll("textarea,input")])) {
      const before = fieldLengths.get(field);
      fieldLengths.set(field, field.value.length);
      const by = field.value.length - (before ?? field.value.length);
      if (!by || field.type === "hidden" || ignoredMoves.has(field) || !read(field)) continue;
      changedAt = activityAt = at;
      moves.push({ key: field, element: field, at, field: true, parts: [{ anchor: field, by }] });
    }
  };

  const childList = (record) => {
    const added = [...record.addedNodes].filter((n) => !ours(n));
    const removed = [...record.removedNodes].filter((n) => !ours(n));
    // Text given to an element that held nothing has come into the page, as an element would have.
    const filled = !removed.length && added.some((n) => n.nodeType === 3 && n.data.trim())
      && [...record.target.childNodes].every((n) => added.includes(n));
    for (const node of added) {
      if (node.nodeType === 1) { note(node, record.target); watchWithin(node); }
      else note(elementOf(record.target), filled ? record.target.parentNode : null);
    }
    if (!removed.length) return;
    // What a removal leaves is where its neighbours are: the parent may be the whole body.
    const beside = [record.previousSibling, record.nextSibling].filter((n) => n && n.nodeType === 1);
    for (const element of beside.length ? beside : [elementOf(record.target)]) note(element, record.target, true);
  };
  const take = (records) => {
    noteMoves(records);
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
      // Two frames can run back to back, before the task that tells the page what has come into view: a task after them.
      requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(done)));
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
    observer.observe(root, { subtree: true, childList: true, attributes: true, attributeOldValue: true, characterData: true, characterDataOldValue: true });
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

  const touches = (element, rect, anyColumn = false) => {
    const r = element.getBoundingClientRect();
    if (!shown(r)) return false; // no box
    const d = devicePixelRatio;
    const edge = r.width && r.height ? 0 : 1; // an image with no size yet is a point, which may sit on the rectangle's edge
    return (anyColumn || (r.left < (rect.left + rect.width) / d + edge && r.right > rect.left / d - edge))
      && r.top < (rect.top + rect.height) / d + edge && r.bottom > rect.top / d - edge;
  };

  // WHAT COMES INTO THE PAGE IS NEAR BY READING ORDER, NOT BY WHERE IT IS DRAWN (the ticket's Decision; 18141's logo stands
  // beside the heading it is read before). NVDA's buffer is filled in the order of the browser's accessibility tree:
  // \`GeckoVBufBackend_t::fillVBuf\` (\`nvdaHelper/vbufBackends/gecko_ia2/gecko_ia2.cpp\`) follows an object's text, filling
  // each embedded object where its character stands (\`childPacc = linkGetter->next()\` ... \`fillVBuf(childPacc,\`), and
  // else \`for(CComVariant& child : varChildren)\` in the order \`getAccessibleChildren\` gives. That tree is the DOM's
  // flattened tree (a shadow root's children in the host, slotted nodes in their slot), except that Chromium moves what
  // \`aria-owns\` names under its owner, after the owner's own children. NVDA itself reads no \`aria-owns\`.
  // That is Chromium's buffer: NVDA's \`source/NVDAObjects/IAccessible/chromium.py\`
  // makes \`ChromeVBuf\` a \`GeckoVBuf\`, which \`source/virtualBuffers/gecko_ia2.py\` opens as \`backendName="gecko_ia2"\`.
  const owned = () => {
    const owners = new Map();
    for (const root of roots) {
      for (const owner of root.querySelectorAll("[aria-owns]")) {
        owner.getAttribute("aria-owns").split(/\\s+/).forEach((id, index) => {
          const element = id && (root.getElementById ?? root.ownerDocument.getElementById).call(root, id);
          if (element && !element.contains(owner) && !owners.has(element)) owners.set(element, { owner, index });
        });
      }
    }
    return owners;
  };
  const pathTo = (element, owners) => {
    const path = [];
    for (let node = element; node && !path.includes(node); node = owners.get(node)?.owner ?? node.assignedSlot ?? elementOf(node.parentNode)) path.unshift(node);
    return path;
  };
  /** Negative when \`a\` is read before \`b\`, positive when after; 0 when one holds the other. */
  const order = (a, b, owners) => {
    const [one, other] = [pathTo(a, owners), pathTo(b, owners)];
    const at = one.findIndex((node, i) => node !== other[i]);
    if (at < 0 || at >= other.length) return 0;
    const rank = (node) => owners.get(node)?.index ?? -1;
    if (rank(one[at]) !== rank(other[at])) return rank(one[at]) - rank(other[at]);
    return one[at].compareDocumentPosition(other[at]) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1;
  };
  const REPLACED = "img,svg,input,select,textarea,button,video,canvas,iframe,object,hr";
  const holdsContent = (el) => el.matches(REPLACED) || [...el.childNodes].some((n) => n.nodeType === 3 && n.data.trim());
  const overlaps = (element, rect) => {
    const r = element.getBoundingClientRect();
    const d = devicePixelRatio;
    return r.width > 0 && r.height > 0 && r.left < (rect.left + rect.width) / d && r.right > rect.left / d
      && r.top < (rect.top + rect.height) / d && r.bottom > rect.top / d;
  };
  const positionOf = (el) => getComputedStyle(el).position;
  /** Laid over the page rather than in it: what is drawn there is no part of the lines it covers. */
  const laidOver = (el) => {
    for (let node = el; node; node = node.assignedSlot ?? elementOf(node.parentNode)) if (["fixed", "sticky"].includes(positionOf(node))) return true;
    return false;
  };
  /** A \`script\` or a \`hidden\` element has no box and is never read; a \`display: contents\` one is its children. */
  const drawn = (el) => shown(el.getBoundingClientRect()) || [...el.children].some(drawn);
  /**
   * The first and the last element \`rect\` holds in reading order, what just came in itself not counted; \`null\` when it holds none.
   * \`between\`: not wholly before the first nor wholly after the last. \`before\`: read before the first.
   */
  const linesIn = (rect, arrived) => {
    const owners = owned();
    // What just came in is one of the lines only where it takes its place in the page's flow: a line replaced or still loading.
    const overlaid = new Set(arrived.filter((a) => ["absolute", "fixed", "sticky"].includes(positionOf(a))));
    const held = [...roots].flatMap((root) => [...root.querySelectorAll("*")])
      .filter((el) => holdsContent(el) && overlaps(el, rect) && el.checkVisibility({ visibilityProperty: true })
        && ![...overlaid].some((a) => a.contains(el)));
    // A sticky header over the lines is not one of them, unless nothing else is there.
    const inPage = held.filter((el) => !laidOver(el));
    const lines = inPage.length ? inPage : held;
    if (!lines.length) return null;
    const first = lines.reduce((a, b) => (order(b, a, owners) < 0 ? b : a));
    const last = lines.reduce((a, b) => (order(b, a, owners) > 0 ? b : a));
    // A container with text of its own holds the other lines, and nothing in it would be read before it: not this one.
    const firstInside = lines.reduce((a, b) => (a.contains(b) || (!b.contains(a) && order(b, a, owners) < 0) ? b : a));
    return {
      between: (element) => order(element, first, owners) >= 0 && order(element, last, owners) <= 0,
      before: (node) => order(node, firstInside, owners) < 0,
    };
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
  // With \`adopt\`, the found root is watched and says so once: only a question about a place may use that up.
  const mayHide = (el, adopt) => {
    if (el.shadowRoot && !roots.has(el.shadowRoot)) {
      if (adopt) watchWithin(el);
      return true;
    }
    return el.localName === "iframe" || el.localName === "frame" || el.localName === "object" || (el.localName.includes("-") && !el.shadowRoot);
  };
  const opaque = (rect) => [...roots].flatMap((root) => [...root.querySelectorAll("*")])
    .filter((el) => mayHide(el, rect !== null))
    .some((el) => rect ? touches(el, rect) : shown(el.getBoundingClientRect()));

  /** The changes that made what stands before the line longer or shorter; with no line found, above its height. */
  const movesPlace = (rect, lines) => {
    const above = (node) => elementOf(node).getBoundingClientRect().bottom <= rect.top / devicePixelRatio;
    const isBefore = ({ anchor }, element) => {
      const node = anchor.isConnected ? anchor : element;
      return lines ? lines.before(node) : above(node);
    };
    return moves.filter(({ element, parts }) => element.isConnected
      && parts.filter((part) => isBefore(part, element)).reduce((sum, part) => sum + part.by, 0) !== 0);
  };

  const answer = ({ rect, recentMs, anywhere }) => {
    take(observer.takeRecords());
    noteFields();
    const at = now();
    for (const [element, entry] of changed) if (entry.at < at - recentMs) changed.delete(element);
    moves = moves.filter((move) => move.at >= at - recentMs);
    const images = loading();
    const justPut = (entry) => entry.putAt !== undefined && entry.putAt >= at - recentMs;
    const arrived = [...changed].filter(([element, entry]) => justPut(entry) && element.isConnected).map(([element]) => element).concat(images);
    // Looked for only when something came in or a length changed: it walks the whole page.
    const lines = rect && (arrived.length || moves.length) ? linesIn(rect, arrived) : null;
    const byHeight = Boolean(rect) && (arrived.length > 0 || moves.length > 0) && !lines;
    const placed = lines?.between ?? ((element) => touches(element, rect, true));
    const comesBetween = (element) => drawn(element) && placed(element);
    const near = rect
      ? [...changed].filter(([element, entry]) => element.isConnected && (justPut(entry) ? comesBetween(element) : touches(element, rect)))
      : [...changed];
    const shifting = rect ? movesPlace(rect, lines) : [];
    const nearImages = rect ? images.filter(comesBetween) : images;
    last = { near, images: nearImages, shifting };
    const nearAt = near.map(([, entry]) => entry.at).concat(shifting.map((move) => move.at));
    return {
      origin: performance.timeOrigin, ready: document.readyState === "complete",
      stillForMs: images.length ? 0 : at - activityAt,
      sinceChangeMs: changedAt === null ? null : at - changedAt,
      changed: changed.size > 0 || images.length > 0 || moves.some((move) => move.field),
      nearStillForMs: nearImages.length ? 0 : nearAt.length ? at - Math.max(...nearAt) : null,
      // Read only when it can matter: it walks the whole page.
      opaque: rect || anywhere ? opaque(rect) : false,
      byHeight,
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
      // Nor what is put into the body or taken out of it from then on.
      for (const { key } of last.shifting) if (key !== document.body && key !== document.documentElement) ignoredMoves.add(key);
      moves = moves.filter((move) => !last.shifting.includes(move));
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
    focused: () => bounded(async () => ((await inPage(FOCUS_PLACE_EXPRESSION)) ?? null) as PageFocus | null),
    ignore: async () => {
      await bounded(() => inPage("globalThis.a11ign?.ignore()"));
    },
    close: () => {
      closed = true;
      drop();
    },
  };
}
