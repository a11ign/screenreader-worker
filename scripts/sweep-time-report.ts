/**
 * Sweep time from a fetched fleet job's records (A11-695).
 *
 *   node scripts/sweep-time-report.ts <fetched job dir> [<second job dir>] [--model]
 *
 * Per job: the sweep time over all captures and per capture (the sum of every `sweep` mark's `prevMs + nextMs`), each
 * channel's stop and row count per pass on the six pages the ticket names, and the number of channel rows stopped
 * `deadline`/`deadline` and `silent`/`silent`. Given two jobs, the change in each. Reads only `manifest.json` and the
 * record files, and skips a record that does not parse. `--model` adds the predicted time if the leaf sweeps walked once.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

export const SIX_PAGES = [18112, 18114, 18139, 18143, 18144, 18173];
// formField is left out: its sweep activates controls, so it keeps its whole forward walk.
const LEAF = ["heading", "graphic", "link"];
/** Seconds the leaf sweep pays for its end anchor, and for the second anchor and tail check of the tail walk. */
const ANCHOR_S = 1.5, TAIL_S = 2.1;

type Mark = { event?: string, type?: string, found?: number, prevMs?: number, nextMs?: number, prevCount?: number, prevStop?: string, nextStop?: string };
export type CaptureSummary = { file: string, port: number | null, pass: number, sweepS: number, modelS: number,
  channels: Record<string, { stop: string, found: number }> };

type Capture = { diagnostics?: unknown, structure?: Record<string, unknown>, observed?: Record<string, { stop?: unknown } | undefined> };

const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : 0);

/** The seconds the model gives one sweep mark: a clean leaf sweep pays only its new rows' share of the forward walk. */
export function modelSweepS(m: Mark): number {
  const was = (num(m.prevMs) + num(m.nextMs)) / 1000;
  if (!LEAF.includes(String(m.type))) return was;
  if (m.prevStop !== "exhausted") return was + ANCHOR_S;
  const newShare = num(m.found) > 0 ? Math.max(0, num(m.found) - num(m.prevCount)) / num(m.found) : 0;
  return num(m.prevMs) / 1000 + (num(m.nextMs) / 1000) * newShare + TAIL_S;
}

export function summariseRecord(file: string, text: string, pass: number): CaptureSummary | null {
  let record: { capture?: Capture } | undefined;
  try { record = JSON.parse(text); } catch { return null; }
  const capture = record?.capture;
  if (!capture) return null;
  const marks: Mark[] = (Array.isArray(capture.diagnostics) ? (capture.diagnostics as Mark[]) : []).filter((d) => d?.event === "sweep");
  const channels: CaptureSummary["channels"] = {};
  for (const [name, o] of Object.entries(capture.observed ?? {})) {
    const stop = o?.stop as { prev?: string, next?: string } | undefined;
    if (!stop || typeof stop !== "object") continue;
    const rows = capture.structure?.[name];
    channels[name] = { stop: `${stop.prev}/${stop.next}`, found: Array.isArray(rows) ? rows.length : 0 };
  }
  const port = /_(\d+)-/.exec(file)?.[1];
  return { file, port: port ? Number(port) : null, pass,
    sweepS: marks.reduce((t, m) => t + (num(m.prevMs) + num(m.nextMs)) / 1000, 0),
    modelS: marks.reduce((t, m) => t + modelSweepS(m), 0), channels };
}

export function loadJob(dir: string): CaptureSummary[] {
  const manifest = JSON.parse(readFileSync(join(dir, "manifest.json"), "utf8"));
  const out: CaptureSummary[] = [];
  for (const c of manifest.captures ?? []) {
    if (c.status !== "done" || !c.file) continue;
    let text: string;
    try { text = readFileSync(join(dir, c.file), "utf8"); } catch { continue; }
    const s = summariseRecord(c.file, text, c.pass);
    if (s) out.push(s);
  }
  return out;
}

export function stopCounts(captures: CaptureSummary[]) {
  let deadline = 0, silent = 0;
  for (const c of captures) for (const ch of Object.values(c.channels)) {
    if (ch.stop === "deadline/deadline") deadline += 1;
    if (ch.stop === "silent/silent") silent += 1;
  }
  return { deadline, silent };
}

const total = (cs: CaptureSummary[], k: "sweepS" | "modelS") => cs.reduce((t, c) => t + c[k], 0);
const f = (n: number) => n.toFixed(1);

export function report(label: string, captures: CaptureSummary[], withModel: boolean): string[] {
  const n = captures.length, t = total(captures, "sweepS");
  const lines = [`${label}: ${n} captures, sweep time ${f(t)} s (${f(n ? t / n : 0)} s a capture)`];
  const stops = stopCounts(captures);
  lines.push(`  channel rows stopped deadline/deadline: ${stops.deadline}, silent/silent: ${stops.silent}`);
  if (withModel) lines.push(`  model, leaf sweeps walking once: ${f(total(captures, "modelS"))} s (${f(n ? total(captures, "modelS") / n : 0)} s a capture)`);
  for (const port of SIX_PAGES) {
    for (const c of captures.filter((x) => x.port === port).sort((a, b) => a.pass - b.pass)) {
      const ch = Object.entries(c.channels).map(([k, v]) => `${k} ${v.stop} ${v.found}`).join("; ");
      lines.push(`  :${port} p${c.pass}: ${f(c.sweepS)} s${withModel ? ` (model ${f(c.modelS)} s)` : ""}  ${ch}`);
    }
  }
  return lines;
}

export function compare(a: CaptureSummary[], b: CaptureSummary[]): string[] {
  const sa = stopCounts(a), sb = stopCounts(b);
  const [ta, tb] = [total(a, "sweepS"), total(b, "sweepS")];
  return [`change (second job against first): sweep time ${f(tb - ta)} s (${ta ? f(((tb - ta) / ta) * 100) : "n/a"}%), `
    + `deadline/deadline ${sb.deadline - sa.deadline}, silent/silent ${sb.silent - sa.silent}`];
}

if (process.argv[1]?.endsWith("sweep-time-report.ts")) {
  const args = process.argv.slice(2), withModel = args.includes("--model");
  const dirs = args.filter((a) => !a.startsWith("--"));
  if (dirs.length < 1 || dirs.length > 2) { console.error("usage: sweep-time-report.ts <job dir> [<second job dir>] [--model]"); process.exit(2); }
  const jobs = dirs.map(loadJob);
  jobs.forEach((j, i) => console.log(report(dirs[i], j, withModel).join("\n")));
  if (jobs.length === 2) console.log(compare(jobs[0], jobs[1]).join("\n"));
}
