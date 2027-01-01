// Real-page check for A11-974: node scripts/held-pages-check.ts <url> [<url>...] [--dump <dir>] [--press <pause ms>] [--one-tree] [--fixtures]
// Does a page stand still under `frozenPage.holdTimers`? Each URL is opened STARTS times, each time in a NEW Chromium as a
// capture does, and reloaded once. It prints a hash of the accessibility tree when the hold ended and WATCH_MS later, and
// what the `timersHeld` mark says, with `movedMs` and `void`. Exit 1 unless every first load of a URL gives one hash and every reload gives one. With `--one-tree`: first loads and reloads must give one hash together, and a URL stops at its second. `--fixtures` adds the small pages of each kind of load. With `--press`: one start, Enter on the first button, then Tabs; exit 1 if void.
// Not part of `pnpm test`: it needs the page server. Linux Chromium without NVDA: it says nothing about what NVDA reads.
import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { DEFAULT_FROZEN_CLOCK, openFrozenGuard, resolverRuleSwitch } from "../src/frozen-page.ts";
import { loadSite } from "../src/held-loads-harness.ts";
import { heldMoves, type HeldDocument } from "../src/held-timers.ts";
import { press, type Mark } from "../src/held-timers-harness.ts";
import { connect, launch, until, type Cdp, type Json } from "../src/js-dialog-chromium-harness.ts";

const STARTS = 5;
const WATCH_MS = 10_000;
const TABS = 7;
/** The delays of `--fixtures`, one after another: each load of a small page is answered at a different time. */
const DELAYS_MS = [0, 700, 40, 400, 150, 900, 5, 550, 250, 80];
const FIXTURES = ["script", "fetch", "xhr", "media", "slow-body", "chain"];

const KEYS: readonly [string, number, string?][] = [["Enter", 13, "\r"], ...Array.from({ length: TABS }, (): [string, number] => ["Tab", 9])];

const args = process.argv.slice(2);
const dumpAt = args.indexOf("--dump");
const dump = dumpAt === -1 ? null : args.splice(dumpAt, 2)[1];
if (dump) mkdirSync(dump, { recursive: true });
const oneTreeAt = args.indexOf("--one-tree");
const isOneTree = oneTreeAt !== -1;
if (isOneTree) args.splice(oneTreeAt, 1);
const fixturesAt = args.indexOf("--fixtures");
if (fixturesAt !== -1) args.splice(fixturesAt, 1, ...(await fixtureUrls()));
const pressAt = args.indexOf("--press");
const pressPauseMs = pressAt === -1 ? null : pauseOf(args.splice(pressAt, 2)[1]);

/** The small pages of `--fixtures`, served by a site of this run's own. */
async function fixtureUrls() {
  let served = 0;
  const { url } = await loadSite(() => DELAYS_MS[served++ % DELAYS_MS.length] ?? 0);
  return FIXTURES.map((name) => `${url}${name}.html`);
}

/** What `--dump` calls the trees of one `start` of `url`: the small pages of one site share its port. */
function labelOf(url: string, start: number) {
  const name = FIXTURES.find((fixture) => url.endsWith(`/${fixture}.html`));
  return [new URL(url).port, name, start].filter(Boolean).join("-");
}

function pauseOf(text: string | undefined) {
  const ms = Number(text);
  if (Number.isNaN(ms)) throw new TypeError("--press needs the pause in milliseconds");
  return ms;
}

/** With `--press`: Enter on the first button of `url`, then the Tabs. Answers whether the capture is void. */
async function isVoidAfterKeys(url: string) {
  return inNewBrowser(url, async ({ page, end }) => {
    await page.evaluate("document.querySelector('button').focus()");
    for (const [index, key] of KEYS.entries()) {
      console.log(`${url} input ${index + 1} ${await pressed(page, key, `${new URL(url).port}-${pressPauseMs}-${index}`)}`);
    }
    return reported(url, await end());
  });
}

/** Prints the verdict on `url` from what its capture ended with (`held`, `verdict`, `documents`), and answers whether it is void. */
function reported(url: string, { held, verdict, documents }: Awaited<ReturnType<typeof ended>>) {
  const piles = documents.reduce((all, d) => all + d.framePiles, 0);
  console.log(`${url} ${verdict}, ceilings ${held.ceilings?.length ?? 0}, frame piles ${piles}`);
  return held.void as boolean;
}

/**
 * One key of `page` after the pause, its move paid as the worker pays it: what the move took and the tree's hash after it,
 * the tree kept as `label`. The `key` is its name, its `code` and the `text` it types.
 */
async function pressed(page: Cdp, [key, code, text]: [string, number, string?], label: string) {
  await new Promise((resolve) => setTimeout(resolve, pressPauseMs ?? 0));
  const started = Date.now();
  await press(page, key, code, text);
  await heldMoves()?.pay();
  const ms = Date.now() - started;
  return `${key}: ${ms} ms, tree ${hashKept(await tree(page), label)}`;
}

/** `body` in a new browser of its own, as a capture has, with `url` prepared. */
async function inNewBrowser<T>(url: string, body: (open: Awaited<ReturnType<typeof prepared>>) => Promise<T>) {
  const browser = await launch("about:blank", undefined, [resolverRuleSwitch(new URL(url).hostname), "--window-size=1920,1080"]);
  try {
    return await body(await prepared(browser.port, url));
  } finally {
    await browser.stop();
  }
}

