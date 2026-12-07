import assert from "node:assert/strict";
import test from "node:test";
import { clock, RETRY_DELAY, RUN_TIMEOUT } from "../core.js";
import { createProtocolAccountWorker } from "./helpers/protocol-account-worker.js";
import { createQingxiangBridge } from "./helpers/qingxiang-bridge.js";

const origin = "https://gogo.aiqingxiang.xyz";
const completedOthers = () => Object.fromEntries([
  "lastLoginDay", "apikeyLastSuccessDay", "chatflowsLastSuccessDay", "xingchiLastSuccessDay", "freeggLastSuccessDay", "omniaiLastSuccessDay"
].map(key => [key, clock(Date.now(), "Asia/Shanghai").day]));
const senderFor = run => ({ tab: { id: run.tabId }, frameId: 0, url: `${origin}/check-in` });

test("Qingxiang legacy task opens its check-in after all six sites and skips today's confirmation", async context => {
  const worker = await createProtocolAccountWorker(context, {
    state: { ...completedOthers(), qingxiangLastSuccessDay: null }, settings: { qingxiangEnabled: true, autoClose: true }
  });
  assert.equal((await worker.send({ type: "RUN_NOW" })).started, true);
  const run = structuredClone(worker.stored.state.run);
  assert.equal(run.task, "qingxiang");
  assert.equal(worker.created[0].url, `${origin}/check-in`);
  assert.equal(worker.stored.state.sequence.total, 1);
  await createQingxiangBridge({ transport: message => worker.send(message, senderFor(run)) });
  const snapshot = await worker.snapshot();
  assert.equal(snapshot.state.qingxiangLastResult.status, "rewarded");
  assert.equal(snapshot.state.qingxiangLastResult.balance, 12.75);
  assert.equal(snapshot.state.qingxiangLastSuccessDay, clock(Date.now(), "Asia/Shanghai").day);
  assert.equal(snapshot.state.run, null);
  assert.deepEqual(worker.removed, [run.tabId]);
  assert.equal((await worker.send({ type: "RUN_NOW" })).started, false);
  assert.doesNotMatch(JSON.stringify(snapshot), /page-access|auth_token/);
});

test("Qingxiang task results require the active top-level check-in tab, run ID and deadline", async context => {
  const worker = await createProtocolAccountWorker(context, { state: { ...completedOthers(), qingxiangLastSuccessDay: null }, settings: { qingxiangEnabled: true } });
  await worker.send({ type: "RUN_NOW" });
  const run = worker.stored.state.run;
  const sender = senderFor(run);
  const message = { type: "QINGXIANG_TASK_RESULT", runId: run.id, result: { status: "rewarded", amount: 9 } };
  for (const invalid of [
    { ...sender, tab: { id: run.tabId + 1 } }, { ...sender, frameId: 1 },
    { ...sender, url: "https://attacker.example/check-in" }, { ...sender, url: `${origin}/login` }
  ]) assert.deepEqual(await worker.send(message, invalid), {});
  assert.deepEqual(await worker.send({ ...message, runId: "old" }, sender), {});
  worker.tabs.find(tab => tab.id === run.tabId).pendingUrl = `${origin}/login`;
  assert.deepEqual(await worker.send(message, sender), {});
  delete worker.tabs.find(tab => tab.id === run.tabId).pendingUrl;
  worker.stored.state.run.startedAt = Date.now() - RUN_TIMEOUT;
  assert.deepEqual(await worker.send(message, sender), {});
  assert.equal(worker.stored.state.qingxiangLastSuccessDay, null);
});

test("Qingxiang legacy interruption is retryable and cancellation rejects a late success", async context => {
  const worker = await createProtocolAccountWorker(context, { state: { ...completedOthers(), qingxiangLastSuccessDay: null }, settings: { qingxiangEnabled: true } });
  await worker.send({ type: "RUN_NOW" });
  const run = structuredClone(worker.stored.state.run);
  worker.listeners.removed(run.tabId, { isWindowClosing: true });
  await worker.snapshot();
  assert.equal(worker.stored.state.qingxiangLastResult.status, "interrupted");
  assert.ok(worker.stored.state.qingxiangRetryAt >= Date.now() + RETRY_DELAY - 1000);
  await worker.send({ type: "RUN_NOW" });
  const next = structuredClone(worker.stored.state.run);
  await worker.send({ type: "CANCEL" });
  assert.deepEqual(await worker.send({ type: "QINGXIANG_TASK_RESULT", runId: next.id,
    result: { status: "rewarded", amount: 1 } }, senderFor(next)), {});
  assert.equal(worker.stored.state.qingxiangLastResult.status, "cancelled");
  assert.equal(worker.stored.state.qingxiangLastSuccessDay, null);
});

test("Qingxiang adds the current site account read-only and keeps credentials out of the popup", async context => {
  const worker = await createProtocolAccountWorker(context, {
    tabs: [{ id: 20, url: `${origin}/check-in`, active: true }],
    capturedSession: { token: "qingxiang-saved-access-1234567890", refreshToken: "qingxiang-saved-refresh-1234567890", expiresAt: 1900000000000 }
  });
  assert.equal((await worker.send({ type: "ADD_ACCOUNT", site: "qingxiang", name: "轻享 A" })).ok, true);
  assert.equal(worker.stored.accounts[0].externalId, "17");
  assert.equal(worker.requests[0].url, `${origin}/api/v1/auth/me`);
  assert.ok(worker.requests.every(call => call.method === "GET"));
  assert.doesNotMatch(JSON.stringify(await worker.snapshot()), /saved-access|saved-refresh/);
});

test("Qingxiang protocol accounts continue after a failed account without opening task pages", async context => {
  const worker = await createProtocolAccountWorker(context, {
    state: completedOthers(), accounts: [
      { id: "bad", site: "qingxiang", name: "失效账号", token: "qingxiang-bad-access-1234567890", externalId: "30" },
      { id: "good", site: "qingxiang", name: "轻享 A", token: "qingxiang-good-access-1234567890", externalId: "31" }
    ],
    tabs: [], fetch: request => {
      if (request.authorization.includes("bad")) return Response.json({ code: 401 }, { status: 401 });
      return Response.json({ code: 0, data: request.url.endsWith("/auth/me") ? { id: 31, username: "qing-a", balance: 12.5 }
        : { enabled: true, checked_in_today: true, today_reward: 0.25, balance: 12.75 } });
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
