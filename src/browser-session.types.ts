/** The shapes `browser-session.ts` reads a recorded stop with. Types only. */

/** What `DOM.describeNode` says of a node, as far as the Tab walk reads it (A11-1257). */
export type DomNode = {
  backendNodeId?: number;
  localName?: string;
  shadowRoots?: DomNode[];
  /** Of a frame element: the frame it holds, and that frame's document when it is in the same process (A11-1275). */
  frameId?: string;
  contentDocument?: DomNode;
};

/** What `/json/list` says of a frame in another process, whose `id` is the frame's (A11-1275). */
export type FrameTarget = { id?: string; webSocketDebuggerUrl?: string };

/** The two nodes a stop's identity names in the top document: the element the page sees, and the part that had the focus. */
export type TopDocumentNodes = { host: number; part: number };
