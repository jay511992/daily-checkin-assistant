import {
  SITE, CANONICAL, APIKEY_SITE, CHATFLOWS_SITE, XINGCHI_SITE, XINGCHI_API, FREEGG_SITE, OMNIAI_SITE, QINGXIANG_SITE, APIFULI_SITE, OPENMINDS_SITE, CALLBACK_RULE_ID, AGENTROUTER_QUOTA_PER_UNIT, DEFAULT_SETTINGS, RETRY_DELAY, ATTENTION_DELAY,
  RUN_TIMEOUT, clock, validateSettings, nextScheduledAt, automaticRunDue, dailyTaskDue,
  pendingTaskSequence, nextDueTask, shouldContinueSequence, agentrouterBalanceNeedsRetry,
  callbackRule, validateAuthorization, loginResult, resultForTask, formatBalance, safeName
} from "./core.js";
import { PROTOCOL_SITES, BALANCE_SITES, validateProtocolAccount, readProtocolAccountBalance, readProtocolAccountIdentity, runProtocolCheckin } from "./protocol-checkin.js";
import { XINGCHI_TIME_ZONE, XINGCHI_INTERRUPTED, repairXingchiRecovery } from "./xingchi-status.js";
import { authorizeFreeggAccount } from "./freegg-account.js";
import { refreshProtocolSession } from "./protocol-session.js";

const ALARMS = { daily: "daily", heartbeat: "heartbeat", retry: "retry", attention: "attention", timeout: "timeout" };
const FREEGG_INTERRUPTED = { status: "interrupted", message: "FreeGG 上次概览页刷新未完成，将按每日重试限制稍后重试" };
const OMNIAI_INTERRUPTED = { status: "interrupted", message: "OmniAI 上次签到尚未确认，将按每日重试限制稍后重试" };
const QINGXIANG_INTERRUPTED = { status: "interrupted", message: "轻享站上次签到尚未确认，将按每日重试限制稍后重试" };
const APIFULI_INTERRUPTED = { status: "interrupted", message: "AI福利站上次签到尚未确认，将按每日重试限制稍后重试" };
const OPENMINDS_INTERRUPTED = { status: "interrupted", message: "OpenMinds 上次签到尚未确认，将按每日重试限制稍后重试" };
let queue = Promise.resolve();
const protocolControllers = new Map();
const refreshingBalanceSites = new Set();
const accountSessionQueues = new Map();
let addingFreeggAccount = false;
let refreshingAccountNames;
class AccountActionError extends Error {}

function serial(work) {
  const result = queue.then(work);
  queue = result.catch(error => console.error("每日登录任务：", error.message));
  return result;
}

async function data() {
  const stored = await chrome.storage.local.get(["settings", "state", "logs", "accounts", "accountStates"]);
  return {
    settings: validateSettings(stored.settings || {}),
    state: stored.state || {},
    logs: stored.logs || [],
    accounts: stored.accounts || [],
    accountStates: stored.accountStates || {}
  };
}

async function saveState(state) {
  await chrome.storage.local.set({ state });
}

async function log(status, message) {
  const { logs } = await data();
  logs.unshift({ at: Date.now(), status, message });
  await chrome.storage.local.set({ logs: logs.slice(0, 40) });
}

async function badge(text, color) {
  await chrome.action.setBadgeText({ text });
  if (color) await chrome.action.setBadgeBackgroundColor({ color });
}

async function notify(message) {
  const { settings } = await data();
  if (!settings.notify) return;
  await chrome.notifications.create({
    type: "basic", iconUrl: "icons/128.png", title: "多站每日签到助手", message
  }).catch(() => {});
}

async function clearRunResources() {
  await chrome.declarativeNetRequest.updateSessionRules({ removeRuleIds: [CALLBACK_RULE_ID] });
  await chrome.alarms.clear(ALARMS.attention);
  await chrome.alarms.clear(ALARMS.timeout);
}

async function schedule() {
  const { settings, state, accounts, accountStates } = await data();
  if (!(await chrome.alarms.get(ALARMS.heartbeat))) {
    await chrome.alarms.create(ALARMS.heartbeat, { periodInMinutes: 15 });
  }
  await chrome.alarms.clear(ALARMS.daily);
  await chrome.alarms.clear(ALARMS.retry);
  if (!settings.enabled && !settings.apikeyEnabled && !settings.chatflowsEnabled && !settings.xingchiEnabled && !settings.freeggEnabled && !settings.omniaiEnabled && !settings.qingxiangEnabled && !settings.apifuliEnabled && !settings.openmindsEnabled) return;
  const nextAgentrouter = settings.enabled ? nextScheduledAt(settings) : Infinity;
  const nextApikey = settings.apikeyEnabled
    ? nextScheduledAt({ time: settings.apikeyTime, timeZone: "Asia/Shanghai" }) : Infinity;
  const nextChatflows = settings.chatflowsEnabled
    ? nextScheduledAt({ time: settings.chatflowsTime < "12:00" ? "12:00" : settings.chatflowsTime, timeZone: "Asia/Shanghai" }) : Infinity;
  const nextXingchi = settings.xingchiEnabled
    ? nextScheduledAt({ time: settings.xingchiTime, timeZone: "Asia/Shanghai" }) : Infinity;
  const nextFreegg = settings.freeggEnabled
    ? nextScheduledAt({ time: settings.freeggTime, timeZone: "Asia/Shanghai" }) : Infinity;
  const nextOmniai = settings.omniaiEnabled
    ? nextScheduledAt({ time: settings.omniaiTime, timeZone: "Asia/Shanghai" }) : Infinity;
  const nextQingxiang = settings.qingxiangEnabled
    ? nextScheduledAt({ time: settings.qingxiangTime, timeZone: "Asia/Shanghai" }) : Infinity;
  const nextApifuli = settings.apifuliEnabled
    ? nextScheduledAt({ time: settings.apifuliTime, timeZone: "Asia/Shanghai" }) : Infinity;
  const nextOpenminds = settings.openmindsEnabled
    ? nextScheduledAt({ time: settings.openmindsTime, timeZone: "Asia/Shanghai" }) : Infinity;
  const nextAt = Math.min(nextAgentrouter, nextApikey, nextChatflows, nextXingchi, nextFreegg, nextOmniai, nextQingxiang, nextApifuli, nextOpenminds);
  if (Number.isFinite(nextAt)) await chrome.alarms.create(ALARMS.daily, { when: nextAt });
  const retryAt = Math.min(
    settings.enabled && state.retryAt > Date.now() ? state.retryAt : Infinity,
    settings.apikeyEnabled && state.apikeyRetryAt > Date.now() ? state.apikeyRetryAt : Infinity,
    settings.chatflowsEnabled && state.chatflowsRetryAt > Date.now() ? state.chatflowsRetryAt : Infinity,
    settings.xingchiEnabled && state.xingchiRetryAt > Date.now() ? state.xingchiRetryAt : Infinity,
    settings.freeggEnabled && state.freeggRetryAt > Date.now() ? state.freeggRetryAt : Infinity,
    settings.omniaiEnabled && state.omniaiRetryAt > Date.now() ? state.omniaiRetryAt : Infinity,
    settings.qingxiangEnabled && state.qingxiangRetryAt > Date.now() ? state.qingxiangRetryAt : Infinity,
    settings.apifuliEnabled && state.apifuliRetryAt > Date.now() ? state.apifuliRetryAt : Infinity,
    settings.openmindsEnabled && state.openmindsRetryAt > Date.now() ? state.openmindsRetryAt : Infinity,
    ...accounts.map(account => {
      const accountState = accountStates[account.id] || {};
      const enabled = account.site === "apikey" ? settings.apikeyEnabled
        : account.site === "chatflows" ? settings.chatflowsEnabled
          : account.site === "xingchi" ? settings.xingchiEnabled
            : account.site === "freegg" ? settings.freeggEnabled
              : account.site === "qingxiang" ? settings.qingxiangEnabled
                : account.site === "apifuli" ? settings.apifuliEnabled
                  : account.site === "openminds" ? settings.openmindsEnabled : settings.omniaiEnabled;
      return enabled && accountState.retryAt > Date.now() ? accountState.retryAt : Infinity;
    })
  );
  if (Number.isFinite(retryAt) && !state.run) {
    await chrome.alarms.create(ALARMS.retry, { when: retryAt });
  }
  if (state.run?.stage === "protocol" && !state.run.timeoutSet) {
    state.run.timeoutSet = true;
    await saveState(state);
    await chrome.alarms.create(ALARMS.timeout, { when: state.run.startedAt + RUN_TIMEOUT });
  } else if (state.run?.task !== "agentrouter" && state.run?.stage !== "protocol" && state.run && !state.run.timeoutSet) {
    state.run.timeoutSet = true;
    await saveState(state);
    await chrome.alarms.create(ALARMS.attention, { when: state.run.startedAt + ATTENTION_DELAY });
    await chrome.alarms.create(ALARMS.timeout, { when: state.run.startedAt + RUN_TIMEOUT });
  }
}

