/**
 * The page timeline against a real Chromium (A11-1138): one test for each of the six things it records, that the page
 * cannot see it and nothing moved, two documents on one clock, and the bounds. No screen reader and no speech claim: CDP
 * presses the keys.
 */
import { afterAll, beforeAll, test } from "@rstest/core";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { connect, launch, SKIP, until, type Cdp, type Json } from "../js-dialog-chromium-harness.ts";
import { pageTimelineLogLine } from "./assemble.ts";
import { createPageTimeline } from "./recorder.ts";
import type { Entry, Kind, PageTimeline } from "./record.ts";

const PAGES = join(import.meta.dirname, "..", "fixtures", "page-timeline");

/** Four seconds of silence, 8 kHz, 8-bit mono. */
function tone(): Buffer {
  const length = 32_000;
  const wav = Buffer.alloc(44 + length, 128);
  wav.write("RIFF", 0); wav.writeUInt32LE(36 + length, 4); wav.write("WAVEfmt ", 8);
  wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(8_000, 24); wav.writeUInt32LE(8_000, 28); wav.writeUInt16LE(1, 32); wav.writeUInt16LE(8, 34);
  wav.write("data", 36); wav.writeUInt32LE(length, 40);
  return wav;
}

let server: Server;
let base = "";
let browser: Awaited<ReturnType<typeof launch>>;

beforeAll(async () => {
  if (SKIP) return;
  server = createServer((request, response) => {
    const name = new URL(request.url ?? "/", "http://fixture").pathname.slice(1);
    // Without ranges and a length the element cannot seek.
    if (name === "tone.wav") {
      response.writeHead(200, { "content-type": "audio/wav", "accept-ranges": "bytes", "content-length": tone().length });
      return response.end(tone());
    }
    if (!/^[a-z]+\.html$/.test(name)) { response.writeHead(404); return response.end(); }
    response.writeHead(200, { "content-type": "text/html" });
    response.end(readFileSync(join(PAGES, name)));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
  browser = await launch("about:blank", undefined, ["--autoplay-policy=no-user-gesture-required"]);
});

afterAll(async () => {
  if (SKIP) return;
  await browser.stop();
  server.closeAllConnections();
  server.close();
});

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const SETTLE_MS = 300;

async function open(cdp: Cdp, name: string) {
  await cdp.send("Page.navigate", { url: `${base}${name}` });
  await until(`${name} to load`, 5_000, async () => (await cdp.evaluate("location.pathname + document.readyState")) === `/${name}complete`);
  await sleep(SETTLE_MS);
}

/** `between` is waited for between the two halves, so a page's timer set on `keydown` cannot race the `keyup`. */
async function press(cdp: Cdp, key: string, code = `Key${key.toUpperCase()}`, between?: () => Promise<unknown>) {
  const windowsVirtualKeyCode = key === "Tab" ? 9 : key.toUpperCase().charCodeAt(0);
  await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", key, code, windowsVirtualKeyCode, ...(key.length === 1 ? { text: key } : {}) });
  await between?.();
  await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key, code, windowsVirtualKeyCode });
  await sleep(SETTLE_MS);
}

const mouse = (cdp: Cdp, type: string, x: number, y: number) =>
  cdp.send("Input.dispatchMouseEvent", { type, x, y, button: type === "mouseMoved" ? "none" : "left", clickCount: type === "mouseMoved" ? 0 : 1 });

/** The record of `name` while `act` runs, with the recorder started as a capture starts it: before the navigation. */
async function record(
  name: string, act: (cdp: Cdp, recorder: ReturnType<typeof createPageTimeline>) => Promise<unknown>,
  options: Partial<Parameters<typeof createPageTimeline>[0]> = {},
): Promise<PageTimeline> {
  const marks: (PageTimeline & { event: string })[] = [];
  const recorder = createPageTimeline({ port: browser.port, mark: (event, info) => marks.push({ event, ...info } as never), ...options });
  await recorder.beforeNavigation();
  const cdp = await connect(browser.port);
  try {
    await cdp.send("Page.enable");
    await open(cdp, name);
    recorder.phase("pageSettled");
    await sleep(SETTLE_MS);
    await act(cdp, recorder);
    await sleep(SETTLE_MS);
    await recorder.finish();
  } finally {
    cdp.close();
  }
  assert.equal(marks.length, 1);
  assert.equal(marks[0]!.error, null);
  return marks[0]!;
}

