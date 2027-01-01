// A11-819: THE ENTRY INTO A SEALING MODAL AGAINST A REAL CHROMIUM. What `inert`, `showModal()` and `focus()` do is the
// browser's to say, so `enterSealedModal` runs on real pages. No speech claim: what NVDA reads from inside is the box
// check's. The Chromium tests skip, with their reason, where none can start.
import { test } from "@rstest/core";
import assert from "node:assert/strict";

import { connect, fixturePage, freePort, launch, SKIP, until, type Cdp } from "./js-dialog-chromium-harness.ts";

// `browser-session.ts` reads the DevTools port as it loads, so the port is chosen first.
const PORT = await freePort();
process.env.A11Y_CDP_PORT = String(PORT);
const { enterSealedModal, INSTALL_FOCUS_EVENT_LOG_EXPRESSION } = await import("./browser-session.ts");

const FOCUS = `(() => {
  const el = document.activeElement, dlg = document.getElementById("dlg");
  return { tag: el.tagName, text: el.textContent.trim().slice(0, 20), inside: !!dlg && dlg.contains(el),
    open: !dlg || dlg.open !== false && dlg.isConnected, events: window.__events,
    logged: (window.__a11yFocusLog || []).length, tabindexes: document.querySelectorAll("[tabindex]").length };
})()`;

async function withPage(file: string, body: (cdp: Cdp) => Promise<void>) {
  const page = await fixturePage("sealed-modal", `${file}.html`);
  const browser = await launch("about:blank", PORT);
  try {
    const cdp = await connect(browser.port);
    await cdp.send("Page.navigate", { url: page.url });
    await until("the page to load", 10_000, async () => (await cdp.evaluate("location.href !== 'about:blank' && document.readyState === 'complete'")) === true);
    await body(cdp);
    cdp.close();
  } finally {
    await browser.stop();
    await page.close();
  }
}

/** Enters with the focus event log installed, then checks what every case must keep: nothing pressed, nothing logged or edited. */
async function enter(cdp: Cdp) {
  await cdp.evaluate(INSTALL_FOCUS_EVENT_LOG_EXPRESSION);
  const before = await cdp.evaluate(FOCUS);
  const entry = await enterSealedModal();
  const after = await cdp.evaluate(FOCUS);
  assert.deepEqual(after.events, [], "no click, keydown or input reached the page");
  assert.equal(after.open, true, "the dialog is still open");
  assert.equal(after.logged, before.logged, "our move is not in the focus event log");
  assert.equal(after.tabindexes, before.tabindexes, "no tabindex was added");
  return { entry, after };
}

const OPTIONS = { timeout: 60_000 };
const browserTest = test.skipIf(Boolean(SKIP));

browserTest("an aria-modal dialog with the rest inert: focus goes from body to its first link", OPTIONS, async () => {
  await withPage("aria-inert", async (cdp) => {
    const { entry, after } = await enter(cdp);
    assert.deepEqual([entry.sealed, entry.entered, entry.moved, entry.name, entry.sealedAfter], [true, true, true, "Cookie consent", true]);
    assert.deepEqual([after.tag, after.text, after.inside], ["A", "privacy", true]);
    assert.equal(entry.focused, "a privacy");
  });
});

browserTest("a closed drawer that claims aria-modal and is inert does not hide the dialog that seals", OPTIONS, async () => {
  await withPage("inert-drawer", async (cdp) => {
    const { entry, after } = await enter(cdp);
    assert.deepEqual([entry.sealed, entry.entered, entry.name, after.inside], [true, true, "Cookie consent", true]);
  });
});

browserTest("a native modal with nothing focused: focus goes to the dialog itself", OPTIONS, async () => {
  await withPage("native", async (cdp) => {
    const { entry, after } = await enter(cdp);
    assert.deepEqual([entry.sealed, entry.entered, entry.moved], [true, true, true]);
    assert.equal(after.tag, "DIALOG");
  });
});

