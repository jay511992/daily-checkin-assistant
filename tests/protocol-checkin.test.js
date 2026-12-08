import assert from "node:assert/strict";
import test from "node:test";
import { validateProtocolAccount, readProtocolAccountBalance, runProtocolCheckin } from "../protocol-checkin.js";

const token = "local-test-token-1234567890";

function response(data, httpStatus = 200) {
  return new Response(JSON.stringify({ code: httpStatus >= 200 && httpStatus < 300 ? 0 : httpStatus, data }), {
    status: httpStatus, headers: { "Content-Type": "application/json" }
  });
}

const sites = [
  ["apikey", "https://apikey.casa/api/v1/auth/me", { id: 17, username: "alpha", balance: 12.5 }],
  ["chatflows", "https://ai.chatflowsai.com/api/v1/auth/me", { id: 19, username: "gamma" }],
  ["xingchi", "https://api.xingchiapi.com/api/v1/auth/me", { id: 18, username: "beta", balance: 9.5 }],
  ["omniai", "https://sub.omniai.cc/api/v1/auth/me", { id: 20, username: "delta" }]
];

test("validates a captured account token with its site's read-only endpoint", async () => {
  for (const [site, expectedUrl, data] of sites) {
    const calls = [];
    const result = await validateProtocolAccount(site, token, async (url, options) => {
      calls.push({ url: String(url), options });
      return response(data);
    });
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, expectedUrl);
    assert.equal(calls[0].options.method || "GET", "GET");
    assert.equal(calls[0].options.credentials, "omit");
    assert.equal(calls[0].options.headers.Authorization, `Bearer ${token}`);
    assert.deepEqual(result, site === "apikey" ? { externalId: "17", identityLabel: "alpha", balance: 12.5 }
      : site === "xingchi" ? { externalId: "18", identityLabel: "beta", balance: 9.5 }
        : site === "chatflows" ? { externalId: "19", identityLabel: "gamma" } : { externalId: "20", identityLabel: "delta" });
  }
});

test("website account labels use username, then email, then account ID", async () => {
  for (const [profile, label] of [
    [{ id: 17, username: " alpha ", email: "alpha@example.com" }, "alpha"],
    [{ id: 17, username: "  ", email: "alpha@example.com" }, "alpha@example.com"],
    [{ id: 17 }, "账号 #17"]
  ]) {
    const result = await validateProtocolAccount("omniai", token, async () => response(profile));
    assert.equal(result.identityLabel, label);
  }
});

test("queries before claiming on all sites and omits cookies from every request", async () => {
  const cases = [
    { site: "apikey", replies: [
      { id: 17, username: "alpha", balance: 12 }, { checked_in: false, enabled: true, reward: 2 },
      { checked_in: true, reward: 2 }, { id: 17, username: "alpha", balance: 14 }
    ] },
    { site: "chatflows", replies: [
      { can_checkin: true, balance: 100 }, { amount: 5 }, { can_checkin: false, balance: 105 }
    ] },
    { site: "xingchi", replies: [
      { enabled: true, claimed_today: false }, { status: { claimed_today: true }, amount: 8 },
      { id: 18, username: "beta", balance: 9.5 }
    ] },
    { site: "omniai", replies: [
      { enabled: true, can_checkin: true, checked_in: false, balance: 50 }, { amount: 4 }, { balance: 54 }
    ] }
  ];
  for (const { site, replies } of cases) {
    const calls = [];
    const result = await runProtocolCheckin(site, token, async (url, options = {}) => {
      calls.push({ url: String(url), method: options.method || "GET", credentials: options.credentials, authorization: options.headers.Authorization });
      const index = calls.length - 1;
      return response(replies[index]);
    });
    const methods = calls.map(call => call.method);
    assert.equal(methods.includes("POST"), true, site);
    assert.equal(methods[0], "GET", site);
    assert.ok(calls.every(call => call.credentials === "omit"), site);
    assert.ok(calls.every(call => call.authorization === `Bearer ${token}`), site);
    assert.equal(result.status, "rewarded", site);
  }
});

