import assert from "node:assert/strict";
import test from "node:test";
import { clock, FREEGG_SITE, RUN_TIMEOUT, RETRY_DELAY, MAX_AUTO_ATTEMPTS } from "../core.js";
import { createFreeggWorker } from "./helpers/freegg-worker.js";
import { createFreeggBridge } from "./helpers/freegg-bridge.js";

const result = (runId = "freegg-run", status = "page_refreshed") => ({ type: "FREEGG_TASK_RESULT", runId, result: { status } });
const completedOthers = () => {
  const day = clock(Date.now(), "Asia/Shanghai").day;
  return { lastLoginDay: day, apikeyLastSuccessDay: day, chatflowsLastSuccessDay: day, xingchiLastSuccessDay: day };
};

test("FreeGG context and results enforce task, tab, top frame, origin, deadline and run ID", async context => {
  const worker = await createFreeggWorker(context);
  assert.deepEqual(await worker.send({ type: "FREEGG_TASK_CONTEXT" }), { runId: "freegg-run", deadline: worker.stored.state.run.startedAt + RUN_TIMEOUT });
  for (const sender of [{ ...worker.sender, frameId: 1 }, { ...worker.sender, tab: { id: 99 } },
    { ...worker.sender, url: "https://evil.example/dashboard/overview" }, { ...worker.sender, url: "https://freegg.app.evil.example/" }]) {
    assert.deepEqual(await worker.send({ type: "FREEGG_TASK_CONTEXT" }, sender), {});
    assert.deepEqual(await worker.send(result(), sender), {});
  }
  assert.deepEqual(await worker.send(result("old-run")), {});
  await worker.send({ type: "XINGCHI_API_REQUEST", runId: "freegg-run", path: "/user/checkin", method: "POST", token: "never-send-this-secret-token" });
  assert.equal(worker.requests.length, 0);
  worker.stored.state.run.task = "xingchi";
  assert.deepEqual(await worker.send(result()), {});
  worker.stored.state.run.task = "freegg";
  worker.expire();
  assert.deepEqual(await worker.send({ type: "FREEGG_TASK_CONTEXT" }), {});
  assert.deepEqual(await worker.send(result()), {});
  assert.equal(worker.stored.state.freeggLastSuccessDay, undefined);
});

test("FreeGG worker rejects a successful result from login, loading, closed or navigating tabs", async context => {
  const worker = await createFreeggWorker(context);
  const original = { ...worker.tabs.get(5) };
  assert.deepEqual(await worker.send(result(), { ...worker.sender, url: `${FREEGG_SITE}/sign-in` }), {});
  for (const changes of [{ url: `${FREEGG_SITE}/sign-in` }, { status: "loading" }, { pendingUrl: `${FREEGG_SITE}/sign-in` }, { url: "https://other.test/" }]) {
    worker.tabs.set(5, { ...original, ...changes });
    assert.deepEqual(await worker.send(result()), {});
  }
  worker.tabs.delete(5);
  assert.deepEqual(await worker.send(result()), {});
  assert.equal(worker.stored.state.freeggLastSuccessDay, undefined);
});

test("FreeGG successful bridge and worker record only page refresh and close the task tab when configured", async context => {
  const worker = await createFreeggWorker(context, { settings: { autoClose: true } });
  const bridge = await createFreeggBridge({ transport: worker.send });
  await bridge.advance(2000);
  const { state } = await worker.snapshot();
  assert.equal(state.run, null);
  assert.equal(state.freeggLastResult.status, "page_refreshed");
  assert.equal(state.freeggLastResult.message, "FreeGG 页面已刷新（按站点规则签到）");
  assert.deepEqual(Object.keys(state.freeggLastResult).sort(), ["at", "message", "status"]);
  assert.equal(state.freeggLastSuccessDay, clock(Date.now(), "Asia/Shanghai").day);
  assert.equal(state.xingchiLastResult, undefined);
  assert.equal(state.freeggBalance, undefined);
  assert.deepEqual(worker.removed, [5]);
  assert.equal(worker.requests.length, 0);
  assert.equal(worker.badges.at(-1), "✓");
});

test("FreeGG login waits outside the worker queue, allows cancellation and cannot revive afterwards", async context => {
  const worker = await createFreeggWorker(context);
  const bridge = await createFreeggBridge({ page: "login", transport: worker.send });
  assert.equal((await worker.snapshot()).state.run.task, "freegg");
  assert.deepEqual(await worker.send({ type: "CANCEL" }, worker.popup), { ok: true });
  bridge.state.page = "overview";
  await bridge.advance(3000);
  assert.equal(worker.stored.state.freeggLastResult.status, "cancelled");
  assert.equal(worker.stored.state.freeggLastSuccessDay, undefined);
  assert.equal(bridge.state.results.length, 0);
});

