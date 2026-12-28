/** A capture that read nothing of its page fails (A11-1076, A11-1073). No browser, no NVDA: the browser's answer is scripted. */
import { test } from "node:test";
import assert from "node:assert/strict";

import { faultCode } from "./capture-faults.ts";
import { createDiagnostics } from "./capture-pure.ts";
import { readPageContentAnswer, type PageContent } from "./page-content.ts";
import { failIfPageNotRead } from "./page-not-read.ts";
import { WORKER_FILES } from "./worker-files.ts";

const PORT_URL = (port: number) => `http://192.168.1.108:${port}/`;
const SPOKEN = (port: number) => `http: slash slash 192.168.1.108:${port} slash`;
const WINDOW = (title: string) => `${title} - Profile 1 - Microsoft\u200b Edge`;

const content = (over: Partial<PageContent> = {}): PageContent => ({ readyState: "complete", drawn: true, readable: true, onlyTitle: false, ...over });

type Read = { lines: string[]; browser?: PageContent | null | "throws"; title?: string; windowTitle?: string; url?: string };

async function check({ lines, browser = content(), title = "Hello", windowTitle = WINDOW(title), url = PORT_URL(1) }: Read) {
  const diag = createDiagnostics();
  diag.mark("documentReady", { ok: true, title: windowTitle });
  diag.mark("readThrough", { count: lines.length, stopReason: "repeatBottom", firstStepError: null });
  let asked = 0;
  const read = async () => { asked += 1; if (browser === "throws") throw new Error("CDP socket error"); return browser; };
  const fault = await failIfPageNotRead(lines, diag, { pageTitle: title, addresses: [url, null], read }).then(() => null, (error: unknown) => {
    if (!faultCode(error)) throw error;
    return faultCode(error);
  });
  return { fault, asked, mark: diag.entries.find((entry) => entry.event === "pageNotRead") };
}

const TABLE: [string, PageContent | null | "throws", string | null, string | null][] = [
  // the browser says, its answer, with no line at all, with only a title line
  ["nothing is drawn", content({ drawn: false, readable: false }), "page-never-drew", "page-never-drew"],
  ["content NVDA could reach", content(), "page-not-read", "page-not-read"],
  ["drawn, nothing NVDA could reach", content({ readable: false }), "page-not-read", null],
  ["the only text is the title", content({ onlyTitle: true }), "page-not-read", null],
  ["no answer", null, "page-not-read", null],
  ["the read throws", "throws", "page-not-read", null],
];

for (const [says, browser, noLine, titleOnly] of TABLE) {
  test(`${says}: an empty read and a title-only read`, async () => {
    assert.equal((await check({ lines: [], browser })).fault, noLine);
    assert.equal((await check({ lines: ["Hello"], browser })).fault, titleOnly);
    assert.equal((await check({ lines: ["blank", "Hello"], browser })).fault, titleOnly);
  });
}

test("the three jobs of A11-1073: the address read twice, on an undrawn page", async () => {
  const undrawn = content({ readyState: "loading", drawn: false, readable: false });
  for (const [port, title, windowTitle] of [
    [19663, "Sleeping Bags, Tents, Pads and Outdoor Gear Big Agnes", WINDOW("Sleeping Bags, Tents, Pads and Outdoor Gear Big Agnes")],
    [18125, "192.168.1.108:18125", WINDOW("192.168.1.108:18125")],
    [18663, "", WINDOW("192.168.1.108:18663")],
  ] as const) {
    const run = await check({ lines: [SPOKEN(port), SPOKEN(port)], browser: undrawn, title, windowTitle, url: PORT_URL(port) });
    assert.equal(run.fault, "page-never-drew", String(port));
    assert.equal(run.asked, 1);
  }
});

test("an address is a line of no page, with its path, its symbols' names or no scheme", async () => {
  const url = "http://127.0.0.1:5/a-b/index.html?q=1";
  for (const line of ["http: slash slash 127.0.0.1:5 slash a dash b slash index.html question q equals 1", "127 dot 0 dot 0 dot 1 colon 5 slash a-b slash index dot html question q equals 1"]) {
    assert.equal((await check({ lines: [line], url })).fault, "page-not-read", line);
  }
  assert.equal((await check({ lines: ["http: slash slash 127.0.0.1:5 slash another"], url })).asked, 0);
  assert.equal((await check({ lines: ["slash"], url })).asked, 0);
});

test("a title NVDA speaks with its symbols' names is still a title", async () => {
  const run = await check({ lines: ["GOV dot UK"], title: "GOV.UK", windowTitle: WINDOW("GOV dot UK") });
  assert.equal(run.fault, "page-not-read");
});

