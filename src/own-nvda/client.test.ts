// The worker's client of the add-on's protocol 2 (A11-814, step 6), over a copy of the add-on's own fixture.
import { describe, expect, test } from "@rstest/core";
import { readFileSync } from "node:fs";
import { AddonClient, parseEvent } from "./client.ts";
import { FakeAddon } from "./fake-addon.ts";

const FIXTURE = readFileSync(new URL("./fixtures/session.jsonl", import.meta.url), "utf8");
const lines = FIXTURE.trim().split("\n");

async function takeAll(client: AddonClient): Promise<string[]> {
  const types: string[] = [];
  for (let event = await client.next(100); event; event = await client.next(20)) types.push(event.type);
  return types;
}

describe("the add-on's fixture", () => {
  test("every line parses, with the fields the session reads", () => {
    const events = lines.map(parseEvent);
    expect(events.length).toBe(lines.length);
    expect(events.find((event) => event.type === "speech")).toMatchObject({ strings: ["navigation landmark", "Main menu"], trigger: { kind: "event", name: "gainFocus" } });
    expect(events.find((event) => event.type === "scriptDone")).toMatchObject({ commandId: 7 });
  });

  test("is read whole however the bytes are cut, starting with what followed the hello, and without heartbeats", async () => {
    const addon = new FakeAddon();
    const channel = addon.channel(FIXTURE.slice(0, 250));
    const client = new AddonClient(channel);
    const socket = channel.socket as unknown as { push: (chunk: string) => void };
    socket.push(FIXTURE.slice(250, 251));
    socket.push(FIXTURE.slice(251));
    const wanted = lines.map((line) => parseEvent(line).type).filter((type) => type !== "heartbeat");
    expect(await takeAll(client)).toEqual(wanted);
    client.close();
  });
});

describe("a connection that cannot be trusted", () => {
  test.each([
    ["not JSON", "nonsense\n", /not JSON/],
    ["another protocol", '{"v":1,"seq":1,"type":"hello"}\n', /not a protocol 2 event/],
    ["speech from an add-on that sends no queued strings", '{"v":2,"seq":1,"type":"speech","raw":"[\'a\']"}\n', /no strings/],
  ])("%s fails it", async (_name, line, reason) => {
    const client = new AddonClient(new FakeAddon().channel(line));
    await expect(client.next(50)).rejects.toThrow(reason);
  });

  test("a closed socket rejects the wait and every send", async () => {
    const addon = new FakeAddon();
    const client = new AddonClient(addon.channel());
    setTimeout(() => addon.drop(), 10);
    await expect(client.next(1_000)).rejects.toThrow(/closed/);
    expect(() => client.sendKey("h", 1)).toThrow(/closed/);
  });

  test("silence past the heartbeat's limit fails it", async () => {
    const client = new AddonClient(new FakeAddon().channel(), { silentAfterMs: 40 });
    await expect(client.next(1_000)).rejects.toThrow(/nothing from the add-on for 40 ms/);
  });
});
