import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { RETRY_DELAY, XINGCHI_SITE, dailyTaskDue } from "../core.js";
import { XINGCHI_INTERRUPTED, repairXingchiRecovery, xingchiDisplay } from "../xingchi-status.js";

const previous = Date.parse("2025-12-31T15:59:59Z");
const midnight = previous + 1000;
const morning = Date.parse("2026-01-01T01:00:00Z");
const saved = {
  xingchiLastSuccessDay: "2025-12-31", xingchiLastSuccessAt: previous,
  xingchiLastResult: { status: "rewarded", message: "星驰 API 今天已签到", at: previous },
  xingchiBalance: { amount: 12, at: previous }
};
const legacy = { status: "needs_attention", message: "上次登录未完成，请手动重试；尚未确认领取积分", at: morning };

test("Xingchi success, reward and indicator roll over together at Beijing midnight", () => {
  const before = xingchiDisplay(saved, previous);
  assert.match(before.rewardText, /今日奖励：\+12/);
  assert.equal(before.color, "#16836a");
  const after = xingchiDisplay(saved, midnight);
  assert.match(after.message, /今日签到尚未确认/);
  assert.match(after.rewardText, /上次确认奖励：\+12/);
  assert.equal(after.rewardAt, previous);
  assert.notEqual(after.color, before.color);
  const interrupted = xingchiDisplay({ ...saved, xingchiLastResult: legacy }, morning);
  assert.equal(interrupted.message, XINGCHI_INTERRUPTED.message);
  assert.equal(interrupted.rewardText, after.rewardText);
  assert.equal(xingchiDisplay({ ...saved, run: { task: "xingchi" } }, morning).color, "#3566df");
});

test("a confirmed day without a reported amount does not borrow the previous reward", () => {
  const state = { ...saved, xingchiLastSuccessDay: "2026-01-01", xingchiLastSuccessAt: morning };
  const display = xingchiDisplay(state, morning);
  assert.match(display.message, /今日已签到/);
  assert.equal(display.rewardText, "星驰 API 今日奖励：金额未返回");
  assert.equal(display.rewardAt, morning);
  assert.match(xingchiDisplay({ ...state, xingchiBalance: { amount: 0, at: morning } }, morning).rewardText, /\+0 额度/);
});

test("legacy recovery unblocks only the matching interrupted Xingchi record", () => {
  const state = { ...saved, xingchiLastResult: legacy, xingchiBlockedDay: "2026-01-01" };
  assert.equal(repairXingchiRecovery(state), true);
  assert.equal(state.xingchiLastResult.at, morning);
  assert.equal(state.xingchiBlockedDay, null);
  assert.equal(state.xingchiLastSuccessDay, saved.xingchiLastSuccessDay);
  assert.equal(repairXingchiRecovery(state), false);
  for (const status of ["needs_login", "needs_attention", "cancelled"]) {
    const blocked = { xingchiLastResult: { status, message: "请检查任务页面", at: morning }, xingchiBlockedDay: "2026-01-01" };
    assert.equal(repairXingchiRecovery(blocked), false);
    assert.equal(blocked.xingchiBlockedDay, "2026-01-01");
  }
});

let workerIndex = 0;
async function restoredWorker(context, startedAt) {
  context.mock.method(Date, "now", () => morning);
  const listeners = {};
  const event = key => ({ addListener(listener) { listeners[key] = listener; } });
  const stored = {
    settings: { enabled: false, apikeyEnabled: false, chatflowsEnabled: false, xingchiEnabled: true, freeggEnabled: false, omniaiEnabled: false, qingxiangEnabled: false, apifuliEnabled: false, openmindsEnabled: false, notify: false, autoClose: false },
    state: { ...saved, run: { id: "old-run", task: "xingchi", startedAt, tabId: 2 } }, logs: []
  };
  const opened = [];
  const alarms = new Map();
  const popup = { id: "test", url: "chrome-extension://test/popup.html" };
  globalThis.chrome = {
    runtime: { id: popup.id, getURL: file => `chrome-extension://test/${file}`, onMessage: event("message"), onStartup: event("startup"), onInstalled: event("installed") },
    storage: { local: { get: async () => structuredClone(stored), set: async values => Object.assign(stored, structuredClone(values)) } },
    tabs: { get: async () => { throw new Error("Tab closed"); }, create: async ({ url }) => { opened.push(url); return { id: 5 }; }, onRemoved: event("removed") },
    alarms: { get: async key => alarms.get(key), create: async (key, value) => alarms.set(key, value), clear: async key => alarms.delete(key), onAlarm: event("alarm") },
    action: { setBadgeText: async () => {}, setBadgeBackgroundColor: async () => {} },
    notifications: { onClicked: event("click") }, declarativeNetRequest: { updateSessionRules: async () => {} }
  };
  context.after(() => { delete globalThis.chrome; });
  await import(`../background.js?restore=${++workerIndex}`);
  listeners.startup();
  const send = (message, sender = popup) => new Promise(resolve => listeners.message(message, sender, resolve));
  return { snapshot: () => send({ type: "SNAPSHOT" }), opened, send, listeners };
}

