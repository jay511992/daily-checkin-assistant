export const SITE = "https://ps.air-outer.com";
export const CANONICAL = "https://agentrouter.org";
export const APIKEY_SITE = "https://apikey.casa";
export const CHATFLOWS_SITE = "https://ai.chatflowsai.com";
export const XINGCHI_SITE = "https://xingchiapi.com";
export const XINGCHI_API = "https://api.xingchiapi.com";
export const FREEGG_SITE = "https://freegg.app";
export const OMNIAI_SITE = "https://sub.omniai.cc";
export const QINGXIANG_SITE = "https://gogo.aiqingxiang.xyz";
export const APIFULI_SITE = "https://apifuli.com";
export const OPENMINDS_SITE = "https://openminds.one";
export const CALLBACK_RULE_ID = 73101;
export const AGENTROUTER_QUOTA_PER_UNIT = 500000;
export const RETRY_DELAY = 30 * 60 * 1000;
export const ATTENTION_DELAY = 90 * 1000;
export const RUN_TIMEOUT = 20 * 60 * 1000;
export const MAX_AUTO_ATTEMPTS = 3;

export const DEFAULT_SETTINGS = Object.freeze({
  enabled: true,
  time: "08:05",
  timeZone: "Asia/Shanghai",
  apikeyEnabled: true,
  apikeyTime: "08:05",
  chatflowsEnabled: true,
  chatflowsTime: "12:05",
  xingchiEnabled: true,
  xingchiTime: "08:05",
  freeggEnabled: true,
  freeggTime: "08:05",
  omniaiEnabled: true,
  omniaiTime: "08:05",
  qingxiangEnabled: true,
  qingxiangTime: "08:05",
  apifuliEnabled: true,
  apifuliTime: "08:05",
  openmindsEnabled: true,
  openmindsTime: "08:05",
  autoClose: true,
  notify: true
});

const formatters = new Map();

function formatter(timeZone) {
  if (!formatters.has(timeZone)) {
    formatters.set(timeZone, new Intl.DateTimeFormat("en-CA", {
      timeZone, year: "numeric", month: "2-digit", day: "2-digit",
      hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23"
    }));
  }
  return formatters.get(timeZone);
}

export function clock(now, timeZone) {
  const parts = Object.fromEntries(formatter(timeZone).formatToParts(new Date(now))
    .filter(part => part.type !== "literal").map(part => [part.type, part.value]));
  return {
    day: `${parts.year}-${parts.month}-${parts.day}`,
    minutes: Number(parts.hour) * 60 + Number(parts.minute),
    year: Number(parts.year), month: Number(parts.month), date: Number(parts.day),
    hour: Number(parts.hour), minute: Number(parts.minute), second: Number(parts.second)
  };
}