test("FreeGG unconfirmed results discard credentials and schedule a retry without success", async context => {
  const worker = await createFreeggWorker(context);
  await worker.send({ ...result(), result: { status: "rewarded", message: "secret-token", token: "secret-token", userId: 123, balance: 100 } });
  assert.equal(worker.stored.state.freeggLastResult.status, "error");
  assert.ok(worker.stored.state.freeggRetryAt > Date.now());
  assert.equal(worker.stored.state.freeggLastSuccessDay, undefined);
  assert.doesNotMatch(JSON.stringify(worker.stored), /secret-token|"balance"|"userId"/);
  assert.equal(worker.requests.length, 0);
});

test("FreeGG manual tasks open the exact overview, stay independent of automatic cap and deduplicate today", async context => {
  const worker = await createFreeggWorker(context, { state: { ...completedOthers(), freeggAutomaticAttempts: 3, freeggAttemptDay: clock(Date.now(), "Asia/Shanghai").day } });
  assert.deepEqual(await worker.send({ type: "RUN_NOW" }, worker.popup), { started: true });
  assert.equal(worker.created[0].url, `${FREEGG_SITE}/dashboard/overview`);
  assert.equal(worker.created[0].active, true);
  assert.equal(worker.stored.state.run.task, "freegg");
  assert.equal(worker.stored.state.freeggAutomaticAttempts, 3);
  const run = worker.stored.state.run;
  worker.tabs.get(run.tabId).status = "complete";
  await worker.send(result(run.id), { ...worker.sender, tab: { id: run.tabId } });
  assert.equal((await worker.send({ type: "RUN_NOW" }, worker.popup)).started, false);
  assert.equal(worker.created.length, 1);
});

test("FreeGG automatic catch-up counts attempts and honors the retry cap", async context => {
  const worker = await createFreeggWorker(context, { settings: { freeggEnabled: true, freeggTime: "00:00" }, state: {} });
  worker.listeners.alarm({ name: "heartbeat" });
  await worker.snapshot();
  assert.equal(worker.stored.state.run.task, "freegg");
  assert.equal(worker.stored.state.freeggAutomaticAttempts, 1);
  assert.equal(worker.created[0].active, false);
  worker.stored.state.run = null;
  worker.stored.state.freeggAutomaticAttempts = 3;
  worker.listeners.alarm({ name: "heartbeat" });
  await worker.snapshot();
  assert.equal(worker.created.length, 1);
});

test("FreeGG contributes daily and retry alarms and all disabled settings remove them", async context => {
  const worker = await createFreeggWorker(context, { state: { freeggRetryAt: Date.now() + 60000 } });
  await worker.send({ type: "SAVE_SETTINGS", settings: { ...worker.stored.settings, freeggEnabled: true } }, worker.popup);
  assert.ok(worker.alarms.has("daily"));
  assert.ok(worker.alarms.has("retry"));
  assert.ok(Number.isFinite((await worker.snapshot()).nextAt));
  await worker.send({ type: "SAVE_SETTINGS", settings: { ...worker.stored.settings, freeggEnabled: false } }, worker.popup);
  assert.equal(worker.alarms.has("daily"), false);
  assert.equal(worker.alarms.has("retry"), false);
  assert.equal((await worker.snapshot()).nextAt, null);
});

test("FreeGG attention and timeout use FreeGG text without rewards or blocking the initial wait", async context => {
  const worker = await createFreeggWorker(context, { settings: { notify: true } });
  worker.listeners.alarm({ name: "attention" });
  await worker.snapshot();
  assert.equal(worker.stored.state.run.task, "freegg");
  assert.match(worker.notifications[0].message, /FreeGG/);
  worker.expire();
  worker.listeners.alarm({ name: "timeout" });
  await worker.snapshot();
  assert.equal(worker.stored.state.freeggLastResult.status, "needs_attention");
  assert.equal(worker.stored.state.freeggLastSuccessDay, undefined);
  assert.doesNotMatch(worker.stored.state.freeggLastResult.message, /Agent Router|积分|奖励|星驰/);
});

test("FreeGG closing its tab pauses the task and ignores delayed success", async context => {
  const worker = await createFreeggWorker(context);
  worker.listeners.removed(5, { isWindowClosing: false });
  await worker.snapshot();
  assert.equal(worker.stored.state.freeggLastResult.status, "needs_attention");
  assert.match(worker.stored.state.freeggLastResult.message, /FreeGG/);
  assert.deepEqual(await worker.send(result()), {});
});

test("FreeGG restarts preserve an active tab and missing tabs recover as a FreeGG interruption", async context => {
  const worker = await createFreeggWorker(context);
  const deadline = worker.stored.state.run.startedAt + RUN_TIMEOUT;
  worker.listeners.startup();
  await worker.snapshot();
  assert.equal(worker.stored.state.run.id, "freegg-run");
  assert.equal(worker.alarms.get("timeout").when, deadline);
  worker.tabs.delete(5);
  worker.listeners.startup();
  await worker.snapshot();
  assert.equal(worker.stored.state.freeggLastResult.status, "interrupted");
  assert.ok(worker.stored.state.freeggRetryAt > Date.now());
  assert.equal(worker.stored.state.xingchiLastResult, undefined);
});

