/** The shapes `focused-stop-name.ts` asks the browser with. Types only. */
import type { DomNode } from "./browser-session.types.ts";

/** What a command replies, as far as the naming reads it. */
export type CdpReply = {
  node?: DomNode;
  object?: { objectId?: string };
  result?: { objectId?: string; subtype?: string };
};

/** One DevTools command on an open socket; it rejects when the reply is an error or does not come. */
export type CdpSend = (method: string, parameters: object) => Promise<CdpReply>;

/** Opens the DevTools target of the frame `frameId`. The socket is closed when `signal` aborts. */
export type OpenFrame = (frameId: string, signal: AbortSignal) => Promise<CdpSend>;

/** `OpenFrame` with the signal already given. */
export type FrameOpener = (frameId: string) => Promise<CdpSend>;

/** Names what is inside a stop's frames, opening the ones in another process with `open`. */
export type FrameFollow = (open: FrameOpener) => Promise<string | null>;

/** A focused element, and how many more documents and roots may be followed below it. */
export type Focused = { node: DomNode; left: number };

/** A document's focused element, and the socket it is asked over. */
export type Reached = { send: CdpSend; active: { objectId?: string; subtype?: string } };
