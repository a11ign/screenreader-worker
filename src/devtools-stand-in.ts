/**
 * A DevTools socket for a test: it opens by itself, answers every call, and reports what the test tells it to. No
 * browser is behind it, so it can leave out an event that a browser would send.
 */

const ANSWERS: Record<string, object> = {
  "Page.getFrameTree": { frameTree: { frame: { id: "top" } } },
  "Runtime.evaluate": { result: { value: { y: 0, height: 0, viewport: 0, atBottom: true } } },
};

export function devtoolsStandIn() {
  const socket = new EventTarget();
  const deliver = (message: object) => { socket.dispatchEvent(new MessageEvent("message", { data: JSON.stringify(message) })); };
  setImmediate(() => socket.dispatchEvent(new Event("open")));
  return Object.assign(socket, {
    send: (data: string) => { queueMicrotask(() => deliver(answerTo(data))); },
    close() {},
    report: (method: string, parameters: object, sessionId?: string) => deliver({ method, params: parameters, sessionId }),
  });
}

/** The reply to the call written in `data`. */
function answerTo(data: string): object {
  const { id, method } = JSON.parse(data);
  return { id, result: ANSWERS[method] ?? {} };
}
