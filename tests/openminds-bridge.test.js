import assert from "node:assert/strict";
import test from "node:test";
import { createOpenmindsBridge } from "./helpers/openminds-bridge.js";

test("OpenMinds task bridge confirms already-claimed state without clicking the iframe or posting", async () => {
  const { state } = await createOpenmindsBridge({ status: { claimed_today: true, claimed_amount: 8.66, balance: 720.19 } });
  assert.deepEqual(state.results, [{ status: "already_checked_in", amount: 8.66, balance: 720.19 }]);
  assert.deepEqual(state.requests.map(request => request.method), ["GET", "GET"]);
});

test("OpenMinds bridge only claims available daily credits and confirms the result", async () => {
  const { state } = await createOpenmindsBridge();
  assert.equal(state.results[0].status, "rewarded");
  assert.equal(state.results[0].amount, 8.66);
  assert.equal(state.results[0].balance, 200);
  assert.deepEqual(state.requests.map(request => [request.path, request.method]), [
    ["/api/v1/auth/me", "GET"], ["/claim/api/status", "GET"], ["/claim/api/daily", "POST"], ["/claim/api/status", "GET"]
  ]);
});

test("OpenMinds bridge avoids claims for full balances, paused sites and malformed availability", async () => {
  for (const [status, expected] of [[{ available: 0 }, "unavailable"], [{ enabled: false }, "unavailable"],
    [{ claimed_today: "false" }, "error"], [{ available: null }, "error"]]) {
    const { state } = await createOpenmindsBridge({ status });
    assert.equal(state.results[0].status, expected);
    assert.equal(state.requests.some(request => request.method === "POST"), false);
    if (status.available === 0) assert.equal(state.results[0].reason, "balance_full");
  }
});

test("OpenMinds bridge waits for login and rejects subframes, foreign origins and inactive tasks", async () => {
  const waiting = await createOpenmindsBridge({ token: null });
  assert.equal(waiting.state.requests.length, 0);
  waiting.state.token = "openminds-new-page-fixture".repeat(2);
  await waiting.advance(3000);
  assert.equal(waiting.state.results[0].status, "rewarded");
  for (const options of [{ topFrame: false }, { url: "https://attacker.example/custom/claim" },
    { url: "https://openminds.one/dashboard" }, { transport: () => ({}) }]) {
    const { state } = await createOpenmindsBridge(options);
    assert.equal(state.requests.length, 0);
    assert.equal(state.results.length, 0);
  }
});

test("OpenMinds bridge stops before POST after token or task changes", async () => {
  for (const change of [state => { state.token = "another-user-fixture".repeat(2); }, state => { state.context = {}; }]) {
    const { state } = await createOpenmindsBridge({ fetch(path, options, state) {
      if (path === "/claim/api/status") change(state);
      return Response.json(path === "/api/v1/auth/me" ? { code: 0, data: state.profile } : state.status);
    } });
    assert.equal(state.requests.some(request => request.method === "POST"), false);
    assert.equal(state.results.some(result => result.status === "rewarded"), false);
  }
});
