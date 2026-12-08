import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { setImmediate } from "node:timers/promises";
import test from "node:test";
import { DEFAULT_SETTINGS, OMNIAI_SITE, validateSettings } from "../core.js";

const popup = await readFile(new URL("../popup.html", import.meta.url), "utf8");
let instance = 0;

async function loadPopup(context, snapshot, startAt = Date.now()) {
  const elements = new Map([...popup.matchAll(/\bid="([^"]+)"/g)].map(([, id]) => [id, {
    style: {}, replaceChildren() {}, reportValidity() { return Boolean(this.value); },
    addEventListener(type, listener) { this[type] = listener; }
  }]));
  const previousDocument = globalThis.document;
  const previousChrome = globalThis.chrome;
  const requests = [];
  let onChanged;
  let now = startAt;
  let midnight;
  context.mock.method(Date, "now", () => now);
  const schedule = globalThis.setTimeout;
  context.mock.method(globalThis, "setTimeout", (callback, delay, ...args) => {
    const timer = schedule(callback, delay, ...args).unref();
    midnight = { callback, at: now + delay, timer };
    return timer;
  });
  globalThis.document = { getElementById: id => elements.get(id) };
  globalThis.chrome = {
    runtime: { async sendMessage(message) {
      requests.push(message);
      if (message.type === "SNAPSHOT") return structuredClone(snapshot);
      if (message.type === "SAVE_SETTINGS") snapshot.settings = validateSettings(message.settings);
      return { ok: true };
    } },
    storage: { onChanged: { addListener(listener) { onChanged = listener; } } }
  };
  context.after(() => {
    clearTimeout(midnight?.timer);
    globalThis.document = previousDocument;
    globalThis.chrome = previousChrome;
  });
  await import(`../popup.js?omniai-test=${++instance}`);
  await setImmediate();
  return {
    element: id => elements.get(id), requests,
    async renderState(state) {
      snapshot.state = state;
      onChanged({ state: {} }, "local");
      await setImmediate();
    },
    advanceToMidnight() { now = midnight.at; midnight.callback(); return now; }
  };
}

test("OmniAI links to check-in and has labeled time and switch controls", () => {
  const link = popup.match(/<a\b([^>]*)>OmniAI<\/a>/)?.[1];
  assert.ok(link?.includes(`href="${OMNIAI_SITE}/checkin/"`));
  assert.match(link, /target="_blank"/);
  assert.match(link, /rel="[^"]*\bnoopener\b/);
  assert.match(popup, /<label for="omniaiEnabled">OmniAI<\/label>/);
  assert.match(popup, /<input id="omniaiEnabled"[^>]*role="switch"/);
  assert.match(popup, /<input id="omniaiTime" type="time" required aria-label="OmniAI[^"]*北京时间/);
});

test("OmniAI settings load, validate, preserve unsaved edits and round-trip", async context => {
  const snapshot = { settings: validateSettings({ enabled: false, apikeyEnabled: false,
    chatflowsEnabled: false, xingchiEnabled: false, freeggEnabled: false, qingxiangEnabled: false, apifuliEnabled: false, openmindsEnabled: false }), state: {}, logs: [],
    nextAt: Date.parse("2026-12-01T00:05:00Z") };
  const { element, requests, renderState } = await loadPopup(context, snapshot);
  assert.equal(element("omniaiEnabled").checked, true);
  assert.equal(element("omniaiTime").value, "08:05");
  assert.match(element("next-run").textContent, /08:05（北京时间）/);
  element("omniaiEnabled").checked = false;
  element("omniaiEnabled").input();
  element("omniaiTime").value = "";
  await element("save").click();
  assert.equal(requests.some(message => message.type === "SAVE_SETTINGS"), false);
  element("omniaiTime").value = "10:35";
  await renderState({});
  assert.equal(element("omniaiTime").value, "10:35");
  await element("save").click();
  assert.equal(snapshot.settings.omniaiEnabled, false);
  assert.equal(snapshot.settings.omniaiTime, "10:35");
  assert.match(element("next-run").textContent, /自动任务已关闭/);
});

test("OmniAI displays progress, action-required and disabled-site results distinctly", async context => {
  const snapshot = { settings: { ...DEFAULT_SETTINGS }, state: {}, logs: [] };
  const { element, renderState } = await loadPopup(context, snapshot);
  assert.match(element("omniai-status-message").textContent, /暂无签到记录/);
  await renderState({ run: { task: "omniai" }, sequence: { current: "omniai", currentStep: 6, total: 6 } });
  assert.equal(element("run").textContent, "查看当前任务（6/6 OmniAI）");
  assert.match(element("status-message").textContent, /OmniAI/);
  await renderState({ run: { task: "omniai", attentionShown: true } });
  assert.match(element("omniai-status-message").textContent, /登录或验证/);
  for (const [status, expected] of [["needs_login", /登录/], ["needs_attention", /验证/],
    ["unavailable", /站点已暂停签到/], ["error", /未确认/], ["cancelled", /停止/]]) {
    await renderState({ omniaiLastResult: { status } });
    assert.match(element("omniai-status-message").textContent, expected);
  }
});

