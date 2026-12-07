import assert from "node:assert/strict";
import test from "node:test";
import { clock, RETRY_DELAY, RUN_TIMEOUT } from "../core.js";
import { createProtocolAccountWorker } from "./helpers/protocol-account-worker.js";
import { createApifuliBridge } from "./helpers/apifuli-bridge.js";

const origin = "https://apifuli.com";
const completedOthers = () => Object.fromEntries([
  "lastLoginDay", "apikeyLastSuccessDay", "chatflowsLastSuccessDay", "xingchiLastSuccessDay", "freeggLastSuccessDay", "omniaiLastSuccessDay", "qingxiangLastSuccessDay"
].map(key => [key, clock(Date.now(), "Asia/Shanghai").day]));
const senderFor = run => ({ tab: { id: run.tabId }, frameId: 0, url: `${origin}/checkin` });

test("APIFuli page task follows the first seven sites and skips today's confirmation", async context => {
  const worker = await createProtocolAccountWorker(context, {
    state: { ...completedOthers(), apifuliLastSuccessDay: null }, settings: { apifuliEnabled: true, autoClose: true }
  });
  assert.equal((await worker.send({ type: "RUN_NOW" })).started, true);
  const run = structuredClone(worker.stored.state.run);
  assert.equal(run.task, "apifuli");
  assert.equal(worker.created[0].url, `${origin}/checkin`);
  assert.equal(worker.stored.state.sequence.total, 1);
  await createApifuliBridge({ transport: message => worker.send(message, senderFor(run)) });
  const snapshot = await worker.snapshot();
  assert.equal(snapshot.state.apifuliLastResult.status, "rewarded");
  assert.equal(snapshot.state.apifuliLastResult.balance, 13.5);
  assert.equal(snapshot.state.apifuliLastSuccessDay, clock(Date.now(), "Asia/Shanghai").day);
  assert.equal(snapshot.state.run, null);
  assert.deepEqual(worker.removed, [run.tabId]);
  assert.equal((await worker.send({ type: "RUN_NOW" })).started, false);
  assert.doesNotMatch(JSON.stringify(snapshot), /page-access|auth_token/);
});

test("Apifuli task results require the active top-level checkin tab, run ID and deadline", async context => {
  const worker = await createProtocolAccountWorker(context, { state: { ...completedOthers(), apifuliLastSuccessDay: null }, settings: { apifuliEnabled: true } });
  await worker.send({ type: "RUN_NOW" });
  const run = worker.stored.state.run;
  const sender = senderFor(run);
  const message = { type: "APIFULI_TASK_RESULT", runId: run.id, result: { status: "rewarded", amount: 9 } };
  assert.deepEqual(await worker.send({ type: "APIFULI_TASK_CONTEXT" }, sender), {
    runId: run.id, deadline: run.startedAt + RUN_TIMEOUT
  });
  assert.deepEqual(await worker.send({ ...message, type: "QINGXIANG_TASK_RESULT" }, sender), {});
  for (const invalid of [
    { ...sender, tab: { id: run.tabId + 1 } }, { ...sender, frameId: 1 },
    { ...sender, url: "https://attacker.example/checkin" }, { ...sender, url: `${origin}/login` }
  ]) assert.deepEqual(await worker.send(message, invalid), {});
  assert.deepEqual(await worker.send({ ...message, runId: "old" }, sender), {});
  worker.tabs.find(tab => tab.id === run.tabId).url = `${origin}/dashboard`;
  assert.deepEqual(await worker.send(message, sender), {});
  worker.tabs.find(tab => tab.id === run.tabId).url = `${origin}/checkin`;
  worker.tabs.find(tab => tab.id === run.tabId).pendingUrl = `${origin}/login`;
  assert.deepEqual(await worker.send(message, sender), {});
  delete worker.tabs.find(tab => tab.id === run.tabId).pendingUrl;
  worker.stored.state.run.startedAt = Date.now() - RUN_TIMEOUT;
  assert.deepEqual(await worker.send(message, sender), {});
  assert.equal(worker.stored.state.apifuliLastSuccessDay, null);
});

test("Apifuli legacy interruption is retryable and cancellation rejects a late success", async context => {
  const worker = await createProtocolAccountWorker(context, { state: { ...completedOthers(), apifuliLastSuccessDay: null }, settings: { apifuliEnabled: true } });
  await worker.send({ type: "RUN_NOW" });
  const run = structuredClone(worker.stored.state.run);
  worker.listeners.removed(run.tabId, { isWindowClosing: true });
  await worker.snapshot();
  assert.equal(worker.stored.state.apifuliLastResult.status, "interrupted");
  assert.ok(worker.stored.state.apifuliRetryAt >= Date.now() + RETRY_DELAY - 1000);
  await worker.send({ type: "RUN_NOW" });
  const next = structuredClone(worker.stored.state.run);
  await worker.send({ type: "CANCEL" });
  assert.deepEqual(await worker.send({ type: "APIFULI_TASK_RESULT", runId: next.id,
    result: { status: "rewarded", amount: 1 } }, senderFor(next)), {});
  assert.equal(worker.stored.state.apifuliLastResult.status, "cancelled");
  assert.equal(worker.stored.state.apifuliLastSuccessDay, null);
});

