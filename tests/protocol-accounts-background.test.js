import assert from "node:assert/strict";
import test from "node:test";
import { createProtocolAccountWorker } from "./helpers/protocol-account-worker.js";
import { clock } from "../core.js";

const siteUrl = "https://sub.omniai.cc/checkin/";
const validToken = "local-test-token-1234567890";
const refreshToken = "test-refresh-token-1234567890";
const renewedToken = "renewed-access-token-1234567890";
const renewedRefreshToken = "rotated-refresh-token-1234567890";

test("a single account run uses only the selected credential and leaves other accounts and the global queue alone", async context => {
  const worker = await createProtocolAccountWorker(context, {
    settings: { apikeyEnabled: true, apikeyTime: "00:00" },
    accounts: [
      { id: "a", site: "apikey", name: "A", token: validToken, externalId: "17" },
      { id: "b", site: "apikey", name: "B", token: renewedToken, externalId: "18" }
    ],
    accountStates: { a: { lastResult: { status: "error", at: 1 } } },
    fetch: request => Response.json({ code: 0, data: request.url.endsWith("/auth/me")
      ? { id: 18, username: "beta", balance: 20 } : { checked_in: true, reward: 10 } })
  });
  assert.equal((await worker.send({ type: "RUN_ACCOUNT_NOW", accountId: "b" })).started, true);
  await waitFor(() => worker.stored.state.run === null);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(worker.stored.accountStates.b.lastResult.status, "already_checked_in");
  assert.deepEqual(worker.stored.accountStates.a, { lastResult: { status: "error", at: 1 } });
  assert.ok(worker.requests.every(request => request.authorization === `Bearer ${renewedToken}` && request.method === "GET"));
  assert.equal(worker.created.length, 0);
  assert.ok(!worker.stored.state.sequence);
});

test("a completed single account is skipped without network requests", async context => {
  const worker = await createProtocolAccountWorker(context, {
    accounts: [{ id: "a", site: "apikey", name: "A", token: validToken }],
    accountStates: { a: { lastSuccessDay: clock(Date.now(), "Asia/Shanghai").day } }
  });
  const result = await worker.send({ type: "RUN_ACCOUNT_NOW", accountId: "a" });
  assert.equal(result.started, false);
  assert.match(result.message, /今日已签到/);
  assert.equal(worker.requests.length, 0);
});

test("a single ChatflowsAI account respects the Beijing noon check-in window", async context => {
  context.mock.method(Date, "now", () => Date.parse("2026-12-07T03:59:00Z"));
  const worker = await createProtocolAccountWorker(context, {
    accounts: [{ id: "a", site: "chatflows", name: "A", token: validToken }]
  });
  const result = await worker.send({ type: "RUN_ACCOUNT_NOW", accountId: "a" });
  if (result.started) {
    await worker.send({ type: "CANCEL" });
    await new Promise(resolve => setImmediate(resolve));
  }
  assert.equal(result.started, false);
  assert.match(result.message, /12:00/);
  assert.equal(worker.requests.length, 0);
});

test("single account actions reject missing accounts and an existing sequence", async context => {
  const worker = await createProtocolAccountWorker(context, {
    accounts: [{ id: "a", site: "apikey", name: "A", token: validToken }]
  });
  assert.match((await worker.send({ type: "RUN_ACCOUNT_NOW", accountId: "missing" })).error, /找不到/);
  worker.stored.state.sequence = { manual: true, tasks: [{ task: "apikey", accountId: "a" }], total: 1 };
  const result = await worker.send({ type: "RUN_ACCOUNT_NOW", accountId: "a" });
  assert.equal(result.started, false);
  assert.match(result.message, /任务.*运行|任务.*进行/);
  assert.equal(worker.requests.length, 0);
});

test("overlapping single account actions cannot start another account and cancellation prevents submission", async context => {
  let release;
  const worker = await createProtocolAccountWorker(context, {
    accounts: [
      { id: "a", site: "apikey", name: "A", token: validToken },
      { id: "b", site: "apikey", name: "B", token: renewedToken }
    ],
    fetch: () => new Promise(resolve => { release = resolve; })
  });
  assert.equal((await worker.send({ type: "RUN_ACCOUNT_NOW", accountId: "a" })).started, true);
  await waitFor(() => typeof release === "function");
  assert.equal((await worker.send({ type: "RUN_ACCOUNT_NOW", accountId: "b" })).started, false);
  await worker.send({ type: "CANCEL" });
  release(Response.json({ id: 17, balance: 10 }));
  await new Promise(resolve => setImmediate(resolve));
  await waitFor(() => worker.stored.state.run === null);
  assert.equal(worker.stored.accountStates.a.lastResult.status, "cancelled");
  assert.equal(worker.stored.accountStates.b, undefined);
  assert.deepEqual(worker.requests.map(request => request.method), ["GET"]);
});

test("FreeGG single account refresh stays available after today's successful refresh", async context => {
  const worker = await createProtocolAccountWorker(context, {
    accounts: [{ id: "a", site: "freegg", name: "A", token: validToken, externalId: "17" }],
    accountStates: { a: { lastSuccessDay: clock(Date.now(), "Asia/Shanghai").day } },
    fetch: request => Response.json({ success: true, data: request.url.endsWith("/api/status")
      ? { quota_per_unit: 500000 } : { id: 17, quota: 1500000 } })
  });
  assert.equal((await worker.send({ type: "RUN_ACCOUNT_NOW", accountId: "a" })).started, true);
  await waitFor(() => worker.stored.state.run === null);
  assert.equal(worker.stored.accountStates.a.lastResult.status, "balance_refreshed");
  assert.equal(worker.stored.accountStates.a.balance.value, 3);
  assert.ok(worker.requests.every(request => request.method === "GET"));
});

test("adding without a note uses the verified website username or login email", async context => {
  const worker = await createProtocolAccountWorker(context, {
    capturedToken: validToken,
    fetch: () => Response.json({ code: 0, data: { id: 17, username: "", email: "alpha@example.com" } })
  });
  assert.deepEqual(await worker.send({ type: "ADD_ACCOUNT", site: "omniai", name: "" }), { ok: true });
  assert.equal(worker.stored.accounts[0].name, "alpha@example.com");
  assert.equal(worker.stored.accounts[0].identityLabel, "alpha@example.com");
});

