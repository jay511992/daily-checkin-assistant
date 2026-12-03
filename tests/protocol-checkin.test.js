import assert from "node:assert/strict";
import test from "node:test";
import { validateProtocolAccount, runProtocolCheckin } from "../protocol-checkin.js";

const token = "local-test-token-1234567890";

function response(data, httpStatus = 200) {
  return new Response(JSON.stringify({ code: httpStatus >= 200 && httpStatus < 300 ? 0 : httpStatus, data }), {
    status: httpStatus, headers: { "Content-Type": "application/json" }
  });
}

const sites = [
  ["apikey", "https://apikey.casa/api/v1/auth/me", { id: 17, username: "alpha", balance: 12.5 }],
  ["chatflows", "https://ai.chatflowsai.com/api/checkin/status", { can_checkin: true, balance: 100 }],
  ["xingchi", "https://api.xingchiapi.com/api/v1/user/checkin?timezone=Asia%2FShanghai", { enabled: true, claimed_today: false }],
  ["omniai", "https://sub.omniai.cc/api/checkin/status", { enabled: true, can_checkin: true, checked_in: false }]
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
    assert.deepEqual(result, site === "apikey" ? { externalId: "17", identityLabel: "alpha" } : {});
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
      { enabled: true, claimed_today: false }, { status: { claimed_today: true }, amount: 8 }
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

test("already-claimed, disabled, and malformed statuses never claim", async () => {
  const fixtures = [
    ["apikey", [{ id: 17 }, { checked_in: true, reward: 2 }], "already_checked_in"],
    ["apikey", [{ id: 17 }, { checked_in: false, enabled: false, reward: 0 }], "unavailable"],
    ["apikey", [{ id: 17 }, { checked_in: false }], "error"],
    ["apikey", [{ id: 17 }, { checked_in: false, enabled: "yes" }], "error"],
    ["chatflows", [{ can_checkin: false, balance: 6 }], "already_checked_in"],
    ["xingchi", [{ enabled: true, claimed_today: true, total_amount: 9 }], "already_checked_in"],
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
  for (const [site, value] of [["apikey", ""], ["omniai", "x".repeat(9000)], ["freegg", token]]) {
    await assert.rejects(validateProtocolAccount(site, value, async () => { called = true; }));
  }
  assert.equal(called, false);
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