const of = (record: PageTimeline, kind: Kind) => record.entries.filter((entry) => entry.kind === kind);
const causeOf = (record: PageTimeline, entry: Entry | undefined) => record.entries[entry?.cause ?? -1];
const lineOf = (name: string, text: string) => readFileSync(join(PAGES, name), "utf8").split("\n").findIndex((line) => line.includes(text)) + 1;

test.skipIf(Boolean(SKIP))("1: keys, with isTrusted, the target and whether the default was prevented, the last key's too", async () => {
  const found = await record("keys.html", async (cdp) => {
    await press(cdp, "b");
    await cdp.evaluate("fire()");
    await press(cdp, "a");
  });
  const keys = of(found, "key").map((entry) => [entry.type, entry.key, entry.code, entry.isTrusted, entry.node?.id, entry.defaultPrevented]);
  assert.deepEqual(keys, [
    ["keydown", "b", "KeyB", true, "field", false],
    ["keyup", "b", "KeyB", true, "field", false],
    ["keydown", "s", "KeyS", false, "next", false],
    ["keydown", "a", "KeyA", true, "field", true],
    ["keyup", "a", "KeyA", true, "field", false],
  ]);
  assert.deepEqual(of(found, "key")[0]!.node, { tag: "input", id: "field", classes: "one two", role: "combobox" });
  assert.ok(found.entries.every((entry) => entry.atEpochMs >= found.startedAtEpochMs && entry.atEpochMs <= found.endedAtEpochMs));
});

test.skipIf(Boolean(SKIP))("2: a focus move, the browser's against a script's, with the script's place", async () => {
  const found = await record("focus.html", async (cdp) => {
    await press(cdp, "Tab", "Tab");
    await press(cdp, "Tab", "Tab");
    await press(cdp, "m");
  });
  const moves = of(found, "focus").filter((entry) => entry.type === "focusin").map((entry) => [entry.node?.id, entry.by, entry.place?.line ?? null]);
  assert.deepEqual(moves, [["first", "browser", null], ["second", "browser", null], ["third", "page", lineOf("focus.html", ".focus()")]]);
});

test.skipIf(Boolean(SKIP))("3: the listeners that ran, with their place, and one-time ones said as such", async () => {
  const found = await record("listeners.html", async (cdp) => {
    await press(cdp, "Tab", "Tab");
    await press(cdp, "x");
    await mouse(cdp, "mousePressed", 500, 500);
    await mouse(cdp, "mouseReleased", 500, 500);
    await cdp.evaluate("scrollTo(0, 500)");
  });
  const ran = of(found, "listener").filter((entry) => entry.by === "page").map((entry) => [entry.place?.function, entry.type, entry.once]);
  for (const expected of [
    ["onFocus", "focus", false], ["onceOnButton", "keydown", true], ["everyKey", "keydown", false], ["onceOnWindow", "keydown", true],
    ["onPress", "pointerdown", false], ["onScroll", "scroll", false],
  ]) {
    assert.ok(ran.some((entry) => JSON.stringify(entry) === JSON.stringify(expected)), `${JSON.stringify(expected)} in ${JSON.stringify(ran)}`);
  }
  const every = of(found, "listener").find((entry) => entry.place?.function === "everyKey")!;
  assert.equal(every.place?.line, lineOf("listeners.html", "function everyKey"));
  assert.ok(every.place?.url.endsWith("/listeners.html"));
  assert.equal(causeOf(found, every)?.kind, "key");
});

