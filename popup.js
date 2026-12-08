import { clock, nextScheduledAt, formatYuan } from "./core.js";
import { XINGCHI_TIME_ZONE, xingchiDisplay } from "./xingchi-status.js";

const $ = id => document.getElementById(id);
let snapshot = null;
let dirty = false;
let dailyStatusTimer;
const BEIJING_TIME_ZONE = "Asia/Shanghai";
const taskNames = {
  agentrouter: "Agent Router", apikey: "apikey.casa", chatflows: "ChatflowsAI", xingchi: "星驰 API", freegg: "FreeGG", omniai: "OmniAI", qingxiang: "轻享站", apifuli: "AI福利站", openminds: "OpenMinds"
};
const accountSites = ["apikey", "chatflows", "xingchi", "freegg", "omniai", "qingxiang", "apifuli", "openminds"];
const balanceSites = ["apikey", "xingchi", "freegg", "qingxiang", "apifuli", "openminds"];
const accountSiteNames = { apikey: "apikey.casa", chatflows: "ChatflowsAI", xingchi: "星驰 API", freegg: "FreeGG", omniai: "OmniAI", qingxiang: "轻享站", apifuli: "AI福利站", openminds: "OpenMinds" };
const accountStatusLabels = {
  rewarded: "签到成功", already_checked_in: "今日已签到", needs_login: "需要重新登录",
  needs_attention: "需要人工处理", unavailable: "站点暂不可签到", error: "结果未确认", interrupted: "上次签到未确认",
  cancelled: "本次已停止", balance_refreshed: "余额已刷新", logged_in: "登录已更新，等待签到"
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
const qingxiangLabels = { needs_login: "请在轻享站任务页面手动登录。", needs_attention: "请打开轻享站任务页面，检查登录或验证。",
  unavailable: "轻享站已暂停签到。", error: "轻享站签到结果未确认，请打开任务页面查看。", cancelled: "轻享站任务已停止。" };
const apifuliLabels = { needs_login: "请在 AI福利站任务页面手动登录。", needs_attention: "请打开 AI福利站任务页面，检查登录或验证。",
  unavailable: "AI福利站已暂停签到。", error: "AI福利站签到结果未确认，请打开任务页面查看。", cancelled: "AI福利站任务已停止。" };
const openmindsLabels = { needs_login: "请在 OpenMinds 任务页面手动登录。", needs_attention: "请打开 OpenMinds 任务页面，检查登录或验证。",
  error: "OpenMinds 领取结果未确认，请打开任务页面查看。", cancelled: "OpenMinds 任务已停止。" };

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

function setSiteSummary(site, text, color) {
  const summary = $(`${site}-summary`);
  if (summary) summary.textContent = text;
  const dot = $(`${site}-status-dot`);
  if (dot && color) dot.style.background = color;
}

function summaryFromMessage(message) {
  if (!message) return "未执行";
  if (/无法读取/.test(message)) return "无法读取状态";
  if (/正在.*刷新/.test(message)) return "正在刷新余额";
  if (/正在/.test(message)) return "执行中";
  if (/余额已满/.test(message)) return "余额已满";
  if (/今日页面已刷新/.test(message)) return "今日页面已刷新";
  if (/上次页面已刷新/.test(message)) return "上次页面已刷新";
  if (/今日已登录/.test(message)) return "今日已登录";
  if (/上次已登录/.test(message)) return "上次已登录";
  if (/今日已签到/.test(message)) return "今日已签到";
  if (/上次已签到/.test(message)) return "上次已签到";
  if (/需要|登录|验证|处理|失败|未确认|暂停/.test(message)) return "需要处理";
  return /暂无|首次/.test(message) ? "未执行" : message;
}

function renderAgentrouterSummary(now = Date.now()) {
  if (!snapshot?.state) {
    setSiteSummary("agentrouter", "无法读取状态", "#b77714");
    return;
  }
  const { state, settings = {} } = snapshot;
  if (state.run?.task === "agentrouter") {
    setSiteSummary("agentrouter", state.run.attentionShown ? "需要手动处理" : "正在登录", state.run.attentionShown ? "#b77714" : "#3566df");
    return;
  }
  const day = clock(now, settings.timeZone || BEIJING_TIME_ZONE).day;
  const loggedInToday = state.lastLoginDay === day;
  const loggedInBefore = Boolean(state.lastLoginDay || state.lastLoginAt);
  const status = state.lastResult?.status;
  if (status === "needs_login" || status === "needs_attention" || status === "error" || status === "interrupted") {
    setSiteSummary("agentrouter", "需要处理", "#b77714");
  } else if (loggedInToday) {
    setSiteSummary("agentrouter", "今日已登录", "#16836a");
  } else if (loggedInBefore) {
    setSiteSummary("agentrouter", "上次已登录", "#9aa6bd");
  } else {
    setSiteSummary("agentrouter", "未执行", "#b77714");
  }
}

function renderAccountSummary(site, accounts, now) {
  const run = snapshot.state.run;
  if (run?.task === site) {
    const action = site === "freegg" ? run.stage === "protocol" ? "正在刷新余额" : "正在刷新页面" : "正在签到";
    setSiteSummary(site, run.attentionShown ? "需要手动处理" : action, run.attentionShown ? "#b77714" : "#3566df");
    return;
  }
  const day = clock(now, BEIJING_TIME_ZONE).day;
  let completed = 0;
  let attention = 0;
  let full = 0;
  let remaining = 0;
  for (const account of accounts) {
    const state = snapshot.accountStates[account.id];
    const refreshed = site === "freegg" && (
      (state?.lastResult?.status === "balance_refreshed" && typeof state.lastResult.at === "number" && clock(state.lastResult.at, BEIJING_TIME_ZONE).day === day)
      || (typeof state?.balance?.at === "number" && clock(state.balance.at, BEIJING_TIME_ZONE).day === day));
    const done = site === "freegg" ? refreshed : state?.lastSuccessDay === day;
    const balanceFull = site === "openminds" && state?.lastResult?.status === "unavailable" && state.lastResult.reason === "balance_full";
    const refreshedAfterResult = site === "freegg" && typeof state?.balance?.at === "number" && state.balance.at >= (state.lastResult?.at || 0);
    const needsAttention = account.identityError === "needs_login" || Boolean(state?.balanceErrorAt)
      || (!refreshedAfterResult && ["needs_login", "needs_attention", "error", "interrupted"].includes(state?.lastResult?.status))
      || (state?.lastResult?.status === "unavailable" && !balanceFull);
    if (done) completed++;
    if (needsAttention) attention++;
    if (balanceFull) full++;
    if (!done && !needsAttention && !balanceFull) remaining++;
  }
  const action = site === "freegg" ? "已刷新" : "已签到";
  const parts = [`${completed}/${accounts.length} ${action}`];
  if (attention) parts.push(`${attention} 待处理`);
  if (full) parts.push(`${full} 余额已满`);
  if (remaining) parts.push(`${remaining} 待执行`);
  const color = attention || full ? "#b77714" : completed === accounts.length ? "#16836a" : "#8792a7";
  setSiteSummary(site, parts.join(" · "), color);
}

function accountResultText(account, state, now = Date.now()) {
  const result = state?.lastResult;
  if (!result) return account.site === "freegg" ? state?.balance ? "余额已读取" : "等待首次读取" : "等待首次签到";
  const success = ["rewarded", "already_checked_in", "balance_refreshed"].includes(result.status);
  const successDay = state.lastSuccessDay ?? (result.at ? clock(result.at, BEIJING_TIME_ZONE).day : null);
  const confirmedToday = success && successDay === clock(now, BEIJING_TIME_ZONE).day;
  const label = account.site === "openminds" && result.status === "unavailable" && result.reason === "balance_full" ? "余额已满，暂无可领取额度"
    : result.status === "balance_refreshed" && !confirmedToday ? "上次余额已刷新"
    : result.status === "already_checked_in" && !confirmedToday ? "上次已签到"
    : result.status === "rewarded" && !confirmedToday ? "上次签到成功"
      : accountStatusLabels[result.status] || "签到结果待确认";
  const parts = [label];
  if (success && !confirmedToday && typeof result.amount === "number") {
    parts.push("上次奖励已过期");
  } else if ((result.status === "rewarded" || (["apifuli", "openminds"].includes(account.site) && result.status === "already_checked_in")) && typeof result.amount === "number") {
    const amount = account.site === "xingchi" && Number.isInteger(result.amount)
      ? String(result.amount) : result.amount.toFixed(2);
    const reward = account.site === "apifuli" ? formatYuan(result.amount)
      : account.site === "apikey" || account.site === "omniai" || account.site === "qingxiang" || account.site === "openminds"
      ? `$${amount}` : `+${amount} 额度`;
    parts.push(`奖励 ${reward}`);
  }
  if (!balanceSites.includes(account.site) && success && !confirmedToday && typeof result.balance === "number") {
    parts.push("余额需重新确认");
  } else if (!balanceSites.includes(account.site) && success && typeof result.balance === "number") {
    const balance = account.site === "chatflows" || account.site === "xingchi"
      ? `${result.balance} 额度` : `$${result.balance.toFixed(2)}`;
    parts.push(`余额 ${balance}`);
  }
  if (result.at) parts.push(dateTime(result.at, BEIJING_TIME_ZONE));
  return parts.join(" · ");
}

function dollarBalance(value) {
  return `$${value.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 6 })}`;
}

function accountBalanceText(state, now, site) {
  const balance = state?.balance;
  const error = state?.balanceErrorAt;
  const problem = state?.balanceError === "needs_login" ? site === "freegg" ? "登录授权失效，请重新添加账号" : "登录授权失效，请更新登录"
    : state?.balanceError === "needs_attention" ? "权限或验证需处理" : "刷新失败";
  if (typeof balance?.value !== "number") return error ? `余额未读取 · ${problem}` : "余额尚未读取";
  const today = clock(balance.at, BEIJING_TIME_ZONE).day === clock(now, BEIJING_TIME_ZONE).day;
  return `${error || !today ? "上次余额" : "余额"} ${site === "apifuli" ? formatYuan(balance.value) : dollarBalance(balance.value)} · ${dateTime(balance.at, BEIJING_TIME_ZONE)}${error ? ` · ${problem}` : ""}`;
}

function renderAccounts(now = Date.now()) {
  renderAgentrouterSummary(now);
  for (const site of accountSites) {
    const list = $(`${site}-accounts`);
    list.replaceChildren();
    const accounts = snapshot.accounts.filter(account => account.site === site);
    const active = snapshot.state.run?.task === site;
    if (accounts.length > 0) renderAccountSummary(site, accounts, now);
    else if (active) {
      const action = site === "freegg" ? snapshot.state.run.stage === "protocol" ? "正在刷新余额" : "正在刷新页面" : "正在签到";
      setSiteSummary(site, snapshot.state.run.attentionShown ? "需要手动处理" : action, snapshot.state.run.attentionShown ? "#b77714" : "#3566df");
    }
    $(`${site}-status-message`).hidden = accounts.length > 0 && !active;
    if (balanceSites.includes(site)) $(`${site}-refresh-balances`).hidden = accounts.length === 0;
    for (const account of accounts) {
      const currentRun = snapshot.state.run?.stage === "protocol" && snapshot.state.run.accountId === account.id;
      const row = document.createElement("div");
      row.className = "account-row";
      const name = document.createElement("span");
      name.className = "account-row-name";
      name.textContent = account.identityLabel || account.name;
      name.title = name.textContent;
      const status = document.createElement("span");
      status.className = "account-row-result";
      status.textContent = currentRun ? site === "freegg" ? "正在刷新余额" : "正在签到"
        : accountResultText(account, snapshot.accountStates[account.id], now);
      const balanceError = snapshot.accountStates[account.id]?.balanceError;
      if (!currentRun && (account.identityError === "needs_login" || (!balanceSites.includes(site) && balanceError === "needs_login"))) {
        status.textContent += site === "freegg" ? " · 登录授权失效，请重新添加账号" : " · 登录已失效，请更新登录";
      } else if (!currentRun && !balanceSites.includes(site) && snapshot.accountStates[account.id]?.balanceErrorAt) {
        status.textContent += balanceError === "needs_attention" ? " · 余额查询需要处理验证" : " · 余额读取失败，请稍后重试";
      }
      const run = document.createElement("button");
      run.className = "account-row-run";
      run.type = "button";
      const completed = site !== "freegg" && snapshot.accountStates[account.id]?.lastSuccessDay === clock(now, BEIJING_TIME_ZONE).day;
      run.textContent = currentRun ? "执行中…" : site === "freegg" ? "刷新余额" : completed ? "已签到" : "签到";
      run.disabled = completed || Boolean(snapshot.state.run || snapshot.state.sequence);
      run.setAttribute("aria-label", `${name.textContent} · ${run.textContent}`);
      run.addEventListener("click", () => act(run, async () => {
        const result = await request({ type: "RUN_ACCOUNT_NOW", accountId: account.id });
        $("feedback").textContent = result.message || `${accountSiteNames[site]} · ${name.textContent} ${site === "freegg" ? "开始刷新余额" : "开始签到"}`;
      }));
      const actions = document.createElement("div");
      actions.className = "account-row-actions";
      const remove = document.createElement("button");
      remove.className = "account-row-remove";
      remove.type = "button";
      remove.textContent = "移除";
      remove.disabled = currentRun;
      remove.addEventListener("click", () => act(remove, async () => {
        const result = await request({ type: "REMOVE_ACCOUNT", accountId: account.id });
        $("feedback").textContent = result.message || `${accountSiteNames[site]}账号已移除`;
      }));
      row.append(name);
      if (balanceSites.includes(site)) {
        const balance = document.createElement("span");
        balance.className = "account-row-balance";
        balance.textContent = accountBalanceText(snapshot.accountStates[account.id], now, site);
        row.append(balance);
      }
      row.append(status);
      if (account.identityLabel && account.name !== account.identityLabel && account.name !== "当前账号" && account.nameSource !== "website") {
        const note = document.createElement("span");
        note.className = "account-row-note";
        note.textContent = `备注：${account.name}`;
        row.append(note);
      }
      if (site !== "freegg") {
        const update = document.createElement("button");
        update.className = "account-row-login";
        update.type = "button";
        update.textContent = "更新登录";
        update.title = "先在网站登录这条记录对应的账号，再点击更新登录";
        update.disabled = currentRun;
        update.addEventListener("click", () => act(update, async () => {
          await request({ type: "UPDATE_ACCOUNT_LOGIN", accountId: account.id });
          $("feedback").textContent = `${accountSiteNames[site]} · ${account.name} 登录已更新，可继续签到`;
        }));
        actions.append(update);
      }
      actions.append(remove);
      row.append(run, actions);
      list.append(row);
    }
  }
}

function renderXingchi(now) {
  const accounts = snapshot.accounts.filter(account => account.site === "xingchi");
  const run = snapshot.state.run;
  if (accounts.length > 0) {
    const active = run?.stage === "protocol" && run.task === "xingchi";
    $("xingchi-status-message").textContent = active
      ? `正在签到 ${accounts.find(account => account.id === run.accountId)?.name || "账号"}…`
      : `已配置 ${accounts.length} 个账号 · 结果见账号记录`;
    $("xingchi-status-dot").style.background = active ? "#3566df" : "#8792a7";
    $("xingchi-last-balance").textContent = "";
    $("xingchi-account-balance").textContent = "";
    return;
  }
  const { message, color, rewardText, rewardAt } = xingchiDisplay(snapshot.state, now);
  $("xingchi-status-message").textContent = message;
  $("xingchi-status-dot").style.background = color;
  setSiteSummary("xingchi", summaryFromMessage(message), color);
  $("xingchi-last-balance").textContent = rewardAt ? `${rewardText} · ${dateTime(rewardAt, XINGCHI_TIME_ZONE)}` : rewardText;
  const balance = snapshot.state.xingchiAccountBalance;
  $("xingchi-account-balance").textContent = balance
    ? `星驰 API ${snapshot.state.xingchiBalanceErrorAt || clock(balance.at, XINGCHI_TIME_ZONE).day !== clock(now, XINGCHI_TIME_ZONE).day ? "上次余额" : "余额"}：${dollarBalance(balance.value)} · ${dateTime(balance.at, XINGCHI_TIME_ZONE)}${snapshot.state.xingchiBalanceErrorAt ? " · 本次余额读取失败" : ""}`
    : "星驰 API 余额：执行任务或添加账号后读取";
}

function freeggRunMessage(run) {
  if (run.stage === "protocol") return "正在逐个读取 FreeGG 账号余额…";
  return run.attentionShown ? "正在等待页面就绪。请打开 FreeGG 任务页面，检查登录或安全验证。"
    : "正在加载并刷新 FreeGG 仪表盘。如有登录提示，请在任务页面登录。";
}

function renderFreegg(now) {
  const { state } = snapshot;
  const accounts = snapshot.accounts.filter(account => account.site === "freegg");
  if (accounts.length > 0) {
    const active = state.run?.stage === "protocol" && state.run.task === "freegg";
    $("freegg-status-message").textContent = active
      ? `正在读取 ${accounts.find(account => account.id === state.run.accountId)?.name || "账号"} 的余额…`
      : `已配置 ${accounts.length} 个账号 · 独立显示余额`;
    $("freegg-status-dot").style.background = active ? "#3566df" : "#8792a7";
    $("freegg-last-refresh").hidden = true;
    return;
  }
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
  setSiteSummary("freegg", summaryFromMessage(message), color);
  const record = $("freegg-last-refresh");
  record.hidden = !successAt;
  record.textContent = successAt
    ? `${refreshedToday ? "今日刷新时间" : "上次刷新时间"} · ${dateTime(successAt, BEIJING_TIME_ZONE)}` : "";
}

function omniaiRunMessage(run) {
  if (run.stage === "protocol") return "正在检查多账号签到状态…";
  return run.attentionShown ? "请打开 OmniAI 任务页面，检查登录或验证。"
    : "正在检查 OmniAI 今日签到状态，如未登录请在任务页面登录。";
}

function qingxiangRunMessage(run) {
  if (run.stage === "protocol") return "正在检查多账号签到状态…";
  return run.attentionShown ? "请打开轻享站任务页面，检查登录或验证。"
    : "正在检查轻享站今日签到状态，如未登录请在任务页面登录。";
}

function apifuliRunMessage(run) {
  if (run.stage === "protocol") return "正在检查多账号签到状态…";
  return run.attentionShown ? "请打开 AI福利站任务页面，检查登录或验证。"
    : "正在检查 AI福利站今日签到状态，如未登录请在任务页面登录。";
}

function openmindsRunMessage(run) {
  if (run.stage === "protocol") return "正在检查多账号领取状态…";
  return run.attentionShown ? "请打开 OpenMinds 任务页面，检查登录或验证。"
    : "正在检查 OpenMinds 今日领取状态，如未登录请在任务页面登录。";
}

function renderCheckinSite(site, siteName, runMessage, statusLabels, now) {
  const { state } = snapshot;
  const accounts = snapshot.accounts.filter(account => account.site === site);
  const protocolRun = state.run?.stage === "protocol" && state.run.task === site;
  const result = state[`${site}LastResult`];
  const confirmed = result?.status === "rewarded" || result?.status === "already_checked_in";
  const confirmedAt = confirmed ? result.at ?? state[`${site}LastSuccessAt`] : null;
  const confirmedDay = confirmedAt ? clock(confirmedAt, BEIJING_TIME_ZONE).day : state[`${site}LastSuccessDay`];
  const confirmedToday = confirmedDay === clock(now, BEIJING_TIME_ZONE).day;
  let message = `暂无签到记录。首次执行时请在 ${siteName} 页面登录。`;
  let color = "#b77714";
  if (protocolRun) {
    const account = accounts.find(item => item.id === state.run.accountId);
    message = account ? `正在签到 ${account.name}…` : runMessage(state.run);
    color = "#3566df";
  } else if (state.run?.task === site) {
    message = runMessage(state.run);
    if (!state.run.attentionShown) color = "#3566df";
  } else if (accounts.length > 0) {
    message = `已配置 ${accounts.length} 个账号 · 结果见账号记录`;
    color = "#8792a7";
  } else if (confirmed && accounts.length === 0) {
    message = `${siteName} ${confirmedToday ? "今日已签到" : "上次已签到"}`;
    color = confirmedToday ? "#16836a" : "#9aa6bd";
  } else if (result) {
    message = site === "openminds" && result.reason === "balance_full"
      ? "OpenMinds 余额已满，暂无可领取额度"
      : statusLabels[result.status] || result.message || `${siteName} 签到结果未确认。`;
  }
  $(`${site}-status-message`).textContent = message;
  $(`${site}-status-dot`).style.background = color;
  const record = $(`${site}-last-checkin`);
  record.hidden = accounts.length > 0 || !confirmed;
  const amount = result?.amount;
  const balance = result?.balance;
  const money = value => site === "apifuli" ? formatYuan(value) : `$${value.toFixed(2)}`;
  record.textContent = accounts.length === 0 && confirmed ? [
    typeof amount === "number" ? `${confirmedToday ? "今日领取" : "上次确认奖励"} ${money(amount)}` : "站点未返回奖励金额",
    typeof balance === "number" ? `${confirmedToday ? "余额" : "上次确认余额"} ${money(balance)}` : "",
    confirmedAt ? dateTime(confirmedAt, BEIJING_TIME_ZONE) : ""
  ].filter(Boolean).join(" · ") : "";
  if (!accounts.length) setSiteSummary(site, summaryFromMessage(message), color);
}

function renderDailyStatuses() {
  const now = Date.now();
  for (const site of ["apikey", "chatflows"]) {
    if (snapshot.accounts.some(account => account.site === site) || snapshot.state.run?.task === site) continue;
    const result = snapshot.state[`${site}LastResult`];
    if (result?.status !== "rewarded" && result?.status !== "already_checked_in") continue;
    const day = result.at ? clock(result.at, BEIJING_TIME_ZONE).day : snapshot.state[`${site}LastSuccessDay`];
    const today = day === clock(now, BEIJING_TIME_ZONE).day;
    const message = `${taskNames[site]} ${today ? "今日已签到" : "上次已签到"}`;
    $(`${site}-status-message`).textContent = message;
    setSiteSummary(site, summaryFromMessage(message), today ? "#16836a" : "#9aa6bd");
  }
  renderXingchi(now);
  renderFreegg(now);
  renderCheckinSite("omniai", "OmniAI", omniaiRunMessage, omniaiLabels, now);
  renderCheckinSite("qingxiang", "轻享站", qingxiangRunMessage, qingxiangLabels, now);
  renderCheckinSite("apifuli", "AI福利站", apifuliRunMessage, apifuliLabels, now);
  renderCheckinSite("openminds", "OpenMinds", openmindsRunMessage, openmindsLabels, now);
  renderAccounts(now);
  clearTimeout(dailyStatusTimer);
  const midnight = Math.min(
    nextScheduledAt({ time: "00:00", timeZone: BEIJING_TIME_ZONE }, now),
    nextScheduledAt({ time: "00:00", timeZone: snapshot.settings.timeZone || BEIJING_TIME_ZONE }, now)
  );
  dailyStatusTimer = setTimeout(renderDailyStatuses, midnight - now);
}

async function render() {
  snapshot = await request({ type: "SNAPSHOT" });
  snapshot.accounts = Array.isArray(snapshot.accounts) ? snapshot.accounts : [];
  snapshot.accountStates = snapshot.accountStates && typeof snapshot.accountStates === "object" ? snapshot.accountStates : {};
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
    : state.run?.task === "qingxiang" ? qingxiangRunMessage(state.run)
    : state.run?.task === "apifuli" ? apifuliRunMessage(state.run)
    : state.run?.task === "openminds" ? openmindsRunMessage(state.run)
    : state.sequence?.current === "agentrouter" && state.sequence.tasks.length
      ? "先处理 Agent Router，完成后会继续其他网站。当天已成功的站点会跳过。" : running
    ? (state.run.attentionShown ? "打开任务页面，检查 GitHub 登录、授权或网络。完成后会自动记录结果。" : "正在任务标签页完成 GitHub 登录，请稍候。")
    : (result?.message || "按各站设定时间自动执行，也可立即执行。");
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
  $("apikey-status-message").textContent = state.run?.stage === "protocol" && state.run.task === "apikey"
    ? `正在签到 ${snapshot.accounts.find(account => account.id === state.run.accountId)?.name || "账号"}…`
    : state.run?.task === "apikey"
      ? "正在登录并提交每日签到…"
    : snapshot.accounts.some(account => account.site === "apikey")
      ? `已配置 ${snapshot.accounts.filter(account => account.site === "apikey").length} 个账号 · 结果见账号记录`
      : state.apikeyLastResult?.message || apikeyLabels[state.apikeyLastResult?.status] || "首次执行时请在 apikey.casa 页面手动登录";
  const apikeyAccountCount = snapshot.accounts.filter(account => account.site === "apikey").length;
  $("apikey-status-dot").style.background = state.run?.task === "apikey" ? "#3566df"
    : apikeyAccountCount > 0 ? "#8792a7"
    : state.apikeyLastResult?.status === "rewarded" || state.apikeyLastResult?.status === "already_checked_in" ? "#16836a" : "#b77714";
  if (!apikeyAccountCount) setSiteSummary("apikey", summaryFromMessage($("apikey-status-message").textContent), $("apikey-status-dot").style.background);
  const balance = state.apikeyBalance;
  $("apikey-last-balance").textContent = snapshot.accounts.some(account => account.site === "apikey") ? ""
    : balance
    ? `apikey.casa ${state.apikeyBalanceErrorAt ? "上次余额" : "余额"}：${dollarBalance(balance.value)} · ${dateTime(balance.at, "Asia/Shanghai")}${state.apikeyBalanceErrorAt ? " · 本次余额读取失败" : balance.delta === null ? "" : ` · 变化 ${balance.delta >= 0 ? "+" : "−"}$${Math.abs(balance.delta).toFixed(2)}`}`
    : "apikey.casa 余额：签到后显示";
  const chatflowsResult = state.chatflowsLastResult;
  $("chatflows-status-message").textContent = state.run?.stage === "protocol" && state.run.task === "chatflows"
    ? `正在签到 ${snapshot.accounts.find(account => account.id === state.run.accountId)?.name || "账号"}…`
    : state.run?.task === "chatflows" ? "正在查询签到状态；如未登录会等待你在页面内登录。"
    : snapshot.accounts.some(account => account.site === "chatflows")
      ? `已配置 ${snapshot.accounts.filter(account => account.site === "chatflows").length} 个账号 · 结果见账号记录`
      : chatflowsResult?.message || chatflowsLabels[chatflowsResult?.status] || "首次执行时请在 ChatflowsAI 页面手动登录";
  const chatflowsAccountCount = snapshot.accounts.filter(account => account.site === "chatflows").length;
  $("chatflows-status-dot").style.background = state.run?.task === "chatflows" ? "#3566df"
    : chatflowsAccountCount > 0 ? "#8792a7"
    : chatflowsResult?.status === "rewarded" || chatflowsResult?.status === "already_checked_in" ? "#16836a" : "#b77714";
  if (!chatflowsAccountCount) setSiteSummary("chatflows", summaryFromMessage($("chatflows-status-message").textContent), $("chatflows-status-dot").style.background);
  const chatflowsBalance = state.chatflowsBalance;
  $("chatflows-last-balance").textContent = snapshot.accounts.some(account => account.site === "chatflows") ? ""
    : chatflowsBalance
    ? `ChatflowsAI 余额：${chatflowsBalance.value.toFixed(2)} 额度 · ${dateTime(chatflowsBalance.at, "Asia/Shanghai")}${chatflowsBalance.amount === null ? "" : ` · 本次奖励 +${chatflowsBalance.amount}`}`
    : "ChatflowsAI 余额：签到状态确认后显示";
  renderDailyStatuses();
  const protocolRunning = state.run?.stage === "protocol";
  $("run").textContent = protocolRunning ? state.run.task === "freegg" ? "正在刷新余额" : "正在逐个签到"
    : running
    ? `查看当前任务${state.sequence?.current ? `（${state.sequence.currentStep}/${state.sequence.total} ${taskNames[state.sequence.current] ?? taskName}）` : ""}`
    : "立即执行";
  $("run").disabled = protocolRunning;
  const taskTabId = running ? state.run.tabId : state.pendingTabId;
  $("open-task").hidden = typeof taskTabId !== "number";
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
    $("qingxiangEnabled").checked = settings.qingxiangEnabled;
    $("qingxiangTime").value = settings.qingxiangTime;
    $("apifuliEnabled").checked = settings.apifuliEnabled;
    $("apifuliTime").value = settings.apifuliTime;
    $("openmindsEnabled").checked = settings.openmindsEnabled;
    $("openmindsTime").value = settings.openmindsTime;
  }
  const scheduleTimeZone = settings.enabled ? settings.timeZone : BEIJING_TIME_ZONE;
  $("next-run").textContent = settings.enabled || settings.apikeyEnabled || settings.chatflowsEnabled || settings.xingchiEnabled || settings.freeggEnabled || settings.omniaiEnabled || settings.qingxiangEnabled || settings.apifuliEnabled || settings.openmindsEnabled
    ? `下次检查 ${dateTime(nextAt, scheduleTimeZone)}（${scheduleTimeZone === "UTC" ? "UTC" : "北京时间"}）`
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

for (const site of accountSites) {
  const addButton = $(`${site}-add-account`);
  addButton.addEventListener("click", () => act(addButton, async () => {
    const nameField = $(`${site}-account-name`);
    const name = nameField.value.trim();
    $("feedback").textContent = site === "freegg" ? "正在添加 FreeGG 账号，如网站要求安全验证，请在页面完成…"
      : `正在读取 ${accountSiteNames[site]} 当前登录…`;
    const result = await request({ type: "ADD_ACCOUNT", site, name });
    nameField.value = "";
    $(`${site}-add-form`).open = false;
    $("feedback").textContent = result.message || `${accountSiteNames[site]}账号已添加`;
  }));
}

for (const site of balanceSites) {
  const button = $(`${site}-refresh-balances`);
  button.addEventListener("click", () => act(button, async () => {
    $("feedback").textContent = `正在逐个刷新 ${accountSiteNames[site]} 账号余额…`;
    const result = await request({ type: "REFRESH_ACCOUNT_BALANCES", site });
    $("feedback").textContent = result.message;
  }));
}

async function act(button, work) {
  button.disabled = true;
  try { await work(); await render(); }
  catch (error) { $("feedback").textContent = error.message; }
  finally { button.disabled = false; }
}

for (const id of ["enabled", "time", "time-zone", "auto-close", "notify", "apikey-enabled", "apikey-time", "chatflows-enabled", "chatflows-time", "xingchi-enabled", "xingchi-time", "freeggEnabled", "freeggTime", "omniaiEnabled", "omniaiTime", "qingxiangEnabled", "qingxiangTime", "apifuliEnabled", "apifuliTime", "openmindsEnabled", "openmindsTime"]) {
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
    || !$("xingchi-time").reportValidity() || !$("freeggTime").reportValidity() || !$("omniaiTime").reportValidity() || !$("qingxiangTime").reportValidity() || !$("apifuliTime").reportValidity() || !$("openmindsTime").reportValidity()) return;
  await request({ type: "SAVE_SETTINGS", settings: {
    enabled: $("enabled").checked, time: $("time").value, timeZone: $("time-zone").value,
    autoClose: $("auto-close").checked, notify: $("notify").checked,
    apikeyEnabled: $("apikey-enabled").checked, apikeyTime: $("apikey-time").value,
    chatflowsEnabled: $("chatflows-enabled").checked, chatflowsTime: $("chatflows-time").value,
    xingchiEnabled: $("xingchi-enabled").checked, xingchiTime: $("xingchi-time").value,
    freeggEnabled: $("freeggEnabled").checked, freeggTime: $("freeggTime").value,
    omniaiEnabled: $("omniaiEnabled").checked, omniaiTime: $("omniaiTime").value,
    qingxiangEnabled: $("qingxiangEnabled").checked, qingxiangTime: $("qingxiangTime").value,
    apifuliEnabled: $("apifuliEnabled").checked, apifuliTime: $("apifuliTime").value,
    openmindsEnabled: $("openmindsEnabled").checked, openmindsTime: $("openmindsTime").value
  } });
  dirty = false;
  $("feedback").textContent = "设置已保存";
}));
$("clear-logs").addEventListener("click", event => {
  event.preventDefault();
  void act($("clear-logs"), () => request({ type: "CLEAR_LOGS" }));
});
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && ["settings", "state", "logs", "accounts", "accountStates"].some(key => key in changes)) {
    void render().catch(renderUnavailable);
  }
});
void render().then(() => {
  if (snapshot.accounts.length) {
    void request({ type: "REFRESH_ACCOUNT_NAMES" }).catch(error => { $("feedback").textContent = error.message; });
  }
}).catch(renderUnavailable);

function renderUnavailable(error) {
  clearTimeout(dailyStatusTimer);
  $("status-message").textContent = error.message;
  $("freegg-status-message").textContent = "暂时无法读取 FreeGG 状态。请重新打开弹窗。";
  $("omniai-status-message").textContent = "暂时无法读取 OmniAI 状态。请重新打开弹窗。";
  $("qingxiang-status-message").textContent = "暂时无法读取轻享站状态。请重新打开弹窗。";
  $("apifuli-status-message").textContent = "暂时无法读取 AI福利站状态。请重新打开弹窗。";
  $("openminds-status-message").textContent = "暂时无法读取 OpenMinds 状态。请重新打开弹窗。";
  for (const site of ["agentrouter", ...accountSites]) setSiteSummary(site, "无法读取状态", "#b77714");
}
