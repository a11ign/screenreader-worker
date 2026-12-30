/**
 * The dialog watch inside the page's frames (A11-867). `dialog-watch.ts` sees the top document only; allbirds.com opens its
 * signup dialog in a cross-site frame.
 *
 * One DevTools session is held on the page from the install to the collect. It attaches to every frame, a frame in another
 * process and a frame in a frame included, and installs the page-side watch of `dialog-watch.ts` in each document as it
 * appears. Frames are not paused: that would change the timing of the page being captured.
 *
 * A dialog in a frame is open only while the frame is SHOWN, which a document cannot tell of itself: sites preload hidden
 * signup frames. So the parent document watches each frame element, and `createFrameDialogs` puts the two together.
 *
 * A report is late by however long it took to arrive (A11-1140), so each document's clock is asked for its offset to the
 * worker's at its first report, and the page's own time of each change is placed by it when the log is read.
 *
 * A top document that loads again takes its own watch with it, and the capture's `dialogEvents` is then `null`, whatever the
 * frames reported: nothing here has to tell its frames going away from a dialog closing.
 */
import { dialogWatchExpression, onWorkerClock, sampleClockOffset, COLLECT_DIALOG_WATCH_EXPRESSION, PAGE_CLOCK_EXPRESSION, type DialogWatchEntry, SCROLL_LOG_LIMIT } from "./dialog-watch.ts";
import { DIALOG_ROLES, DIALOG_TRIGGERS, type DialogTrigger } from "./capture-events.ts";
import { functionWithRealTimers, withRealTimers } from "./held-timers.ts";

/** The function each document reports through. */
const BINDING = "__a11yFrameDialog";
/** How often a parent document looks at its frame elements: a class, a media query or a transition can show one. */
const SHOWN_POLL_MS = 100;
/** The entries of all frames together, as the top document's log is capped. */
const FRAME_LOG_LIMIT = 500;
/** The longest the install and the collect wait for the frames, and the collect for the clocks: a page that keeps adding them must not hold a capture. */
const SETTLE_TIMEOUT_MS = 2_000;
/** The longest name the page-side rules give; a report the page forged is held to it too. */
const NAME_LIMIT = 80;
/** A document, a frame or a target that went away while it was being asked: normal on a live page, and not a failure. */
const GONE = /Cannot find context|context was destroyed|Session with given id not found|Target closed|navigated or closed|No frame |Frame with the given id|Cannot find object|Could not find object|does not belong to the document|No node with given id/i;

// Why a frame's dialogs may be missing from the log, when no call said so itself.
const NOT_WATCHED = "a frame's document was not watched to the end";
const NEVER_SHOWN = "a frame was never known to be shown";
const UNKNOWN_DOCUMENT = "a dialog was reported by a document that was not watched";

/** What the collect says about the frames, so "no dialog in a frame" and "frames were not watched" read differently. */
export type FrameWatchReport = { watched: number; failed: number; error: string | null };

export type DialogFrameWatch = { stop: () => Promise<{ entries: DialogWatchEntry[]; report: FrameWatchReport }> };

/** The reports of a capture's watches (a reload ends one and starts another) as one; `null` when no frame watch ran. */
export function joinFrameReports(reports: readonly (FrameWatchReport | null | undefined)[]): FrameWatchReport | null {
  const ran = reports.filter((report) => !!report);
  if (!ran.length) return null;
  return ran.reduce((all, one) => ({ watched: all.watched + one.watched, failed: all.failed + one.failed, error: all.error ?? one.error }));
}

// ---- which dialogs are open, from what each frame and its parent say -------------------------------------------

/** What to add to a document's times to have the worker's; `null` while it is not known. */
type DocumentClock = { offset: number | null };
/**
 * When something happened: `atEpochMs` on the worker's clock, taken from when word of it arrived, so never too early; `page`
 * is the document's own time of it, where the document said one.
 */
type When = { atEpochMs: number; page?: { atMs: number; clock: DocumentClock } };

/** The document's time where its offset is known, and never later than the arrival says. */
const placedAt = ({ atEpochMs, page }: When): number =>
  page && page.clock.offset !== null ? Math.min(Math.round(page.atMs + page.clock.offset), atEpochMs) : atEpochMs;