test("OmniAI marks past rewards and never reuses yesterday's amount for today's confirmation", async context => {
  const now = Date.parse("2026-11-30T15:59:59Z");
  const snapshot = { settings: { ...DEFAULT_SETTINGS, timeZone: "UTC" }, state: {}, logs: [] };
  const { element, renderState, advanceToMidnight } = await loadPopup(context, snapshot, now);
  await renderState({ omniaiLastResult: { status: "rewarded", amount: 0.3, balance: 4.5, at: now },
    omniaiLastSuccessAt: now, omniaiLastSuccessDay: "2026-11-30" });
  assert.match(element("omniai-status-message").textContent, /今日已签到/);
  assert.match(element("omniai-last-checkin").textContent, /今日领取.*\$0\.30.*23:59/);
  advanceToMidnight();
  assert.match(element("omniai-status-message").textContent, /上次已签到/);
  assert.match(element("omniai-last-checkin").textContent, /上次确认奖励.*\$0\.30/);
  await renderState({ omniaiLastResult: { status: "already_checked_in", amount: null, balance: null, at: now + 1000 },
    omniaiLastSuccessAt: now + 1000, omniaiLastSuccessDay: "2026-12-01" });
  assert.match(element("omniai-status-message").textContent, /今日已签到/);
  assert.doesNotMatch(element("omniai-last-checkin").textContent, /\$0\.30/);
});

test("OmniAI replaces loading message when backend is unavailable", async context => {
  const { element } = await loadPopup(context, { error: "后台不可用" });
  assert.match(element("omniai-status-message").textContent, /无法读取 OmniAI 状态/);
});

test("collapsed summaries expire at each site's midnight", async context => {
  const now = Date.parse("2026-12-07T15:59:59Z");
  const { element, advanceToMidnight } = await loadPopup(context, {
    settings: validateSettings({ timeZone: "UTC" }), logs: [],
    state: { lastLoginDay: "2026-12-07", lastResult: { status: "logged_in", at: now },
      openmindsLastResult: { status: "already_checked_in", at: now } }
  }, now);
  assert.equal(element("openminds-summary").textContent, "今日已签到");
  assert.equal(element("agentrouter-summary").textContent, "今日已登录");
  assert.equal(advanceToMidnight(), Date.parse("2026-12-07T16:00:00Z"));
  assert.equal(element("openminds-summary").textContent, "上次已签到");
  assert.equal(element("agentrouter-summary").textContent, "今日已登录");
  assert.equal(advanceToMidnight(), Date.parse("2026-12-08T00:00:00Z"));
  assert.equal(element("agentrouter-summary").textContent, "上次已登录");
});

test("apikey and Chatflows collapsed confirmations expire at Beijing midnight", async context => {
  const now = Date.parse("2026-12-07T15:59:59Z");
  const { element, advanceToMidnight } = await loadPopup(context, {
    settings: validateSettings({}), logs: [], state: {
      apikeyLastResult: { status: "rewarded", at: now, message: "apikey.casa 签到成功" },
      chatflowsLastResult: { status: "already_checked_in", at: now, message: "ChatflowsAI 今日已签到" }
    }
  }, now);
  assert.equal(element("apikey-summary").textContent, "今日已签到");
  assert.equal(element("chatflows-summary").textContent, "今日已签到");
  advanceToMidnight();
  assert.equal(element("apikey-summary").textContent, "上次已签到");
  assert.equal(element("chatflows-summary").textContent, "上次已签到");
});

test("Qingxiang schedule loads and saves alongside other site controls", async context => {
  const snapshot = { settings: validateSettings({}), state: {}, logs: [] };
  const { element, requests } = await loadPopup(context, snapshot);
  assert.equal(element("qingxiangEnabled").checked, true);
  assert.equal(element("qingxiangTime").value, "08:05");
  element("qingxiangTime").value = "10:35";
  element("qingxiangEnabled").checked = false;
  element("qingxiangTime").input();
  await element("save").click();
  assert.equal(snapshot.settings.qingxiangTime, "10:35");
  assert.equal(snapshot.settings.qingxiangEnabled, false);
  assert.ok(requests.some(message => message.type === "SAVE_SETTINGS"));
});

