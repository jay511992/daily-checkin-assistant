import assert from "node:assert/strict";
import test from "node:test";
import { clock, OMNIAI_SITE, RETRY_DELAY, RUN_TIMEOUT } from "../core.js";
import { createOmniaiBridge } from "./helpers/omniai-bridge.js";
import { createOmniaiWorker } from "./helpers/omniai-worker.js";

const completedOthers = () => {
  const day = clock(Date.now(), "Asia/Shanghai").day;
  return {
    lastLoginDay: day, apikeyLastSuccessDay: day, chatflowsLastSuccessDay: day,
    xingchiLastSuccessDay: day, freeggLastSuccessDay: day
  };
};

async function start(worker) {
  const result = await worker.send({ type: "RUN_NOW" }, worker.popup);
  assert.equal(result.started, true);
  assert.equal(worker.stored.state.run.task, "omniai");
  return worker.stored.state.run;
}

test("OmniAI runs after the first five sites, opens the first-party check-in and records today's existing claim", async context => {
  const worker = await createOmniaiWorker(context, { state: completedOthers(), settings: { autoClose: true } });
  const run = await start(worker);
  assert.equal(worker.created[0].url, `${OMNIAI_SITE}/checkin/`);
  assert.equal(worker.created[0].active, true);
  assert.equal(worker.stored.state.sequence.total, 1);
  assert.equal(worker.stored.state.sequence.currentStep, 1);
  assert.equal(worker.alarms.get("timeout").when, run.startedAt + RUN_TIMEOUT);

  const bridge = await createOmniaiBridge({
    status: { enabled: true, can_checkin: false, checked_in: true, amount: 27, balance: 527 },
    transport: message => worker.send(message, worker.senderFor(run))
  });
  assert.deepEqual(bridge.state.requests.map(({ path, method }) => [path, method]), [["/api/checkin/status", "GET"]]);
  const { state, logs } = await worker.snapshot();
  assert.equal(state.run, null);
  assert.equal(state.sequence, null);
  assert.equal(state.omniaiLastResult.status, "already_checked_in");
  assert.equal(state.omniaiLastResult.amount, 27);
  assert.equal(state.omniaiLastSuccessDay, clock(Date.now(), "Asia/Shanghai").day);
  assert.deepEqual(worker.removed, [run.tabId]);
  assert.equal(worker.requests.length, 0);
  assert.doesNotMatch(JSON.stringify({ state, logs }), /page-token|auth_token/);
  assert.equal((await worker.send({ type: "RUN_NOW" }, worker.popup)).started, false);
  assert.equal(worker.created.length, 1);
});

test("OmniAI task context and results require the current check-in tab, top frame, run ID and deadline", async context => {
  const worker = await createOmniaiWorker(context, { state: completedOthers() });
  const run = await start(worker);
  const sender = worker.senderFor(run);
  const contextMessage = { type: "OMNIAI_TASK_CONTEXT" };
  const resultMessage = {
    type: "OMNIAI_TASK_RESULT", runId: run.id,
    result: { status: "already_checked_in", amount: 27 }
  };
  assert.deepEqual(await worker.send(contextMessage, sender), { runId: run.id, deadline: run.startedAt + RUN_TIMEOUT });
  for (const invalid of [
    { ...sender, tab: { id: run.tabId + 1 } },
    { ...sender, frameId: 1 },
    { ...sender, url: "https://evil.example/checkin/" },
    { ...sender, url: `${OMNIAI_SITE}/login` }
  ]) {
    assert.deepEqual(await worker.send(contextMessage, invalid), {});
    assert.deepEqual(await worker.send(resultMessage, invalid), {});
  }
  assert.deepEqual(await worker.send({ ...resultMessage, runId: "stale-run" }, sender), {});

  worker.tabs.get(run.tabId).url = `${OMNIAI_SITE}/login`;
  assert.deepEqual(await worker.send(resultMessage, sender), {});
  worker.tabs.get(run.tabId).url = `${OMNIAI_SITE}/checkin/`;
  worker.expire();
  assert.deepEqual(await worker.send(contextMessage, sender), {});
  assert.deepEqual(await worker.send(resultMessage, sender), {});
  assert.equal(worker.stored.state.omniaiLastSuccessDay, undefined);
  assert.equal(worker.stored.state.run.task, "omniai");
});

