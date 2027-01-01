/**
 * A11-1117: NVDA's mode sounds, heard on the socket guidepup reads. guidepup's real `NVDARelay` class and `NVDAClient`
 * over a made-up socket: no NVDA and no port.
 */
import { test } from "@rstest/core";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";

import { NVDAClient } from "@guidepup/guidepup/lib/windows/NVDA/NVDAClient.js";
import { NVDARelay } from "@guidepup/guidepup/lib/windows/NVDA/NVDARelay.js";

import { hearGuidepupModeSounds, hearModeSounds } from "./mode-sound.ts";

/** NVDA's socket as the relay hands it over. */
function madeUpSocket() {
  return Object.assign(new EventEmitter(), { setEncoding: () => undefined, resume: () => undefined, destroy: () => undefined, destroyed: false });
}

const wave = (fileName: string) => `${JSON.stringify({ type: "wave", fileName, asynchronous: true })}\n`;
const BROWSE = wave("C:\\Program Files\\NVDA\\waves\\browseMode.wav");
const FOCUS = wave("C:\\Program Files\\NVDA\\waves\\focusMode.wav");

/** A relay class of its own, so that one test's install is not the next one's, over guidepup's `waitForNVDA`. */
function relayClass() {
  const socket = { current: madeUpSocket() };
  class Relay extends NVDARelay {}
  Relay.prototype.waitForNVDA = async () => socket.current as never;
  return { Relay, socket };
}

async function joined(now = () => 0) {
  const { Relay, socket } = relayClass();
  const sounds = hearModeSounds(Relay, "0.41.1", now);
  const relay = new Relay({ cert: "", key: "" });
  await relay.waitForNVDA(1);
  return { Relay, relay, socket, sounds };
}

test("both mode sounds are heard, oldest first; other sounds, speech and broken lines are not", async () => {
  const { socket, sounds } = await joined(() => 7);
  assert.equal(sounds.last(), null);
  socket.current.emit("data", wave("C:\\NVDA\\waves\\error.wav") + "{broken\n" + "null\n" +
    `${JSON.stringify({ type: "speak", sequence: ["browseMode.wav"] })}\n${JSON.stringify({ type: "wave" })}\n`);
  assert.equal(sounds.count(), 0);
  socket.current.emit("data", BROWSE + FOCUS);
  assert.equal(sounds.count(), 2);
  assert.deepEqual(await sounds.next(0, 1), { mode: "browse", atMs: 7 });
  assert.deepEqual(await sounds.next(1, 1), { mode: "focus", atMs: 7 });
  assert.deepEqual(sounds.last(), { mode: "focus", atMs: 7 });
});

test("a message split over two chunks is heard, and wakes the wait for it", async () => {
  const { socket, sounds } = await joined();
  const next = sounds.next(sounds.count(), 60_000);
  socket.current.emit("data", FOCUS.slice(0, 20));
  assert.equal(sounds.count(), 0);
  socket.current.emit("data", FOCUS.slice(20));
  assert.deepEqual(await next, { mode: "focus", atMs: 0 });
});

test("a sound that does not come is null at the limit", async () => {
  const { sounds } = await joined();
  assert.equal(await sounds.next(0, 5), null);
});

test("guidepup's own listener still gets everything, and the sounds listener sends nothing", async () => {
  const { relay, socket, sounds } = await joined();
  const client = new NVDAClient(relay);
  const spoken: string[] = [];
  client.on("speak", (phrase: string) => spoken.push(phrase));
  await client.connect();
  assert.equal(socket.current.listenerCount("data"), 2);
  socket.current.emit("data", `${JSON.stringify({ type: "speak", sequence: ["Browse mode"] })}\n${BROWSE}`);
  assert.deepEqual(spoken, ["Browse mode"]);
  assert.equal(sounds.count(), 1);
});

