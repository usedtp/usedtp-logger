import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";

import { installFoundry } from "../test-support/foundry-mock.mjs";

// Spec: GM request helper (backlog 4, UL-1).
// - A module registers a named request with a required validate and handler. It becomes CONFIG.queries["<module>.<name>"].
// - A player calls requestGM. It goes to game.users.activeGM with User#query; on the active GM it runs locally.
// - The handler only runs on a GM, for a sender Foundry names (query context.user, looked up in game.users),
//   with data under the size cap, under the per-sender rate limit, and only when validate returns exactly true.
// - Every outcome is { ok: true, value } or { ok: false, reason }. Nothing throws to the caller. Doubt means no.
const gm = await import("../scripts/gm-request.mjs");

let env;
const errors = [];
beforeEach(() => {
  env = installFoundry({ users: [{ id: "gmA", name: "GM", isGM: true }, { id: "p1", name: "Player One" }, { id: "p2", name: "Player Two" }], me: "p1", logger: false });
  gm._reset();
  errors.length = 0;
  gm.configure({ logError: (moduleId, label, err) => errors.push({ moduleId, label, err }) });
});

const seen = [];
function reg(o = {}) {
  seen.length = 0;
  return gm.registerGMRequest("mod-a", "move", {
    validate: d => typeof d?.x === "number",
    handler: (d, sender) => { seen.push({ d, sender: sender.id }); return d.x * 2; },
    ...o
  });
}

test("register: needs a valid module id, a valid name, validate and handler; returns the prefixed query name", () => {
  assert.equal(reg(), "mod-a.move");
  assert.equal(typeof CONFIG.queries["mod-a.move"], "function");
  assert.throws(() => gm.registerGMRequest("../x", "move", { validate: () => true, handler: () => 1 }));
  assert.throws(() => gm.registerGMRequest("mod-a", "a.b", { validate: () => true, handler: () => 1 }));
  assert.throws(() => gm.registerGMRequest("mod-a", "move", { handler: () => 1 }), /validate/);
  assert.throws(() => gm.registerGMRequest("mod-a", "move", { validate: () => true }), /handler/);
});

test("a player's request reaches the active GM and the handler sees the real sender", async () => {
  reg();
  const r = await gm.requestGM("mod-a", "move", { x: 3 });
  assert.deepEqual(r, { ok: true, value: 6 });
  assert.deepEqual(seen, [{ d: { x: 3 }, sender: "p1" }]);
});

test("the sender comes from Foundry, not from the payload", async () => {
  reg({ validate: () => true, handler: (d, sender) => sender.id });
  const r = await gm.requestGM("mod-a", "move", { userId: "gmA", from: "gmA" });
  assert.deepEqual(r, { ok: true, value: "p1" });
});

test("on the active GM the request runs locally with the GM as sender", async () => {
  reg();
  env.setUser("gmA");
  assert.deepEqual(await gm.requestGM("mod-a", "move", { x: 1 }), { ok: true, value: 2 });
  assert.equal(seen[0].sender, "gmA");
});

test("no active GM: no-gm, nothing runs", async () => {
  env = installFoundry({ users: [{ id: "p1" }], me: "p1", logger: false });
  reg();
  assert.deepEqual(await gm.requestGM("mod-a", "move", { x: 1 }), { ok: false, reason: "no-gm" });
  assert.equal(seen.length, 0);
});

test("fails closed: validate must return exactly true; a throw, false or a truthy non-true value is invalid", async () => {
  for (const validate of [() => false, () => 1, () => "yes", () => { throw new Error("bad"); }, async () => false]) {
    gm._reset();
    reg({ validate });
    assert.deepEqual(await gm.requestGM("mod-a", "move", { x: 1 }), { ok: false, reason: "invalid" });
    assert.equal(seen.length, 0);
  }
});

test("fails closed: a query handled by a client that is not a GM does nothing", async () => {
  reg();
  const r = await CONFIG.queries["mod-a.move"]({ x: 1 }, { user: game.users.get("p2") });
  assert.deepEqual(r, { ok: false, reason: "not-gm" });
  assert.equal(seen.length, 0);
});

test("fails closed: a query with no sender, or a sender that is not a world user, does nothing", async () => {
  reg();
  env.setUser("gmA");
  for (const context of [undefined, {}, { user: null }, { user: { id: "ghost", isGM: true } }]) {
    assert.deepEqual(await CONFIG.queries["mod-a.move"]({ x: 1 }, context), { ok: false, reason: "no-sender" });
  }
  assert.equal(seen.length, 0);
});

test("payload over the size cap is refused before validate runs", async () => {
  let validated = 0;
  reg({ maxBytes: 100, validate: () => { validated++; return true; } });
  const r = await gm.requestGM("mod-a", "move", { x: 1, pad: "x".repeat(200) });
  assert.deepEqual(r, { ok: false, reason: "too-big" });
  assert.equal(validated, 0);
});

test("rate limit is per sender: the over-limit request is refused, another sender still gets through", async () => {
  reg({ limit: 2, perMs: 60000 });
  assert.equal((await gm.requestGM("mod-a", "move", { x: 1 })).ok, true);
  assert.equal((await gm.requestGM("mod-a", "move", { x: 1 })).ok, true);
  assert.deepEqual(await gm.requestGM("mod-a", "move", { x: 1 }), { ok: false, reason: "rate" });
  env.setUser("p2");
  assert.equal((await gm.requestGM("mod-a", "move", { x: 1 })).ok, true);
});

test("a handler that throws gives reason error and is logged on the GM; the caller gets no exception", async () => {
  reg({ handler: () => { throw new Error("boom"); } });
  assert.deepEqual(await gm.requestGM("mod-a", "move", { x: 1 }), { ok: false, reason: "error" });
  assert.equal(errors.length, 1);
  assert.equal(errors[0].moduleId, "mod-a");
  assert.equal(errors[0].err.message, "boom");
});

test("transport failures: a timeout is timeout, anything else unreachable; a reply that is not a result is error", async () => {
  reg();
  env.query = async () => { throw new Error("The query timed out after 5000ms"); };
  assert.deepEqual(await gm.requestGM("mod-a", "move", { x: 1 }), { ok: false, reason: "timeout" });
  env.query = async () => { throw new Error("User is not active"); };
  assert.deepEqual(await gm.requestGM("mod-a", "move", { x: 1 }), { ok: false, reason: "unreachable" });
  env.query = async () => 42;
  assert.deepEqual(await gm.requestGM("mod-a", "move", { x: 1 }), { ok: false, reason: "error" });
});

test("data that is not JSON-safe is invalid on the caller and never sent", async () => {
  reg();
  let sent = 0;
  env.query = async () => { sent++; return { ok: true, value: 0 }; };
  assert.deepEqual(await gm.requestGM("mod-a", "move", { x: 1, f() {} }), { ok: false, reason: "invalid" });
  assert.equal(sent, 0);
});

test("the timeout option is passed to User#query, default 5000 ms", async () => {
  reg();
  const opts = [];
  env.query = async (name, data, toId, fromId, o) => { opts.push(o); return { ok: true, value: 0 }; };
  await gm.requestGM("mod-a", "move", { x: 1 });
  await gm.requestGM("mod-a", "move", { x: 1 }, { timeout: 900 });
  assert.deepEqual(opts.map(o => o?.timeout), [5000, 900]);
});
