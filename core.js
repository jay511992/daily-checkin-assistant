export const SITE = "https://ps.air-outer.com";
export const CANONICAL = "https://agentrouter.org";
export const APIKEY_SITE = "https://apikey.casa";
export const CHATFLOWS_SITE = "https://ai.chatflowsai.com";
export const XINGCHI_SITE = "https://xingchiapi.com";
export const XINGCHI_API = "https://api.xingchiapi.com";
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
  for (const key of ["enabled", "autoClose", "notify", "apikeyEnabled", "chatflowsEnabled", "xingchiEnabled"]) {
    if (key in input) {
      if (typeof input[key] !== "boolean") throw new Error(key === "apikeyEnabled" ? "apikey.casa 开关设置无效"
        : key === "chatflowsEnabled" ? "ChatflowsAI 开关设置无效"
          : key === "xingchiEnabled" ? "星驰 API 开关设置无效" : "开关设置无效");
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
      : task === "xingchi" ? settings.xingchiEnabled : false;
  const timeZone = task === "agentrouter" ? settings.timeZone : "Asia/Shanghai";
  const current = clock(now, timeZone);
  const day = current.day;
  const prefix = task === "agentrouter" ? "" : task === "apikey" ? "apikey" : task === "chatflows" ? "chatflows" : "xingchi";
  const lastSuccessDay = task === "agentrouter" ? (state.agentrouterLastSuccessDay ?? state.lastLoginDay)
    : state[`${prefix}LastSuccessDay`];
  const [hour, minute] = (task === "agentrouter" ? settings.time
    : task === "apikey" ? settings.apikeyTime : task === "chatflows" ? settings.chatflowsTime : settings.xingchiTime).split(":").map(Number);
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

export function pendingTaskSequence(settings, state, now = Date.now(), { manual = true } = {}) {
  const tasks = [];
  const agentrouterDay = clock(now, settings.timeZone).day;
  const agentrouterPending = state.lastLoginDay !== agentrouterDay || agentrouterBalanceNeedsRetry(state, agentrouterDay);
  if (agentrouterPending && (manual || dailyTaskDue(settings, state, "agentrouter", now))) tasks.push("agentrouter");
  const beijingDay = clock(now, "Asia/Shanghai").day;
  if (state.apikeyLastSuccessDay !== beijingDay && (manual || dailyTaskDue(settings, state, "apikey", now))) tasks.push("apikey");
  const afterChatflowsOpening = clock(now, "Asia/Shanghai").minutes >= 12 * 60;
  if (state.chatflowsLastSuccessDay !== beijingDay && afterChatflowsOpening &&
      (manual || dailyTaskDue(settings, state, "chatflows", now))) tasks.push("chatflows");
  if ((manual || settings.xingchiEnabled) && state.xingchiLastSuccessDay !== beijingDay &&
      (manual || dailyTaskDue(settings, state, "xingchi", now))) tasks.push("xingchi");
  return tasks;
}

export function nextDueTask(settings, state, now = Date.now()) {
  if (dailyTaskDue(settings, state, "agentrouter", now)) return "agentrouter";
  if (dailyTaskDue(settings, state, "apikey", now)) return "apikey";
  if (dailyTaskDue(settings, state, "chatflows", now)) return "chatflows";
  if (dailyTaskDue(settings, state, "xingchi", now)) return "xingchi";
  return null;
}

export function resultForTask(task, payload = {}) {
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
