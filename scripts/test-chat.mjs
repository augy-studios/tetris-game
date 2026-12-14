// Chat rules that run without a browser: the filter, the rate limit, the
// host's relay decisions and the removed-player list.
// Run: node scripts/test-chat.mjs
import assert from "node:assert/strict";
import { cleanChat, makeRateLimit, CHAT_MAX, QUICK_CHAT } from "../main-site/js/chat-core.js";
import { ChatRelay, readChat } from "../main-site/js/chat.js";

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
ok("readChat checks what the host sent", () => {
  const seat = (v) => Number.isInteger(v) && v >= 0 && v < 8;
  assert.deepEqual(readChat({ from: 2, name: "Player 3", text: "gg" }, seat), { from: 2, name: "Player 3", text: "gg" });
  assert.equal(readChat({ from: 9, name: "x", text: "gg" }, seat), null);
  assert.equal(readChat({ from: 1, name: "x", text: 7 }, seat), null);
  assert.equal(readChat({ from: 1, text: "gg" }, seat).name, "Player 2");
  assert.equal(readChat(null, seat), null);
});
console.log(`${n} passed`);