type FrameDialog = When & {
  role: DialogWatchEntry["role"]; name: string | null; modal: boolean; trigger: DialogTrigger; entered: boolean;
  before?: DialogWatchEntry["before"];
  /** Set once it was there while its frame was hidden: what opens it then is the frame being shown, not the page inside. */
  heldHidden: boolean;
  /** The open instance's entry number; `null` while it is not counted as open. */
  openAs: number | null;
};
/** `listedBy` is the DevTools session of the process that last listed the frame; `undefined` for the page's own. */
type Frame = {
  parentId: string; listedBy: string | undefined; shown: boolean | null; dialogs: Map<number, FrameDialog>;
  /** When it was last shown after being hidden: no dialog in it, or under it, opened before that. */
  revealed?: When;
};
/** When something happened to a dialog, and what the page was taken to have done it for. */
type Moment = When & { trigger: DialogTrigger };

/** The entries of the frames' dialogs: one `opened` and at most one `closed` for each time a dialog counted as open. */
function createFrameLog() {
  const log: (DialogWatchEntry & When & { notBefore?: When[] })[] = [];
  const entered = new Set<number>();
  let instances = 0;
  const push = (kind: DialogWatchEntry["kind"], dialog: FrameDialog, { atEpochMs, page, trigger }: Moment, extra: { before?: DialogWatchEntry["before"]; notBefore?: When[] } = {}) => {
    if (log.length >= FRAME_LOG_LIMIT) return;
    log.push({ kind, id: dialog.openAs!, role: dialog.role, name: dialog.name, modal: dialog.modal, atEpochMs, page, trigger, focusMovedIn: null, inFrame: true, ...extra });
  };
  const noteEntered = (dialog: FrameDialog) => { if (dialog.entered && dialog.openAs !== null) entered.add(dialog.openAs); };
  return {
    open(dialog: FrameDialog, when: When, notBefore: When[]) {
      dialog.openAs = instances++;
      noteEntered(dialog);
      if (dialog.heldHidden) push("opened", dialog, { ...when, trigger: "unknown" }, { notBefore });
      else push("opened", dialog, dialog, { notBefore, ...(dialog.before ? { before: dialog.before } : {}) });
    },
    close(dialog: FrameDialog, when: When, trigger: DialogTrigger = "unknown") {
      if (dialog.openAs === null) return;
      push("closed", dialog, { ...when, trigger });
      dialog.openAs = null;
    },
    noteEntered,
    /** In time order, each placed by what is known by now of its document's clock. */
    entries(): DialogWatchEntry[] {
      const openedAt = new Map<number, number>();
      return log.map((logged) => {
        const { page, notBefore = [], ...entry } = logged;
        // Two documents' offsets can differ by a few ms: a dialog never closes before it opened.
        const atEpochMs = Math.max(placedAt({ atEpochMs: entry.atEpochMs, page }), ...notBefore.map(placedAt), openedAt.get(entry.id) ?? 0);
        if (entry.kind === "opened") openedAt.set(entry.id, atEpochMs);
        return { ...entry, atEpochMs, focusMovedIn: entered.has(entry.id) };
      }).sort((a, b) => a.atEpochMs - b.atEpochMs);
    },
  };
}

/**
 * The frames under the top document. A frame whose parent is not listed is a child of the top document, which is always shown.
 * `lost` is told of a frame whose dialog goes while nothing has said whether the frame is shown.
 */
