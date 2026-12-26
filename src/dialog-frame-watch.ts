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
 * A top document that loads again takes its own watch with it, and the capture's `dialogEvents` is then `null`, whatever the
 * frames reported: nothing here has to tell its frames going away from a dialog closing.
 */
import { dialogWatchExpression, onWorkerClock, COLLECT_DIALOG_WATCH_EXPRESSION, type DialogWatchEntry, SCROLL_LOG_LIMIT } from "./dialog-watch.ts";
import { DIALOG_ROLES, DIALOG_TRIGGERS, type DialogTrigger } from "./capture-events.ts";
import { functionWithRealTimers, withRealTimers } from "./held-timers.ts";

/** The function each document reports through. */
const BINDING = "__a11yFrameDialog";
/** How often a parent document looks at its frame elements: a class, a media query or a transition can show one. */
const SHOWN_POLL_MS = 100;
/** The entries of all frames together, as the top document's log is capped. */
const FRAME_LOG_LIMIT = 500;
/** The longest the install and the collect wait for the frames: a page that keeps adding them must not hold a capture. */
const SETTLE_TIMEOUT_MS = 2_000;
/** The longest name the page-side rules give; a report the page forged is held to it too. */
const NAME_LIMIT = 80;
/** A document, a frame or a target that went away while it was being asked: normal on a live page, and not a failure. */
const GONE = /Cannot find context|context was destroyed|Session with given id not found|Target closed|navigated or closed|No frame |Frame with the given id|Cannot find object|Could not find object|does not belong to the document|No node with given id/i;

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

type FrameDialog = {
  role: DialogWatchEntry["role"]; name: string | null; modal: boolean; atEpochMs: number; trigger: DialogTrigger; entered: boolean;
  before?: DialogWatchEntry["before"];
  /** Set once it was there while its frame was hidden: what opens it then is the frame being shown, not the page inside. */
  heldHidden: boolean;
  /** The open instance's entry number; `null` while it is not counted as open. */
  openAs: number | null;
};
type Frame = { parentId: string; shown: boolean | null; dialogs: Map<number, FrameDialog> };
/** When something happened to a dialog, and what the page was taken to have done it for. */
type Moment = { atEpochMs: number; trigger: DialogTrigger };

/** The entries of the frames' dialogs: one `opened` and at most one `closed` for each time a dialog counted as open. */
function createFrameLog() {
  const log: DialogWatchEntry[] = [];
  const entered = new Set<number>();
  let instances = 0;
  const push = (kind: DialogWatchEntry["kind"], dialog: FrameDialog, { atEpochMs, trigger }: Moment, before?: DialogWatchEntry["before"]) => {
    if (log.length >= FRAME_LOG_LIMIT) return;
    log.push({ kind, id: dialog.openAs!, role: dialog.role, name: dialog.name, modal: dialog.modal, atEpochMs, trigger, focusMovedIn: null, inFrame: true, ...(before ? { before } : {}) });
  };
  const noteEntered = (dialog: FrameDialog) => { if (dialog.entered && dialog.openAs !== null) entered.add(dialog.openAs); };
  return {
    open(dialog: FrameDialog, atEpochMs: number) {
      dialog.openAs = instances++;
      noteEntered(dialog);
      push("opened", dialog, dialog.heldHidden ? { atEpochMs, trigger: "unknown" } : dialog, dialog.heldHidden ? undefined : dialog.before);
    },
    close(dialog: FrameDialog, atEpochMs: number, trigger: DialogTrigger = "unknown") {
      if (dialog.openAs === null) return;
      push("closed", dialog, { atEpochMs, trigger });
      dialog.openAs = null;
    },
    noteEntered,
    entries: (): DialogWatchEntry[] =>
      log.map((entry) => ({ ...entry, focusMovedIn: entered.has(entry.id) })).sort((a, b) => a.atEpochMs - b.atEpochMs),
  };
}