test("automatic names verify account identity, preserve notes and history, and avoid repeated profile reads", async context => {
  const worker = await createProtocolAccountWorker(context, {
    accounts: [
      { id: "a", site: "omniai", name: "工作账号", token: validToken, externalId: "17" },
      { id: "b", site: "chatflows", name: "当前账号", token: renewedToken, externalId: "18" }
    ],
    accountStates: { a: { lastResult: { status: "rewarded", amount: 5, at: 1 }, lastSuccessDay: "2000-01-01" } },
    fetch: request => Response.json({ code: 0, data: request.authorization === `Bearer ${validToken}`
      ? { id: 17, username: "alpha", email: "alpha@example.com" }
      : { id: 18, username: "", email: "beta@example.com" } })
  });
  assert.equal((await worker.send({ type: "REFRESH_ACCOUNT_NAMES" })).ok, true);
  assert.equal(worker.stored.accounts[0].name, "工作账号");
  assert.equal(worker.stored.accounts[0].identityLabel, "alpha");
  assert.equal(worker.stored.accounts[1].identityLabel, "beta@example.com");
  assert.deepEqual(worker.stored.accountStates.a, { lastResult: { status: "rewarded", amount: 5, at: 1 }, lastSuccessDay: "2000-01-01" });
  const count = worker.requests.length;
  await worker.send({ type: "REFRESH_ACCOUNT_NAMES" });
  assert.equal(worker.requests.length, count);
  assert.ok(worker.requests.every(request => request.method === "GET" && request.credentials === "omit"));
});

test("automatic names reject a different identity and cannot restore a removed account", async context => {
  let release;
  const worker = await createProtocolAccountWorker(context, {
    accounts: [
      { id: "a", site: "omniai", name: "A", token: validToken, externalId: "17", identityLabel: "original" },
      { id: "b", site: "omniai", name: "B", token: renewedToken, externalId: "18" }
    ],
    fetch: request => request.authorization === `Bearer ${validToken}`
      ? Response.json({ code: 0, data: { id: 99, username: "wrong" } })
      : new Promise(resolve => { release = resolve; })
  });
  const refresh = worker.send({ type: "REFRESH_ACCOUNT_NAMES" });
  await waitFor(() => typeof release === "function");
  await worker.send({ type: "REMOVE_ACCOUNT", accountId: "b" });
  release(Response.json({ code: 0, data: { id: 18, username: "removed" } }));
  assert.equal((await refresh).ok, true);
  assert.equal(worker.stored.accounts.length, 1);
  assert.equal(worker.stored.accounts[0].identityLabel, "original");
  assert.equal(worker.stored.accounts[0].externalId, "17");
  assert.equal("b" in worker.stored.accountStates, false);
});

test("automatic name discovery renews an expired session before reading the username", async context => {
  const worker = await createProtocolAccountWorker(context, {
    accounts: [{ id: "a", site: "xingchi", name: "当前账号", token: validToken, refreshToken, externalId: "17" }], tabs: [],
    fetch: request => request.url.endsWith("/auth/refresh")
      ? Response.json({ code: 0, data: { access_token: renewedToken, refresh_token: renewedRefreshToken, expires_in: 3600 } })
      : request.authorization === `Bearer ${validToken}` ? new Response(null, { status: 401 })
        : Response.json({ code: 0, data: { id: 17, username: "renewed-user", balance: 10 } })
  });
  assert.equal((await worker.send({ type: "REFRESH_ACCOUNT_NAMES" })).ok, true);
  assert.equal(worker.stored.accounts[0].token, renewedToken);
  assert.equal(worker.stored.accounts[0].identityLabel, "renewed-user");
  assert.ok(worker.requests.every(request => request.method === "GET" || request.url.endsWith("/auth/refresh")));
});

for (const site of ["apikey", "chatflows", "xingchi", "omniai"]) {
  test(`${site} renews an expired account session and persists the rotated credential`, async context => {
    context.mock.method(Date, "now", () => Date.parse("2026-12-06T05:00:00Z"));
    const worker = await createProtocolAccountWorker(context, {
      accounts: [{ id: "a", site, name: "A", token: validToken, refreshToken, externalId: "17" }],
      state: completedLegacySites(),
      tabs: [],
      fetch: request => {
        if (request.url.endsWith("/api/v1/auth/refresh")) {
          assert.equal(request.method, "POST");
          assert.equal(request.credentials, "omit");
          assert.equal(request.authorization, undefined);
          assert.deepEqual(JSON.parse(request.body), { refresh_token: refreshToken });
          return Response.json({ code: 0, data: {
            access_token: renewedToken, refresh_token: renewedRefreshToken, expires_in: 3600, token_type: "Bearer"
          } });
        }
        if (request.authorization === `Bearer ${validToken}`) return new Response(null, { status: 401 });
        assert.equal(request.authorization, `Bearer ${renewedToken}`);
        return Response.json({ code: 0, data: request.url.endsWith("/auth/me") ? { id: 17, balance: 12 }
          : site === "apikey" ? { enabled: true, checked_in: true, reward: 2 }
            : site === "xingchi" ? { enabled: true, claimed_today: true }
              : { enabled: true, can_checkin: false, checked_in: true, balance: 12 } });
      }
    });
    assert.equal((await worker.send({ type: "RUN_NOW" })).started, true);
    await waitFor(() => worker.stored.state.run === null && worker.stored.state.sequence === null);
    assert.equal(worker.stored.accountStates.a.lastResult.status, "already_checked_in");
    assert.equal(worker.stored.accounts[0].token, renewedToken);
    assert.equal(worker.stored.accounts[0].refreshToken, renewedRefreshToken);
    assert.ok(worker.stored.accounts[0].expiresAt > Date.now());
    assert.equal(worker.requests.filter(request => request.method === "POST").length, 1);
    assert.equal(worker.created.length, 0);
    const snapshot = JSON.stringify(await worker.snapshot());
    assert.equal(snapshot.includes(renewedToken), false);
    assert.equal(snapshot.includes(renewedRefreshToken), false);
    assert.equal(JSON.stringify(worker.stored.logs).includes(renewedRefreshToken), false);
  });
}

test("balance refresh renews a session without changing check-in records", async context => {
  const worker = await createProtocolAccountWorker(context, {
    accounts: [{ id: "a", site: "apikey", name: "A", token: validToken, refreshToken, externalId: "17" }],
    accountStates: { a: { lastSuccessDay: "2000-01-01" } }, tabs: [],
    fetch: request => request.url.endsWith("/auth/refresh")
      ? Response.json({ code: 0, data: { access_token: renewedToken, refresh_token: renewedRefreshToken, expires_in: 3600 } })
      : request.authorization === `Bearer ${validToken}` ? new Response(null, { status: 401 })
        : Response.json({ id: 17, balance: 12.5 })
  });
  assert.equal((await worker.send({ type: "REFRESH_ACCOUNT_BALANCES", site: "apikey" })).ok, true);
  assert.equal(worker.stored.accountStates.a.balance.value, 12.5);
  assert.equal(worker.stored.accountStates.a.lastSuccessDay, "2000-01-01");
  assert.equal(worker.stored.accounts[0].refreshToken, renewedRefreshToken);
  assert.equal(worker.requests.filter(request => request.method === "POST").length, 1);
});