function createFrameTree(log: ReturnType<typeof createFrameLog>, lost: (frameId: string) => void) {
  const frames = new Map<string, Frame>();
  /** `true` shown, `false` hidden here or above, `null` not yet known. */
  const visibility = (frameId: string): boolean | null => {
    const frame = frames.get(frameId);
    if (!frame) return true;
    const above = visibility(frame.parentId);
    if (frame.shown === false || above === false) return false;
    return frame.shown === null ? null : above;
  };
  /** The reveals of a frame and of those above it. */
  const revealsOf = (frameId: string): When[] => {
    const frame = frames.get(frameId);
    if (!frame) return [];
    return [...(frame.revealed ? [frame.revealed] : []), ...revealsOf(frame.parentId)];
  };
  const childrenOf = (frameId: string): string[] => [...frames].filter(([, frame]) => frame.parentId === frameId).map(([id]) => id);
  /** Before a dialog is forgotten. Hidden is an answer: only "not known" is a loss. */
  const noteLoss = (frameId: string) => {
    if (visibility(frameId) === null) lost(frameId);
  };
  const closeAll = (frameId: string, atEpochMs: number) => {
    for (const dialog of frames.get(frameId)?.dialogs.values() ?? []) { noteLoss(frameId); log.close(dialog, { atEpochMs }); }
    frames.get(frameId)?.dialogs.clear();
  };
  const remove = (frameId: string, atEpochMs: number) => {
    for (const child of childrenOf(frameId)) remove(child, atEpochMs);
    closeAll(frameId, atEpochMs);
    frames.delete(frameId);
  };
  return {
    frames, childrenOf, remove, noteLoss,
    /** Opens and closes what a change of visibility changed. */
    reconcile(when: When) {
      for (const [frameId, frame] of frames) {
        const visible = visibility(frameId);
        for (const dialog of frame.dialogs.values()) {
          if (visible === false) { dialog.heldHidden = true; log.close(dialog, when); }
          if (visible === true && dialog.openAs === null) log.open(dialog, when, revealsOf(frameId));
        }
      }
    },
    /**
     * The frame's document went (it navigated): its dialogs close and its frames go; the element that holds it stays.
     * `next` is the session of the document that replaced it from another process: the frames it has listed are its own (A11-1016).
     */
    documentGone(frameId: string, atEpochMs: number, next?: { sessionId: string | undefined }) {
      for (const child of childrenOf(frameId)) if (!next || frames.get(child)!.listedBy !== next.sessionId) remove(child, atEpochMs);
      closeAll(frameId, atEpochMs);
    },
  };
}

/** The frames of one page and the dialogs in them, as entries of the dialog log. */
export function createFrameDialogs(lost: (frameId: string) => void = () => {}) {
  const log = createFrameLog();
  const { frames, childrenOf, remove, reconcile, documentGone, noteLoss } = createFrameTree(log, lost);
  const dialogIn = (frameId: string, id: number) => frames.get(frameId)?.dialogs.get(id);
  return {
    childrenOf, remove, documentGone, entries: log.entries,
    listed: () => [...frames].map(([frameId, { shown }]) => ({ frameId, shownKnown: shown !== null })),
    attach(frameId: string, parentId: string, listedBy?: string) {
      const frame = frames.get(frameId);
      if (frame) Object.assign(frame, { parentId, listedBy }); else frames.set(frameId, { parentId, listedBy, shown: null, dialogs: new Map() });
    },
    parentOf: (frameId: string) => frames.get(frameId)?.parentId ?? null,
    shown(frameId: string, shown: boolean, atEpochMs: number, page?: When["page"]) {
      const frame = frames.get(frameId);
      if (!frame) return;
      if (shown && frame.shown === false) frame.revealed = { atEpochMs, page };
      frame.shown = shown;
      reconcile({ atEpochMs, page });
    },
    /** `false` when the frame is not listed, so the dialog cannot be placed. */
    opened(frameId: string, id: number, dialog: Omit<FrameDialog, "heldHidden" | "openAs">) {
      const frame = frames.get(frameId);
      if (!frame) return false;
      frame.dialogs.set(id, { ...dialog, heldHidden: false, openAs: null });
      reconcile(dialog);
      return true;
    },
    closed(frameId: string, id: number, { trigger, ...when }: Moment) {
      const dialog = dialogIn(frameId, id);
      if (!dialog) return;
      noteLoss(frameId);
      log.close(dialog, when, trigger);
      frames.get(frameId)!.dialogs.delete(id);
    },
    entered(frameId: string, id: number) {
      const dialog = dialogIn(frameId, id);
      if (!dialog) return;
      dialog.entered = true;
      log.noteEntered(dialog);
    },
  };
}

// ---- the page side of the parent: is each frame element shown? ----------------------------------------------------

/**
 * Runs on a frame element, in its parent's document: reports now and at every change whether the frame is shown. The rules are
 * the dialog watch's own (rendered, not under `aria-hidden="true"`), plus a box to be seen in.
 */
const WATCH_FRAME_ELEMENT_FUNCTION = `function (binding, frameId) {
  const element = this;
  const watches = window.__a11yFrameShown || (window.__a11yFrameShown = new Map());
  if (watches.has(frameId)) watches.get(frameId).end();
  let was = null;
  const isShown = () => {
    if (!element.isConnected || element.closest("[aria-hidden='true']")) return false;
    if (typeof element.checkVisibility === "function" && !element.checkVisibility()) return false;
    const box = element.getBoundingClientRect();
    return getComputedStyle(element).visibility !== "hidden" && box.width > 0 && box.height > 0;
  };
  const look = () => {
    const shown = isShown();
    if (shown === was || !element.isConnected) return;
    was = shown;
    window[binding](JSON.stringify({ kind: "shown", frameId, shown, atEpochMs: performance.timeOrigin + performance.now() }));
  };
  const timer = setInterval(() => look(), ${SHOWN_POLL_MS});
  watches.set(frameId, { end: () => { look(); clearInterval(timer); } });
  look();
}`;

