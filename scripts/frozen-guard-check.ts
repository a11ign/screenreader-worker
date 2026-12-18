// eslint-disable-next-line @typescript-eslint/ban-ts-comment -- a linear diagnostic script over untyped CDP JSON
// @ts-nocheck
/* eslint-disable max-depth -- a linear diagnostic script, read top to bottom */
// Real-page check for A11-703: node scripts/frozen-guard-check.ts <url> [<url>...]
// Opens the frozen-page guard on Playwright's Chromium, loads each frozen copy, prepares it, and prints per page: the
// page target's final URL, any target whose document is Chromium's error page, and the guard's blocked count.
// Exit 1 when a page left its URL, a target holds an error page, or nothing foreign was counted where `--expect-blocked`.
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:net";
import { chromium } from "playwright";
import { DEFAULT_FROZEN_CLOCK, openFrozenGuard, resolverRuleSwitch } from "../src/frozen-page.ts";

const urls = process.argv.slice(2).filter((a) => !a.startsWith("--"));
const expectBlocked = process.argv.includes("--expect-blocked");
const freePort = () => new Promise((resolve) => { const s = createServer(); s.listen(0, "127.0.0.1", () => { const p = (s.address() as { port: number }).port; s.close(() => resolve(p)); }); });
let failed = false;
for (const url of urls) {
  const host = new URL(url).hostname;
  const port = await freePort();
  const profile = mkdtempSync(join(tmpdir(), "frozen-guard-check-"));
  const child = spawn(chromium.executablePath(), ["--headless=new", "--no-sandbox", "--disable-gpu", `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, resolverRuleSwitch(host), "about:blank"], { stdio: "ignore" });
  try {
    for (let i = 0; i < 100; i++) { try { if ((await fetch(`http://127.0.0.1:${port}/json/version`)).ok) break; } catch { /* not yet */ } await new Promise((r) => setTimeout(r, 100)); }
    const marks = [];
    const guard = await openFrozenGuard({ port, host, clock: DEFAULT_FROZEN_CLOCK, diag: { mark: (event, detail) => marks.push({ event, detail }) } });
    const page = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find((t) => t.type === "page");
    const socket = new WebSocket(page.webSocketDebuggerUrl);
    await new Promise((r) => socket.addEventListener("open", r, { once: true }));
    let id = 0; const waiting = new Map();
    socket.addEventListener("message", (e) => { const m = JSON.parse(String(e.data)); if (m.id) waiting.get(m.id)?.(m.result); });
    const call = (method, params = {}) => new Promise((r) => { id += 1; waiting.set(id, r); socket.send(JSON.stringify({ id, method, params })); });
    await call("Page.enable");
    await call("Page.navigate", { url });
    await new Promise((r) => setTimeout(r, 3000));
    await guard.prepare();
    const here = (await call("Runtime.evaluate", { expression: "location.href", returnByValue: true })).result.value;
    const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
    // /json/list shows the URL a frame was asked for, not its document: read each frame's own location.
    const errorTargets = [];
    for (const t of targets.filter((x) => x.type === "iframe" && x.webSocketDebuggerUrl)) {
      const w = new WebSocket(t.webSocketDebuggerUrl);
      await new Promise((r) => w.addEventListener("open", r, { once: true }));
      const where = await new Promise((r) => { w.addEventListener("message", (e) => r(JSON.parse(String(e.data)).result?.result?.value), { once: true }); w.send(JSON.stringify({ id: 1, method: "Runtime.evaluate", params: { expression: "location.href", returnByValue: true } })); });
      w.close();
      if (String(where).startsWith("chrome-error:")) errorTargets.push({ type: t.type, at: where });
    }
    await guard.close();
    const mark = marks.find((m) => m.event === "frozenPageBlocked").detail;
    const ok = here.startsWith(url.replace(/\/$/, "")) && errorTargets.length === 0 && (!expectBlocked || mark.count > 0);
    if (!ok) failed = true;
    console.log(JSON.stringify({ url, pageEndsOn: here, errorTargets, blockedCount: mark.count, navigationsBlocked: mark.navigationsBlocked, targets: mark.targets, targetsListed: targets.map((t) => `${t.type} ${String(t.url).slice(0, 70)}`), ok }));
    socket.close();
  } finally { child.kill("SIGKILL"); rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); }
}
process.exit(failed ? 1 : 0);
