/**
 * A per-capture watch for JavaScript dialogs (A11-737).
 *
 * A page that calls `confirm()` on load (The Nation's anti-adblock script) blocks the renderer: `Runtime.evaluate`
 * gets no reply and every sweep runs to its deadline, or NVDA reads the dialog 300 times and the capture is "done".
 * Neither is evidence about the page. This listens for `Page.javascriptDialogOpening` on every page target of the
 * browser and fails the capture at once, naming the dialog. It never answers the dialog: accepting navigates.
 *
 * Built like the renderer watchdog (`browser-guard.ts`): `failure` is raced against the capture in `server.ts`, and
 * the abandonment path ends the browser, which closes the dialog without answering it. Guidepup-free, so a Linux
 * test runs it.
 */
import { openCdpSocket } from "./cdp-calls.ts";
import { captureFault, FAULT } from "./capture-faults.ts";

type Untyped = any; // eslint-disable-line @typescript-eslint/no-explicit-any -- CDP messages are untyped JSON
type Mark = (event: string, info?: Record<string, unknown>) => void;
export type DialogSend = (method: string, params?: object, sessionId?: string) => Promise<Untyped>;
export type DialogSession = { send: DialogSend; close: () => void };

export type JsDialogWatchDeps = {
  mark: Mark;
  /** Open one DevTools socket; every message that is not a reply goes to `onEvent`. Defaults to a real WebSocket. */
  openSession?: (url: string, onEvent: (message: Untyped) => void) => Promise<DialogSession>;
  /** The browser endpoint's `webSocketDebuggerUrl`, or why there is none yet. Defaults to `/json/version`. */
  browserSocketUrl?: (port: number) => Promise<{ url: string | null; why?: string }>;
  /** How long `attach` waits for the port. */
  readyTimeoutMs?: number;
  sleep?: (ms: number) => Promise<void>;
};

/** The longest dialog message kept, in the mark and in the reason, so a page cannot fill the failure list. */
export const DIALOG_MESSAGE_LIMIT = 200;
const READY_TIMEOUT_MS = 15_000;
const CALL_TIMEOUT_MS = 10_000;

async function lookForBrowserSocket(port: number): Promise<{ url: string | null; why?: string }> {
  try {
    const reply = await fetch(`http://127.0.0.1:${port}/json/version`, { signal: AbortSignal.timeout(2_000) });
    if (!reply.ok) return { url: null, why: `HTTP ${reply.status}` };
    const url = ((await reply.json()) as Untyped).webSocketDebuggerUrl;
    return typeof url === "string" ? { url } : { url: null, why: "no webSocketDebuggerUrl" };
  } catch (error) {
    return { url: null, why: error instanceof Error ? error.message : String(error) };
  }
}

async function openRealSession(url: string, onEvent: (message: Untyped) => void): Promise<DialogSession> {
  const socket = openCdpSocket(url);
  let nextId = 1;
  const pending = new Map<number, { ok: (v: Untyped) => void; fail: (e: Error) => void }>();
  socket.addEventListener("message", (event) => {
    let message: Untyped;
    try { message = JSON.parse(String(event.data)); } catch { return; }
    const waiting = message.id === undefined ? undefined : pending.get(message.id);
    if (!waiting) return onEvent(message);
    pending.delete(message.id);
    if (message.error) waiting.fail(new Error(`CDP error: ${message.error.message}`));
    else waiting.ok(message.result);
  });
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("the DevTools socket did not open in time")), CALL_TIMEOUT_MS);
    socket.addEventListener("open", () => { clearTimeout(timer); resolve(); }, { once: true });
    socket.addEventListener("error", () => { clearTimeout(timer); reject(new Error("the DevTools socket did not open")); }, { once: true });
  });
  const send: DialogSend = (method, params = {}, sessionId) => new Promise((ok, fail) => {
    const id = nextId++;
    const timer = setTimeout(() => { pending.delete(id); fail(new Error(`CDP: no reply to ${method}`)); }, CALL_TIMEOUT_MS);
    pending.set(id, { ok: (v) => { clearTimeout(timer); ok(v); }, fail: (e) => { clearTimeout(timer); fail(e); } });
    socket.send(JSON.stringify(sessionId ? { id, method, params, sessionId } : { id, method, params }));
  });
  return { send, close: () => { try { socket.close(); } catch { /* already gone */ } } };
}

async function waitForBrowser(
  port: number, findSocket: NonNullable<JsDialogWatchDeps["browserSocketUrl"]>, sleep: (ms: number) => Promise<void>, timeoutMs: number,
): Promise<string> {
  const deadline = Date.now() + timeoutMs;
  let why = "no answer";
  while (Date.now() < deadline) {
    const found = await findSocket(port);
    if (found.url) return found.url;
    why = found.why ?? why;
    await sleep(100);
  }
  throw new Error(`the browser's DevTools port ${port} gave no browser endpoint (${why})`);
}