for (const expired of [false, true]) {
  test(`APIFuli balance ${expired ? "renewal" : "verification"} clears a stale login warning and preserves today's claim`, async context => {
    const lastResult = { status: "rewarded", amount: 0.25, at: 1 };
    const worker = await createProtocolAccountWorker(context, {
      accounts: [{ id: "a", site: "apifuli", name: "A", token: validToken, refreshToken, externalId: "17", identityError: "needs_login" }],
      accountStates: { a: { lastSuccessDay: "2026-12-08", lastResult, balance: { value: 5, at: 1 } } }, tabs: [],
      fetch: request => request.url.endsWith("/auth/refresh")
        ? Response.json({ code: 0, data: { access_token: renewedToken, refresh_token: renewedRefreshToken, expires_in: 86400 } })
        : expired && request.authorization === `Bearer ${validToken}` ? new Response(null, { status: 401 })
          : Response.json({ code: 0, data: { id: 17, username: "alpha", balance: 12.5 } })
    });
    assert.equal((await worker.send({ type: "REFRESH_ACCOUNT_BALANCES", site: "apifuli" })).ok, true);
    assert.equal(worker.stored.accountStates.a.balance.value, 12.5);
    assert.equal(worker.stored.accounts[0].identityError, null);
    assert.equal(worker.stored.accountStates.a.lastSuccessDay, "2026-12-08");
    assert.deepEqual(worker.stored.accountStates.a.lastResult, lastResult);
    assert.equal(worker.requests.filter(request => request.method === "POST").length, expired ? 1 : 0);
    assert.ok(worker.requests.every(request => request.method === "GET" || request.url.endsWith("/auth/refresh")));
  });
}

test("a verified account name clears an old balance login warning without refreshing its balance timestamp", async context => {
  const lastResult = { status: "rewarded", amount: 0.25, at: 1 };
  const worker = await createProtocolAccountWorker(context, {
    accounts: [{ id: "a", site: "apifuli", name: "A", token: validToken, externalId: "17", identityError: "needs_login" }],
    accountStates: { a: { lastSuccessDay: "2026-12-08", lastResult, balance: { value: 5, at: 1 }, balanceError: "needs_login", balanceErrorAt: 2 } },
    fetch: () => Response.json({ code: 0, data: { id: 17, username: "alpha", balance: 12.5 } })
  });
  assert.equal((await worker.send({ type: "REFRESH_ACCOUNT_NAMES" })).ok, true);
  assert.equal(worker.stored.accounts[0].identityError, null);
  assert.equal(worker.stored.accountStates.a.balanceError, null);
  assert.equal(worker.stored.accountStates.a.balanceErrorAt, null);
  assert.deepEqual(worker.stored.accountStates.a.balance, { value: 5, at: 1 });
  assert.deepEqual(worker.stored.accountStates.a.lastResult, lastResult);
  assert.ok(worker.requests.every(request => request.method === "GET"));
});

test("website session recovery clears old balance login errors but retains verification problems", async context => {
  for (const balanceError of ["needs_login", "needs_attention"]) {
    const worker = await createProtocolAccountWorker(context, {
      accounts: [{ id: "a", site: "apifuli", name: "A", token: validToken, refreshToken, externalId: "17", expiresAt: 1800000000000 }],
      accountStates: { a: { lastSuccessDay: "2026-12-08", balance: { value: 5, at: 1 }, balanceError, balanceErrorAt: 2 } },
      fetch: () => Response.json({ code: 0, data: { id: 17, username: "alpha", balance: 12.5 } })
    });
    const sender = { id: "test", frameId: 0, url: "https://apifuli.com/checkin", tab: { id: 8, url: "https://apifuli.com/checkin" } };
    assert.equal((await worker.send({ type: "SYNC_PROTOCOL_ACCOUNT_SESSION", site: "apifuli", externalId: "17",
      token: renewedToken, refreshToken: renewedRefreshToken, expiresAt: 1900000000000 }, sender)).ok, true);
    assert.equal(worker.stored.accountStates.a.balanceError, balanceError === "needs_login" ? null : "needs_attention");
    assert.equal(worker.stored.accountStates.a.balanceErrorAt, balanceError === "needs_login" ? null : 2);
    assert.deepEqual(worker.stored.accountStates.a.balance, { value: 5, at: 1 });
  }
});

test("a failed balance request cannot clear an account's login warning", async context => {
  const worker = await createProtocolAccountWorker(context, {
    accounts: [{ id: "a", site: "apifuli", name: "A", token: validToken, refreshToken, externalId: "17", identityError: "needs_login" }],
    tabs: [], fetch: () => new Response(null, { status: 503 })
  });
  assert.equal((await worker.send({ type: "REFRESH_ACCOUNT_BALANCES", site: "apifuli" })).ok, true);
  assert.equal(worker.stored.accounts[0].identityError, "needs_login");
  assert.equal(worker.stored.accountStates.a.balanceError, "error");
});

for (const site of ["apikey", "chatflows", "omniai"]) {
  for (const scenario of ["renew before claim", "renew after claim", "recover final balance"]) {
    test(`${site} ${scenario} retains the confirmed claim and clears login errors only after verification`, async context => {
      context.mock.method(Date, "now", () => Date.parse("2026-12-08T05:00:00Z"));
      let claimed = false;
      let renewed = false;
      const worker = await createProtocolAccountWorker(context, {
        accounts: [{ id: "a", site, name: "A", token: validToken, refreshToken, externalId: "17", identityError: "needs_login" }],
        accountStates: { a: { balance: { value: 5, at: 1 }, balanceError: "needs_login", balanceErrorAt: 2 } }, tabs: [],
        fetch: request => {
          if (request.url.endsWith("/auth/refresh")) {
            renewed = true;
            return Response.json({ code: 0, data: { access_token: renewedToken, refresh_token: renewedRefreshToken, expires_in: 86400 } });
          }
          if (scenario === "renew before claim" && request.authorization === `Bearer ${validToken}`) return new Response(null, { status: 401 });
          if (request.method === "POST") {
            claimed = true;
            return Response.json({ code: 0, data: { checked_in: true, reward: 2, amount: 2 } });
          }
          if (claimed && (!renewed || scenario !== "recover final balance")) return new Response(null, { status: 401 });
          return Response.json({ code: 0, data: request.url.endsWith("/auth/me") ? { id: 17, username: "fixture", balance: claimed ? 12 : 10 }
            : { enabled: true, checked_in: claimed, can_checkin: !claimed, reward: 2, balance: claimed ? 12 : 10 } });
        }
      });
      assert.equal((await worker.send({ type: "RUN_ACCOUNT_NOW", accountId: "a" })).started, true);
      await waitFor(() => worker.stored.state.run === null);
      const recovered = scenario === "recover final balance";
      assert.equal(worker.stored.accountStates.a.lastResult.status, "rewarded");
      assert.equal(worker.stored.accountStates.a.lastResult.amount, 2);
      assert.equal(worker.stored.accountStates.a.lastSuccessDay, "2026-12-08");
      assert.equal(worker.stored.accounts[0].identityError, recovered ? null : "needs_login");
      assert.equal(worker.stored.accountStates.a.balanceError, recovered ? null : "needs_login");
      assert.equal(worker.stored.accountStates.a.balance.value, recovered ? 12 : 5);
      assert.equal(worker.stored.accounts[0].refreshToken, renewedRefreshToken);
      assert.equal(worker.requests.filter(request => request.url.endsWith("/auth/refresh")).length, 1);
      assert.equal(worker.requests.filter(request => request.method === "POST" && !request.url.endsWith("/auth/refresh")).length, 1);
      assert.equal(worker.created.length, 0);
    });
  }
}

