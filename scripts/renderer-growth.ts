#!/usr/bin/env node
/**
 * A11-700: what grows in a page's renderer, watched in Playwright's Chromium on Linux.
 *
 * Loads a frozen page under the capture's settings (the resolver-rule switch, the prelude, an empty profile, a
 * 1920x1080 window, the frozen scroll pass) and samples the renderer's RSS and CDP metrics every 2 s, one JSON
 * line per sample. The helpers come from src/frozen-page.ts, never copied.
 *
 *   node scripts/renderer-growth.ts <url> [--arm idle|tab|tab-nojs] [--seconds 180] [--profile-seconds 0]
 *
 * Run it through `agent-org budget run --name=A11-700-growth -- node scripts/renderer-growth.ts <url> ...`.
 */
import { readFileSync, readdirSync, mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright";
import { runawayIntervalRuleSource } from "../src/page-memory-rule.ts";
import { DEFAULT_FROZEN_CLOCK, frozenHostOf, preludeSource, resolverRuleSwitch, scrollPass } from "../src/frozen-page.ts";

const args = process.argv.slice(2);
const url = args.find((a) => /^https?:/.test(a));
const opt = (name: string, fallback: string | null) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : fallback; };
if (!url) { console.error("usage: renderer-growth.ts <url> [--arm idle|tab|tab-nojs] [--seconds N] [--profile-seconds N] [--out file] [--stop-mb 6000] [--without-interval-rule]"); process.exit(2); }
const arm = opt("arm", "tab");
const seconds = Number(opt("seconds", "180"));
const profileSeconds = Number(opt("profile-seconds", "0"));
const out = opt("out", null);
/** Stop an arm once the renderer passes this, so a page that grows without end cannot take the host. */
type HeapNode = { callFrame: { functionName: string; url: string; lineNumber: number }; selfSize: number; children: HeapNode[] };
const stopMb = Number(opt("stop-mb", "6000"));
/** `--without-interval-rule` runs the prelude as it was before A11-700, for the A/B. */
const withoutRule = args.includes("--without-interval-rule");
const SAMPLE_MS = 2000;

const rssMb = (pid: number) => {
  try { return Math.round(Number(/VmRSS:\s+(\d+) kB/.exec(readFileSync(`/proc/${pid}/status`, "utf8"))?.[1] ?? 0) / 1024); } catch { return null; }
};

/** Renderer processes of THIS run's profile: found by the profile dir in the command line, as the worker does on Windows. */
const rendererPidsOf = (dir: string) => readdirSync("/proc").filter((d) => /^\d+$/.test(d)).filter((d) => {
  try { const c = readFileSync(`/proc/${d}/cmdline`, "utf8"); return c.includes(dir) && c.includes("--type=renderer"); } catch { return false; }
}).map(Number);

const profileDir = mkdtempSync(join(tmpdir(), "a11-700-"));
const context = await chromium.launchPersistentContext(profileDir, {
  headless: true,
  channel: "chromium", // the new headless: a real process-per-site Chromium, so a renderer is a process of its own
  viewport: { width: 1920, height: 1080 },
  javaScriptEnabled: arm !== "tab-nojs",
  args: [resolverRuleSwitch(frozenHostOf(url))],
});
const lines: string[] = [];
const emit = (o: Record<string, unknown>) => { const l = JSON.stringify(o); lines.push(l); console.log(l); };
try {
  const page = context.pages()[0] ?? await context.newPage();
  if (arm !== "tab-nojs") await page.addInitScript(withoutRule ? preludeSource(DEFAULT_FROZEN_CLOCK).replace(runawayIntervalRuleSource(), "") : preludeSource(DEFAULT_FROZEN_CLOCK));
  const cdp = await context.newCDPSession(page);
  await cdp.send("Performance.enable");
  const { targetInfo } = await cdp.send("Target.getTargetInfo");
  await page.goto(url, { waitUntil: "load" });
  await page.waitForTimeout(3500);
  if (arm !== "tab-nojs") {
    const prep = await scrollPass({
      inFlight: () => 0, now: Date.now, sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
      scrollStep: () => page.evaluate(`(() => { window.scrollBy(0, innerHeight * 0.9); const h = document.documentElement.scrollHeight;
        return { y: scrollY, height: h, viewport: innerHeight, atBottom: scrollY + innerHeight >= h - 2 }; })()`),
      scrollToTop: () => page.evaluate("window.scrollTo(0, 0)"),
    });
    emit({ phase: "scrollPass", ...prep });
  }
  // the renderer: the largest renderer of this run's profile.
  const peakOf = () => Math.max(0, ...rendererPidsOf(profileDir).map((p) => rssMb(p) ?? 0));
  emit({ phase: "start", url, arm, targetId: targetInfo.targetId, rendererPids: rendererPidsOf(profileDir) });

  const started = Date.now();
  let tabTimer = null;
  if (arm !== "idle") tabTimer = setInterval(() => { page.keyboard.press("Tab").catch(() => undefined); }, 250);
  let profiled = false;
  for (let t = 0; Date.now() - started < seconds * 1000; t += SAMPLE_MS) {
    await new Promise((r) => setTimeout(r, SAMPLE_MS));
    const rss = peakOf();
    const m = Object.fromEntries((await cdp.send("Performance.getMetrics")).metrics.map((x) => [x.name, x.value]));
    emit({ tSec: Math.round((Date.now() - started) / 1000), rssMb: rss, jsHeapMb: Math.round(m.JSHeapUsedSize / 1048576),
      nodes: m.Nodes, layoutObjects: m.LayoutObjects, documents: m.Documents, listeners: m.JSEventListeners });
    if (rss > stopMb) { emit({ phase: "stopped", reason: `renderer passed ${stopMb} MB` }); break; }
    if (profileSeconds && !profiled && Date.now() - started > (seconds - profileSeconds) * 1000) {
      profiled = true;
      await cdp.send("HeapProfiler.enable");
      await cdp.send("HeapProfiler.startSampling", { samplingInterval: 32768, includeObjectsCollectedByMajorGC: true, includeObjectsCollectedByMinorGC: true });
      await new Promise((r) => setTimeout(r, profileSeconds * 1000));
      const { profile } = await cdp.send("HeapProfiler.stopSampling");
      const flat = new Map();
      const walk = (n: HeapNode): void => { const k = `${n.callFrame.functionName || "(anon)"} ${n.callFrame.url}:${n.callFrame.lineNumber}`;
        flat.set(k, (flat.get(k) ?? 0) + n.selfSize); n.children.forEach(walk); };
      walk(profile.head);
      emit({ phase: "heapSampling", top: [...flat].sort((a, b) => b[1] - a[1]).slice(0, 12).map(([k, v]) => ({ site: k, kb: Math.round(v / 1024) })) });
    }
  }
  if (tabTimer) clearInterval(tabTimer);
  emit({ phase: "end", peakRssMb: Math.max(...lines.map((l) => JSON.parse(l).rssMb ?? 0)) });
} finally {
  await context.close().catch(() => undefined);
  if (out) writeFileSync(out, lines.join("\n") + "\n");
  rmSync(profileDir, { recursive: true, force: true });
}