async function finish(result, payload = {}) {
  const { settings, state, accounts, accountStates } = await data();
  const run = state.run;
  if (!run) return;
  if (run.stage === "protocol" && ["cancelled", "interrupted"].includes(result.status)) {
    protocolControllers.get(run.id)?.abort();
  }
  const continueSequence = run.stage === "protocol" ? result.status !== "cancelled" : shouldContinueSequence(result);
  const sequence = continueSequence ? state.sequence : null;
  const now = Date.now();
  const taskTimeZone = run.task === "agentrouter" ? settings.timeZone : "Asia/Shanghai";
  const day = clock(now, taskTimeZone).day;
  state.run = null;
  if (!continueSequence) state.sequence = null;
  if (run.stage === "protocol" && run.accountId) {
    const account = accounts.find(item => item.id === run.accountId);
    if (account) {
      const prefix = run.task;
      const current = accountStates[run.accountId] || {};
      const success = ["rewarded", "already_checked_in", "balance_refreshed"].includes(result.status);
      const updated = {
        ...current,
        lastResult: { ...result, at: now },
        lastAttemptAt: now,
        attemptDay: day,
        automaticAttempts: current.automaticAttempts || 0
      };
      if (success) {
        updated.lastSuccessDay = day;
        updated.lastSuccessAt = now;
        updated.retryAt = null;
        updated.blockedDay = null;
      } else {
        const interruptedToday = result.status === "interrupted" && clock(run.startedAt, taskTimeZone).day === day;
        updated.retryAt = result.status === "error" || interruptedToday
          ? (run.automatic && updated.automaticAttempts >= 3 ? null : now + RETRY_DELAY) : null;
        if (["needs_attention", "needs_login", "cancelled", "unavailable"].includes(result.status)) updated.blockedDay = day;
      }
      if (typeof result.balance === "number" && Number.isFinite(result.balance)) {
        updated.balance = {
          value: result.balance,
          delta: typeof result.balanceDelta === "number" && Number.isFinite(result.balanceDelta) ? result.balanceDelta : null,
          amount: typeof result.amount === "number" && Number.isFinite(result.amount) ? result.amount : null,
          at: now
        };
        updated.balanceErrorAt = null;
        updated.balanceError = null;
      } else if (success && (BALANCE_SITES.includes(run.task) || result.balanceError)) {
        updated.balanceErrorAt = now;
        updated.balanceError = result.balanceError || "error";
      }
      accountStates[run.accountId] = updated;
      await chrome.storage.local.set({ accountStates });
    }
  } else if (run.task !== "agentrouter") {
    const prefix = run.task;
    state[`${prefix}LastResult`] = ["freegg", "omniai", "qingxiang", "apifuli", "openminds"].includes(run.task) ? { ...result, at: now }
      : { ...result, at: now, userId: result.userId ?? null };
    if (run.task === "freegg" ? result.status === "page_refreshed" : ["rewarded", "already_checked_in"].includes(result.status)) {
      state[`${prefix}LastSuccessDay`] = day;
      state[`${prefix}LastSuccessAt`] = now;
      state[`${prefix}RetryAt`] = null;
      state[`${prefix}BlockedDay`] = null;
      if (run.task === "xingchi") {
        state.xingchiBalance = { amount: result.amount ?? null, at: now };
        if (typeof result.balance === "number" && Number.isFinite(result.balance)) {
          state.xingchiAccountBalance = { value: result.balance, at: now };
          state.xingchiBalanceErrorAt = null;
        } else {
          state.xingchiBalanceErrorAt = now;
        }
      }
    } else {
      const interruptedToday = result.status === "interrupted" && Number.isFinite(run.startedAt) && clock(run.startedAt, taskTimeZone).day === day;
      state[`${prefix}RetryAt`] = result.status === "error" || interruptedToday ? now + RETRY_DELAY : null;
      if (["needs_attention", "needs_login", "cancelled"].includes(result.status) ||
          (["omniai", "qingxiang", "apifuli", "openminds"].includes(run.task) && result.status === "unavailable")) state[`${prefix}BlockedDay`] = day;
    }
    if (run.task !== "xingchi" && run.task !== "freegg" && typeof result.balance === "number" && Number.isFinite(result.balance)) {
      state[`${prefix}Balance`] = {
        value: result.balance,
        delta: typeof result.balanceDelta === "number" && Number.isFinite(result.balanceDelta) ? result.balanceDelta : null,
        amount: typeof result.amount === "number" && Number.isFinite(result.amount) ? result.amount : null,
        at: now
      };
      if (run.task === "apikey") state.apikeyBalanceErrorAt = null;
    } else if (run.task === "apikey") {
      state.apikeyBalanceErrorAt = now;
    }
  } else {
    state.lastResult = { ...result, at: now, username: safeName(payload.username) };
    if (["rewarded", "logged_in", "unconfirmed"].includes(result.status)) {
      state.lastLoginDay = day;
      state.lastLoginAt = now;
      state.lastUsername = safeName(payload.username);
      state.retryAt = null;
      state.blockedDay = null;
      state.pendingTabId = null;
      // A valid result closes a previous interrupted retry; a confirmed reward
      // ends the day, while the no-reward result can run again on the next day.
      if (state.attemptDay !== day) state.automaticAttempts = 0;
      state.attemptDay = day;
      if (result.status === "rewarded") state.lastRewardAt = now;
      if (state.agentrouterBalance?.userId !== payload.userId) state.agentrouterBalance = null;
      const balance = formatBalance(payload.quota, AGENTROUTER_QUOTA_PER_UNIT, true);
      if (!balance) {
        state.agentrouterBalanceErrorAt = now;
        state.agentrouterBalanceErrorDay = day;
        state.retryAt = state.automaticAttempts < 3 ? now + RETRY_DELAY : null;
        result.message += "；余额读取失败，将稍后重试";
      } else {
        const previous = state.agentrouterBalance?.raw;
        const delta = typeof previous !== "number" ? null : formatBalance(
          payload.quota - previous, AGENTROUTER_QUOTA_PER_UNIT, true
        );
        state.agentrouterBalance = {
          userId: payload.userId,
          raw: payload.quota,
          label: balance.label,
          deltaLabel: delta?.label || null,
          at: now
        };
        state.agentrouterBalanceErrorAt = null;
        state.agentrouterBalanceErrorDay = null;
      }
    } else {
      state.retryAt = result.status === "error" && (!run.automatic || state.automaticAttempts < 3)
        ? now + RETRY_DELAY : null;
      if (["needs_attention", "cancelled"].includes(result.status)) state.blockedDay = day;
      state.pendingTabId = run.tabId;
    }
  }
  const closingTabId = run.tabId;
  await saveState(state);
  await clearRunResources();
  await log(result.status, result.message);
  await badge(["rewarded", "page_refreshed", "balance_refreshed"].includes(result.status) ? "✓" : result.status === "logged_in" ? "OK" : "!",
    ["rewarded", "logged_in", "already_checked_in", "page_refreshed", "balance_refreshed"].includes(result.status) ? "#16836a" : "#b77714");
  await schedule();
  await notify(result.message);
  if (typeof closingTabId === "number" && ["rewarded", "logged_in", "already_checked_in", "page_refreshed"].includes(result.status) && settings.autoClose) {
    await chrome.tabs.remove(closingTabId).catch(() => {});
  }
  if (!continueSequence || run.singleAccount) return;
  if (sequence) {
    await startSequenceNext();
    return;
  }
  await processDueTasks();
}

async function attention() {
  const { state } = await data();
  if (!state.run || state.run.stage === "protocol" || state.run.attentionShown) return;
  state.run.attentionShown = true;
  await saveState(state);
  await badge("!", "#b77714");
  const task = state.run.task;
  const message = task === "openminds" ? "OpenMinds 领取尚未完成，请在任务页面登录或检查领取状态"
    : task === "apifuli" ? "AI福利站签到尚未完成，请在任务页面登录或检查签到状态"
    : task === "qingxiang" ? "轻享站签到尚未完成，请在任务页面登录或检查签到状态"
    : task === "omniai" ? "OmniAI 签到尚未完成，请在任务页面登录或检查签到状态"
    : task === "apikey"
    ? "apikey.casa 签到尚未完成，请打开任务页面检查邮箱登录、人机验证或账号安全提示"
    : task === "chatflows"
      ? "ChatflowsAI 签到尚未完成，请打开任务页面完成登录或检查账号状态"
      : task === "xingchi" ? "星驰 API 签到尚未完成，请在打开的页面登录或检查账号状态"
      : task === "freegg" ? "FreeGG 概览页尚未完成刷新，请在任务页面正常登录或检查验证、页面状态"
      : "Agent Router 登录仍未完成，请检查 GitHub 登录、授权或网络";
  await log("needs_attention", message);
  await notify(message);
}

async function startRun(manual, force = false) {
  const { settings, state } = await data();
  if (state.run) {
    if (manual) await focusTask();
    return { started: false, message: "已有登录任务正在运行" };
  }
  if (manual && state.lastLoginDay === clock(Date.now(), settings.timeZone).day &&
      !agentrouterBalanceNeedsRetry(state, clock(Date.now(), settings.timeZone).day)) {
    return { started: false, message: "Agent Router 今天已处理，跳过本次登录" };
  }
  if (!(manual || force) && !automaticRunDue(settings, state)) return { started: false };
  const now = Date.now();
  const day = clock(now, settings.timeZone).day;
  if (state.attemptDay !== day) {
    state.attemptDay = day;
    state.automaticAttempts = 0;
  }
  if (force || !manual) state.automaticAttempts = (state.automaticAttempts || 0) + 1;
  state.lastAttemptAt = now;
  state.retryAt = null;
  state.pendingTabId = null;
  state.run = { id: crypto.randomUUID(), tabId: null, startedAt: now, stage: "opening", task: "agentrouter", manual, automatic: force || !manual };
  await saveState(state);
  await clearRunResources();
  await badge("…", "#3566df");
  await chrome.alarms.create(ALARMS.timeout, { when: now + RUN_TIMEOUT });
  await log("running", `${manual ? "手动" : "定时"}开始 GitHub 登录`);
  try {
    const tab = await chrome.tabs.create({ url: `${SITE}/login`, active: manual });
    state.run.tabId = tab.id;
    await saveState(state);
    await chrome.alarms.create(ALARMS.attention, { when: now + ATTENTION_DELAY });
    await chrome.alarms.create(ALARMS.timeout, { when: now + RUN_TIMEOUT });
    return { started: true };
  } catch {
    await finish({ status: "error", message: "无法创建任务页面，稍后会重试" });
    return { started: false, message: "无法创建任务页面" };
  }
}

async function startApikeyTask(manual, force = false) {
  const { settings, state } = await data();
  if (state.run) {
    if (manual) await focusTask();
    return { started: false, message: "已有每日任务正在运行" };
  }
  if (manual && state.apikeyLastSuccessDay === clock(Date.now(), "Asia/Shanghai").day) {
    return { started: false, message: "apikey.casa 今天已签到，跳过本次签到" };
  }
  if (!manual && !force && !dailyTaskDue(settings, state, "apikey")) return { started: false };
  const now = Date.now();
  const day = clock(now, "Asia/Shanghai").day;
  if (state.apikeyAttemptDay !== day) { state.apikeyAttemptDay = day; state.apikeyAutomaticAttempts = 0; }
  if (force || !manual) state.apikeyAutomaticAttempts = (state.apikeyAutomaticAttempts || 0) + 1;
  state.apikeyRetryAt = null;
  state.apikeyBlockedDay = null;
  state.pendingTabId = null;
  state.run = { id: crypto.randomUUID(), tabId: null, startedAt: now, stage: "apikey", task: "apikey", manual, automatic: force || !manual, timeoutSet: false };
  await saveState(state);
  await clearRunResources();
  await badge("…", "#3566df");
  await log("apikey_running", `${manual ? "手动" : "定时"}开始 apikey.casa 签到`);
  try {
    const tab = await chrome.tabs.create({ url: `${APIKEY_SITE}/redeem`, active: manual });
    state.run.tabId = tab.id;
    state.run.timeoutSet = true;
    await saveState(state);
    await chrome.alarms.create(ALARMS.attention, { when: now + ATTENTION_DELAY });
    await chrome.alarms.create(ALARMS.timeout, { when: now + RUN_TIMEOUT });
    return { started: true };
  } catch {
    await finish({ status: "error", message: "无法打开 apikey.casa 签到页面，请稍后重试" });
    return { started: false, message: "无法打开 apikey.casa 签到页面" };
  }
}

