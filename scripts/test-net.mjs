// The seat match and the rejoin schedule.
// Run: node scripts/test-net.mjs
import assert from "node:assert/strict";
import { HOST_SILENT_MS, REJOIN_FOR_MS, rejoinDelay, sameGuest } from "../main-site/js/net.js";

let n = 0;
const ok = (name, fn) => {
  fn();
  n++;
  console.log("ok -", name);
};

ok("the same stable id is the same guest", () => assert.equal(sameGuest("a", "a", "p1", "p1"), true));
ok("the same stable id with another hidden id is a stranger", () => assert.equal(sameGuest("a", "a", "p1", "p2"), false));
ok("a missing hidden id on one side does not block a reconnect", () => assert.equal(sameGuest("a", "a", "", "p2"), true));
ok("another stable id is a stranger", () => assert.equal(sameGuest("b", "a", "p1", "p1"), false));
ok("no stable id is a stranger", () => assert.equal(sameGuest("", "", "p1", "p1"), false));
ok("rejoin backs off 1.5s, 3s, then every 5s", () => {
  assert.deepEqual([0, 1, 2, 3, 9].map(rejoinDelay), [1500, 3000, 5000, 5000, 5000]);
});
ok("the rejoin window is about two minutes", () => assert.equal(REJOIN_FOR_MS, 120000));
ok("a silent host is declared gone after a few seconds", () => assert.ok(HOST_SILENT_MS >= 3000 && HOST_SILENT_MS <= 10000));
console.log(`${n} passed`);
