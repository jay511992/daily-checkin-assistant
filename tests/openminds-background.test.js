import assert from "node:assert/strict";
import test from "node:test";
import { clock, RUN_TIMEOUT, RETRY_DELAY } from "../core.js";
import { createProtocolAccountWorker } from "./helpers/protocol-account-worker.js";
import { createOpenmindsBridge } from "./helpers/openminds-bridge.js";

const origin = "https://openminds.one";
const completed = () => Object.fromEntries(["lastLoginDay", ...["apikey", "chatflows", "xingchi", "freegg", "omniai", "qingxiang", "apifuli"]
  .map(site => `${site}LastSuccessDay`)].map(key => [key, clock(Date.now(), "Asia/Shanghai").day]));
const senderFor = run => ({ tab: { id: run.tabId }, frameId: 0, url: `${origin}/custom/claim` });

test("OpenMinds legacy task integrates the bridge and skips a confirmed day", async context => {
  const worker = await createProtocolAccountWorker(context, { state: { ...completed(), openmindsLastSuccessDay: null },
    settings: { openmindsEnabled: true, autoClose: true } });
  assert.equal((await worker.send({ type: "RUN_NOW" })).started, true);
  const run = structuredClone(worker.stored.state.run);
  assert.equal(run.task, "openminds");
  assert.equal(worker.created[0].url, `${origin}/custom/claim`);
  await createOpenmindsBridge({ status: { claimed_today: true, claimed_amount: 8.66, balance: 720.19 },
    transport: message => worker.send(message, senderFor(run)) });
  const snapshot = await worker.snapshot();
  assert.equal(snapshot.state.openmindsLastResult.status, "already_checked_in");
  assert.equal(snapshot.state.openmindsLastResult.amount, 8.66);
  assert.equal(snapshot.state.run, null);
  assert.deepEqual(worker.removed, [run.tabId]);
  assert.equal((await worker.send({ type: "RUN_NOW" })).started, false);
});

test("OpenMinds task results require the active top-level task page, run ID and deadline", async context => {
  const worker = await createProtocolAccountWorker(context, { state: { ...completed(), openmindsLastSuccessDay: null }, settings: { openmindsEnabled: true } });
  await worker.send({ type: "RUN_NOW" });
  const run = worker.stored.state.run;
  assert.equal(run?.task, "openminds");
  const sender = senderFor(run);
  const message = { type: "OPENMINDS_TASK_RESULT", runId: run.id, result: { status: "rewarded", amount: 8.66 } };
  assert.deepEqual(await worker.send({ type: "OPENMINDS_TASK_CONTEXT" }, sender), { runId: run.id, deadline: run.startedAt + RUN_TIMEOUT });
  for (const invalid of [{ ...sender, frameId: 1 }, { ...sender, tab: { id: run.tabId + 1 } },
    { ...sender, url: `${origin}/dashboard` }, { ...sender, url: "https://attacker.example/custom/claim" }]) {
    assert.deepEqual(await worker.send(message, invalid), {});
  }
  assert.deepEqual(await worker.send({ ...message, runId: "old" }, sender), {});
  worker.tabs.find(tab => tab.id === run.tabId).pendingUrl = `${origin}/login`;
  assert.deepEqual(await worker.send(message, sender), {});
  delete worker.tabs.find(tab => tab.id === run.tabId).pendingUrl;
  run.startedAt = Date.now() - RUN_TIMEOUT;
  assert.deepEqual(await worker.send(message, sender), {});
  assert.equal(worker.stored.state.openmindsLastSuccessDay, null);
});

test("OpenMinds saved accounts run sequentially without pages and tolerate an expired account", async context => {
  const worker = await createProtocolAccountWorker(context, { state: completed(), tabs: [], accounts: [
    { id: "bad", site: "openminds", name: "Expired", token: "openminds-bad-fixture".repeat(2), externalId: "1" },
    { id: "good", site: "openminds", name: "Current", token: "openminds-good-fixture".repeat(2), externalId: "317" }
  ], fetch: request => {
    if (request.authorization.includes("bad")) return Response.json({ code: 401 }, { status: 401 });
    return Response.json(request.url.endsWith("/auth/me") ? { code: 0, data: { id: 317, username: "open-a", balance: 720.19 } }
      : { enabled: true, claimed_today: true, claimed_amount: 8.66, balance: 720.19 });
  } });
  await worker.send({ type: "RUN_NOW" });
  for (let i = 0; i < 20 && worker.stored.state.run; i++) await new Promise(resolve => setImmediate(resolve));
  assert.equal(worker.stored.accountStates.bad?.lastResult.status, "needs_login");
  assert.equal(worker.stored.accountStates.good?.lastResult.status, "already_checked_in");
  assert.equal(worker.created.length, 0);
  assert.equal(worker.requests.some(request => request.method === "POST"), false);
});

test("OpenMinds owns daily and retry alarms and recovers interrupted page tasks", async context => {
  const retryAt = Date.now() + RETRY_DELAY;
  const worker = await createProtocolAccountWorker(context, { state: { ...completed(), openmindsLastSuccessDay: null, openmindsRetryAt: retryAt },
    settings: { openmindsEnabled: true } });
  await worker.send({ type: "SAVE_SETTINGS", settings: worker.stored.settings });
  assert.equal(worker.alarms.get("retry")?.when, retryAt);
  assert.ok(worker.alarms.get("daily")?.when > Date.now());
  await worker.send({ type: "RUN_NOW" });
  worker.listeners.removed(worker.stored.state.run.tabId, { isWindowClosing: true });
  await worker.snapshot();
  assert.equal(worker.stored.state.openmindsLastResult?.status, "interrupted");
  await worker.send({ type: "SAVE_SETTINGS", settings: { ...worker.stored.settings, openmindsEnabled: false } });
  assert.equal(worker.alarms.has("daily"), false);
  assert.equal(worker.alarms.has("retry"), false);
});

test("OpenMinds saved account retains the full-balance reason and balance in the popup snapshot", async context => {
  const worker = await createProtocolAccountWorker(context, { tabs: [], accounts: [
    { id: "full", site: "openminds", name: "Full", token: "full-balance-fixture".repeat(2), externalId: "317" }
  ], fetch: request => Response.json(request.url.endsWith("/auth/me")
    ? { code: 0, data: { id: 317, balance: 200 } }
    : { enabled: true, claimed_today: false, available: 0, target_usd: 200, balance: 200 }) });
  await worker.send({ type: "RUN_ACCOUNT_NOW", accountId: "full" });
  for (let i = 0; i < 20 && worker.stored.state.run; i++) await new Promise(resolve => setImmediate(resolve));
  const snapshot = await worker.snapshot();
  const state = snapshot.accountStates.full;
  assert.equal(state.lastResult.status, "unavailable");
  assert.equal(state.lastResult.reason, "balance_full");
  assert.equal(state.balance.value, 200);
  assert.equal(state.lastSuccessDay, undefined);
  assert.equal(worker.requests.some(request => request.method === "POST"), false);
});