async function startChatflowsTask(manual, force = false) {
  const { settings, state } = await data();
  if (state.run) {
    if (manual) await focusTask();
    return { started: false, message: "已有每日任务正在运行" };
  }
  if (clock(Date.now(), "Asia/Shanghai").minutes < 12 * 60) {
    return { started: false, message: "ChatflowsAI 每天北京时间 12:00 后才会签到，当前已跳过该站" };
  }
  if (manual && state.chatflowsLastSuccessDay === clock(Date.now(), "Asia/Shanghai").day) {
    return { started: false, message: "ChatflowsAI 今天已签到，跳过本次签到" };
  }
  if (!manual && !force && !dailyTaskDue(settings, state, "chatflows")) return { started: false };
  const now = Date.now();
  const day = clock(now, "Asia/Shanghai").day;
  if (state.chatflowsAttemptDay !== day) { state.chatflowsAttemptDay = day; state.chatflowsAutomaticAttempts = 0; }
  if (force || !manual) state.chatflowsAutomaticAttempts = (state.chatflowsAutomaticAttempts || 0) + 1;
  state.chatflowsRetryAt = null;
  state.chatflowsBlockedDay = null;
  state.pendingTabId = null;
  state.run = { id: crypto.randomUUID(), tabId: null, startedAt: now, stage: "chatflows", task: "chatflows", manual, automatic: force || !manual, timeoutSet: false };
  await saveState(state);
  await clearRunResources();
  await badge("…", "#3566df");
  await log("chatflows_running", `${manual ? "手动" : "定时"}开始 ChatflowsAI 签到`);
  try {
    const tab = await chrome.tabs.create({ url: `${CHATFLOWS_SITE}/checkin/`, active: manual });
    state.run.tabId = tab.id;
    state.run.timeoutSet = true;
    await saveState(state);
    await chrome.alarms.create(ALARMS.attention, { when: now + ATTENTION_DELAY });
    await chrome.alarms.create(ALARMS.timeout, { when: now + RUN_TIMEOUT });
    return { started: true };
  } catch {
    await finish({ status: "error", message: "无法打开 ChatflowsAI 签到页面，请稍后重试" });
    return { started: false, message: "无法打开 ChatflowsAI 签到页面" };
  }
}

async function startXingchiTask(manual, force = false) {
  const { settings, state } = await data();
  if (state.run) {
    if (manual) await focusTask();
    return { started: false, message: "已有每日任务正在运行" };
  }
  if (manual && state.xingchiLastSuccessDay === clock(Date.now(), "Asia/Shanghai").day) {
    return { started: false, message: "星驰 API 今天已签到，跳过本次签到" };
  }
  if (!manual && !force && !dailyTaskDue(settings, state, "xingchi")) return { started: false };
  const now = Date.now();
  const day = clock(now, "Asia/Shanghai").day;
  if (state.xingchiAttemptDay !== day) { state.xingchiAttemptDay = day; state.xingchiAutomaticAttempts = 0; }
  if (force || !manual) state.xingchiAutomaticAttempts = (state.xingchiAutomaticAttempts || 0) + 1;
  state.xingchiRetryAt = null;
  state.xingchiBlockedDay = null;
  state.pendingTabId = null;
  state.run = { id: crypto.randomUUID(), tabId: null, startedAt: now, stage: "xingchi", task: "xingchi", manual, automatic: force || !manual, timeoutSet: false };
  await saveState(state);
  await clearRunResources();
  await badge("…", "#3566df");
  await log("xingchi_running", `${manual ? "手动" : "定时"}开始星驰 API 签到`);
  try {
    const tab = await chrome.tabs.create({ url: `${XINGCHI_SITE}/dashboard`, active: manual });
    state.run.tabId = tab.id;
    state.run.timeoutSet = true;
    await saveState(state);
    await chrome.alarms.create(ALARMS.attention, { when: now + ATTENTION_DELAY });
    await chrome.alarms.create(ALARMS.timeout, { when: now + RUN_TIMEOUT });
    return { started: true };
  } catch {
    await finish({ status: "error", message: "无法打开星驰 API 仪表盘，请稍后重试" });
    return { started: false, message: "无法打开星驰 API 仪表盘" };
  }
}

async function startFreeggTask(manual) {
  const { settings, state } = await data();
  if (state.run) {
    if (manual) await focusTask();
    return { started: false, message: "已有每日任务正在运行" };
  }
  const now = Date.now();
  const day = clock(now, "Asia/Shanghai").day;
  if (state.freeggLastSuccessDay === day) return { started: false, message: "FreeGG 今天已刷新，跳过本次任务" };
  if (!manual && !dailyTaskDue(settings, state, "freegg", now)) return { started: false };
  if (state.freeggAttemptDay !== day) { state.freeggAttemptDay = day; state.freeggAutomaticAttempts = 0; }
  if (!manual) state.freeggAutomaticAttempts = (state.freeggAutomaticAttempts || 0) + 1;
  state.freeggRetryAt = null;
  state.freeggBlockedDay = null;
  state.pendingTabId = null;
  state.run = { id: crypto.randomUUID(), tabId: null, startedAt: now, stage: "freegg", task: "freegg", manual, automatic: !manual, timeoutSet: false };
  await saveState(state);
  await clearRunResources();
  await badge("…", "#3566df");
  await log("freegg_running", `${manual ? "手动" : "定时"}开始刷新 FreeGG 概览页`);
  try {
    const tab = await chrome.tabs.create({ url: `${FREEGG_SITE}/dashboard/overview`, active: manual });
    state.run.tabId = tab.id;
    state.run.timeoutSet = true;
    await saveState(state);
    await chrome.alarms.create(ALARMS.attention, { when: now + ATTENTION_DELAY });
    await chrome.alarms.create(ALARMS.timeout, { when: now + RUN_TIMEOUT });
    return { started: true };
  } catch {
    await finish(resultForTask("freegg", { status: "error" }));
    return { started: false, message: "无法打开 FreeGG 概览页" };
  }
}

async function startOmniaiTask(manual, force = false) {
  const { settings, state } = await data();
  if (state.run) {
    if (manual) await focusTask();
    return { started: false, message: "已有每日任务正在运行" };
  }
  const now = Date.now();
  const day = clock(now, "Asia/Shanghai").day;
  if (state.omniaiLastSuccessDay === day) return { started: false, message: "OmniAI 今天已签到，跳过本次签到" };
  if (!manual && !force && !dailyTaskDue(settings, state, "omniai", now)) return { started: false };
  if (state.omniaiAttemptDay !== day) { state.omniaiAttemptDay = day; state.omniaiAutomaticAttempts = 0; }
  if (force || !manual) state.omniaiAutomaticAttempts = (state.omniaiAutomaticAttempts || 0) + 1;
  state.omniaiRetryAt = null;
  state.omniaiBlockedDay = null;
  state.pendingTabId = null;
  state.run = { id: crypto.randomUUID(), tabId: null, startedAt: now, stage: "omniai", task: "omniai", manual, automatic: force || !manual, timeoutSet: false };
  await saveState(state);
  await clearRunResources();
  await badge("…", "#3566df");
  await log("omniai_running", `${manual ? "手动" : "定时"}开始 OmniAI 签到`);
  try {
    const tab = await chrome.tabs.create({ url: `${OMNIAI_SITE}/checkin/`, active: manual });
    state.run.tabId = tab.id;
    state.run.timeoutSet = true;
    await saveState(state);
    await chrome.alarms.create(ALARMS.attention, { when: now + ATTENTION_DELAY });
    await chrome.alarms.create(ALARMS.timeout, { when: now + RUN_TIMEOUT });
    return { started: true };
  } catch {
    await finish({ status: "error", message: "无法打开 OmniAI 签到页面，请稍后重试" });
    return { started: false, message: "无法打开 OmniAI 签到页面" };
  }
}

async function startQingxiangTask(manual) {
  const { settings, state } = await data();
  if (state.run) return { started: false, message: "已有每日任务正在运行" };
  const now = Date.now();
  const day = clock(now, "Asia/Shanghai").day;
  if (state.qingxiangLastSuccessDay === day) return { started: false, message: "轻享站今天已签到，跳过本次签到" };
  if (!manual && !dailyTaskDue(settings, state, "qingxiang", now)) return { started: false };
  if (state.qingxiangAttemptDay !== day) { state.qingxiangAttemptDay = day; state.qingxiangAutomaticAttempts = 0; }
  if (!manual) state.qingxiangAutomaticAttempts = (state.qingxiangAutomaticAttempts || 0) + 1;
  state.qingxiangRetryAt = null;
  state.qingxiangBlockedDay = null;
  state.pendingTabId = null;
  state.run = { id: crypto.randomUUID(), tabId: null, startedAt: now, stage: "qingxiang", task: "qingxiang", manual, automatic: !manual, timeoutSet: false };
  await saveState(state);
  await clearRunResources();
  await badge("…", "#3566df");
  await log("qingxiang_running", `${manual ? "手动" : "定时"}开始轻享站签到`);
  try {
    const tab = await chrome.tabs.create({ url: `${QINGXIANG_SITE}/check-in`, active: manual });
    state.run.tabId = tab.id;
    state.run.timeoutSet = true;
    await saveState(state);
    await chrome.alarms.create(ALARMS.attention, { when: now + ATTENTION_DELAY });
    await chrome.alarms.create(ALARMS.timeout, { when: now + RUN_TIMEOUT });
    return { started: true };
  } catch {
    await finish({ status: "error", message: "无法打开轻享站签到页面，请稍后重试" });
    return { started: false, message: "无法打开轻享站签到页面" };
  }
}

async function startApifuliTask(manual) {
  const { settings, state } = await data();
  if (state.run) return { started: false, message: "已有每日任务正在运行" };
  const now = Date.now();
  const day = clock(now, "Asia/Shanghai").day;
  if (state.apifuliLastSuccessDay === day) return { started: false, message: "AI福利站今天已签到，跳过本次签到" };
  if (!manual && !dailyTaskDue(settings, state, "apifuli", now)) return { started: false };
  if (state.apifuliAttemptDay !== day) { state.apifuliAttemptDay = day; state.apifuliAutomaticAttempts = 0; }
  if (!manual) state.apifuliAutomaticAttempts = (state.apifuliAutomaticAttempts || 0) + 1;
  state.apifuliRetryAt = null;
  state.apifuliBlockedDay = null;
  state.pendingTabId = null;
  state.run = { id: crypto.randomUUID(), tabId: null, startedAt: now, stage: "apifuli", task: "apifuli", manual, automatic: !manual, timeoutSet: false };
  await saveState(state);
  await clearRunResources();
  await badge("…", "#3566df");
  await log("apifuli_running", `${manual ? "手动" : "定时"}开始 AI福利站签到`);
  try {
    const tab = await chrome.tabs.create({ url: `${APIFULI_SITE}/checkin`, active: manual });
    state.run.tabId = tab.id;
    state.run.timeoutSet = true;
    await saveState(state);
    await chrome.alarms.create(ALARMS.attention, { when: now + ATTENTION_DELAY });
    await chrome.alarms.create(ALARMS.timeout, { when: now + RUN_TIMEOUT });
    return { started: true };
  } catch {
    await finish({ status: "error", message: "无法打开 AI福利站签到页面，请稍后重试" });
    return { started: false, message: "无法打开 AI福利站签到页面" };
  }
}

