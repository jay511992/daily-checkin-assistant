import { clock } from "./core.js";

export const XINGCHI_TIME_ZONE = "Asia/Shanghai";
export const XINGCHI_INTERRUPTED = Object.freeze({
  status: "interrupted", message: "上次星驰 API 签到任务中断，结果尚未确认。可点击“立即执行”重新查询。"
});

function legacyInterruption(result) {
  return result?.status === "needs_attention" && result.message === "上次登录未完成，请手动重试；尚未确认领取积分";
}

function recordDay(at) {
  return Number.isFinite(at) ? clock(at, XINGCHI_TIME_ZONE).day : null;
}

export function repairXingchiRecovery(state) {
  const last = state.xingchiLastResult;
  if (!legacyInterruption(last)) return false;
  state.xingchiLastResult = { ...last, ...XINGCHI_INTERRUPTED };
  if (state.xingchiBlockedDay === recordDay(last.at)) state.xingchiBlockedDay = null;
  return true;
}

export function xingchiDisplay(state, now = Date.now()) {
  const today = clock(now, XINGCHI_TIME_ZONE).day;
  const result = state.xingchiLastResult;
  const current = recordDay(result?.at) === today ? result : null;
  const success = ["rewarded", "already_checked_in"].includes(current?.status);
  const confirmed = state.xingchiLastSuccessDay === today || success;
  const active = state.run?.task === "xingchi";
  const reward = state.xingchiBalance;
  const rewardDay = recordDay(reward?.at);
  const message = active ? "正在查询星驰 API 今日签到状态；只会在尚未签到时提交。"
    : confirmed ? (success && current.message) || "星驰 API 今日已签到"
    : legacyInterruption(current) ? XINGCHI_INTERRUPTED.message
    : current?.message || (result || reward ? "星驰 API 今日签到尚未确认。" : "首次执行时请先在星驰 API 页面登录");
  const color = active ? "#3566df" : confirmed ? "#16836a" : "#b77714";
  if (confirmed) {
    const todayReward = rewardDay === today ? reward : null;
    const amount = Number.isFinite(todayReward?.amount) ? `+${todayReward.amount} 额度` : "金额未返回";
    const successAt = recordDay(state.xingchiLastSuccessAt) === today ? state.xingchiLastSuccessAt : success ? current.at : null;
    return { message, color, rewardText: `星驰 API 今日奖励：${amount}`, rewardAt: todayReward?.at ?? successAt };
  }
  if (rewardDay && rewardDay < today) {
    const rewardText = Number.isFinite(reward.amount) ? `星驰 API 上次确认奖励：+${reward.amount} 额度` : "星驰 API 上次确认签到";
    return { message, color, rewardText, rewardAt: reward.at };
  }
  return { message, color, rewardText: "星驰 API：暂无已确认的奖励记录", rewardAt: null };
}