test("without a window title the document's title says what a title line is; without either, a line is the page's", async () => {
  assert.equal((await check({ lines: ["Hello"], windowTitle: "" })).asked, 1);
  assert.equal((await check({ lines: ["Hello"], title: "", windowTitle: "" })).asked, 0);
  assert.equal((await check({ lines: ["Hello"], title: "", windowTitle: WINDOW("Hello") })).asked, 1);
});

test("one line of the page beside the title asks the browser nothing and marks nothing", async () => {
  for (const line of ["heading, level 1, Hello", "Accept, button", "Profile"]) {
    const run = await check({ lines: ["Hello", line, SPOKEN(1)] });
    assert.deepEqual([run.fault, run.asked, run.mark], [null, 0, undefined], line);
  }
});

test("the mark says what was read, what the browser said and what was decided, whatever that was", async () => {
  const stands = (await check({ lines: ["Hello"], browser: content({ readable: false }) })).mark;
  assert.deepEqual([stands?.lines, stands?.stopReason, stands?.firstStepError, stands?.decision], [1, "repeatBottom", null, "stands"]);
  assert.deepEqual(stands?.content, content({ readable: false }));
  assert.equal((await check({ lines: ["Hello"], browser: null })).mark?.decision, "unchecked");
  assert.equal((await check({ lines: [] })).mark?.decision, "page-not-read");
  assert.equal((await check({ lines: [], browser: content({ drawn: false }) })).mark?.decision, "page-never-drew");
});

test("every name NVDA may give an address's symbol is left out of the comparison", async () => {
  const symbols = ["slash", "dot", "colon", "dash", "hyphen", "question", "equals", "and", "percent", "underscore", "line",
    "number", "tilde", "at", "plus"];
  for (const symbol of symbols) {
    assert.equal((await check({ lines: [`127.0.0.1:5 slash a ${symbol} b`], url: "http://127.0.0.1:5/a-b" })).asked, 1, symbol);
  }
});

test("a line with no word in it is the page's, and an empty line is not", async () => {
  assert.equal((await check({ lines: ["\u2014"] })).asked, 0);
  assert.equal((await check({ lines: ["", "  "] })).asked, 1);
});

test("with no title known from anywhere, only an address or blank is not the page's", async () => {
  const diag = createDiagnostics();
  const read = async () => content();
  await failIfPageNotRead(["undefined"], diag, { pageTitle: null, addresses: [PORT_URL(1)], read });
  assert.equal(diag.entries.length, 0);
  diag.mark("documentReady", { ok: true, title: WINDOW("Hello") });
  await assert.rejects(() => failIfPageNotRead(["Hello"], diag, { pageTitle: null, addresses: [], read }), /NVDA read nothing/);
});

test("the mark carries the read-through's own account, or null where it has none", async () => {
  const read = async () => content({ readable: false });
  for (const [readThrough, expected] of [[null, [null, null]], [{ stopReason: "stepError", firstStepError: "boom" }, ["stepError", "boom"]]] as const) {
    const diag = createDiagnostics();
    if (readThrough) diag.mark("readThrough", readThrough);
    await failIfPageNotRead(["blank"], diag, { pageTitle: "Hello", addresses: [], read });
    const mark = diag.entries.find((entry) => entry.event === "pageNotRead");
    assert.deepEqual([mark?.stopReason, mark?.firstStepError], expected);
  }
});

test("each fault says how many lines there were and what the browser said", async () => {
  const fails = (lines: string[], browser: PageContent | null) =>
    failIfPageNotRead(lines, createDiagnostics(), { pageTitle: null, addresses: [], read: async () => browser })
      .then(() => "", (error: Error) => error.message);
  assert.match(await fails([], content({ drawn: false })), /never drew: the read-through ended with 0 line/);
  assert.match(await fails([], content()), /0 line\(s\).*has content that was not heard/);
  assert.match(await fails(["blank"], content({ drawn: false })), /ended with 1 line/);
  assert.match(await fails([], null), /could not say what the page holds/);
});

test("a browser's answer is taken whole or not at all", () => {
  const whole = { readyState: "complete", drawn: true, readable: false, onlyTitle: false };
  assert.deepEqual(readPageContentAnswer(whole), whole);
  assert.deepEqual(readPageContentAnswer({ ...whole, readable: true, onlyTitle: true }), { ...whole, readable: true, onlyTitle: true });
  for (const key of Object.keys(whole)) assert.equal(readPageContentAnswer({ ...whole, [key]: undefined }), null, key);
});

test("both new files are deployed with the worker", () => {
  for (const file of ["page-content.ts", "page-not-read.ts"]) assert.ok(WORKER_FILES.includes(file), file);
});
