// What the three parts of the held-page tests against a real Chromium share. Not a test, and not deployed. The port
// comes from `A11Y_CDP_PORT`, which each test file sets before `browser-session.ts` is first imported.
import { readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";

import { DEFAULT_FROZEN_CLOCK, openFrozenGuard } from "./frozen-page.ts";
import * as hold from "./held-timers.ts";
import { connect, launch, until, type Cdp } from "./js-dialog-chromium-harness.ts";

const FIXTURES = join(import.meta.dirname, "fixtures", "held-timers");

/** The fixtures, with `slow.js` held back so two loads' preparations can take different times. */
export async function site(slowMs = 0) {
  const server: Server = createServer((req, res) => {
    const path = (req.url ?? "/").slice(1);
    if (path === "slow.js") { setTimeout(() => { res.writeHead(200, { "content-type": "text/javascript" }); res.end(""); }, slowMs); return; }
    try {
      const body = readFileSync(join(FIXTURES, path));
      res.writeHead(200, { "content-type": "text/html" }); res.end(body);
    } catch { res.writeHead(404); res.end(); }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/`,
    close: () => new Promise<void>((resolve) => { server.close(() => resolve()); server.closeAllConnections(); }),
  };
}

export type Mark = { event: string; detail?: Record<string, any> }; // eslint-disable-line @typescript-eslint/no-explicit-any -- marks are JSON
export type Held = {
  page: Cdp;
  prepare: () => Promise<void>;
  go: (url: string, navigation?: () => Promise<unknown>) => Promise<void>;
  /** Closes the guard and answers its `timersHeld` mark. */
  end: () => Promise<NonNullable<Mark["detail"]>>;
};

/** A guard on a fresh browser with timers held, the page loaded and prepared. */
export async function withHeld(url: string, body: (held: Held) => Promise<void>, executable?: string) {
  const browser = await launch("about:blank", Number(process.env.A11Y_CDP_PORT), [], executable);
  const marks: Mark[] = [];
  try {
    const guard = await openFrozenGuard({ port: browser.port, host: "127.0.0.1", clock: DEFAULT_FROZEN_CLOCK, holdTimers: true, diag: { mark: (event, detail) => marks.push({ event, detail }) } });
    const page = await connect(browser.port);
    const go = async (to: string, navigation = () => page.send("Page.navigate", { url: to })) => {
      await page.evaluate("window.before = true");
      await navigation();
      await until("the new document", 10_000, async () => (await page.evaluate("!window.before && document.readyState === 'complete'").catch(() => false)));
    };
    await go(url);
    await guard.prepare();
    await body({
      page, go, prepare: guard.prepare,
      end: async () => { await guard.close(); return marks.find((m) => m.event === "timersHeld")!.detail!; },
    });
    page.close();
    await guard.close();
  } finally {
    await browser.stop();
  }
}

export const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
/** What the session wrapper does once a key call has returned. Absent before A11-985, so the walk below can run there. */
export const pay = async () => { await hold.heldMoves?.()?.pay(); };
export const press = async (page: Cdp, key: string, code: number, text?: string) => {
  await page.send("Input.dispatchKeyEvent", { type: text ? "keyDown" : "rawKeyDown", key, code: key, windowsVirtualKeyCode: code, text });
  await page.send("Input.dispatchKeyEvent", { type: "keyUp", key, code: key, windowsVirtualKeyCode: code });
};
