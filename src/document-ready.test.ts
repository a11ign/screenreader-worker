/** `recordDocumentReady` (`capture-setup.ts`): the two marks written when the page is named (A11-752). */
import { test } from "@rstest/core";
import assert from "node:assert/strict";
import { createDiagnostics } from "./capture-pure.ts";
import { recordDocumentReady } from "./capture-setup.ts";

const marks = (diag: ReturnType<typeof createDiagnostics>) => diag.entries.map(({ atMs, ...rest }) => { void atMs; return rest; });

test("documentReady keeps the spoken title and adds pageTitle; pageTargets follows with the census", async () => {
  const diag = createDiagnostics();
  const spoken = "Space and 1 more page - Profile 1 - Microsoft\u200b Edge";
  const census = { count: 2, targets: [{ url: "http://a/", attached: false }, { url: "http://b/", attached: true }] };
  await recordDocumentReady(spoken, 1, diag, async () => census);
  assert.deepEqual(marks(diag), [
    { event: "documentReady", ok: true, title: spoken, attempt: 1, pageTitle: "Space" },
    { event: "pageTargets", ...census },
  ]);
});

test("a spoken title without the browser's words has no pageTitle; an unreadable census is recorded with its reason", async () => {
  const diag = createDiagnostics();
  await recordDocumentReady("No search results", 2, diag, async () => ({ unreadable: "CDP /json/list returned HTTP 500" }));
  assert.deepEqual(marks(diag), [
    { event: "documentReady", ok: true, title: "No search results", attempt: 2 },
    { event: "pageTargets", unreadable: "CDP /json/list returned HTTP 500" },
  ]);
});
