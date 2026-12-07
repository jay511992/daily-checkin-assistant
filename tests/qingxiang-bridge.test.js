import assert from "node:assert/strict";
import test from "node:test";
import { createQingxiangBridge } from "./helpers/qingxiang-bridge.js";

test("Qingxiang page bridge queries, claims once and records confirmed reward without credentials", async () => {
  const { state } = await createQingxiangBridge();
  assert.deepEqual(state.requests.map(call => call.method), ["GET", "POST", "GET"]);
  assert.equal(state.results.length, 1);
  assert.deepEqual(state.results[0], { status: "rewarded", amount: 0.25, balance: 12.75 });
  assert.equal(state.requests[0].path, "/api/v1/check-in/status?timezone=Asia%2FShanghai");
  assert.doesNotMatch(JSON.stringify(state.results), /page-access|auth_token/);
});

test("Qingxiang bridge stays idle on another origin, in an iframe, without context or outside task routes", async () => {
  for (const options of [
    { url: "https://attacker.example/check-in" }, { topFrame: false },
    { url: "https://gogo.aiqingxiang.xyz/dashboard" }, { transport: async () => ({}) }
  ]) {
    const { state } = await createQingxiangBridge(options);
    assert.equal(state.requests.length, 0);
    assert.equal(state.results.length, 0);
  }
});

test("Qingxiang page waits for manual login and continues within the original deadline", async () => {
  const bridge = await createQingxiangBridge({ token: null, url: "https://gogo.aiqingxiang.xyz/login?redirect=/check-in" });
  assert.equal(bridge.state.requests.length, 0);
  assert.equal(bridge.state.results.length, 0);
  bridge.state.token = "qingxiang-page-restored-1234567890";
  bridge.state.location.pathname = "/check-in";
  await bridge.advance(3000);
  assert.equal(bridge.state.results[0]?.status, "rewarded");
  assert.equal(bridge.state.requests.filter(call => call.method === "POST").length, 1);
});

test("Qingxiang bridge does not claim after cancellation or a login switch during its status request", async () => {
  for (const switched of [true, false]) {
    let live = true;
    const deadline = Date.now() + 1200000;
    const bridge = await createQingxiangBridge({
      transport: async message => message.type === "QINGXIANG_TASK_CONTEXT"
        ? live ? { runId: "qingxiang-run", deadline } : {} : {},
      fetch: async (_path, _init, state) => {
        if (switched) state.token = "another-page-account-access-1234567890";
        else live = false;
        return Response.json({ code: 0, data: state.status });
      }
    });
    assert.equal(bridge.state.requests.length, 1);
    assert.equal(bridge.state.requests.some(call => call.method === "POST"), false);
    assert.equal(bridge.state.results.some(result => result.status === "rewarded"), false);
  }
});

test("Qingxiang bridge discards confirmed account data when login changes while reading a response", async () => {
  for (const alreadyChecked of [true, false]) {
    const bridge = await createQingxiangBridge({
      status: { checked_in_today: alreadyChecked },
      fetch: async (_path, init, state) => {
        if (init.method === "POST") state.status.checked_in_today = true;
        const data = structuredClone(init.method === "POST" ? state.claim : state.status);
        return { ok: true, status: 200, async json() {
          if (alreadyChecked || state.requests.length === 3) state.token = null;
          return { code: 0, data };
        } };
      }
    });
    assert.equal(bridge.state.results[0]?.status, "needs_attention");
    assert.equal(bridge.state.results.some(result => ["rewarded", "already_checked_in"].includes(result.status)), false);
    assert.equal(bridge.state.requests.length, alreadyChecked ? 1 : 3);
  }
});

test("Qingxiang bridge ignores a confirmation received after its task was cancelled", async () => {
  const bridge = await createQingxiangBridge({ fetch: async (_path, init, state) => {
    if (init.method === "POST") state.status.checked_in_today = true;
    const data = structuredClone(init.method === "POST" ? state.claim : state.status);
    return { ok: true, status: 200, async json() {
      if (state.requests.length === 3) state.context = {};
      return { code: 0, data };
    } };
  } });
  assert.equal(bridge.state.requests.length, 3);
  assert.equal(bridge.state.results.length, 0);
});

test("Qingxiang page rechecks a conflict and never accepts an unconfirmed preview as a reward", async () => {
  for (const confirmed of [true, false]) {
    const bridge = await createQingxiangBridge({ fetch: async (_path, init, state) => {
      if (init.method === "POST") return Response.json({ code: 409 }, { status: 409 });
      return Response.json({ code: 0, data: { ...state.status, checked_in_today: state.requests.length > 1 && confirmed } });
    } });
    assert.equal(bridge.state.results[0]?.status, confirmed ? "already_checked_in" : "error");
    assert.equal(bridge.state.requests.filter(call => call.method === "POST").length, 1);
  }
});
