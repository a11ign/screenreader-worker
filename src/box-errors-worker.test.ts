/**
 * A11-1061: the worker as a process, with a fake guidepup: what `/health` tells as `recentErrors`, and that a restart keeps it.
 */
import { test } from "@rstest/core";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { setTimeout as sleep } from "node:timers/promises";
import { DISK_LOW_BYTES, type BoxError } from "./box-errors.ts";

const SECRET = "http://secret.example/page";

// `FAKE_NVDA`: "refuses" to start, or starts and then drops its channel the way guidepup does, outside any await.
const FAKE_GUIDEPUP = `
  export const nvda = {
    keyboardCommands: {},
    start: async () => {
      if (process.env.FAKE_NVDA === "refuses") throw new Error("no NVDA for ${SECRET}");
      if (process.env.FAKE_NVDA === "drops") setTimeout(() => { throw new Error("Cannot connect to NVDA"); }, 200);
      if (process.env.FAKE_NVDA === "tls-reset") setTimeout(() => { throw Object.assign(new Error("read ECONNRESET\\n    at TLSWrap.onStreamRead"), { code: "ECONNRESET" }); }, 200);
      if (process.env.FAKE_NVDA === "other-socket") setTimeout(() => { throw Object.assign(new Error("write EPIPE"), { code: "EPIPE" }); }, 200);
    },
    stop: async () => {},
    getSettings: () => ({}),
  };
  export const windowsActivate = async () => {};
  export const windowsQuit = async () => {};
`;

/** The child's disk is the test's to say: \`FAKE_FREE_BYTES\` free, ample unless a test says less. */
const REGISTER = `
  import fs from "node:fs/promises";
  import { registerHooks, syncBuiltinESMExports } from "node:module";
  fs.statfs = async () => ({ bavail: Number(process.env.FAKE_FREE_BYTES ?? 2 ** 40), bsize: 1 });
  syncBuiltinESMExports();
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

function box() {
  const dir = mkdtempSync(join(tmpdir(), "box-errors-worker-"));
  writeFileSync(join(dir, "fake-guidepup.mjs"), FAKE_GUIDEPUP);
  writeFileSync(join(dir, "register.mjs"), REGISTER);
  return dir;
}

/** Start the worker in `dir`, wait until `/health` tells what `done` wants (or `settle` ms have passed), and stop it. */
async function told(dir: string, env: Record<string, string>, done: (errors: BoxError[]) => boolean, settle = 0) {
  const port = await freePort();
  const child = spawn(process.execPath,
    ["--import", pathToFileURL(join(dir, "register.mjs")).href, join(import.meta.dirname, "server.ts")], {
      cwd: dir,
      stdio: "ignore",
      env: { ...process.env, A11Y_PORT: String(port), A11Y_SERVER_LOG: join(dir, "worker.log"), TEMP: dir,
        GUIDEPUP_SCREEN_READERS_PATH: dir, A11Y_SCREEN_READER_BACKEND: "guidepup", ...env },
    });
  const exited = once(child, "exit");
  const deadline = Date.now() + 30_000;
  try {
    for (;;) {
      const body = await fetch(`http://127.0.0.1:${port}/health`).then((r) => r.json() as Promise<{ recentErrors: BoxError[] }>, () => null);
      if (body && done(body.recentErrors)) {
        await sleep(settle);
        const after = await (await fetch(`http://127.0.0.1:${port}/health`)).json() as { recentErrors: BoxError[] };
        return after.recentErrors;
      }
      if (Date.now() > deadline) throw new Error(`/health never told it: ${JSON.stringify(body?.recentErrors)}`);
      await sleep(100);
    }
  } finally {
    child.kill("SIGKILL");
    await exited;
  }
}

const has = (...wanted: string[]) => (errors: BoxError[]) => wanted.every((kind) => errors.some((error) => error.kind === kind));
const launcherLog = (code: number) => [
  "[run-server] starting node at 12:00", `[run-server] node exited with ${code} at 12:30`, "[run-server] starting node at 12:31",
].join("\r\n");

test("a reader that does not start, a crash of the last run and a low disk reach /health, and a restart keeps them", async () => {
  const dir = box();
  try {
    writeFileSync(join(dir, "server.log"), launcherLog(1));
    const wanted = has("reader-start-failed", "capture-server-crashed", "disk-low");
    // A11Y_DISK_LOW_MB=0 is set to show it moves nothing: the limit is 5 GB and no setting changes it.
    const first = await told(dir, { FAKE_NVDA: "refuses", FAKE_FREE_BYTES: String(DISK_LOW_BYTES - 1), A11Y_DISK_LOW_MB: "0" }, wanted);
    assert.equal(first.find((e) => e.kind === "reader-start-failed")!.reader, "guidepup");
    assert.equal(JSON.stringify(first).includes("secret"), false, "no message is copied");
    const kept = JSON.parse(readFileSync(join(dir, "box-errors.json"), "utf8")) as BoxError[];
    assert.ok(wanted(kept), "kept beside the log");

    const second = await told(dir, {}, has("disk-low"), 500);
    for (const error of first) assert.ok(second.some((e) => e.id === error.id), `${error.kind} survived the restart`);
    assert.equal(second.filter((e) => e.kind === "capture-server-crashed").length, 1, "the launcher's line is read once");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a worker without our NVDA, which it reads with unless told otherwise, says that its reader did not start (A11-933)", async () => {
  const dir = box();
  try {
    const errors = await told(dir, { A11Y_SCREEN_READER_BACKEND: "", A11Y_OWN_NVDA_DIR: join(dir, "none") }, has("reader-start-failed"));
    assert.equal(errors.find((e) => e.kind === "reader-start-failed")!.reader, "own");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a reader whose channel drops while it is up is a crashed reader; another socket's reset says nothing of it", async () => {
  const dir = box();
  try {
    const errors = await told(dir, { FAKE_NVDA: "drops" }, has("reader-crashed"));
    assert.equal(errors.find((e) => e.kind === "reader-crashed")!.reader, "guidepup");
    rmSync(join(dir, "box-errors.json"));
    await told(dir, { FAKE_NVDA: "tls-reset" }, has("reader-crashed"));
    rmSync(join(dir, "box-errors.json"));
    assert.deepEqual(await told(dir, { FAKE_NVDA: "other-socket" }, () => true, 1_000), []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a process that only imports the server keeps no file", async () => {
  await import("./server.ts");
  assert.equal(existsSync(join(process.cwd(), "box-errors.json")), false);
});