/** The frames under the top document. A frame whose parent is not listed is a child of the top document, which is always shown. */
function createFrameTree(log: ReturnType<typeof createFrameLog>) {
  const frames = new Map<string, Frame>();
  /** `true` shown, `false` hidden here or above, `null` not yet known. */
  const visibility = (frameId: string): boolean | null => {
    const frame = frames.get(frameId);
    if (!frame) return true;
    const above = visibility(frame.parentId);
    if (frame.shown === false || above === false) return false;
    return frame.shown === null ? null : above;
  };
  const childrenOf = (frameId: string): string[] => [...frames].filter(([, frame]) => frame.parentId === frameId).map(([id]) => id);
  const closeAll = (frameId: string, atEpochMs: number) => {
    for (const dialog of frames.get(frameId)?.dialogs.values() ?? []) log.close(dialog, atEpochMs);
    frames.get(frameId)?.dialogs.clear();
  };
  const remove = (frameId: string, atEpochMs: number) => {
    for (const child of childrenOf(frameId)) remove(child, atEpochMs);
    closeAll(frameId, atEpochMs);
    frames.delete(frameId);
  };
  return {
    frames, childrenOf, remove,
    /** Opens and closes what a change of visibility changed. */
    reconcile(atEpochMs: number) {
      for (const [frameId, frame] of frames) {
        const visible = visibility(frameId);
        for (const dialog of frame.dialogs.values()) {
          if (visible === false) { dialog.heldHidden = true; log.close(dialog, atEpochMs); }
          if (visible === true && dialog.openAs === null) log.open(dialog, atEpochMs);
        }
      }
    },
    /** The frame's document went (it navigated): its dialogs close and its frames go; the element that holds it stays. */
    documentGone(frameId: string, atEpochMs: number) {
      for (const child of childrenOf(frameId)) remove(child, atEpochMs);
      closeAll(frameId, atEpochMs);
    },
  };
}

/** The frames of one page and the dialogs in them, as entries of the dialog log. */
export function createFrameDialogs() {
  const log = createFrameLog();
  const { frames, childrenOf, remove, reconcile, documentGone } = createFrameTree(log);
  const dialogIn = (frameId: string, id: number) => frames.get(frameId)?.dialogs.get(id);
  return {
    childrenOf, remove, documentGone, entries: log.entries,
    attach(frameId: string, parentId: string) {
      const frame = frames.get(frameId);
      if (frame) frame.parentId = parentId; else frames.set(frameId, { parentId, shown: null, dialogs: new Map() });
    },
    parentOf: (frameId: string) => frames.get(frameId)?.parentId ?? null,
    shown(frameId: string, shown: boolean, atEpochMs: number) {
      const frame = frames.get(frameId);
      if (!frame) return;
      frame.shown = shown;
      reconcile(atEpochMs);
    },
    opened(frameId: string, id: number, dialog: Omit<FrameDialog, "heldHidden" | "openAs">) {
      frames.get(frameId)?.dialogs.set(id, { ...dialog, heldHidden: false, openAs: null });
      reconcile(dialog.atEpochMs);
    },
    closed(frameId: string, id: number, { atEpochMs, trigger }: Moment) {
      const dialog = dialogIn(frameId, id);
      if (!dialog) return;
      log.close(dialog, atEpochMs, trigger);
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
    window[binding](JSON.stringify({ kind: "shown", frameId, shown }));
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

/** What one watch holds: the dialogs so far, the document each frame shows now, and the calls still waiting for a reply. */
function createWatchState(session: Session) {
  const pending = new Set<Promise<void>>();
  const report: FrameWatchReport = { watched: 0, failed: 0, error: null };
  const fail = (error: unknown) => {
    if (GONE.test(messageOf(error))) return;
    report.failed += 1;
    report.error ??= messageOf(error);
  };
  return {
    session, report,
    dialogs: createFrameDialogs(),
    /** The top document's included. */
    contexts: new Map<string, Context>(),
    topFrameId: "",
    /** True while the watch is being installed. */
    initial: true,
    /** `stillThere` says whether the frame asked about still is: a failure to reach one that went is not a failure. */
    run(work: () => Promise<void>, stillThere: () => boolean = () => true) {
      const task: Promise<void> = work().catch((error) => { if (stillThere()) fail(error); }).finally(() => pending.delete(task));
      pending.add(task);
    },
    async settle() {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const late = new Promise<"late">((resolve) => { timer = setTimeout(() => resolve("late"), SETTLE_TIMEOUT_MS); });
      const drain = (async () => { while (pending.size) await Promise.all(pending); })();
      if (await Promise.race([drain, late]) === "late") report.error ??= "not every frame answered in time";
      clearTimeout(timer);
    },
  };
}
type WatchState = ReturnType<typeof createWatchState>;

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
  }, () => state.dialogs.parentOf(frameId) !== null);
}

function forgetDocument(state: WatchState, frameId: string) {
  state.contexts.delete(frameId);
  if (frameId !== state.topFrameId) state.dialogs.documentGone(frameId, Date.now());
}

/** Forgets every document of the frames `gone` picks. */
function forgetDocumentsWhere(state: WatchState, gone: (context: Context) => boolean) {
  for (const [frameId, context] of state.contexts) if (gone(context)) forgetDocument(state, frameId);
}