const END_FRAME_ELEMENT_WATCHES_EXPRESSION = `(() => {
  for (const watch of (window.__a11yFrameShown || new Map()).values()) watch.end();
  delete window.__a11yFrameShown;
})()`;

// ---- the DevTools session ------------------------------------------------------------------------------------------

/* eslint-disable @typescript-eslint/no-explicit-any -- CDP events and binding payloads are untyped JSON */
type Session = {
  send: (method: string, params: Record<string, unknown>, sessionId?: string) => Promise<any>;
  onEvent: (handler: (method: string, params: any, sessionId?: string) => void) => void;
  dropped: () => boolean;
  close: () => void;
};
type Context = { sessionId: string | undefined; contextId: number };

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** Waits until `calls` is empty, those added meanwhile included, for `SETTLE_TIMEOUT_MS` at most; `false` at that limit. */
async function answeredInTime(calls: ReadonlySet<Promise<void>>): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<false>((resolve) => { timer = setTimeout(() => resolve(false), SETTLE_TIMEOUT_MS); });
  const drain = (async () => { while (calls.size) await Promise.all(calls); return true; })();
  const inTime = await Promise.race([drain, late]);
  clearTimeout(timer);
  return inTime;
}

/** What one watch holds: the dialogs so far, the document each frame shows now, and the calls still waiting for a reply. */
function createWatchState(session: Session) {
  const pending = new Set<Promise<void>>();
  /** The clocks still being asked: apart from `pending`, since a capture is not held or marked for one. */
  const sampling = new Set<Promise<void>>();
  const report: FrameWatchReport = { watched: 0, failed: 0, error: null };
  /** The frames and documents already in `failed`, so each counts once. */
  const lost = new Set<string>();
  /** `what` is a frame's id, or a document that has no frame known. */
  const lose = (what: string, why: string) => {
    if (lost.has(what)) return;
    lost.add(what);
    report.failed += 1;
    report.error ??= why;
  };
  return {
    session, report, lose,
    dialogs: createFrameDialogs((frameId) => lose(frameId, NEVER_SHOWN)),
    /** The documents the page-side watch was installed in. */
    installed: new WeakSet<Context>(),
    sampling,
    /** One for each document that has reported. */
    clocks: new WeakMap<Context, DocumentClock>(),
    /** Set once the frames are counted: what the page does after that is no part of the capture. */
    counted: false,
    /** Set once nothing more may be sent: a `send` on a closed session opens another socket. */
    stopped: false,
    /** The top document's included. */
    contexts: new Map<string, Context>(),
    topFrameId: "",
    /** True while the watch is being installed. */
    initial: true,
    /** `stillThere` says whether the frame asked about still is: a failure to reach one that went is not a failure. */
    run(work: () => Promise<void>, frameId: string, stillThere: () => boolean = () => true) {
      const failed = (error: unknown) => { if (!GONE.test(messageOf(error)) && stillThere()) lose(frameId, messageOf(error)); };
      const task: Promise<void> = work().catch(failed).finally(() => pending.delete(task));
      pending.add(task);
    },
    async settle() {
      if (!await answeredInTime(pending)) report.error ??= "not every frame answered in time";
    },
  };
}
type WatchState = ReturnType<typeof createWatchState>;

/** The clock of a document, asked for at its first report; its offset is filled in when the answers are. */
function clockOf(state: WatchState, context: Context): DocumentClock {
  const known = state.clocks.get(context);
  if (known) return known;
  const clock: DocumentClock = { offset: null };
  state.clocks.set(context, clock);
  const { session } = state;
  const { sessionId, contextId } = context;
  const expression = withRealTimers(PAGE_CLOCK_EXPRESSION);
  const readPageClock = async () => (await session.send("Runtime.evaluate", { expression, contextId, returnByValue: true }, sessionId))?.result?.value;
  const task: Promise<void> = sampleClockOffset(readPageClock, () => !state.stopped && !session.dropped())
    .then((offset) => { clock.offset = offset; state.sampling.delete(task); });
  state.sampling.add(task);
  return clock;
}