test.skipIf(Boolean(SKIP))("4: play, pause and seek with the clock, and what asked: a script, or the browser for autoplay", async () => {
  const found = await record("media.html", async (cdp) => {
    await press(cdp, "p");
    await press(cdp, "s");
    await press(cdp, "h");
  });
  const media = of(found, "media").map((entry) => [entry.node?.id, entry.type, entry.by, entry.place?.function ?? null]);
  assert.ok(media.some((entry) => JSON.stringify(entry) === JSON.stringify(["auto", "play", "browser", null])), JSON.stringify(media));
  assert.deepEqual(media.filter((entry) => entry[0] === "asked"), [
    ["asked", "play", "page", "playOnKey"], ["asked", "seek", "page", "playOnKey"], ["asked", "pause", "page", "playOnKey"],
  ]);
  assert.equal(of(found, "media").find((entry) => entry.type === "seek" && entry.node?.id === "asked")!.clock, 2);
});

test.skipIf(Boolean(SKIP))("5: timers and frames that changed the page, a change that draws nothing, scrolling and what came into view", async () => {
  const found = await record("changes.html", (cdp) => cdp.evaluate("work()"));
  const changes = of(found, "change").filter((entry) => entry.by === "page");
  const changed = (id: string, type: string, attribute?: string) =>
    changes.find((entry) => entry.node?.id === id && entry.type === type && entry.attribute === attribute);
  const pressed = changed("toggle", "attribute", "aria-pressed")!;
  assert.deepEqual([pressed.place?.function, causeOf(found, pressed)?.kind], ["press", "timer"]);
  assert.equal(causeOf(found, changed("added", "inserted"))?.kind, "timer");
  assert.ok(changed("unseen", "attribute", "aria-expanded"), "an attribute inside display:none");
  assert.equal(found.quiet.timers, 2, "the idle timer, and the one that only asks for a frame, are counted and not listed");
  assert.deepEqual(of(found, "frame").map((entry) => entry.place?.function), ["scrollDown"]);
  assert.equal(causeOf(found, changes.find((entry) => entry.type === "scrolled"))?.kind, "frame");
  assert.equal(of(found, "scroll").at(-1)?.node?.tag, "#document");
  assert.ok(of(found, "scroll").at(-1)!.y! > 2_000);
  assert.ok(of(found, "inView").some((entry) => entry.node?.id === "below"));
  assert.ok(!of(found, "inView").some((entry) => entry.node?.id === "toggle"), "what was in view at the start did not come into it");
  assert.ok(!JSON.stringify(found).includes("MARKER-TEXT"), "no text of the page");
});

test.skipIf(Boolean(SKIP))("6: pointer events, and the ones the browser makes after a scroll with no mouse move", async () => {
  const found = await record("pointer.html", async (cdp) => {
    await mouse(cdp, "mouseMoved", 50, 50);
    await sleep(SETTLE_MS);
    await mouse(cdp, "mouseMoved", 60, 60);
    await sleep(SETTLE_MS);
    await cdp.evaluate("scrollTo(0, 600)");
    await sleep(SETTLE_MS);
  });
  const over = of(found, "pointer").filter((entry) => entry.type === "pointerover").map((entry) => [entry.node?.id, entry.afterScroll ?? false]);
  assert.deepEqual(over, [["one", false], ["three", true]]);
  assert.ok(of(found, "pointer").every((entry) => entry.isTrusted));
  const types = new Set(of(found, "pointer").map((entry) => entry.type));
  assert.ok(types.has("pointermove") && types.has("pointerout"), [...types].join(" "));
});

