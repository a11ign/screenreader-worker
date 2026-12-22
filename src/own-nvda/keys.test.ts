// The own backend presses what guidepup presses (A11-814, step 6): each command's key, checked against guidepup's table.
import { describe, expect, test } from "@rstest/core";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { characterKey, nvdaKey, OWN_KEYBOARD_COMMANDS } from "./keys.ts";

type GuidepupCommand = { representation: string };
const require_ = createRequire(import.meta.url);
// guidepup's table alone: its root throws where no screen reader exists.
const table = require_(require_.resolve("@guidepup/guidepup/manifest.json").replace(/manifest\.json$/, "lib/windows/NVDA/keyCodeCommands.js")) as {
  keyCodeCommands: Record<string, GuidepupCommand>;
};

/** guidepup's "NVDA-Control-Space bar" and ours, "NVDA+control+space", in one spelling. */
const spelling = (text: string) => text.toLowerCase().replace(/ (arrow|bar)/g, (_match, word) => (word === "arrow" ? "arrow" : ""))
  .replaceAll(/[-+]/g, " ").split(" ").filter(Boolean).join(" ");

describe("the commands", () => {
  test.each(Object.entries(OWN_KEYBOARD_COMMANDS))("%s is the key guidepup presses", (name, command) => {
    expect(spelling(command.key)).toBe(spelling(table.keyCodeCommands[name]!.representation));
  });

  test("every command the worker names is one of ours", () => {
    const source = ["../capture-probes.ts", "../capture-setup.ts", "../configured-walk-focus.ts"]
      .map((file) => readFileSync(new URL(file, import.meta.url), "utf8")).join("\n");
    const named = [...source.matchAll(/(?:keyboardCommands|K)\.([a-z]\w+)|"(moveTo\w+)"/g)].map((match) => match[1] ?? match[2]!);
    expect(named.length).toBeGreaterThan(20);
    expect([...new Set(named)].filter((name) => !OWN_KEYBOARD_COMMANDS[name])).toEqual([]);
  });
});

describe("a key as the worker writes it, as NVDA names it", () => {
  test.each([["ArrowDown", "downarrow"], ["Control+Home", "control+home"], ["Shift+Tab", "shift+tab"], ["Control+a", "control+a"], ["Escape", "escape"], ["h", "h"], ["Down", "downarrow"], ["Right", "rightarrow"], ["ArrowRight", "rightarrow"], ["PageDown", "pagedown"]])(
    "%s", (worker, nvda) => expect(nvdaKey(worker)).toBe(nvda));

  test("the plus character is named, since + joins the parts of a key", () => {
    expect(characterKey("+")).toBe("plus");
    expect(characterKey("A")).toBe("A");
  });
});
