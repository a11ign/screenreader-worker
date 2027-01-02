import assert from "node:assert/strict";

import { test } from "@rstest/core";

import { IDLE_MAX_MS, IDLE_QUIET_MS, requestBook } from "./frozen-page.ts";

const CHUNKED = { "transfer-encoding": "chunked" };

function book() {
  const clock = { at: 0 };
  const requests = requestBook(() => clock.at);
  const send = (key: string, type = "Fetch", url = "http://p/data") => { requests.sent(key, { url, type, loaderId: "l" }); };
  return { clock, requests, send };
}

test("an answered fetch holds the wait until it has said nothing for a quiet period, and is then counted as unread", () => {
  const { clock, requests, send } = book();
  send("p:1");
  requests.answered("1", CHUNKED, "p");
  clock.at = IDLE_QUIET_MS - 1;
  assert.equal(requests.size(), 1);
  assert.equal(requests.unread(), 0);
  clock.at = IDLE_QUIET_MS;
  assert.equal(requests.size(), 0);
  assert.equal(requests.unread(), 1);
});

test("a part of the body makes the fetch count again, for a quiet period from that part", () => {
  const { clock, requests, send } = book();
  send("p:1");
  requests.answered("1", CHUNKED, "p");
  clock.at = 2 * IDLE_QUIET_MS;
  requests.received("1", 10, "p");
  clock.at += IDLE_QUIET_MS - 1;
  assert.equal(requests.size(), 1);
  clock.at += 1;
  assert.equal(requests.size(), 0);
});

test("an end still ends a fetch that went silent", () => {
  const { clock, requests, send } = book();
  send("p:1");
  requests.answered("1", CHUNKED, "p");
  clock.at = IDLE_QUIET_MS;
  requests.ended("1", "p");
  assert.equal(requests.unread(), 0);
});

test("a fetch that has not been answered counts however long it takes", () => {
  const { clock, requests, send } = book();
  send("p:1");
  clock.at = IDLE_MAX_MS * 3;
  assert.equal(requests.size(), 1);
  assert.equal(requests.unread(), 0);
});

test("an answered script, XHR, image, stylesheet and document go on counting", () => {
  const { clock, requests, send } = book();
  const types = ["Script", "XHR", "Image", "Stylesheet", "Document"];
  for (const [id, type] of types.entries()) {
    send(`p:${id}`, type, `http://p/${type}`);
    requests.answered(String(id), CHUNKED, "p");
  }
  clock.at = IDLE_MAX_MS;
  assert.equal(requests.size(), types.length);
  assert.equal(requests.unread(), 0);
});

test("a request sent again under the same id counts again", () => {
  const { clock, requests, send } = book();
  send("p:1");
  requests.answered("1", CHUNKED, "p");
  clock.at = IDLE_QUIET_MS;
  send("p:1");
  clock.at = IDLE_MAX_MS;
  assert.equal(requests.size(), 1);
});

test("giving up leaves a silent fetch's address to be waited for, and still gives up one whose parts keep coming", () => {
  const { clock, requests, send } = book();
  send("p:unread", "Fetch", "http://p/unread");
  send("p:stream", "Fetch", "http://p/stream");
  requests.answered("unread", CHUNKED, "p");
  clock.at = IDLE_MAX_MS - 2 * IDLE_QUIET_MS;
  requests.answered("stream", CHUNKED, "p");
  clock.at = IDLE_MAX_MS;
  requests.received("stream", 10, "p");
  requests.giveUp();
  send("p:2", "Fetch", "http://p/unread");
  send("p:3", "Fetch", "http://p/stream");
  assert.equal(requests.size(), 1, "only the next request to the silent fetch's address");
});

test("giving up still gives up a fetch that spoke within two quiet periods: it may have held the wait", () => {
  const { clock, requests, send } = book();
  send("p:1");
  clock.at = IDLE_MAX_MS - 2 * IDLE_QUIET_MS + 1;
  requests.answered("1", CHUNKED, "p");
  clock.at = IDLE_MAX_MS;
  requests.giveUp();
  send("p:2");
  assert.equal(requests.size(), 0);
});

test("a fetch answered on a worker's session follows the same rule", () => {
  const { clock, requests, send } = book();
  send("w:1");
  send("p:1", "Script");
  requests.answered("1", CHUNKED, "w");
  clock.at = IDLE_QUIET_MS;
  assert.equal(requests.size(), 1, "the page's own request of the same id is another one");
  assert.equal(requests.unread(), 1);
});