test("a second NVDA start hears only the new socket, and the count does not go down", async () => {
  const { relay, socket, sounds } = await joined();
  const first = socket.current;
  first.emit("data", FOCUS);
  await relay.waitForNVDA(1);
  assert.equal(first.listenerCount("data"), 1, "one listener a socket, however often it is asked for");

  socket.current = madeUpSocket();
  await relay.waitForNVDA(1);
  assert.deepEqual([sounds.count(), sounds.last()], [1, null]);
  const next = sounds.next(sounds.count(), 60_000);
  socket.current.emit("data", BROWSE);
  assert.deepEqual(await next, { mode: "browse", atMs: 0 });
});

test("installing twice on one class hears each sound once", async () => {
  const { Relay, relay, socket, sounds } = await joined();
  assert.equal(hearModeSounds(Relay, "0.41.1"), sounds);
  await relay.waitForNVDA(1);
  socket.current.emit("data", BROWSE);
  assert.equal(sounds.count(), 1);
});

test("a guidepup without the class or the method is an error that names its version", () => {
  for (const Relay of [undefined, class {}]) {
    assert.throws(() => hearModeSounds(Relay, "9.9.9"), /guidepup 9\.9\.9 has no NVDARelay\.waitForNVDA/);
  }
});

test("the installed guidepup has the class and the method", async () => {
  assert.equal((await hearGuidepupModeSounds()).count(), 0);
});

test("the relay's own wait is given the caller's limit", async () => {
  const limits: unknown[] = [];
  class Relay extends NVDARelay {}
  Relay.prototype.waitForNVDA = async (limit: number) => { limits.push(limit); return madeUpSocket() as never; };
  hearModeSounds(Relay, "0.41.1");
  await new Relay({ cert: "", key: "" }).waitForNVDA(1234);
  assert.deepEqual(limits, [1234]);
});

test("a wait lasts its limit, so a sound that comes late within it is heard", async () => {
  const { socket, sounds } = await joined();
  const next = sounds.next(0, 60_000);
  setTimeout(() => socket.current.emit("data", BROWSE), 10);
  assert.deepEqual(await next, { mode: "browse", atMs: 0 });
});

test("a wait from before a new NVDA start hears the new NVDA's first sound", async () => {
  const { relay, socket, sounds } = await joined();
  socket.current.emit("data", FOCUS);
  socket.current = madeUpSocket();
  await relay.waitForNVDA(1);
  socket.current.emit("data", BROWSE);
  assert.deepEqual(await sounds.next(0, 1), { mode: "browse", atMs: 0 });
});

const SPEECH = `${JSON.stringify({ type: "speak", sequence: ["Start"] })}\n`;

test("with no sound the mode is browse mode only once a relay's first connection has carried speech", async () => {
  const { socket, sounds } = await joined();
  assert.equal(sounds.reported(), null, "no speech yet");
  socket.current.emit("data", SPEECH);
  assert.deepEqual(sounds.reported(), { mode: "browse", ageMs: null });
});

test("the mode reported is the last sound's, with its age", async () => {
  let now = 100;
  const { socket, sounds } = await joined(() => now);
  socket.current.emit("data", FOCUS);
  now = 160;
  assert.deepEqual(sounds.reported(), { mode: "focus", ageMs: 60 });
});

test("a lost connection cannot tell the mode, and a later one of the same relay only from a sound of its own", async () => {
  const { relay, socket, sounds } = await joined();
  socket.current.emit("data", SPEECH + BROWSE);
  socket.current.emit("close");
  assert.equal(sounds.reported(), null);
  const first = socket.current;
  socket.current = madeUpSocket();
  await relay.waitForNVDA(1);
  socket.current.emit("data", SPEECH);
  first.emit("data", SPEECH + FOCUS);
  assert.equal(sounds.reported(), null, "what was played between the two was not heard");
  assert.equal(sounds.count(), 1, "a socket left behind is not heard");
  socket.current.emit("data", FOCUS);
  assert.deepEqual(sounds.reported(), { mode: "focus", ageMs: 0 });
});

test("another relay is another NVDA, heard from its start", async () => {
  const { Relay, socket, sounds } = await joined();
  socket.current = madeUpSocket();
  await new Relay({ cert: "", key: "" }).waitForNVDA(1);
  socket.current.emit("data", SPEECH);
  assert.deepEqual(sounds.reported(), { mode: "browse", ageMs: null });
});
