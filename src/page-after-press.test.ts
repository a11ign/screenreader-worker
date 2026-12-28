// A11-1049: what the watch makes of what the browser says, over a scripted session. The real browser is in the -chromium test.
import { expect, test } from "@rstest/core";
import { rs } from "@rstest/core";
import * as browserSession from "./browser-session.ts" with { rstest: "importActual" };
import { watchPageAfterPress } from "./page-after-press.ts";

const world = rs.hoisted(() => ({
  event: null as unknown as (method: string, params?: object) => void,
  page: null as null | { readyState: string; origin: number; changes: number },
  dropped: false,
}));

rs.mock("./browser-session.ts", () => ({
  ...browserSession,
  installPageStateWatch: async () => {}, restorePageAsLoaded: async () => ({ asLoaded: false, changed: ["unreadable"] }),
  openPageSession: () => ({
    onEvent: (listener: typeof world.event) => { world.event = listener; },
    send: async (method: string) => (method === "Page.getFrameTree" ? { frameTree: { frame: { id: "main" } } } : {}),
    evaluate: async () => world.page,
    dropped: () => world.dropped,
    close: () => undefined,
  }),
}));

test("the page's own navigation is busy until it stopped and loaded; a frame's is not; what cannot be asked is busy", async () => {
  world.page = { readyState: "complete", origin: 1, changes: 0 };
  const watch = await watchPageAfterPress();
  const still = { busy: false, revision: "0|1|0" };
  expect(await watch.read()).toEqual(still);
  world.event("Page.frameStartedLoading", { frameId: "other" });
  expect(await watch.read()).toEqual(still);
  world.event("Page.frameStartedLoading", { frameId: "main" });
  expect(await watch.read()).toEqual({ busy: true, revision: "1|1|0" });
  world.event("Page.frameStoppedLoading", { frameId: "main" });
  expect(await watch.read()).toEqual({ busy: false, revision: "1|1|0" });
  world.event("Page.navigatedWithinDocument", { frameId: "main" });
  expect(await watch.read()).toEqual({ busy: false, revision: "2|1|0" });
  world.page = { readyState: "interactive", origin: 2, changes: 0 };
  expect((await watch.read()).busy).toBe(true);
  world.page = null;
  expect(await watch.read()).toEqual({ busy: true, revision: "2|unread" });
  world.dropped = true;
  expect(await watch.read()).toEqual({ busy: true, revision: "dropped" });
});
