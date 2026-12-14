// Chat rules that run without a browser: the filter, the rate limit, the
// host's relay decisions and the removed-player list.
// Run: node scripts/test-chat.mjs
import assert from "node:assert/strict";
import { cleanChat, makeRateLimit, CHAT_MAX, QUICK_CHAT } from "../main-site/js/chat-core.js";
import { ChatRelay, readChat, MAX_BANNED_PIDS } from "../main-site/js/chat.js";
import { getPlayerId, validPlayerId } from "../main-site/js/player-id.js";
import { Guest, PROTOCOL_VERSION } from "../main-site/js/net.js";

let n = 0;
const ok = (name, fn) => {
  fn();
  n++;
  console.log("ok -", name);
};

ok("cleanChat trims, collapses space, caps length", () => {
  assert.equal(cleanChat("  hello   there\n"), "hello there");
  assert.equal([...cleanChat("x".repeat(500))].length, CHAT_MAX);
  assert.equal(cleanChat("   "), null);
  assert.equal(cleanChat(42), null);
});
ok("cleanChat masks bad words and links", () => {
  assert.notEqual(cleanChat("you are a b1tch"), "you are a b1tch");
  assert.match(cleanChat("go to https://evil.example/x"), /\[link\]/);
  assert.equal(cleanChat("classic assessment"), "classic assessment");
});
ok("every quick chat survives the filter", () => {
  for (const q of QUICK_CHAT) assert.equal(cleanChat(q), q);
});
ok("rate limit is 3 per 5 s per sender", () => {
  const r = makeRateLimit();
  assert.deepEqual([0, 1, 2, 3].map((i) => r.allow("a", 1000 + i)), [true, true, true, false]);
  assert.equal(r.allow("b", 1004), true);
  assert.equal(r.allow("a", 7000), true);
});
ok("relay: drop, slow, send", () => {
  const relay = new ChatRelay();
  assert.deepEqual(relay.accept("p", 5), { action: "drop" });
  assert.deepEqual(relay.accept("p", "  "), { action: "drop" });
  assert.deepEqual(relay.accept("p", " hi  there ", 0), { action: "send", text: "hi there" });
  relay.accept("p", "a", 1);
  relay.accept("p", "b", 2);
  assert.deepEqual(relay.accept("p", "c", 3), { action: "slow" });
  assert.equal(relay.accept("q", "c", 3).action, "send");
});
ok("relay: a removed player is refused by peer id and player id", () => {
  const relay = new ChatRelay();
  relay.ban("playerABC", "peer-1");
  assert.equal(relay.isBanned("playerABC", "peer-9"), true);
  assert.equal(relay.isBanned("someoneElse", "peer-1"), true);
  assert.equal(relay.isBanned("someoneElse", "peer-2"), false);
  relay.ban(undefined, null, "");
  assert.equal(relay.isBanned(undefined, null, ""), false);
  relay.reset();
  assert.equal(relay.isBanned("playerABC"), false);
});
const memoryStorage = (init = {}) => {
  const store = new Map(Object.entries(init));
  return { store, getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)) };
};
ok("getPlayerId is stable and is not the leaderboard key", () => {
  const ls = memoryStorage({ "uwutetris.clientKey": "leaderboard-key-1" });
  globalThis.localStorage = ls;
  const id = getPlayerId();
  assert.ok(validPlayerId(id));
  assert.equal(getPlayerId(), id);
  assert.equal(ls.store.get("uwugames.playerId"), id);
  assert.notEqual(id, ls.store.get("uwutetris.clientKey"));
  delete globalThis.localStorage;
});
{
  const ls = memoryStorage({ "uwugames.playerId": "!!junk!!" });
  globalThis.localStorage = ls;
  const { getPlayerId: fresh } = await import("../main-site/js/player-id.js?junk");
  const id = fresh();
  delete globalThis.localStorage;
  assert.ok(validPlayerId(id) && id !== "!!junk!!");
  assert.equal(ls.store.get("uwugames.playerId"), id);
  n++;
  console.log("ok - a junk stored player id is replaced");
}
ok("validPlayerId rejects non-strings, short, long and bad characters", () => {
  for (const bad of [null, undefined, 42, {}, [], "short", "x".repeat(65), "has space 12345", "bad/chars-1234"]) {
    assert.equal(validPlayerId(bad), null);
  }
  assert.equal(validPlayerId("a".repeat(8)), "a".repeat(8));
  assert.equal(validPlayerId("a".repeat(64)), "a".repeat(64));
});
ok("the guest's hello carries the player id", () => {
  globalThis.localStorage = memoryStorage();
  const g = new Guest();
  const sent = [];
  g.link = { open: true, send: (m) => sent.push(m) };
  g.onLinkOpen(g.link);
  delete globalThis.localStorage;
  assert.equal(sent[0].type, "hello");
  assert.equal(sent[0].v, PROTOCOL_VERSION);
  assert.ok(validPlayerId(sent[0].pid));
});
ok("relay: a banned pid is refused under a new peer id and tab id, and survives a host reload", () => {
  const pid = "pid-kicked-1234";
  const relay = new ChatRelay();
  relay.ban("tabid1", "peer-1");
  relay.banPid(pid);
  relay.banPid("junk");
  assert.deepEqual(relay.pids(), [pid]);
  // A reload: new peer id, new tab id, same browser.
  assert.equal(relay.isBanned("tabid2", "peer-2"), false);
  assert.equal(relay.isPidBanned(pid), true);
  assert.equal(relay.isPidBanned("pid-someone-else"), false);
  assert.equal(relay.isPidBanned(undefined), false);
  // The host reloads and hosts the same code: the saved list goes back in.
  const saved = JSON.stringify(relay.pids());
  const again = new ChatRelay();
  again.restorePids(JSON.parse(saved));
  assert.equal(again.isPidBanned(pid), true);
  // A new game starts clean.
  again.reset();
  assert.equal(again.isPidBanned(pid), false);
  for (let i = 0; i < 60; i++) relay.banPid(`pid-${String(i).padStart(8, "0")}`);
  assert.equal(relay.pids().length, MAX_BANNED_PIDS);
});
ok("readChat checks what the host sent", () => {
  const seat = (v) => Number.isInteger(v) && v >= 0 && v < 8;
  assert.deepEqual(readChat({ from: 2, name: "Player 3", text: "gg" }, seat), { from: 2, name: "Player 3", text: "gg" });
  assert.equal(readChat({ from: 9, name: "x", text: "gg" }, seat), null);
  assert.equal(readChat({ from: 1, name: "x", text: 7 }, seat), null);
  assert.equal(readChat({ from: 1, text: "gg" }, seat).name, "Player 2");
  assert.equal(readChat(null, seat), null);
});
console.log(`${n} passed`);
