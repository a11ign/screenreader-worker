// A11-1076 / A11-1073: WHAT THE BROWSER SAYS IS THERE, AGAINST A REAL CHROMIUM, over a server that can stop in the middle of
// a page. No speech claim. The Chromium tests skip, with their reason, where none can start.
import { test } from "@rstest/core";
import assert from "node:assert/strict";
import { createServer, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

import { freePort, launch, SKIP } from "./js-dialog-chromium-harness.ts";
import { faultCode } from "./capture-faults.ts";
import { NavigationLoadTimeout } from "./navigation-load.ts";
import { createDiagnostics } from "./capture-pure.ts";
import { failIfPageNotRead } from "./page-not-read.ts";

// `browser-session.ts` reads the DevTools port as it loads, so the port is chosen first.
const PORT = await freePort();
process.env.A11Y_CDP_PORT = String(PORT);
const { navigateExisting, readPageContent } = await import("./browser-session.ts");

const LOAD_LIMIT_MS = 3_000;
const OPTIONS = { timeout: 60_000 };
const browserTest = test.skipIf(Boolean(SKIP));

const head = "<!doctype html><html lang=en><head><title>A page</title>";
const whole = (body: string, extra = "") => `${head}${extra}</head><body>${body}</body></html>`;

/** Serves `page` at `/`; `held` leaves the response open after it, and every other path never answers. */
async function load(page: string, held: boolean, body: (outcome: unknown) => Promise<void>, type = "text/html; charset=utf-8") {
  const open: ServerResponse[] = [];
  const server = createServer((req, res) => {
    open.push(res);
    if (req.url !== "/") return;
    res.writeHead(200, { "content-type": type });
    if (held) res.write(page);
    else res.end(page);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const browser = await launch("about:blank", PORT);
  try {
    await body(await navigateExisting(`http://127.0.0.1:${(server.address() as AddressInfo).port}/`, LOAD_LIMIT_MS).catch((e: unknown) => e));
  } finally {
    await browser.stop();
    server.closeAllConnections();
    await new Promise<void>((resolve) => { server.close(() => resolve()); });
  }
}

const SIX_LINKS = Array.from({ length: 6 }, (_, i) => `<a href="/${i}">link ${i}</a>`).join(" ");

for (const [name, page, held] of [
  ["sends its head and then stops (18663, 18125)", `${head}</head><body>`, true],
  ["sends six links and then stops (18606)", `${head}</head><body>${SIX_LINKS}`, true],
  ["is whole with an empty body and a deferred script that never arrives", whole("", "<script defer src=/never.js></script>"), false],
] as const) {
  browserTest(`a page that ${name} never drew`, OPTIONS, async () => {
    await load(page, held, async (outcome) => {
      assert.equal(faultCode(outcome), "page-never-drew", String(outcome));
    });
  });
}

browserTest("a whole page with a picture that never arrives is the timeout it was (18114)", OPTIONS, async () => {
  await load(whole(`<h1>Heading</h1><img src=/never.png alt="">`), false, async (outcome) => {
    assert.ok(outcome instanceof NavigationLoadTimeout, String(outcome));
  });
});

const answer = (drawn: boolean, readable: boolean) => ({ readyState: "complete", drawn, readable });
const text = "<p>Some words.</p>";

for (const [name, body, expected] of [
  ["is empty", "", answer(false, false)],
  ["holds only text", text, answer(true, true)],
  ["holds only a control", `<input aria-label="Name">`, answer(true, true)],
  ["is all aria-hidden", `<div aria-hidden="true">${text}<a href="/x">x</a></div>`, answer(true, false)],
  ["is all inert", `<div inert>${text}<a href="/x">x</a></div>`, answer(true, false)],
  ["has only an empty box beyond a sealing modal", `${text}<dialog id=d></dialog><script>document.getElementById("d").showModal()</script>`, answer(true, false)],
  ["has text in its sealing modal", `<p>behind</p><dialog id=d><p>In front.</p></dialog><script>document.getElementById("d").showModal()</script>`, answer(true, true)],
  ["is a canvas alone", "<canvas width=50 height=50></canvas>", answer(true, false)],
  ["is a picture with a name", `<img src="data:," alt="A red kite">`, answer(true, true)],
  ["is hidden", `<div style="display:none">${text}<a href="/x">x</a></div>`, answer(false, false)],
  ["is built in a shadow root", `<div id=h></div><script>document.getElementById("h").attachShadow({mode:"open"}).innerHTML="<p>Shadow words.</p>"</script>`, answer(true, true)],
  ["is built in a shadow root that is aria-hidden", `<div id=h aria-hidden=true></div><script>document.getElementById("h").attachShadow({mode:"open"}).innerHTML="<p>Shadow words.</p>"</script>`, answer(true, false)],
  ["is built in a same-origin frame", `<iframe srcdoc="<p>Framed words.</p>"></iframe>`, answer(true, true)],
  ["has text only in a hidden frame", `<iframe style="visibility:hidden" srcdoc="<p>Framed words.</p>"></iframe>`, answer(false, false)],
  ["has only a video's fallback text", "<video>Your browser plays no video.</video>", answer(true, false)],
  ["has text in a closed details", "<details><summary></summary>Folded words.</details>", answer(true, false)],
  ["has text a shadow host does not slot", `<div id=h>Unslotted words.</div><script>document.getElementById("h").attachShadow({mode:"open"}).innerHTML="<div style='width:50px;height:50px'></div>"</script>`, answer(true, false)],
  ["is built in a closed shadow root", `<div id=h></div><script>document.getElementById("h").attachShadow({mode:"closed"}).innerHTML="<p>Shadow words.</p>"</script>`, answer(true, false)],
  ["draws only generated content", `<style>#g::before { content: "Generated." }</style><div id=g></div>`, answer(true, false)],
  ["draws only a background", `<div style="width:50px;height:50px;background:red"></div>`, answer(true, false)],
  ["holds an empty box of no height", "<div></div><span></span>", answer(false, false)],
] as const) {
  browserTest(`a page that ${name}`, OPTIONS, async () => {
    await load(whole(body), false, async (outcome) => {
      assert.ok(!(outcome instanceof Error), String(outcome));
      assert.deepEqual(await readPageContent(), expected);
    });
  });
}

browserTest("an SVG document that draws is drawn, though it has no body", OPTIONS, async () => {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="50" height="50"><rect width="50" height="50"/></svg>`;
  await load(svg, false, async () => {
    assert.equal((await readPageContent())?.drawn, true);
  }, "image/svg+xml");
});

// The ticket's rule: the page has content and only its title was heard. That the content IS the title does not excuse it.
browserTest("a title-only read of a page whose only text is its title is page-not-read (A11-1076)", OPTIONS, async () => {
  await load(whole("<p>A page</p>"), false, async () => {
    const read = () => failIfPageNotRead(["A page"], createDiagnostics(), { pageTitle: "A page", addresses: [], read: readPageContent });
    await assert.rejects(read, (error) => faultCode(error) === "page-not-read");
  });
});
