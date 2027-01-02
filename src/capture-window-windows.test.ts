/**
 * A11-1302: the capture window's size on real Windows, with a real Edge launched as a capture launches it, once ordinary and once with the switch
 * frozen-page mode adds. A headless Chromium shows neither a warning bar nor a new tab's UI, so only a real Edge window can say what height a page
 * gets. Run with `node --test`, as `powershell.test.ts` is (CI job `powershell-windows`).
 */
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";

import { choosePageTarget, navigateExisting, reusableArgs as reusableArguments } from "./browser-session.ts";
import { browserArgs as launchArguments,BROWSERS } from "./browsers.ts";
import { sizeCaptureWindow } from "./capture-window.ts";
import type { Mark } from "./capture-window.types.ts";
import { resolverRuleSwitch } from "./frozen-page.ts";

const skipReason = process.platform === "win32" ? false : "needs Windows";
const BLANK = "about:blank";
/** The page logs its size at start, at load and at every resize; this hands the log back once a late bar or resize has had time to show. */
const REPORT = "<script>addEventListener('load', () => setTimeout(() => fetch('/log', { method: 'POST', body: log.textContent }), 2000));</script>";
const PAGE = readFileSync(join(import.meta.dirname, "fixtures", "capture-window", "size-log.html"), "utf8") + REPORT;

test("a frozen capture's page is as high as an ordinary one, and hears no resize in either mode", { skip: skipReason, timeout: 240_000 }, async (context) => {
  const ordinary = await sizeThenOpen(context, []);
  const frozen = await sizeThenOpen(context, [resolverRuleSwitch("127.0.0.1")]);
  assertOneSize(ordinary);
  assertOneSize(frozen);
  assert.equal(frozen.sized.innerHeight, ordinary.sized.innerHeight);
});

function assertOneSize({ sized, log }: Awaited<ReturnType<typeof sizeThenOpen>>) {
  assert.equal(sized.ok, true, JSON.stringify(sized));
  const size = `${String(sized.innerWidth)}x${String(sized.innerHeight)}`;
  assert.deepEqual(log, [["start", size], ["load", size]]);
}

/** One Edge: its window sized as a capture sizes it, then the page opened. `context` takes what was seen; `extra` are the switches the capture's mode adds. */
async function sizeThenOpen(context: TestContext, extra: readonly string[]) {
  const page = await servePage();
  const stop = startEdge(extra);
  try {
    return await reportSeen(context, extra, await sizedAndLogged(page.log));
  } finally {
    stop();
    page.close();
  }
}

function reportSeen<Seen>(context: TestContext, extra: readonly string[], seen: Seen): Seen {
  context.diagnostic(`${extra.join(" ") || "ordinary"}: ${JSON.stringify(seen)}`);
  return seen;
}

async function sizedAndLogged(page: Awaited<ReturnType<typeof servePage>>["log"]) {
  await pageTargetListed();
  const marks: Mark[] = [];
  await sizeCaptureWindow({ mark: (event, detail) => { marks.push({ event, ...detail }); } });
  await navigateExisting(page.url);
  const text = await page.posted;
  const log = text.trim().split("\n").map((line: string) => line.split(" ").slice(0, 2));
  return { sized: marks[0] ?? {}, log };
}

async function servePage() {
  const server = createServer((request, response) => {
    let body = "";
    request.on("data", (chunk) => { body += String(chunk); });
    request.on("end", () => {
      if (request.url === "/log") server.emit("log", body);
      response.setHeader("content-type", "text/html");
      response.end(request.url === "/log" ? "" : PAGE);
    });
  });
  const posted = firstLog(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/size-log`;
  return { log: { url, posted }, close: () => { server.closeAllConnections(); server.close(); } };
}

async function firstLog(server: ReturnType<typeof createServer>) {
  const [body] = await once(server, "log");
  return String(body);
}

/** The worker's own Edge, on a new profile, with the switches `extra` adds. Returns what ends it. */
function startEdge(extra: readonly string[]) {
  const exe = BROWSERS.edge.exes().find((path) => existsSync(path));
  assert.ok(exe, "no Edge on this machine");
  const profile = mkdtempSync(join(tmpdir(), "edge-size-"));
  const edge = spawn(exe, reusableArguments(BLANK, launchArguments(BROWSERS.edge, BLANK, extra, profile)), { stdio: "ignore" });
  return () => {
    spawnSync("taskkill", ["/pid", String(edge.pid), "/t", "/f"], { stdio: "ignore" });
    rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 });
  };
}

/** Wait until Edge's DevTools port lists a page. */
async function pageTargetListed() {
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    if (await isPageListed()) return;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error("Edge listed no page");
}

async function isPageListed() {
  try {
    return choosePageTarget(await listedTargets(), null, null) !== null;
  } catch {
    return false;
  }
}

async function listedTargets() {
  const reply = await fetch("http://127.0.0.1:9222/json/list", { signal: AbortSignal.timeout(2000) });
  return await reply.json() as Parameters<typeof choosePageTarget>[0];
}
