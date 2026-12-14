// What a tab remembers of an online match across a reload.
// Run: node scripts/test-resume.mjs
import assert from "node:assert/strict";
import { packOnlineMatch, parseOnlineMatch, ONLINE_RESUME_MS } from "../main-site/js/onlinematch.js";

const match = { role: "host", code: "BCDFGH", size: 4, players: [{ name: "A", host: true }, { name: "B", host: false }], settings: { mode: "Versus" } };
const T = 1_000_000_000_000;
let n = 0;
const ok = (name, fn) => {
  fn();
  n++;
  console.log("ok -", name);
};

ok("a fresh match comes back as stored", () => {
  const back = parseOnlineMatch(packOnlineMatch(match, T), T + 1000);
  assert.deepEqual({ ...back, at: undefined }, { ...match, at: undefined });
  assert.equal(back.at, T);
});
ok("guest role is kept", () => {
  assert.equal(parseOnlineMatch(packOnlineMatch({ ...match, role: "guest" }, T), T).role, "guest");
});
ok("older than 15 minutes is gone", () => {
  assert.notEqual(parseOnlineMatch(packOnlineMatch(match, T), T + ONLINE_RESUME_MS), null);
  assert.equal(parseOnlineMatch(packOnlineMatch(match, T), T + ONLINE_RESUME_MS + 1), null);
});
ok("junk is refused", () => {
  for (const raw of [null, "", "{", "[]", "null", JSON.stringify({ ...match, at: T, role: "boss" }), JSON.stringify({ ...match, at: T, code: "ab" }), JSON.stringify({ ...match, at: T, code: "AEIOU1" }), JSON.stringify({ ...match, at: T, size: 99 }), JSON.stringify({ ...match, at: "x" }), JSON.stringify({ ...match, at: T + 10 ** 9 })]) {
    assert.equal(parseOnlineMatch(raw, T), null, String(raw));
  }
});
ok("players and settings are cleaned", () => {
  const back = parseOnlineMatch(JSON.stringify({ ...match, at: T, players: "x", settings: [1] }), T);
  assert.deepEqual(back.players, []);
  assert.deepEqual(back.settings, {});
});
console.log(`${n} passed`);
