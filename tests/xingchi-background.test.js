import assert from "node:assert/strict";
import test from "node:test";
import { RUN_TIMEOUT, XINGCHI_SITE, XINGCHI_API } from "../core.js";
import { createBridge, OLD_TOKEN, NEW_TOKEN, expiredResponse, statusResponse, rewardResponse } from "./helpers/xingchi-bridge.js";

let workerIndex = 0;
async function createWorker(context, response = () => statusResponse()) {
  const listeners = {};
  const event = key => ({ addListener(listener) { listeners[key] = listener; } });
  const popup = { id: "test", url: "chrome-extension://test/popup.html" };
  const sender = { tab: { id: 5 }, frameId: 0, url: `${XINGCHI_SITE}/dashboard` };
  const stored = {
    settings: { enabled: false, apikeyEnabled: false, chatflowsEnabled: false, xingchiEnabled: false, notify: false, autoClose: false },
    state: { run: { id: "test-run", task: "xingchi", stage: "xingchi", tabId: 5, startedAt: Date.now(), timeoutSet: true } }, logs: []
  };
  const alarms = new Map();
  const requests = [];
  const previousChrome = globalThis.chrome;
  const previousFetch = globalThis.fetch;
  globalThis.chrome = {
    runtime: { id: "test", getURL: file => `chrome-extension://test/${file}`, onMessage: event("message"), onStartup: event("startup"), onInstalled: event("installed") },
    storage: { local: { get: async () => structuredClone(stored), set: async values => Object.assign(stored, structuredClone(values)) } },
    tabs: { get: async () => ({ id: 5 }), update: async () => ({ windowId: 1 }), remove: async () => {}, onRemoved: event("removed") },
    windows: { update: async () => {} },
    alarms: { get: async key => alarms.get(key), create: async (key, value) => alarms.set(key, value), clear: async key => alarms.delete(key), onAlarm: event("alarm") },
    action: { setBadgeText: async () => {}, setBadgeBackgroundColor: async () => {} },
    notifications: { onClicked: event("click"), create: async () => {} },
    declarativeNetRequest: { updateSessionRules: async () => {} }
  };
  globalThis.fetch = async (url, options) => {
    requests.push({ url, method: options.method, token: options.headers.Authorization.slice(7) });
    const result = url.endsWith("/auth/me")
      ? { httpStatus: 200, body: { code: 0, data: { id: 18, balance: 12.5 } } } : await response(requests.at(-1));
    return Response.json(result.body, { status: result.httpStatus ?? 200 });
  };
  context.after(() => {
    globalThis.fetch = previousFetch;
    if (previousChrome === undefined) delete globalThis.chrome;
    else globalThis.chrome = previousChrome;
  });
  await import(`../background.js?xingchi-auth=${++workerIndex}`);
  const send = (message, from = sender) => new Promise(resolve => listeners.message(message, from, resolve));
  return { send, popup, sender, stored, requests, listeners, snapshot: () => send({ type: "SNAPSHOT" }, popup) };
}

test("Xingchi task context exposes the original timeout only to its task tab", async context => {
  const worker = await createWorker(context);
  const current = await worker.send({ type: "XINGCHI_TASK_CONTEXT" });
  assert.equal(current.runId, "test-run");
  assert.equal(current.deadline, worker.stored.state.run.startedAt + RUN_TIMEOUT);
  assert.deepEqual(await worker.send({ type: "XINGCHI_TASK_CONTEXT" }, { ...worker.sender, tab: { id: 99 } }), {});
  assert.deepEqual(await worker.send({ type: "XINGCHI_TASK_CONTEXT" }, { ...worker.sender, frameId: 1 }), {});
  assert.deepEqual(await worker.send({ type: "XINGCHI_TASK_CONTEXT" }, { ...worker.sender, url: "https://example.com/" }), {});
});

test("Xingchi bridge restoration completes through the real worker without a daily login block", async context => {
  const worker = await createWorker(context, request => request.token === OLD_TOKEN
    ? expiredResponse : request.method === "GET" ? statusResponse() : rewardResponse);
  const bridge = await createBridge({ transport: worker.send });
  assert.equal((await worker.snapshot()).state.run.id, "test-run");
  assert.equal(worker.stored.state.xingchiBlockedDay, undefined);
  bridge.state.token = NEW_TOKEN;
  await bridge.advance(3000);
  const { state, logs } = await worker.snapshot();
  assert.equal(state.run, null);
  assert.equal(state.xingchiLastResult.status, "rewarded");
  assert.equal(state.xingchiBlockedDay, null);
  assert.equal(state.xingchiBalance.amount, 300);
  assert.deepEqual(worker.requests.map(request => request.method), ["GET", "GET", "POST", "GET"]);
  assert.equal(state.xingchiAccountBalance.value, 12.5);
  assert.equal(worker.requests[1].url, `${XINGCHI_API}/api/v1/user/checkin?timezone=Asia%2FShanghai`);
  assert.doesNotMatch(JSON.stringify({ state, logs }), /demo-auth-token/);
});

test("Xingchi login waiting does not block popup cancellation or revive a cancelled task", async context => {
  const worker = await createWorker(context, () => expiredResponse);
  const bridge = await createBridge({ transport: worker.send });
  assert.equal((await worker.snapshot()).state.run.task, "xingchi");
  assert.deepEqual(await worker.send({ type: "CANCEL" }, worker.popup), { ok: true });
  bridge.state.token = NEW_TOKEN;
  await bridge.advance(3000);
  assert.equal(worker.stored.state.run, null);
  assert.equal(worker.stored.state.xingchiLastResult.status, "cancelled");
  assert.equal(worker.requests.length, 1);
  assert.equal(bridge.state.results.length, 0);
});

test("Xingchi login waiting stops after the task tab closes", async context => {
  const worker = await createWorker(context, () => expiredResponse);
  const bridge = await createBridge({ transport: worker.send });
  worker.listeners.removed(5, { isWindowClosing: false });
  assert.equal((await worker.snapshot()).state.run, null);
  bridge.state.token = NEW_TOKEN;
  await bridge.advance(3000);
  assert.equal(worker.requests.length, 1);
  assert.equal(bridge.state.results.length, 0);
});

test("Xingchi keeps request validation and rejects stale results", async context => {
  const worker = await createWorker(context);
  const valid = { type: "XINGCHI_API_REQUEST", runId: "test-run", path: "/user/checkin", method: "GET", token: NEW_TOKEN };
  const invalid = [
    [valid, { ...worker.sender, tab: { id: 8 } }],
    [valid, { ...worker.sender, frameId: 1 }],
    [valid, { ...worker.sender, url: "https://evil.example/" }],
    [{ ...valid, runId: "old-run" }, worker.sender],
    [{ ...valid, method: "DELETE" }, worker.sender],
    [{ ...valid, path: "/auth/refresh" }, worker.sender],
    [{ ...valid, path: "/auth/me", method: "POST" }, worker.sender],
    [{ ...valid, token: "short" }, worker.sender],
    [{ ...valid, token: "a".repeat(8193) }, worker.sender],
    [{ ...valid, token: 123 }, worker.sender],
    [{ type: "XINGCHI_RESULT", runId: "old-run", result: { status: "rewarded", amount: 300 } }, worker.sender]
  ];
  for (const [message, sender] of invalid) await worker.send(message, sender);
  assert.equal(worker.requests.length, 0);
  assert.equal(worker.stored.state.run.id, "test-run");
  assert.equal(worker.stored.state.xingchiLastResult, undefined);
  const response = await worker.send(valid);
  assert.equal(response.httpStatus, 200);
  assert.equal(worker.requests.length, 1);
});
