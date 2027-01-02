/**
 * The exact name of the element a Tab stopped on, asked of DevTools: through shadow roots of every type (A11-1257) and into
 * every frame (A11-1275). No socket is opened here: the page's `send`, and what opens a frame's, are given.
 */
import type { DomNode } from "./browser-session.types.ts";
import type { CdpSend, Focused, FrameFollow, FrameOpener, OpenFrame, Reached } from "./focused-stop-name.types.ts";

/** How many shadow roots and framed documents deep the focus is followed. */
const DEPTH_LIMIT = 50;

/**
 * How long following a stop's frames may take, all of them together. The slowest read measured was 27 ms; a hung frame
 * must not use up the walk's much longer limit for a press.
 */
export const FRAME_LIMIT_MS = 1000;

/**
 * The name of the stop whose element `objectId` holds, asked over `send`: `|<node>`, then `/<frame id>|<node>` for each frame
 * the focus is followed into, where `<node>` is `<host id>`, or `<host id>><part id>` when the focus is further inside. The
 * frame id is there because node ids repeat between processes. `openFrame` reaches a frame in another process. Null when it
 * cannot be named exactly: never the host or the frame alone, or every stop inside it would look like the same element.
 */
export async function nameStop(send: CdpSend, objectId: string, openFrame: OpenFrame): Promise<string | null> {
  const described = await send("DOM.describeNode", { objectId });
  const host = described?.node;
  return typeof host?.backendNodeId === "number" ? nameOrNothing(send, host, openFrame) : null;
}

/** `nameFrom` `host` over `send` with `openFrame`, and null where a read fails. */
async function nameOrNothing(send: CdpSend, host: DomNode, openFrame: OpenFrame): Promise<string | null> {
  try {
    return await nameFrom(send, host, openFrame);
  } catch {
    return null;
  }
}

/** `nameStop` once DevTools has named `host`, asked over `send`, with `openFrame` for its frames; rejects when a read fails. */
async function nameFrom(send: CdpSend, host: DomNode, openFrame: OpenFrame): Promise<string | null> {
  const stop = await innermostFocused(send, host, DEPTH_LIMIT);
  if (!stop) return null;
  const name = `|${nodeName(host, stop.node)}`;
  if (!isFrame(stop.node)) return name;
  const inside = await withinFrameLimit(openFrame, (open) => nameInFrame(send, stop, open));
  return inside === null ? null : name + inside;
}

/** The name of `part`, which had the focus inside `host` or is `host`. */
function nodeName(host: DomNode, part: DomNode): string {
  return part === host ? String(host.backendNodeId) : `${host.backendNodeId}>${part.backendNodeId}`;
}

/**
 * Does the focus go on into a document below this element? An `<object>` or `<embed>` does only when DevTools gives it a
 * `frameId`: one that shows an image holds no document. Its `localName` is asked too, as the document element carries one.
 */
function isFrame({ localName, frameId }: DomNode): boolean {
  if (localName === "iframe" || localName === "frame") return true;
  return (localName === "object" || localName === "embed") && frameId !== undefined;
}

/**
 * What `follow` answers, or null once `FRAME_LIMIT_MS` has passed. The signal given to `openFrame` aborts when this ends,
 * however it ends, which closes every socket opened on a frame.
 */
async function withinFrameLimit(openFrame: OpenFrame, follow: FrameFollow) {
  const done = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), FRAME_LIMIT_MS); });
  try {
    return await Promise.race([follow((frameId) => openFrame(frameId, done.signal)), late]);
  } finally {
    clearTimeout(timer);
    done.abort();
  }
}

/**
 * The names from the document of `frame` down to the element with the focus, each `/<frame id>|<node>`; null when one
 * cannot be followed, or more than `left` deep. A document with only its body focused ends at that body. `send` is the socket
 * that named the frame, and `open` reaches one in another process.
 */
async function nameInFrame(send: CdpSend, { node: frame, left }: Focused, open: FrameOpener): Promise<string | null> {
  if (left <= 0 || !frame.frameId) return null;
  const reached = await activeInFrame(send, frame, open);
  if (reached.active.subtype === "null") return null;
  const host = await describedNode(reached.send, reached.active.objectId);
  const stop = await innermostFocused(reached.send, host, left - 1);
  if (!stop) return null;
  const inside = isFrame(stop.node) ? await nameInFrame(reached.send, stop, open) : "";
  return inside === null ? null : `/${frame.frameId}|${nodeName(host, stop.node)}${inside}`;
}

/**
 * `document.activeElement` of the document in `frame`. A document in the same process as its frame is on `send`'s socket;
 * one in another process is a target of its own, whose id is the frame's, reached with `open`.
 */
async function activeInFrame(send: CdpSend, frame: DomNode, open: FrameOpener): Promise<Reached> {
  if (frame.contentDocument) return { send, active: await activeElementOf(send, frame.contentDocument) };
  const inFrame = await open(frame.frameId as string);
  const reply = await inFrame("Runtime.evaluate", { expression: "document.activeElement", returnByValue: false });
  return { send: inFrame, active: reply?.result ?? {} };
}

/**
 * The innermost element with the focus inside `node`, through shadow roots of every type; `node` itself when nothing inside
 * has it, null below `left` roots. Read over `send`.
 */
async function innermostFocused(send: CdpSend, node: DomNode, left: number): Promise<Focused | null> {
  const inner = await focusedInShadowRoot(send, node);
  if (!inner) return { node, left };
  return left > 0 ? innermostFocused(send, inner, left - 1) : null;
}

/**
 * The element with the focus in the shadow root of `node`; null when it has no root or nothing there has it. A page's
 * scripts cannot see into a closed or a browser-made root; DevTools can, over `send`. Throws when the root cannot be read.
 */
async function focusedInShadowRoot(send: CdpSend, node: DomNode): Promise<DomNode | null> {
  const [root] = node.shadowRoots ?? [];
  if (!root) return null;
  const active = await activeElementOf(send, root);
  return active.subtype === "null" ? null : describedNode(send, active.objectId);
}

/** What `document.activeElement` is to a page, for the shadow root or document `root`, read over `send`. */
async function activeElementOf(send: CdpSend, root: DomNode) {
  const resolved = await send("DOM.resolveNode", { backendNodeId: root.backendNodeId });
  const reply = await send("Runtime.callFunctionOn", { objectId: resolved?.object?.objectId, functionDeclaration: "function () { return this.activeElement; }" });
  return reply?.result ?? {};
}

/** What DevTools says, over `send`, of the element `objectId` holds. Throws when it names no node. */
async function describedNode(send: CdpSend, objectId: string | undefined): Promise<DomNode> {
  const described = await send("DOM.describeNode", { objectId });
  const node = described?.node;
  if (typeof node?.backendNodeId !== "number") throw new TypeError("the focused element could not be read");
  return node;
}
