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

const sites = ["apikey", "chatflows", "xingchi", "freegg", "omniai", "qingxiang", "apifuli", "openminds"];
const allSites = ["agentrouter", ...sites];
const accountAction = (row, className) => row.children.flatMap(child => [child, ...child.children]).find(child => child.className === className);

test("all sites are independent collapsed details with a status summary", () => {
  assert.equal((popup.match(/<details class="site-details" data-site="[^"]+">/g) || []).length, allSites.length);
  for (const site of allSites) {
    assert.match(popup, new RegExp(`<details class="site-details" data-site="${site}">`));
    assert.match(popup, new RegExp(`id="${site}-summary"`));
  }
  assert.doesNotMatch(popup, /<details class="site-details"[^>]*\bopen(?:\s|>)/);
});

test("site summaries report configured progress without replacing detail controls", async context => {
  const now = Date.now();
  const { element } = await loadPopup(context, {
    settings: {}, state: {}, logs: [],
    accounts: [{ id: "api-a", site: "apikey", name: "A" }],
    accountStates: { "api-a": { lastSuccessDay: clock(now, "Asia/Shanghai").day } }
  });
  assert.equal(element("apikey-summary").textContent, "1/1 已签到");
  assert.equal(element("apikey-add-account").hidden, false);
  assert.equal(element("apikey-accounts").children.length, 1);
});

test("collapsed summaries retain partial completion and flag accounts needing attention", async context => {
  const now = Date.now();
  const accounts = sites.flatMap(site => [
    { id: `${site}-a`, site, name: "A" }, { id: `${site}-b`, site, name: "B", identityError: "needs_login" }
  ]);
  const accountStates = Object.fromEntries(sites.map(site => [`${site}-a`, {
    lastSuccessDay: clock(now, "Asia/Shanghai").day, balance: { value: 12.5, at: now }
  }]));
  const { element } = await loadPopup(context, { settings: {}, state: {}, logs: [], accounts, accountStates });
  for (const site of sites) {
    assert.equal(element(`${site}-summary`).textContent,
      site === "freegg" ? "1/2 已刷新 · 1 待处理" : "1/2 已签到 · 1 待处理");
    assert.equal(element(`${site}-status-dot`).style.background, "#b77714");
  }
});

test("collapsed running summaries distinguish refresh from check-in and manual attention", async context => {
  const snapshot = { settings: {}, state: { run: { task: "freegg", stage: "protocol" } }, logs: [], accounts: [], accountStates: {} };
  const { element, renderAccounts } = await loadPopup(context, snapshot);
  assert.equal(element("freegg-summary").textContent, "正在刷新余额");
  snapshot.state.run = { task: "openminds", stage: "protocol" };
  await renderAccounts([]);
  assert.equal(element("openminds-summary").textContent, "正在签到");
  snapshot.state.run = { task: "agentrouter", attentionShown: true };
  await renderAccounts([]);
  assert.equal(element("agentrouter-summary").textContent, "需要手动处理");
  snapshot.state.run = { task: "omniai", stage: "protocol", attentionShown: true };
  await renderAccounts([]);
  assert.equal(element("omniai-summary").textContent, "需要手动处理");
  snapshot.state.run = { task: "freegg", stage: "freegg" };
  await renderAccounts([]);
  assert.equal(element("freegg-summary").textContent, "正在刷新页面");
});

test("Chatflows and OmniAI show a final authorization failure beside their confirmed reward and clear it after recovery", async context => {
  const now = Date.now();
  const accounts = ["chatflows", "omniai"].map(site => ({ id: site, site, name: "Fixture" }));
  const accountStates = Object.fromEntries(accounts.map(({ id }) => [id, {
    lastSuccessDay: clock(now, "Asia/Shanghai").day,
    lastResult: { status: "rewarded", amount: 2, at: now, balanceError: "needs_login" },
    balanceError: "needs_login", balanceErrorAt: now
  }]));
  const { element, renderAccounts } = await loadPopup(context, { settings: {}, state: {}, logs: [], accounts, accountStates });
  for (const { site } of accounts) {
    const result = element(`${site}-accounts`).children[0].children.find(child => child.className === "account-row-result");
    assert.match(result.textContent, /签到成功.*奖励/);
    assert.match(result.textContent, /登录.*失效.*更新登录/);
    assert.equal(element(`${site}-summary`).textContent, "1/1 已签到 · 1 待处理");
    accountStates[site].balanceError = null;
    accountStates[site].balanceErrorAt = null;
  }
  await renderAccounts(accounts, accountStates);
  for (const { site } of accounts) {
    const result = element(`${site}-accounts`).children[0].children.find(child => child.className === "account-row-result");
    assert.doesNotMatch(result.textContent, /失效|更新登录/);
    assert.equal(element(`${site}-summary`).textContent, "1/1 已签到");
  }
});

test("FreeGG summary expires old refreshes and flags a failed balance read", async context => {
  const now = Date.now();
  const yesterday = now - 86400000;
  const accounts = [{ id: "free-a", site: "freegg", name: "A" }];
  const { element, renderAccounts } = await loadPopup(context, {
    settings: {}, state: {}, logs: [], accounts,
    accountStates: { "free-a": { lastResult: { status: "balance_refreshed", at: yesterday },
      balance: { value: 12.5, at: yesterday } } }
  });
  assert.equal(element("freegg-summary").textContent, "0/1 已刷新 · 1 待执行");
  await renderAccounts(accounts, { "free-a": {
    lastResult: { status: "balance_refreshed", at: now }, balance: { value: 12.5, at: now },
    balanceError: "needs_login", balanceErrorAt: now + 1
  } });
  assert.equal(element("freegg-summary").textContent, "1/1 已刷新 · 1 待处理");
  assert.equal(element("freegg-status-dot").style.background, "#b77714");
});

test("OpenMinds account summary identifies a full balance without claiming check-in", async context => {
  const { element } = await loadPopup(context, {
    settings: {}, state: {}, logs: [], accounts: [{ id: "open-a", site: "openminds", name: "A" }],
    accountStates: { "open-a": { lastResult: { status: "unavailable", reason: "balance_full", at: Date.now() } } }
  });
  assert.equal(element("openminds-summary").textContent, "0/1 已签到 · 1 余额已满");
});

test("FreeGG summary clears older task errors after a successful balance refresh", async context => {
  const now = Date.now();
  const { element } = await loadPopup(context, {
    settings: {}, state: {}, logs: [], accounts: [{ id: "free-a", site: "freegg", name: "A" }],
    accountStates: { "free-a": { lastResult: { status: "error", at: now - 1000 },
      balance: { value: 12.5, at: now }, balanceErrorAt: null } }
  });
  assert.equal(element("freegg-summary").textContent, "1/1 已刷新");
  assert.equal(element("freegg-status-dot").style.background, "#16836a");
});

test("failed background updates mark summaries stale while keeping form inputs", async context => {
  const snapshot = { settings: {}, state: {}, logs: [], accounts: [], accountStates: {} };
  const { element, renderAccounts } = await loadPopup(context, snapshot);
  element("openminds-add-form").open = true;
  element("openminds-account-name").value = "Pending note";
  snapshot.error = "后台离线";
  await renderAccounts([]);
  for (const site of allSites) assert.equal(element(`${site}-summary`).textContent, "无法读取状态");
  assert.equal(element("openminds-add-form").open, true);
  assert.equal(element("openminds-account-name").value, "Pending note");
});

test("collapsed single-session summaries preserve site-specific outcomes", async context => {
  const now = Date.now();
  const snapshot = { settings: {}, state: {
    lastLoginDay: clock(now, "Asia/Shanghai").day,
    lastResult: { status: "logged_in", at: now },
    openmindsLastResult: { status: "unavailable", reason: "balance_full", at: now },
    freeggLastResult: { status: "page_refreshed", at: now },
    qingxiangLastResult: { status: "already_checked_in", at: now }
  }, logs: [] };
  const { element } = await loadPopup(context, snapshot);
  assert.equal(element("agentrouter-summary").textContent, "今日已登录");
  assert.equal(element("openminds-summary").textContent, "余额已满");
  assert.equal(element("freegg-summary").textContent, "今日页面已刷新");
  assert.equal(element("qingxiang-summary").textContent, "今日已签到");
});

test("every collapsed summary reports unavailable background state", async context => {
  const { element } = await loadPopup(context, { error: "后台不可用" });
  for (const site of allSites) assert.equal(element(`${site}-summary`).textContent, "无法读取状态");
});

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

test("an empty optional note still captures the current website account", async context => {
  const { element, requests } = await loadPopup(context, { settings: {}, state: {}, logs: [], accounts: [], accountStates: {} });
  await element("omniai-add-account").click();
  assert.deepEqual(requests.find(message => message.type === "ADD_ACCOUNT"), { type: "ADD_ACCOUNT", site: "omniai", name: "" });
});

test("account rows show website names with notes and target only their own account", async context => {
  const { element, requests } = await loadPopup(context, {
    settings: {}, state: {}, logs: [], accountStates: {},
    accounts: [
      { id: "a", site: "apikey", name: "工作账号", identityLabel: "alpha" },
      { id: "b", site: "apikey", name: "当前账号", identityLabel: "beta@example.com" },
      { id: "f", site: "freegg", name: "Free", identityLabel: "free-user" }
    ]
  });
  const [first, second] = element("apikey-accounts").children;
  assert.equal(first.children.find(child => child.className === "account-row-name").textContent, "alpha");
  assert.match(first.children.find(child => child.className === "account-row-note").textContent, /工作账号/);
  assert.equal(second.children.find(child => child.className === "account-row-name").textContent, "beta@example.com");
  await second.children.find(child => child.className === "account-row-run").click();
  assert.deepEqual(requests.find(message => message.type === "RUN_ACCOUNT_NOW"), { type: "RUN_ACCOUNT_NOW", accountId: "b" });
  assert.ok(requests.some(message => message.type === "REFRESH_ACCOUNT_NAMES"));
  assert.equal(element("freegg-accounts").children[0].children.find(child => child.className === "account-row-run").textContent, "刷新余额");
});

test("account buttons reflect today's completion and another running task", async context => {
  const snapshot = {
    settings: {}, state: {}, logs: [], accounts: [{ id: "a", site: "apikey", name: "A" }],
    accountStates: { a: { lastSuccessDay: clock(Date.now(), "Asia/Shanghai").day } }
  };
  const { element, renderAccounts } = await loadPopup(context, snapshot);
  let button = element("apikey-accounts").children[0].children.find(child => child.className === "account-row-run");
  assert.equal(button.textContent, "已签到");
  assert.equal(button.disabled, true);
  snapshot.state.run = { task: "omniai", stage: "protocol", accountId: "other" };
  await renderAccounts(snapshot.accounts);
  button = element("apikey-accounts").children[0].children.find(child => child.className === "account-row-run");
  assert.equal(button.disabled, true);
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

test("APIFuli account actions show yuan balances and today's confirmed reward", async context => {
  const { element, requests, renderAccounts } = await loadPopup(context, {
    settings: {}, state: {}, logs: [], accounts: [], accountStates: {}
  });
  element("apifuli-account-name").value = " 福利 A ";
  await element("apifuli-add-account").click();
  assert.deepEqual(requests.find(message => message.type === "ADD_ACCOUNT"), { type: "ADD_ACCOUNT", site: "apifuli", name: "福利 A" });
  for (const status of ["rewarded", "already_checked_in"]) {
    await renderAccounts([{ id: "fuli-a", site: "apifuli", name: "福利 A" }], {
      "fuli-a": { balance: { value: 12.75012345, at: Date.now() },
        lastResult: { status, amount: 0.00012345, at: Date.now() } }
    });
    const row = element("apifuli-accounts").children[0];
    assert.match(row.children.find(child => child.className === "account-row-balance").textContent, /余额 ¥12\.75012345/);
    assert.match(row.children.find(child => child.className === "account-row-result").textContent, /奖励 ¥0\.00012345/);
    const update = accountAction(row, "account-row-login");
    await update.click();
    assert.ok(requests.some(message => message.type === "UPDATE_ACCOUNT_LOGIN" && message.accountId === "fuli-a"));
  }
  await element("apifuli-refresh-balances").click();
  assert.ok(requests.some(message => message.type === "REFRESH_ACCOUNT_BALANCES" && message.site === "apifuli"));
});

test("OpenMinds account actions distinguish confirmed rewards from a full balance", async context => {
  const { element, requests, renderAccounts } = await loadPopup(context, {
    settings: {}, state: {}, logs: [], accounts: [], accountStates: {}
  });
  await element("openminds-add-account").click();
  assert.deepEqual(requests.find(message => message.type === "ADD_ACCOUNT"), { type: "ADD_ACCOUNT", site: "openminds", name: "" });
  const account = { id: "open-a", site: "openminds", name: "OpenMinds A", identityLabel: "open-user" };
  const now = Date.now();
  await renderAccounts([account], { "open-a": {
    balance: { value: 720.19, at: now }, lastSuccessDay: clock(now, "Asia/Shanghai").day,
    lastResult: { status: "already_checked_in", amount: 8.66, at: now }
  } });
  let row = element("openminds-accounts").children[0];
  assert.match(accountAction(row, "account-row-balance").textContent, /余额 \$720\.19/);
  assert.match(accountAction(row, "account-row-result").textContent, /今日已签到.*奖励 \$8\.66/);
  assert.equal(accountAction(row, "account-row-run").disabled, true);
  await renderAccounts([account], { "open-a": {
    balance: { value: 720.19, at: now },
    lastResult: { status: "unavailable", reason: "balance_full", at: now }
  } });
  row = element("openminds-accounts").children[0];
  assert.match(accountAction(row, "account-row-result").textContent, /余额已满，暂无可领取额度/);
  assert.doesNotMatch(accountAction(row, "account-row-result").textContent, /已签到|奖励/);
  await accountAction(row, "account-row-run").click();
  assert.deepEqual(requests.find(message => message.type === "RUN_ACCOUNT_NOW"), { type: "RUN_ACCOUNT_NOW", accountId: "open-a" });
  await element("openminds-refresh-balances").click();
  assert.ok(requests.some(message => message.type === "REFRESH_ACCOUNT_BALANCES" && message.site === "openminds"));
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
  const update = accountAction(element("apikey-accounts").children[0], "account-row-login");
  assert.ok(update);
  await update.click();
  assert.deepEqual(requests.find(message => message.type === "UPDATE_ACCOUNT_LOGIN"), { type: "UPDATE_ACCOUNT_LOGIN", accountId: "api-a" });
  assert.match(element("feedback").textContent, /登录已更新/);
  assert.equal(requests.some(message => message.type === "REMOVE_ACCOUNT"), false);
  assert.equal(accountAction(element("freegg-accounts").children[0], "account-row-login"), undefined);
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
  await accountAction(element("chatflows-accounts").children[0], "account-row-remove").click();
  assert.deepEqual(requests.find(message => message.type === "REMOVE_ACCOUNT"), { type: "REMOVE_ACCOUNT", accountId: "acct-1" });
  assert.equal(element("feedback").textContent, "ChatflowsAI账号已移除");
});