// The binding is added again for EACH new document: added once per session, it did not reach the real document of a
// cross-site frame, which attaches empty and then loads.
function watchNewDocument(state: WatchState, frameId: string, context: Context) {
  if (state.contexts.has(frameId)) forgetDocument(state, frameId);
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
      state.report.watched += 1;
      watchElement(state, frameId);
    }
    state.dialogs.childrenOf(frameId).forEach((child) => watchElement(state, child));
  }, () => state.contexts.get(frameId) === context);
}

/** Has the target send its frames, their documents and the frames in other processes under it. */
async function subscribe(state: WatchState, sessionId?: string) {
  const { session } = state;
  await session.send("Page.enable", {}, sessionId);
  // The frames already there announce no attach, in a frame's process as in the page's. Listed before their documents are.
  const { frameTree } = await session.send("Page.getFrameTree", {}, sessionId);
  attachTree(state, frameTree);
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
 * A dialog report as the watch sends it, on the worker's clock; `null` for anything else. The page can call the binding too,
 * and what it makes up must still be a `DialogEvent`.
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
    atEpochMs: onWorkerClock(atEpochMs, sentAtMs), trigger: trigger as DialogTrigger, entered: focusMovedIn === true,
  };
}

/** One report of a document's watch: what a frame element does (from its parent), or what a dialog does (from its own). */
function fromBinding({ dialogs }: WatchState, frameId: string, message: any) {
  if (message.kind === "shown") {
    if (dialogs.parentOf(message.frameId) === frameId) dialogs.shown(message.frameId, message.shown === true, Date.now());
  } else if (message.kind === "entered") dialogs.entered(frameId, message.id);
  else {
    const dialog = dialogReport(message);
    if (dialog?.kind === "opened") dialogs.opened(frameId, dialog.id, dialog);
    else if (dialog?.kind === "closed") dialogs.closed(frameId, dialog.id, dialog);
  }
}

type EventHandlers = Record<string, (params: any, sessionId?: string) => void>;

/** A frame appearing and going, in this process or another. */
function frameEvents(state: WatchState): EventHandlers {
  return {
    "Target.attachedToTarget": ({ sessionId, targetInfo }) => {
      if (targetInfo?.type !== "iframe") return;
      state.dialogs.attach(targetInfo.targetId, targetInfo.parentFrameId ?? state.topFrameId);
      state.run(async () => { await subscribe(state, sessionId); watchElement(state, targetInfo.targetId); });
    },
    "Target.detachedFromTarget": ({ sessionId }) => forgetDocumentsWhere(state, (context) => context.sessionId === sessionId),
    "Page.frameAttached": ({ frameId, parentFrameId }) => {
      state.dialogs.attach(frameId, parentFrameId);
      watchElement(state, frameId);
    },
    "Page.frameDetached": ({ frameId, reason }) => {
      // `swap` is a move to another process: the element stays, the document does not.
      if (reason === "swap") return forgetDocument(state, frameId);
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
      const frameId = name === BINDING ? frameOfContext(sessionId, executionContextId) : undefined;
      if (!frameId) return;
      // The page can call the binding too: what does not parse is not the watch's.
      try { fromBinding(state, frameId, JSON.parse(payload)); } catch (error) { void error; }
    },
  };
}

/** The frames already there, whose attach happened before the session. */
function attachTree(state: WatchState, tree: any) {
  for (const child of tree.childFrames ?? []) {
    state.dialogs.attach(child.frame.id, tree.frame.id);
    attachTree(state, child);
  }
}

async function startWatching(state: WatchState) {
  const { session } = state;
  const events: EventHandlers = { ...frameEvents(state), ...documentEvents(state) };
  session.onEvent((method, params, sessionId) => events[method]?.(params, sessionId));
  const { frameTree } = await session.send("Page.getFrameTree", {});
  state.topFrameId = frameTree.frame.id;
  await subscribe(state);
  await state.settle();
  state.initial = false;
}

async function stopWatching(state: WatchState) {
  const { session, report } = state;
  // Asked before anything is sent: a `send` on a dropped session opens another socket, which subscribes to nothing.
  if (session.dropped()) {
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
      });
    }
    await state.settle();
  } finally {
    session.close();
  }
  return { entries: state.dialogs.entries(), report };
}

/** Starts the watch over the page's frames. Never throws: a session that cannot be had is a watch that reports why. */
export async function startDialogFrameWatch(openSession: () => Session): Promise<DialogFrameWatch> {
  let session: Session | null = null;
  try {
    session = openSession();
    const state = createWatchState(session);
    await startWatching(state);
    return { stop: () => stopWatching(state) };
  } catch (error) {
    session?.close();
    const report = { watched: 0, failed: 0, error: messageOf(error) };
    return { stop: async () => ({ entries: [], report }) };
  }
}