test("updating a saved login keeps its name, identity and previous check-in records", async context => {
  const worker = await createProtocolAccountWorker(context, {
    accounts: [{ id: "a", site: "apikey", name: "A", token: validToken, externalId: "17", createdAt: 1 }],
    accountStates: { a: { lastSuccessDay: "2000-01-01", blockedDay: "2000-01-02", balance: { value: 5, at: 1 } } },
    tabs: [{ id: 8, url: "https://apikey.casa/redeem", active: true, status: "complete" }],
    capturedSession: { token: renewedToken, refreshToken, expiresAt: 1900000000000 },
    fetch: () => Response.json({ id: 17, username: "alpha", balance: 12.5 })
  });
  assert.deepEqual(await worker.send({ type: "UPDATE_ACCOUNT_LOGIN", accountId: "a" }), { ok: true });
  assert.equal(worker.stored.accounts.length, 1);
  assert.equal(worker.stored.accounts[0].id, "a");
  assert.equal(worker.stored.accounts[0].createdAt, 1);
  assert.equal(worker.stored.accounts[0].name, "A");
  assert.equal(worker.stored.accounts[0].token, renewedToken);
  assert.equal(worker.stored.accounts[0].refreshToken, refreshToken);
  assert.equal(worker.stored.accountStates.a.lastSuccessDay, "2000-01-01");
  assert.equal(worker.stored.accountStates.a.balance.value, 12.5);
  assert.equal(worker.stored.accountStates.a.blockedDay, null);
});

test("updating a login rejects a different website account", async context => {
  const worker = await createProtocolAccountWorker(context, {
    accounts: [{ id: "a", site: "apikey", name: "A", token: validToken, externalId: "17" }],
    tabs: [{ id: 8, url: "https://apikey.casa/redeem", active: true, status: "complete" }],
    capturedSession: { token: renewedToken, refreshToken },
    fetch: () => Response.json({ id: 18, balance: 12.5 })
  });
  assert.match((await worker.send({ type: "UPDATE_ACCOUNT_LOGIN", accountId: "a" })).error, /账号.*不一致|账号.*不匹配/);
  assert.equal(worker.stored.accounts[0].token, validToken);
});

for (const site of ["chatflows", "omniai"]) {
  test(`${site} checks a legacy account's original identity before updating its login`, async context => {
    const worker = await createProtocolAccountWorker(context, {
      accounts: [{ id: "a", site, name: "A", token: validToken }],
      accountStates: { a: { lastSuccessDay: "2000-01-01" } },
      tabs: [{ id: 8, url: site === "chatflows" ? "https://ai.chatflowsai.com/dashboard" : siteUrl, active: true }],
      capturedSession: { token: renewedToken, refreshToken },
      fetch: request => Response.json({ id: request.authorization === `Bearer ${validToken}` ? 17 : 18 })
    });
    const result = await worker.send({ type: "UPDATE_ACCOUNT_LOGIN", accountId: "a" });
    assert.match(result.error, /账号.*不一致|账号.*不匹配/);
    assert.equal(worker.stored.accounts[0].token, validToken);
    assert.equal(worker.stored.accounts[0].externalId, undefined);
    assert.equal(worker.stored.accountStates.a.lastSuccessDay, "2000-01-01");
  });
}

for (const capturedToken of [validToken, renewedToken]) {
  test(`a legacy login can gain a verified identity with ${capturedToken === validToken ? "matching" : "renewed"} credentials`, async context => {
    const worker = await createProtocolAccountWorker(context, {
      accounts: [{ id: "a", site: "omniai", name: "A", token: validToken }],
      accountStates: { a: { lastSuccessDay: "2000-01-01" } },
      tabs: [{ id: 8, url: siteUrl, active: true }],
      capturedSession: { token: capturedToken, refreshToken },
      fetch: () => Response.json({ id: 17 })
    });
    assert.deepEqual(await worker.send({ type: "UPDATE_ACCOUNT_LOGIN", accountId: "a" }), { ok: true });
    assert.equal(worker.stored.accounts[0].externalId, "17");
    assert.equal(worker.stored.accounts[0].token, capturedToken);
    assert.equal(worker.stored.accounts[0].refreshToken, refreshToken);
    assert.equal(worker.stored.accounts[0].name, "A");
    assert.equal(worker.stored.accountStates.a.lastSuccessDay, "2000-01-01");
  });
}

test("an expired legacy login without a known identity cannot be rebound to the current website account", async context => {
  const worker = await createProtocolAccountWorker(context, {
    accounts: [{ id: "a", site: "omniai", name: "A", token: validToken }],
    accountStates: { a: { lastSuccessDay: "2000-01-01" } },
    tabs: [{ id: 8, url: siteUrl, active: true }],
    capturedSession: { token: renewedToken, refreshToken },
    fetch: request => request.authorization === `Bearer ${validToken}` ? new Response(null, { status: 401 })
      : Response.json({ id: 17 })
  });
  const result = await worker.send({ type: "UPDATE_ACCOUNT_LOGIN", accountId: "a" });
  assert.match(result.error, /旧账号.*身份/);
  assert.equal(worker.stored.accounts[0].token, validToken);
  assert.equal(worker.stored.accounts[0].refreshToken, undefined);
  assert.equal(worker.stored.accountStates.a.lastSuccessDay, "2000-01-01");
});

