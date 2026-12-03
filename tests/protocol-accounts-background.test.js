import assert from "node:assert/strict";
import test from "node:test";
import { createProtocolAccountWorker } from "./helpers/protocol-account-worker.js";
import { clock } from "../core.js";

const siteUrl = "https://sub.omniai.cc/checkin/";
const validToken = "local-test-token-1234567890";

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
    capturedToken: validToken, state: completedLegacySites(), tabs: [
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
