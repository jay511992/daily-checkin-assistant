import assert from "node:assert/strict";
import test from "node:test";
import { validateProtocolAccount, readProtocolAccountBalance, runProtocolCheckin } from "../protocol-checkin.js";
import { refreshProtocolSession } from "../protocol-session.js";

const token = "openminds-fixture".repeat(2);
const profile = { id: 317, username: "open-a", balance: 191.34 };
const pending = { enabled: true, claimed_today: false, claimed_amount: 0, available: 8.66, target_usd: 200, balance: 191.34 };
const checked = { ...pending, claimed_today: true, claimed_amount: 8.66, available: 0, balance: 200 };

function transport(replies) {
  const calls = [];
  return { calls, fetch: async (url, options = {}) => {
    calls.push({ url, ...options });
    const reply = replies[calls.length - 1];
    assert.notEqual(reply, undefined, `Unexpected request: ${options.method} ${url}`);
    return reply instanceof Response ? reply : Response.json(new URL(url).pathname === "/api/v1/auth/me"
      ? { code: 0, data: reply } : reply);
  } };
}

test("OpenMinds adds accounts and refreshes dollar balances without submitting a claim", async () => {
  const api = transport([profile, profile]);
  assert.deepEqual(await validateProtocolAccount("openminds", token, api.fetch), {
    externalId: "317", identityLabel: "open-a", balance: 191.34
  });
  assert.equal((await readProtocolAccountBalance("openminds", token, api.fetch, { expectedExternalId: "317" })).balance, 191.34);
  assert.deepEqual(api.calls.map(call => [call.url, call.method]), [
    ["https://openminds.one/api/v1/auth/me", "GET"], ["https://openminds.one/api/v1/auth/me", "GET"]
  ]);
});

test("OpenMinds confirms tomorrow-again status without posting and uses the actual claimed amount", async () => {
  const api = transport([profile, checked]);
  const result = await runProtocolCheckin("openminds", token, api.fetch, { expectedExternalId: "317" });
  assert.equal(result.status, "already_checked_in");
  assert.equal(result.amount, 8.66);
  assert.equal(result.balance, 200);
  assert.equal(result.externalId, "317");
  assert.deepEqual(api.calls.map(call => [new URL(call.url).pathname, call.method]), [
    ["/api/v1/auth/me", "GET"], ["/claim/api/status", "GET"]
  ]);
});

test("OpenMinds submits only the daily endpoint and confirms state before recording a reward", async () => {
  const api = transport([profile, pending, { amount: 8.66 }, checked]);
  const result = await runProtocolCheckin("openminds", token, api.fetch, { expectedExternalId: "317" });
  assert.equal(result.status, "rewarded");
  assert.equal(result.amount, 8.66);
  assert.equal(result.balance, 200);
  assert.deepEqual(api.calls.map(call => [new URL(call.url).pathname, call.method]), [
    ["/api/v1/auth/me", "GET"], ["/claim/api/status", "GET"], ["/claim/api/daily", "POST"], ["/claim/api/status", "GET"]
  ]);
  assert.ok(api.calls.every(call => call.credentials === "omit" && call.headers.Authorization === `Bearer ${token}`));
});

test("OpenMinds distinguishes full balance from paused, checked and malformed responses without POST", async () => {
  for (const [status, expected, reason] of [
    [{ ...pending, available: 0 }, "unavailable", "balance_full"],
    [{ ...pending, available: 0.009 }, "unavailable", "balance_full"],
    [{ ...pending, enabled: false }, "unavailable", undefined],
    [{ ...pending, claimed_today: "false" }, "error", undefined],
    [{ ...pending, enabled: "true" }, "error", undefined],
    [{ ...pending, available: null }, "error", undefined],
    [{ ...pending, available: -1 }, "error", undefined]
  ]) {
    const api = transport([profile, status]);
    const result = await runProtocolCheckin("openminds", token, api.fetch);
    assert.equal(result.status, expected);
    assert.equal(result.reason, reason);
    assert.equal(result.amount, undefined);
    assert.equal(api.calls.some(call => call.method === "POST"), false);
  }
});

test("OpenMinds rejects wrong identities and cancellation before sending a claim", async () => {
  const wrong = transport([profile]);
  assert.equal((await runProtocolCheckin("openminds", token, wrong.fetch, { expectedExternalId: "999" })).status, "needs_login");
  assert.equal(wrong.calls.length, 1);
  const controller = new AbortController();
  const api = transport([profile, pending]);
  const result = await runProtocolCheckin("openminds", token, async (url, options) => {
    const response = await api.fetch(url, options);
    if (url.endsWith("/status")) controller.abort();
    return response;
  }, { signal: controller.signal });
  assert.equal(result.status, "cancelled");
  assert.equal(api.calls.some(call => call.method === "POST"), false);
});

test("OpenMinds conflicts only recheck status and cannot report a preview as a confirmed reward", async () => {
  const conflict = transport([profile, pending, Response.json({ error: "already claimed" }, { status: 409 }), checked]);
  assert.equal((await runProtocolCheckin("openminds", token, conflict.fetch)).status, "already_checked_in");
  assert.equal(conflict.calls.filter(call => call.method === "POST").length, 1);
  const unconfirmed = transport([profile, pending, { amount: 200 }, pending]);
  const failed = await runProtocolCheckin("openminds", token, unconfirmed.fetch);
  assert.equal(failed.status, "error");
  assert.equal(failed.amount, undefined);
  const missingAmount = transport([profile, { ...checked, claimed_amount: undefined }]);
  const result = await runProtocolCheckin("openminds", token, missingAmount.fetch);
  assert.equal(result.status, "already_checked_in");
  assert.equal(result.amount, undefined);
});

test("OpenMinds classifies login, security checks and server errors without raw messages", async () => {
  for (const [http, expected] of [[401, "needs_login"], [403, "needs_attention"], [503, "error"]]) {
    const api = transport([profile, new Response(`raw ${token}`, { status: http })]);
    const result = await runProtocolCheckin("openminds", token, api.fetch);
    assert.equal(result.status, expected);
    assert.doesNotMatch(JSON.stringify(result), /raw|openminds-test-access/);
  }
});

test("OpenMinds refreshes sessions on its own origin", async () => {
  const calls = [];
  const result = await refreshProtocolSession({ site: "openminds", token, refreshToken: "openminds-refresh-fixture".repeat(2) }, {
    fetchImpl: async (url, options) => {
      calls.push({ url, ...options });
      return Response.json({ code: 0, data: { access_token: "openminds-renewed-fixture".repeat(2),
        refresh_token: "openminds-renewed-refresh-fixture".repeat(2), expires_in: 3600 } });
    }
  });
  assert.equal(result.status, "refreshed");
  assert.equal(calls[0].url, "https://openminds.one/api/v1/auth/refresh");
});
