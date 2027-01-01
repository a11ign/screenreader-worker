/** The shapes `browser-session.ts` reads a recorded stop with. Types only. */

/** What `DOM.describeNode` says of a node, as far as the Tab walk reads it (A11-1257). */
export type DomNode = { backendNodeId?: number; localName?: string; shadowRoots?: DomNode[] };

/** The two nodes a stop's identity names in the top document: the element the page sees, and the part that had the focus. */
export type TopDocumentNodes = { host: number; part: number };
