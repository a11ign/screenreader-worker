/**
 * The Tab walk over controls with parts of their own, against a real Chromium and no reader (A11-1257): real Tab presses, the
 * worker's own focus read and `nextWalkStep`, with a different phrase for each stop. SKIPS, WITH ITS REASON, where no Chromium can start.
 */
import assert from "node:assert/strict";

import { afterAll, rs, test } from "@rstest/core";

import {
  endCaptureUrls, focusedElementIdentity, readLeftPageEvidence, readTabStopsBefore, refocusStop, setExpectedPageUrl,
} from "./browser-session.ts";
import { type Cdp,connect, fixturePage, launch, SKIP, until } from "./js-dialog-chromium-harness.ts";
import { newWalkState, nextWalkStep, type WalkState, type WalkStop } from "./tab-walk.ts";
import type { UsePage, Walked } from "./tab-walk-inner-parts-chromium.types.ts";

/** browser-session reads its port when it is first imported, so the env is set before any import runs. */
const world = rs.hoisted(() => {
  const port = 10_000 + ((process.pid + 17_389) % 20_000);
  process.env.A11Y_CDP_PORT = String(port);
  return { port };
});

const OPTIONS = { timeout: 90_000 };
const browserTest = test.skipIf(Boolean(SKIP));
const PRESS_LIMIT = 80;

/** One browser for the file: a second one on the same port can find the port still held by the one just ended. */
const SITE = await fixturePage("tab-walk", "inner-parts.html");
const BROWSER = SKIP ? null : await launch(SITE.url, world.port);
const PAGE = BROWSER ? await connect(world.port) : null;

afterAll(async () => {
  endCaptureUrls();
  PAGE?.close();
  await BROWSER?.stop();
  await SITE.close();
});

/** Loads the fixture anew, with `only` the one case or all of them, waits for its media and hands the page to `use`. */
async function onPage(only: string, use: UsePage) {
  assert.ok(PAGE, "no browser was started");
  const url = `${SITE.url}?only=${only}&load=${performance.now()}`;
  setExpectedPageUrl(url);
  await PAGE.send("Page.navigate", { url });
  await until("the page and its media", 30_000, async () => (await PAGE.evaluate(
    `location.href === ${JSON.stringify(url)} && document.readyState === "complete"
      && [...document.querySelectorAll("video, audio")].every((one) => one.readyState > 0)`)) === true);
  await use(PAGE);
}

/** On `cdp`'s page, every stop inside each of `controls` has its own identity, and the walk goes past them to the last link. */
async function assertWalksPast(cdp: Cdp, controls: string[]) {
  const { end, ids, identities } = await walk(cdp);
  assert.notEqual(end, "stalled", `stopped at ${ids.join(", ")}`);
  assert.ok(ids.includes("after"), `the last link is among the stops: ${ids.join(", ")}`);
  for (const control of controls) assertOwnIdentities(control, identities.filter((_identity, at) => ids[at] === control));
}

/** `inside` holds the identities of the stops in `control`: more than one, and no two alike. */
function assertOwnIdentities(control: string, inside: (string | null)[]) {
  assert.ok(inside.length > 1, `#${control} takes more than one Tab, took ${inside.length}`);
  assert.equal(new Set(inside).size, inside.length, `each stop inside #${control} has its own identity: ${inside.join(" ")}`);
}

/** Tabs from where the focus of `cdp`'s page is until the walk ends: how it ended, and each stop's identity and seen id. */
async function walk(cdp: Cdp) {
  const state: WalkState = newWalkState();
  const ids: string[] = [];
  const end = await walkOn(cdp, { state, ids }, PRESS_LIMIT);
  return { end, ids, identities: state.identities };
}

/** One Tab of `cdp`'s page folded into `walked`, then the next, until the walk ends or no `pressesLeft`. */
async function walkOn(cdp: Cdp, walked: Walked, pressesLeft: number): Promise<WalkStop | null> {
  await pressTab(cdp);
  const step = nextWalkStep(walked.state, { phrase: `stop ${pressesLeft}`, ...(await focusedElementIdentity()) });
  if (step.record) walked.ids.push(await focusedId(cdp));
  return pressesLeft === 1 || step.end ? step.end : walkOn(cdp, walked, pressesLeft - 1);
}

/** Tabs `cdp`'s page until the focus is on a part of `id` for the second time, and gives that stop's identity. */
async function tabToSecondPart(cdp: Cdp, id: string): Promise<string> {
  const parts: string[] = [];
  for (let press = 0; press < PRESS_LIMIT && parts.length < 2; press += 1) await tabOntoPart(cdp, id, parts);
  assert.equal(parts.length, 2, `Tab never reached the second part of #${id}`);
  return parts[1];
}

/** One Tab of `cdp`'s page, adding to `parts` the identity of a stop that is a part of `id`. */
async function tabOntoPart(cdp: Cdp, id: string, parts: string[]) {
  await pressTab(cdp);
  const { identity } = await focusedElementIdentity();
  const seen = await focusedId(cdp);
  if (seen === id && identity?.includes(">")) parts.push(identity);
}

