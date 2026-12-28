/**
 * What the worker does around guidepup 0.41.1 (A11-813): how it starts NVDA, what it takes as proof that NVDA is
 * alive, how long it waits for a stop, which NVDA it names, and what it keeps out of `/diagnostics`.
 *
 * guidepup needs a screen reader, so a fake stands in for it. Every test here has been written to be red on the
 * worker as it was with guidepup 0.31.0, except the two that keep a shutdown behaviour.
 */
// A11-1086: the code's own waits run on the stand-in clock, not on real seconds.
import * as standInTimers from "./stand-in-clock.ts" with { rstest: "importActual" };
rs.mock("node:timers/promises", () => ({ ...standInTimers }));
standInTimers.useStandInClockForEachTest();
const realSetImmediate = globalThis.setImmediate; // read before any test fakes it
import { rs, test, beforeEach } from "@rstest/core";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { createRequire } from "node:module";

const fake = rs.hoisted(() => ({
  started: [] as unknown[],
  stops: 0,
  /** What the current NVDA says. A session started after `muteSessions` of them speaks. */
  muteSessions: 0,
  stop: async () => undefined as void,
  /** guidepup after a quit that failed: still "running", its client gone. */
  stuck: false,
  performed: [] as unknown[],
}));

rs.mock("@guidepup/guidepup", () => {
  const speaking = () => (fake.started.length > fake.muteSessions ? "heading level 1" : "");
  return {
    nvda: {
      keyboardCommands: {},
      start: async (options: unknown) => {
        if (fake.stuck) throw new Error("NVDA is already running");
        fake.started.push(options);
      },
      stop: async () => { fake.stops += 1; await fake.stop(); },
      perform: async (_command: unknown, options: unknown) => { fake.performed.push(options); },
      clearSpokenPhraseLog: async () => undefined,
      spokenPhraseLog: async () => {
        if (fake.stuck) throw new TypeError("Cannot read properties of null");
        return [];
      },
      lastSpokenPhrase: async () => speaking(),
    },
    windowsActivate: async () => undefined,
    windowsQuit: async () => undefined,
  };
});

const setup = await import("./capture-setup.ts");
const { createDiagnostics } = await import("./capture-pure.ts");
const { exitOnSignals } = await import("./capture.ts");
const { guidepupNvdaFolder, redactRelaySecrets } = await import("./diagnostics.ts");

beforeEach(async () => {
  // The seams took the real `Date.now` when the module was loaded, so their deadline would wait out real seconds.
  setup.nvdaProcessSeams.now = () => Date.now();
  fake.stop = async () => undefined;
  await setup.shutdownScreenReader();
  setup.forgetScreenReader();
  fake.started.length = 0;
  fake.stops = 0;
  fake.muteSessions = 0;
  fake.stuck = false;
  fake.performed.length = 0;
});

test("NVDA is started without restoring an installed one, and waits 500 ms for a first phrase", async () => {
  await setup.startScreenReader(createDiagnostics());
  assert.deepEqual(fake.started, [{ restoreUserScreenReader: false, captureOptions: { initialTimeout: 500 } }]);
});

test("an open relay port is not proof of life: nothing has started or spoken, so /health says no NVDA", async () => {
  standInTimers.useRealClock();
  standInTimers.useStandInClock("real-pace");
  assert.equal(globalThis.setImmediate, realSetImmediate, "over a real socket the clock is at real pace, never run on");
  // guidepup 0.41.1 hosts the relay in this process, so the port answers whether or not NVDA is there.
  const relay = createServer((socket) => socket.destroy());
  await new Promise<void>((done) => relay.listen(6837, "127.0.0.1", done));
  try {
    assert.equal(await setup.screenReaderReady(), false);
  } finally {
    await new Promise((done) => relay.close(done));
  }
});

test("an NVDA that has died is replaced on what it says, and /health follows the probe", async () => {
  await setup.startScreenReader(createDiagnostics());
  assert.equal(await setup.screenReaderReady(), true, "a successful start");
  fake.muteSessions = 1;
  const diag = createDiagnostics();
  await setup.ensureSpeechChannel(diag);
  assert.equal(fake.stops, 1, "the mute NVDA was stopped");
  assert.equal(fake.started.length, 2, "and a new one started");
  assert.equal(diag.entries.some((entry) => entry.event === "speechChannelRestart"), true);
  assert.equal(await setup.screenReaderReady(), true);
});

test("a mute NVDA with no process is a reader that crashed; one that still runs, or cannot be asked, is not", async () => {
  const { boxErrors } = await import("./box-errors.ts");
  const real = setup.nvdaProcessSeams.running;
  const crashes = () => boxErrors.recent().filter((error) => error.kind === "reader-crashed").length;
  try {
    for (const [running, expected] of [[async () => true, 0], [async () => { throw new Error("no tasklist"); }, 0], [async () => false, 1]] as const) {
      setup.forgetScreenReader();
      await setup.startScreenReader(createDiagnostics());
      setup.nvdaProcessSeams.running = running;
      fake.muteSessions = fake.started.length;
      const before = crashes();
      await setup.ensureSpeechChannel(createDiagnostics());
      assert.equal(crashes() - before, expected);
      if (expected) assert.equal(boxErrors.recent().at(-1)!.reader, "guidepup");
    }
  } finally {
    setup.nvdaProcessSeams.running = real;
  }
}, 30_000);

