import { openCdpSocket } from "../cdp-calls.ts";
/**
 * The page timeline's own DevTools socket on the page target (A11-1138). Its own, so nothing it enables reaches the
 * capture's other sessions, and closing it takes all of it away.
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- CDP's JSON, shaped by the other end
type Untyped = any;

export type Devtools = { send: (method: string, params?: object) => Promise<Untyped>; close: () => void };

export type Open = (port: number, onEvent: (method: string, params: Untyped) => void) => Promise<Devtools>;

const CALL_TIMEOUT_MS = 15_000;

async function pageSocket(port: number): Promise<string> {
  const listed = await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(CALL_TIMEOUT_MS) });
  const targets = await listed.json() as { type?: string; url?: string; webSocketDebuggerUrl?: string }[];
  const page = targets.find((t) => t.type === "page" && !t.url?.startsWith("devtools://") && t.webSocketDebuggerUrl);
  if (!page) throw new Error("page timeline: no page target listed");
  return page.webSocketDebuggerUrl!;
}

export const openDevtools: Open = async (port, onEvent) => {
  const socket = openCdpSocket(await pageSocket(port));
  let nextId = 0;
  const waiting = new Map<number, { ok: (value: Untyped) => void; fail: (error: Error) => void }>();
  const gone = () => new Error("page timeline: the DevTools socket closed");
  socket.addEventListener("message", (event) => {
    let message: Untyped;
    try { message = JSON.parse(String(event.data)); } catch { return; }
    if (message.id === undefined) return onEvent(message.method, message.params);
    const call = waiting.get(message.id);
    waiting.delete(message.id);
    if (message.error) call?.fail(new Error(`CDP error: ${message.error.message}`));
    else call?.ok(message.result);
  });
  socket.addEventListener("close", () => {
    for (const call of waiting.values()) call.fail(gone());
    waiting.clear();
  });
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("page timeline: the DevTools socket did not open")), CALL_TIMEOUT_MS);
    socket.addEventListener("open", () => { clearTimeout(timer); resolve(); }, { once: true });
    socket.addEventListener("error", () => { clearTimeout(timer); reject(gone()); }, { once: true });
  });
  return {
    send: (method, params = {}) => new Promise((resolve, reject) => {
      if (socket.readyState !== WebSocket.OPEN) return reject(gone());
      const id = ++nextId;
      const timer = setTimeout(() => { waiting.delete(id); reject(new Error(`CDP: no reply to ${method}`)); }, CALL_TIMEOUT_MS);
      waiting.set(id, {
        ok: (value) => { clearTimeout(timer); resolve(value); },
        fail: (error) => { clearTimeout(timer); reject(error); },
      });
      socket.send(JSON.stringify({ id, method, params }));
    }),
    close: () => socket.close(),
  };
};
