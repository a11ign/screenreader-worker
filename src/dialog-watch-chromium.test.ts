// A11-743: THE WATCH AGAINST A REAL CHROMIUM. A fixture page opens an aria-modal dialog 2 s after load and holds Tab inside it; the real
// watch expressions and the real `runTabWalk` run over it. The seams press Tab and read the focused element's name through CDP, which is the
// stand-in for NVDA on Linux: this test makes no speech claim, it asserts the page's DOM events and the walk's stops.
//
// SKIPS, WITH ITS REASON, where no Chromium is installed or it cannot start, as the A11-737 tests do.
import { test } from "@rstest/core";
import assert from "node:assert/strict";

import { isDialogEvent } from "./capture-events.ts";
import { finishDialogWatch } from "./capture-core.ts";
import { COLLECT_DIALOG_WATCH_EXPRESSION, INSTALL_DIALOG_WATCH_EXPRESSION, SINCE_SCROLL_EXPRESSION, dialogEventsFromWatch } from "./dialog-watch.ts";
import { cdpSeams, connect, fixturePage, launch, SKIP, until } from "./js-dialog-chromium-harness.ts";
import { runTabWalk } from "./tab-walk.ts";

/** Opens `url`, waits for load, and returns the connection and the instant the capture "started" (just before the navigation). */
async function open(port: number, url: string) {
  const cdp = await connect(port);
  await cdp.send("Page.enable");
  await cdp.send("Emulation.setFocusEmulationEnabled", { enabled: true });
  const startedAtMs = Date.now();
  await cdp.send("Page.navigate", { url });
  await until("the page to load", 10_000, async () => (await cdp.evaluate("document.readyState")) === "complete");
  return { cdp, startedAtMs };
}

test.skipIf(Boolean(SKIP))("a dialog the page opens 2 s after load is recorded at the step it was seen, and the walk's stops are inside it", { timeout: 60_000 }, async () => {
  const page = await fixturePage("dialog-mid-walk", "opens-after-2s.html");
  const browser = await launch();
  try {
    const { cdp, startedAtMs } = await open(browser.port, page.url);
    assert.deepEqual(await cdp.evaluate(INSTALL_DIALOG_WATCH_EXPRESSION), { installed: true });
    const hold = () => until("the dialog to be in the DOM", 5_000, async () => (await cdp.evaluate("!!document.querySelector('[role=dialog]')")) === true);
    const walk = await runTabWalk(cdpSeams(cdp, hold), Date.now() + 60_000, 8);
    await cdp.evaluate("document.getElementById('close').click()");
    await until("the dialog to be gone", 5_000, async () => (await cdp.evaluate("!document.querySelector('[role=dialog]')")) === true);
    const { entries } = await cdp.evaluate(COLLECT_DIALOG_WATCH_EXPRESSION);
    const { events } = dialogEventsFromWatch(entries, walk, startedAtMs);

    const opened = events!.filter((e) => e.event === "dialogOpened");
    assert.equal(opened.length, 1);
    assert.deepEqual({ ...opened[0], atMs: undefined }, {
      event: "dialogOpened", step: 3, atMs: undefined, role: "dialog", name: "Join our list", modal: true, focusMovedIn: true, trigger: "timer",
    });
    assert.ok(opened[0].atMs >= 2000, `opened at ${opened[0].atMs} ms`);

    assert.deepEqual(walk.stops.slice(0, 3), ["Link one", "Link two", "Link three"]);
    const inside = walk.stops.slice(3);
    assert.ok(inside.length >= 3, `the walk kept going inside the dialog: ${inside.join(" | ")}`);
    assert.ok(inside.every((stop) => ["Email address", "Sign up", "Close"].includes(stop)), `a stop outside the dialog: ${inside.join(" | ")}`);

    const closed = events!.filter((e) => e.event === "dialogClosed");
    assert.equal(closed.length, 1);
    assert.equal(events!.indexOf(closed[0]) > events!.indexOf(opened[0]), true);
    assert.equal(closed[0].name, "Join our list");
    assert.equal(closed[0].modal, true);
    assert.equal(closed[0].focusMovedIn, true);
    assert.ok(closed[0].atMs > opened[0].atMs);
    assert.ok(events!.every(isDialogEvent));
    cdp.close();
  } finally {
    await browser.stop();
    await page.close();
  }
});

