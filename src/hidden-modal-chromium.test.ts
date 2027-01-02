/**
 * A11-1250: a `visibility: hidden` `aria-modal` drawer is not an open modal. What is drawn is the browser's to say, so the
 * census's and `dialogAtStart`'s real reads run in a real Chromium, on a port chosen before `browser-session.ts` reads it.
 * The test skips, with its reason, where none can start.
 */
import assert from "node:assert/strict";

import { onTestFinished, test } from "@rstest/core";

import { connect, fixturePage, freePort, launch, SKIP, until } from "./js-dialog-chromium-harness.ts";
import type { PeekedWatch } from "./only-item-under-the-caret.types.ts";

const PORT = await freePort();
process.env.A11Y_CDP_PORT = String(PORT);
const { domCensus, readOpenDialog } = await import("./browser-session.ts");
const { INSTALL_DIALOG_WATCH_EXPRESSION, PEEK_DIALOG_WATCH_EXPRESSION } = await import("./dialog-watch.ts");

/** The banner page at `url`, in a Chromium of its own. */
async function assertDrawer(url: string) {
  const browser = await launch("about:blank", PORT);
  try {
    await assertBothStates(browser.port, url);
  } finally {
    await browser.stop();
  }
}

/** Both reads of the page at `url`, over the browser on `port`, with the drawer hidden and then shown. */
async function assertBothStates(port: number, url: string) {
  const cdp = await connect(port);
  await cdp.send("Page.navigate", { url });
  await until("the page to load", 10_000, async () => (await cdp.evaluate("location.href !== 'about:blank' && document.readyState === 'complete'")) === true);
  assert.deepEqual(await openModal(), { atStart: { open: false, name: null }, census: null });
  await cdp.evaluate(INSTALL_DIALOG_WATCH_EXPRESSION);
  assert.deepEqual(await watchedModals(cdp), [], "the watch records no modal while the drawer is hidden");
  await cdp.evaluate("document.getElementById('drawer').style.visibility = 'visible'");
  assert.deepEqual(await openModal(), { atStart: { open: true, name: "Storage Preferences" }, census: "Storage Preferences" });
  await until("the watch to record the drawer", 5000, () => isWatched(cdp, "Storage Preferences"));
  cdp.close();
}

/** The names of the modals the dialog watch, asked over `cdp`, has recorded as opened. */
async function watchedModals(cdp: Awaited<ReturnType<typeof connect>>) {
  const peeked = await cdp.evaluate(PEEK_DIALOG_WATCH_EXPRESSION);
  return ((peeked as PeekedWatch).entries ?? []).filter((entry) => entry.kind === "opened" && entry.modal).map((entry) => entry.name);
}

/** Has the dialog watch, asked over `cdp`, recorded the modal of this `name`? */
async function isWatched(cdp: Awaited<ReturnType<typeof connect>>, name: string) {
  const names = await watchedModals(cdp);
  return names.includes(name);
}

/** What `dialogAtStart` and the census each call the open modal. */
async function openModal() {
  const atStart = await readOpenDialog();
  const census = await domCensus();
  return { atStart, census: census?.openDialog };
}

test.skipIf(Boolean(SKIP))("a hidden aria-modal drawer beside a visible banner is not open; made visible, it is", { timeout: 60_000 }, async () => {
  const page = await fixturePage("only-item", "banner-hidden-drawer.html");
  onTestFinished(() => page.close());
  await assertDrawer(page.url);
});
