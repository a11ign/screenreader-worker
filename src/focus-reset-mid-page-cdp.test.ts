// THE WALK'S FOCUS RESET FROM A MID-PAGE START, AGAINST A REAL CHROMIUM (A11-746): focus is reached by Tab presses, as an
// earlier probe leaves it, then FOCUS_RESET_EXPRESSION runs and ONE Tab is pressed. It must land on the first control.
// A blur-only control expression pins the Chromium behaviour the anchor step exists for (blur leaves the sequential focus
// navigation starting point where it was, so the next Tab goes to the control AFTER the blurred one).
//
// SKIPS, WITH ITS REASON, where no Chromium is installed or it cannot start, through `js-dialog-chromium-harness.ts`, the shared real-Chromium harness.
import { test } from "@rstest/core";
import assert from "node:assert/strict";

import { FOCUS_RESET_EXPRESSION } from "./browser-session.ts";
import { connect, fixturePage, launch, SKIP, until } from "./js-dialog-chromium-harness.ts";

/** A fresh browser on the five-controls page; `run` gets a CDP evaluate and a Tab press. */
async function onFiveControls<T>(run: (page: { evaluate: (expression: string) => Promise<unknown>; tab: () => Promise<void> }) => Promise<T>): Promise<T> {
  const site = await fixturePage("focus-reset-mid-page", "five-controls.html");
  const browser = await launch(site.url);
  try {
    const cdp = await connect(browser.port);
    try {
      await until("the page has loaded", 10_000, async () => (await cdp.evaluate("document.readyState")) === "complete" && (await cdp.evaluate("location.href")) === site.url);
      const key = (type: string) => cdp.send("Input.dispatchKeyEvent", { type, key: "Tab", code: "Tab", windowsVirtualKeyCode: 9 });
      return await run({ evaluate: cdp.evaluate, tab: async () => { await key("rawKeyDown"); await key("keyUp"); } });
    } finally { cdp.close(); }
  } finally {
    await browser.stop();
    await site.close();
  }
}

const ACTIVE_ID = "document.activeElement && document.activeElement.id";
const BLUR_ONLY_EXPRESSION = "document.activeElement.blur()";

/** Tab from the untouched page until `target` holds focus, run `reset`, press Tab once, and say what holds focus. */
function firstTabAfterReset(target: string, reset: string) {
  return onFiveControls(async ({ evaluate, tab }) => {
    for (let presses = 0; presses < 6 && await evaluate(ACTIVE_ID) !== target; presses++) await tab();
    assert.equal(await evaluate(ACTIVE_ID), target, "the walk's earlier probe left focus here");
    await evaluate(reset);
    assert.equal(await evaluate("document.activeElement === document.body"), true, "the reset leaves nothing focused");
    await tab();
    return evaluate(ACTIVE_ID);
  });
}

for (const target of ["b", "c", "e"]) {
  test.skipIf(Boolean(SKIP))(`focus on control ${target}, reset, one Tab: the first control (Alpha) is reached, not the one after ${target} (A11-746)`, { timeout: 120_000 }, async () => {
    assert.equal(await firstTabAfterReset(target, FOCUS_RESET_EXPRESSION), "a");
  });
}

test.skipIf(Boolean(SKIP))("a blur-only reset from c: Chromium's next Tab goes to d, which is why FOCUS_RESET_EXPRESSION moves the starting point (A11-746)", { timeout: 120_000 }, async () => {
  assert.equal(await firstTabAfterReset("c", BLUR_ONLY_EXPRESSION), "d");
});