export function validateSettings(input) {
  const result = { ...DEFAULT_SETTINGS };
  for (const key of ["enabled", "autoClose", "notify", "apikeyEnabled", "chatflowsEnabled", "xingchiEnabled", "freeggEnabled", "omniaiEnabled", "qingxiangEnabled", "apifuliEnabled", "openmindsEnabled"]) {
    if (key in input) {
      if (typeof input[key] !== "boolean") throw new Error(key === "apikeyEnabled" ? "apikey.casa 开关设置无效"
        : key === "chatflowsEnabled" ? "ChatflowsAI 开关设置无效"
          : key === "xingchiEnabled" ? "星驰 API 开关设置无效"
            : key === "freeggEnabled" ? "FreeGG 开关设置无效"
              : key === "omniaiEnabled" ? "OmniAI 开关设置无效"
                : key === "qingxiangEnabled" ? "轻享站开关设置无效"
                  : key === "apifuliEnabled" ? "AI福利站开关设置无效"
                    : key === "openmindsEnabled" ? "OpenMinds 开关设置无效" : "开关设置无效");
      result[key] = input[key];
    }
  }
  if ("time" in input) {
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(input.time)) throw new Error("请输入有效的每日时间");
    result.time = input.time;
  }
  if ("timeZone" in input) {
    if (!["Asia/Shanghai", "UTC"].includes(input.timeZone)) throw new Error("不支持的时区");
    result.timeZone = input.timeZone;
  }
  if ("apikeyTime" in input) {
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(input.apikeyTime)) throw new Error("请输入有效的 apikey.casa 每日时间");
    result.apikeyTime = input.apikeyTime;
  }
  if ("chatflowsTime" in input) {
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(input.chatflowsTime)) throw new Error("请输入有效的 ChatflowsAI 每日时间");
    result.chatflowsTime = input.chatflowsTime < "12:00" ? "12:00" : input.chatflowsTime;
  }
  if ("xingchiTime" in input) {
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(input.xingchiTime)) throw new Error("请输入有效的星驰 API 每日时间");
    result.xingchiTime = input.xingchiTime;
  }
  if ("freeggTime" in input) {
    if (typeof input.freeggTime !== "string" || !/^([01]\d|2[0-3]):[0-5]\d$/.test(input.freeggTime)) throw new Error("请输入有效的 FreeGG 每日时间");
    result.freeggTime = input.freeggTime;
  }
  if ("omniaiTime" in input) {
    if (typeof input.omniaiTime !== "string" || !/^([01]\d|2[0-3]):[0-5]\d$/.test(input.omniaiTime)) throw new Error("请输入有效的 OmniAI 每日时间");
    result.omniaiTime = input.omniaiTime;
  }
  if ("qingxiangTime" in input) {
    if (typeof input.qingxiangTime !== "string" || !/^([01]\d|2[0-3]):[0-5]\d$/.test(input.qingxiangTime)) throw new Error("请输入有效的轻享站每日时间");
    result.qingxiangTime = input.qingxiangTime;
  }
  if ("apifuliTime" in input) {
    if (typeof input.apifuliTime !== "string" || !/^([01]\d|2[0-3]):[0-5]\d$/.test(input.apifuliTime)) throw new Error("请输入有效的 AI福利站每日时间");
    result.apifuliTime = input.apifuliTime;
  }
  if ("openmindsTime" in input) {
    if (typeof input.openmindsTime !== "string" || !/^([01]\d|2[0-3]):[0-5]\d$/.test(input.openmindsTime)) throw new Error("请输入有效的 OpenMinds 每日时间");
    result.openmindsTime = input.openmindsTime;
  }
  return result;
}

export function nextScheduledAt(settings, now = Date.now()) {
  const today = clock(now, settings.timeZone);
  const [hour, minute] = settings.time.split(":").map(Number);
  for (let days = 0; days < 3; days++) {
    const wallTime = Date.UTC(today.year, today.month - 1, today.date + days, hour, minute);
    let candidate = wallTime;
    for (let iteration = 0; iteration < 3; iteration++) {
      const c = clock(candidate, settings.timeZone);
      const offset = Date.UTC(c.year, c.month - 1, c.date, c.hour, c.minute, c.second) - candidate;
      candidate = wallTime - offset;
    }
    if (candidate > now) return candidate;
  }
  throw new Error("无法计算下一次执行时间");
}