/** Has the parent document report whether this frame's element is shown. */
function watchElement(state: WatchState, frameId: string) {
  state.run(async () => {
    const parentId = state.dialogs.parentOf(frameId);
    const parent = parentId === null ? undefined : state.contexts.get(parentId);
    if (!parent) return; // the parent's document is not there yet: its context will ask again
    const { session } = state;
    const { sessionId, contextId } = parent;
    await session.send("Runtime.addBinding", { name: BINDING }, sessionId);
    const { backendNodeId } = await session.send("DOM.getFrameOwner", { frameId }, sessionId);
    const { object } = await session.send("DOM.resolveNode", { backendNodeId, executionContextId: contextId }, sessionId);
    const reply = await session.send("Runtime.callFunctionOn", {
      objectId: object.objectId, functionDeclaration: functionWithRealTimers(WATCH_FRAME_ELEMENT_FUNCTION), arguments: [{ value: BINDING }, { value: frameId }],
    }, sessionId);
    if (reply?.exceptionDetails) throw new Error(`a frame element could not be watched: ${reply.exceptionDetails.text}`);
  }, frameId, () => state.dialogs.parentOf(frameId) !== null);
}

function forgetDocument(state: WatchState, frameId: string, next?: Context) {
  const moved = next && state.contexts.get(frameId)?.sessionId !== next.sessionId ? next : undefined;
  state.contexts.delete(frameId);
  if (frameId !== state.topFrameId) state.dialogs.documentGone(frameId, Date.now(), moved);
}

/**
 * `swap` is a frame moving to another process: the element stays, the old process's document does not. The old and the new
 * process report on one socket in no fixed order, so the document held may already be the new one (A11-1016).
 */
function forgetSwappedDocument(state: WatchState, frameId: string, sessionId: string | undefined) {
  const held = state.contexts.get(frameId);
  if (held && held.sessionId === sessionId) forgetDocument(state, frameId);
}

/** Forgets every document of the frames `gone` picks. */
function forgetDocumentsWhere(state: WatchState, gone: (context: Context) => boolean) {
  for (const [frameId, context] of state.contexts) if (gone(context)) forgetDocument(state, frameId);
}

// The binding is added again for EACH new document: added once per session, it did not reach the real document of a
// cross-site frame, which attaches empty and then loads.
function watchNewDocument(state: WatchState, frameId: string, context: Context) {
  if (state.contexts.has(frameId)) forgetDocument(state, frameId, context);
  state.contexts.set(frameId, context);
  const { session } = state;
  const { sessionId, contextId } = context;
  const { initial } = state;
  state.run(async () => {
    await session.send("Runtime.addBinding", { name: BINDING }, sessionId);
    if (frameId !== state.topFrameId) {
      const expression = withRealTimers(dialogWatchExpression({ binding: BINDING, initial }));
      const reply = await session.send("Runtime.evaluate", { expression, contextId, returnByValue: true }, sessionId);
      if (reply?.exceptionDetails) throw new Error(`the watch could not be installed in a frame: ${reply.exceptionDetails.text}`);
      state.installed.add(context);
      state.report.watched += 1;
      watchElement(state, frameId);
    }
    state.dialogs.childrenOf(frameId).forEach((child) => watchElement(state, child));
  }, frameId, () => state.contexts.get(frameId) === context);
}

