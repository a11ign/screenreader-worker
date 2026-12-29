// The rules `index.html` copies from the four pages, run in a real Chromium through `serve.ts`, with and without the
// bare Control that guidepup presses before each action (A11-1135).
import { afterAll, beforeAll, describe, expect, test } from "@rstest/core";
import type { ChildProcess } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, type Browser, type Page } from "playwright";

import { chromiumPath, SKIP } from "../../js-dialog-chromium-harness.ts";
import { startServer } from "../physical-key/serve-harness.ts";

type Line = { load: string; n: number; type: string } & Record<string, unknown>;

let lists: string;
let server: ChildProcess;
let browser: Browser;
let address: string;

beforeAll(async () => {
  if (SKIP) return;
  lists = mkdtempSync(join(tmpdir(), "reader-keys-page-"));
  const started = await startServer(lists);
  server = started.server;
  address = `http://127.0.0.1:${started.port}/reader-keys/index.html`;
  // Both videos must play before an Escape can be seen to pause them; this browser refuses the unmuted one otherwise.
  browser = await chromium.launch({ executablePath: (await chromiumPath())!, args: ["--autoplay-policy=no-user-gesture-required"] });
});

afterAll(async () => {
  await browser?.close();
  server?.kill();
  if (lists) rmSync(lists, { recursive: true, force: true });
});

async function open(run: string): Promise<Page> {
  const page = await browser.newPage({ viewport: { width: 1200, height: 800 } });
  await page.goto(`${address}?run=${run}`);
  return page;
}

function written(run: string): Line[] {
  try {
    return readFileSync(join(lists, `${run}.jsonl`), "utf8").trim().split("\n")
      .map((line) => JSON.parse(line) as Line).sort((a, b) => a.n - b.n);
  } catch (error) {
    void error; // not written yet
    return [];
  }
}

const focused = (page: Page) => page.evaluate(() => document.activeElement!.id);
/** A key as each reader sends it: guidepup presses Control alone before it. */
const press = async (page: Page, key: string, control: boolean) => {
  if (control) await page.keyboard.press("Control");
  await page.keyboard.press(key);
};

describe.skipIf(Boolean(SKIP))("reader-keys/index.html: the one-key trap", () => {
  for (const control of [false, true]) {
    const how = control ? "after a bare Control" : "alone";

    test(`Tab ${how}: the one-key trap moves the focus to the box only where Tab is the first key`, async () => {
      const page = await open(`trap-${control}`);
      await page.focus("#arm");
      await press(page, "Tab", control);
      expect(await focused(page)).toBe(control ? "close" : "box");
      await expect.poll(() => written(`trap-${control}`).filter((line) => line.type === "trap-used")
        .map(({ key, moved }) => [key, moved])).toEqual([control ? ["Control", false] : ["Tab", true]]);
      await page.close();
    });
  }
});

describe.skipIf(Boolean(SKIP))("reader-keys/index.html: the toggle", () => {
  for (const control of [false, true]) {
    const how = control ? "after a bare Control" : "alone";

    test(`Tab to the slider's toggle, then a key NVDA keeps: ${how} the toggle reads ${control ? "Play" : "Pause"}`, async () => {
      const page = await open(`toggle-${control}`);
      await page.focus("#previous");
      // Tab's keyup lands on Next, which holds the slider; the Tab after it lands on the toggle and starts it again.
      await page.keyboard.press("Tab");
      await page.keyboard.press("Tab");
      // NVDA+Tab never reaches the page; only the Control before it does.
      if (control) await page.keyboard.press("Control");
      expect(await focused(page)).toBe("toggle");
      expect(await page.textContent("#toggle")).toBe(control ? "Play" : "Pause");
      const presses = ["next keyup", "toggle keyup", ...(control ? ["toggle keyup"] : [])];
      await expect.poll(() => written(`toggle-${control}`).filter((line) => line.type === "slider").map((line) => line.cause))
        .toEqual(presses);
      await page.close();
    });
  }
});

describe.skipIf(Boolean(SKIP))("reader-keys/index.html: the counter", () => {
  test("the counter is 0 out of view and counts to 10 each time it comes back", async () => {
    const page = await open("counter");
    const done = () => written("counter").filter((line) => line.type === "counter-done").length;
    for (const visit of [1, 2]) {
      await page.locator("#count").scrollIntoViewIfNeeded();
      // The figure says 10 before its 600 ms are over, so the end is waited for by its own line.
      await expect.poll(done, { timeout: 5_000 }).toBe(visit);
      expect(await page.textContent("#figure")).toBe("10");
      await page.evaluate(() => scrollTo(0, 0));
      await expect.poll(() => page.textContent("#figure")).toBe("0");
    }
    await page.close();
  });
});

