// A11-1091 ON GENERATED PAGES in a real Chromium: our session, the real page watch over the real browser-session (CDP), and
// a fake add-on that reads the page's own layout. It moves a line at a time as NVDA does: the line is spoken, then scrolled
// to. NO SPEECH CLAIM: what is held here is when a key is sent. SKIPS, WITH ITS REASON, where no Chromium is installed.
import { rs, test } from "@rstest/core";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";

import { FakeAddon, gesture, nearAnswer, scriptDone, settled } from "./own-nvda/fake-addon.ts";
import { ownNvdaSession, type OwnSession } from "./own-nvda/session.ts";
import { PAGE_CHANGES_INSTALL, watchPageChanges, type PageRect } from "./page-changes.ts";
import { connect, launch, SKIP, until, type Cdp } from "./js-dialog-chromium-harness.ts";

const world = rs.hoisted(() => {
  // browser-session reads its port when it is first imported, so the env is set before any import runs.
  const port = 30_000 + ((process.pid + 11) % 20_000);
  process.env.A11Y_CDP_PORT = String(port);
  return { port };
});

const SLOW_IMAGE_MS = 900;
/** The bound of the pages that never stop, so that a test waiting it out is short. The real one is held in page-caught-up.test.ts. */
const CEILING_MS = 1_500;
const FIXTURES = join(import.meta.dirname, "fixtures", "page-caught-up");

