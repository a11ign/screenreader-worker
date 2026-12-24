/**
 * When a navigation has loaded, decided from CDP events (A11-726). Waiting only for `Page.loadEventFired` fails on a page whose own
 * script starts a navigation that the frozen-page guard then answers with a 204 (18149): the started navigation cancels the document's
 * load event, the 204 leaves the document in place, and the event never comes though the page is complete.
 *
 * "Loaded without the load event" needs all three: the NAVIGATED frame stopped loading (after its own `Page.frameStartedLoading`), its document is `complete`, and the URL is
 * still the requested one. Any one alone accepts a half-loaded or a wrong page.
 *
 * The socket and the page read are injected, so a test scripts the events. Pure of the browser.
 */
import { addressesSamePage } from "./capture-pure.ts";

export const NAVIGATE_TIMEOUT_MS = 30_000;

/** What both DevTools clients say when the browser is gone. */
export const CONNECTION_CLOSED = "CDP: the browser closed the connection";

export type LoadedBy = "load-event" | "stopped-complete";

/** Neither signal came in time. A type, so a caller tells a slow page from a failed navigation without reading words. */
export class NavigationLoadTimeout extends Error {}

/** The page's own answer when the frame stopped loading. */
export interface DocumentRead { readyState: string | null; href: string | null }

export interface NavigationSocket {
  /** Subscribe to the CDP messages already parsed; returns nothing to undo (the socket is closed by the caller). */
  onMessage: (listener: (message: { method?: string; params?: { frameId?: string } }) => void) => void;
}

/**
 * @param socket the events
 * @param navigatedFrameId resolves to the `frameId` of the `Page.navigate` reply (null when the reply carried none)
 * @param readDocument reads `document.readyState` and `location.href` on the same socket
 */
export function waitForNavigationLoaded(
  { socket, navigatedFrameId, readDocument, requested, timeoutMs = NAVIGATE_TIMEOUT_MS }: {
    socket: NavigationSocket;
    navigatedFrameId: Promise<string | null>;
    readDocument: () => Promise<DocumentRead>;
    requested: string;
    timeoutMs?: number;
  },
): Promise<{ loadedBy: LoadedBy }> {
  return new Promise((resolve, reject) => {
    let done = false;
    // A stop only counts after this navigation's own start: a reused window re-navigated to the page it already shows could otherwise
    // pass on a late stop of the OLD document (same frame id, same URL, `complete`).
    const started = new Set<string>();
    const finish = (loadedBy: LoadedBy) => { if (!done) { done = true; clearTimeout(timer); resolve({ loadedBy }); } };
    const timer = setTimeout(() => {
      if (!done) { done = true; reject(new NavigationLoadTimeout(`CDP: no Page.loadEventFired within ${timeoutMs}ms`)); }
    }, timeoutMs);
    socket.onMessage((message) => {
      if (done) return;
      if (message.method === "Page.loadEventFired") { finish("load-event"); return; }
      if (message.method === "Page.frameStartedLoading" && message.params?.frameId) started.add(message.params.frameId);
      if (message.method !== "Page.frameStoppedLoading") return;
      void (async () => {
        const frame = await navigatedFrameId;
        if (frame === null || message.params?.frameId !== frame || !started.has(frame)) return;
        const read = await readDocument();
        if (read.readyState === "complete" && read.href && addressesSamePage(read.href, requested) === true) finish("stopped-complete");
      })().catch(() => undefined); // a read that failed keeps waiting: the timeout decides
    });
  });
}