test.skipIf(Boolean(SKIP))("the page cannot see it, and nothing moved: the same log, globals, computed styles and accessibility tree with and without", async () => {
  // Each step ends when the page's own log holds its last line: a step begun before the one before it has fired its timer can come ahead of
  // that timer, with or without the recorder.
  const run = async (cdp: Cdp) => {
    const logged = (line: string) => until(`the page to log "${line}"`, 5_000, async () => (await cdp.evaluate("log")).includes(line));
    await cdp.evaluate("document.getElementById('go').focus()");
    await logged("focusin timer");
    await press(cdp, "x", "KeyX", () => logged("keydown timer"));
    await logged("keyup timer");
    await mouse(cdp, "mousePressed", 500, 500);
    await logged("pointerdown timer");
    await mouse(cdp, "mouseReleased", 500, 500);
    await cdp.evaluate("setTimeout(act, 0)");
    await logged("observer");
    await cdp.evaluate("scrollTo(0, 500)");
    await logged("scroll timer");
  };
  const look = async (cdp: Cdp) => {
    const { nodes } = await cdp.send("Accessibility.getFullAXTree");
    const tree = nodes.map((node: Json) => [node.role?.value, node.name?.value, (node.properties ?? []).map((p: Json) => [p.name, p.value?.value])]);
    return { log: await cdp.evaluate("log"), globals: await cdp.evaluate("globals()"), styles: await cdp.evaluate("styles()"), tree };
  };
  const bare = await connect(browser.port);
  await bare.send("Page.enable");
  await open(bare, "unseen.html");
  await run(bare);
  const without = await look(bare);
  await bare.send("Page.navigate", { url: "about:blank" });
  bare.close();
  let recorded: Json;
  const found = await record("unseen.html", async (cdp) => {
    await run(cdp);
    recorded = await look(cdp);
  });
  assert.ok(without.log.includes("keydown listener") && without.log.includes("observer"), JSON.stringify(without.log));
  assert.deepEqual(recorded, without);
  assert.ok(of(found, "change").some((entry) => entry.attribute === "aria-pressed"), "and it was recording");
  assert.ok(of(found, "key").length >= 2);
});

test.skipIf(Boolean(SKIP))("a navigation and a reload in the middle: entries from both documents, on one clock", async () => {
  const found = await record("keys.html", async (cdp) => {
    await press(cdp, "b");
    await open(cdp, "focus.html");
    await press(cdp, "Tab", "Tab");
    await cdp.send("Page.reload");
    await sleep(SETTLE_MS * 2);
    await press(cdp, "Tab", "Tab");
  });
  const moves = of(found, "focus").filter((entry) => entry.type === "focusin" && entry.node?.tag === "button");
  assert.deepEqual(moves.map((entry) => entry.node?.id), ["first", "first"]);
  assert.ok(of(found, "key").some((entry) => entry.key === "b"));
  const times = found.entries.map((entry) => entry.atEpochMs);
  assert.deepEqual(times, [...times].sort((a, b) => a - b));
  assert.ok(Math.abs(found.clock.driftMs!) < 50, `drift ${found.clock.driftMs}`);
});

const flood = async (cdp: Cdp) => {
  await cdp.evaluate("flood(200)");
  await sleep(SETTLE_MS);
  await press(cdp, "z");
};
const count = (found: PageTimeline, kind: Kind) => of(found, kind).length + (found.dropped.entries[kind] ?? 0);

test.skipIf(Boolean(SKIP))("the bounds: what each left out is counted by kind, keys first, and so are the elements not watched", async () => {
  const whole = await record("flood.html", flood);
  const some = await record("flood.html", flood, { limits: { entries: 20, bytes: 1024 * 1024 } });
  assert.equal(some.entries.length, 20);
  assert.equal(of(some, "key").length, 2);
  assert.equal(of(whole, "change").filter((entry) => entry.attribute === "title").length, 200);
  assert.equal(count(some, "change"), count(whole, "change"));
  assert.equal(count(some, "timer"), count(whole, "timer"));
  assert.ok(some.dropped.entries.change! > 100);
  assert.ok(Number(whole.dropped.elementsNotWatched) >= 100, String(whole.dropped.elementsNotWatched));
});