async function startOpenmindsTask(manual) {
  const { settings, state } = await data();
  if (state.run) return { started: false, message: "已有每日任务正在运行" };
  const now = Date.now();
  const day = clock(now, "Asia/Shanghai").day;
  if (state.openmindsLastSuccessDay === day) return { started: false, message: "OpenMinds 今天已领取，跳过本次签到" };
  if (!manual && !dailyTaskDue(settings, state, "openminds", now)) return { started: false };
  if (state.openmindsAttemptDay !== day) { state.openmindsAttemptDay = day; state.openmindsAutomaticAttempts = 0; }
  if (!manual) state.openmindsAutomaticAttempts = (state.openmindsAutomaticAttempts || 0) + 1;
  state.openmindsRetryAt = null;
  state.openmindsBlockedDay = null;
  state.pendingTabId = null;
  state.run = { id: crypto.randomUUID(), tabId: null, startedAt: now, stage: "openminds", task: "openminds", manual, automatic: !manual, timeoutSet: false };
  await saveState(state);
  await clearRunResources();
  await badge("…", "#3566df");
  await log("openminds_running", `${manual ? "手动" : "定时"}开始 OpenMinds 每日领取`);
  try {
    const tab = await chrome.tabs.create({ url: `${OPENMINDS_SITE}/custom/claim`, active: manual });
    state.run.tabId = tab.id;
    state.run.timeoutSet = true;
    await saveState(state);
    await chrome.alarms.create(ALARMS.attention, { when: now + ATTENTION_DELAY });
    await chrome.alarms.create(ALARMS.timeout, { when: now + RUN_TIMEOUT });
    return { started: true };
  } catch {
    await finish({ status: "error", message: "无法打开 OpenMinds 领取页面，请稍后重试" });
    return { started: false, message: "无法打开 OpenMinds 领取页面" };
  }
}

function protocolSiteOrigin(site) {
  return site === "apikey" ? APIKEY_SITE
    : site === "chatflows" ? CHATFLOWS_SITE
      : site === "xingchi" ? XINGCHI_SITE : site === "freegg" ? FREEGG_SITE
        : site === "omniai" ? OMNIAI_SITE : site === "qingxiang" ? QINGXIANG_SITE : site === "apifuli" ? APIFULI_SITE
          : site === "openminds" ? OPENMINDS_SITE : null;
}

function protocolSiteName(site) {
  return site === "apikey" ? "apikey.casa" : site === "chatflows" ? "ChatflowsAI"
    : site === "xingchi" ? "星驰 API" : site === "freegg" ? "FreeGG" : site === "qingxiang" ? "轻享站" : site === "apifuli" ? "AI福利站"
      : site === "openminds" ? "OpenMinds" : "OmniAI";
}

function accountDisplayName(message) {
  const name = safeName(message.name).trim();
  return name;
}

async function activeAccountTab(site) {
  let tabs;
  try { tabs = await chrome.tabs.query({ active: true, lastFocusedWindow: true }); }
  catch { throw new AccountActionError("请先打开并激活该站点的已登录页面"); }
  const tab = tabs.find(item => {
    try { return new URL(item.url).origin === protocolSiteOrigin(site); } catch { return false; }
  });
  if (!tab || typeof tab.id !== "number" || tab.pendingUrl) {
    throw new AccountActionError(`请先打开并激活 ${protocolSiteName(site)} 的已登录页面`);
  }
  return tab;
}

function capturedSession(captured) {
  const validToken = value => typeof value === "string" && value.length >= 20 && value.length <= 8192;
  if (!validToken(captured?.token)) {
    throw new AccountActionError("未能从当前页面读取有效登录状态，请确认已登录并重新加载页面");
  }
  return { token: captured.token,
    ...(validToken(captured.refreshToken) ? { refreshToken: captured.refreshToken } : {}),
    ...(Number.isFinite(captured.expiresAt) && captured.expiresAt > 0 ? { expiresAt: captured.expiresAt } : {}) };
}

async function saveProtocolAccount(site, name, session, metadata, extra = {}) {
  const { accounts, accountStates } = await data();
  if (accounts.some(account => account.site === site && account.token === session.token)) {
    throw new AccountActionError("这个登录账号已经添加过了");
  }
  if (metadata.externalId && accounts.some(account => account.site === site && account.externalId === metadata.externalId)) {
    throw new AccountActionError(site === "freegg" ? "这个登录账号已经添加过了；更新登录状态请先移除旧账号"
      : "这个登录账号已经添加过了，请在原账号记录点击“更新登录”");
  }
  const account = {
    id: crypto.randomUUID(), site, name: name || metadata.identityLabel, nameSource: name ? "custom" : "website",
    ...session, createdAt: Date.now(), sessionUpdatedAt: Date.now(), identityCheckedAt: Date.now(),
    ...(metadata.externalId ? { externalId: metadata.externalId } : {}),
    ...(metadata.identityLabel ? { identityLabel: safeName(metadata.identityLabel) } : {})
  };
  if (typeof metadata.balance === "number") {
    accountStates[account.id] = { balance: { value: metadata.balance, at: Date.now() }, balanceErrorAt: null };
  }
  await chrome.storage.local.set({ accounts: [...accounts, account], accountStates, ...extra });
  await schedule();
  return { ok: true };
}

async function addProtocolAccount(message) {
  const site = message.site;
  if (!PROTOCOL_SITES.includes(site) || site === "freegg") throw new AccountActionError("该站点暂不支持此添加方式");
  const name = accountDisplayName(message);
  const { session, metadata } = await captureAndValidateProtocolSession(site);
  return saveProtocolAccount(site, name, session, metadata);
}

async function captureAndValidateProtocolSession(site) {
  const tab = await activeAccountTab(site);
  let captured;
  try { captured = await chrome.tabs.sendMessage(tab.id, { type: "CAPTURE_PROTOCOL_ACCOUNT_TOKEN", site }); } catch {}
  let session = capturedSession(captured);
  let metadata;
  try { metadata = await validateProtocolAccount(site, session.token); }
  catch (error) {
    if (error.code !== "needs_login") throw new AccountActionError(error.message);
    const results = await chrome.scripting.executeScript({
      target: { tabId: tab.id, frameIds: [0] }, world: "MAIN", func: refreshProtocolSession,
      args: [{ site, ...session, page: true }]
    });
    const refreshed = results.find(result => result.frameId === 0)?.result;
    if (refreshed?.status !== "refreshed") throw new AccountActionError(error.message);
    session = capturedSession(refreshed);
    try { metadata = await validateProtocolAccount(site, session.token); }
    catch (validationError) { throw new AccountActionError(validationError.message); }
  }
  return { session, metadata, capturedToken: captured.token };
}

async function updateProtocolAccountLogin(message) {
  const { accounts, state, accountStates } = await data();
  const account = accounts.find(item => item.id === message.accountId);
  if (!account || account.site === "freegg") throw new AccountActionError("找不到可更新登录的签到账号");
  if (state.run?.accountId === account.id || accountSessionQueues.has(account.id)) {
    throw new AccountActionError("账号任务正在进行，结束后再更新登录");
  }
  const { session, metadata, capturedToken } = await captureAndValidateProtocolSession(account.site);
  let expectedExternalId = account.externalId;
  if (!expectedExternalId && capturedToken !== account.token) {
    try { expectedExternalId = (await validateProtocolAccount(account.site, account.token)).externalId; }
    catch (error) {
      if (error.code !== "needs_login") throw new AccountActionError(error.message);
      throw new AccountActionError("旧账号记录缺少身份信息，原登录也已失效，无法确认是同一账号；请移除这条记录后重新添加");
    }
  }
  if (expectedExternalId && expectedExternalId !== metadata.externalId) {
    throw new AccountActionError("当前网站账号与这条记录不一致，请切换到对应账号后更新登录");
  }
  if (accounts.some(item => item.id !== account.id && item.site === account.site &&
      (item.externalId === metadata.externalId || item.token === session.token))) {
    throw new AccountActionError("这个网站账号已经保存在另一条记录中");
  }
  delete account.refreshToken;
  delete account.expiresAt;
  Object.assign(account, session, { externalId: metadata.externalId, identityLabel: safeName(metadata.identityLabel),
    sessionUpdatedAt: Date.now(), identityCheckedAt: Date.now(), identityError: null });
  if (account.nameSource === "website") account.name = account.identityLabel;
  const current = accountStates[account.id] || {};
  Object.assign(current, { blockedDay: null, retryAt: null, attemptDay: null, automaticAttempts: 0 });
  if (current.lastResult?.status === "needs_login") {
    current.lastResult = { status: "logged_in", message: "登录已更新，请重新执行签到", at: Date.now() };
  }
  if (typeof metadata.balance === "number") {
    current.balance = { value: metadata.balance, at: Date.now() };
    current.balanceErrorAt = null;
    current.balanceError = null;
  }
  accountStates[account.id] = current;
  await chrome.storage.local.set({ accounts, accountStates });
  await schedule();
  return { ok: true };
}

async function addFreeggAccount(message) {
  if (addingFreeggAccount) throw new AccountActionError("正在为 FreeGG 账号授权，请先在网站完成当前验证");
  addingFreeggAccount = true;
  try {
    const name = accountDisplayName(message);
    const tab = await activeAccountTab("freegg");
    const { accounts } = await data();
    const stored = await chrome.storage.local.get(["freeggPendingAuthorizations"]);
    const pending = stored.freeggPendingAuthorizations || {};
    let captured;
    try {
      const results = await chrome.scripting.executeScript({
        target: { tabId: tab.id, frameIds: [0] }, world: "MAIN", func: authorizeFreeggAccount,
        args: [{ name: name || "当前账号", existingIds: accounts.filter(account => account.site === "freegg").map(account => account.externalId),
          pendingIds: Object.keys(pending) }]
      });
      captured = results.find(result => result.frameId === 0)?.result;
    } catch { throw new AccountActionError("无法连接 FreeGG 当前页面，请刷新已登录页面后重新添加"); }
    if (captured?.error) {
      const errors = {
        wrong_page: "请先打开并激活 FreeGG 的已登录页面",
        page_changed: "FreeGG 页面尚未就绪或已更新，请刷新页面后重试；仍失败请反馈版本适配问题",
        needs_login: "请先在 FreeGG 网站完成登录，再添加账号",
        duplicate: "这个登录账号已经添加过了；更新登录状态请先移除旧账号",
        account_changed: "FreeGG 登录账号发生变化，请确认当前账号后重新添加",
        token_limit: "FreeGG 面板授权数量已满，请在网站安全设置中清理不用的授权后重试",
        cancelled: "已取消 FreeGG 账号授权，可重新点击添加账号",
        timeout: "FreeGG 账号授权等待超时，请重新添加并在网站完成安全验证"
      };
      throw new AccountActionError(errors[captured.error] || "FreeGG 授权未完成，请检查网站登录、安全验证及网络后重新添加");
    }
    const externalId = captured?.externalId;
    const token = captured?.reuse ? pending[externalId] : captured?.token;
    if (typeof externalId !== "string" || !/^[1-9]\d*$/.test(externalId) ||
        typeof token !== "string" || token.length < 20 || token.length > 8192) {
      throw new AccountActionError("未能读取 FreeGG 当前账号授权，请刷新已登录页面后重新添加");
    }
    // Keep an unvalidated new grant out of account snapshots. A network failure
    // can then be retried without creating another website access token.
    pending[externalId] = token;
    await chrome.storage.local.set({ freeggPendingAuthorizations: pending });
    let metadata;
    try { metadata = await validateProtocolAccount("freegg", token); }
    catch (error) {
      if (error.code === "needs_login") {
        delete pending[externalId];
        await chrome.storage.local.set({ freeggPendingAuthorizations: pending });
      }
      throw new AccountActionError(error.message);
    }
    if (metadata.externalId !== externalId) {
      delete pending[externalId];
      await chrome.storage.local.set({ freeggPendingAuthorizations: pending });
      throw new AccountActionError("FreeGG 返回的账号与当前授权账号不一致，请重新登录后添加");
    }
    delete pending[externalId];
    return await serial(() => saveProtocolAccount("freegg", name, { token }, metadata, { freeggPendingAuthorizations: pending }));
  } finally {
    addingFreeggAccount = false;
  }
}