test("simultaneous balance and check-in requests consume a refresh credential only once", async context => {
  let release;
  const worker = await createProtocolAccountWorker(context, {
    accounts: [{ id: "a", site: "apikey", name: "A", token: validToken, refreshToken, externalId: "17" }],
    state: completedLegacySites(), tabs: [],
    fetch: request => {
      if (request.url.endsWith("/auth/refresh")) return new Promise(resolve => { release = resolve; });
      if (request.authorization === `Bearer ${validToken}`) return new Response(null, { status: 401 });
      return Response.json(request.url.endsWith("/auth/me") ? { id: 17, balance: 12.5 }
        : { enabled: true, checked_in: true, reward: 2 });
    }
  });
  const balance = worker.send({ type: "REFRESH_ACCOUNT_BALANCES", site: "apikey" });
  await waitFor(() => typeof release === "function");
  assert.equal((await worker.send({ type: "RUN_NOW" })).started, true);
  release(Response.json({ code: 0, data: { access_token: renewedToken, refresh_token: renewedRefreshToken, expires_in: 3600 } }));
  assert.equal((await balance).ok, true);
  await waitFor(() => worker.stored.state.run === null && worker.stored.state.sequence === null);
  assert.equal(worker.stored.accountStates.a.lastResult.status, "already_checked_in");
  assert.equal(worker.requests.filter(request => request.url.endsWith("/auth/refresh")).length, 1);
});

test("temporary refresh failure stays retryable and does not submit a check-in", async context => {
  const worker = await createProtocolAccountWorker(context, {
    accounts: [{ id: "a", site: "apikey", name: "A", token: validToken, refreshToken, externalId: "17" }],
    state: completedLegacySites(), tabs: [],
    fetch: request => new Response(null, { status: request.url.endsWith("/auth/refresh") ? 503 : 401 })
  });
  assert.equal((await worker.send({ type: "RUN_NOW" })).started, true);
  await waitFor(() => worker.stored.state.run === null && worker.stored.state.sequence === null);
  assert.equal(worker.stored.accountStates.a.lastResult.status, "error");
  assert.equal(worker.stored.accountStates.a.blockedDay, null);
  assert.equal(worker.stored.accounts[0].refreshToken, refreshToken);
  assert.equal(worker.requests.some(request => request.url.endsWith("/redeem/checkin")), false);
});

test("cancellation during token renewal saves rotation and prevents further check-in requests", async context => {
  let release;
  const worker = await createProtocolAccountWorker(context, {
    accounts: [{ id: "a", site: "apikey", name: "A", token: validToken, refreshToken, externalId: "17" }],
    state: completedLegacySites(), tabs: [],
    fetch: request => request.url.endsWith("/auth/refresh") ? new Promise((resolve, reject) => {
      release = resolve;
      request.signal.addEventListener("abort", () => reject(request.signal.reason), { once: true });
    })
      : new Response(null, { status: 401 })
  });
  assert.equal((await worker.send({ type: "RUN_NOW" })).started, true);
  await waitFor(() => typeof release === "function");
  await worker.send({ type: "CANCEL" });
  release(Response.json({ code: 0, data: { access_token: renewedToken, refresh_token: renewedRefreshToken, expires_in: 3600 } }));
  await waitFor(() => worker.stored.accounts[0].refreshToken === renewedRefreshToken);
  assert.equal(worker.stored.accountStates.a.lastResult.status, "cancelled");
  assert.deepEqual(worker.requests.map(request => request.method), ["GET", "POST"]);
});

test("a website's rotated session is saved before its tab closes", async context => {
  const worker = await createProtocolAccountWorker(context, {
    accounts: [{ id: "a", site: "apikey", name: "A", token: validToken, refreshToken, externalId: "17", expiresAt: 1800000000000 }],
    accountStates: { a: { lastSuccessDay: "2000-01-01", blockedDay: "2000-01-02", automaticAttempts: 2, lastResult: { status: "needs_login" } } },
    fetch: () => Response.json({ id: 17, balance: 12.5 })
  });
  const sender = { id: "test", frameId: 0, url: "https://apikey.casa/redeem", tab: { id: 8, url: "https://apikey.casa/redeem" } };
  await worker.send({ type: "SYNC_PROTOCOL_ACCOUNT_SESSION", site: "apikey", externalId: "17",
    token: renewedToken, refreshToken: renewedRefreshToken, expiresAt: 1900000000000 }, sender);
  assert.equal(worker.stored.accounts[0].token, renewedToken);
  assert.equal(worker.stored.accounts[0].refreshToken, renewedRefreshToken);
  assert.equal(worker.stored.accountStates.a.lastSuccessDay, "2000-01-01");
  assert.equal(worker.stored.accountStates.a.blockedDay, null);
  assert.equal(worker.stored.accountStates.a.automaticAttempts, 2);
  assert.ok(worker.requests.every(request => request.method === "GET" && request.credentials === "omit"));
});

for (const expiryIncrease of [1000, 0]) {
  test(`a queued website rotation is retained with ${expiryIncrease ? "a later" : "the same"} expiry`, async context => {
    let release;
    const observedAt = Date.now() - 1000;
    const worker = await createProtocolAccountWorker(context, {
      accounts: [{ id: "a", site: "apikey", name: "A", token: validToken, refreshToken,
        externalId: "17", expiresAt: 1800000000000 }],
      fetch: (_request, index) => index === 0 ? new Promise(resolve => { release = resolve; })
        : Response.json({ id: 17, balance: 12.5 })
    });
    const sender = { id: "test", frameId: 0, url: "https://apikey.casa/redeem", tab: { id: 8, url: "https://apikey.casa/redeem" } };
    const message = { type: "SYNC_PROTOCOL_ACCOUNT_SESSION", site: "apikey", externalId: "17",
      token: renewedToken, refreshToken: renewedRefreshToken, expiresAt: 1900000000000, observedAt };
    const first = worker.send(message, sender);
    await waitFor(() => typeof release === "function");
    const latestToken = expiryIncrease ? "website-next-access-" + "c".repeat(20) : renewedToken;
    const latestRefreshToken = "website-next-refresh-" + "c".repeat(20);
    const next = worker.send({ ...message, token: latestToken, refreshToken: latestRefreshToken,
      expiresAt: 1900000000000 + expiryIncrease, observedAt: observedAt + 1 }, sender);
    release(Response.json({ id: 17, balance: 12.5 }));
    await Promise.all([first, next]);
    assert.equal(worker.stored.accounts[0].token, latestToken);
    assert.equal(worker.stored.accounts[0].refreshToken, latestRefreshToken);
    assert.equal(worker.stored.accounts[0].expiresAt, 1900000000000 + expiryIncrease);
  });
}