test.skipIf(Boolean(SKIP))("a page with no dialog records no events, and a role=dialog that stays hidden records nothing until it is shown", { timeout: 60_000 }, async () => {
  const page = await fixturePage("dialog-mid-walk", "no-dialog.html");
  const browser = await launch();
  try {
    const { cdp, startedAtMs } = await open(browser.port, page.url);
    await cdp.evaluate(INSTALL_DIALOG_WATCH_EXPRESSION);
    await new Promise((resolve) => setTimeout(resolve, 300));
    await cdp.evaluate("document.getElementById('late').removeAttribute('hidden')");
    await until("the shown dialog", 3_000, async () => (await cdp.evaluate("document.getElementById('late').checkVisibility()")) === true);
    await new Promise((resolve) => setTimeout(resolve, 100));
    const { entries } = await cdp.evaluate(COLLECT_DIALOG_WATCH_EXPRESSION);
    assert.deepEqual(entries.map((e: { kind: string; name: string }) => [e.kind, e.name]), [["opened", "Held back"]], "nothing before `hidden` was removed");
    assert.ok(dialogEventsFromWatch(entries, null, startedAtMs).events!.every(isDialogEvent));

    await cdp.evaluate(INSTALL_DIALOG_WATCH_EXPRESSION);
    await cdp.evaluate("document.getElementById('late').setAttribute('hidden', '')");
    await new Promise((resolve) => setTimeout(resolve, 100));
    const second = await cdp.evaluate(COLLECT_DIALOG_WATCH_EXPRESSION);
    assert.deepEqual(second.entries.map((e: { kind: string }) => e.kind), ["opened", "closed"], "a dialog present at install is recorded as load, and closed when hidden");
    assert.equal(second.entries[0].trigger, "load");
    assert.equal((await cdp.evaluate(COLLECT_DIALOG_WATCH_EXPRESSION)).entries, null, "a second read finds nothing installed: null, never []");
    cdp.close();
  } finally {
    await browser.stop();
    await page.close();
  }
});

test.skipIf(Boolean(SKIP))("a scroll before a dialog is in the dialogWatch mark, and dialogEvents keeps its shape", { timeout: 60_000 }, async () => {
  const page = await fixturePage("dialog-mid-walk", "no-dialog.html");
  const browser = await launch();
  try {
    const { cdp, startedAtMs } = await open(browser.port, page.url);
    await cdp.evaluate(`document.body.insertAdjacentHTML("beforeend",
      '<form id="box" class="car ousel" style="display:block;overflow:auto;height:50px"><input name="getAttribute"><div style="height:500px">tall</div></form><div style="height:3000px"></div>')`);
    await cdp.evaluate(INSTALL_DIALOG_WATCH_EXPRESSION);
    const sinceScroll = async () => (await cdp.send("Runtime.evaluate", { expression: SINCE_SCROLL_EXPRESSION, returnByValue: true, awaitPromise: true })).result.value;
    assert.deepEqual(await sinceScroll(), { sinceMs: null });
    const scrolledFrom = Date.now();
    await cdp.evaluate("document.getElementById('box').scrollTop = 40");
    await sinceScroll();
    await cdp.evaluate("window.scrollTo(0, 300)");
    const { sinceMs } = await sinceScroll();
    assert.ok(sinceMs >= 0 && sinceMs <= 250, `the scroll just made is heard: ${sinceMs}`);
    await cdp.evaluate("document.getElementById('late').removeAttribute('hidden')");
    await new Promise((resolve) => setTimeout(resolve, 150));
    const { entries } = await cdp.evaluate(COLLECT_DIALOG_WATCH_EXPRESSION);
    assert.equal(await sinceScroll(), null, "no watch: not `never scrolled`");

    type Opened = { atEpochMs: number; sinceScrollMs: number; sinceKeyMs: number | null; scrolls: { atEpochMs: number; target: string; y: number }[] };
    const marks: { event?: string; opened?: Opened[] }[] = [];
    const diag = { entries: [], mark: (event: string, info: object) => { marks.push({ event, ...info }); } } as never;
    const events = await finishDialogWatch(diag, startedAtMs, async () => ({ entries, targetMatch: "matched" }));
    assert.deepEqual(Object.keys(events![0]!).sort(), ["atMs", "event", "focusMovedIn", "modal", "name", "role", "step", "trigger"]);
    assert.equal(events![0]!.trigger, "scroll");
    const opened = marks[0]!.opened![0]!;
    assert.deepEqual(opened.scrolls.map((s) => [s.target, s.y]), [["form#box.car.ousel", 40], ["document", 300]]);
    assert.ok(opened.scrolls.every((s) => s.atEpochMs >= scrolledFrom - 5 && s.atEpochMs <= opened.atEpochMs));
    assert.ok(opened.sinceScrollMs >= 0 && opened.sinceScrollMs <= 250, `${opened.sinceScrollMs}`);
    assert.equal(opened.sinceKeyMs, null);
    cdp.close();
  } finally {
    await browser.stop();
    await page.close();
  }
});
