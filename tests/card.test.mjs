import assert from "node:assert/strict";
import test from "node:test";
import { fakeHass, loadCard } from "./harness.mjs";

const card = loadCard(new URL("../sentinel-chat-card.js", import.meta.url).pathname);

test("registers only the Sentinel element names", () => {
  for (const tag of ["sentinel-chat-card", "sentinel-chat-card-editor"]) {
    assert.ok(card.defined.has(tag), tag);
  }
  assert.ok(!card.defined.has("k93-ans-chat-card"));
});

test("uses the sentinel websocket prefix when available", async () => {
  card.evaluate("wsPrefix = null");
  const api = new (card.evaluate("SentinelApi"))();
  api.hass = fakeHass(() => ({ chatrooms: [] }));
  await api.call("chat/list_rooms");
  assert.deepEqual(api.hass.calls, ["sentinel/chat/list_rooms"]);
});

test("propagates non-fallback errors", async () => {
  card.evaluate("wsPrefix = null");
  const api = new (card.evaluate("SentinelApi"))();
  api.hass = fakeHass(() => {
    throw { code: "access_denied" };
  });
  await assert.rejects(api.call("chat/list_messages", { chatroom_id: "x" }), { code: "access_denied" });
  assert.deepEqual(api.hass.calls, ["sentinel/chat/list_messages"]);
});

test("ignores messages from a room that is no longer selected", async () => {
  const el = new (card.defined.get("sentinel-chat-card"))();
  el._config = { message_limit: 50 };
  el._render = () => {};
  el._activeRoomId = "b";
  el._messages = [{ id: "b1" }];
  el._api.hass = fakeHass(() => ({ messages: [{ id: "a1" }] }));
  await el._fetchMessages("a");
  assert.equal(el._messages[0].id, "b1");
});

function chatCard(respond) {
  card.evaluate("wsPrefix = 'sentinel'");
  card.timers.length = 0;
  const el = new (card.defined.get("sentinel-chat-card"))();
  el._config = { chatroom_id: "", message_limit: 50 };
  el._render = () => {};
  const log = [];
  const hass = fakeHass((msg) => {
    log.push(msg.type.split("/").at(-1));
    return respond(msg);
  });
  hass.connection.subscribeMessage = async (onEvent, msg) => {
    log.push("subscribe");
    respond(msg);
    el.emit = onEvent;
    return () => log.push("unsubscribe");
  };
  return { el, hass, log };
}
const ROOMS = { chatrooms: [{ id: "a", unread_count: 0 }, { id: "b", unread_count: 0 }] };
const respondOk = (msg) => (msg.type.endsWith("list_rooms") ? ROOMS : { messages: [] });

test("retries until Sentinel is available, and subscribes before loading messages", async () => {
  let available = false;
  const { el, hass, log } = chatCard((msg) => {
    if (!available) throw { code: "not_loaded" };
    return respondOk(msg);
  });
  el.hass = hass;
  await new Promise(setImmediate);
  assert.equal(card.timers.length, 1);
  available = true;
  await card.timers.pop().fn();
  assert.equal(el._activeRoomId, "a");
  assert.deepEqual(log.slice(1, 4), ["list_rooms", "subscribe", "list_messages"]);
});

test("switching rooms and removing the card ends the old subscription", async () => {
  const { el, hass, log } = chatCard(respondOk);
  el.hass = hass;
  await new Promise(setImmediate);
  await el._selectRoom("b");
  assert.equal(log.filter((entry) => entry === "unsubscribe").length, 1);
  el.disconnectedCallback();
  assert.equal(log.filter((entry) => entry === "unsubscribe").length, 2);
  assert.equal(el._unsubscribeRoom, null);
});

test("a room without access is shown as such, without retrying", async () => {
  const { el, hass } = chatCard((msg) => {
    if (msg.type.endsWith("subscribe")) throw { code: "access_denied" };
    return respondOk(msg);
  });
  el.hass = hass;
  await new Promise(setImmediate);
  assert.ok(el._accessDenied);
  assert.equal(card.timers.length, 0);
});
