// The live-text log and our reader's answers on a page that never rests, against a real Chromium (A11-1122). NVDA is made
// up: it says the page's own words before every answer, as ours did on the pages this was found on. No speech claim.
//
// SKIPS, WITH ITS REASON, where no Chromium is installed or it cannot start.
import { rs, afterAll, beforeAll, test } from "@rstest/core";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { installDocumentWatches, readLiveTexts, readLiveTextSnapshot } from "./browser-session.ts";
import { connect, fixturePage, launch, SKIP, until, type Cdp } from "./js-dialog-chromium-harness.ts";
import { FakeAddon, gesture, nvdaEvent, scriptDone, settled, speech, type Reply } from "./own-nvda/fake-addon.ts";
import { ownNvdaSession } from "./own-nvda/session.ts";

const world = rs.hoisted(() => {
  // browser-session reads its port when it is first imported, so the env is set before any import runs.
  const port = 10_000 + ((process.pid + 11_113) % 20_000);
  process.env.A11Y_CDP_PORT = String(port);
  return { port };
});

const WORDS = "powers economie";
let browser: Awaited<ReturnType<typeof launch>>;
let site: Awaited<ReturnType<typeof fixturePage>>;
let page: Cdp;

beforeAll(async () => {
  if (SKIP) return;
  site = await fixturePage("live-text", "endless.html");
  browser = await launch(site.url, world.port);
  page = await connect(world.port);
});
afterAll(async () => {
  page?.close();
  await browser?.stop();
  await site?.close();
});

async function load(): Promise<void> {
  await page.send("Page.navigate", { url: site.url });
  await until("the page", 10_000, async () => (await page.evaluate("document.readyState === 'complete' && !window.__a11ignLiveText")) === true);
}

/** One change a task, so the observer hears each. */
const changes = (id: string, texts: string) => page.send("Runtime.evaluate", { awaitPromise: true, expression:
  `(async () => { for (const text of ${texts}) { document.getElementById("${id}").textContent = text; await null; } })()` });

/** A region nobody else writes to, so what is asserted of it is this test's own. */
const addRegion = (inner: string) => page.evaluate(`document.body.insertAdjacentHTML("beforeend", '<div role="log" id="own">${inner}</div>')`);

test.skipIf(Boolean(SKIP))("each document gets a log of its own", { timeout: 60_000 }, async () => {
  for (const document of ["first", "second"]) {
    await load();
    await installDocumentWatches();
    await addRegion("");
    await changes("own", `["said in the ${document} document"]`);
    assert.ok((await readLiveTexts()).includes(`said in the ${document} document`), document);
  }
  assert.ok(!(await readLiveTexts()).includes("said in the first document"));
});

test.skipIf(Boolean(SKIP))("a full log drops its oldest text, counts what it dropped, and says how long ago each region changed", { timeout: 60_000 }, async () => {
  await load();
  await installDocumentWatches();
  await addRegion("");
  await changes("own", "Array.from({ length: 600 }, (_, i) => 'line ' + i)");
  const log = (await readLiveTextSnapshot())!;
  assert.ok(log.texts.includes("line 599") && !log.texts.includes("line 0"), "the latest is kept and the oldest is not");
  assert.ok(log.dropped > 0 && log.changes >= 600, `${log.dropped} dropped, ${log.changes} changes`);
  const own = log.regions.find((region) => region.texts.includes("line 599"))!;
  assert.ok(own.agesMs.length > 1 && own.agesMs.every((age, i) => age >= 0 && (i === 0 || age <= own.agesMs[i - 1]! + 1)), "oldest first");
});

test.skipIf(Boolean(SKIP))("the changed element's own words are in the log beside its region's", { timeout: 60_000 }, async () => {
  await load();
  await installDocumentWatches();
  await addRegion("<p>Basket</p><p id=\"count\">0</p>");
  await changes("count", `["2 items"]`);
  const texts = await readLiveTexts();
  assert.ok(texts.includes("2 items") && texts.includes("Basket2 items"), JSON.stringify(texts));
});

test.skipIf(Boolean(SKIP))("where no page text stands as an element of its own, the log holds what the one before it held", { timeout: 60_000 }, async () => {
  const before = readFileSync(new URL("./fixtures/live-text/log-before-a11-1122.txt", import.meta.url), "utf8");
  const run = async (install: () => Promise<unknown>) => {
    await load();
    await install();
    await addRegion("");
    await changes("own", `["3 results", "4 results"]`);
    return (await readLiveTexts()).sort();
  };
  assert.deepEqual(await run(installDocumentWatches), await run(() => page.evaluate(before)));
});