test("apikey claims the published reward when its status omits enabled", async () => {
  const calls = [];
  const replies = [
    { id: 17, username: "alpha", balance: 12.5 },
    { reward: 10, checked_in: false, date: "2026-12-07" },
    { reward: 10, checked_in: true, date: "2026-12-07" },
    { id: 17, username: "alpha", balance: 22.5 }
  ];
  const result = await runProtocolCheckin("apikey", token, async (url, options) => {
    calls.push({ url, method: options.method });
    return response(replies[calls.length - 1]);
  }, { expectedExternalId: "17" });

  assert.deepEqual(result, { status: "rewarded", amount: 10, balance: 22.5, externalId: "17", balanceDelta: 10 });
  assert.deepEqual(calls, [
    { url: "https://apikey.casa/api/v1/auth/me", method: "GET" },
    { url: "https://apikey.casa/api/v1/redeem/checkin", method: "GET" },
    { url: "https://apikey.casa/api/v1/redeem/checkin", method: "POST" },
    { url: "https://apikey.casa/api/v1/auth/me", method: "GET" }
  ]);
});

for (const site of ["apikey", "chatflows", "omniai"]) {
  test(`${site} preserves a confirmed reward and reports a rejected final balance request`, async () => {
    for (const [httpStatus, expectedError] of [[401, "needs_login"], [403, "needs_attention"], [503, "error"]]) {
      const calls = [];
      const replies = site === "apikey" ? [
        { id: 17, balance: 10 }, { enabled: true, checked_in: false, reward: 2 }, { checked_in: true, reward: 2 }
      ] : [{ enabled: true, can_checkin: true, checked_in: false, balance: 10 }, { amount: 2 }];
      const result = await runProtocolCheckin(site, token, async (_url, options) => {
        calls.push(options.method);
        return calls.length <= replies.length ? response(replies[calls.length - 1]) : response({}, httpStatus);
      }, { expectedExternalId: "17" });
      assert.equal(result.status, "rewarded");
      assert.equal(result.amount, 2);
      assert.equal(result.balanceError, expectedError);
      assert.equal(result.balance, undefined);
      assert.equal(calls.filter(method => method === "POST").length, 1);
    }
  });
}

for (const site of ["chatflows", "omniai"]) {
  test(`${site} reads a post-claim balance without resubmitting and checks the account identity`, async () => {
    for (const externalId of ["17", "18"]) {
      const calls = [];
      const result = await readProtocolAccountBalance(site, token, async (url, options) => {
        calls.push(options.method);
        return response(url.endsWith("/auth/me") ? { id: Number(externalId), username: "fixture" } : { balance: 12 });
      }, { expectedExternalId: "17" });
      assert.equal(result.status, externalId === "17" ? "balance_refreshed" : "needs_login");
      assert.ok(calls.every(method => method === "GET"));
      if (externalId === "17") assert.equal(result.balance, 12);
    }
  });
}

test("already-claimed, disabled, and malformed statuses never claim", async () => {
  const fixtures = [
    ["apikey", [{ id: 17 }, { checked_in: true, reward: 2 }], "already_checked_in"],
    ["apikey", [{ id: 17 }, { checked_in: false, enabled: false, reward: 0 }], "unavailable"],
    ["apikey", [{ id: 17 }, { checked_in: false, reward: 0, date: "2026-12-07" }], "unavailable"],
    ["apikey", [{ id: 17 }, { checked_in: false }], "error"],
    ["apikey", [{ id: 17 }, { checked_in: false, enabled: true }], "error"],
    ["apikey", [{ id: 17 }, { checked_in: false, reward: null }], "error"],
    ["apikey", [{ id: 17 }, { checked_in: false, reward: -1 }], "error"],
    ["apikey", [{ id: 17 }, { checked_in: false, reward: "invalid" }], "error"],
    ["apikey", [{ id: 17 }, { checked_in: false, enabled: "yes", reward: 10 }], "error"],
    ["chatflows", [{ can_checkin: false, balance: 6 }], "already_checked_in"],
    ["xingchi", [{ enabled: true, claimed_today: true, total_amount: 9 }, { id: 18, balance: 9.5 }], "already_checked_in"],
    ["xingchi", [{ enabled: false, claimed_today: false }], "unavailable"],
    ["omniai", [{ enabled: true, can_checkin: false, checked_in: true }], "already_checked_in"],
    ["omniai", [{ enabled: false, can_checkin: false, checked_in: false }], "unavailable"],
    ["chatflows", [{ malformed: true }], "error"]
  ];
  for (const [site, replies, expected] of fixtures) {
    const calls = [];
    const result = await runProtocolCheckin(site, token, async (_url, options = {}) => {
      calls.push(options.method || "GET");
      return response(replies[calls.length - 1]);
    });
    assert.equal(result.status, expected, site);
    assert.equal(calls.includes("POST"), false, site);
  }
});

