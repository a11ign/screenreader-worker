/**
 * The worker as a process, with a fake guidepup in place of the real one (A11-813): what `/diagnostics` returns
 * over HTTP, and how it ends on a signal while guidepup's own signal handler is installed beside its own.
 */
import { test } from "@rstest/core";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { setTimeout as sleep } from "node:timers/promises";

const KEY = `guidepup-${"5c".repeat(24)}`;
const FINGERPRINT = "ab".repeat(32);

// Like guidepup: handlers for the signals are added when NVDA starts, and tear it down on their own.
const FAKE_GUIDEPUP = `
  import { appendFileSync } from "node:fs";
  const note = (event) => appendFileSync(process.env.FAKE_GUIDEPUP_EVENTS, event + "\\n");
  const teardown = () => { note("teardown"); };
  export const nvda = {
    keyboardCommands: {},
    start: async () => { for (const signal of ["SIGTERM", "SIGINT", "SIGHUP"]) process.on(signal, teardown); note("start"); },
    stop: async () => { await new Promise((done) => setTimeout(done, 100)); note("stop"); },
    getSettings: () => ({ remote: { controlServer: { key: "${KEY}" },
      trustedCertificates: { "127.0.0.1": "${FINGERPRINT}" } } }),
  };
  export const windowsActivate = async () => {};
  export const windowsQuit = async () => {};
`;

const REGISTER = `
  import { registerHooks } from "node:module";
  registerHooks({ resolve: (specifier, context, next) => specifier === "@guidepup/guidepup"
    ? { url: new URL("./fake-guidepup.mjs", import.meta.url).href, shortCircuit: true }
    : next(specifier, context) });
`;

async function freePort() {
  const server = createServer();
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const { port } = server.address() as { port: number };
  await new Promise((done) => server.close(done));
  return port;
}

async function startWorker() {
  const dir = mkdtempSync(join(tmpdir(), "worker-process-"));
  writeFileSync(join(dir, "fake-guidepup.mjs"), FAKE_GUIDEPUP);
  writeFileSync(join(dir, "register.mjs"), REGISTER);
  const events = join(dir, "events");
  writeFileSync(events, "");
  const port = await freePort();
  const child = spawn(process.execPath,
    ["--import", pathToFileURL(join(dir, "register.mjs")).href, join(import.meta.dirname, "server.ts")], {
      cwd: dir,
      stdio: "ignore",
      env: { ...process.env, A11Y_PORT: String(port), A11Y_SERVER_LOG: join(dir, "worker.log"), TEMP: dir,
        GUIDEPUP_SCREEN_READERS_PATH: dir, FAKE_GUIDEPUP_EVENTS: events, A11Y_SCREEN_READER_BACKEND: "guidepup" },
    });
  const exited = once(child, "exit");
  const stop = async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    await exited;
    rmSync(dir, { recursive: true, force: true });
  };
  const url = `http://127.0.0.1:${port}`;
  const deadline = Date.now() + 30_000;
  // Warmed: NVDA has started, so guidepup's handlers are installed, and the server answers.
  const warmed = async () => readFileSync(events, "utf8").includes("start") &&
    await fetch(`${url}/health`).then((response) => response.ok, () => false);
  while (!await warmed()) {
    if (Date.now() > deadline) { await stop(); throw new Error("the worker never warmed up"); }
    await sleep(100);
  }
  return { child, url, exited, stop, events: () => readFileSync(events, "utf8").split("\n").filter(Boolean) };
}

test("/diagnostics returns no relay key and no certificate fingerprint", async () => {
  const worker = await startWorker();
  try {
    const body = await (await fetch(`${worker.url}/diagnostics`)).text();
    assert.match(body, /"screenReaderSettings":\{"remote"/, "the settings are still returned");
    assert.equal(body.includes(KEY), false);
    assert.equal(body.includes(FINGERPRINT), false);
  } finally {
    await worker.stop();
  }
});

for (const signal of ["SIGTERM", "SIGINT", "SIGHUP"] as const) {
  test(`one ${signal}, with guidepup's handler installed too, stops NVDA and exits 0`, async () => {
    const worker = await startWorker();
    try {
      worker.child.kill(signal);
      // Bounded: a worker that ignores the signal must fail here, not hang the run.
      const [code] = await Promise.race([worker.exited, sleep(10_000, ["still running"], { ref: false })]);
      assert.equal(code, 0);
      assert.deepEqual(worker.events().sort(), ["start", "stop", "teardown"], "stopped once, beside guidepup's own");
    } finally {
      await worker.stop();
    }
  });
}
