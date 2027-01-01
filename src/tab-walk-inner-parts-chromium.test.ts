/**
 * The Tab walk over controls with parts of their own, against a real Chromium and no reader (A11-1257): real Tab presses, the
 * worker's own focus read and `nextWalkStep`, with a different phrase for each stop. SKIPS, WITH ITS REASON, where no Chromium can start.
 */
import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { rs } from "@rstest/core";

const world = rs.hoisted(() => {
  // browser-session reads its port when it is first imported, so the env is set before any import runs.
  const port = 10_000 + ((process.pid + 17_389) % 20_000);
  process.env.A11Y_CDP_PORT = String(port);
  return { port };
});

import {
  endCaptureUrls, focusedElementIdentity, readLeftPageEvidence, readTabStopsBefore, refocusStop, setExpectedPageUrl,
} from "./browser-session.ts";
import { connect, fixturePage, launch, SKIP, until, type Cdp } from "./js-dialog-chromium-harness.ts";
import { newWalkState, nextWalkStep, type WalkState, type WalkStop } from "./tab-walk.ts";

const OPTIONS = { skip: SKIP, timeout: 90_000 };
const PRESS_LIMIT = 80;

// One browser for the file: a second one on the same port can find the port still held by the one just ended.
let site: Awaited<ReturnType<typeof fixturePage>>;
let browser: Awaited<ReturnType<typeof launch>>;
let page: Cdp;
let loads = 0;

before(async () => {
  if (SKIP) return;
  site = await fixturePage("tab-walk", "inner-parts.html");
  browser = await launch(site.url, world.port);
  page = await connect(world.port);
});
after(async () => {
  endCaptureUrls();
  page?.close();
  await browser?.stop();
  await site?.close();
});

/** Loads the fixture anew, with `only` the one case or all of them, and waits for its media. */
async function onPage(only: string, use: (cdp: Cdp) => Promise<void>) {
  const url = `${site.url}?only=${only}&load=${++loads}`;
  setExpectedPageUrl(url);
  await page.send("Page.navigate", { url });
  await until("the page and its media", 30_000, async () => (await page.evaluate(
    `location.href === ${JSON.stringify(url)} && document.readyState === "complete"
      && [...document.querySelectorAll("video, audio")].every((one) => one.readyState > 0)`)) === true);
  await use(page);
}

async function pressTab(cdp: Cdp) {
  for (const type of ["keyDown", "keyUp"]) await cdp.send("Input.dispatchKeyEvent", { type, key: "Tab", code: "Tab", windowsVirtualKeyCode: 9 });
}

/** The id of the element the page's own scripts see the focus on. */
const focusedId = (cdp: Cdp) => cdp.evaluate("document.activeElement.id");

/** Tabs from where the focus is until the walk ends: how it ended, what was recorded, and the id the page saw at each stop. */
async function walk(cdp: Cdp) {
  const state: WalkState = newWalkState();
  const ids: string[] = [];
  let end: WalkStop | null = null;
  for (let press = 0; press < PRESS_LIMIT && !end; press += 1) {
    await pressTab(cdp);
    const read = await focusedElementIdentity();
    const step = nextWalkStep(state, { phrase: `stop ${press}`, ...read });
    if (step.record) ids.push(await focusedId(cdp));
    end = step.end;
  }
  return { end, ids, identities: state.identities };
}

/** Tabs until the focus is on a part of `id` for the `nth` time, and gives that stop's identity. */
async function tabToPart(cdp: Cdp, id: string, nth: number) {
  for (let press = 0, seen = 0; press < PRESS_LIMIT; press += 1) {
    await pressTab(cdp);
    const { identity } = await focusedElementIdentity();
    if (identity?.includes(">") && await focusedId(cdp) === id && ++seen === nth) return identity;
  }
  throw new Error(`Tab never reached part ${nth} of #${id}`);
}

/** Every stop inside each of `controls` has its own identity, and the walk goes past them to the last link. */
async function assertWalksPast(cdp: Cdp, controls: string[]) {
  const { end, ids, identities } = await walk(cdp);
  assert.notEqual(end, "stalled", `stopped at ${ids.join(", ")}`);
  assert.ok(ids.includes("after"), `the last link is among the stops: ${ids.join(", ")}`);
  for (const control of controls) {
    const inside = identities.filter((_identity, at) => ids[at] === control);
    assert.ok(inside.length > 1, `#${control} takes more than one Tab, took ${inside.length}`);
    assert.equal(new Set(inside).size, inside.length, `each stop inside #${control} has its own identity: ${inside.join(" ")}`);
  }
}

const CASES: Record<string, string[]> = {
  video: ["first-video", "second-video"], audio: ["audio"], date: ["date"], time: ["time"], datetime: ["datetime"], closed: ["closed"],
};

for (const [kind, controls] of Object.entries(CASES)) {
  test(`the walk goes past the parts of: ${kind}`, OPTIONS, async () => {
    await onPage(kind, (cdp) => assertWalksPast(cdp, controls));
  });
}

test("the walk reaches the last link of the page that holds every such control", OPTIONS, async () => {
  await onPage("", (cdp) => assertWalksPast(cdp, Object.values(CASES).flat()));
});

test("a date field whose page script refuses Tab still ends the walk stalled", OPTIONS, async () => {
  await onPage("date", async (cdp) => {
    await cdp.evaluate("document.getElementById('date').addEventListener('keydown', (e) => { if (e.key === 'Tab') e.preventDefault(); })");
    const { end, ids } = await walk(cdp);
    assert.equal(end, "stalled");
    assert.equal(ids.at(-1), "date");
    assert.ok(!ids.includes("after"));
  });
});

test("a page that begins with a date field and goes round ends cycled at its first part", OPTIONS, async () => {
  await onPage("date", async (cdp) => {
    await cdp.evaluate("document.getElementById('before').remove()");
    // A key handler makes the page go round by itself: Chromium's own wrap passes through the browser's controls.
    await cdp.evaluate(`document.getElementById('after').addEventListener('keydown', (e) => {
      if (e.key === 'Tab') { e.preventDefault(); document.getElementById('date').focus(); } })`);
    const { end, ids, identities } = await walk(cdp);
    assert.equal(end, "cycled", `ids ${ids.join(", ")}`);
    assert.match(identities[0] ?? "", /^\|\d+>\d+$/, "the first stop is a part");
    assert.equal(ids.filter((id) => id === "after").length, 1);
  });
});

test("the tab stops before and after a part are those of the control that holds it", OPTIONS, async () => {
  await onPage("date", async (cdp) => {
    const part = await tabToPart(cdp, "date", 2);
    const host = part.slice(0, part.indexOf(">"));
    assert.equal(await readTabStopsBefore(part), 1, "the link before");
    assert.equal(await readTabStopsBefore(host), 1);
    assert.equal((await readLeftPageEvidence(part)).tabbableAfter, 2, "the two links after");
    assert.equal((await readLeftPageEvidence(host)).tabbableAfter, 2);
  });
});

for (const [kind, id] of [["date", "date"], ["video", "first-video"], ["closed", "closed"]] as const) {
  test(`putting the focus back on a part goes on from that part: ${kind}`, OPTIONS, async () => {
    await onPage(kind, async (cdp) => {
      const part = await tabToPart(cdp, id, 2);
      await cdp.evaluate("document.getElementById('after').focus()");
      assert.equal(await refocusStop(part), true);
      assert.equal((await focusedElementIdentity()).identity, part);
    });
  });
}