/** One Tab, as a key press of `cdp`'s page. */
async function pressTab(cdp: Cdp) {
  for (const type of ["keyDown", "keyUp"]) await cdp.send("Input.dispatchKeyEvent", { type, key: "Tab", code: "Tab", windowsVirtualKeyCode: 9 });
}

/** The id of the element the scripts of `cdp`'s page see the focus on. */
const focusedId = (cdp: Cdp) => cdp.evaluate("document.activeElement.id");

/** Puts a button under `depth` closed shadow roots, one inside the other, before the first link of `cdp`'s page: each read
 * of the part then waits for many replies on one socket, which Node warns of past ten listeners. */
const nestClosedRoots = (cdp: Cdp, depth: number) => cdp.evaluate(`(() => {
  let inside = document.createElement("div");
  document.body.prepend(inside);
  for (let root = 0; root < ${depth}; root += 1) inside = inside.attachShadow({ mode: "closed" }).appendChild(document.createElement("div"));
  inside.innerHTML = "<button>Deep</button>";
})()`);

browserTest("a part many shadow roots down is named, and reading it leaves no listeners behind", OPTIONS, async () => {
  const warnings: string[] = [];
  const heard = (warning: Error) => { warnings.push(warning.name); };
  process.on("warning", heard);
  await onPage("date", async (cdp) => {
    await nestClosedRoots(cdp, 8);
    await pressTab(cdp);
    const { identity } = await focusedElementIdentity();
    assert.match(identity ?? "", /^\|\d+>\d+$/);
  });
  process.off("warning", heard);
  assert.deepEqual(warnings, []);
});

/** The page goes round by its own key handler: Chromium's own wrap passes through the browser's controls. */
const GO_ROUND_BY_ITS_OWN_HANDLER = `document.getElementById('after').addEventListener('keydown', (e) => {
  if (e.key === 'Tab') { e.preventDefault(); document.getElementById('date').focus(); } })`;

const CASES: Record<string, string[]> = {
  video: ["first-video", "second-video"], audio: ["audio"], date: ["date"], time: ["time"], datetime: ["datetime"], closed: ["closed"],
};

for (const [kind, controls] of Object.entries(CASES)) {
  browserTest(`the walk goes past the parts of: ${kind}`, OPTIONS, async () => {
    await onPage(kind, (cdp) => assertWalksPast(cdp, controls));
  });
}

browserTest("the walk reaches the last link of the page that holds every such control", OPTIONS, async () => {
  await onPage("", (cdp) => assertWalksPast(cdp, Object.values(CASES).flat()));
});

browserTest("a date field whose page script refuses Tab still ends the walk stalled", OPTIONS, async () => {
  await onPage("date", async (cdp) => {
    await cdp.evaluate("document.getElementById('date').addEventListener('keydown', (e) => { if (e.key === 'Tab') e.preventDefault(); })");
    const { end, ids } = await walk(cdp);
    assert.equal(end, "stalled");
    assert.equal(ids.at(-1), "date");
    assert.ok(!ids.includes("after"));
  });
});

browserTest("a page that begins with a date field and goes round ends cycled at its first part", OPTIONS, async () => {
  await onPage("date", async (cdp) => {
    await cdp.evaluate("document.getElementById('before').remove()");
    await cdp.evaluate(GO_ROUND_BY_ITS_OWN_HANDLER);
    const { end, ids, identities } = await walk(cdp);
    assert.equal(end, "cycled", `ids ${ids.join(", ")}`);
    assert.match(identities[0] ?? "", /^\|\d+>\d+$/, "the first stop is a part");
    assert.equal(ids.filter((id) => id === "after").length, 1);
  });
});

browserTest("the tab stops before and after a part are those of the control that holds it", OPTIONS, async () => {
  await onPage("date", async (cdp) => {
    const part = await tabToSecondPart(cdp, "date");
    const host = part.slice(0, part.indexOf(">"));
    assert.equal(await readTabStopsBefore(part), 1, "the link before");
    assert.equal(await readTabStopsBefore(host), 1);
    const ofPart = await readLeftPageEvidence(part);
    const ofHost = await readLeftPageEvidence(host);
    assert.equal(ofPart.tabbableAfter, 2, "the two links after");
    assert.equal(ofHost.tabbableAfter, 2);
  });
});

for (const [kind, id] of [["date", "date"], ["video", "first-video"], ["closed", "closed"]] as const) {
  browserTest(`putting the focus back on a part goes on from that part: ${kind}`, OPTIONS, async () => {
    await onPage(kind, async (cdp) => {
      const part = await tabToSecondPart(cdp, id);
      await cdp.evaluate("document.getElementById('after').focus()");
      assert.equal(await refocusStop(part), true);
      const { identity } = await focusedElementIdentity();
      assert.equal(identity, part);
    });
  });
}