export function dailyTaskDue(settings, state, task, now = Date.now()) {
  const enabled = task === "agentrouter" ? settings.enabled
    : task === "apikey" ? settings.apikeyEnabled : task === "chatflows" ? settings.chatflowsEnabled
      : task === "xingchi" ? settings.xingchiEnabled : task === "freegg" ? settings.freeggEnabled
        : task === "omniai" ? settings.omniaiEnabled : task === "qingxiang" ? settings.qingxiangEnabled
          : task === "apifuli" ? settings.apifuliEnabled : task === "openminds" ? settings.openmindsEnabled : false;
  if (!enabled) return false;
  const timeZone = task === "agentrouter" ? settings.timeZone : "Asia/Shanghai";
  const current = clock(now, timeZone);
  const day = current.day;
  const prefix = task === "agentrouter" ? "" : task;
  const lastSuccessDay = task === "agentrouter" ? (state.agentrouterLastSuccessDay ?? state.lastLoginDay)
    : state[`${prefix}LastSuccessDay`];
  const [hour, minute] = (task === "agentrouter" ? settings.time
    : task === "apikey" ? settings.apikeyTime : task === "chatflows" ? settings.chatflowsTime
      : task === "freegg" ? settings.freeggTime : task === "omniai" ? settings.omniaiTime
        : task === "qingxiang" ? settings.qingxiangTime : task === "apifuli" ? settings.apifuliTime
          : task === "openminds" ? settings.openmindsTime : settings.xingchiTime).split(":").map(Number);
  const blockedDay = task === "agentrouter" ? state.blockedDay : state[`${prefix}BlockedDay`];
  const attemptDay = task === "agentrouter" ? state.attemptDay : state[`${prefix}AttemptDay`];
  const attempts = task === "agentrouter" ? state.automaticAttempts : state[`${prefix}AutomaticAttempts`];
  const retryAt = task === "agentrouter" ? state.retryAt : state[`${prefix}RetryAt`];
  if (!enabled || state.run || blockedDay === day) return false;
  const balanceRetryDue = task === "agentrouter" && agentrouterBalanceNeedsRetry(state, day);
  if (lastSuccessDay === day && !balanceRetryDue) return false;
  if (attemptDay === day && attempts >= MAX_AUTO_ATTEMPTS) return false;
  const configuredMinute = hour * 60 + minute;
  const earliestMinute = task === "chatflows" ? Math.max(12 * 60, configuredMinute) : configuredMinute;
  return current.minutes >= earliestMinute && !(retryAt > now);
}

export function agentrouterBalanceNeedsRetry(state, day) {
  return state.agentrouterBalanceErrorDay === day;
}

function accountDueState(accountState, task, run) {
  return {
    [`${task}LastSuccessDay`]: accountState.lastSuccessDay,
    [`${task}BlockedDay`]: accountState.blockedDay,
    [`${task}AttemptDay`]: accountState.attemptDay,
    [`${task}AutomaticAttempts`]: accountState.automaticAttempts,
    [`${task}RetryAt`]: accountState.retryAt,
    run
  };
}

function protocolAccountsFor(accounts, site) {
  return accounts.filter(account => account.site === site);
}

export function pendingTaskSequence(settings, state, now = Date.now(), { manual = true, accounts = [], accountStates = {} } = {}) {
  const tasks = [];
  const agentrouterDay = clock(now, settings.timeZone).day;
  const agentrouterPending = state.lastLoginDay !== agentrouterDay || agentrouterBalanceNeedsRetry(state, agentrouterDay);
  if (agentrouterPending && (manual || dailyTaskDue(settings, state, "agentrouter", now))) tasks.push("agentrouter");
  const beijingDay = clock(now, "Asia/Shanghai").day;
  const appendProtocolOrLegacy = (task, extra = true) => {
    if (!extra) return;
    const configured = protocolAccountsFor(accounts, task);
    if (configured.length) {
      for (const account of configured) {
        const accountState = accountStates[account.id] || {};
        if (accountState.lastSuccessDay === beijingDay) continue;
        if (!manual && !dailyTaskDue(settings, accountDueState(accountState, task, state.run), task, now)) continue;
        tasks.push({ task, accountId: account.id });
      }
      return;
    }
    if (state[`${task}LastSuccessDay`] !== beijingDay && (manual || dailyTaskDue(settings, state, task, now))) tasks.push(task);
  };
  appendProtocolOrLegacy("apikey");
  const afterChatflowsOpening = clock(now, "Asia/Shanghai").minutes >= 12 * 60;
  appendProtocolOrLegacy("chatflows", afterChatflowsOpening);
  if (manual || settings.xingchiEnabled) appendProtocolOrLegacy("xingchi");
  appendProtocolOrLegacy("freegg");
  appendProtocolOrLegacy("omniai");
  appendProtocolOrLegacy("qingxiang");
  appendProtocolOrLegacy("apifuli");
  appendProtocolOrLegacy("openminds");
  return tasks;
}

