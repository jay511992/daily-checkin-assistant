import { clock, nextScheduledAt } from "./core.js";
import { XINGCHI_TIME_ZONE, xingchiDisplay } from "./xingchi-status.js";

const $ = id => document.getElementById(id);
let snapshot = null;
let dirty = false;
let dailyStatusTimer;
const BEIJING_TIME_ZONE = "Asia/Shanghai";
const taskNames = {
  agentrouter: "Agent Router", apikey: "apikey.casa", chatflows: "ChatflowsAI", xingchi: "星驰 API", freegg: "FreeGG", omniai: "OmniAI"
};
const labels = {
  rewarded: "积分已到账", logged_in: "已完成登录", unconfirmed: "领取结果待确认",
  error: "执行失败", needs_attention: "需要处理", cancelled: "任务已停止"
};
const apikeyLabels = { rewarded: "apikey.casa 签到成功", already_checked_in: "apikey.casa 今日已签到",
  logged_in: "apikey.casa 登录成功", needs_login: "需要在任务页手动登录", error: "apikey.casa 签到未完成",
  needs_attention: "apikey.casa 需要处理", cancelled: "apikey.casa 任务已停止" };
const chatflowsLabels = { rewarded: "ChatflowsAI 签到成功", already_checked_in: "ChatflowsAI 今日已签到",
  needs_login: "需要在 ChatflowsAI 页面手动登录", error: "ChatflowsAI 签到未完成",
  needs_attention: "ChatflowsAI 需要处理", cancelled: "ChatflowsAI 任务已停止" };
const freeggLabels = { needs_login: "请在任务页面手动登录 FreeGG。", error: "FreeGG 刷新失败，请打开任务页面查看。",
  needs_attention: "请打开 FreeGG 任务页面，检查登录、验证或页面状态。", cancelled: "FreeGG 任务已停止。" };
const omniaiLabels = { needs_login: "请在 OmniAI 任务页面手动登录。", needs_attention: "请打开 OmniAI 任务页面，检查登录或验证。",
  unavailable: "OmniAI 站点已暂停签到，其他站点会继续执行。", error: "OmniAI 签到结果未确认，请打开任务页面查看。",
  cancelled: "OmniAI 任务已停止。" };

async function request(message) {
  const response = await chrome.runtime.sendMessage(message);
  if (response?.error) throw new Error(response.error);
  return response;
}

function dateTime(value, timeZone = snapshot?.settings.timeZone || BEIJING_TIME_ZONE) {
  if (!value) return "尚无记录";
  return new Intl.DateTimeFormat("zh-CN", {
    timeZone, month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", hourCycle: "h23"
  }).format(new Date(value));
}

function renderXingchi(now) {
  const { message, color, rewardText, rewardAt } = xingchiDisplay(snapshot.state, now);
  $("xingchi-status-message").textContent = message;
  $("xingchi-status-dot").style.background = color;
  $("xingchi-last-balance").textContent = rewardAt ? `${rewardText} · ${dateTime(rewardAt, XINGCHI_TIME_ZONE)}` : rewardText;
}

function freeggRunMessage(run) {
  return run.attentionShown ? "正在等待页面就绪。请打开 FreeGG 任务页面，检查登录或安全验证。"
    : "正在加载并刷新 FreeGG 仪表盘。如有登录提示，请在任务页面登录。";
}

function renderFreegg(now) {
  const { state } = snapshot;
  const result = state.freeggLastResult;
  const successAt = state.freeggLastSuccessAt ?? (result?.status === "page_refreshed" ? result.at : null);
  const successDay = state.freeggLastSuccessDay ?? (successAt ? clock(successAt, BEIJING_TIME_ZONE).day : null);
  const refreshedToday = successDay === clock(now, BEIJING_TIME_ZONE).day;
  let message = "暂无刷新记录。首次执行时请按任务页面提示登录。";
  let color = "#b77714";
  if (state.run?.task === "freegg") {
    message = freeggRunMessage(state.run);
    if (!state.run.attentionShown) color = "#3566df";
  } else if (result?.status === "page_refreshed" || (!result && successDay)) {
    message = refreshedToday ? "今日页面已刷新（按站点规则签到）" : "上次页面已刷新（按站点规则签到）";
    color = refreshedToday ? "#16836a" : "#9aa6bd";
  } else if (result) {
    message = result.message || freeggLabels[result.status] || "FreeGG 刷新结果尚未确认。";
  }
  $("freegg-status-message").textContent = message;
  $("freegg-status-dot").style.background = color;
  const record = $("freegg-last-refresh");
  record.hidden = !successAt;
  record.textContent = successAt
    ? `${refreshedToday ? "今日刷新时间" : "上次刷新时间"} · ${dateTime(successAt, BEIJING_TIME_ZONE)}` : "";
}

