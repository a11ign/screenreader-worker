/**
 * THE ONE PLACE THAT OPENS A DEVTOOLS SOCKET to the capture browser (A11-1161), so that a browser that stops answering can be asked what it
 * had been asked. Each call sent is noted by its method until its reply comes; parameters are never kept.
 *
 * A call the worker stopped waiting for (it closed the socket) stays listed as `waiting: false`, because the worker gives up on most calls long
 * before a freeze is judged, and Edge still has not answered them. They are dropped when the DevTools port next answers.
 */

type Call = { method: string; sentAt: number; waiting: boolean };

/** How many calls are kept. The oldest matter most (what Edge was asked just before it went silent), so a full list takes no newer one. */
const KEPT_CALLS = 200;
/** How many the record of a freeze names. */
export const TOLD_CALLS = 20;

export type OpenCalls = { count: number; first: { method: string; sentMsAgo: number; waiting: boolean }[] };

const calls = new Set<Call>();
let notKept = 0;

/** A new browser has no call open. */
export function forgetCdpCalls() {
  calls.clear();
  notKept = 0;
}

/** The port answered: a call nobody waits for any more says nothing about a later silence. */
export function forgetAbandonedCdpCalls() {
  for (const call of calls) if (!call.waiting) calls.delete(call);
  notKept = 0;
}

export function openCdpCalls(now: number = Date.now()): OpenCalls {
  const first = [...calls].slice(0, TOLD_CALLS)
    .map(({ method, sentAt, waiting }) => ({ method, sentMsAgo: now - sentAt, waiting }));
  return { count: calls.size + notKept, first };
}

/** A method name is `Domain.method`. Anything else is not repeated. */
const METHOD = /^[A-Za-z]{1,40}\.[A-Za-z]{1,60}$/;

function messageOf(data: unknown): { id?: unknown; sessionId?: unknown; method?: unknown } {
  try {
    const message: unknown = JSON.parse(String(data));
    return typeof message === "object" && message !== null ? message : {};
  } catch {
    return {}; // not a protocol message
  }
}

const keyOf = ({ id, sessionId }: { id?: unknown; sessionId?: unknown }) => `${String(sessionId ?? "")}:${String(id)}`;

/** The same `WebSocket`, with its calls noted. */
export function openCdpSocket(url: string): WebSocket {
  const socket = new WebSocket(url);
  const open = new Map<string, Call>();
  const send = socket.send.bind(socket);
  const close = socket.close.bind(socket);
  const stopWaiting = () => { for (const call of open.values()) call.waiting = false; };
  socket.send = (data: Parameters<WebSocket["send"]>[0]) => {
    const message = messageOf(data);
    if (typeof message.method === "string" && METHOD.test(message.method)) {
      const call = { method: message.method, sentAt: Date.now(), waiting: true };
      if (calls.size < KEPT_CALLS) {
        calls.add(call);
        open.set(keyOf(message), call);
      } else notKept += 1;
    }
    send(data);
  };
  socket.close = (code?: number, reason?: string) => {
    stopWaiting();
    close(code, reason);
  };
  socket.addEventListener("close", stopWaiting);
  socket.addEventListener("message", (event: MessageEvent) => {
    // An event carries no id; only a reply ends a call.
    if (open.size === 0) return;
    const message = messageOf(event.data);
    if (message.id === undefined) return;
    const call = open.get(keyOf(message));
    if (!call) return;
    open.delete(keyOf(message));
    calls.delete(call);
  });
  return socket;
}
