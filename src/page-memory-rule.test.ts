/** The runaway-interval rule (A11-700), run in node:vm against a fake timer so no browser is needed. */
import { test } from "@rstest/core";
import assert from "node:assert/strict";
import vm from "node:vm";
import { MAX_LIVE_INTERVALS_PER_CALLBACK, runawayIntervalRuleSource } from "./page-memory-rule.ts";
import { DEFAULT_FROZEN_CLOCK, preludeSource } from "./frozen-page.ts";

function pageWith(source: string) {
  const live = new Set<number>();
  let next = 1;
  const context: Record<string, unknown> = {
    performance: { now: () => 0 }, crypto: {}, addEventListener: () => undefined,
    setInterval: () => { live.add(next); return next++; },
    clearInterval: (id: number) => { live.delete(Number(id)); },
    clearTimeout: (id: number) => { live.delete(Number(id)); },
  };
  context.globalThis = context;
  vm.createContext(context);
  vm.runInContext(source, context);
  return { live, run: (code: string) => vm.runInContext(code, context) };
}

test("a callback that re-arms itself on every tick stops at the cap instead of doubling without end", () => {
  const { live, run } = pageWith(runawayIntervalRuleSource());
  run(`var tick = () => { setInterval(tick, 1000); }; setInterval(tick, 1000);`);
  for (let round = 0; round < 40; round++) for (let i = 0; i < live.size; i++) run("tick()");
  assert.equal(live.size, MAX_LIVE_INTERVALS_PER_CALLBACK, "the page's own loop, ticked 40 rounds, holds only the cap");
});

test("a page that arms a few intervals of one callback, or many different callbacks, is untouched", () => {
  const { live, run } = pageWith(runawayIntervalRuleSource());
  run(`var f = () => {}; for (let i = 0; i < ${MAX_LIVE_INTERVALS_PER_CALLBACK}; i++) setInterval(f, 100);
       for (let i = 0; i < 50; i++) setInterval(() => {}, 100);`);
  assert.equal(live.size, MAX_LIVE_INTERVALS_PER_CALLBACK + 50);
});

test("clearInterval frees a slot, and clearing a refused id is harmless", () => {
  const { live, run } = pageWith(runawayIntervalRuleSource());
  run(`var f = () => {}; var ids = []; for (let i = 0; i < ${MAX_LIVE_INTERVALS_PER_CALLBACK + 2}; i++) ids.push(setInterval(f, 100));`);
  assert.equal(live.size, MAX_LIVE_INTERVALS_PER_CALLBACK);
  assert.ok(run("ids[ids.length - 1]") < 0, "a refused interval returns an id no real timer has");
  run("clearInterval(ids[ids.length - 1]); clearInterval(ids[0]);");
  assert.equal(live.size, MAX_LIVE_INTERVALS_PER_CALLBACK - 1);
  run("setInterval(f, 100)");
  assert.equal(live.size, MAX_LIVE_INTERVALS_PER_CALLBACK, "the freed slot is usable again");
});

test("a string handler is passed through to the real setInterval unchanged", () => {
  const { live, run } = pageWith(runawayIntervalRuleSource());
  run(`for (let i = 0; i < 30; i++) setInterval("x()", 100);`);
  assert.equal(live.size, 30);
});

test("the frozen prelude carries the rule", () => {
  const { live, run } = pageWith(preludeSource(DEFAULT_FROZEN_CLOCK));
  run(`var tick = () => { setInterval(tick, 1000); }; setInterval(tick, 1000);`);
  for (let round = 0; round < 40; round++) for (let i = 0; i < live.size; i++) run("tick()");
  assert.equal(live.size, MAX_LIVE_INTERVALS_PER_CALLBACK);
});

test("clearTimeout and a string id release a slot like clearInterval does", () => {
  const { live, run } = pageWith(runawayIntervalRuleSource());
  run(`var f = () => {}; var ids = []; for (let i = 0; i < ${MAX_LIVE_INTERVALS_PER_CALLBACK}; i++) ids.push(setInterval(f, 100));
       clearTimeout(ids[0]); clearInterval(String(ids[1])); setInterval(f, 100); setInterval(f, 100); setInterval(f, 100);`);
  assert.equal(live.size, MAX_LIVE_INTERVALS_PER_CALLBACK, "two slots were freed, so two of the three new intervals were scheduled");
});