test("invalid tokens and unknown sites are rejected without network access", async () => {
  let called = false;
  for (const [site, value] of [["apikey", ""], ["omniai", "x".repeat(9000)], ["agentrouter", token]]) {
    await assert.rejects(validateProtocolAccount(site, value, async () => { called = true; }));
  }
  assert.equal(called, false);
});

test("FreeGG validates its own profile and converts quota without a claim request", async () => {
  const calls = [];
  const result = await runProtocolCheckin("freegg", token, async (url, options) => {
    calls.push({ url, ...options });
    return Response.json({ success: true, data: url.endsWith("/api/status")
      ? { quota_per_unit: 500000 } : { id: 21, username: "freegg-a", quota: 1250000 } });
  }, { expectedExternalId: "21" });
  assert.equal(result.status, "balance_refreshed");
  assert.equal(result.balance, 2.5);
  assert.ok(calls.every(call => call.method === "GET" && call.credentials === "omit"));
  assert.equal(calls.length, 2);
});

test("balance-only reads reject a different account and never submit a check-in", async () => {
  const calls = [];
  const result = await readProtocolAccountBalance("xingchi", token, async (url, options) => {
    calls.push({ url, ...options });
    return response({ id: 19, username: "other", balance: 10 });
  }, { expectedExternalId: "18" });
  assert.equal(result.status, "needs_login");
  assert.deepEqual(calls.map(call => call.method), ["GET"]);
  assert.ok(calls[0].url.endsWith("/api/v1/auth/me"));
});

test("request failures never return bearer tokens or response bodies", async () => {
  const result = await runProtocolCheckin("omniai", token, async () => {
    throw new Error(`request rejected ${token}`);
  });
  assert.equal(result.status, "error");
  assert.doesNotMatch(JSON.stringify(result), /local-test-token-1234567890|request rejected/);
});

test("does not claim when a status explicitly requires human verification", async () => {
  const result = await runProtocolCheckin("omniai", token, async () => new Response(
    JSON.stringify({ code: 0, data: { enabled: true, can_checkin: true, checked_in: false } }),
    { status: 403, headers: { "Content-Type": "application/json" } }
  ));
  assert.equal(result.status, "needs_attention");
});

test("classifies non-JSON authorization responses as login or verification requirements", async () => {
  const unauthorized = await runProtocolCheckin("omniai", token, async () => new Response("login required", {
    status: 401, headers: { "Content-Type": "text/html" }
  }));
  const verification = await runProtocolCheckin("omniai", token, async () => new Response("challenge", {
    status: 403, headers: { "Content-Type": "text/html" }
  }));

  assert.equal(unauthorized.status, "needs_login");
  assert.equal(verification.status, "needs_attention");
});

test("cancellation after status retrieval prevents a conditional claim", async () => {
  const controller = new AbortController();
  const calls = [];
  const result = await runProtocolCheckin("omniai", token, async (_url, options = {}) => {
    calls.push(options.method || "GET");
    if (calls.length === 1) controller.abort();
    return response({ enabled: true, can_checkin: true, checked_in: false });
  }, { signal: controller.signal });

  assert.deepEqual(calls, ["GET"]);
  assert.equal(result.status, "cancelled");
});
