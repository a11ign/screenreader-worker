// Real-page check for A11-974: node scripts/held-pages-check.ts <url> [<url>...] [--dump <dir>]
// Does a page stand still under `frozenPage.holdTimers`? Each URL is opened STARTS times, each time in a NEW Chromium as a
// capture does, and reloaded once. It prints a hash of the accessibility tree when the hold ended and WATCH_MS later, and
// what the `timersHeld` mark says, with `movedMs` and `void`. Exit 1 unless every first load of a URL gives one hash and every reload gives one.
// Not part of `pnpm test`: it needs the page server. Linux Chromium without NVDA: it says nothing about what NVDA reads.
import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { DEFAULT_FROZEN_CLOCK, openFrozenGuard, resolverRuleSwitch } from "../src/frozen-page.ts";
import type { HeldDocument } from "../src/held-timers.ts";
import { connect, launch, until, type Cdp, type Json } from "../src/js-dialog-chromium-harness.ts";

const STARTS = 5;
const WATCH_MS = 10_000;

const args = process.argv.slice(2);
const dumpAt = args.indexOf("--dump");
const dump = dumpAt === -1 ? null : args.splice(dumpAt, 2)[1];
if (dump) mkdirSync(dump, { recursive: true });

/** What a reader could meet: the role, name and value of every node the tree does not ignore, in order. */
async function tree(page: Cdp): Promise<string> {
  const { nodes } = await page.send("Accessibility.getFullAXTree");
  return (nodes as Json[]).filter((node) => !node.ignored)
    .map((node) => [node.role?.value, node.name?.value ?? "", node.value?.value ?? ""].join(" | ")).join("\n");
}

async function readTwice(page: Cdp, label: string): Promise<{ at: string; later: string }> {
  const hashOf = (text: string, when: string) => {
    if (dump) writeFileSync(join(dump, `${label}-${when}.txt`), text);
    return createHash("sha256").update(text).digest("hex").slice(0, 12);
  };
  const at = hashOf(await tree(page), "at");
  await new Promise((resolve) => setTimeout(resolve, WATCH_MS));
  return { at, later: hashOf(await tree(page), "later") };
}

const loaded = (page: Cdp) => until("the page to load", 60_000, async () =>
  (await page.evaluate("!window.before && location.protocol.startsWith('http') && document.readyState === 'complete'").catch(() => false)) === true);

async function oneStart(url: string, label: string) {
  const browser = await launch("about:blank", undefined, [resolverRuleSwitch(new URL(url).hostname), "--window-size=1920,1080"]);
  const marks: { event: string; detail?: Json }[] = [];
  try {
    const guard = await openFrozenGuard({ port: browser.port, host: new URL(url).hostname, clock: DEFAULT_FROZEN_CLOCK, holdTimers: true, diag: { mark: (event, detail) => marks.push({ event, detail }) } });
    const page = await connect(browser.port);
    await page.send("Page.navigate", { url });
    await loaded(page);
    await guard.prepare();
    const first = await readTwice(page, `${label}-load`);
    await page.evaluate("window.before = true");
    await page.send("Page.reload");
    await loaded(page);
    await guard.prepare();
    const reload = await readTwice(page, `${label}-reload`);
    await guard.close();
    page.close();
    const held = marks.find((mark) => mark.event === "timersHeld")!.detail;
    const documents = held.documents as HeldDocument[];
    return { first, reload, verdict: `void ${held.void} ${held.voidReasons.join(",")}`, documents: documents.filter((d) => d.wait !== "notWaited") };
  } finally {
    await browser.stop();
  }
}

const summary = (d: HeldDocument) => `${d.path} ${d.wait} moved ${d.movedMs}ms waiting i${d.parked.intervals}/c${d.parked.chains}/f${d.parked.frameLoops}/t${d.parked.timeouts}`
  + ` unprompted ${d.changes.unprompted.count}${d.changes.unprompted.first.map((c) => ` [+${c.msAfterHold}ms ${c.kind} ${c.attribute ?? ""} ${c.element}${c.text ? " text" : ""}]`).slice(0, 4).join("")}`;

let failed = false;
for (const url of args) {
  const runs: Awaited<ReturnType<typeof oneStart>>[] = [];
  for (let start = 1; start <= STARTS; start++) {
    const run = await oneStart(url, `${new URL(url).port}-${start}`);
    runs.push(run);
    console.log(`${url} start ${start}: load ${run.first.at}/${run.first.later} reload ${run.reload.at}/${run.reload.later} ${run.verdict}`);
    for (const document of run.documents) console.log(`    ${summary(document)}`);
  }
  const distinct = (pick: (run: (typeof runs)[number]) => { at: string; later: string }) => new Set(runs.flatMap((run) => [pick(run).at, pick(run).later])).size;
  const [firsts, reloads] = [distinct((run) => run.first), distinct((run) => run.reload)];
  if (firsts !== 1 || reloads !== 1) failed = true;
  console.log(`${url}: ${firsts} hash(es) over ${STARTS} first loads, ${reloads} over ${STARTS} reloads`);
}
process.exit(failed ? 1 : 0);