async function removeProtocolAccount(message) {
  const { state, accounts, accountStates } = await data();
  const accountId = message.accountId;
  if (state.run?.accountId === accountId) throw new AccountActionError("账号签到正在进行，结束后再删除");
  const nextAccounts = accounts.filter(account => account.id !== accountId);
  if (nextAccounts.length === accounts.length) throw new AccountActionError("找不到这个签到账号");
  delete accountStates[accountId];
  await chrome.storage.local.set({ accounts: nextAccounts, accountStates });
  await schedule();
  return { ok: true };
}

async function refreshProtocolBalances(message) {
  const site = message.site;
  if (!BALANCE_SITES.includes(site)) throw new AccountActionError("该站点暂不支持独立刷新余额");
  if (refreshingBalanceSites.has(site)) throw new AccountActionError(`${protocolSiteName(site)} 正在刷新余额，请稍候`);
  refreshingBalanceSites.add(site);
  try {
    const { accounts } = await data();
    const selected = accounts.filter(account => account.site === site);
    if (!selected.length) throw new AccountActionError("请先添加要查询余额的账号");
    let refreshed = 0;
    let checked = 0;
    for (const account of selected) {
      const current = await data();
      if (!current.accounts.some(item => item.id === account.id && item.token === account.token)) continue;
      const startedAt = Date.now();
      const { result, account: activeAccount } = await withProtocolAccountSession(account.id, current =>
        readProtocolAccountBalance(site, current.token, fetch, { expectedExternalId: current.externalId }));
      const receivedAt = Date.now();
      const retained = await serial(async () => {
        const latest = await data();
        if (!activeAccount || !latest.accounts.some(item => item.id === account.id && item.token === activeAccount.token)) return false;
        const state = latest.accountStates[account.id] || {};
        // A check-in can have recorded a newer balance while this GET waited.
        if (state.balance?.at > startedAt || state.balanceErrorAt > startedAt) return false;
        if (result.status === "balance_refreshed") {
          state.balance = { value: result.balance, at: receivedAt };
          state.balanceErrorAt = null;
          state.balanceError = null;
        } else {
          state.balanceErrorAt = receivedAt;
          state.balanceError = result.status;
        }
        latest.accountStates[account.id] = state;
        await chrome.storage.local.set({ accountStates: latest.accountStates });
        return true;
      });
      if (retained) {
        checked++;
        if (result.status === "balance_refreshed") refreshed++;
      }
    }
    return { ok: true, message: checked
      ? `${protocolSiteName(site)} 已刷新 ${refreshed}/${checked} 个账号余额${refreshed < checked ? "，其余账号请查看提示" : ""}`
      : `${protocolSiteName(site)} 余额刷新已结束` };
  } finally {
    refreshingBalanceSites.delete(site);
  }
}

async function refreshProtocolAccountNames() {
  if (refreshingAccountNames) return refreshingAccountNames;
  refreshingAccountNames = (async () => {
    const { accounts } = await data();
    for (const account of accounts) {
      if (!PROTOCOL_SITES.includes(account.site) || Date.now() - (account.identityCheckedAt || 0) < 60 * 60 * 1000) continue;
      const { result, account: activeAccount } = await withProtocolAccountSession(account.id, current =>
        readProtocolAccountIdentity(current.site, current.token, fetch, { expectedExternalId: current.externalId }));
      await serial(async () => {
        if (!activeAccount || result.status === "cancelled") return;
        const latest = await data();
        const saved = latest.accounts.find(item => item.id === account.id && item.token === activeAccount.token);
        if (!saved) return;
        saved.identityCheckedAt = Date.now();
        saved.identityError = result.status === "identity_verified" ? null : result.status;
        if (result.status === "identity_verified") {
          saved.externalId = result.externalId;
          saved.identityLabel = result.identityLabel;
          if (saved.nameSource === "website") saved.name = result.identityLabel;
        }
        await chrome.storage.local.set({ accounts: latest.accounts });
      });
    }
    return { ok: true };
  })();
  try { return await refreshingAccountNames; }
  finally { refreshingAccountNames = null; }
}

async function startSingleProtocolAccount(accountId) {
  const { state, accounts, accountStates } = await data();
  if (state.run || state.sequence) return { started: false, message: "已有每日任务正在运行，请结束后再操作单个账号" };
  const account = accounts.find(item => item.id === accountId && PROTOCOL_SITES.includes(item.site));
  if (!account) throw new AccountActionError("找不到这个签到账号");
  if (account.site === "chatflows" && clock(Date.now(), "Asia/Shanghai").minutes < 12 * 60) {
    return { started: false, message: "ChatflowsAI 每天北京时间 12:00 后才会签到，当前已跳过该站" };
  }
  if (account.site !== "freegg" && accountStates[accountId]?.lastSuccessDay === clock(Date.now(), "Asia/Shanghai").day) {
    return { started: false, message: `${protocolSiteName(account.site)} · ${account.identityLabel || account.name} 今日已签到` };
  }
  return startProtocolAccount(accountId, true, true);
}

async function startProtocolAccount(accountId, manual, singleAccount = false) {
  const { settings, state, accounts, accountStates } = await data();
  if (state.run) return { started: false, message: "已有每日任务正在运行" };
  const account = accounts.find(item => item.id === accountId);
  if (!account || !PROTOCOL_SITES.includes(account.site)) return { started: false };
  if (!manual && !dailyTaskDue(settings, protocolDueState(accountStates[accountId] || {}, account.site), account.site)) return { started: false };
  const now = Date.now();
  const day = clock(now, "Asia/Shanghai").day;
  const current = accountStates[accountId] || {};
  const previousAttempts = current.attemptDay === day ? current.automaticAttempts || 0 : 0;
  const automaticAttempts = previousAttempts + (manual ? 0 : 1);
  accountStates[accountId] = { ...current, attemptDay: day, automaticAttempts, retryAt: null, blockedDay: null };
  const runId = crypto.randomUUID();
  const controller = new AbortController();
  protocolControllers.set(runId, controller);
  state.run = { id: runId, task: account.site, accountId, startedAt: now, manual, automatic: !manual, stage: "protocol", singleAccount };
  await chrome.storage.local.set({ accountStates, state });
  await clearRunResources();
  await badge("…", "#3566df");
  await chrome.alarms.create(ALARMS.timeout, { when: now + RUN_TIMEOUT });
  const message = `${manual ? "手动" : "定时"}开始 ${protocolSiteName(account.site)} · ${account.name}${account.site === "freegg" ? " · 刷新余额" : ""}`;
  await log("protocol_running", message);
  void executeProtocolAccount(runId, account, controller);
  return { started: true };
}

async function executeProtocolAccount(runId, account, controller) {
  try {
    const { result } = await withProtocolAccountSession(account.id, current => runProtocolCheckin(current.site, current.token, fetch, {
      expectedExternalId: current.externalId,
      signal: controller.signal
    }), controller.signal);
    await serial(async () => {
      const { state } = await data();
      if (state.run?.id !== runId || state.run.stage !== "protocol" || state.run.accountId !== account.id) return;
      await finish(protocolResultForAccount(account.site, result));
    });
    if (await data().then(({ state }) => Boolean(state.sequence))) await processSequenceNext();
  } catch {
    await serial(async () => {
      const { state } = await data();
      if (state.run?.id !== runId || state.run.stage !== "protocol" || state.run.accountId !== account.id) return;
      await finish(protocolResultForAccount(account.site, { status: "error" }));
    });
  } finally {
    protocolControllers.delete(runId);
  }
}

async function renewProtocolAccountSession(account, signal) {
  let tabs = [];
  try { tabs = await chrome.tabs.query({ url: `${protocolSiteOrigin(account.site)}/*` }); } catch {}
  for (const tab of tabs) {
    try {
      if (new URL(tab.url).origin !== protocolSiteOrigin(account.site) || tab.pendingUrl) continue;
      const results = await chrome.scripting.executeScript({
        target: { tabId: tab.id, frameIds: [0] }, world: "MAIN", func: refreshProtocolSession,
        args: [{ site: account.site, token: account.token, refreshToken: account.refreshToken,
          externalId: account.externalId, page: true }]
      });
      const result = results.find(item => item.frameId === 0)?.result;
      if (result && result.status !== "unavailable") return result;
    } catch {}
  }
  return refreshProtocolSession(account, { signal });
}

async function inProtocolAccountQueue(accountId, operation) {
  const previous = accountSessionQueues.get(accountId) || Promise.resolve();
  const work = previous.catch(() => {}).then(operation);
  accountSessionQueues.set(accountId, work);
  try { return await work; }
  finally { if (accountSessionQueues.get(accountId) === work) accountSessionQueues.delete(accountId); }
}

async function withProtocolAccountSession(accountId, operation, signal) {
  return inProtocolAccountQueue(accountId, async () => {
    let account = (await data()).accounts.find(item => item.id === accountId);
    if (!account || signal?.aborted) return { account, result: { status: "cancelled" } };
    let result = await operation(account);
    if (account.site !== "freegg" && (result.status === "needs_login" || result.balanceError === "needs_login")) {
      const renewed = await renewProtocolAccountSession(account, signal);
      if (renewed.status !== "refreshed") return { account, result: result.balanceError
        ? { ...result, balanceError: renewed.status } : { status: renewed.status } };
      const session = capturedSession(renewed);
      const saved = await serial(async () => {
        const { accounts, accountStates } = await data();
        const current = accounts.find(item => item.id === accountId && item.token === account.token && item.refreshToken === account.refreshToken);
        if (!current) return null;
        delete current.refreshToken;
        delete current.expiresAt;
        Object.assign(current, session, { sessionUpdatedAt: Date.now() });
        await chrome.storage.local.set({ accounts, accountStates });
        return current;
      });
      if (!saved || signal?.aborted) return { account: saved, result: { status: "cancelled" } };
      account = saved;
      if (result.balanceError) {
        const balance = await readProtocolAccountBalance(account.site, account.token, fetch, { expectedExternalId: account.externalId, signal });
        if (balance.status === "balance_refreshed") {
          delete result.balanceError;
          result.balance = balance.balance;
          result.externalId = balance.externalId;
        } else result.balanceError = balance.status;
      } else result = await operation(account);
    }
    if (["identity_verified", "balance_refreshed", "rewarded", "already_checked_in"].includes(result.status) && result.balanceError !== "needs_login") {
      await serial(async () => {
        const { accounts, accountStates } = await data();
        const current = accounts.find(item => item.id === accountId && item.token === account.token);
        if (!current) return;
        const state = accountStates[accountId];
        if (current.identityError !== "needs_login" && state?.lastResult?.status !== "needs_login" && state?.balanceError !== "needs_login") return;
        if (current.identityError === "needs_login") current.identityError = null;
        restoreProtocolLoginState(state);
        await chrome.storage.local.set({ accounts, accountStates });
      });
    }
    return { account, result };
  });
}

