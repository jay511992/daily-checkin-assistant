import assert from "node:assert/strict";
import test from "node:test";
import { validateProtocolAccount, readProtocolAccountBalance, runProtocolCheckin } from "../protocol-checkin.js";
import { refreshProtocolSession } from "../protocol-session.js";

const token = "qingxiang-test-access-1234567890";
const profile = { id: 31, username: "qing-a", balance: 12.5 };
const pending = { enabled: true, checked_in_today: false, today_reward: 0.25, balance: 12.5 };
const checked = { ...pending, checked_in_today: true, balance: 12.75 };

function transport(replies) {
  const calls = [];
  return { calls, fetch: async (url, options = {}) => {
    calls.push({ url, ...options });
    const reply = replies[calls.length - 1];
    assert.notEqual(reply, undefined, `Unexpected request: ${options.method} ${url}`);
    return reply instanceof Response ? reply : Response.json({ code: 0, data: reply });
  } };
}

test("Qingxiang validates identity and reads dollars without submitting a claim", async () => {
  const api = transport([profile]);
  assert.deepEqual(await validateProtocolAccount("qingxiang", token, api.fetch), {
    externalId: "31", identityLabel: "qing-a", balance: 12.5
  });
  assert.equal(api.calls[0].url, "https://gogo.aiqingxiang.xyz/api/v1/auth/me");
  assert.equal(api.calls[0].headers["X-User-UI-Request"], "1");
  const balanceApi = transport([profile]);
  assert.equal((await readProtocolAccountBalance("qingxiang", token, balanceApi.fetch, { expectedExternalId: "31" })).balance, 12.5);
  assert.deepEqual(balanceApi.calls.map(call => call.method), ["GET"]);
});

test("Qingxiang queries its distinct status before posting and confirms actual reward afterwards", async () => {
  const api = transport([profile, pending, { already_checked_in: false, reward_amount: 0.25 }, checked]);
  const result = await runProtocolCheckin("qingxiang", token, api.fetch, { expectedExternalId: "31" });
  assert.equal(result.status, "rewarded");
  assert.equal(result.amount, 0.25);
  assert.equal(result.balance, 12.75);
  assert.deepEqual(api.calls.map(call => [new URL(call.url).pathname, call.method]), [
    ["/api/v1/auth/me", "GET"], ["/api/v1/check-in/status", "GET"],
    ["/api/v1/check-in", "POST"], ["/api/v1/check-in/status", "GET"]
  ]);
  assert.equal(new URL(api.calls[1].url).searchParams.get("timezone"), "Asia/Shanghai");
  assert.ok(api.calls.every(call => call.credentials === "omit" && call.headers.Authorization === `Bearer ${token}`));
});

test("Qingxiang never posts for an existing claim, a disabled site, or malformed status", async () => {
  for (const [status, expected] of [
    [checked, "already_checked_in"], [{ ...pending, enabled: false }, "unavailable"],
    [{ enabled: true }, "error"], [{ ...pending, checked_in_today: "false" }, "error"],
    [{ ...pending, enabled: "yes" }, "error"]
  ]) {
    const api = transport([profile, status]);
    const result = await runProtocolCheckin("qingxiang", token, api.fetch);
    assert.equal(result.status, expected);
    assert.equal(api.calls.some(call => call.method === "POST"), false);
    if (expected !== "already_checked_in") assert.equal(result.amount, undefined);
  }
});

test("Qingxiang rejects a different identity before querying or claiming", async () => {
  const api = transport([profile]);
  const result = await runProtocolCheckin("qingxiang", token, api.fetch, { expectedExternalId: "32" });
  assert.equal(result.status, "needs_login");
  assert.deepEqual(api.calls.map(call => call.method), ["GET"]);
});

test("Qingxiang rechecks a conflicting POST once and does not submit again", async () => {
  for (const reply of [
    Response.json({ code: 409 }, { status: 409 }),
    { already_checked_in: true }
  ]) {
    const api = transport([profile, pending, reply, checked]);
    const result = await runProtocolCheckin("qingxiang", token, api.fetch);
    assert.equal(result.status, "already_checked_in");
    assert.equal(result.amount, 0.25);
    assert.equal(api.calls.filter(call => call.method === "POST").length, 1);
  }
});

test("Qingxiang does not turn a preview or an unconfirmed POST into a reward", async () => {
  const api = transport([profile, pending, {}, pending]);
  const result = await runProtocolCheckin("qingxiang", token, api.fetch);
  assert.equal(result.status, "error");
  assert.equal(result.amount, undefined);
});

test("Qingxiang classifies login, verification and cancellation without leaking responses", async () => {
  for (const [http, expected] of [[401, "needs_login"], [403, "needs_attention"], [503, "error"]]) {
    const api = transport([new Response(`service ${token}`, { status: http })]);
    const result = await runProtocolCheckin("qingxiang", token, api.fetch);
    assert.equal(result.status, expected);
    assert.doesNotMatch(JSON.stringify(result), /qingxiang-test-access|service/);
  }
  const controller = new AbortController();
  const api = transport([profile, pending]);
  const result = await runProtocolCheckin("qingxiang", token, async (url, options) => {
    const reply = await api.fetch(url, options);
    if (url.includes("check-in/status")) controller.abort();
    return reply;
  }, { signal: controller.signal });
  assert.equal(result.status, "cancelled");
  assert.equal(api.calls.some(call => call.method === "POST"), false);
});

test("Qingxiang renews saved sessions through its own auth endpoint", async () => {
  const calls = [];
  const result = await refreshProtocolSession({ site: "qingxiang", token, refreshToken: "qingxiang-test-refresh-1234567890" }, {
    fetchImpl: async (url, options) => {
      calls.push({ url, ...options });
      return Response.json({ code: 0, data: { access_token: "qingxiang-renewed-access-1234567890",
        refresh_token: "qingxiang-renewed-refresh-1234567890", expires_in: 3600 } });
    }
  });
  assert.equal(result.status, "refreshed");
  assert.equal(result.token, "qingxiang-renewed-access-1234567890");
  assert.equal(calls[0].url, "https://gogo.aiqingxiang.xyz/api/v1/auth/refresh");
  assert.equal(calls[0].credentials, "omit");
});
