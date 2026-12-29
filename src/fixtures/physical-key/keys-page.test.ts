// What `keys.html` writes down of a key, run in a real Chromium through `serve.ts` (A11-1130).
import { afterAll, beforeAll, describe, expect, test } from "@rstest/core";
import type { ChildProcess } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, type Browser } from "playwright";

import { chromiumPath, SKIP } from "../../js-dialog-chromium-harness.ts";
import { startServer } from "./serve-harness.ts";

type Line = { load: string; n: number } & Record<string, unknown>;

const facts = (key: string, code: string, held: Partial<Record<"ctrlKey" | "shiftKey" | "altKey" | "metaKey" | "repeat", true>> = {}, location = 0) =>
  ({ key, code, location, repeat: false, ctrlKey: false, shiftKey: false, altKey: false, metaKey: false, ...held });

describe.skipIf(Boolean(SKIP))("keys.html in Chromium", () => {
  const lists = mkdtempSync(join(tmpdir(), "physical-key-page-"));
  let server: ChildProcess;
  let browser: Browser;
  let address: string;

  beforeAll(async () => {
    const started = await startServer(lists);
    server = started.server;
    address = `http://127.0.0.1:${started.port}/physical-key/keys.html`;
    browser = await chromium.launch({ executablePath: (await chromiumPath())! });
  });

  afterAll(async () => {
    await browser?.close();
    server?.kill();
    rmSync(lists, { recursive: true, force: true });
  });

  /** The lines of a run's list, in the page's own order: beacons may arrive in another. */
  async function written(run: string, count: number): Promise<Line[]> {
    const read = (): Line[] => {
      try {
        return readFileSync(join(lists, `${run}.jsonl`), "utf8").trim().split("\n").map((line) => JSON.parse(line) as Line);
      } catch (error) {
        void error; // not written yet
        return [];
      }
    };
    await expect.poll(() => read().length).toBe(count);
    return read().sort((a, b) => a.n - b.n);
  }

  test("each keydown is one line of the run's list, with its eight facts, numbered within its load", async () => {
    const page = await browser.newPage();
    await page.goto(`${address}?run=own`);
    for (const key of ["Tab", "Shift+Tab", "Control+Home", "Alt+a", "Meta+b"]) await page.keyboard.press(key);
    // A key held down: the second `keydown` is a repeat.
    await page.keyboard.down("Enter");
    await page.keyboard.down("Enter");
    await page.keyboard.up("Enter");

    const lines = await written("own", 11);
    expect(lines.map((line) => Object.fromEntries(Object.entries(line).filter(([name]) => name !== "load" && name !== "n")))).toEqual([
      facts("Tab", "Tab"),
      facts("Shift", "ShiftLeft", { shiftKey: true }, 1),
      facts("Tab", "Tab", { shiftKey: true }),
      facts("Control", "ControlLeft", { ctrlKey: true }, 1),
      facts("Home", "Home", { ctrlKey: true }),
      facts("Alt", "AltLeft", { altKey: true }, 1),
      facts("a", "KeyA", { altKey: true }),
      facts("Meta", "MetaLeft", { metaKey: true }, 1),
      facts("b", "KeyB", { metaKey: true }),
      facts("Enter", "Enter"),
      facts("Enter", "Enter", { repeat: true }),
    ]);
    expect(lines.map((line) => line.n)).toEqual([...lines.keys()]);
    expect(new Set(lines.map((line) => line.load)).size).toBe(1);
    await page.close();
  });

  test("a reload adds to the list under another load, and a key the page's controls take is still written", async () => {
    const page = await browser.newPage();
    await page.goto(address);
    await page.getByRole("textbox", { name: "Full name" }).press("x");
    await page.reload();
    await page.getByRole("button", { name: "More details" }).press("Space");

    const lines = await written("unnamed", 2);
    expect(lines.map((line) => line.code).sort()).toEqual(["KeyX", "Space"]);
    expect(lines.map((line) => line.n)).toEqual([0, 0]);
    expect(new Set(lines.map((line) => line.load)).size).toBe(2);
    await page.close();
  });
});