async function syncProtocolAccountSession(message, sender) {
  const site = message.site;
  if (!PROTOCOL_SITES.includes(site) || site === "freegg" || sender.id !== chrome.runtime.id || sender.frameId !== 0 || !sender.tab) return {};
  try {
    if (new URL(sender.url).origin !== protocolSiteOrigin(site) ||
        new URL(sender.tab.url).origin !== protocolSiteOrigin(site) || sender.tab.pendingUrl) return {};
  } catch { return {}; }
  let session;
  try { session = capturedSession(message); } catch { return {}; }
  if (!session.refreshToken || !session.expiresAt || !/^[1-9]\d*$/.test(message.externalId)) return {};
  const observedAt = Number.isFinite(message.observedAt) ? message.observedAt : Date.now();
  const { accounts } = await data();
  const account = accounts.find(item => item.site === site && (item.externalId === message.externalId || item.token === session.token));
  if (!account) return { ok: true };
  return inProtocolAccountQueue(account.id, async () => {
    const current = (await data()).accounts.find(item => item.id === account.id);
    const laterExpiry = current?.expiresAt && session.expiresAt > current.expiresAt;
    if (!current || (current.expiresAt && session.expiresAt < current.expiresAt) ||
        (!laterExpiry && current.sessionUpdatedAt && observedAt < current.sessionUpdatedAt) ||
        (current.token === session.token && current.refreshToken === session.refreshToken)) return { ok: true };
    let metadata;
    try { metadata = await validateProtocolAccount(site, session.token); } catch { return { ok: false }; }
    if (metadata.externalId !== message.externalId || (current.externalId && metadata.externalId !== current.externalId)) return {};
    return serial(async () => {
      const latest = await data();
      const saved = latest.accounts.find(item => item.id === account.id && item.token === current.token && item.refreshToken === current.refreshToken);
      if (!saved) return { ok: true };
      // Order queued snapshots by observation, not by the end of identity verification.
      Object.assign(saved, session, { externalId: metadata.externalId, identityLabel: safeName(metadata.identityLabel),
        sessionUpdatedAt: observedAt, identityCheckedAt: Date.now(), identityError: null });
      if (saved.nameSource === "website") saved.name = saved.identityLabel;
      restoreProtocolLoginState(latest.accountStates[saved.id]);
      await chrome.storage.local.set({ accounts: latest.accounts, accountStates: latest.accountStates });
      return { ok: true };
    });
  });
}

function restoreProtocolLoginState(state) {
  if (state?.balanceError === "needs_login") {
    state.balanceError = null;
    state.balanceErrorAt = null;
  }
  if (state?.lastResult?.status === "needs_login") {
    Object.assign(state, { blockedDay: null, retryAt: null,
      lastResult: { status: "logged_in", message: "登录已恢复，可继续签到", at: Date.now() } });
  }
}

function protocolDueState(accountState, site) {
  return {
    [`${site}LastSuccessDay`]: accountState.lastSuccessDay,
    [`${site}BlockedDay`]: accountState.blockedDay,
    [`${site}AttemptDay`]: accountState.attemptDay,
    [`${site}AutomaticAttempts`]: accountState.automaticAttempts,
    [`${site}RetryAt`]: accountState.retryAt
  };
}

function protocolResultForAccount(site, result) {
  if (site === "freegg" && result.status === "balance_refreshed") {
    return { status: "balance_refreshed", message: "FreeGG 账号余额已刷新", balance: result.balance };
  }
  if (site === "openminds" && result.status === "unavailable" && result.reason === "balance_full") {
    return resultForTask(site, result);
  }
  if (result.status === "unavailable") {
    return { status: "unavailable", message: `${protocolSiteName(site)} 当前暂不可签到` };
  }
  const taskResult = resultForTask(site, result);
  if (["error", "needs_login", "needs_attention", "cancelled"].includes(result.balanceError)) taskResult.balanceError = result.balanceError;
  if (result.status === "error") taskResult.message = site === "freegg" ? "FreeGG 余额读取失败，请检查登录授权或稍后刷新"
    : `${protocolSiteName(site)} 签到结果未确认，请检查网络或稍后重试`;
  if (result.status === "needs_login") taskResult.message = site === "freegg" ? "FreeGG 登录授权已失效，请移除旧账号，在 FreeGG 登录后重新添加"
    : `${protocolSiteName(site)} 登录授权已失效，请登录对应账号后点击“更新登录”`;
  if (result.status === "needs_attention") taskResult.message = site === "freegg" ? "FreeGG 登录授权或站点验证需要处理"
    : `${protocolSiteName(site)} 需要人工验证，请完成站点验证后重试`;
  return taskResult;
}

async function focusTask() {
  const { state } = await data();
  const tabId = state.run?.tabId ?? state.pendingTabId;
  if (typeof tabId !== "number") return { found: false };
  try {
    const tab = await chrome.tabs.update(tabId, { active: true });
    await chrome.windows.update(tab.windowId, { focused: true });
    return { found: true };
  } catch {
    return { found: false };
  }
}

function isTaskSender(sender, run) {
  if (!run || sender.tab?.id !== run.tabId || sender.frameId !== 0) return false;
  const expectedOrigins = run.task === "apikey" ? [APIKEY_SITE]
    : run.task === "chatflows" ? [CHATFLOWS_SITE]
      : run.task === "xingchi" ? [XINGCHI_SITE, XINGCHI_API]
        : run.task === "freegg" ? [FREEGG_SITE]
          : run.task === "omniai" ? [OMNIAI_SITE] : run.task === "qingxiang" ? [QINGXIANG_SITE]
            : run.task === "apifuli" ? [APIFULI_SITE] : run.task === "openminds" ? [OPENMINDS_SITE] : [SITE];
  try { return expectedOrigins.includes(new URL(sender.url).origin); } catch { return false; }
}

function isOmniaiCheckinUrl(value) {
  try {
    const url = new URL(value);
    return url.origin === OMNIAI_SITE && /^\/checkin\/?$/.test(url.pathname);
  } catch {
    return false;
  }
}

function isQingxiangTaskUrl(value, allowLogin = false) {
  try {
    const url = new URL(value);
    return url.origin === QINGXIANG_SITE && (/^\/check-in\/?$/.test(url.pathname) || (allowLogin && /^\/login\/?$/.test(url.pathname)));
  } catch { return false; }
}

async function startSequenceNext() {
  const { settings, state, accounts, accountStates } = await data();
  const sequence = state.sequence;
  if (!sequence || state.run) return { started: false };
  const remaining = [...sequence.tasks];
  while (remaining.length) {
    const entry = remaining.shift();
    const task = typeof entry === "string" ? entry : entry.task;
    const accountId = typeof entry === "string" ? null : entry.accountId;
    if (accountId && !accounts.some(account => account.id === accountId)) continue;
    if (accountId && accountStates[accountId]?.lastSuccessDay === clock(Date.now(), "Asia/Shanghai").day) continue;
    if (task === "agentrouter" && state.lastLoginDay === clock(Date.now(), settings.timeZone).day &&
        !agentrouterBalanceNeedsRetry(state, clock(Date.now(), settings.timeZone).day)) continue;
    if (!accountId && task === "apikey" && state.apikeyLastSuccessDay === clock(Date.now(), "Asia/Shanghai").day) continue;
    if (!accountId && task === "chatflows" && state.chatflowsLastSuccessDay === clock(Date.now(), "Asia/Shanghai").day) continue;
    if (!accountId && task === "xingchi" && ((!sequence.manual && !settings.xingchiEnabled) ||
        state.xingchiLastSuccessDay === clock(Date.now(), "Asia/Shanghai").day)) continue;
    if (!accountId && task === "freegg" && ((!sequence.manual && !settings.freeggEnabled) ||
        state.freeggLastSuccessDay === clock(Date.now(), "Asia/Shanghai").day)) continue;
    if (!accountId && task === "omniai" && ((!sequence.manual && !settings.omniaiEnabled) ||
        state.omniaiLastSuccessDay === clock(Date.now(), "Asia/Shanghai").day)) continue;
    if (!accountId && task === "qingxiang" && ((!sequence.manual && !settings.qingxiangEnabled) ||
        state.qingxiangLastSuccessDay === clock(Date.now(), "Asia/Shanghai").day)) continue;
    if (!accountId && task === "apifuli" && ((!sequence.manual && !settings.apifuliEnabled) ||
        state.apifuliLastSuccessDay === clock(Date.now(), "Asia/Shanghai").day)) continue;
    if (!accountId && task === "openminds" && ((!sequence.manual && !settings.openmindsEnabled) ||
        state.openmindsLastSuccessDay === clock(Date.now(), "Asia/Shanghai").day)) continue;
    if (accountId && !sequence.manual && !dailyTaskDue(settings,
      protocolDueState(accountStates[accountId] || {}, task), task)) continue;
    state.sequence = {
      ...sequence,
      tasks: remaining,
      current: task,
      currentAccountId: accountId,
      currentStep: sequence.total - remaining.length
    };
    await saveState(state);
    if (accountId) return startProtocolAccount(accountId, sequence.manual);
    if (task === "agentrouter") return startRun(sequence.manual);
    if (task === "apikey") return startApikeyTask(sequence.manual);
    if (task === "chatflows") return startChatflowsTask(sequence.manual);
    if (task === "xingchi") return startXingchiTask(sequence.manual);
    if (task === "freegg") return startFreeggTask(sequence.manual);
    if (task === "omniai") return startOmniaiTask(sequence.manual);
    if (task === "qingxiang") return startQingxiangTask(sequence.manual);
    if (task === "apifuli") return startApifuliTask(sequence.manual);
    if (task === "openminds") return startOpenmindsTask(sequence.manual);
  }
  state.sequence = null;
  await saveState(state);
  await schedule();
  return { started: false, message: "本次顺序任务已完成，或剩余站点今天已处理" };
}

async function startSequence(manual) {
  const { settings, state, accounts, accountStates } = await data();
  if (state.run) {
    if (manual) await focusTask();
    return { started: false, message: "已有每日任务正在运行" };
  }
  const tasks = pendingTaskSequence(settings, state, Date.now(), { manual, accounts, accountStates });
  if (!tasks.length) return { started: false, message: "今天没有尚未处理的已配置站点" };
  state.sequence = { manual, tasks, total: tasks.length, startedAt: Date.now() };
  await saveState(state);
  return startSequenceNext();
}

