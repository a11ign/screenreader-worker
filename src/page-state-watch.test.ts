// What the page's answer is read as (A11-1046). No browser: the page's own side is in `page-state-watch-chromium.test.ts`.
import { test } from "@rstest/core";
import assert from "node:assert/strict";

import { readPageSinceLoad } from "./page-state-watch.ts";

test("an answer that cannot be read is never 'as loaded'", () => {
  for (const value of [null, undefined, {}, { asLoaded: true }, { changed: [] }, { asLoaded: "yes", changed: [] }]) {
    assert.deepEqual(readPageSinceLoad(value), { asLoaded: false, changed: ["unreadable"] });
  }
});

test("'as loaded' needs the page to say so and to name no change; only names are kept", () => {
  assert.deepEqual(readPageSinceLoad({ asLoaded: true, changed: [] }), { asLoaded: true, changed: [] });
  assert.deepEqual(readPageSinceLoad({ asLoaded: false, changed: [] }), { asLoaded: false, changed: [] });
  assert.deepEqual(readPageSinceLoad({ asLoaded: true, changed: ["dom", 7] }), { asLoaded: false, changed: ["dom"] });
});
