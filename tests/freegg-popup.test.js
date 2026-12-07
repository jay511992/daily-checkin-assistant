import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { setImmediate } from "node:timers/promises";
import test from "node:test";
import { DEFAULT_SETTINGS, FREEGG_SITE, resultForTask, validateSettings } from "../core.js";

const popup = await readFile(new URL("../popup.html", import.meta.url), "utf8");
let popupInstance = 0;

async function loadPopup(context, snapshot, startAt = Date.now()) {
  const elements = new Map([...popup.matchAll(/\bid="([^"]+)"/g)].map(([, id]) => [id, {
    style: {},
    replaceChildren() {},
    reportValidity() { return Boolean(this.value); },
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
  await import(`../popup.js?test=${++popupInstance}`);
  await setImmediate();
  return {
    element: id => elements.get(id), requests,
    async renderState(state) {
      snapshot.state = state;
      onChanged({ state: {} }, "local");
      await setImmediate();
    },
    advanceToMidnight() {
      now = midnight.at;
      midnight.callback();
      return now;
    }
  };
}

test("FreeGG popup links directly to the overview and has labeled time and switch controls", () => {
  const link = popup.match(/<a\b([^>]*)>FreeGG<\/a>/)?.[1];
  assert.ok(link?.includes(`href="${FREEGG_SITE}/dashboard/overview"`));
  assert.match(link, /target="_blank"/);
  assert.match(link, /rel="[^"]*\bnoopener\b/);
  assert.match(popup, /<label for="freeggEnabled">FreeGG<\/label>/);
  assert.match(popup, /<input id="freeggEnabled"[^>]*role="switch"/);
  assert.match(popup, /<input id="freeggTime" type="time" required aria-label="FreeGG[^"]*北京时间/);
  assert.equal([...popup.matchAll(/id="run"/g)].length, 1);
});

test("FreeGG popup replaces the loading state if the first snapshot fails", async context => {
  const { element } = await loadPopup(context, { error: "后台暂时不可用" });
  assert.match(element("freegg-status-message").textContent, /无法读取 FreeGG 状态/);
});

test("FreeGG settings load defaults, keep unsaved edits and round-trip through validation", async context => {
  const snapshot = {
    settings: validateSettings({
      enabled: false, timeZone: "UTC", apikeyEnabled: false, chatflowsEnabled: false, xingchiEnabled: false,
      omniaiEnabled: false, qingxiangEnabled: false, apifuliEnabled: false, openmindsEnabled: false
    }), state: {}, logs: [], nextAt: Date.parse("2026-12-01T00:05:00Z")
  };
  const { element, requests, renderState } = await loadPopup(context, snapshot);
  assert.equal(element("freeggEnabled").checked, true);
  assert.equal(element("freeggTime").value, "08:05");
  assert.match(element("next-run").textContent, /08:05（北京时间）/);
  element("freeggEnabled").checked = false;
  element("freeggEnabled").input();
  element("freeggTime").value = "";
  element("freeggTime").input();
  await element("save").click();
  assert.equal(requests.some(message => message.type === "SAVE_SETTINGS"), false);
  element("freeggTime").value = "10:35";
  await renderState({});
  assert.equal(element("freeggTime").value, "10:35");
  assert.equal(element("freeggEnabled").checked, false);
  await element("save").click();
  assert.equal(element("feedback").textContent, "设置已保存");
  assert.equal(snapshot.settings.freeggEnabled, false);
  assert.equal(snapshot.settings.freeggTime, "10:35");
  assert.equal(snapshot.settings.xingchiTime, DEFAULT_SETTINGS.xingchiTime);
  assert.match(element("next-run").textContent, /自动任务已关闭/);
  element("freeggTime").value = "11:00";
  await renderState({});
  assert.equal(element("freeggTime").value, "10:35");
});

test("FreeGG popup renders refresh progress, attention and failures, and distinguishes a past refresh", async context => {
  const now = Date.parse("2026-11-30T15:59:59Z");
  const snapshot = { settings: { ...DEFAULT_SETTINGS, timeZone: "UTC" }, state: {}, logs: [] };
  const { element, requests, renderState, advanceToMidnight } = await loadPopup(context, snapshot, now);
  assert.match(element("freegg-status-message").textContent, /暂无刷新记录/);
  const run = { task: "freegg" };
  await renderState({ run, sequence: { current: "freegg", currentStep: 5, total: 5 } });
  assert.equal(element("run").textContent, "查看当前任务（5/5 FreeGG）");
  await element("run").click();
  assert.ok(requests.some(message => message.type === "RUN_NOW"));
  assert.match(element("freegg-status-message").textContent, /正在加载并刷新 FreeGG/);
  await renderState({ run: { ...run, attentionShown: true } });
  assert.match(element("status-label").textContent, /等待手动处理 FreeGG/);
  assert.match(element("freegg-status-message").textContent, /登录或安全验证/);
  for (const [status, expected] of [
    ["needs_login", /尚未登录/], ["needs_attention", /验证/], ["error", /加载失败/]
  ]) {
    await renderState({ freeggLastResult: { ...resultForTask("freegg", { status }), at: now } });
    assert.match(element("freegg-status-message").textContent, expected);
    assert.equal(element("freegg-last-refresh").hidden, true);
  }
  await renderState({
    freeggLastResult: { ...resultForTask("freegg", { status: "page_refreshed" }), at: now },
    freeggLastSuccessDay: "2026-11-30", freeggLastSuccessAt: now
  });
  assert.equal(element("freegg-status-message").textContent, "今日页面已刷新（按站点规则签到）");
  assert.match(element("freegg-last-refresh").textContent, /今日刷新时间.*23:59/);
  assert.doesNotMatch(element("freegg-status-message").textContent, /奖励|余额|到账/);
  assert.equal(advanceToMidnight(), Date.parse("2026-11-30T16:00:00Z"));
  assert.equal(element("freegg-status-message").textContent, "上次页面已刷新（按站点规则签到）");
  assert.match(element("freegg-last-refresh").textContent, /上次刷新时间.*23:59/);
});