async function processDueTasks() {
  const { settings, state, accounts, accountStates } = await data();
  if (state.run) return;
  if (state.sequence) {
    await startSequenceNext();
    return;
  }
  const task = pendingTaskSequence(settings, state, Date.now(), { manual: false, accounts, accountStates })[0];
  if (!task) return;
  if (typeof task === "object") await startProtocolAccount(task.accountId, false);
  else if (task === "agentrouter") await startRun(false);
  else if (task === "apikey") await startApikeyTask(false);
  else if (task === "chatflows") await startChatflowsTask(false);
  else if (task === "xingchi") await startXingchiTask(false);
  else if (task === "freegg") await startFreeggTask(false);
  else if (task === "omniai") await startOmniaiTask(false);
  else if (task === "qingxiang") await startQingxiangTask(false);
  else if (task === "apifuli") await startApifuliTask(false);
  else if (task === "openminds") await startOpenmindsTask(false);
}

async function processSequenceNext() {
  await serial(startSequenceNext);
}

async function prepared(message, sender) {
  const { state } = await data();
  if (!isTaskSender(sender, state.run) || message.runId !== state.run.id || state.run.stage !== "opening") return {};
  if (typeof message.clientId !== "string" || !/^[A-Za-z0-9]{10,80}$/.test(message.clientId)) {
    throw new Error("站点 GitHub Client ID 无效");
  }
  if (typeof message.quotaPerUnit !== "number" || !Number.isFinite(message.quotaPerUnit) || message.quotaPerUnit <= 0 ||
      typeof message.displayInCurrency !== "boolean") {
    throw new Error("站点余额显示配置无效");
  }
  if (message.canonical && ![SITE, CANONICAL].includes(message.canonical)) {
    await finish({ status: "needs_attention", message: "站点 OAuth 回调域名已改变，请检查扩展适配" });
    return {};
  }
  const authUrl = validateAuthorization(message.authUrl, message.clientId);
  await chrome.declarativeNetRequest.updateSessionRules({
    removeRuleIds: [CALLBACK_RULE_ID], addRules: [callbackRule(state.run.tabId)]
  });
  state.run.stage = "oauth";
  state.quotaPerUnit = message.quotaPerUnit;
  state.displayInCurrency = message.displayInCurrency;
  await saveState(state);
  await chrome.tabs.update(state.run.tabId, { url: authUrl });
  return { ok: true };
}

async function recover() {
  const { state } = await data();
  if (repairXingchiRecovery(state)) await saveState(state);
  if (!state.run) {
    await clearRunResources();
    return;
  }
  if (state.run.stage === "protocol") {
    await finish({ status: "interrupted", message: `${protocolSiteName(state.run.task)} 上次签到结果尚未确认，将稍后重试` });
    return;
  }
  let tabExists = false;
  try { await chrome.tabs.get(state.run.tabId); tabExists = true; } catch {}
  if (!tabExists || Date.now() >= state.run.startedAt + RUN_TIMEOUT) {
    await finish(state.run.task === "xingchi" ? XINGCHI_INTERRUPTED
      : state.run.task === "freegg" ? FREEGG_INTERRUPTED
        : state.run.task === "omniai" ? OMNIAI_INTERRUPTED
          : state.run.task === "qingxiang" ? QINGXIANG_INTERRUPTED
            : state.run.task === "apifuli" ? APIFULI_INTERRUPTED
              : state.run.task === "openminds" ? OPENMINDS_INTERRUPTED
          : { status: "needs_attention", message: "上次登录未完成，请手动重试；尚未确认领取积分" });
    return;
  }
  if (state.run.task !== "agentrouter") {
    await chrome.declarativeNetRequest.updateSessionRules({ removeRuleIds: [CALLBACK_RULE_ID] });
    await chrome.alarms.create(ALARMS.timeout, { when: state.run.startedAt + RUN_TIMEOUT });
    await chrome.alarms.create(ALARMS.attention, { when: Math.max(Date.now() + 1000, state.run.startedAt + ATTENTION_DELAY) });
    return;
  }
  if (state.run.stage === "oauth") {
    await chrome.declarativeNetRequest.updateSessionRules({
      removeRuleIds: [CALLBACK_RULE_ID], addRules: [callbackRule(state.run.tabId)]
    });
  } else {
    await chrome.declarativeNetRequest.updateSessionRules({ removeRuleIds: [CALLBACK_RULE_ID] });
  }
  await chrome.alarms.create(ALARMS.timeout, { when: state.run.startedAt + RUN_TIMEOUT });
  if (!state.run.attentionShown) {
    await chrome.alarms.create(ALARMS.attention, { when: Math.max(Date.now() + 1000, state.run.startedAt + ATTENTION_DELAY) });
  }
}

function isPopupSender(sender) {
  return !sender.tab && sender.id === chrome.runtime.id && sender.url === chrome.runtime.getURL("popup.html");
}

async function handleMessage(message, sender) {
  const fromPopup = isPopupSender(sender);
  if (fromPopup) {
    if (message.type === "SNAPSHOT") {
      const result = await data();
      const nextAt = [
        result.settings.enabled ? nextScheduledAt(result.settings) : Infinity,
        result.settings.apikeyEnabled ? nextScheduledAt({ time: result.settings.apikeyTime, timeZone: "Asia/Shanghai" }) : Infinity,
        result.settings.chatflowsEnabled ? nextScheduledAt({
          time: result.settings.chatflowsTime < "12:00" ? "12:00" : result.settings.chatflowsTime,
          timeZone: "Asia/Shanghai"
        }) : Infinity,
        result.settings.xingchiEnabled ? nextScheduledAt({ time: result.settings.xingchiTime, timeZone: "Asia/Shanghai" }) : Infinity,
        result.settings.freeggEnabled ? nextScheduledAt({ time: result.settings.freeggTime, timeZone: "Asia/Shanghai" }) : Infinity,
        result.settings.omniaiEnabled ? nextScheduledAt({ time: result.settings.omniaiTime, timeZone: "Asia/Shanghai" }) : Infinity,
        result.settings.qingxiangEnabled ? nextScheduledAt({ time: result.settings.qingxiangTime, timeZone: "Asia/Shanghai" }) : Infinity,
        result.settings.apifuliEnabled ? nextScheduledAt({ time: result.settings.apifuliTime, timeZone: "Asia/Shanghai" }) : Infinity,
        result.settings.openmindsEnabled ? nextScheduledAt({ time: result.settings.openmindsTime, timeZone: "Asia/Shanghai" }) : Infinity
      ];
      const next = Math.min(...nextAt);
      const accountStates = Object.fromEntries(Object.entries(result.accountStates).map(([id, value]) => [id, structuredClone(value)]));
      return {
        ...result,
        accounts: result.accounts.map(({ token: _token, refreshToken, ...account }) => ({ ...account, canRefresh: Boolean(refreshToken) })),
        accountStates,
        nextAt: Number.isFinite(next) ? next : null
      };
    }
    if (message.type === "SAVE_SETTINGS") {
      const settings = validateSettings(message.settings || {});
      await chrome.storage.local.set({ settings });
      await schedule();
      return { ok: true };
    }
    if (message.type === "RUN_NOW") return startSequence(true);
    if (message.type === "RUN_ACCOUNT_NOW") return startSingleProtocolAccount(message.accountId);
    if (message.type === "ADD_ACCOUNT") return addProtocolAccount(message);
    if (message.type === "UPDATE_ACCOUNT_LOGIN") return updateProtocolAccountLogin(message);
    if (message.type === "REMOVE_ACCOUNT") return removeProtocolAccount(message);
    if (message.type === "FOCUS_TASK") return focusTask();
    if (message.type === "CANCEL") {
      const { state } = await data();
      if (state.run) await finish({ status: "cancelled", message: state.run.stage === "protocol"
        ? `${protocolSiteName(state.run.task)} · 账号签到已停止`
        : `${state.run.task === "freegg" ? "FreeGG " : ""}已停止本次任务，任务页面保留供查看` });
      return { ok: true };
    }
    if (message.type === "CLEAR_LOGS") {
      await chrome.storage.local.set({ logs: [] });
      return { ok: true };
    }
    return {};
  }
  const { state } = await data();
  if (message.type === "CAPTURE_PROTOCOL_ACCOUNT_TOKEN" || message.type === "PROTOCOL_CHECKIN_RESULT") return {};
  if (!isTaskSender(sender, state.run)) return {};
  if (state.run.task === "freegg") {
    // Keep the FreeGG protocol separate from all API/OAuth branches.
    if (Date.now() >= state.run.startedAt + RUN_TIMEOUT) return {};
    if (message.type === "FREEGG_TASK_CONTEXT") {
      return { runId: state.run.id, deadline: state.run.startedAt + RUN_TIMEOUT };
    }
    if (message.type !== "FREEGG_TASK_RESULT" || message.runId !== state.run.id) return {};
    const result = resultForTask("freegg", message.result);
    if (result.status === "page_refreshed") {
      let tab;
      try { tab = await chrome.tabs.get(state.run.tabId); } catch { return {}; }
      const isOverview = url => {
        try {
          const parsed = new URL(url);
          return parsed.origin === FREEGG_SITE && /^\/dashboard\/overview\/?$/.test(parsed.pathname);
        } catch { return false; }
      };
      if (!isOverview(sender.url) || !isOverview(tab.url) || tab.status !== "complete" || tab.pendingUrl) return {};
    }
    await finish(result);
    return { ok: true };
  }
  if (state.run.task === "qingxiang") {
    if (Date.now() >= state.run.startedAt + RUN_TIMEOUT) return {};
    const contextRequest = message.type === "QINGXIANG_TASK_CONTEXT";
    if (!isQingxiangTaskUrl(sender.url, contextRequest)) return {};
    let tab;
    try { tab = await chrome.tabs.get(state.run.tabId); } catch { return {}; }
    if (!isQingxiangTaskUrl(tab.url, contextRequest) || tab.pendingUrl) return {};
    if (contextRequest) return { runId: state.run.id, deadline: state.run.startedAt + RUN_TIMEOUT };
    if (message.type !== "QINGXIANG_TASK_RESULT" || message.runId !== state.run.id) return {};
    await finish(resultForTask("qingxiang", message.result));
    return { ok: true };
  }
  if (state.run.task === "apifuli") {
    if (Date.now() >= state.run.startedAt + RUN_TIMEOUT) return {};
    const contextRequest = message.type === "APIFULI_TASK_CONTEXT";
    const taskUrl = value => {
      try {
        const url = new URL(value);
        return url.origin === APIFULI_SITE && (/^\/checkin\/?$/.test(url.pathname) || (contextRequest && /^\/login\/?$/.test(url.pathname)));
      } catch { return false; }
    };
    if (!taskUrl(sender.url)) return {};
    let tab;
    try { tab = await chrome.tabs.get(state.run.tabId); } catch { return {}; }
    if (!taskUrl(tab.url) || tab.pendingUrl) return {};
    if (contextRequest) return { runId: state.run.id, deadline: state.run.startedAt + RUN_TIMEOUT };
    if (message.type !== "APIFULI_TASK_RESULT" || message.runId !== state.run.id) return {};
    await finish(resultForTask("apifuli", message.result));
    return { ok: true };
  }
  if (state.run.task === "openminds") {
    if (Date.now() >= state.run.startedAt + RUN_TIMEOUT) return {};
    const contextRequest = message.type === "OPENMINDS_TASK_CONTEXT";
    const taskUrl = value => {
      try {
        const url = new URL(value);
        return url.origin === OPENMINDS_SITE && (/^\/(?:custom\/claim|claim)\/?$/.test(url.pathname) || (contextRequest && /^\/login\/?$/.test(url.pathname)));
      } catch { return false; }
    };
    if (!taskUrl(sender.url)) return {};
    let tab;
    try { tab = await chrome.tabs.get(state.run.tabId); } catch { return {}; }
    if (!taskUrl(tab.url) || tab.pendingUrl) return {};
    if (contextRequest) return { runId: state.run.id, deadline: state.run.startedAt + RUN_TIMEOUT };
    if (message.type !== "OPENMINDS_TASK_RESULT" || message.runId !== state.run.id) return {};
    await finish(resultForTask("openminds", message.result));
    return { ok: true };
  }
  if (state.run.task === "omniai") {
    if (Date.now() >= state.run.startedAt + RUN_TIMEOUT || !isOmniaiCheckinUrl(sender.url)) return {};
    if (message.type === "OMNIAI_TASK_CONTEXT") {
      let tab;
      try { tab = await chrome.tabs.get(state.run.tabId); } catch { return {}; }
      if (!isOmniaiCheckinUrl(tab.url) || tab.pendingUrl) return {};
      return { runId: state.run.id, deadline: state.run.startedAt + RUN_TIMEOUT };
    }
    if (message.type !== "OMNIAI_TASK_RESULT" || message.runId !== state.run.id) return {};
    let tab;
    try { tab = await chrome.tabs.get(state.run.tabId); } catch { return {}; }
    if (!isOmniaiCheckinUrl(tab.url) || tab.pendingUrl) return {};
    await finish(resultForTask("omniai", message.result));
    return { ok: true };
  }
  if (message.type === "APIKEY_TASK_CONTEXT" && state.run.task === "apikey") return { runId: state.run.id };
  if (message.type === "CHATFLOWS_TASK_CONTEXT" && state.run.task === "chatflows") return { runId: state.run.id };
  if (message.type === "XINGCHI_TASK_CONTEXT" && state.run.task === "xingchi") {
    return { runId: state.run.id, deadline: state.run.startedAt + RUN_TIMEOUT };
  }
  if (state.run.task === "agentrouter" &&
      !["AGENTROUTER_BALANCE", "TASK_CONTEXT", "PREPARED", "PREPARE_FAILED", "OAUTH_RESULT"].includes(message.type)) return {};
  if (state.run.task === "apikey" && !["APIKEY_TASK_CONTEXT", "APIKEY_RESULT"].includes(message.type)) return {};
  if (state.run.task === "chatflows" && !["CHATFLOWS_TASK_CONTEXT", "CHATFLOWS_RESULT"].includes(message.type)) return {};
  if (state.run.task === "xingchi" && !["XINGCHI_TASK_CONTEXT", "XINGCHI_API_REQUEST", "XINGCHI_RESULT"].includes(message.type)) return {};
  if (message.type === "XINGCHI_API_REQUEST" && state.run.task === "xingchi" && message.runId === state.run.id) {
    if (!/^(GET|POST)$/.test(message.method) || typeof message.token !== "string" ||
        message.token.length < 20 || message.token.length > 8192 ||
        !(message.path === "/user/checkin" || (message.path === "/auth/me" && message.method === "GET"))) return { error: "星驰 API 请求参数无效" };
    try {
      const query = message.path === "/user/checkin" && message.method === "GET" ? `?timezone=${encodeURIComponent(XINGCHI_TIME_ZONE)}` : "";
      const response = await fetch(`${XINGCHI_API}/api/v1${message.path}${query}`, {
        method: message.method,
        credentials: "include",
        cache: "no-store",
        headers: {
          Accept: "application/json",
          "Content-Type": "application/json",
          Authorization: `Bearer ${message.token}`,
          "X-User-UI-Request": "1"
        },
        signal: AbortSignal.timeout(25000)
      });
      const body = await response.json().catch(() => null);
      return { httpStatus: response.status, ok: response.ok, body };
    } catch {
      return { error: "无法连接星驰 API，请检查网络或接口服务" };
    }
  }
  if (message.type === "APIKEY_RESULT" && state.run.task === "apikey" && message.runId === state.run.id) {
    const mapped = resultForTask("apikey", message.result || {});
    const result = message.result || {};
    await finish(mapped, result);
    return { ok: true };
  }
  if (message.type === "CHATFLOWS_RESULT" && state.run.task === "chatflows" && message.runId === state.run.id) {
    const mapped = resultForTask("chatflows", message.result || {});
    const result = message.result || {};
    await finish(mapped, result);
    return { ok: true };
  }
  if (message.type === "XINGCHI_RESULT" && state.run.task === "xingchi" && message.runId === state.run.id) {
    const mapped = resultForTask("xingchi", message.result || {});
    const result = message.result || {};
    await finish(mapped, result);
    return { ok: true };
  }
  if (message.type === "TASK_CONTEXT") {
    return { runId: state.run.id, prepare: state.run.stage === "opening" };
  }
  if (message.type === "PREPARED") return prepared(message, sender);
  if (message.type === "PREPARE_FAILED" && message.runId === state.run.id && state.run.stage === "opening") {
    await finish({ status: "error", message: "无法读取站点登录配置或获取 OAuth 状态，请检查网络或站点服务" });
    return {};
  }
  if (message.type === "OAUTH_RESULT" && message.runId === state.run.id && state.run.stage === "oauth") {
    await finish(loginResult(message.result), message.result);
    return { ok: true };
  }
  return {};
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  // Native website verification can outlive the popup; leave the existing
  // task/message queue available while it waits, and serialize the final save.
  const popup = isPopupSender(sender);
  const work = popup && message.type === "ADD_ACCOUNT" && message.site === "freegg" ? addFreeggAccount(message)
    : popup && message.type === "REFRESH_ACCOUNT_BALANCES" ? refreshProtocolBalances(message)
    : popup && message.type === "REFRESH_ACCOUNT_NAMES" ? refreshProtocolAccountNames()
    : !popup && message.type === "SYNC_PROTOCOL_ACCOUNT_SESSION" ? syncProtocolAccountSession(message, sender)
      : serial(() => handleMessage(message, sender));
  work.then(sendResponse).catch(error => {
    sendResponse({ error: error instanceof AccountActionError ? error.message : "操作未完成，请重试或查看扩展后台错误" });
  });
  return true;
});

