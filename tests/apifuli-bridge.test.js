import assert from "node:assert/strict";
import test from "node:test";
import { createApifuliBridge } from "./helpers/apifuli-bridge.js";

test("APIFuli page checks before posting and reports confirmed yuan reward with own balance", async () => {
  const { state } = await createApifuliBridge();
  assert.deepEqual(state.requests.map(call => [new URL(call.path, state.location).pathname, call.method]), [
    ["/api/v1/auth/me", "GET"], ["/api/v1/redeem/checkin", "GET"],
    ["/api/v1/redeem/checkin", "POST"], ["/api/v1/redeem/checkin", "GET"], ["/api/v1/auth/me", "GET"]
  ]);
  assert.deepEqual(state.results, [{ status: "rewarded", amount: 1, balance: 13.5 }]);
});

test("APIFuli page skips confirmed, disabled and malformed states without submitting", async () => {
  for (const [status, expected] of [[{ checked_in: true }, "already_checked_in"],
    [{ enabled: false }, "unavailable"], [{ checked_in: "false" }, "error"], [{ enabled: null }, "error"]]) {
    const { state } = await createApifuliBridge({ status });
    assert.equal(state.results[0].status, expected);
    assert.equal(state.requests.some(call => call.method === "POST"), false);
    if (expected !== "already_checked_in") assert.equal(state.results[0].amount, undefined);
  }
});

test("APIFuli page rechecks conflicting claims and never submits a second time", async () => {
  const { state } = await createApifuliBridge({ fetch: async (path, init, state) => {
    if (init.method === "POST") {
      state.status.checked_in = true;
      return Response.json({ code: 409 }, { status: 409 });
    }
    return Response.json({ code: 0, data: path.includes("/auth/me") ? state.profile : state.status });
  } });
  assert.equal(state.results[0].status, "already_checked_in");
  assert.equal(state.requests.filter(call => call.method === "POST").length, 1);
});

test("APIFuli page waits for login and resumes the same task", async () => {
  const bridge = await createApifuliBridge({ token: null, url: "https://apifuli.com/login" });
  assert.equal(bridge.state.requests.length, 0);
  bridge.state.location.pathname = "/checkin";
  bridge.state.token = "apifuli-login-fixture".repeat(2);
  await bridge.advance(3000);
  assert.equal(bridge.state.results[0].status, "rewarded");
});

test("APIFuli page refuses changed sessions, cancelled contexts, frames and foreign origins", async () => {
  for (const change of [state => { state.token = "apifuli-switched-fixture".repeat(2); },
    state => { state.context = {}; }, state => { state.location.pathname = "/login"; }]) {
    const { state } = await createApifuliBridge({ fetch: async (_path, _init, state) => {
      change(state);
      return Response.json({ code: 0, data: state.profile });
    } });
    assert.equal(state.requests.some(call => call.method === "POST"), false);
    assert.equal(state.results.some(result => ["rewarded", "already_checked_in"].includes(result.status)), false);
  }
  for (const options of [{ topFrame: false }, { url: "https://foreign.example/checkin" }]) {
    const { state } = await createApifuliBridge(options);
    assert.equal(state.messages.length, 0);
    assert.equal(state.listeners.length, 0);
  }
});

test("APIFuli page preserves confirmed check-in when balance identity changes", async () => {
  const { state } = await createApifuliBridge({ fetch: async (path, init, state) => {
    if (init.method === "POST") { state.status.checked_in = true; state.profile.id = 99; }
    return Response.json({ code: 0, data: path.includes("/auth/me") ? state.profile : state.status });
  } });
  assert.equal(state.results[0].status, "rewarded");
  assert.equal(state.results[0].balance, undefined);
});

test("APIFuli captures its top-level session without starting a task on other site paths", async () => {
  const { state } = await createApifuliBridge({ url: "https://apifuli.com/dashboard", storage: {
    refresh_token: "page-refresh-fixture".repeat(2), token_expires_at: "1900000000000"
  } });
  let session;
  state.listeners[0]({ type: "CAPTURE_PROTOCOL_ACCOUNT_TOKEN", site: "apifuli" }, {}, value => { session = value; });
  assert.equal(session.token, state.token);
  assert.equal(session.expiresAt, 1900000000000);
  assert.equal(session.refreshToken, "page-refresh-fixture".repeat(2));
  assert.equal(state.requests.length, 0);
  assert.equal(state.messages.length, 0);
});