test("website sync rejects another identity, old credentials and messages from another origin or iframe", async context => {
  const worker = await createProtocolAccountWorker(context, {
    accounts: [{ id: "a", site: "apikey", name: "A", token: validToken, refreshToken, externalId: "17", expiresAt: 1800000000000 }],
    fetch: () => Response.json({ id: 18, balance: 12.5 })
  });
  const sender = { id: "test", frameId: 0, url: "https://apikey.casa/redeem", tab: { id: 8, url: "https://apikey.casa/redeem" } };
  const message = { type: "SYNC_PROTOCOL_ACCOUNT_SESSION", site: "apikey", externalId: "17",
    token: renewedToken, refreshToken: renewedRefreshToken, expiresAt: 1900000000000 };
  await worker.send(message, { ...sender, frameId: 1 });
  await worker.send(message, { ...sender, url: "https://attacker.example/", tab: { id: 8, url: "https://attacker.example/" } });
  await worker.send({ ...message, expiresAt: 1700000000000 }, sender);
  assert.equal(worker.requests.length, 0);
  await worker.send(message, sender);
  assert.equal(worker.stored.accounts[0].token, validToken);
  assert.equal(worker.stored.accounts[0].refreshToken, refreshToken);
  assert.equal(worker.requests.length, 1);
});

test("FreeGG authorizes the current logged-in tab and stores the initial balance separately", async context => {
  const worker = await createProtocolAccountWorker(context, {
    tabs: [{ id: 8, url: "https://freegg.app/dashboard/overview", active: true, status: "complete" }],
    authorization: { token: validToken, externalId: "21" },
    fetch: request => Response.json({ success: true, data: request.url.endsWith("/api/status")
      ? { quota_per_unit: 500000 } : { id: 21, username: "freegg-a", quota: 1250000 } })
  });
  assert.deepEqual(await worker.send({ type: "ADD_ACCOUNT", site: "freegg", name: "FreeGG A" }), { ok: true });
  const account = worker.stored.accounts[0];
  assert.equal(worker.stored.accountStates[account.id].balance.value, 2.5);
  assert.equal(worker.stored.accountStates[account.id].lastSuccessDay, undefined);
  assert.equal(worker.sentMessages.length, 0);
  assert.equal(worker.injected.length, 1);
  assert.equal(worker.injected[0].world, "MAIN");
  assert.deepEqual(worker.injected[0].target, { tabId: 8, frameIds: [0] });
  assert.ok(worker.requests.every(request => request.method === "GET" && request.credentials === "omit"));
  assert.equal("token" in (await worker.snapshot()).accounts[0], false);
  assert.deepEqual(worker.stored.freeggPendingAuthorizations, {});
});

test("FreeGG ignores manually supplied tokens and requires the active site tab", async context => {
  const worker = await createProtocolAccountWorker(context);
  const result = await worker.send({ type: "ADD_ACCOUNT", site: "freegg", name: "A", token: validToken });
  assert.match(result.error, /打开并激活 FreeGG/);
  assert.equal(worker.injected.length, 0);
  assert.equal(worker.stored.accounts.length, 0);
});

test("FreeGG retries reuse a pending authorization without exposing it in snapshots", async context => {
  let available = false;
  const worker = await createProtocolAccountWorker(context, {
    tabs: [{ id: 8, url: "https://freegg.app/dashboard/overview", active: true, status: "complete" }],
    authorization: args => args.pendingIds.includes("21") ? { externalId: "21", reuse: true }
      : { token: validToken, externalId: "21" },
    fetch: request => available ? Response.json({ success: true, data: request.url.endsWith("/api/status")
      ? { quota_per_unit: 500000 } : { id: 21, quota: 1250000 } }) : new Response(null, { status: 503 })
  });
  assert.ok((await worker.send({ type: "ADD_ACCOUNT", site: "freegg", name: "A" })).error);
  assert.equal(worker.stored.freeggPendingAuthorizations["21"], validToken);
  const snapshot = await worker.snapshot();
  assert.equal("freeggPendingAuthorizations" in snapshot, false);
  assert.equal(worker.stored.accounts.length, 0);
  available = true;
  assert.deepEqual(await worker.send({ type: "ADD_ACCOUNT", site: "freegg", name: "A" }), { ok: true });
  assert.equal(worker.stored.accounts.length, 1);
  assert.deepEqual(worker.stored.freeggPendingAuthorizations, {});
});

test("FreeGG authorization rejects identity changes and returns safe actionable errors", async context => {
  const worker = await createProtocolAccountWorker(context, {
    tabs: [{ id: 8, url: "https://freegg.app/dashboard/overview", active: true, status: "complete" }],
    authorization: { token: validToken, externalId: "21" },
    fetch: request => Response.json({ success: true, data: request.url.endsWith("/api/status")
      ? { quota_per_unit: 500000 } : { id: 22, quota: 1250000 } })
  });
  const result = await worker.send({ type: "ADD_ACCOUNT", site: "freegg", name: "A" });
  assert.match(result.error, /账号.*变化|账号.*不一致/);
  assert.equal(worker.stored.accounts.length, 0);
});

test("FreeGG verification leaves popup snapshots available and rejects overlapping additions", async context => {
  let release;
  const worker = await createProtocolAccountWorker(context, {
    tabs: [{ id: 8, url: "https://freegg.app/dashboard/overview", active: true, status: "complete" }],
    authorization: () => new Promise(resolve => { release = resolve; })
  });
  const addition = worker.send({ type: "ADD_ACCOUNT", site: "freegg", name: "A" });
  await waitFor(() => typeof release === "function");
  assert.equal((await worker.snapshot()).accounts.length, 0);
  assert.match((await worker.send({ type: "ADD_ACCOUNT", site: "freegg", name: "B" })).error, /正在.*授权/);
  release({ error: "cancelled" });
  assert.match((await addition).error, /取消/);
  assert.equal(worker.stored.accounts.length, 0);
});

test("balance refresh isolates accounts and does not alter check-in completion", async context => {
  const worker = await createProtocolAccountWorker(context, {
    accounts: [
      { id: "a", site: "apikey", name: "A", token: validToken, externalId: "17" },
      { id: "b", site: "apikey", name: "B", token: "{{SECRET_secondaccount}}", externalId: "18" }
    ],
    accountStates: { a: { lastSuccessDay: "2000-01-01" } },
    fetch: request => request.authorization === `Bearer ${validToken}`
      ? Response.json({ id: 17, balance: 12.5 }) : new Response(null, { status: 401 })
  });
  const result = await worker.send({ type: "REFRESH_ACCOUNT_BALANCES", site: "apikey" });
  assert.equal(result.ok, true);
  assert.equal(worker.stored.accountStates.a.balance.value, 12.5);
  assert.equal(worker.stored.accountStates.a.lastSuccessDay, "2000-01-01");
  assert.equal(worker.stored.accountStates.b.balanceError, "needs_login");
  assert.equal(worker.created.length, 0);
  assert.ok(worker.requests.every(request => request.method === "GET"));
});