function omniaiRunMessage(run) {
  return run.attentionShown ? "请打开 OmniAI 任务页面，检查登录或验证。"
    : "正在检查 OmniAI 今日签到状态，如未登录请在任务页面登录。";
}

function renderOmniai(now) {
  const { state } = snapshot;
  const result = state.omniaiLastResult;
  const confirmed = result?.status === "rewarded" || result?.status === "already_checked_in";
  const confirmedAt = confirmed ? result.at ?? state.omniaiLastSuccessAt : null;
  const confirmedDay = confirmedAt ? clock(confirmedAt, BEIJING_TIME_ZONE).day : state.omniaiLastSuccessDay;
  const confirmedToday = confirmedDay === clock(now, BEIJING_TIME_ZONE).day;
  let message = "暂无签到记录。首次执行时请在 OmniAI 页面登录。";
  let color = "#b77714";
  if (state.run?.task === "omniai") {
    message = omniaiRunMessage(state.run);
    if (!state.run.attentionShown) color = "#3566df";
  } else if (confirmed) {
    message = confirmedToday ? "OmniAI 今日已签到" : "OmniAI 上次已签到";
    color = confirmedToday ? "#16836a" : "#9aa6bd";
  } else if (result) {
    message = omniaiLabels[result.status] || result.message || "OmniAI 签到结果未确认。";
  }
  $("omniai-status-message").textContent = message;
  $("omniai-status-dot").style.background = color;
  const record = $("omniai-last-checkin");
  record.hidden = !confirmed;
  const amount = result?.amount;
  const balance = result?.balance;
  record.textContent = confirmed ? [
    typeof amount === "number" ? `${confirmedToday ? "今日领取" : "上次确认奖励"} $${amount.toFixed(2)}` : "站点未返回奖励金额",
    typeof balance === "number" ? `${confirmedToday ? "余额" : "上次确认余额"} $${balance.toFixed(2)}` : "",
    confirmedAt ? dateTime(confirmedAt, BEIJING_TIME_ZONE) : ""
  ].filter(Boolean).join(" · ") : "";
}

function renderDailyStatuses() {
  const now = Date.now();
  renderXingchi(now);
  renderFreegg(now);
  renderOmniai(now);
  clearTimeout(dailyStatusTimer);
  const midnight = nextScheduledAt({ time: "00:00", timeZone: BEIJING_TIME_ZONE }, now);
  dailyStatusTimer = setTimeout(renderDailyStatuses, midnight - now);
}