export function nextDueTask(settings, state, now = Date.now()) {
  if (dailyTaskDue(settings, state, "agentrouter", now)) return "agentrouter";
  if (dailyTaskDue(settings, state, "apikey", now)) return "apikey";
  if (dailyTaskDue(settings, state, "chatflows", now)) return "chatflows";
  if (dailyTaskDue(settings, state, "xingchi", now)) return "xingchi";
  if (dailyTaskDue(settings, state, "freegg", now)) return "freegg";
  if (dailyTaskDue(settings, state, "omniai", now)) return "omniai";
  if (dailyTaskDue(settings, state, "qingxiang", now)) return "qingxiang";
  if (dailyTaskDue(settings, state, "apifuli", now)) return "apifuli";
  if (dailyTaskDue(settings, state, "openminds", now)) return "openminds";
  return null;
}

export function formatYuan(value) {
  return `¥${value.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 8 })}`;
}

export function resultForTask(task, payload = {}) {
  if (task === "freegg") {
    // Fixed messages keep page text, identity and account values out of storage.
    const messages = {
      page_refreshed: "FreeGG 页面已刷新（按站点规则签到）",
      needs_login: "FreeGG 尚未登录，请在任务页面正常登录后重试",
      needs_attention: "FreeGG 概览页尚未就绪，请检查登录、验证或页面状态后重试",
      cancelled: "FreeGG 本次刷新任务已停止",
      error: "FreeGG 概览页加载失败，尚未确认页面刷新，请稍后重试"
    };
    const status = Object.hasOwn(messages, payload?.status) ? payload.status : "error";
    return { status, message: messages[status] };
  }
  if (task === "apikey" || task === "chatflows" || task === "xingchi") {
    const siteName = task === "apikey" ? "apikey.casa" : task === "chatflows" ? "ChatflowsAI" : "星驰 API";
    const isCurrency = task === "apikey";
    const amount = typeof payload.amount === "number" && Number.isFinite(payload.amount) ? payload.amount : null;
    const amountLabel = amount === null ? "" : task === "xingchi" && Number.isInteger(amount) ? String(amount) : amount.toFixed(2);
    const balance = typeof payload.balance === "number" && Number.isFinite(payload.balance) ? payload.balance : null;
    const delta = typeof payload.balanceDelta === "number" && Number.isFinite(payload.balanceDelta) ? payload.balanceDelta : null;
    const common = { userId: payload.userId != null && Number.isInteger(Number(payload.userId)) ? Number(payload.userId) : null };
    if (payload.status === "rewarded") {
      return {
        status: "rewarded",
        message: typeof payload.message === "string" ? payload.message.slice(0, 240) : `${siteName} 每日签到成功${amount === null ? "" : `，奖励 ${isCurrency ? "$" : "+"}${amountLabel}${isCurrency ? "" : " 额度"}`}`,
        ...common, amount, balance, balanceDelta: delta
      };
    }
    if (payload.status === "already_checked_in") {
      return {
        status: "already_checked_in",
        message: typeof payload.message === "string" ? payload.message.slice(0, 240) : `${siteName} 今天已签到${balance === null ? "" : `，当前余额 ${isCurrency ? "$" : ""}${balance.toFixed(2)}`}`,
        ...common, amount, balance, balanceDelta: delta
      };
    }
    if (["needs_login", "needs_attention", "cancelled"].includes(payload.status)) {
      return { status: payload.status, message: typeof payload.message === "string" ? payload.message.slice(0, 240) : `${siteName} 任务需要处理`, ...common };
    }
    return { status: "error", message: typeof payload.message === "string" ? payload.message.slice(0, 240) : `${siteName} 签到结果未确认，请打开任务页面查看`, ...common };
  }
  if (task === "omniai" || task === "qingxiang" || task === "apifuli" || task === "openminds") {
    const siteName = task === "openminds" ? "OpenMinds" : task === "apifuli" ? "AI福利站" : task === "qingxiang" ? "轻享站" : "OmniAI";
    const amount = typeof payload.amount === "number" && Number.isFinite(payload.amount) && payload.amount >= 0 && payload.amount <= 1e15 ? payload.amount : null;
    const balance = typeof payload.balance === "number" && Number.isFinite(payload.balance) && payload.balance >= 0 && payload.balance <= 1e15 ? payload.balance : null;
    const rewardLabel = amount === null ? "" : task === "apifuli" ? formatYuan(amount) : `$${amount.toFixed(2)}`;
    if (payload.status === "rewarded") return {
      status: "rewarded", message: `${siteName} 签到成功${amount === null ? "" : `，已领取 ${rewardLabel}`}`,
      amount, balance
    };
    if (payload.status === "already_checked_in") return {
      status: "already_checked_in", message: `${siteName} 今天已签到${amount === null ? "" : `，今日领取 ${rewardLabel}`}`,
      amount, balance
    };
    if (task === "openminds" && payload.status === "unavailable" && payload.reason === "balance_full") {
      return { status: "unavailable", reason: "balance_full", message: "OpenMinds 余额已满，暂无可领取额度", balance };
    }
    if (["needs_login", "needs_attention", "cancelled", "unavailable", "interrupted"].includes(payload.status)) {
      const message = payload.status === "needs_login" ? "需要登录"
        : payload.status === "needs_attention" ? "需要处理"
          : payload.status === "unavailable" ? "今日签到已暂停"
            : payload.status === "interrupted" ? "上次签到尚未确认"
              : "任务已停止";
      return { status: payload.status, message: `${siteName} ${message}` };
    }
    return { status: "error", message: `${siteName} 签到结果未确认，请打开任务页面查看` };
  }
  return loginResult(payload);
}

