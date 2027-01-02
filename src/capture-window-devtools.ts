/** The browser's first window over DevTools, as `capture-window.ts` asks of it (A11-1262). */
import { CDP_PORT, choosePageTarget } from "./browser-session.ts";
import type {
  BrowserVersion, Call, Connection, OpenSizingWindow, PageTargetToSize, Reply, RestedSize, Size, SizingSockets, SizingWindow, Waiting,
} from "./capture-window.types.ts";
import { openCdpSocket } from "./cdp-calls.ts";

/**
 * The browser's own page the window comes to rest on: it asks no server for anything, and has no host to block. It stays in the renderer the tab
 * already has (A11-1302): on `data:text/html,` the page that followed got a new one, and the old one leaving while a page timeline was being
 * traced sometimes made the trace's read wait 5 s.
 */
export const HOLDING_PAGE = "about:blank?held";
/** How long the holding page must have had no `resize`. */
export const REST_QUIET_MS = 200;
/** The last guard of that wait; reaching it is recorded. */
export const REST_LIMIT_MS = 2000;
const CALL_TIMEOUT_MS = 5000;
const LOADED_POLL_MS = 20;
const AT_REST = "a11ySizedAtRest";
const REST_IN_PAGE = `(quietMs, limitMs) => new Promise((resolve) => {
  let quiet;
  const done = (limitReached) => {
    clearTimeout(quiet);
    clearTimeout(limit);
    window.removeEventListener("resize", restart);
    resolve({ innerWidth: window.innerWidth, innerHeight: window.innerHeight, limitReached });
  };
  const restart = () => {
    clearTimeout(quiet);
    quiet = setTimeout(() => done(false), quietMs);
  };
  const limit = setTimeout(() => done(true), limitMs);
  window.addEventListener("resize", restart);
  restart();
})`;

/**
 * The browser's first page and the window it is in.
 *
 * @param port the DevTools port
 */
export async function openSizingWindow(port: number = CDP_PORT): Promise<SizingWindow> {
  const page = await firstPage(port);
  const version = await getJson(port, "/json/version") as BrowserVersion;
  const browser = await connect(version.webSocketDebuggerUrl);
  return closingOnFailure(browser, async () => {
    const tab = await connect(page.webSocketDebuggerUrl);
    return closingOnFailure(tab, async () => {
      const reply = await browser.send("Browser.getWindowForTarget", { targetId: page.id });
      return sizingWindow({ browser, tab, windowId: reply.windowId });
    });
  });
}

async function closingOnFailure(connection: Connection, make: OpenSizingWindow): Promise<SizingWindow> {
  try {
    return await make();
  } catch (error) {
    connection.close();
    throw error;
  }
}

async function firstPage(port: number): Promise<PageTargetToSize> {
  const listed = await getJson(port, "/json/list") as Parameters<typeof choosePageTarget>[0];
  const page = choosePageTarget(listed, null, null) as PageTargetToSize | null;
  if (!page) throw new Error("CDP listed no page target to size");
  return page;
}

async function getJson(port: number, path: string): Promise<unknown> {
  const response = await fetch(`http://127.0.0.1:${port}${path}`, { signal: AbortSignal.timeout(CALL_TIMEOUT_MS) });
  return response.json();
}

async function connect(url: string): Promise<Connection> {
  const socket = openCdpSocket(url);
  const waiting: Waiting = new Map();
  socket.addEventListener("message", (event) => answer(waiting, event.data));
  await opened(socket);
  return { send: sender(socket, waiting), close: () => socket.close() };
}

/**
 * Hand a reply to the call waiting for it. A message that is not JSON answers no call, and that call times out.
 *
 * @param waiting the calls not yet answered
 * @param data the message
 */
function answer(waiting: Waiting, data: unknown) {
  try {
    const reply = JSON.parse(String(data)) as Reply;
    waiting.get(reply.id ?? 0)?.(reply);
  } catch (error) {
    void error;
  }
}

function sender(socket: WebSocket, waiting: Waiting): Connection["send"] {
  let lastId = 0;
  return (method, parameters = {}) => {
    lastId += 1;
    const answered = replyTo({ waiting, id: lastId, method });
    socket.send(JSON.stringify({ id: lastId, method, params: parameters }));
    return answered;
  };
}

function opened(socket: WebSocket) {
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("CDP: the socket did not open")), CALL_TIMEOUT_MS);
    socket.addEventListener("open", () => { clearTimeout(timer); resolve(); });
    socket.addEventListener("close", () => { clearTimeout(timer); reject(new Error("CDP: the socket closed")); });
  });
}

function replyTo({ waiting, id, method }: Call) {
  return new Promise<NonNullable<Reply["result"]>>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`CDP: no reply to ${method} within ${CALL_TIMEOUT_MS} ms`)), CALL_TIMEOUT_MS);
    waiting.set(id, ({ result = {}, error }) => {
      clearTimeout(timer);
      waiting.delete(id);
      if (error) reject(new Error(`CDP: ${method}: ${error.message}`));
      else resolve(result);
    });
  });
}

function sizingWindow({ browser, tab, windowId }: SizingSockets): SizingWindow {
  return {
    isAtRest: async () => await evaluate(tab, `window.${AT_REST} === true`) === true,
    noteAtRest: async () => { await evaluate(tab, `window.${AT_REST} = true`); },
    state: () => windowState(browser, windowId),
    maximize: () => maximizeWindow(browser, windowId),
    size: async () => await evaluate(tab, "({ innerWidth, innerHeight })") as Size,
    hold: () => leaveForHoldingPage(tab),
    rest: async () => await evaluate(tab, restExpression(REST_QUIET_MS, REST_LIMIT_MS)) as RestedSize,
    close: () => { tab.close(); browser.close(); },
  };
}

/**
 * Run in the holding page: the size once no `resize` has come for `quietMs`, or after `limitMs` whatever comes.
 *
 * @param quietMs how long without a `resize` is rest
 * @param limitMs the last guard
 */
export function restExpression(quietMs: number, limitMs: number) {
  return `(${REST_IN_PAGE})(${quietMs}, ${limitMs})`;
}

async function maximizeWindow(browser: Connection, windowId: unknown) {
  await browser.send("Browser.setWindowBounds", { windowId, bounds: { windowState: "maximized" } });
}

async function windowState(browser: Connection, windowId: unknown): Promise<string> {
  const reply: Reply["result"] = await browser.send("Browser.getWindowBounds", { windowId });
  return reply?.bounds?.windowState ?? "unknown";
}

async function evaluate(tab: Connection, expression: string): Promise<unknown> {
  const reply: Reply["result"] = await tab.send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
  return reply?.result?.value;
}

async function leaveForHoldingPage(tab: Connection) {
  if (await evaluate(tab, "location.href") !== HOLDING_PAGE) await tab.send("Page.navigate", { url: HOLDING_PAGE });
  const held = `location.href === ${JSON.stringify(HOLDING_PAGE)} && document.readyState === "complete"`;
  const deadline = Date.now() + CALL_TIMEOUT_MS;
  while (await evaluate(tab, held) !== true) {
    if (Date.now() >= deadline) throw new Error("the holding page did not load");
    await new Promise((resolve) => setTimeout(resolve, LOADED_POLL_MS));
  }
}