async function site() {
  const server = createServer((req, res) => {
    const name = new URL(req.url ?? "/", "http://fixture").pathname.slice(1);
    if (name === "slow.svg") {
      setTimeout(() => { res.writeHead(200, { "content-type": "image/svg+xml" }); res.end('<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"/>'); }, SLOW_IMAGE_MS);
      return;
    }
    res.writeHead(200, { "content-type": "text/html" });
    res.end(name.endsWith(".html") ? readFileSync(join(FIXTURES, name)) : "");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    url: (name: string) => `http://127.0.0.1:${(server.address() as AddressInfo).port}/${name}`,
    close: () => { server.closeAllConnections(); server.close(); },
  };
}

/** Where the caret's line and the next one are, in device pixels, as the add-on's `near` says it. */
const NEAR = (line: number) => `(() => {
  const lines = document.querySelectorAll("p.line");
  const boxes = [lines[${line}], lines[${line + 1}]].filter(Boolean).map((el) => el.getBoundingClientRect());
  const left = Math.min(...boxes.map((b) => b.left)), top = Math.min(...boxes.map((b) => b.top));
  const d = devicePixelRatio;
  return { rect: { left: left * d, top: top * d, width: (Math.max(...boxes.map((b) => b.right)) - left) * d,
    height: (Math.max(...boxes.map((b) => b.bottom)) - top) * d }, text: lines[${line + 1}]?.textContent ?? null };
})()`;

interface Reading {
  addon: FakeAddon;
  session: OwnSession;
  cdp: Cdp;
  /** The fake caret's line. A new document starts at 0 again. */
  caret: { line: number };
  open(name: string): Promise<void>;
  /** When the page says it was done changing, in epoch ms. */
  done(): Promise<number>;
}

async function reading(run: (reading: Reading) => Promise<void>,
  { scrollTo = "end", ceilingMs }: { scrollTo?: "end" | "center"; ceilingMs?: number } = {}) {
  const pages = await site();
  const browser = await launch("about:blank", world.port);
  const addon = new FakeAddon();
  const session = ownNvdaSession({ installDir: "/nvda", stateDir: "/nvda-state", expectedVersion: "2026.3.2" }, { start: addon.start, catchUpBounds: ceilingMs ? { ceilingMs } : {} });
  let stopBeating = () => {};
  try {
    const cdp = await connect(world.port);
    const caret = { line: 0 };
    addon.near = async () => {
      const { rect, text } = await cdp.evaluate(NEAR(caret.line));
      return nearAnswer(rect, text);
    };
    addon.reply = () => {
      caret.line += 1;
      void cdp.evaluate(`document.querySelectorAll("p.line")[${caret.line}]?.scrollIntoView({ block: "${scrollTo}" })`);
      // The scroll has happened when the step ends, as NVDA's has by its `scriptDone`.
      return [gesture, { ...scriptDone, afterMs: 30 }, { ...settled, afterMs: 30 }];
    };
    await session.start();
    const heartbeat = setInterval(() => addon.send({ type: "heartbeat" }), 500); // the add-on's, through the long waits
    stopBeating = () => clearInterval(heartbeat);
    session.beginCapture({ page: watchPageChanges() });
    await cdp.send("Page.enable");
    await run({
      addon, session, cdp, caret,
      open: async (name) => {
        caret.line = 0;
        await cdp.send("Page.navigate", { url: pages.url(name) });
        await until(`${name} to load`, 10_000, async () => (await cdp.evaluate("location.href + document.readyState")).endsWith(`${name}complete`));
      },
      done: () => cdp.evaluate("window.done ?? null"),
    });
    cdp.close();
  } finally {
    stopBeating();
    session.endCapture();
    await session.stop();
    await browser.stop();
    pages.close();
  }
}

/** Press until the caret is on `line`: the last step is the key that read it. */
async function readTo({ session, caret }: Reading, line: number) {
  while (caret.line < line) await session.next();
  return session.record().steps.at(-1)!;
}

const waitsNearALine = (session: OwnSession) => session.record().steps.filter((step) => step.caughtUp?.why === "near");

test.skipIf(Boolean(SKIP))("a figure that counts up on being scrolled to is read after its last value", { timeout: 90_000 }, async () => {
  await reading(async (r) => {
    await r.open("count-up.html");
    const step = await readTo(r, 20);
    const done = await r.done();
    assert.ok(done, "the count ran");
    assert.ok(step.sentAtEpochMs > done, `the key that reads the figure was sent ${done - step.sentAtEpochMs} ms before the count ended`);
    assert.equal(step.caughtUp?.why, "near");
    assert.equal(step.caughtUp?.endedBy, "quiet");
  }, { scrollTo: "center" });
});

for (const [name, arrives] of [["late-graphic.html", "put in just now"], ["late-graphic.html?slow", "still loading"],
  ["late-graphic.html?beside", "put into a column beside them"], ["late-graphic.html?restyled", "put beside them and restyled"],
  ["late-graphic.html?slow-beside", "still loading beside them"], ["late-graphic.html?slow-lazy-beside", "a lazy image beside them"],
  ["late-graphic.html?far", "between them in the document and drawn far away"], ["late-graphic.html?lazy-far", "a lazy image drawn far away"]] as const) {
  test.skipIf(Boolean(SKIP))(`a graphic that arrives late between two lines, ${arrives}, is there before the key that passes it`, { timeout: 90_000 }, async () => {
    await reading(async (r) => {
      await r.open(name);
      const step = await readTo(r, 21); // the key that moves past the place the graphic is put at
      const done = await r.done();
      assert.ok(done, "the graphic came");
      // Loaded: the key after it. Put there but just now: NVDA is given the 300 ms it takes to hear of it.
      const after = name.includes("slow") && !name.includes("far") ? 0 : 300;
      assert.ok(step.sentAtEpochMs - done >= after, `the key was sent ${step.sentAtEpochMs - done} ms after the graphic was there`);
      assert.ok(waitsNearALine(r.session).length > 0, "a step waited near the line");
    });
  });
}

for (const [name, place] of [["?before", "before the current line"], ["?after", "after the next line"],
  ["?slow-lazy-before", "a lazy image before the current line"], ["?slow-lazy-after", "a lazy image after the next line"]] as const) {
  test.skipIf(Boolean(SKIP))(`a graphic drawn at the lines' height but put ${place} in the document holds no step`, { timeout: 90_000 }, async () => {
    await reading(async (r) => {
      await r.open(`late-graphic.html${name}`);
      await readTo(r, 23);
      assert.ok(await r.cdp.evaluate("Boolean(document.querySelector('img'))"), "the graphic was put in");
      assert.deepEqual(waitsNearALine(r.session), []);
    });
  });
}

/**
 * The links read backwards from the last, as 18180's sweep reads them. The fixture moves its caret as NVDA's quick key does:
 * to the offset the item had before it was spoken, which text typed above in that time leaves short of it.
 */
async function linksReadBackwards(r: Reading, page: string) {
  await r.open(page);
  r.addon.near = async () => {
    const { rect, text } = await r.cdp.evaluate("near()");
    return nearAnswer(rect, text);
  };
  r.addon.reply = () => {
    void r.cdp.evaluate("previousLink()");
    return [gesture, { ...scriptDone, afterMs: 30 }, { ...settled, afterMs: 30 }];
  };
  await r.session.next(); // the load's own wait, on a page not yet changing
  await new Promise((resolve) => setTimeout(resolve, 100));
  await r.cdp.evaluate("window.go()");
  await new Promise((resolve) => setTimeout(resolve, 100));
  for (let key = 0; key < 8; key += 1) await r.session.next();
  return r.cdp.evaluate("window.seen") as Promise<string[]>;
}

test.skipIf(Boolean(SKIP))("text typed above a list of links passes no link over", { timeout: 90_000 }, async () => {
  await reading(async (r) => {
    const seen = await linksReadBackwards(r, "types-above.html");
    assert.deepEqual(seen, [9, 8, 7, 6, 5, 4, 3, 2, 1].map((n) => `link ${n}`));
    assert.ok(waitsNearALine(r.session).length > 0);
  });
});

test.skipIf(Boolean(SKIP))("text above that changes at the same length holds no step", { timeout: 90_000 }, async () => {
  await reading(async (r) => {
    const seen = await linksReadBackwards(r, "types-above.html?clock");
    assert.deepEqual(seen, [9, 8, 7, 6, 5, 4, 3, 2, 1].map((n) => `link ${n}`));
    assert.deepEqual(waitsNearALine(r.session), []);
    assert.ok(await r.cdp.evaluate("Number(clock.textContent)") > 0, "the clock ran");
  });
});

test.skipIf(Boolean(SKIP))("only text before the line that gets longer or shorter moves NVDA's place", { timeout: 90_000 }, async () => {
  await reading(async ({ cdp, open }) => {
    await open("still.html");
    await cdp.evaluate(`document.body.insertAdjacentHTML("afterbegin", "<div id=above style=height:40px;overflow:hidden><span>12:00</span></div>")`);
    const rect = await cdp.evaluate(NEAR(2)).then((near: { rect: PageRect }) => near.rect);
    const watch = watchPageChanges();
    const near = async (put: string) => {
      await watch.ask({ rect, recentMs: 0 });
      await cdp.evaluate(put);
      const answer = (await watch.ask({ rect, recentMs: 5_000 }))!;
      await cdp.evaluate("new Promise((resolve) => setTimeout(resolve, 20))");
      return answer.nearStillForMs !== null;
    };
    const span = "above.firstChild";
    assert.equal(await near(`${span}.textContent = "12:01"`), false, "replaced at the same length");
    assert.equal(await near(`${span}.firstChild.data = "12:02"`), false, "changed at the same length");
    assert.equal(await near(`${span}.style.color = "red"`), false, "a style");
    for (const unread of ["<img src=/x.png>", "<svg width=10 height=10><text>logo</text></svg>", "<i hidden>unread</i>", "<script></script>"]) {
      assert.equal(await near(`above.insertAdjacentHTML("beforeend", ${JSON.stringify(unread)})`), false, `${unread} is not text`);
    }
    assert.equal(await near(`above.insertAdjacentHTML("beforeend", "<b></b>"); above.lastChild.textContent = ""`), false, "nothing to read");
    assert.equal(await near(`${span}.firstChild.data = "12:02 pm"`), true, "longer");
    assert.equal(await near(`${span}.textContent = "12"`), true, "shorter");
    assert.equal(await near(`${span}.remove()`), true, "taken out");
    assert.equal(await near(`document.body.insertAdjacentHTML("beforeend", "<p style=position:absolute;left:600px;top:0>after</p>")`), false, "after both lines");

    const lines = "document.querySelectorAll('p.line')";
    await cdp.evaluate(`document.body.insertAdjacentHTML("afterbegin", "<div id=bar style=height:40px;overflow:hidden><span>menu</span><i style=display:none>closed</i><em aria-hidden=true>x</em><!--mark--></div>")`);
    // What leaves and what is left the same, or is not read, moves nothing.
    assert.equal(await near(`{ const probe = document.createElement("b"); probe.textContent = "measure"; bar.append(probe); probe.remove(); }`), false, "put in and taken out again");
    assert.equal(await near(`bar.querySelector("i").remove()`), false, "what was not drawn is taken out");
    const bold = `const b = document.createElement("b"); b.textContent = "x";`;
    assert.equal(await near(`{ ${bold} bar.append(b); main.append(b); }`), false, "put in above and moved below in one task");
    await near(`bar.insertAdjacentHTML("beforeend", "<u>12:00</u>")`);
    const rebuilt = `{ const u = document.createElement("u"); bar.querySelector("u").replaceWith(u); u.textContent = "12:01"; }`;
    assert.equal(await near(rebuilt), false, "rebuilt at the same length, its text set once it is in");
    assert.equal(await near(`bar.lastChild.data = "x=123456"`), false, "a comment");
    assert.equal(await near(`bar.querySelector("em").append("more")`), false, "hidden from a screen reader");
    // What does move it, however the page goes about it.
    assert.equal(await near(`main.prepend("banner"); main.append("footer")`), true, "put in before and after the lines in one task");
    assert.equal(await near(`bar.append("z"); main.append("footer")`), true);
    assert.equal(await near(`main.append("footer"); main.prepend("banner")`), true);
    assert.equal(await near(`document.querySelector("main, div#main").append(bar.querySelector("span"))`), true, "moved from above the lines to below them");
    assert.equal(await near(`{ const row = main.firstChild; main.prepend(row); row.textContent = "a much longer row"; }`), true, "moved and edited in one task");
    assert.equal(await near(`bar.append(document.createElement("x-late")); bar.lastChild.remove()`), false);
    assert.equal(await near(`{ const host = document.createElement("x-host"); host.attachShadow({ mode: "open" }).innerHTML = "<p>inside</p>"; bar.prepend(host); }`), true, "a component's own text");
    assert.equal(await near(`${lines}[5].append(" after the lines")`), false, "after both lines");
    await cdp.evaluate(`bar.innerHTML = "<textarea rows=1></textarea><input type=hidden>"`);
    await near("0"); // the fields are seen
    assert.equal(await near(`bar.firstChild.value = "typed by a script"`), true, "a field's text, which makes no mutation");
    assert.equal(await near(`bar.firstChild.value = "TYPED BY A SCRIPT"`), false, "at the same length");
    assert.equal(await near(`bar.lastChild.value = "token"`), false, "a field that is not read");
    // Far above, in the container that holds the lines too: only its neighbour says where it was.
    Object.assign(rect, await cdp.evaluate(NEAR(20)).then((near: { rect: PageRect }) => near.rect));
    assert.equal(await near(`document.querySelector("#main").firstElementChild.remove()`), true, "taken out far above the line");
    watch.close();
  });
});

test.skipIf(Boolean(SKIP))("a large batch of rows costs the page no more than it takes to add them", { timeout: 60_000 }, async () => {
  await reading(async ({ cdp, open }) => {
    await open("still.html");
    const watch = watchPageChanges();
    await watch.ask({ rect: null, recentMs: 0 });
    const { result } = await cdp.send("Runtime.evaluate", { expression: `(async () => {
      const at = performance.now();
      for (let row = 0; row < 20_000; row += 1) main.appendChild(document.createElement("p")).textContent = "row";
      await null; // the watch's observer has run by now
      return performance.now() - at;
    })()`, awaitPromise: true, returnByValue: true });
    const ms = result.value as number;
    assert.ok(ms < 5_000, `${ms} ms`);
    watch.close();
  });
});

test.skipIf(Boolean(SKIP))("what comes into the page is placed as the browser's tree reads it: aria-owns and slots move it", { timeout: 60_000 }, async () => {
  await reading(async ({ cdp, open }) => {
    await open("still.html");
    const watch = watchPageChanges();
    // Lines 2 and 3, as `near` would give them.
    const rect = await cdp.evaluate(NEAR(2)).then((near: { rect: PageRect }) => near.rect);
    const near = async (put: string) => {
      await watch.ask({ rect, recentMs: 0 });
      await cdp.evaluate(put);
      const answer = (await watch.ask({ rect, recentMs: 5_000 }))!;
      assert.equal(answer.byHeight, false);
      await cdp.evaluate("new Promise((resolve) => setTimeout(resolve, 20))");
      return answer.nearStillForMs !== null;
    };
    const lines = "document.querySelectorAll('p.line')";
    await cdp.evaluate(`document.body.insertAdjacentHTML("beforeend", "<div id=late style=position:absolute;left:600px;top:0></div>")`);
    assert.equal(await near(`late.insertAdjacentHTML("beforeend", "<b id=first>new</b>")`), false, "after both lines in the document");
    assert.equal(await near(`main.insertAdjacentHTML("afterbegin", "<img src=/x.png width=20 height=20 style=position:absolute;left:10px;top:90px>")`), false, "drawn over the lines, but before them in the document");
    await cdp.evaluate(`${lines}[2].setAttribute("aria-owns", "none owned")`);
    assert.equal(await near(`late.insertAdjacentHTML("beforeend", "<b id=owned>new</b>")`), true, "the same place, owned by a line");
    await cdp.evaluate(`document.body.insertAdjacentHTML("afterbegin", "<x-box></x-box>"); document.querySelector("x-box").attachShadow({ mode: "open" }).innerHTML = "<slot name=s></slot>"`);
    assert.equal(await near(`document.querySelector("x-box").insertAdjacentHTML("beforeend", "<img slot=s src=/x.png width=20 height=20 style=position:absolute;left:600px;top:80px>")`), false, "slotted before the lines");
    watch.close();
  });
});

test.skipIf(Boolean(SKIP))("what came into the page is placed by what is in the page: not by overlays, what has no box, or how long ago it came", { timeout: 90_000 }, async () => {
  await reading(async ({ cdp, open }) => {
    const rectOfLines = () => cdp.evaluate(NEAR(2)).then((near: { rect: PageRect }) => near.rect);
    /** Whether \`put\` is near lines 2 and 3, \`afterMs\` after it, on a page first made ready by \`before\`. */
    const near = async (before: string, put: string, afterMs = 0) => {
      await open("still.html");
      await cdp.evaluate(before);
      const rect = await rectOfLines();
      const watch = watchPageChanges();
      await watch.ask({ rect, recentMs: 0 });
      await cdp.evaluate(put);
      await new Promise((resolve) => setTimeout(resolve, afterMs));
      const answer = (await watch.ask({ rect, recentMs: afterMs ? 300 : 5_000 }))!;
      watch.close();
      return answer.nearStillForMs !== null;
    };
    const lines = "document.querySelectorAll('p.line')";
    const afterLineThree = `${lines}[3].insertAdjacentHTML("afterend", "<b style=position:absolute;left:600px;top:500px>new</b>")`;
    const overlay = (css: string) => `document.body.insertAdjacentHTML("beforeend", "<div style='${css};left:0;top:90px'>Chat</div>")`;

    assert.equal(await near(overlay("position:fixed"), afterLineThree), false, "a fixed box over the lines widens nothing");
    assert.equal(await near(overlay("position:absolute;visibility:hidden"), afterLineThree), false, "nor does a hidden menu");
    for (const none of ["<script></script>", "<div hidden>x</div>", "<img style=display:none src=/never.png>"]) {
      assert.equal(await near("0", `${lines}[2].insertAdjacentHTML("afterend", ${JSON.stringify(none)})`), false, `${none} has no box`);
    }
    assert.equal(await near("0", `${lines}[2].insertAdjacentHTML("afterend", "<div style=display:contents><b>x</b></div>")`), true, "its child has one");
    assert.equal(await near(`${lines}[3].innerHTML = "<img src=/slow.svg width=300 height=40>"`, "0"), true, "the next line, still loading");
    assert.equal(await near(`${lines}[2].insertAdjacentHTML("afterend", "<span style=position:absolute;left:600px;top:500px></span>")`,
      "document.querySelector('span').textContent = 'Sale'"), true, "text given to an empty element between the lines");
    const ticker = `document.body.insertAdjacentHTML("beforeend", "<div id=ticker style=position:fixed;left:0;top:90px>0</div>");
      setInterval(() => { ticker.firstChild.data = String(performance.now()) }, 30)`;
    assert.equal(await near("0", ticker, 700), true, "what was there for a while is near where it is drawn");
  });
});

test.skipIf(Boolean(SKIP))("a slotted element is read where its slot is, between two lines of a shadow root", { timeout: 60_000 }, async () => {
  await reading(async ({ cdp, open }) => {
    await open("still.html");
    const rect = await cdp.evaluate(`(() => {
      document.body.insertAdjacentHTML("afterbegin", "<x-lines style=display:block></x-lines>");
      const root = document.querySelector("x-lines").attachShadow({ mode: "open" });
      root.innerHTML = "<p>one</p><slot></slot><p>two</p>";
      const [one, two] = [...root.querySelectorAll("p")].map((p) => p.getBoundingClientRect());
      const d = devicePixelRatio;
      return { left: one.left * d, top: one.top * d, width: one.width * d, height: (two.bottom - one.top) * d };
    })()`);
    const watch = watchPageChanges();
    await watch.ask({ rect, recentMs: 0 });
    await cdp.evaluate(`document.querySelector("x-lines").insertAdjacentHTML("beforeend", "<b style=position:absolute;left:600px;top:500px>new</b>")`);
    const answer = (await watch.ask({ rect, recentMs: 5_000 }))!;
    assert.deepEqual([answer.byHeight, answer.nearStillForMs !== null], [false, true]);
    watch.close();
  });
});

test.skipIf(Boolean(SKIP))("with no element found for the lines, what came in is judged by their height, and the answer says so", { timeout: 60_000 }, async () => {
  await reading(async ({ cdp, open }) => {
    await open("still.html");
    const watch = watchPageChanges();
    const rect = { left: 2_000, top: 0, width: 10, height: 40 }; // nothing is drawn there
    await watch.ask({ rect, recentMs: 0 });
    await cdp.evaluate(`document.body.insertAdjacentHTML("beforeend", "<b style=position:absolute;left:600px;top:10px>new</b>")`);
    const answer = (await watch.ask({ rect, recentMs: 5_000 }))!;
    assert.deepEqual([answer.byHeight, answer.nearStillForMs !== null], [true, true]);
    // Text that moves NVDA's place is judged the same way: above the lines' height it counts, below it does not.
    const lower = { left: 2_000, top: 400, width: 10, height: 40 };
    const moves = async (line: number) => {
      await watch.ask({ rect: lower, recentMs: 0 });
      await cdp.evaluate(`document.querySelectorAll("p.line")[${line}].append(" more")`);
      const moved = (await watch.ask({ rect: lower, recentMs: 5_000 }))!;
      await new Promise((resolve) => setTimeout(resolve, 20));
      return [moved.byHeight, moved.nearStillForMs !== null];
    };
    assert.deepEqual(await moves(100), [true, false]);
    assert.deepEqual(await moves(1), [true, true]);
    watch.close();
  });
});

test.skipIf(Boolean(SKIP))("after a load and after a reload, the question goes once the page has scrolled", { timeout: 90_000 }, async () => {
  await reading(async (r) => {
    await r.open("scrolls-after-load.html");
    for (const again of [false, true]) {
      if (again) {
        await r.cdp.evaluate("window.old = true");
        await r.cdp.send("Page.reload");
        await until("the reloaded document", 10_000, async () => await r.cdp.evaluate("!window.old && document.readyState === 'complete'"));
      }
      await r.session.press("nvda+tab");
      const step = r.session.record().steps.at(-1)!;
      const done = await r.done();
      assert.ok(done && step.sentAtEpochMs >= done, `reload ${again}: the key was sent before the page scrolled`);
      assert.equal(step.caughtUp?.why, "load");
    }
  });
});

test.skipIf(Boolean(SKIP))("a page that never stops at the line costs one bound, which is recorded, and the next step near it does not wait", { timeout: 90_000 }, async () => {
  await reading(async (r) => {
    await r.open("never-stops.html");
    await r.session.next(); // the load's own wait, on a page not yet typing
    await r.cdp.evaluate("window.go()");
    await new Promise((resolve) => setTimeout(resolve, 100));
    await r.session.next();
    await r.session.next();
    const [, held, after] = r.session.record().steps;
    assert.equal(held!.caughtUp?.endedBy, "ceiling");
    assert.ok(held!.caughtUp!.ms >= CEILING_MS, `waited ${held!.caughtUp!.ms} ms`);
    assert.equal(after!.caughtUp, undefined);
    assert.equal(r.session.record().catchUp!.ceilings, 1);
  }, { ceilingMs: CEILING_MS });
});

test.skipIf(Boolean(SKIP))("a page that never stops beside the lines holds no step", { timeout: 90_000 }, async () => {
  await reading(async (r) => {
    await r.open("elsewhere.html");
    await readTo(r, 8);
    // The first key's wait is the load's, which is for the whole page: this page never is quiet, so it ends on the bound.
    assert.deepEqual(waitsNearALine(r.session), []);
    assert.equal(r.session.record().catchUp!.waits, 1);
  }, { ceilingMs: CEILING_MS });
});

test.skipIf(Boolean(SKIP))("a still page of many screens waits at no step and is asked nothing of NVDA", { timeout: 120_000 }, async () => {
  await reading(async (r) => {
    await r.open("still.html");
    await r.session.next();
    const afterLoad = r.addon.nearAsked;
    await readTo(r, 60);
    assert.equal(r.addon.nearAsked, afterLoad);
    assert.deepEqual(waitsNearALine(r.session), []);
    const record = r.session.record().catchUp!;
    assert.deepEqual([record.asked, record.waits, record.ceilings, record.unanswered], [60, 1, 0, 0]);
    console.log(`still page: ${record.asked} questions of the page, ${record.askedMs} ms in all`);
  });
});

test.skipIf(Boolean(SKIP))("what the watch remembers as never stopping is the widget, never the body it is put into or the element beside a removal", { timeout: 60_000 }, async () => {
  await reading(async ({ cdp, open }) => {
    await open("still.html");
    const watch = watchPageChanges();
    const ask = async () => (await watch.ask({ rect: null, recentMs: 5_000 }))!.changed;
    await ask();
    await cdp.evaluate(`document.body.insertAdjacentHTML("beforeend", "<div id=advert>one</div>")`);
    assert.equal(await ask(), true);
    await watch.ignore();
    await cdp.evaluate(`advert.textContent = "two"`);
    assert.equal(await ask(), false, "the widget itself is not waited for again");
    await cdp.evaluate(`document.body.insertAdjacentHTML("beforeend", "<div role=dialog>Late</div>")`);
    assert.equal(await ask(), true, "something else put into the body still is");
    await watch.ignore();
    await cdp.evaluate(`main.children[5].remove()`);
    assert.equal(await ask(), true);
    await watch.ignore();
    await cdp.evaluate(`main.children[5].textContent = "changed"`);
    assert.equal(await ask(), true, "the neighbour of a removal did not change, so it is not ignored");

    // What moves NVDA's place is remembered the same way: the text typed into, or the element put into, and never the body.
    const rect = await cdp.evaluate(NEAR(20)).then((near: { rect: PageRect }) => near.rect);
    const moves = async (put: string) => {
      await watch.ask({ rect, recentMs: 0 });
      await cdp.evaluate(put);
      const answer = (await watch.ask({ rect, recentMs: 5_000 }))!;
      await new Promise((resolve) => setTimeout(resolve, 20));
      return answer.nearStillForMs !== null;
    };
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.equal(await moves(`main.children[1].firstChild.data += " typed"`), true);
    await watch.ignore();
    assert.equal(await moves(`main.children[1].firstChild.data += " typed"`), false, "typed in the same text again");
    assert.equal(await moves(`main.children[2].append("added")`), true);
    await watch.ignore();
    assert.equal(await moves(`main.children[2].append("added")`), false, "put into the same element again");
    assert.equal(await moves(`document.body.prepend("loose text")`), true);
    await watch.ignore();
    assert.equal(await moves(`document.body.prepend("more loose text")`), true, "the body is never ignored for what is put into it");
    // Its own style is another matter: a page that animates it costs one bound, as before.
    await moves(`document.body.style.color = "red"`);
    await watch.ignore();
    assert.equal(await moves(`document.body.style.color = "blue"`), false);
    watch.close();
  });
});

test.skipIf(Boolean(SKIP))("a hidden lazy image is not one that is loading, and a shadow root attached late is found and then watched", { timeout: 60_000 }, async () => {
  await reading(async ({ cdp, open }) => {
    await open("still.html");
    await cdp.evaluate(`document.body.insertAdjacentHTML("afterbegin", "<x-card style=display:block;height:20px></x-card>")`);
    const watch = watchPageChanges();
    const everywhere = { left: 0, top: 0, width: 800, height: 600 };
    const ask = async () => (await watch.ask({ rect: everywhere, recentMs: 100 }))!;
    await ask();
    await cdp.evaluate(`document.body.insertAdjacentHTML("beforeend", "<img loading=lazy style=display:none src=/never.png>")`);
    await new Promise((resolve) => setTimeout(resolve, 200));
    assert.equal((await ask()).changed, false, "the hidden image never loads and is not waited for");
    await cdp.evaluate(`document.querySelector("x-card").attachShadow({ mode: "open" }).innerHTML = "<p>inside</p>"`);
    assert.equal((await ask()).opaque, true, "found by the question, which could not have seen it change");
    await cdp.evaluate(`document.querySelector("x-card").shadowRoot.querySelector("p").textContent = "new"`);
    assert.equal((await ask()).changed, true, "and watched from then on");
    watch.close();
  });
});

test.skipIf(Boolean(SKIP))("a question about the whole page says whether anything drawn could hide a change, only when asked to", { timeout: 60_000 }, async () => {
  await reading(async ({ cdp, open }) => {
    await open("still.html");
    const watch = watchPageChanges();
    const opaque = async (anywhere: boolean) => (await watch.ask({ rect: null, recentMs: 100, anywhere }))!.opaque;
    await cdp.evaluate(`document.body.insertAdjacentHTML("beforeend", "<iframe style=display:none></iframe>")`);
    assert.equal(await opaque(true), false, "nothing on the still page, and a frame that is not drawn");
    await cdp.evaluate(`document.body.insertAdjacentHTML("beforeend", "<iframe></iframe>")`);
    assert.equal(await opaque(true), true);
    assert.equal(await opaque(false), false);
    await cdp.evaluate(`document.querySelectorAll("iframe").forEach((frame) => frame.remove())`);
    await cdp.evaluate(`document.body.insertAdjacentHTML("afterbegin", "<x-late style=display:block;height:20px></x-late>")`);
    await opaque(false); // the element is seen before it has its root, which then makes no change the watch can see
    await cdp.evaluate(`document.querySelector("x-late").attachShadow({ mode: "open" }).innerHTML = "<p>inside</p>"`);
    assert.equal(await opaque(true), true, "a root the watch does not have yet");
    const atLine = await watch.ask({ rect: { left: 0, top: 0, width: 800, height: 600 }, recentMs: 100 });
    assert.equal(atLine!.opaque, true, "the question about the line still finds it");
    watch.close();
  });
});

test.skipIf(Boolean(SKIP))("a question right after a scroll is answered once what the page does on seeing it has been done", { timeout: 60_000 }, async () => {
  await reading(async ({ cdp, open }) => {
    await open("still.html");
    // In the page's own world here, so that the scroll and the question are one task and no frame can come between them.
    await cdp.evaluate(PAGE_CHANGES_INSTALL);
    await cdp.evaluate(`new Promise((resolve) => {
      new IntersectionObserver((seen) => { if (seen[0].isIntersecting) main.children[100].textContent = "seen"; else resolve(); })
        .observe(main.children[100]);
    })`);
    await new Promise((resolve) => setTimeout(resolve, 400));
    const { result } = await cdp.send("Runtime.evaluate", {
      expression: `main.children[100].scrollIntoView(), globalThis.a11ign.ask({ rect: null, recentMs: 300 })`,
      awaitPromise: true, returnByValue: true,
    });
    assert.equal(result.value.changed, true);
  });
});

test.skipIf(Boolean(SKIP))("a window scroll the watch heard of long enough ago holds no answer again, and one not yet heard of does", { timeout: 60_000 }, async () => {
  await reading(async ({ cdp, open }) => {
    await open("still.html");
    // In the page's own world, with the frames counted: how long two of them take says nothing in a headless browser.
    await cdp.evaluate("window.frameAsks = 0; const frame = requestAnimationFrame; window.requestAnimationFrame = (run) => { window.frameAsks += 1; return frame(run); }");
    await cdp.evaluate(PAGE_CHANGES_INSTALL);
    const question = `globalThis.a11ign.ask({ rect: null, recentMs: 300 })`;
    const asked = async (expression: string) => {
      const { result } = await cdp.send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
      return result.value;
    };
    await cdp.evaluate("window.scrollTo(0, 500)");
    await new Promise((resolve) => setTimeout(resolve, 200));
    await cdp.evaluate("window.frameAsks = 0");
    const long = await asked(question);
    assert.equal(await cdp.evaluate("window.frameAsks"), 0, "no frame was waited for");
    assert.ok(long.frameMs < 5, `held ${long.frameMs} ms`);
    await asked(`window.scrollTo(0, 900), ${question}`);
    assert.equal(await cdp.evaluate("window.frameAsks"), 2, "a scroll with no event yet is waited for");
  });
});

test.skipIf(Boolean(SKIP))("the second timer of an earlier scroll's wait does not end a later scroll's wait", { timeout: 60_000 }, async () => {
  await reading(async ({ cdp, open }) => {
    await open("still.html");
    // Frames run by hand, so that the first wait is over long before its 100 ms timer and the second ends by its timer.
    await cdp.evaluate("window.queued = []; window.requestAnimationFrame = (run) => window.queued.push(run)");
    await cdp.evaluate(PAGE_CHANGES_INSTALL);
    const { result } = await cdp.send("Runtime.evaluate", {
      expression: `(async () => {
        const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
        window.scrollTo(0, 500);
        await sleep(30);
        while (window.queued.length) window.queued.shift()();
        await sleep(30);
        window.scrollTo(0, 900);
        await sleep(80);
        return globalThis.a11ign.ask({ rect: null, recentMs: 300 });
      })()`,
      awaitPromise: true, returnByValue: true,
    });
    assert.ok(result.value.frameMs > 10, `held ${result.value.frameMs} ms`);
  });
});

test.skipIf(Boolean(SKIP))("a scroll is no change of an element, and a change is", { timeout: 60_000 }, async () => {
  await reading(async ({ cdp, open }) => {
    await open("still.html");
    const watch = watchPageChanges();
    const ask = async () => (await watch.ask({ rect: null, recentMs: 300 }))!;
    await ask();
    await cdp.evaluate("window.scrollTo(0, 500)");
    assert.equal((await ask()).sinceChangeMs, null);
    await cdp.evaluate(`main.children[0].textContent = "new"`);
    assert.ok((await ask()).sinceChangeMs! < 1_000);
    watch.close();
  });
});