browserTest("a text field focused inside: focus moves to a link or button, not to the dialog", OPTIONS, async () => {
  await withPage("field", async (cdp) => {
    assert.equal((await cdp.evaluate(FOCUS)).tag, "INPUT", "the page opens with its field focused");
    const { entry, after } = await enter(cdp);
    assert.deepEqual([entry.entered, entry.moved, after.tag, after.text, after.inside], [true, true, "A", "privacy", true]);
  });
});

browserTest("a combobox that types, focused inside, is left for a button or link too", OPTIONS, async () => {
  await withPage("field", async (cdp) => {
    await cdp.evaluate("const box = document.getElementById('email'); box.outerHTML = '<div id=email role=combobox tabindex=0>pick</div>'; document.getElementById('email').focus()");
    const { entry, after } = await enter(cdp);
    assert.deepEqual([entry.entered, after.tag, after.text], [true, "A", "privacy"]);
  });
});

browserTest("a text field with no button or link beside it: focus goes to the dialog", OPTIONS, async () => {
  await withPage("field", async (cdp) => {
    await cdp.evaluate("document.querySelectorAll('#dlg a, #dlg button').forEach((el) => el.remove())");
    const { entry, after } = await enter(cdp);
    assert.deepEqual([entry.entered, after.tag], [true, "DIALOG"]);
  });
});

browserTest("a button focused inside is left where it is", OPTIONS, async () => {
  await withPage("native", async (cdp) => {
    await cdp.evaluate("document.getElementById('accept').focus()");
    const { entry, after } = await enter(cdp);
    assert.deepEqual([entry.sealed, entry.entered, entry.moved, entry.sealedAfter], [true, true, false, true]);
    assert.equal(after.text, "Accept");
  });
});

browserTest("two native modals: focus goes into the one that keeps it, the one on top", OPTIONS, async () => {
  await withPage("two-native", async (cdp) => {
    const { entry, after } = await enter(cdp);
    assert.deepEqual([entry.entered, entry.name, after.inside], [true, "Over", true]);
  });
});

browserTest("an aria-modal dialog over a live page is not sealed, and focus is not moved", OPTIONS, async () => {
  await withPage("aria-live", async (cdp) => {
    const { entry, after } = await enter(cdp);
    assert.deepEqual([entry.sealed, entry.entered, entry.moved, after.tag], [false, false, false, "BODY"]);
    assert.equal(entry.sealedAfter, false);
  });
});

browserTest("a sealing dialog with nothing to focus is not entered, and says why", OPTIONS, async () => {
  await withPage("aria-nothing", async (cdp) => {
    const { entry, after } = await enter(cdp);
    assert.deepEqual([entry.sealed, entry.entered, entry.moved, after.tag], [true, false, false, "BODY"]);
    assert.equal(entry.why, "nothing in the modal took focus");
    assert.equal(entry.sealedAfter, true);
  });
});

browserTest("A11-1244: a modal that closes as focus moves into it is no longer sealed after the entry", OPTIONS, async () => {
  await withPage("aria-inert", async (cdp) => {
    await cdp.evaluate("document.getElementById('dlg').addEventListener('focusin', () => { document.querySelectorAll('[inert]').forEach((el) => el.removeAttribute('inert')); document.getElementById('dlg').remove(); })");
    const entry = await enterSealedModal();
    assert.deepEqual([entry.sealed, entry.entered, entry.sealedAfter, entry.why], [true, false, false, "the page was no longer sealed"]);
  });
});

browserTest("a page with no dialog is not sealed", OPTIONS, async () => {
  await withPage("none", async (cdp) => {
    const { entry } = await enter(cdp);
    assert.deepEqual([entry.sealed, entry.entered, entry.moved], [false, false, false]);
  });
});

test("a page that cannot be read is `sealed: null`, never not sealed", { timeout: 60_000 }, async () => {
  const entry = await enterSealedModal();
  assert.deepEqual([entry.sealed, entry.entered, entry.why, entry.sealedAfter], [null, false, "the page could not be read", null]);
});