async function render() {
  snapshot = await request({ type: "SNAPSHOT" });
  const { settings, state, logs, nextAt } = snapshot;
  const running = Boolean(state.run);
  const result = state.lastResult;
  const agentrouterBalance = state.agentrouterBalance;
  const sequenceProgress = state.sequence?.current
    ? `（${state.sequence.currentStep}/${state.sequence.total}）` : "";
  const taskName = taskNames[state.run?.task] ?? taskNames.agentrouter;
  $("status-label").textContent = running
    ? (state.run.attentionShown ? `等待手动处理 ${taskName}${sequenceProgress}`
      : `${state.run.task === "agentrouter" ? "正在登录" : state.run.task === "freegg" ? "正在刷新" : "正在签到"} ${taskName}${sequenceProgress}`)
    : (labels[result?.status] || "等待首次执行");
  $("status-message").textContent = state.run?.task === "apikey" ? "正在验证账号并读取签到结果…"
    : state.run?.task === "chatflows" ? "正在检查 ChatflowsAI 今日签到状态…"
    : state.run?.task === "xingchi" ? "正在检查星驰 API 今日签到状态…"
    : state.run?.task === "freegg" ? freeggRunMessage(state.run)
    : state.run?.task === "omniai" ? omniaiRunMessage(state.run)
    : state.sequence?.current === "agentrouter" && state.sequence.tasks.length
      ? "先处理 Agent Router，完成后会继续其他网站。当天已成功的站点会跳过。" : running
    ? (state.run.attentionShown ? "打开任务页面，检查 GitHub 登录、授权或网络。完成后会自动记录结果。" : "正在任务标签页完成 GitHub 登录，请稍候。")
    : (result?.message || "设定每日时间，扩展会按顺序处理各站点并记录签到结果。");
  $("status-dot").style.background = running ? "#3566df" : result?.status === "rewarded" ? "#16836a" : "#b77714";
  $("last-login").textContent = `最近登录：${dateTime(state.lastLoginAt)}${state.lastUsername ? ` · ${state.lastUsername}` : ""}`;
  $("last-reward").textContent = `最近确认到账：${dateTime(state.lastRewardAt)}`;
  $("last-balance").textContent = agentrouterBalance
    ? `Agent Router 余额：${agentrouterBalance.label} · ${dateTime(agentrouterBalance.at)}`
    : state.agentrouterBalanceErrorAt ? "Agent Router 余额：本次读取失败，请重新执行登录任务"
      : "Agent Router 余额：首次登录后读取";
  $("balance-change").textContent = state.agentrouterBalanceErrorAt
    ? `最近一次余额读取失败：${dateTime(state.agentrouterBalanceErrorAt)}`
    : agentrouterBalance?.deltaLabel === null
    ? "余额变化：首次读取，本次作为对照"
    : agentrouterBalance?.deltaLabel
      ? `较上次记录变化：${agentrouterBalance.deltaLabel}`
      : "余额变化：等待下次登录对照";
  $("apikey-status-message").textContent = state.run?.task === "apikey"
    ? "正在登录并提交每日签到…"
    : state.apikeyLastResult?.message || apikeyLabels[state.apikeyLastResult?.status] || "首次执行时请在 apikey.casa 页面手动登录";
  $("apikey-status-dot").style.background = state.run?.task === "apikey" ? "#3566df"
    : state.apikeyLastResult?.status === "rewarded" || state.apikeyLastResult?.status === "already_checked_in" ? "#16836a" : "#b77714";
  const balance = state.apikeyBalance;
  $("apikey-last-balance").textContent = balance
    ? `apikey.casa 余额：$${balance.value.toFixed(2)} · ${dateTime(balance.at, "Asia/Shanghai")}${balance.delta === null ? "" : ` · 变化 ${balance.delta >= 0 ? "+" : "−"}$${Math.abs(balance.delta).toFixed(2)}`}`
    : "apikey.casa 余额：签到后显示";
  const chatflowsResult = state.chatflowsLastResult;
  $("chatflows-status-message").textContent = state.run?.task === "chatflows"
    ? "正在查询签到状态；如未登录会等待你在页面内登录。"
    : chatflowsResult?.message || chatflowsLabels[chatflowsResult?.status] || "首次执行时请在 ChatflowsAI 页面手动登录";
  $("chatflows-status-dot").style.background = state.run?.task === "chatflows" ? "#3566df"
    : chatflowsResult?.status === "rewarded" || chatflowsResult?.status === "already_checked_in" ? "#16836a" : "#b77714";
  const chatflowsBalance = state.chatflowsBalance;
  $("chatflows-last-balance").textContent = chatflowsBalance
    ? `ChatflowsAI 余额：${chatflowsBalance.value.toFixed(2)} 额度 · ${dateTime(chatflowsBalance.at, "Asia/Shanghai")}${chatflowsBalance.amount === null ? "" : ` · 本次奖励 +${chatflowsBalance.amount}`}`
    : "ChatflowsAI 余额：签到状态确认后显示";
  renderDailyStatuses();
  $("run").textContent = running
    ? `查看当前任务${state.sequence?.current ? `（${state.sequence.currentStep}/${state.sequence.total} ${taskNames[state.sequence.current] ?? taskName}）` : ""}`
    : "立即执行";
  $("open-task").hidden = !running && typeof state.pendingTabId !== "number";
  $("cancel").hidden = !running;
  if (!dirty) {
    $("enabled").checked = settings.enabled;
    $("time").value = settings.time;
    $("time-zone").value = settings.timeZone;
    $("auto-close").checked = settings.autoClose;
    $("notify").checked = settings.notify;
    $("apikey-enabled").checked = settings.apikeyEnabled;
    $("apikey-time").value = settings.apikeyTime;
    $("chatflows-enabled").checked = settings.chatflowsEnabled;
    $("chatflows-time").value = settings.chatflowsTime;
    $("xingchi-enabled").checked = settings.xingchiEnabled;
    $("xingchi-time").value = settings.xingchiTime;
    $("freeggEnabled").checked = settings.freeggEnabled;
    $("freeggTime").value = settings.freeggTime;
    $("omniaiEnabled").checked = settings.omniaiEnabled;
    $("omniaiTime").value = settings.omniaiTime;
  }
  const scheduleTimeZone = settings.enabled ? settings.timeZone : BEIJING_TIME_ZONE;
  $("next-run").textContent = settings.enabled || settings.apikeyEnabled || settings.chatflowsEnabled || settings.xingchiEnabled || settings.freeggEnabled || settings.omniaiEnabled
    ? `下次检查 ${dateTime(nextAt, scheduleTimeZone)}（${scheduleTimeZone === "UTC" ? "UTC" : "北京时间"}）。离线错过后会补执行。`
    : "自动任务已关闭，可随时手动执行。";
  $("logs").replaceChildren();
  for (const entry of logs) {
    const item = document.createElement("li");
    const time = document.createElement("time");
    time.textContent = dateTime(entry.at);
    const text = document.createElement("span");
    text.textContent = entry.message;
    item.append(time, text);
    $("logs").append(item);
  }
  if (!logs.length) $("logs").textContent = "暂无执行记录";
}