test("yesterday's lost task does not block today's run or overwrite its confirmation", async context => {
  const worker = await restoredWorker(context, previous);
  const { state } = await worker.snapshot();
  assert.equal(state.xingchiLastResult.status, "interrupted");
  assert.equal(state.xingchiLastSuccessDay, saved.xingchiLastSuccessDay);
  assert.deepEqual(worker.opened, [`${XINGCHI_SITE}/dashboard`]);
  assert.equal(state.run.task, "xingchi");
  worker.listeners.alarm({ name: "timeout" });
  assert.equal((await worker.snapshot()).state.run.id, state.run.id);
  const sender = { tab: { id: state.run.tabId }, frameId: 0, url: `${XINGCHI_SITE}/dashboard` };
  await worker.send({ type: "XINGCHI_RESULT", runId: state.run.id, result: { status: "already_checked_in" } }, sender);
  const finished = (await worker.snapshot()).state;
  assert.equal(finished.xingchiLastSuccessDay, "2026-01-01");
  assert.deepEqual(finished.xingchiBalance, { amount: null, at: morning });
  assert.equal(worker.opened.length, 1);
});

test("a same-day interruption backs off and respects the usual retry cap and settings", async context => {
  const worker = await restoredWorker(context, morning - 1000);
  const { settings, state } = await worker.snapshot();
  assert.equal(state.xingchiRetryAt, morning + RETRY_DELAY);
  assert.deepEqual(worker.opened, []);
  assert.equal(dailyTaskDue(settings, state, "xingchi", morning), false);
  assert.equal(dailyTaskDue(settings, state, "xingchi", state.xingchiRetryAt), true);
  assert.equal(dailyTaskDue({ ...settings, xingchiEnabled: false }, state, "xingchi", state.xingchiRetryAt), false);
  assert.equal(dailyTaskDue(settings, { ...state, xingchiAttemptDay: "2026-01-01", xingchiAutomaticAttempts: 3 }, "xingchi", state.xingchiRetryAt), false);
});

const bridge = await readFile(new URL("../xingchi-bridge.js", import.meta.url), "utf8");
async function runBridge(initial, submission) {
  const methods = [];
  let finish;
  const completed = new Promise(resolve => { finish = resolve; });
  async function sendMessage(message) {
    if (message.type === "XINGCHI_TASK_CONTEXT") return { runId: "test" };
    if (message.type === "XINGCHI_RESULT") { finish(message.result); return; }
    if (message.path === "/auth/me") return { ok: true, body: { id: 18, balance: 12.5 } };
    methods.push(message.method);
    return message.method === "GET" ? { ok: true, body: { enabled: true, ...initial } } : submission;
  }
  runInNewContext(bridge, { chrome: { runtime: { onMessage: { addListener() {} }, sendMessage } }, location: new URL(XINGCHI_SITE), localStorage: { getItem: () => "test-session-token-1234567890" } });
  return { result: await completed, methods };
}

test("retry checks before submitting and never invents an amount", async () => {
  const claimed = await runBridge({ claimed_today: true, enabled: false, amount: null });
  assert.deepEqual(claimed.methods, ["GET"]);
  assert.equal(claimed.result.status, "already_checked_in");
  assert.equal(claimed.result.amount, null);
  const raced = await runBridge({ claimed_today: false, amount: 12 }, { ok: false, httpStatus: 409, body: { code: "CHECKIN_ALREADY_CLAIMED" } });
  assert.deepEqual(raced.methods, ["GET", "POST"]);
  assert.equal(raced.result.status, "already_checked_in");
  assert.equal(raced.result.amount ?? null, null);
  const fresh = await runBridge({ claimed_today: false, amount: 12 }, { ok: true, body: { status: { claimed_today: true }, amount: null } });
  assert.equal(fresh.result.status, "rewarded");
  assert.equal(fresh.result.amount, null);
});