describe.skipIf(Boolean(SKIP))("reader-keys/index.html: the media", () => {
  for (const control of [false, true]) {
    const how = control ? "after a bare Control" : "alone";

    test(`Escape ${how} pauses both media, and the clock stays`, async () => {
      const page = await open(`escape-${control}`);
      await expect.poll(() => page.evaluate(() => (document.querySelector("#muted") as HTMLMediaElement).currentTime),
        { timeout: 10_000 }).toBeGreaterThan(1);
      const paused = () => page.evaluate(() => [...document.querySelectorAll("video")].map((one) => one.paused));
      await expect.poll(paused).toEqual([false, false]);
      await expect.poll(() => page.textContent("#clock"), { timeout: 10_000 }).toMatch(/^Clock [1-9]/);
      await press(page, "Escape", control);
      const held = () => page.evaluate(() => ({ clock: document.querySelector("#clock")!.textContent,
        videos: [...document.querySelectorAll("video")].map((one) => one.currentTime) }));
      const at = await held();
      expect(await paused()).toEqual([true, true]);
      expect(at.clock).toMatch(/^Clock [1-9]/);
      await page.waitForTimeout(1100);
      expect(await held()).toEqual(at);
      await page.close();
    });
  }
});

describe.skipIf(Boolean(SKIP))("reader-keys/index.html: the rest", () => {
  test("a pointer over the slider holds it until it leaves, and a press of the toggle ends that", async () => {
    const page = await open("hover");
    await page.hover("#slider");
    expect(await page.textContent("#toggle")).toBe("Play");
    await page.mouse.move(0, 0);
    expect(await page.textContent("#toggle")).toBe("Pause");
    // The pointer's way to the toggle holds the slider, the first click starts it, and the second stops it for good.
    await page.click("#toggle");
    await page.click("#toggle");
    await page.mouse.move(0, 0);
    expect(await page.textContent("#toggle")).toBe("Play");
    await page.close();
  });

  test("each button that moves the focus does so once, and no sooner than its own time", async () => {
    const page = await open("moves");
    const now = () => page.evaluate(() => performance.now());
    const moves = () => written("moves").filter((line) => line.type === "self-move");
    for (const [i, after] of [50, 200, 600].entries()) {
      const focusedAt = await now();
      await page.focus(`[data-after="${after}"]`);
      await expect.poll(() => focused(page)).toBe(`after-${after}`);
      await expect.poll(() => moves().length).toBe(i + 1);
      expect((moves()[i]!.t as number) - focusedAt).toBeGreaterThanOrEqual(after - 5);
    }
    await page.focus('[data-after="50"]');
    await page.waitForTimeout(300);
    expect(await page.evaluate(() => document.activeElement!.getAttribute("data-after"))).toBe("50");
    expect(moves().map((line) => line.after)).toEqual([50, 200, 600]);
    await page.close();
  });

  test("the log holds the window's state, the frames and timers of each second, each key and each focus", async () => {
    const page = await open("own");
    await page.focus("#arm");
    await page.keyboard.press("Tab");
    await expect.poll(() => written("own").some((line) => line.type === "second" && (line.frames as number) > 0)).toBe(true);
    const lines = written("own");
    const of = (type: string) => lines.filter((line) => line.type === type);
    expect(of("start")[0]).toMatchObject({ visibility: "visible", hasFocus: true, width: 1200, height: 800 });
    expect(of("second")[0]).toMatchObject({ visibility: "visible", activation: { hasBeenActive: true } });
    expect(of("second")[0]!.timers as number).toBeGreaterThan(5);
    expect(Object.keys(of("second")[0]!.clocks as object)).toEqual(["muted", "sounding"]);
    expect(of("keydown").map(({ key, isTrusted }) => [key, isTrusted])).toEqual([["Tab", true]]);
    expect(of("keyup").map(({ key }) => key)).toEqual(["Tab"]);
    expect(of("focusin").map(({ target }) => target)).toEqual(["arm", "box"]);
    await page.close();
  });
});