/** The guard on the page of the browser at `port`, with `url` loaded and prepared. */
async function prepared(port: number, url: string) {
  const marks: Mark[] = [];
  const guard = await openFrozenGuard({ port, host: new URL(url).hostname, clock: DEFAULT_FROZEN_CLOCK, holdTimers: true, diag: { mark: (event, detail) => marks.push({ event, detail }) } });
  const page = await connect(port);
  await page.send("Page.navigate", { url });
  await loaded(page);
  await guard.prepare();
  return { page, guard, end: async () => ended(guard, page, marks) };
}

/** Closes the `guard` and its `page`, and answers what the `timersHeld` mark among `marks` says. */
async function ended(guard: Awaited<ReturnType<typeof openFrozenGuard>>, page: Cdp, marks: readonly Mark[]) {
  await guard.close();
  page.close();
  const held = marks.find((mark) => mark.event === "timersHeld")?.detail as Json;
  return { held, verdict: `void ${held.void} ${held.voidReasons.join(",")}`, documents: held.documents as HeldDocument[] };
}

/** What a reader of `page` could meet: the role, name and value of every node the tree does not ignore, in order. */
async function tree(page: Cdp): Promise<string> {
  const { nodes } = await page.send("Accessibility.getFullAXTree");
  return (nodes as Json[]).filter((node) => !node.ignored)
    .map((node) => [node.role?.value, node.name?.value ?? "", node.value?.value ?? ""].join(" | ")).join("\n");
}

/** The short hash of a tree's `text`; with `--dump` the tree itself is written as `label`. */
function hashKept(text: string, label: string) {
  if (dump) writeFileSync(join(dump, `${label}.txt`), text);
  return createHash("sha256").update(text).digest("hex").slice(0, 12);
}

const isSplit = (runs: Parameters<typeof hashesOf>[0]) => hashesOf(runs).size > 1;

/** Every hash of `runs`, first loads and reloads alike. */
function hashesOf(runs: readonly Awaited<ReturnType<typeof oneStart>>[]) {
  return new Set(runs.flatMap(({ first, reload }) => [first.at, first.later, reload.at, reload.later]));
}

async function oneStart(url: string, label: string) {
  return inNewBrowser(url, async ({ page, guard, end }) => {
    const first = await readTwice(page, `${label}-load`);
    await page.evaluate("window.before = true");
    await page.send("Page.reload");
    await loaded(page);
    await guard.prepare();
    const reload = await readTwice(page, `${label}-reload`);
    const { verdict, documents } = await end();
    return { first, reload, verdict, documents: documents.filter((d) => d.wait !== "notWaited") };
  });
}

async function readTwice(page: Cdp, label: string): Promise<{ at: string; later: string }> {
  const at = hashKept(await tree(page), `${label}-at`);
  await new Promise((resolve) => setTimeout(resolve, WATCH_MS));
  return { at, later: hashKept(await tree(page), `${label}-later`) };
}

const loaded = (page: Cdp) => until("the page to load", 60_000, async () =>
  (await page.evaluate("!window.before && location.protocol.startsWith('http') && document.readyState === 'complete'").catch(() => false)) === true);

const summary = (d: HeldDocument) => `${d.path} ${d.wait} moved ${d.movedMs}ms waiting i${d.parked.intervals}/c${d.parked.chains}/f${d.parked.frameLoops}/t${d.parked.timeouts}`
  + ` unprompted ${d.changes.unprompted.count}${d.changes.unprompted.first.map((c) => ` [+${c.msAfterHold}ms ${c.kind} ${c.attribute ?? ""} ${c.element}${c.text ? " text" : ""}]`).slice(0, 4).join("")}`;

let failed = false;
for (const url of args) {
  if (pressPauseMs !== null) {
    failed = await isVoidAfterKeys(url) || failed;
    continue;
  }
  const runs: Awaited<ReturnType<typeof oneStart>>[] = [];
  for (let start = 1; start <= STARTS && !(isOneTree && isSplit(runs)); start++) {
    const run = await oneStart(url, labelOf(url, start));
    runs.push(run);
    console.log(`${url} start ${start}: load ${run.first.at}/${run.first.later} reload ${run.reload.at}/${run.reload.later} ${run.verdict}`);
    for (const document of run.documents) console.log(`    ${summary(document)}`);
  }
  const distinct = (pick: (run: (typeof runs)[number]) => { at: string; later: string }) => new Set(runs.flatMap((run) => [pick(run).at, pick(run).later])).size;
  const [firsts, reloads] = [distinct((run) => run.first), distinct((run) => run.reload)];
  const hasMoved = firsts !== 1 || reloads !== 1;
  const isNotOne = isOneTree && isSplit(runs);
  if (hasMoved || isNotOne) failed = true;
  console.log(`${url}: ${firsts} hash(es) over ${runs.length} first loads, ${reloads} over ${runs.length} reloads, ${hashesOf(runs).size} over both`);
}
process.exit(failed ? 1 : 0);