const walkWithKeys: Parameters<typeof record>[1] = async (cdp, recorder) => {
  await cdp.evaluate("flood(200)");
  await sleep(SETTLE_MS);
  for (let i = 0; i < 12; i += 1) await press(cdp, "z");
  recorder.phase("walkStarts");
  await sleep(SETTLE_MS);
  await press(cdp, "y");
  recorder.phase("walkEnded");
  await sleep(SETTLE_MS);
  await press(cdp, "x");
};

test.skipIf(Boolean(SKIP))("a window keeps a key that a small bound loses from the whole record (A11-1245)", async () => {
  const limits = { entries: 20, bytes: 1024 * 1024 };
  const last = (found: PageTimeline) => of(found, "key").filter((entry) => entry.key === "y").length;
  const whole = await record("flood.html", walkWithKeys, { limits });
  assert.equal(last(whole), 0);
  const windowed = await record("flood.html", walkWithKeys, { limits, window: { from: "walkStarts", to: "walkEnded" } });
  assert.equal(last(windowed), 2);
  assert.deepEqual([...new Set(of(windowed, "key").map((entry) => entry.key))], ["y"]);
  assert.ok(Number(windowed.window?.openedAtEpochMs) < Number(windowed.window?.closedAtEpochMs));
});

test.skipIf(Boolean(SKIP))("the byte bound: the record fits it, and what it left out is counted by kind", async () => {
  const small = await record("flood.html", flood, { limits: { entries: 20_000, bytes: 4_000 } });
  assert.ok(JSON.stringify(small.entries).length <= 4_000);
  assert.equal(of(small, "key").length, 2);
  assert.ok(of(small, "change").length + small.dropped.bytes.change! >= 200);
});

test.skipIf(Boolean(SKIP))("no page text and no address reaches a log", async () => {
  const said: string[] = [];
  const methods = ["log", "info", "warn", "error", "debug"] as const;
  const kept = methods.map((method) => console[method]);
  methods.forEach((method) => { console[method] = (...args: unknown[]) => { said.push(args.join(" ")); }; });
  let found: PageTimeline;
  try {
    found = await record("changes.html", (cdp) => cdp.evaluate("work()"));
  } finally {
    methods.forEach((method, index) => { console[method] = kept[index]!; });
  }
  const line = pageTimelineLogLine([{ event: "pageTimeline", ...found }])!;
  assert.match(line, /^pageTimeline: \d+ entries, 0 dropped, \d+ ms$/);
  assert.ok(!said.join("\n").includes("MARKER-TEXT") && !said.join("\n").includes("127.0.0.1"), said.join("\n"));
});

test.skipIf(Boolean(SKIP))("a page with an inline handler hears nothing of the listing, and focus is followed inside a shadow root", async () => {
  let heard: unknown;
  const record_ = await record("inline.html", async (cdp) => {
    for (let pressed = 0; pressed < 3; pressed += 1) await press(cdp, "Tab", "Tab");
    await press(cdp, "x");
    heard = await cdp.evaluate("JSON.stringify(heard)");
  });
  assert.equal(heard, "[]", "listing compiled the page's inline handler");
  assert.deepEqual(of(record_, "focus").filter((entry) => entry.type === "focusin").map((entry) => entry.node?.id), ["broken", "in1", "in2"]);
});

test.skipIf(Boolean(SKIP))("a focus move and a click a script made are listed with its place, the listeners they ran are not", async () => {
  const found = await record("scripted.html", async (cdp) => {
    await cdp.evaluate("document.getElementById('first').focus()");
    await press(cdp, "x");
  });
  const moved = of(found, "focus").find((entry) => entry.type === "focusin" && entry.node?.id === "other");
  const clicked = of(found, "pointer").find((entry) => entry.type === "click");
  for (const [entry, line] of [[moved, "other.focus()"], [clicked, "other.click()"]] as const) {
    assert.deepEqual([entry?.by, entry?.place?.function, entry?.place?.line], ["page", "moveAndClick", lineOf("scripted.html", line)], line);
    assert.equal(entry?.node?.id, "other");
  }
  assert.deepEqual(of(found, "listener").map((entry) => entry.place?.function), ["moveAndClick"]);
});