test("pending balance requests leave snapshots responsive and merge the latest account state", async context => {
  let release;
  const worker = await createProtocolAccountWorker(context, {
    accounts: [{ id: "a", site: "apikey", name: "A", token: validToken, externalId: "17" }],
    fetch: () => new Promise(resolve => { release = resolve; })
  });
  const refresh = worker.send({ type: "REFRESH_ACCOUNT_BALANCES", site: "apikey" });
  await waitFor(() => typeof release === "function");
  assert.equal((await worker.snapshot()).accounts.length, 1);
  assert.match((await worker.send({ type: "REFRESH_ACCOUNT_BALANCES", site: "apikey" })).error, /正在刷新/);
  worker.stored.accountStates.a = { lastSuccessDay: "2099-01-01", automaticAttempts: 2 };
  release(Response.json({ id: 17, balance: 12.5 }));
  assert.equal((await refresh).ok, true);
  assert.equal(worker.stored.accountStates.a.balance.value, 12.5);
  assert.equal(worker.stored.accountStates.a.lastSuccessDay, "2099-01-01");
  assert.equal(worker.stored.accountStates.a.automaticAttempts, 2);
});

test("a balance response cannot restore an account removed while the request was pending", async context => {
  let release;
  const worker = await createProtocolAccountWorker(context, {
    accounts: [{ id: "a", site: "apikey", name: "A", token: validToken, externalId: "17" }],
    fetch: () => new Promise(resolve => { release = resolve; })
  });
  const refresh = worker.send({ type: "REFRESH_ACCOUNT_BALANCES", site: "apikey" });
  await waitFor(() => typeof release === "function");
  assert.deepEqual(await worker.send({ type: "REMOVE_ACCOUNT", accountId: "a" }), { ok: true });
  release(Response.json({ id: 17, balance: 12.5 }));
  assert.equal((await refresh).ok, true);
  assert.equal(worker.stored.accounts.length, 0);
  assert.equal("a" in worker.stored.accountStates, false);
});

test("a delayed balance response preserves a newer balance from another task", async context => {
  let release;
  const worker = await createProtocolAccountWorker(context, {
    accounts: [{ id: "a", site: "apikey", name: "A", token: validToken, externalId: "17" }],
    fetch: () => new Promise(resolve => { release = resolve; })
  });
  const refresh = worker.send({ type: "REFRESH_ACCOUNT_BALANCES", site: "apikey" });
  await waitFor(() => typeof release === "function");
  const balance = { value: 99, at: Date.now() + 1 };
  worker.stored.accountStates.a = { balance, lastSuccessDay: "2099-01-01" };
  release(Response.json({ id: 17, balance: 12.5 }));
  assert.equal((await refresh).ok, true);
  assert.deepEqual(worker.stored.accountStates.a.balance, balance);
});

function completedLegacySites() {
  const day = clock(Date.now(), "Asia/Shanghai").day;
  return {
    lastLoginDay: day, apikeyLastSuccessDay: day, chatflowsLastSuccessDay: day,
    xingchiLastSuccessDay: day, freeggLastSuccessDay: day, omniaiLastSuccessDay: day
  };
}

async function waitFor(predicate) {
  for (let attempt = 0; attempt < 30; attempt++) {
    if (predicate()) return;
    await new Promise(resolve => setImmediate(resolve));
  }
  assert.fail("protocol operation did not settle");
}

test("adding an account requires the active matching site tab, captures and validates before local save", async context => {
  const worker = await createProtocolAccountWorker(context, {
    capturedSession: { token: validToken, refreshToken, expiresAt: 1900000000000 }, state: completedLegacySites(), tabs: [
      { id: 8, url: "https://sub.omniai.cc/login", active: true, status: "complete" }
    ]
  });
  const response = await worker.send({ type: "ADD_ACCOUNT", site: "omniai", name: "Omni A" });
  assert.equal(response.ok, true, JSON.stringify(response));
  assert.equal(worker.sentMessages[0].id, 8);
  assert.deepEqual(worker.sentMessages[0].message, { type: "CAPTURE_PROTOCOL_ACCOUNT_TOKEN", site: "omniai" });
  assert.equal(worker.requests.length, 1);
  assert.equal(worker.requests[0].method, "GET");
  assert.equal(worker.requests[0].credentials, "omit");
  assert.deepEqual(worker.stored.accounts.map(({ site, name }) => ({ site, name })), [{ site: "omniai", name: "Omni A" }]);
  assert.equal(worker.stored.accounts[0].token, validToken);
  assert.equal(worker.stored.accounts[0].refreshToken, refreshToken);
  assert.equal(worker.stored.accounts[0].externalId, "17");
  assert.equal((await worker.snapshot()).accounts[0].canRefresh, true);
});

test("account capture rejects wrong origin, missing token and duplicate token without saving", async context => {
  const worker = await createProtocolAccountWorker(context, {
    capturedToken: validToken,
    tabs: [{ id: 8, url: "https://attacker.example/", active: true, status: "complete" }]
  });
  assert.ok((await worker.send({ type: "ADD_ACCOUNT", site: "omniai", name: "A" })).error);
  assert.equal(worker.sentMessages.length, 0);
  worker.tabs[0].url = siteUrl;
  worker.tabs[0].active = true;
  const added = await worker.send({ type: "ADD_ACCOUNT", site: "omniai", name: "A" });
  assert.equal(added.ok, true, JSON.stringify(added));
  assert.ok((await worker.send({ type: "ADD_ACCOUNT", site: "omniai", name: "B" })).error);
  assert.equal(worker.stored.accounts.length, 1);
});

test("snapshot redacts tokens and removal clears account state but is rejected while account runs", async context => {
  let release;
  const worker = await createProtocolAccountWorker(context, {
    state: completedLegacySites(),
    accounts: [{ id: "a1", site: "omniai", name: "A", token: validToken, createdAt: 1 }],
    accountStates: { a1: { lastResult: { status: "rewarded" } } },
    fetch: () => new Promise(resolve => { release = resolve; })
  });
  const snapshot = await worker.snapshot();
  assert.equal("token" in snapshot.accounts[0], false);
  assert.doesNotMatch(JSON.stringify(snapshot), /local-test-token-1234567890/);
  const started = await worker.send({ type: "RUN_NOW" });
  assert.equal(started.started, true);
  await waitFor(() => typeof release === "function");
  const rejectedRemoval = await worker.send({ type: "REMOVE_ACCOUNT", accountId: "a1" });
  assert.ok(rejectedRemoval.error, JSON.stringify(rejectedRemoval));
  assert.equal(worker.stored.accounts.length, 1);
  await worker.send({ type: "CANCEL" });
  release(Response.json({ code: 0, data: { enabled: true, can_checkin: true, checked_in: false } }));
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(await worker.send({ type: "REMOVE_ACCOUNT", accountId: "a1" }), { ok: true });
  assert.equal(worker.stored.accounts.length, 0);
  assert.equal("a1" in worker.stored.accountStates, false);
});

