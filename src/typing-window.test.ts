/**
 * A11-913: THE TYPING WINDOW CLOSES WHEN THE TYPING HAS ARRIVED. The real input watch over a fake CDP connection, whose
 * page reports each character when the test says so.
 */
import { strict as assert } from "node:assert";
import { test } from "@rstest/core";

import { INPUT_WATCH_BINDING, startInputWatch, unexpectedInput, type CdpLike } from "./browse-mode-guard.ts";
import { typeInWindow } from "./capture-probes.ts";

async function watched() {
  let emit: (data: string) => void = () => {};
  const cdp: CdpLike = {
    send: async () => ({ result: { value: { installed: true, framesNotWatched: 0 } } }),
    onEvent: (handler) => {
      emit = (data) => handler("Runtime.bindingCalled", { name: INPUT_WATCH_BINDING, payload: JSON.stringify({ data }) });
    },
  };
  return { watch: await startInputWatch(cdp), report: (data: string) => emit(data) };
}

const spoken = async () => "heard";

test("a last character reported after the type call returns is inside the window", async () => {
  const { watch, report } = await watched();
  const heard = await typeInWindow("123", {
    type: async () => { report("1"); report("2"); setTimeout(() => report("3"), 60); },
    heard: spoken,
  }, watch, 5000);
  assert.equal(heard, "heard");
  assert.deepEqual(watch.entries().map((entry) => [entry.data, entry.window]), [["1", "typing"], ["2", "typing"], ["3", "typing"]]);
  assert.deepEqual(unexpectedInput(watch.entries()), []);
});

test("a field that reports fewer characters closes the window at the bound, and a key typed after it is still a fault", async () => {
  const { watch, report } = await watched();
  const started = Date.now();
  await typeInWindow("123456", { type: async () => report("1"), heard: spoken }, watch, 100);
  const took = Date.now() - started;
  assert.ok(took >= 100 && took < 1000, `waited to the bound and no further: ${took} ms`);
  report("H");
  assert.deepEqual(unexpectedInput(watch.entries()).map((entry) => entry.data), ["H"]);
});