const FOCUSED = `(() => { const e = document.activeElement; const name = e.labels?.[0]?.textContent.trim() ?? e.textContent.trim();
  return name + ", " + (e.tagName === "INPUT" ? "edit" : e.getAttribute("aria-expanded") === "true" ? "button, expanded" : "button, collapsed"); })()`;

const CODES: Record<string, [string, number, string?]> = { tab: ["Tab", 9], enter: ["Enter", 13, "\r"] };

async function send(key: string): Promise<void> {
  const [name, code, text] = CODES[key.toLowerCase()] ?? [key, key.toUpperCase().charCodeAt(0), key];
  await page.send("Input.dispatchKeyEvent", { type: "keyDown", key: name, windowsVirtualKeyCode: code, ...(text ? { text } : {}) });
  await page.send("Input.dispatchKeyEvent", { type: "keyUp", key: name, windowsVirtualKeyCode: code });
}

const fromPage = (): Reply => ({ ...speech([WORDS], "unknown", false), trigger: { kind: "event", name: "liveRegionChange" } });

/** NVDA over the real page: the page's words come first, then the key's own answer. */
function madeUpNvda(): FakeAddon {
  const addon = new FakeAddon();
  addon.reply = (key) => {
    // NVDA says `cancel` for the Control that stops speech; the page talks on just after it.
    if (key === "control") return [gesture, { type: "cancel" }, scriptDone, { ...fromPage(), afterMs: 5 }];
    void (async () => {
      await new Promise((resolve) => setImmediate(resolve)); // as a socket would: never before the key's write returns
      for (const event of [gesture, fromPage()]) addon.send(event);
      await send(key);
      const answer = key.length === 1 ? speech([key], "unknown", false) : speech([await page.evaluate(FOCUSED) as string]);
      // As NVDA does: in an edit field it is in focus mode, and a typed character's answer comes from the page's events.
      const mode = await page.evaluate("document.activeElement.tagName === 'INPUT' ? 'focus' : 'browse'");
      for (const event of [answer, { ...scriptDone, mode }, nvdaEvent("gainFocus"), nvdaEvent("typedCharacter"), settled]) addon.send(event);
    })();
    return [];
  };
  return addon;
}

/**
 * A key a live region can answer loses live text only where the region changed twice since the last key that could
 * change the page. The worker's own reads between two such keys take longer than that; the page is waited for here.
 */
async function regionChangedTwice(): Promise<void> {
  const from = (await readLiveTextSnapshot())!.changes;
  await until("two more changes", 5_000, async () => (await readLiveTextSnapshot())!.changes >= from + 2);
}

test.skipIf(Boolean(SKIP))("our reader types into the field and operates all four controls, and nothing it records is the page's", { timeout: 90_000 }, async () => {
  await load();
  await installDocumentWatches();
  const addon = madeUpNvda();
  const session = ownNvdaSession({ installDir: "/nvda", stateDir: "/nvda-state", expectedVersion: "2026.3.2" },
    { start: addon.start, bounds: { gestureMs: 2_000, scriptMs: 2_000, tabMs: 2_000, activationMs: 2_000, fieldMs: 2_000, pageMs: 2_000 } });
  await session.start();
  session.beginCapture({ liveText: readLiveTextSnapshot });
  try {
    await session.press("Tab");
    await regionChangedTwice();
    await session.type("abc");
    for (let control = 0; control < 4; control += 1) {
      await session.press("Tab");
      await regionChangedTwice();
      await session.act();
    }
    const spoken = await session.spokenPhraseLog();
    assert.equal(await page.evaluate("document.getElementById('search').value"), "abc");
    assert.equal(await page.evaluate("document.querySelectorAll('[aria-expanded=true]').length"), 4);
    assert.ok(spoken.length >= 12 && spoken.every((phrase) => phrase !== WORDS), JSON.stringify(spoken));
    assert.deepEqual(spoken.slice(0, 4), ["Search, edit", "a", "b", "c"]);
    assert.ok(session.record().steps.every((step) => !step.preparation?.gaveUp), "no Enter waited out the page");
  } finally {
    await session.stop();
  }
});
