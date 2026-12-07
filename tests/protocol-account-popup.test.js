import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { setImmediate } from "node:timers/promises";
import test from "node:test";
import { clock } from "../core.js";

const popup = await readFile(new URL("../popup.html", import.meta.url), "utf8");
let instance = 0;

function element(tag = "div", id = "") {
  return {
    tagName: tag.toUpperCase(), id, style: {}, children: [], dataset: {}, value: "", textContent: "", hidden: false,
    append(...items) { this.children.push(...items); },
    replaceChildren(...items) { this.children = items; },
    addEventListener(type, listener) { this[type] = listener; },
    setAttribute(name, value) { this[name] = value; },
    focus() { this.focused = true; },
    reportValidity() { return Boolean(this.value); },
    async click() { if (this.click) await this.click({ preventDefault() {} }); }
  };
}

async function loadPopup(context, snapshot) {
  const elements = new Map([...popup.matchAll(/\bid="([^"]+)"/g)].map(([, id]) => [id, element("div", id)]));
  const previousDocument = globalThis.document;
  const previousChrome = globalThis.chrome;
  const requests = [];
  let onChanged;
  const nativeSetTimeout = globalThis.setTimeout;
  context.mock.method(globalThis, "setTimeout", (callback, delay, ...args) =>
    nativeSetTimeout(callback, delay, ...args).unref());
  globalThis.document = {
    getElementById: id => elements.get(id),
    createElement: tag => element(tag)
  };
  globalThis.chrome = {
    runtime: { async sendMessage(message) {
      requests.push(message);
      if (message.type === "SNAPSHOT") return structuredClone(snapshot);
      if (message.type === "ADD_ACCOUNT") {
        snapshot.accounts.push({ id: "acct-1", site: message.site, name: message.name, createdAt: 1 });
        return { ok: true };
      }
      if (message.type === "REMOVE_ACCOUNT") {
        snapshot.accounts = snapshot.accounts.filter(account => account.id !== message.accountId);
        return { ok: true };
      }
      return { ok: true };
    } },
    storage: { onChanged: { addListener(listener) { onChanged = listener; } } }
  };
  context.after(() => { globalThis.document = previousDocument; globalThis.chrome = previousChrome; });
  await import(`../popup.js?protocol-account-popup=${++instance}`);
  await setImmediate();
  return { element: id => elements.get(id), requests, renderAccounts: async (accounts, accountStates = {}) => {
    snapshot.accounts = accounts;
    snapshot.accountStates = accountStates;
    onChanged({ accounts: {}, accountStates: {} }, "local");
    await setImmediate();
  } };
}

const sites = ["apikey", "chatflows", "xingchi", "freegg", "omniai", "qingxiang"];

test("all account managers add the current login without manual credential fields", () => {
  for (const site of sites) {
    assert.match(popup, new RegExp(`data-account-site="${site}"`));
    assert.match(popup, new RegExp(`id="${site}-accounts"`));
    assert.match(popup, new RegExp(`id="${site}-account-name"`));
    assert.match(popup, new RegExp(`id="${site}-add-account"`));
  }
  assert.doesNotMatch(popup, /id="(?:apikey|chatflows|xingchi|freegg|omniai)-[^\"]*(?:token|credential|password)/i);
});

test("FreeGG add action sends only the current account name", async context => {
  const { element, requests } = await loadPopup(context, { settings: {}, state: {}, logs: [], accounts: [], accountStates: {} });
  element("freegg-account-name").value = " FreeGG A ";
  await element("freegg-add-account").click();
  assert.deepEqual(requests.find(message => message.type === "ADD_ACCOUNT"), { type: "ADD_ACCOUNT", site: "freegg", name: "FreeGG A" });
});

test("Qingxiang account actions use the current login and show dollars separately from check-in", async context => {
  const { element, requests, renderAccounts } = await loadPopup(context, {
    settings: {}, state: {}, logs: [], accounts: [], accountStates: {}
  });
  element("qingxiang-account-name").value = " 轻享 A ";
  await element("qingxiang-add-account").click();
  assert.deepEqual(requests.find(message => message.type === "ADD_ACCOUNT"), { type: "ADD_ACCOUNT", site: "qingxiang", name: "轻享 A" });
  await renderAccounts([{ id: "qing-a", site: "qingxiang", name: "轻享 A" }], {
    "qing-a": { balance: { value: 12.75, at: Date.now() }, lastResult: { status: "rewarded", amount: 0.25, at: Date.now() } }
  });
  const row = element("qingxiang-accounts").children[0];
  assert.match(row.children.find(child => child.className === "account-row-balance").textContent, /余额 \$12\.75/);
  assert.match(row.children.find(child => child.className === "account-row-result").textContent, /奖励 \$0\.25/);
  await element("qingxiang-refresh-balances").click();
  assert.ok(requests.some(message => message.type === "REFRESH_ACCOUNT_BALANCES" && message.site === "qingxiang"));
});

test("account balance remains visible separately from a failed check-in", async context => {
  const { element } = await loadPopup(context, {
    settings: {}, state: {}, logs: [], accounts: [{ id: "api-a", site: "apikey", name: "A" }],
    accountStates: { "api-a": { balance: { value: 12.5, at: Date.now() }, lastResult: { status: "error", at: Date.now() } } }
  });
  const row = element("apikey-accounts").children[0];
  assert.match(row.children.find(item => item.className === "account-row-balance").textContent, /余额 \$12\.50/);
  assert.match(row.children.find(item => item.className === "account-row-result").textContent, /结果未确认/);
});

test("saved protocol accounts can update their login by account ID without deleting records", async context => {
  const { element, requests } = await loadPopup(context, {
    settings: {}, state: {}, logs: [],
    accounts: [{ id: "api-a", site: "apikey", name: "A" }, { id: "free-a", site: "freegg", name: "Free A" }],
    accountStates: { "api-a": { lastResult: { status: "needs_login" } } }
  });
  const update = element("apikey-accounts").children[0].children.find(item => item.className === "account-row-login");
  assert.ok(update);
  await update.click();
  assert.deepEqual(requests.find(message => message.type === "UPDATE_ACCOUNT_LOGIN"), { type: "UPDATE_ACCOUNT_LOGIN", accountId: "api-a" });
  assert.match(element("feedback").textContent, /登录已更新/);
  assert.equal(requests.some(message => message.type === "REMOVE_ACCOUNT"), false);
  assert.equal(element("freegg-accounts").children[0].children.some(item => item.className === "account-row-login"), false);
});

test("popup lists token-free account identity and independent result using text nodes", async context => {
  const { element, renderAccounts } = await loadPopup(context, { settings: {}, state: {}, logs: [], accounts: [], accountStates: {} });
  await renderAccounts([
    { id: "acct-1", site: "omniai", name: "<img src=x onerror=alert(1)>", createdAt: 1, identityLabel: "" }
  ], { "acct-1": { lastResult: { status: "rewarded", amount: 3, balance: 13, at: 2 }, lastSuccessAt: 2 } });
  const list = element("omniai-accounts");
  assert.equal(list.children.length, 1);
  assert.equal(list.children[0].children[0].textContent, "<img src=x onerror=alert(1)>");
  assert.equal(list.children[0].children[1].textContent, "上次签到成功 · 上次奖励已过期 · 余额需重新确认 · 01/01 08:00");
  assert.equal(list.children[0].children[2].tagName, "BUTTON");
});

test("popup labels a confirmed result from a previous Beijing day as a previous check-in", async context => {
  const { element, renderAccounts } = await loadPopup(context, { settings: {}, state: {}, logs: [], accounts: [], accountStates: {} });
  await renderAccounts([
    { id: "acct-old", site: "omniai", name: "旧记录", createdAt: 1 }
  ], { "acct-old": { lastResult: { status: "already_checked_in", at: 2 },
    lastSuccessDay: clock(Date.now() - 2 * 24 * 60 * 60 * 1000, "Asia/Shanghai").day } });
  assert.match(element("omniai-accounts").children[0].children[1].textContent, /^上次已签到 · /);
});

test("protocol runs show the active account and hide the task-page action", async context => {
  const { element } = await loadPopup(context, {
    settings: {},
    state: { run: { task: "omniai", stage: "protocol", accountId: "acct-live", startedAt: Date.now() } },
    logs: [], nextAt: null,
    accounts: [{ id: "acct-live", site: "omniai", name: "Omni A", createdAt: 1 }],
    accountStates: {}
  });
  assert.equal(element("omniai-accounts").children[0].children[1].textContent, "正在签到");
  assert.equal(element("omniai-status-message").textContent, "正在签到 Omni A…");
  assert.equal(element("open-task").hidden, true);
});

test("all protocol cards show their account as active while it is running", async context => {
  const site = "chatflows";
  const { element } = await loadPopup(context, {
    settings: {}, state: { run: { task: site, stage: "protocol", accountId: `${site}-live`, startedAt: Date.now() } },
    logs: [], nextAt: null,
    accounts: [{ id: `${site}-live`, site, name: "正在处理", createdAt: 1 }], accountStates: {}
  });
  assert.equal(element(`${site}-accounts`).children[0].children[1].textContent, "正在签到");
  assert.equal(element(`${site}-status-message`).textContent, "正在签到 正在处理…");
  assert.equal(element(`${site}-status-dot`).style.background, "#3566df");
});

test("configured protocol accounts replace stale single-session setup guidance", async context => {
  const { element } = await loadPopup(context, {
    settings: {}, state: { apikeyLastResult: { status: "needs_login" } }, logs: [], nextAt: null,
    accounts: [{ id: "api-live", site: "apikey", name: "Casa A", createdAt: 1 }], accountStates: {}
  });
  assert.equal(element("apikey-status-message").textContent, "已配置 1 个账号 · 结果见账号记录");
});

test("add and remove actions use only site and display name or account ID", async context => {
  const { element, requests } = await loadPopup(context, { settings: {}, state: {}, logs: [], accounts: [], accountStates: {} });
  element("chatflows-account-name").value = " 工作账号 ";
  await element("chatflows-add-account").click();
  const add = requests.find(message => message.type === "ADD_ACCOUNT");
  assert.deepEqual(add, { type: "ADD_ACCOUNT", site: "chatflows", name: "工作账号" });
  assert.equal(element("feedback").textContent, "ChatflowsAI账号已添加");
  await element("chatflows-accounts").children[0].children[2].click();
  assert.deepEqual(requests.find(message => message.type === "REMOVE_ACCOUNT"), { type: "REMOVE_ACCOUNT", accountId: "acct-1" });
  assert.equal(element("feedback").textContent, "ChatflowsAI账号已移除");
});
