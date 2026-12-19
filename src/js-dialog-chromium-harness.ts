// The real-Chromium harness of the dialog watch's tests (A11-737): finds Chromium, launches it with a debugging port,
// and serves the fixture page that confirms on load. Not a test, and not deployed.
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { createServer as createTcpServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

const FIXTURE = join(import.meta.dirname, "fixtures", "js-dialog", "confirm-on-load.html");
export const MESSAGE = "Please allow ads on this site. Click OK to learn more.";

export async function chromiumPath(): Promise<string | null> {
  const named = process.env.A11Y_TEST_CHROMIUM;
  if (named) return existsSync(named) ? named : null;
  const cache = join(process.env.HOME ?? "", ".cache", "ms-playwright");
  const shells = existsSync(cache)
    ? readdirSync(cache).filter((dir) => dir.startsWith("chromium_headless_shell-"))
      .map((dir) => join(cache, dir, "chrome-headless-shell-linux64", "chrome-headless-shell"))
    : [];
  const shell = shells.find((path) => existsSync(path));
  if (shell) return shell;
  try {
    const { chromium } = await import("playwright");
    const path = chromium.executablePath();
    return existsSync(path) ? path : null;
  } catch (error) {
    void error; // no playwright in this tree: the same "no browser" answer
    return null;
  }
}

export async function freePort(): Promise<number> {
  const probe = createTcpServer();
  await new Promise<void>((resolve) => probe.listen(0, "127.0.0.1", resolve));
  const port = (probe.address() as AddressInfo).port;
  await new Promise<void>((resolve) => probe.close(() => resolve()));
  return port;
}

export async function launch(startUrl = "about:blank"): Promise<{ port: number; stop: () => Promise<void> }> {
  const chromium = (await chromiumPath())!;
  const port = await freePort();
  const profile = mkdtempSync(join(tmpdir(), "js-dialog-cdp-"));
  const child: ChildProcess = spawn(chromium, [
    ...(chromium.endsWith("chrome-headless-shell") ? [] : ["--headless=new"]),
    "--no-sandbox", "--disable-gpu", `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, startUrl,
  ], { stdio: "ignore" });
  let died: string | null = null;
  child.once("exit", (code) => { died = `exited with code ${code}`; });
  const deadline = Date.now() + 20_000;
  for (;;) {
    if (died) throw new Error(`Chromium ${died} before opening its debugging port`);
    try { if ((await fetch(`http://127.0.0.1:${port}/json/version`)).ok) break; } catch (error) { void error; }
    if (Date.now() > deadline) throw new Error("Chromium did not open its debugging port");
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return {
    port,
    stop: async () => {
      const exited = new Promise<void>((resolve) => { if (child.exitCode !== null) resolve(); else child.once("exit", () => resolve()); });
      child.kill("SIGKILL");
      await exited;
      rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    },
  };
}

const CHROMIUM = await chromiumPath();
const PROBLEM = CHROMIUM ? await launch().then(async (b) => { await b.stop(); return null; }, (e: Error) => e.message) : null;
export const SKIP = !CHROMIUM
  ? "no Chromium is installed here (run `npx playwright install chromium`); the JavaScript dialog watch was NOT exercised"
  : PROBLEM ? `Chromium is installed but cannot start here (${PROBLEM}); the JavaScript dialog watch was NOT exercised` : undefined;

/** Serves the fixture, and records every path asked for so a navigation to the OK branch is visible. */
export async function dialogPage() {
  const seen: string[] = [];
  const server: Server = createServer((req, res) => {
    seen.push((req.url ?? "/").split("?")[0]);
    if (req.url === "/" || req.url === "/index.html") { res.writeHead(200, { "content-type": "text/html" }); res.end(readFileSync(FIXTURE)); return; }
    res.writeHead(200, { "content-type": "text/html" }); res.end("<p>the OK branch</p>");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/`, seen,
    close: () => new Promise<void>((resolve) => { server.close(() => resolve()); server.closeAllConnections(); }),
  };
}


/** A page-target socket that navigates, as `navigateExisting` does; never answers a dialog. */
export async function navigate(port: number, url: string): Promise<{ close: () => void; calls: string[] }> {
  const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json() as { type: string; webSocketDebuggerUrl: string }[];
  const socket = new WebSocket(targets.find((t) => t.type === "page")!.webSocketDebuggerUrl);
  await new Promise((resolve) => socket.addEventListener("open", resolve, { once: true }));
  const calls: string[] = [];
  const call = (method: string, params: object = {}) => { calls.push(method); socket.send(JSON.stringify({ id: calls.length, method, params })); };
  call("Page.enable");
  call("Page.navigate", { url });
  return { close: () => socket.close(), calls };
}


/** A11-743: serves one fixture of `src/fixtures/<folder>/<file>` at `/`, for the tests that need a page other than the confirm-on-load one. */
export async function fixturePage(folder: string, file: string) {
  const html = readFileSync(join(import.meta.dirname, "fixtures", folder, file));
  const server: Server = createServer((_req, res) => { res.writeHead(200, { "content-type": "text/html" }); res.end(html); });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/`,
    close: () => new Promise<void>((resolve) => { server.close(() => resolve()); server.closeAllConnections(); }),
  };
}