async function act(button, work) {
  button.disabled = true;
  try { await work(); await render(); }
  catch (error) { $("feedback").textContent = error.message; }
  finally { button.disabled = false; }
}

for (const id of ["enabled", "time", "time-zone", "auto-close", "notify", "apikey-enabled", "apikey-time", "chatflows-enabled", "chatflows-time", "xingchi-enabled", "xingchi-time", "freeggEnabled", "freeggTime", "omniaiEnabled", "omniaiTime"]) {
  $(id).addEventListener("input", () => { dirty = true; $("feedback").textContent = "设置尚未保存"; });
}
$("run").addEventListener("click", () => act($("run"), async () => {
  const result = await request({ type: "RUN_NOW" });
  if (result.message) $("feedback").textContent = result.message;
}));
$("open-task").addEventListener("click", () => act($("open-task"), async () => {
  const result = await request({ type: "FOCUS_TASK" });
  if (!result.found) throw new Error("任务页面已关闭，请点击“立即执行”重试");
}));
$("cancel").addEventListener("click", () => act($("cancel"), () => request({ type: "CANCEL" })));
$("save").addEventListener("click", () => act($("save"), async () => {
  if (!$("time").reportValidity() || !$("apikey-time").reportValidity() || !$("chatflows-time").reportValidity()
    || !$("xingchi-time").reportValidity() || !$("freeggTime").reportValidity() || !$("omniaiTime").reportValidity()) return;
  await request({ type: "SAVE_SETTINGS", settings: {
    enabled: $("enabled").checked, time: $("time").value, timeZone: $("time-zone").value,
    autoClose: $("auto-close").checked, notify: $("notify").checked,
    apikeyEnabled: $("apikey-enabled").checked, apikeyTime: $("apikey-time").value,
    chatflowsEnabled: $("chatflows-enabled").checked, chatflowsTime: $("chatflows-time").value,
    xingchiEnabled: $("xingchi-enabled").checked, xingchiTime: $("xingchi-time").value,
    freeggEnabled: $("freeggEnabled").checked, freeggTime: $("freeggTime").value,
    omniaiEnabled: $("omniaiEnabled").checked, omniaiTime: $("omniaiTime").value
  } });
  dirty = false;
  $("feedback").textContent = "设置已保存";
}));
$("clear-logs").addEventListener("click", event => {
  event.preventDefault();
  void act($("clear-logs"), () => request({ type: "CLEAR_LOGS" }));
});
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && ["settings", "state", "logs"].some(key => key in changes)) {
    void render().catch(() => {});
  }
});
void render().catch(error => {
  $("status-message").textContent = error.message;
  $("freegg-status-message").textContent = "暂时无法读取 FreeGG 状态。请重新打开弹窗。";
  $("omniai-status-message").textContent = "暂时无法读取 OmniAI 状态。请重新打开弹窗。";
});