/** Has the target send its frames, their documents and the frames in other processes under it. */
async function subscribe(state: WatchState, sessionId?: string) {
  const { session } = state;
  await session.send("Page.enable", {}, sessionId);
  // The frames already there announce no attach, in a frame's process as in the page's. Listed before their documents are.
  const { frameTree } = await session.send("Page.getFrameTree", {}, sessionId);
  attachTree(state, frameTree, sessionId);
  await session.send("Runtime.enable", {}, sessionId);
  await session.send("Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: false, flatten: true }, sessionId);
}

/** A11-969: the report's `before`, held to its shape and bounded, as the page can call the binding with anything. */
function beforeReport(before: any): DialogWatchEntry["before"] {
  if (!Array.isArray(before?.scrolls)) return undefined;
  const ms = (value: unknown) => (Number.isFinite(value) ? (value as number) : null);
  const scrolls = before.scrolls.slice(-SCROLL_LOG_LIMIT).flatMap((s: any) => [s?.msBefore, s?.x, s?.y].every(Number.isFinite)
    ? [{ msBefore: s.msBefore as number, target: String(s.target).slice(0, NAME_LIMIT), x: s.x as number, y: s.y as number }] : []);
  return { scrolls, scrollMsBefore: ms(before.scrollMsBefore), keyMsBefore: ms(before.keyMsBefore), focusMsBefore: ms(before.focusMsBefore) };
}

/**
 * A dialog report as the watch sends it; `null` for anything else. The page can call the binding too, and what it makes up
 * must still be a `DialogEvent`. `atEpochMs` is placed from the report's arrival; `pageAtMs` is the document's own time.
 */
function dialogReport(message: any) {
  const { kind, id, role, name, modal, atEpochMs, sentAtMs, trigger, focusMovedIn } = message;
  const wellFormed = Number.isInteger(id) && DIALOG_ROLES.includes(role) && DIALOG_TRIGGERS.includes(trigger)
    && (name === null || typeof name === "string") && typeof modal === "boolean" && Number.isFinite(atEpochMs) && Number.isFinite(sentAtMs);
  if (!wellFormed) return null;
  const before = beforeReport(message.before);
  return {
    ...(before ? { before } : {}),
    kind, id: id as number, role: role as DialogWatchEntry["role"], name: name?.slice(0, NAME_LIMIT) ?? null, modal: modal as boolean,
    atEpochMs: onWorkerClock(atEpochMs, sentAtMs), pageAtMs: atEpochMs as number, trigger: trigger as DialogTrigger, entered: focusMovedIn === true,
  };
}

/** A parent document's word on one of its frame elements. A report with no time of its own is dated by its arrival. */
function fromParent(state: WatchState, parentId: string, message: any) {
  if (state.dialogs.parentOf(message.frameId) !== parentId) return;
  const page = Number.isFinite(message.atEpochMs)
    ? { atMs: message.atEpochMs as number, clock: clockOf(state, state.contexts.get(parentId)!) } : undefined;
  state.dialogs.shown(message.frameId, message.shown === true, Date.now(), page);
}

/** A frame document's word on one of its dialogs. */
function fromDialog(state: WatchState, frameId: string, message: any) {
  const report = dialogReport(message);
  if (!report) return;
  const { pageAtMs, ...dialog } = report;
  const timed = { ...dialog, page: { atMs: pageAtMs, clock: clockOf(state, state.contexts.get(frameId)!) } };
  if (dialog.kind === "opened") {
    // The top document is not listed and has its own watch: a report under its name is the page's doing.
    if (!state.dialogs.opened(frameId, dialog.id, timed) && frameId !== state.topFrameId) state.lose(frameId, UNKNOWN_DOCUMENT);
  } else if (dialog.kind === "closed") state.dialogs.closed(frameId, dialog.id, timed);
}

/** One report of a document's watch: what a frame element does (from its parent), or what a dialog does (from its own). */
function fromBinding(state: WatchState, frameId: string, message: any) {
  if (message.kind === "shown") fromParent(state, frameId, message);
  else if (message.kind === "entered") state.dialogs.entered(frameId, message.id);
  else fromDialog(state, frameId, message);
}

type EventHandlers = Record<string, (params: any, sessionId?: string) => void>;

/** A frame appearing and going, in this process or another. */
function frameEvents(state: WatchState): EventHandlers {
  return {
    "Target.attachedToTarget": ({ sessionId, targetInfo }, parentSessionId) => {
      if (targetInfo?.type !== "iframe") return;
      state.dialogs.attach(targetInfo.targetId, targetInfo.parentFrameId ?? state.topFrameId, parentSessionId);
      state.run(async () => { await subscribe(state, sessionId); watchElement(state, targetInfo.targetId); }, targetInfo.targetId);
    },
    "Target.detachedFromTarget": ({ sessionId }) => forgetDocumentsWhere(state, (context) => context.sessionId === sessionId),
    "Page.frameAttached": ({ frameId, parentFrameId }, sessionId) => {
      state.dialogs.attach(frameId, parentFrameId, sessionId);
      watchElement(state, frameId);
    },
    "Page.frameDetached": ({ frameId, reason }, sessionId) => {
      if (reason === "swap") return forgetSwappedDocument(state, frameId, sessionId);
      state.contexts.delete(frameId);
      state.dialogs.remove(frameId, Date.now());
    },
  };
}

/** A document coming and going in a frame, and what its watch reports. */
function documentEvents(state: WatchState): EventHandlers {
  const frameOfContext = (sessionId: string | undefined, contextId: number) =>
    [...state.contexts].find(([, context]) => context.sessionId === sessionId && context.contextId === contextId)?.[0];
  return {
    "Runtime.executionContextCreated": ({ context }, sessionId) => {
      const { isDefault, frameId } = context.auxData ?? {};
      if (isDefault && frameId) watchNewDocument(state, frameId, { sessionId, contextId: context.id });
    },
    "Runtime.executionContextDestroyed": ({ executionContextId }, sessionId) => {
      const frameId = frameOfContext(sessionId, executionContextId);
      if (frameId) forgetDocument(state, frameId);
    },
    "Runtime.executionContextsCleared": (_params, sessionId) => forgetDocumentsWhere(state, (context) => context.sessionId === sessionId),
    "Runtime.bindingCalled": ({ name, payload, executionContextId }, sessionId) => {
      if (name !== BINDING) return;
      const frameId = frameOfContext(sessionId, executionContextId);
      // The page can call the binding too: what does not parse is not the watch's.
      try {
        const message = JSON.parse(payload);
        if (frameId) fromBinding(state, frameId, message);
        else if (dialogReport(message)?.kind === "opened") state.lose(`${sessionId}/${executionContextId}`, UNKNOWN_DOCUMENT);
      } catch (error) { void error; }
    },
  };
}

/** The frames already there, whose attach happened before the session. */
function attachTree(state: WatchState, tree: any, sessionId?: string) {
  for (const child of tree.childFrames ?? []) {
    state.dialogs.attach(child.frame.id, tree.frame.id, sessionId);
    attachTree(state, child, sessionId);
  }
}

async function startWatching(state: WatchState) {
  const { session } = state;
  const events: EventHandlers = { ...frameEvents(state), ...documentEvents(state) };
  session.onEvent((method, params, sessionId) => { if (!state.counted) events[method]?.(params, sessionId); });
  const { frameTree } = await session.send("Page.getFrameTree", {});
  state.topFrameId = frameTree.frame.id;
  await subscribe(state);
  await state.settle();
  state.initial = false;
}

/** A frame still in the tree whose dialogs would not have been recorded. */
function countUnwatched({ dialogs, contexts, installed, lose }: WatchState) {
  for (const { frameId, shownKnown } of dialogs.listed()) {
    const held = contexts.get(frameId);
    if (!held || !installed.has(held)) lose(frameId, NOT_WATCHED);
    else if (!shownKnown) lose(frameId, NEVER_SHOWN);
  }
}

async function stopWatching(state: WatchState) {
  const { session, report } = state;
  // Asked before anything is sent: a `send` on a dropped session opens another socket, which subscribes to nothing.
  if (session.dropped()) {
    state.stopped = true;
    session.close();
    report.error ??= "the DevTools session dropped, so frames were not watched throughout";
    return { entries: state.dialogs.entries(), report };
  }
  try {
    // Each reply comes after what the call made the page report, so the log is complete once they are all in.
    for (const [frameId, { sessionId, contextId }] of state.contexts) {
      state.run(async () => {
        if (frameId !== state.topFrameId) await session.send("Runtime.evaluate", { expression: COLLECT_DIALOG_WATCH_EXPRESSION, contextId, returnByValue: true }, sessionId);
        await session.send("Runtime.evaluate", { expression: END_FRAME_ELEMENT_WATCHES_EXPRESSION, contextId }, sessionId);
      }, frameId);
    }
    await state.settle();
    countUnwatched(state);
    state.counted = true;
    // At the limit those documents keep the arrival's time, which is not an error: no dialog is lost.
    await answeredInTime(state.sampling);
  } finally {
    state.stopped = true;
    session.close();
  }
  return { entries: state.dialogs.entries(), report };
}

/** Starts the watch over the page's frames. Never throws: a session that cannot be had is a watch that reports why. */
export async function startDialogFrameWatch(openSession: () => Session): Promise<DialogFrameWatch> {
  let session: Session | null = null;
  let state: WatchState | null = null;
  try {
    session = openSession();
    state = createWatchState(session);
    const watched = state;
    await startWatching(watched);
    return { stop: () => stopWatching(watched) };
  } catch (error) {
    if (state) state.stopped = true;
    session?.close();
    const report = { watched: 0, failed: 0, error: messageOf(error) };
    return { stop: async () => ({ entries: [], report }) };
  }
}
