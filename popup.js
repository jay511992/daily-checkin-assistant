const $ = id => document.getElementById(id);
let snapshot = null;
let dirty = false;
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
const xingchiLabels = { rewarded: "星驰 API 签到成功", already_checked_in: "星驰 API 今日已签到",
  needs_login: "需要在星驰 API 页面登录", error: "星驰 API 签到未完成",
  needs_attention: "星驰 API 需要处理", cancelled: "星驰 API 任务已停止" };

async function request(message) {
  const response = await chrome.runtime.sendMessage(message);
  if (response?.error) throw new Error(response.error);
  return response;
}

function dateTime(value, timeZone = snapshot?.settings.timeZone || "Asia/Shanghai") {
  if (!value) return "尚无记录";
  return new Intl.DateTimeFormat("zh-CN", {
    timeZone, month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", hourCycle: "h23"
  }).format(new Date(value));
}

async function render() {
  snapshot = await request({ type: "SNAPSHOT" });
  const { settings, state, logs, nextAt } = snapshot;
  const running = Boolean(state.run);
  const result = state.lastResult;
  const agentrouterBalance = state.agentrouterBalance;
  const sequenceProgress = state.sequence?.current
    ? `（${state.sequence.currentStep}/${state.sequence.total}）` : "";
  const taskName = state.run?.task === "apikey" ? "apikey.casa"
    : state.run?.task === "chatflows" ? "ChatflowsAI" : state.run?.task === "xingchi" ? "星驰 API" : "Agent Router";
  $("status-label").textContent = running
    ? (state.run.attentionShown ? `等待手动处理 ${taskName}${sequenceProgress}`
      : `正在${state.run.task === "agentrouter" ? "登录 " : "签到 "}${taskName}${sequenceProgress}`)
    : (labels[result?.status] || "等待首次执行");
  $("status-message").textContent = state.run?.task === "apikey" ? "正在验证账号并读取签到结果…"
    : state.run?.task === "chatflows" ? "正在检查 ChatflowsAI 今日签到状态…"
    : state.run?.task === "xingchi" ? "正在检查星驰 API 今日签到状态…"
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
  const xingchiResult = state.xingchiLastResult;
  $("xingchi-status-message").textContent = state.run?.task === "xingchi"
    ? "正在查询签到状态；只会在尚未签到时提交。"
    : xingchiResult?.message || xingchiLabels[xingchiResult?.status] || "首次执行时请先在星驰 API 页面登录";
  $("xingchi-status-dot").style.background = state.run?.task === "xingchi" ? "#3566df"
    : xingchiResult?.status === "rewarded" || xingchiResult?.status === "already_checked_in" ? "#16836a" : "#b77714";
  const xingchiBalance = state.xingchiBalance;
  $("xingchi-last-balance").textContent = xingchiBalance
    ? `星驰 API 今日奖励：${xingchiBalance.amount === null ? "已签到" : `+${xingchiBalance.amount} 额度`} · ${dateTime(xingchiBalance.at, "Asia/Shanghai")}`
    : "星驰 API：签到确认后显示今日奖励";
  $("run").textContent = running
    ? `查看当前任务${state.sequence?.current ? `（${state.sequence.currentStep}/${state.sequence.total} ${state.sequence.current === "agentrouter" ? "Agent Router" : state.sequence.current === "apikey" ? "apikey.casa" : state.sequence.current === "chatflows" ? "ChatflowsAI" : "星驰 API"}）` : ""}`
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
  }
  $("next-run").textContent = settings.enabled || settings.apikeyEnabled || settings.chatflowsEnabled || settings.xingchiEnabled
    ? `下次检查：${dateTime(nextAt)}；离线错过后会补执行。`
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

for (const id of ["enabled", "time", "time-zone", "auto-close", "notify", "apikey-enabled", "apikey-time", "chatflows-enabled", "chatflows-time", "xingchi-enabled", "xingchi-time"]) {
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
  if (!$("time").reportValidity() || !$("apikey-time").reportValidity() || !$("chatflows-time").reportValidity() || !$("xingchi-time").reportValidity()) return;
  await request({ type: "SAVE_SETTINGS", settings: {
    enabled: $("enabled").checked, time: $("time").value, timeZone: $("time-zone").value,
    autoClose: $("auto-close").checked, notify: $("notify").checked,
    apikeyEnabled: $("apikey-enabled").checked, apikeyTime: $("apikey-time").value,
    chatflowsEnabled: $("chatflows-enabled").checked, chatflowsTime: $("chatflows-time").value,
    xingchiEnabled: $("xingchi-enabled").checked, xingchiTime: $("xingchi-time").value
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
void render().catch(error => { $("status-message").textContent = error.message; });