test("a dropped speech channel is a crashed reader only while one is believed up and we are not stopping it", async () => {
  const { boxErrors } = await import("./box-errors.ts");
  const crashes = () => boxErrors.recent().filter((error) => error.kind === "reader-crashed").length;
  const before = crashes();
  setup.noteReaderChannelLost();
  assert.equal(crashes(), before, "none is up");
  await setup.startScreenReader(createDiagnostics());
  let release = () => {};
  fake.stop = () => new Promise<void>((done) => { release = done; });
  const stopping = setup.shutdownScreenReader();
  await new Promise((done) => setTimeout(done, 50));
  setup.noteReaderChannelLost();
  assert.equal(crashes(), before, "our own stop drops it");
  release();
  await stopping;
  await setup.startScreenReader(createDiagnostics());
  setup.noteReaderChannelLost();
  assert.equal(crashes(), before + 1);
});

test("a session guidepup calls running but that cannot be used is a failed start, not an adopted one", async () => {
  fake.stuck = true;
  await assert.rejects(setup.startScreenReader(createDiagnostics()), /nvda\.start failed/);
  assert.equal(await setup.screenReaderReady(), false);
}, 20_000);

test("the liveness probe waits guidepup's full second for its phrase", async () => {
  await setup.startScreenReader(createDiagnostics());
  await setup.ensureSpeechChannel(createDiagnostics());
  assert.deepEqual(fake.performed, [{ captureOptions: { initialTimeout: 1000 } }]);
});

test("the one-shot CLI stops NVDA and exits on a signal", async () => {
  const handlers = new Map<string, () => Promise<void>>();
  const events: string[] = [];
  exitOnSignals(async () => { events.push("shutdown"); },
    { on: (signal, handler) => handlers.set(signal, handler), exit: (code) => events.push(`exit ${code}`) });
  assert.deepEqual([...handlers.keys()], ["SIGINT", "SIGTERM", "SIGHUP"]);
  await handlers.get("SIGINT")!();
  assert.deepEqual(events, ["shutdown", "exit 130"]);
  assert.match(readFileSync(join(import.meta.dirname, "capture.ts"), "utf8"), /\n {2}exitOnSignals\(\);\n/, "and the CLI installs it");
});

test("a stopped NVDA is no longer reported as answering", async () => {
  await setup.startScreenReader(createDiagnostics());
  await setup.shutdownScreenReader();
  assert.equal(await setup.screenReaderReady(), false);
});

test("a hung nvda.stop() is abandoned at 35 s, after guidepup's own 30 s limit on the quit", async () => {
  await setup.startScreenReader(createDiagnostics());
  fake.stop = () => new Promise<void>(() => undefined);
  rs.useFakeTimers();
  try {
    let marks: { event: string }[] | null = null;
    const stopping = setup.shutdownScreenReader().then((entries) => { marks = entries; });
    await rs.advanceTimersByTimeAsync(34_999);
    assert.equal(marks, null, "still waiting");
    await rs.advanceTimersByTimeAsync(1);
    await stopping;
    assert.match(JSON.stringify(marks), /nvda\.stop timed out after 35000ms/);
  } finally {
    rs.useRealTimers();
  }
});

test("the NVDA named is the version guidepup's manifest starts, whatever else is beside it", () => {
  const manifest = createRequire(import.meta.url)("@guidepup/guidepup/manifest.json");
  const { version } = manifest.screenReaders.find(({ id }: { id: string }) => id === "nvda").assets[0];
  assert.match(version, /2026\.3\.2$/);
  const before = process.env.GUIDEPUP_SCREEN_READERS_PATH;
  process.env.GUIDEPUP_SCREEN_READERS_PATH = "/screen-readers";
  try {
    assert.equal(guidepupNvdaFolder(), join("/screen-readers", "nvda", "all", version, "extracted"));
  } finally {
    if (before === undefined) delete process.env.GUIDEPUP_SCREEN_READERS_PATH;
    else process.env.GUIDEPUP_SCREEN_READERS_PATH = before;
  }
  // `server.ts` cannot be imported here: it starts samplers and needs a screen reader to answer /health for real.
  const server = readFileSync(join(import.meta.dirname, "server.ts"), "utf8");
  assert.match(server, /const nvdaFolder = guidepupNvdaFolder\(\);[\s\S]{0,300}?join\(nvdaFolder, "nvda\.exe"\)/);
});

test("the relay's key and fingerprint are redacted wherever they sit, and nothing else is", () => {
  const key = `guidepup-${"0a".repeat(24)}`;
  const redacted = redactRelaySecrets({
    screenReaderSettings: {
      remote: {
        enabled: true,
        controlServer: { key, port: 6837 },
        trustedCertificates: { "127.0.0.1": "feedface" },
      },
      speech: { synth: "espeak" },
    },
    log: [`connecting with ${key}`],
  });
  assert.deepEqual(redacted, {
    screenReaderSettings: {
      remote: { enabled: true, controlServer: { key: "[redacted]", port: 6837 }, trustedCertificates: "[redacted]" },
      speech: { synth: "espeak" },
    },
    log: ["connecting with [redacted]"],
  });
});
