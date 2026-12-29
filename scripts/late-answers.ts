// A11-1133: the keys our NVDA's capture logged "" although NVDA answered them before the next key, counted per key from
// the capture's own record (`ownNvdaRecord`), by the worker's judge (`answerOf`). `docs/late-speech-a11-1133.md`.
//
//   node scripts/late-answers.ts <capture file or folder>...     every answer lost, then the count per key
//
// Live text: an utterance caused by a live region is never counted. Its words alone cannot be judged, since a record
// holds no page log, so a capture that may have had live text is counted apart, as not separable.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { answerKindOf, answerOf, causedByLiveRegion } from "../src/page-speech.ts";
import { causedByAnotherKey } from "../src/own-nvda/late-answer.ts";
import type { OwnNvdaRecord } from "../src/own-nvda/session.ts";

/** A v68 capture logs a key's answer however late it came; before that, an Enter after `act()` lost one past 500 ms. */
const LATE_ANSWERS_KEPT = 68;
const ACT_LIMIT_MS = 500;
/** From here a capture marks `liveText` where the page's live regions changed; before, nothing says either way. */
const MARKS_LIVE_TEXT = 67;

type Step = OwnNvdaRecord["steps"][number];
type Late = OwnNvdaRecord["late"][number];

interface Capture {
  environment?: { captureProtocol?: number };
  diagnostics?: ({ event?: string } & Partial<OwnNvdaRecord>)[];
}

export interface Lost {
  step: number;
  key: string;
  phrase: string;
  ms: number;
  liveText: "none seen" | "not separable";
}

async function answered(step: Step, utterances: Step["utterances"]) {
  const kind = answerKindOf(step.key, { typed: step.key === "typed", inField: step.kind === "field" });
  // With no page to read, `answerOf` takes what only the page's log could call live text.
  return answerOf({ utterances, key: step.key, kind, stretch: { afterMs: 0, beforeMs: step.sentAtEpochMs }, read: async () => null });
}

/** Whether the capture logged words for the step's key. */
async function logged(step: Step, protocol: number): Promise<boolean> {
  if (step.lateAnswer) return true;
  const first = await answered(step, step.utterances);
  return !!first?.phrase && !(protocol < LATE_ANSWERS_KEPT && step.preparation && first.ms > ACT_LIMIT_MS);
}

/**
 * What was late after the step and is its key's. A record keeps speech under the step it came after, and speech before
 * the next key's `gesture` came after this one, though the worker had already sent that key. Only an `act()` that
 * follows says more: what came once its Control was sent is not this key's.
 */
function beforeNextKey(late: readonly Late[], step: Step, next: Step | undefined): readonly Late[] {
  if (!next?.preparation) return late;
  const until = next.sentAtEpochMs - next.preparation.ms - step.sentAtEpochMs;
  return late.filter((utterance) => utterance.ms < until);
}

/**
 * The steps of one capture that were logged "" and that the rule answers. A record holds no command ids, so speech a key
 * caused late is left out: it may be another key's. Before v68 it also kept what a script key's step heard from the
 * browser under the step before, so the count is an upper one.
 */
export async function lostAnswers({ environment, diagnostics = [] }: Capture): Promise<Lost[]> {
  const protocol = environment?.captureProtocol ?? 0;
  const liveTextSeen = protocol < MARKS_LIVE_TEXT || diagnostics.some(({ event }) => event === "liveText");
  const lost: Lost[] = [];
  for (const record of diagnostics) {
    const { steps, late } = record;
    if (!steps || !late) continue;
    for (const [index, step] of steps.entries()) {
      if (await logged(step, protocol)) continue;
      const after = beforeNextKey(late.filter(({ afterStep }) => afterStep === index), step, steps[index + 1])
        .filter((utterance) => !causedByAnotherKey(utterance, Number.NaN));
      const first = await answered(step, [...step.utterances, ...after].filter((utterance) => !causedByLiveRegion(utterance)));
      if (first?.phrase) lost.push({ step: index, key: step.key, phrase: first.phrase, ms: first.ms, liveText: liveTextSeen ? "not separable" : "none seen" });
    }
  }
  return lost;
}

/** The capture files under `path`: a fetched job's `<page>.p<pass>.json`, or the file itself. */
export function captureFiles(path: string): string[] {
  if (!statSync(path).isDirectory()) return [path];
  return readdirSync(path, { recursive: true, encoding: "utf8" })
    .filter((name) => /\.p\d+\.json$/.test(name)).sort().map((name) => join(path, name));
}

async function report(paths: readonly string[]): Promise<void> {
  const counts = new Map<string, { "none seen": number; "not separable": number }>();
  let captures = 0;
  let steps = 0;
  let activations = 0;
  for (const file of paths.flatMap(captureFiles)) {
    const saved = JSON.parse(readFileSync(file, "utf8")) as { capture?: Capture } & Capture;
    const capture = saved.capture ?? saved;
    const own = capture.diagnostics?.find(({ steps: kept, late }) => kept && late)?.steps;
    if (!own) continue;
    captures += 1;
    steps += own.length;
    activations += own.filter(({ kind }) => kind === "activation").length;
    for (const { step, key, phrase, ms, liveText } of await lostAnswers(capture)) {
      const count = counts.get(key) ?? { "none seen": 0, "not separable": 0 };
      count[liveText] += 1;
      counts.set(key, count);
      console.log(`${file} step ${step} ${key} ${ms} ms live text ${liveText}: ${JSON.stringify(phrase)}`);
    }
  }
  console.log(`\n${captures} captures by our NVDA, ${steps} steps, ${activations} activations. Logged "" and answered:`);
  console.log("key | no live text seen | live text not separable");
  for (const [key, count] of [...counts].sort()) console.log(`${key} | ${count["none seen"]} | ${count["not separable"]}`);
  if (!counts.size) console.log("none");
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) await report(process.argv.slice(2));