test("FreeGG tab-open failures never mark a refresh and remain retryable", async context => {
  const worker = await createFreeggWorker(context, { state: completedOthers(), createFails: true });
  assert.equal((await worker.send({ type: "RUN_NOW" }, worker.popup)).started, false);
  assert.equal(worker.stored.state.freeggLastResult.status, "error");
  assert.equal(worker.stored.state.freeggLastSuccessDay, undefined);
});

test("FreeGG 503 immediately becomes retryable error and real worker alarms enforce 30 minutes and three automatic attempts", async context => {
  let now = Date.parse("2026-11-30T01:00:00Z");
  context.mock.method(Date, "now", () => now);
  const worker = await createFreeggWorker(context, { settings: { freeggEnabled: true, freeggTime: "00:00" }, state: {} });
  const alarm = async name => { worker.listeners.alarm({ name }); await worker.snapshot(); };
  await alarm("heartbeat");
  for (let attempt = 1; attempt <= MAX_AUTO_ATTEMPTS; attempt++) {
    const run = worker.stored.state.run;
    assert.equal(run.task, "freegg");
    assert.equal(worker.created.length, attempt);
    assert.equal(worker.stored.state.freeggAutomaticAttempts, attempt);
    worker.tabs.get(run.tabId).status = "complete";
    const bridge = await createFreeggBridge({
      page: "error", httpStatus: 503,
      transport: message => worker.send(message, { ...worker.sender, tab: { id: run.tabId } })
    });
    assert.deepEqual(bridge.state.results, [{ status: "error" }]);
    assert.equal(bridge.state.timers.length, 0);
    const state = (await worker.snapshot()).state;
    assert.equal(state.run, null);
    assert.equal(state.freeggLastResult.status, "error");
    assert.equal(state.freeggLastResult.at, now);
    assert.equal(state.freeggLastSuccessDay, undefined);
    assert.notEqual(state.freeggBlockedDay, clock(now, "Asia/Shanghai").day);
    assert.equal(state.freeggRetryAt, now + 30 * 60 * 1000);
    assert.equal(worker.alarms.get("retry").when, now + RETRY_DELAY);
    assert.equal(worker.alarms.has("timeout"), false);
    assert.equal(worker.alarms.has("attention"), false);
    now += RETRY_DELAY - 1;
    await alarm("heartbeat");
    assert.equal(worker.stored.state.run, null);
    now += 1;
    await alarm("retry");
    if (attempt < MAX_AUTO_ATTEMPTS) assert.notEqual(worker.stored.state.run.id, run.id);
  }
  assert.equal(worker.stored.state.run, null);
  assert.equal(worker.created.length, 3);
  assert.equal(worker.stored.state.freeggAutomaticAttempts, 3);
  now += RETRY_DELAY;
  await alarm("heartbeat");
  assert.equal(worker.created.length, 3);
  assert.equal(worker.requests.length, 0);
});

test("FreeGG 401, 403, login and challenges keep the real worker waiting and cancelable without server-error retries", async context => {
  const worker = await createFreeggWorker(context);
  for (const options of [{ httpStatus: 401 }, { httpStatus: 403 }, { httpStatus: 503, page: "login" }, { httpStatus: 503, page: "challenge" }]) {
    const bridge = await createFreeggBridge({ ...options, transport: worker.send });
    await bridge.advance(3000);
    assert.equal((await worker.snapshot()).state.run.id, "freegg-run");
    assert.equal(worker.stored.state.freeggLastResult, undefined);
    assert.equal(worker.stored.state.freeggRetryAt, undefined);
    assert.equal(worker.alarms.has("retry"), false);
    assert.deepEqual(bridge.state.results, []);
  }
  await worker.send({ type: "CANCEL" }, worker.popup);
  assert.equal(worker.stored.state.freeggLastResult.status, "cancelled");
  assert.equal(worker.stored.state.freeggRetryAt, null);
});

test("FreeGG error results cannot bypass sender, run ID or deadline validation", async context => {
  const worker = await createFreeggWorker(context);
  const error = result("freegg-run", "error");
  for (const sender of [{ ...worker.sender, frameId: 1 }, { ...worker.sender, tab: { id: 9 } }, { ...worker.sender, url: "https://other.test/" }]) {
    assert.deepEqual(await worker.send(error, sender), {});
  }
  assert.deepEqual(await worker.send(result("old-run", "error")), {});
  worker.expire();
  assert.deepEqual(await worker.send(error), {});
  assert.equal(worker.stored.state.freeggLastResult, undefined);
  assert.equal(worker.stored.state.freeggRetryAt, undefined);
});
