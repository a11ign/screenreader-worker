// The page watch's own half that needs no browser (A11-1091): what it does with a session that does not answer.
import { describe, expect, test } from "@rstest/core";
import { watchPageChanges } from "./page-changes.ts";

/** A DevTools session whose evaluate is answered only when the test says so. */
function fakeSession() {
  const opened = { count: 0, evaluated: 0 };
  let fail: (error: Error) => void = () => {};
  const open = () => {
    opened.count += 1;
    return {
      send: async (method: string) => {
        if (method === "Page.getFrameTree") return { frameTree: { frame: { id: "main" } } };
        if (method === "Page.createIsolatedWorld") return { executionContextId: 1 };
        opened.evaluated += 1;
        return new Promise((_resolve, reject) => { fail = reject; });
      },
      evaluate: async () => undefined,
      onEvent: () => undefined,
      dropped: () => false,
      close: () => undefined,
    };
  };
  return { open, opened, fail: () => fail(new Error("gone")) };
}

const question = { rect: null, recentMs: 300 };

describe("a page that does not answer", () => {
  test("is waited for no longer than answerMs, and is asked nothing more until the question is over", async () => {
    const { open, opened } = fakeSession();
    const watch = watchPageChanges({ open, answerMs: 20 });
    expect(await watch.ask(question)).toBeNull();
    expect(await watch.ask(question)).toBeNull();
    expect(opened.evaluated).toBe(1);
  });

  test("closing it while a question is out opens no further session", async () => {
    const { open, opened, fail } = fakeSession();
    const watch = watchPageChanges({ open, answerMs: 20 });
    await watch.ask(question);
    watch.close();
    fail();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(opened.count).toBe(1);
  });
});