test("Apifuli adds the current site account read-only and keeps credentials out of the popup", async context => {
  const worker = await createProtocolAccountWorker(context, {
    tabs: [{ id: 20, url: `${origin}/checkin`, active: true }],
    capturedSession: { token: "apifuli-saved-access-1234567890", refreshToken: "apifuli-saved-refresh-1234567890", expiresAt: 1900000000000 }
  });
  assert.equal((await worker.send({ type: "ADD_ACCOUNT", site: "apifuli", name: "福利 A" })).ok, true);
  assert.equal(worker.stored.accounts[0].externalId, "17");
  assert.equal(worker.requests[0].url, `${origin}/api/v1/auth/me`);
  assert.ok(worker.requests.every(call => call.method === "GET"));
  assert.doesNotMatch(JSON.stringify(await worker.snapshot()), /saved-access|saved-refresh/);
});

test("Apifuli protocol accounts continue after a failed account without opening task pages", async context => {
  const worker = await createProtocolAccountWorker(context, {
    state: completedOthers(), accounts: [
      { id: "bad", site: "apifuli", name: "失效账号", token: "apifuli-bad-access-1234567890", externalId: "30" },
      { id: "good", site: "apifuli", name: "福利 A", token: "apifuli-good-access-1234567890", externalId: "31" }
    ],
    tabs: [], fetch: request => {
      if (request.authorization.includes("bad")) return Response.json({ code: 401 }, { status: 401 });
      return Response.json({ code: 0, data: request.url.endsWith("/auth/me") ? { id: 31, username: "qing-a", balance: 12.5 }
        : { enabled: true, checked_in: true, reward: 0.25, balance: 13.5 } });
    }
  });
  await worker.send({ type: "RUN_NOW" });
  for (let i = 0; i < 20 && worker.stored.state.run; i++) await new Promise(resolve => setImmediate(resolve));
  assert.equal(worker.stored.accountStates.bad.lastResult.status, "needs_login");
  assert.equal(worker.stored.accountStates.good.lastResult.status, "already_checked_in");
  assert.equal(worker.stored.state.run, null);
  assert.equal(worker.created.length, 0);
  assert.equal(worker.requests.some(call => call.method === "POST"), false);
});

test("APIFuli contributes independent daily and retry alarms and disabled settings remove them", async context => {
  const retryAt = Date.now() + RETRY_DELAY;
  const worker = await createProtocolAccountWorker(context, {
    state: { ...completedOthers(), apifuliLastSuccessDay: null, apifuliRetryAt: retryAt },
    settings: { apifuliEnabled: true }
  });
  await worker.send({ type: "SAVE_SETTINGS", settings: worker.stored.settings });
  assert.equal(worker.alarms.get("retry").when, retryAt);
  assert.ok(worker.alarms.get("daily").when > Date.now());
  await worker.send({ type: "SAVE_SETTINGS", settings: { ...worker.stored.settings, apifuliEnabled: false } });
  assert.equal(worker.alarms.has("retry"), false);
  assert.equal(worker.alarms.has("daily"), false);
});

test("APIFuli startup restores only the original task deadline and timeout requires attention", async context => {
  const startedAt = Date.now() - 1000;
  const worker = await createProtocolAccountWorker(context, {
    state: { ...completedOthers(), apifuliLastSuccessDay: null,
      run: { id: "fuli-restored", task: "apifuli", stage: "apifuli", tabId: 20, startedAt } },
    tabs: [{ id: 20, url: `${origin}/checkin`, status: "complete" }], settings: { apifuliEnabled: true }
  });
  worker.listeners.startup();
  await worker.snapshot();
  assert.equal(worker.stored.state.run.id, "fuli-restored");
  assert.equal(worker.alarms.get("timeout").when, startedAt + RUN_TIMEOUT);
  worker.stored.state.run.startedAt = Date.now() - RUN_TIMEOUT;
  worker.listeners.alarm({ name: "timeout" });
  await worker.snapshot();
  assert.equal(worker.stored.state.apifuliLastResult.status, "needs_attention");
  assert.equal(worker.stored.state.apifuliLastSuccessDay, null);
});