export function automaticRunDue(settings, state, now = Date.now()) {
  return dailyTaskDue(settings, state, "agentrouter", now);
}

export function shouldContinueSequence(result) {
  return !["cancelled", "needs_attention", "needs_login"].includes(result?.status);
}

export function callbackRule(tabId) {
  return {
    id: CALLBACK_RULE_ID,
    priority: 1,
    action: {
      type: "redirect",
      redirect: { regexSubstitution: `${SITE}/oauth/github\\1` }
    },
    condition: {
      regexFilter: "^https://agentrouter\\.org/oauth/github(\\?.*)?$",
      resourceTypes: ["main_frame"],
      tabIds: [tabId]
    }
  };
}

export function validateAuthorization(url, expectedClientId) {
  const parsed = new URL(url);
  const keys = [...parsed.searchParams.keys()].sort().join(",");
  if (parsed.origin !== "https://github.com" || parsed.pathname !== "/login/oauth/authorize" ||
      parsed.username || parsed.password || parsed.hash ||
      keys !== "client_id,scope,state" ||
      parsed.searchParams.get("client_id") !== expectedClientId ||
      parsed.searchParams.get("scope") !== "user:email" || !parsed.searchParams.get("state")) {
    throw new Error("站点返回了无效的 GitHub 登录地址");
  }
  return parsed.href;
}

export function loginResult(payload) {
  if (payload?.success !== true || !Number.isSafeInteger(payload.userId) || payload.userId <= 0) {
    return { status: "error", message: "站点未能完成 GitHub 登录，请打开任务页面查看" };
  }
  if (payload.checkedIn === true) return { status: "rewarded", message: "签到成功，站点确认新增积分已到账" };
  if (payload.checkedIn === false) return { status: "logged_in", message: "登录成功，本次未新增积分（可能今日已领取）" };
  return { status: "unconfirmed", message: "登录成功，站点未返回积分领取结果" };
}

export function formatBalance(quota, quotaPerUnit, displayInCurrency) {
  if (typeof quota !== "number" || !Number.isFinite(quota) || quota < 0 || quota > 1e15) return null;
  if (displayInCurrency) {
    if (typeof quotaPerUnit !== "number" || !Number.isFinite(quotaPerUnit) || quotaPerUnit <= 0) return null;
    const amount = quota / quotaPerUnit;
    return { value: amount, label: `$${amount.toFixed(2)}`, unit: "USD" };
  }
  return { value: quota, label: `${new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 0 }).format(quota)} 积分额度`, unit: "quota" };
}

export function safeName(value) {
  return typeof value === "string" ? value.replace(/[\u0000-\u001f\u007f]/g, "").slice(0, 64) : "";
}