export function createJsDialogWatch(deps: JsDialogWatchDeps) {
  const open = deps.openSession ?? openRealSession;
  const findSocket = deps.browserSocketUrl ?? lookForBrowserSocket;
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((done) => setTimeout(done, ms)));
  const readyTimeoutMs = deps.readyTimeoutMs ?? READY_TIMEOUT_MS;

  let reject: (error: Error) => void = () => undefined;
  const failure = new Promise<never>((_resolve, rej) => { reject = rej; });
  failure.catch(() => undefined); // an unraced rejection must not become an unhandled one

  let armed = true;
  let session: DialogSession | null = null;
  const attached = new Set<string>();

  const note = (info: Record<string, unknown>) => {
    try { deps.mark("jsDialogWatchFailed", info); } catch { /* a diagnostic never stops the watch */ }
  };

  function onDialog(params: Untyped) {
    if (!armed) return;
    armed = false; // once: a second dialog must not mark or reject again
    const type = String(params?.type ?? "unknown");
    const message = String(params?.message ?? "").slice(0, DIALOG_MESSAGE_LIMIT);
    try { deps.mark("jsDialog", { type, message, url: String(params?.url ?? "") }); } catch { /* the failure below still fires */ }
    reject(captureFault(FAULT.PAGE_JS_DIALOG, `page opened a JavaScript ${type} dialog: ${message}`));
  }

  const attaching: Promise<void>[] = []; // what `attach` waits for, so a caller that navigates next is already watched

  async function attachTarget(send: DialogSend, targetId: string) {
    if (attached.has(targetId)) return;
    attached.add(targetId);
    try {
      const { sessionId } = await send("Target.attachToTarget", { targetId, flatten: true });
      await send("Page.enable", {}, sessionId);
    } catch (error) {
      attached.delete(targetId); // the target may be gone, or may change and be tried again
      note({ error: error instanceof Error ? error.message : String(error), targetId });
    }
  }

  return {
    failure,

    /** Watch every page of the browser on `port`. Never throws: a watch that cannot attach leaves a mark. */
    async attach(port: number): Promise<void> {
      const mine = armed; // read before any await, as `browserGuard` does
      session?.close();
      session = null;
      attached.clear();
      if (!mine) return;
      try {
        const url = await waitForBrowser(port, findSocket, sleep, readyTimeoutMs);
        let send: DialogSend | null = null;
        const opened = await open(url, (message) => {
          if (message.method === "Page.javascriptDialogOpening") return onDialog(message.params);
          const info = message.method === "Target.targetCreated" || message.method === "Target.targetInfoChanged"
            ? message.params?.targetInfo : null;
          if (info?.type === "page" && send) attaching.push(attachTarget(send, String(info.targetId)));
        });
        send = opened.send;
        if (!armed) { opened.close(); return; } // `end()` ran while the socket opened
        session = opened;
        // Chromium announces the pages that exist before it replies, so their attaches have all started by now.
        await send("Target.setDiscoverTargets", { discover: true });
        await Promise.all(attaching.splice(0));
      } catch (error) {
        note({ error: error instanceof Error ? error.message : String(error) });
      }
    },

    /** Disarm and close, so a late event cannot fail the NEXT capture. */
    end(): void {
      armed = false;
      session?.close();
      session = null;
    },
  };
}

export type JsDialogWatch = ReturnType<typeof createJsDialogWatch>;

/**
 * The places the capture meets the watch, as functions a test can run (A11-737). `server.ts` and
 * `capture-setup.ts` cannot be imported where there is no screen reader, so the ORDER lives here and they call it.
 */

/** Attach to the browser on `port` when there is a watch. */
export async function attachIfWatched(watch: JsDialogWatch | undefined, port: number): Promise<void> {
  await watch?.attach(port);
}

/** Attach to the browser on `port`, THEN navigate: a dialog the page opens on load is seen. A missing watch is a plain navigate. */
export async function navigateWatched<T>(watch: JsDialogWatch | undefined, port: number, navigate: () => Promise<T>): Promise<T> {
  await watch?.attach(port);
  return navigate();
}

/** Race the capture against the watch's failure and the others', and end the watch whichever settles first. */
export async function raceWithDialogWatch<T>(
  watch: JsDialogWatch, run: (watch: JsDialogWatch) => Promise<T>, ...otherFailures: Promise<never>[]
): Promise<T> {
  try {
    return await Promise.race([run(watch), ...otherFailures, watch.failure]);
  } finally {
    watch.end();
  }
}