chrome.alarms.onAlarm.addListener(alarm => {
  serial(async () => {
    if (alarm.name === ALARMS.attention) return attention();
    if (alarm.name === ALARMS.timeout) {
      const { state } = await data();
      if (!state.run) return;
      const deadline = state.run.startedAt + RUN_TIMEOUT;
      if (Date.now() < deadline) return chrome.alarms.create(ALARMS.timeout, { when: deadline });
      if (state.run.stage === "protocol") return finish({ status: "interrupted", message: `${protocolSiteName(state.run.task)} 签到等待超时，结果尚未确认` });
      if (state.run.task === "xingchi") return finish(XINGCHI_INTERRUPTED);
      if (state.run.task === "freegg") return finish(resultForTask("freegg", { status: "needs_attention" }));
      if (state.run.task === "omniai") return finish(resultForTask("omniai", { status: "needs_attention" }));
      if (state.run.task === "qingxiang") return finish(resultForTask("qingxiang", { status: "needs_attention" }));
      if (state.run.task === "apifuli") return finish(resultForTask("apifuli", { status: "needs_attention" }));
      if (state.run.task === "openminds") return finish(resultForTask("openminds", { status: "needs_attention" }));
      const message = state.run?.task === "apikey"
        ? "apikey.casa 等待签到页面响应超时；尚未确认奖励，请打开任务页面检查后重试"
        : state.run?.task === "chatflows"
          ? "ChatflowsAI 等待签到页面响应超时；尚未确认奖励，请打开任务页面检查后重试"
          : state.run?.task === "omniai"
            ? "OmniAI 等待签到页面响应超时；尚未确认签到，请打开任务页面检查后重试"
            : "Agent Router 等待登录超时；尚未确认领取积分，请检查 GitHub 登录后重试";
      return finish({ status: "needs_attention", message });
    }
    if ([ALARMS.daily, ALARMS.heartbeat, ALARMS.retry].includes(alarm.name)) {
      await processDueTasks();
      await schedule();
    }
  });
});

chrome.tabs.onRemoved.addListener((tabId, removeInfo) => {
  serial(async () => {
    const { state } = await data();
    if (state.run?.tabId === tabId) {
      if (!state.run.tabId) return;
      if (state.run.task === "xingchi" && removeInfo.isWindowClosing) return finish(XINGCHI_INTERRUPTED);
      if (state.run.task === "freegg" && removeInfo.isWindowClosing) return finish(FREEGG_INTERRUPTED);
      if (state.run.task === "omniai" && removeInfo.isWindowClosing) return finish(OMNIAI_INTERRUPTED);
      if (state.run.task === "qingxiang" && removeInfo.isWindowClosing) return finish(QINGXIANG_INTERRUPTED);
      if (state.run.task === "apifuli" && removeInfo.isWindowClosing) return finish(APIFULI_INTERRUPTED);
      if (state.run.task === "openminds" && removeInfo.isWindowClosing) return finish(OPENMINDS_INTERRUPTED);
      const message = state.run.task === "apikey"
        ? "apikey.casa 任务页面已关闭，尚未确认签到；可点击“立即执行”重试"
        : state.run.task === "chatflows"
          ? "ChatflowsAI 任务页面已关闭，尚未确认签到；可点击“立即执行”重试"
          : state.run.task === "xingchi"
            ? "星驰 API 任务页面已关闭，尚未确认签到；可点击“立即执行”重试"
          : state.run.task === "freegg"
            ? "FreeGG 任务页面已关闭，尚未确认概览页刷新；可点击“立即执行”重试"
          : state.run.task === "openminds"
            ? "OpenMinds 任务页面已关闭，尚未确认领取；可点击“立即执行”重试"
          : state.run.task === "apifuli"
            ? "AI福利站任务页面已关闭，尚未确认签到；可点击“立即执行”重试"
          : state.run.task === "qingxiang"
            ? "轻享站任务页面已关闭，尚未确认签到；可点击“立即执行”重试"
          : state.run.task === "omniai"
            ? "OmniAI 任务页面已关闭，尚未确认签到；可点击“立即执行”重试"
          : "任务页面已关闭，尚未确认领取积分；可点击“立即执行”重试";
      await finish({ status: "needs_attention", message });
    } else if (state.pendingTabId === tabId) {
      state.pendingTabId = null;
      await saveState(state);
    }
  });
});

chrome.notifications.onClicked.addListener(() => { serial(focusTask); });

chrome.runtime.onInstalled.addListener(() => {
  serial(async () => {
    const { settings } = await data();
    await chrome.storage.local.set({ settings });
    await recover();
    await schedule();
    await processDueTasks();
  });
});

chrome.runtime.onStartup.addListener(() => {
  serial(async () => {
    await recover();
    await schedule();
    await processDueTasks();
  });
});
