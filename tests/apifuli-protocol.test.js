import assert from "node:assert/strict";
import test from "node:test";
import { validateProtocolAccount, readProtocolAccountBalance, runProtocolCheckin } from "../protocol-checkin.js";
import { refreshProtocolSession } from "../protocol-session.js";

const token = "apifuli-test-access-token-value";
const profile = { id: 41, username: "fuli-a", balance: 12.5 };
const pending = { enabled: true, checked_in: false, reward: 1, date: "2026-12-07", consecutive_days: 0 };
const checked = { ...pending, checked_in: true };

function transport(replies) {
  const calls = [];
  return { calls, fetch: async (url, options = {}) => {
    calls.push({ url, ...options });
    const reply = replies[calls.length - 1];
    assert.notEqual(reply, undefined, `Unexpected request: ${options.method} ${url}`);
    return reply instanceof Response ? reply : Response.json({ code: 0, data: reply });
  } };
}

test("APIFuli account validation and balance refresh read identity without a check-in POST", async () => {
  const api = transport([profile]);
  assert.deepEqual(await validateProtocolAccount("apifuli", token, api.fetch), {
    externalId: "41", identityLabel: "fuli-a", balance: 12.5
  });
  assert.equal(api.calls[0].url, "https://apifuli.com/api/v1/auth/me");
  const balanceApi = transport([profile]);
  const balance = await readProtocolAccountBalance("apifuli", token, balanceApi.fetch, { expectedExternalId: "41" });
  assert.equal(balance.balance, 12.5);
  assert.deepEqual(balanceApi.calls.map(call => call.method), ["GET"]);
});

test("APIFuli checks status before submitting, confirms again and reads the same account balance", async () => {
  const api = transport([profile, pending, { ...checked, reward: 0.00012345 },
    { ...checked, reward: 0.00012345 }, { ...profile, balance: 12.50012345 }]);
  const result = await runProtocolCheckin("apifuli", token, api.fetch, { expectedExternalId: "41" });
  assert.equal(result.status, "rewarded");
  assert.equal(result.amount, 0.00012345);
  assert.equal(result.balance, 12.50012345);
  assert.deepEqual(api.calls.map(call => [new URL(call.url).pathname, call.method]), [
    ["/api/v1/auth/me", "GET"], ["/api/v1/redeem/checkin", "GET"],
    ["/api/v1/redeem/checkin", "POST"], ["/api/v1/redeem/checkin", "GET"], ["/api/v1/auth/me", "GET"]
  ]);
  assert.equal(new URL(api.calls[1].url).searchParams.get("timezone"), "Asia/Shanghai");
  assert.ok(api.calls.every(call => call.credentials === "omit" && call.headers.Authorization === `Bearer ${token}`));
});

test("APIFuli never posts for confirmed, disabled or malformed status", async () => {
  for (const [status, expected] of [
    [checked, "already_checked_in"], [{ ...pending, enabled: false }, "unavailable"],
    [{ enabled: true }, "error"], [{ ...pending, checked_in: "false" }, "error"],
    [{ ...pending, enabled: "yes" }, "error"]
  ]) {
    const api = transport([profile, status]);
    const result = await runProtocolCheckin("apifuli", token, api.fetch);
    assert.equal(result.status, expected);
    assert.equal(api.calls.some(call => call.method === "POST"), false);
    if (expected !== "already_checked_in") assert.equal(result.amount, undefined);
    else assert.equal(result.balance, 12.5);
  }
});

test("APIFuli rejects the wrong identity before querying or claiming", async () => {
  const api = transport([profile]);
  assert.equal((await runProtocolCheckin("apifuli", token, api.fetch, { expectedExternalId: "42" })).status, "needs_login");
  assert.deepEqual(api.calls.map(call => call.method), ["GET"]);
});

test("APIFuli conflicting POST only rechecks once and uses confirmed reward", async () => {
  const api = transport([profile, pending, Response.json({ code: 409 }, { status: 409 }),
    { ...checked, reward: 2 }, { ...profile, balance: 14.5 }]);
  const result = await runProtocolCheckin("apifuli", token, api.fetch, { expectedExternalId: "41" });
  assert.equal(result.status, "already_checked_in");
  assert.equal(result.amount, 2);
  assert.equal(result.balance, 14.5);
  assert.equal(api.calls.filter(call => call.method === "POST").length, 1);
});

test("APIFuli never reports preview rewards or unconfirmed submissions as claimed", async () => {
  const api = transport([profile, pending, { ...checked, reward: 99 }, pending]);
  const result = await runProtocolCheckin("apifuli", token, api.fetch);
  assert.equal(result.status, "error");
  assert.equal(result.amount, undefined);
  const missing = transport([profile, pending, { checked_in: true }, { enabled: true, checked_in: true }, profile]);
  const confirmed = await runProtocolCheckin("apifuli", token, missing.fetch);
  assert.equal(confirmed.status, "rewarded");
  assert.equal(confirmed.amount, undefined);
});

test("APIFuli keeps confirmed check-in when balance refresh fails or identity changes", async () => {
  for (const balance of [Response.json({ code: 503 }, { status: 503 }), { ...profile, id: 99 }]) {
    const api = transport([profile, pending, checked, checked, balance]);
    const result = await runProtocolCheckin("apifuli", token, api.fetch, { expectedExternalId: "41" });
    assert.equal(result.status, "rewarded");
    assert.equal(result.amount, 1);
    assert.equal(result.balance, undefined);
    assert.ok(["error", "needs_login"].includes(result.balanceError));
  }
});

test("APIFuli classifies authorization, verification, network and cancellation safely", async () => {
  for (const [http, expected] of [[401, "needs_login"], [403, "needs_attention"], [503, "error"]]) {
    const api = transport([new Response(`raw ${token}`, { status: http })]);
    const result = await runProtocolCheckin("apifuli", token, api.fetch);
    assert.equal(result.status, expected);
    assert.doesNotMatch(JSON.stringify(result), /apifuli-test-access|raw/);
  }
  const controller = new AbortController();
  const api = transport([profile, pending]);
  const result = await runProtocolCheckin("apifuli", token, async (url, options) => {
    const reply = await api.fetch(url, options);
    if (url.includes("redeem/checkin")) controller.abort();
    return reply;
  }, { signal: controller.signal });
  assert.equal(result.status, "cancelled");
  assert.equal(api.calls.some(call => call.method === "POST"), false);
});

test("APIFuli renews saved sessions through its own origin", async () => {
  const calls = [];
  const result = await refreshProtocolSession({ site: "apifuli", token, refreshToken: "apifuli-test-refresh-token-value" }, {
    fetchImpl: async (url, options) => {
      calls.push({ url, ...options });
      return Response.json({ code: 0, data: { access_token: "apifuli-next-access-token-value",
        refresh_token: "apifuli-next-refresh-token-value", expires_in: 3600 } });
    }
  });
  assert.equal(result.status, "refreshed");
  assert.equal(result.token, "apifuli-next-access-token-value");
  assert.equal(calls[0].url, "https://apifuli.com/api/v1/auth/refresh");
  assert.equal(calls[0].credentials, "omit");
});