test("protocol account execution opens no task tab and stores completion independently", async context => {
  const day = clock(Date.now(), "Asia/Shanghai").day;
  const worker = await createProtocolAccountWorker(context, {
    accounts: [{ id: "omni-a", site: "omniai", name: "A", token: validToken, createdAt: 1 }],
    state: {
      lastLoginDay: day, apikeyLastSuccessDay: day, chatflowsLastSuccessDay: day,
      xingchiLastSuccessDay: day, freeggLastSuccessDay: day, omniaiLastSuccessDay: "2000-01-01"
    },
    fetch: async request => {
      assert.equal(request.credentials, "omit");
      assert.equal(request.authorization, `Bearer ${validToken}`);
      return Response.json({ code: 0, data: request.method === "POST"
        ? { amount: 2 } : { enabled: true, can_checkin: true, checked_in: false, balance: 10 } });
    }
  });
  const result = await worker.send({ type: "RUN_NOW" });
  assert.equal(result.started, true, JSON.stringify(result));
  assert.equal(worker.created.length, 0);
  await waitFor(() => worker.stored.state.run === null);
  assert.equal(worker.stored.accountStates["omni-a"].lastResult.status, "rewarded");
  assert.equal(worker.stored.accountStates["omni-a"].lastSuccessDay, day);
  assert.equal(worker.stored.state.omniaiLastSuccessDay, "2000-01-01");
  assert.equal(worker.stored.state.run, null);
});

test("cancelling a pending account status check prevents its claim and later accounts", async context => {
  let releaseStatus;
  let firstStatus = true;
  const worker = await createProtocolAccountWorker(context, {
    accounts: [
      { id: "omni-a", site: "omniai", name: "A", token: validToken, createdAt: 1 },
      { id: "omni-b", site: "omniai", name: "B", token: "{{SECRET_secondaccount}}", createdAt: 2 }
    ],
    state: { ...completedLegacySites(), omniaiLastSuccessDay: "2000-01-01" },
    fetch: request => {
      if (request.method === "GET" && firstStatus) {
        firstStatus = false;
        return new Promise(resolve => { releaseStatus = resolve; });
      }
      return Response.json({ code: 0, data: { enabled: true, can_checkin: true, checked_in: false } });
    }
  });

  assert.equal((await worker.send({ type: "RUN_NOW" })).started, true);
  await waitFor(() => typeof releaseStatus === "function");
  assert.equal(worker.requests.length, 1);

  await worker.send({ type: "CANCEL" });
  releaseStatus(Response.json({ code: 0, data: { enabled: true, can_checkin: true, checked_in: false } }));
  await new Promise(resolve => setImmediate(resolve));
  await new Promise(resolve => setImmediate(resolve));

  assert.deepEqual(worker.requests.map(request => request.method), ["GET"]);
  assert.equal(worker.stored.state.run, null);
  assert.equal(worker.stored.state.sequence, null);
  assert.equal(worker.stored.accountStates["omni-a"].lastResult.status, "cancelled");
  assert.equal(worker.stored.accountStates["omni-b"], undefined);
});

test("a disabled protocol account remains unavailable without scheduling a retry", async context => {
  const worker = await createProtocolAccountWorker(context, {
    accounts: [{ id: "api-a", site: "apikey", name: "A", token: validToken, createdAt: 1 }],
    state: { ...completedLegacySites(), apikeyLastSuccessDay: "2000-01-01" },
    fetch: request => Response.json(request.url.endsWith("/api/v1/auth/me")
      ? { id: 17, balance: 12 }
      : { checked_in: false, enabled: false, reward: 0 })
  });

  assert.equal((await worker.send({ type: "RUN_NOW" })).started, true);
  await waitFor(() => worker.stored.state.run === null);

  assert.equal(worker.stored.accountStates["api-a"].lastResult.status, "unavailable");
  assert.equal(worker.stored.accountStates["api-a"].retryAt, null);
  assert.deepEqual(worker.requests.map(request => request.method), ["GET", "GET"]);
});

test("account failures continue in registration order and completed accounts are skipped the same day", async context => {
  const secondToken = "{{SECRET_secondaccount}}";
  const worker = await createProtocolAccountWorker(context, {
    accounts: [
      { id: "omni-a", site: "omniai", name: "A", token: validToken, createdAt: 1 },
      { id: "omni-b", site: "omniai", name: "B", token: secondToken, createdAt: 2 }
    ],
    state: completedLegacySites(),
    fetch: request => request.authorization === `Bearer ${validToken}`
      ? Response.json({ code: 401 }, { status: 401 })
      : Response.json({ code: 0, data: { enabled: true, checked_in: true, can_checkin: false, balance: 12 } })
  });

  assert.equal((await worker.send({ type: "RUN_NOW" })).started, true);
  await waitFor(() => worker.stored.state.run === null && worker.stored.state.sequence === null);
  assert.deepEqual(worker.requests.map(request => request.authorization), [`Bearer ${validToken}`, `Bearer ${secondToken}`]);
  assert.equal(worker.stored.accountStates["omni-a"].lastResult.status, "needs_login");
  assert.equal(worker.stored.accountStates["omni-b"].lastResult.status, "already_checked_in");
  assert.equal(worker.created.length, 0);

  assert.equal((await worker.send({ type: "RUN_NOW" })).started, true);
  await waitFor(() => worker.stored.state.run === null && worker.stored.state.sequence === null);
  assert.deepEqual(worker.requests.map(request => request.authorization), [
    `Bearer ${validToken}`, `Bearer ${secondToken}`, `Bearer ${validToken}`
  ]);
});

test("a delayed timeout from a previous task does not interrupt the current protocol account", async context => {
  let releaseStatus;
  const worker = await createProtocolAccountWorker(context, {
    accounts: [{ id: "omni-a", site: "omniai", name: "A", token: validToken, createdAt: 1 }],
    state: completedLegacySites(),
    fetch: () => new Promise(resolve => { releaseStatus = resolve; })
  });

  await worker.send({ type: "RUN_NOW" });
  await waitFor(() => typeof releaseStatus === "function");
  const runId = worker.stored.state.run.id;
  worker.listeners.alarm({ name: "timeout" });
  const snapshot = await worker.snapshot();
  assert.equal(snapshot.state.run?.id, runId);
  await worker.send({ type: "CANCEL" });
  releaseStatus(Response.json({ code: 0, data: { enabled: true, can_checkin: true, checked_in: false } }));
  await new Promise(resolve => setImmediate(resolve));
});