test("Qingxiang confirmation rolls over at Beijing midnight without reusing the previous reward", async context => {
  const now = Date.parse("2026-12-06T15:59:59Z");
  const { element, renderState, advanceToMidnight } = await loadPopup(context, {
    settings: validateSettings({ timeZone: "UTC" }), state: {}, logs: []
  }, now);
  await renderState({ qingxiangLastResult: { status: "rewarded", amount: 0.25, balance: 12.75, at: now } });
  assert.match(element("qingxiang-status-message").textContent, /今日已签到/);
  assert.match(element("qingxiang-last-checkin").textContent, /今日领取 \$0\.25/);
  advanceToMidnight();
  assert.match(element("qingxiang-status-message").textContent, /上次已签到/);
  assert.match(element("qingxiang-last-checkin").textContent, /上次确认奖励 \$0\.25/);
  await renderState({ qingxiangLastResult: { status: "already_checked_in", amount: null, at: now + 1000 } });
  assert.doesNotMatch(element("qingxiang-last-checkin").textContent, /\$0\.25/);
});

test("APIFuli schedule loads, preserves unsaved changes and saves independently", async context => {
  const snapshot = { settings: validateSettings({}), state: {}, logs: [] };
  const { element, requests, renderState } = await loadPopup(context, snapshot);
  assert.equal(element("apifuliEnabled").checked, true);
  assert.equal(element("apifuliTime").value, "08:05");
  element("apifuliTime").value = "10:35";
  element("apifuliEnabled").checked = false;
  element("apifuliTime").input();
  await renderState({});
  assert.equal(element("apifuliTime").value, "10:35");
  await element("save").click();
  assert.equal(snapshot.settings.apifuliTime, "10:35");
  assert.equal(snapshot.settings.apifuliEnabled, false);
  assert.ok(requests.some(message => message.type === "SAVE_SETTINGS"));
});

test("APIFuli yuan rewards roll over at Beijing midnight without reusing yesterday's amount", async context => {
  const now = Date.parse("2026-12-06T15:59:59Z");
  const { element, renderState, advanceToMidnight } = await loadPopup(context, {
    settings: validateSettings({ timeZone: "UTC" }), state: {}, logs: []
  }, now);
  await renderState({ apifuliLastResult: { status: "rewarded", amount: 0.00012345, balance: 12.75, at: now } });
  assert.match(element("apifuli-status-message").textContent, /今日已签到/);
  assert.match(element("apifuli-last-checkin").textContent, /今日领取 ¥0\.00012345.*余额 ¥12\.75/);
  assert.doesNotMatch(element("apifuli-last-checkin").textContent, /\$/);
  advanceToMidnight();
  assert.match(element("apifuli-status-message").textContent, /上次已签到/);
  assert.match(element("apifuli-last-checkin").textContent, /上次确认奖励 ¥0\.00012345/);
  await renderState({ apifuliLastResult: { status: "already_checked_in", amount: null, at: now + 1000 } });
  assert.doesNotMatch(element("apifuli-last-checkin").textContent, /¥0\.00012345/);
});

test("OpenMinds schedule saves and tomorrow-again confirmation rolls over without stale rewards", async context => {
  const now = Date.parse("2026-12-07T15:59:59Z");
  const snapshot = { settings: validateSettings({}), state: {}, logs: [] };
  const { element, renderState, advanceToMidnight } = await loadPopup(context, snapshot, now);
  assert.equal(element("openmindsEnabled")?.checked, true);
  assert.equal(element("openmindsTime").value, "08:05");
  element("openmindsTime").value = "10:35";
  element("openmindsTime").input();
  await element("save").click();
  assert.equal(snapshot.settings.openmindsTime, "10:35");
  await renderState({ openmindsLastResult: { status: "already_checked_in", amount: 8.66, balance: 720.19, at: now } });
  assert.match(element("openminds-status-message").textContent, /今日已签到/);
  assert.match(element("openminds-last-checkin").textContent, /\$8\.66.*\$720\.19/);
  advanceToMidnight();
  assert.match(element("openminds-last-checkin").textContent, /上次确认奖励/);
  await renderState({ openmindsLastResult: { status: "already_checked_in", amount: null, at: now + 1000 } });
  assert.doesNotMatch(element("openminds-last-checkin").textContent, /8\.66/);
  await renderState({ openmindsLastResult: { status: "unavailable", reason: "balance_full", message: "OpenMinds 余额已满，暂无可领取额度" } });
  assert.match(element("openminds-status-message").textContent, /余额已满/);
});
