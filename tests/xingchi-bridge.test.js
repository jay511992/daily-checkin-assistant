import assert from "node:assert/strict";
import test from "node:test";
import { createBridge, OLD_TOKEN, NEW_TOKEN, expiredResponse, statusResponse, rewardResponse } from "./helpers/xingchi-bridge.js";

const methods = bridge => bridge.state.requests.map(request => request.method);

test("Xingchi waits for site-native token restoration after a startup 401", async () => {
  const bridge = await createBridge({ request: message => message.token === OLD_TOKEN
    ? expiredResponse : message.method === "GET" ? statusResponse() : rewardResponse });
  assert.equal(bridge.state.results.length, 0, "a recoverable startup 401 must not end the task");
  assert.deepEqual(methods(bridge), ["GET"]);
  await bridge.advance(30);
  bridge.state.token = NEW_TOKEN;
  await bridge.advance(3000);
  assert.deepEqual(methods(bridge), ["GET", "GET", "POST", "GET"]);
  assert.deepEqual(bridge.state.requests.map(request => request.token), [OLD_TOKEN, NEW_TOKEN, NEW_TOKEN, NEW_TOKEN]);
  assert.equal(bridge.state.results.length, 1);
  assert.equal(bridge.state.results[0].status, "rewarded");
  assert.equal(bridge.state.results[0].amount, 300);
  assert.equal(bridge.state.results[0].balance, 12.5);
  assert.equal(bridge.state.requests.at(-1).path, "/auth/me");
  assert.doesNotMatch(JSON.stringify(bridge.state.results), /demo-auth-token/);
});

test("Xingchi sees a token restored while the rejected request was in flight", async () => {
  const bridge = await createBridge({ request(message, state) {
    if (message.token === OLD_TOKEN) { state.token = NEW_TOKEN; return expiredResponse; }
    return statusResponse(true, { amount: null });
  } });
  assert.deepEqual(methods(bridge), ["GET", "GET", "GET"]);
  assert.equal(bridge.state.results[0].status, "already_checked_in");
  assert.equal(bridge.state.results[0].amount, null);
});

test("Xingchi re-queries after a rejected POST instead of blindly repeating it", async () => {
  let claimed = false;
  const bridge = await createBridge({ request(message, state) {
    if (message.method === "GET") return statusResponse(claimed);
    claimed = true; // Another page/device confirms today's claim during recovery.
    state.token = NEW_TOKEN;
    return expiredResponse;
  } });
  assert.deepEqual(methods(bridge), ["GET", "POST", "GET", "GET"]);
  assert.equal(bridge.state.results[0].status, "already_checked_in");
  assert.equal(bridge.state.results[0].amount, null);
});

test("Xingchi rechecks a renewed or switched session between GET and POST", async () => {
  const bridge = await createBridge({ request(message, state) {
    assert.equal(message.method, "GET");
    if (message.token === OLD_TOKEN) { state.token = NEW_TOKEN; return statusResponse(); }
    return statusResponse(true);
  } });
  assert.deepEqual(methods(bridge), ["GET", "GET", "GET"]);
  assert.equal(bridge.state.results[0].status, "already_checked_in");
});

test("Xingchi continues in the same task after a normal manual login", async () => {
  const bridge = await createBridge({ token: null, url: "https://xingchiapi.com/login?redirect=/dashboard" });
  assert.deepEqual(methods(bridge), []);
  assert.deepEqual(bridge.state.results, []);
  bridge.state.token = NEW_TOKEN;
  await bridge.advance(3000);
  assert.deepEqual(methods(bridge), [], "a token alone must not submit from the login page");
  bridge.state.location.pathname = "/dashboard";
  await bridge.advance(3000);
  assert.deepEqual(methods(bridge), ["GET", "POST", "GET"]);
  assert.equal(bridge.state.results[0].status, "rewarded");
});

test("Xingchi login waiting keeps the original task deadline", async () => {
  const bridge = await createBridge({ request: () => expiredResponse, remaining: 16000 });
  assert.equal(bridge.state.results.length, 0);
  await bridge.advance(6001);
  assert.deepEqual(methods(bridge), ["GET"]);
  assert.equal(bridge.state.results[0].status, "needs_login");
  assert.match(bridge.state.results[0].message, /登录会话未恢复/);
});

test("Xingchi abandons a cancelled/replaced task while waiting for login", async () => {
  const bridge = await createBridge({ request: () => expiredResponse });
  bridge.state.context = { runId: "another-run" };
  bridge.state.token = NEW_TOKEN;
  await bridge.advance(3000);
  await bridge.advance(3000);
  assert.deepEqual(methods(bridge), ["GET"]);
  assert.deepEqual(bridge.state.results, []);
});

test("Xingchi network and token-related service errors do not become login failures", async () => {
  for (const response of [
    { error: "无法连接星驰 API" },
    { ok: false, httpStatus: 503, body: { code: "SERVICE_UNAVAILABLE", message: "token quota service unavailable" } }
  ]) {
    const bridge = await createBridge({ request: () => response });
    assert.equal(bridge.state.results[0].status, "error");
    assert.deepEqual(methods(bridge), ["GET"]);
    assert.equal(bridge.state.timers.length, 0);
  }
});

test("Xingchi forbidden/security challenges require attention, not token rotation", async () => {
  for (const response of [
    { ok: false, httpStatus: 403, body: { message: "token not allowed" } },
    { ok: false, httpStatus: 401, body: { message: "Turnstile verification required" } }
  ]) {
    const bridge = await createBridge({ request: () => response });
    assert.equal(bridge.state.results[0].status, "needs_attention");
    assert.deepEqual(methods(bridge), ["GET"]);
    assert.equal(bridge.state.timers.length, 0);
  }
});

test("Xingchi bounds repeated rejections of newly restored tokens", async () => {
  const bridge = await createBridge({ request(message, state) {
    state.token = `${NEW_TOKEN}-${state.requests.length}`;
    return expiredResponse;
  } });
  assert.deepEqual(methods(bridge), ["GET", "GET", "GET"]);
  assert.equal(bridge.state.results.length, 1);
  assert.equal(bridge.state.results[0].status, "error");
});

test("Xingchi never submits an unconfirmed or disabled check-in status", async () => {
  for (const response of [statusResponse(false, { enabled: false }), { ok: true, httpStatus: 200, body: { code: 0, data: {} } }]) {
    const bridge = await createBridge({ request: () => response });
    assert.deepEqual(methods(bridge), ["GET"]);
    assert.equal(bridge.state.results[0].status, "error");
  }
});

test("Xingchi does nothing outside its site or without an active task", async () => {
  const otherSite = await createBridge({ url: "https://example.com/dashboard" });
  assert.deepEqual(otherSite.state.messages, []);
  const noTask = await createBridge({ transport: async () => ({}) });
  assert.deepEqual(noTask.state.requests, []);
  assert.deepEqual(noTask.state.results, []);
});