test("OmniAI accepts one page-local reward result and stores only its bounded amount and balance", async context => {
  const worker = await createOmniaiWorker(context, { state: completedOthers() });
  const run = await start(worker);
  const bridge = await createOmniaiBridge({
    transport: message => worker.send(message, worker.senderFor(run)),
    claim: { amount: 12.5, token: "page-token", userId: 7 },
    status: { enabled: true, can_checkin: true, checked_in: false, balance: 1012.5 }
  });
  assert.deepEqual(bridge.state.requests.map(({ path, method }) => [path, method]), [
    ["/api/checkin/status", "GET"], ["/api/checkin", "POST"], ["/api/checkin/status", "GET"]
  ]);
  const { state, logs } = await worker.snapshot();
  assert.equal(state.omniaiLastResult.status, "rewarded");
  assert.equal(state.omniaiLastResult.amount, 12.5);
  assert.equal(state.omniaiLastResult.balance, 1012.5);
  assert.deepEqual(Object.keys(state.omniaiLastResult).sort(), ["amount", "at", "balance", "message", "status"]);
  assert.doesNotMatch(JSON.stringify({ state, logs }), /page-token|"userId"|auth_token/);
  assert.equal(worker.requests.length, 0);
});

test("OmniAI login and unavailable outcomes never record a claim or schedule a service retry", async context => {
  for (const [token, status, expected] of [
    [null, { enabled: true, can_checkin: true, checked_in: false }, "needs_login"],
    ["page-token", { enabled: false, can_checkin: false, checked_in: false }, "unavailable"]
  ]) {
    const worker = await createOmniaiWorker(context, { state: completedOthers() });
    const run = await start(worker);
    const bridge = await createOmniaiBridge({ token, status, transport: message => worker.send(message, worker.senderFor(run)) });
    const { state } = await worker.snapshot();
    assert.equal(state.omniaiLastResult.status, expected);
    assert.equal(state.omniaiLastSuccessDay, undefined);
    assert.equal(state.omniaiRetryAt, null);
    assert.equal(state.omniaiBlockedDay, clock(Date.now(), "Asia/Shanghai").day);
    assert.equal(bridge.state.requests.some(request => request.method === "POST"), false);
  }
});

test("OmniAI automatic errors retry after 30 minutes and stop after three attempts", async context => {
  let now = Date.parse("2026-12-01T02:00:00Z");
  context.mock.method(Date, "now", () => now);
  const worker = await createOmniaiWorker(context, { settings: { omniaiTime: "00:00" } });
  const alarm = async name => { worker.listeners.alarm({ name }); await worker.flush(); };
  await alarm("heartbeat");

  for (let attempt = 1; attempt <= 3; attempt++) {
    const run = worker.stored.state.run;
    assert.equal(run.task, "omniai");
    assert.equal(worker.stored.state.omniaiAutomaticAttempts, attempt);
    await worker.send({ type: "OMNIAI_TASK_RESULT", runId: run.id, result: { status: "error", amount: "bad" } }, worker.senderFor(run));
    assert.equal(worker.stored.state.run, null);
    assert.equal(worker.stored.state.omniaiLastResult.status, "error");
    assert.equal(worker.stored.state.omniaiLastSuccessDay, undefined);
    assert.equal(worker.alarms.get("retry").when, now + RETRY_DELAY);
    now += RETRY_DELAY;
    await alarm("retry");
    if (attempt < 3) assert.equal(worker.stored.state.run.task, "omniai");
  }
  assert.equal(worker.stored.state.run, null);
  assert.equal(worker.created.length, 3);
  assert.equal(worker.stored.state.omniaiAutomaticAttempts, 3);
  now += RETRY_DELAY;
  await alarm("heartbeat");
  assert.equal(worker.created.length, 3);
});

test("OmniAI worker recovery restores the current task and interrupted tabs stay retryable", async context => {
  const worker = await createOmniaiWorker(context, { state: completedOthers() });
  const run = await start(worker);
  worker.listeners.startup();
  await worker.flush();
  assert.equal(worker.stored.state.run.id, run.id);
  assert.equal(worker.alarms.get("timeout").when, run.startedAt + RUN_TIMEOUT);

  worker.tabs.delete(run.tabId);
  worker.listeners.startup();
  await worker.flush();
  assert.equal(worker.stored.state.run, null);
  assert.equal(worker.stored.state.omniaiLastResult.status, "interrupted");
  assert.ok(worker.stored.state.omniaiRetryAt > Date.now());
  assert.deepEqual(await worker.send({
    type: "OMNIAI_TASK_RESULT", runId: run.id, result: { status: "rewarded", amount: 27 }
  }, worker.senderFor(run)), {});
  assert.equal(worker.stored.state.omniaiLastSuccessDay, undefined);
});

test("closing the OmniAI task leaves no stale result channel and cancellation never records success", async context => {
  const worker = await createOmniaiWorker(context, { state: completedOthers() });
  const run = await start(worker);
  await worker.send({ type: "CANCEL" }, worker.popup);
  worker.listeners.removed(run.tabId, { isWindowClosing: false });
  await worker.flush();
  assert.equal(worker.stored.state.omniaiLastResult.status, "cancelled");
  assert.equal(worker.stored.state.omniaiLastSuccessDay, undefined);
  assert.deepEqual(await worker.send({
    type: "OMNIAI_TASK_RESULT", runId: run.id, result: { status: "rewarded", amount: 27 }
  }, worker.senderFor(run)), {});
});
