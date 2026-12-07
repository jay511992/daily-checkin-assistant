import assert from "node:assert/strict";
import test from "node:test";
import {
  SITE, CANONICAL, DEFAULT_SETTINGS, CALLBACK_RULE_ID, AGENTROUTER_QUOTA_PER_UNIT, clock, validateSettings, OMNIAI_SITE,
  nextScheduledAt, automaticRunDue, dailyTaskDue, pendingTaskSequence, nextDueTask,
  shouldContinueSequence, agentrouterBalanceNeedsRetry, resultForTask, callbackRule,
  validateAuthorization, loginResult, formatBalance, safeName
} from "../core.js";

test("default schedule is tomorrow only after the configured local time has passed", () => {
  const settings = { ...DEFAULT_SETTINGS, time: "08:05", timeZone: "Asia/Shanghai" };
  const before = Date.parse("2026-11-25T00:04:00Z"); // 08:04 in Beijing.
  const after = Date.parse("2026-11-25T00:05:00Z");
  assert.equal(new Date(nextScheduledAt(settings, before)).toISOString(), "2026-11-25T00:05:00.000Z");
  assert.equal(new Date(nextScheduledAt(settings, after)).toISOString(), "2026-11-26T00:05:00.000Z");
});

test("UTC and Beijing dates stay separate near midnight", () => {
  const instant = Date.parse("2026-11-25T16:30:00Z");
  assert.equal(clock(instant, "UTC").day, "2026-11-25");
  assert.equal(clock(instant, "Asia/Shanghai").day, "2026-11-26");
  const utcSettings = { ...DEFAULT_SETTINGS, time: "17:00", timeZone: "UTC" };
  assert.equal(new Date(nextScheduledAt(utcSettings, instant)).toISOString(), "2026-11-25T17:00:00.000Z");
});

test("next run walks across calendar boundaries with the configured wall clock", () => {
  const settings = { ...DEFAULT_SETTINGS, time: "23:59", timeZone: "Asia/Shanghai" };
  const now = Date.parse("2026-12-31T16:00:00Z"); // 2027-01-01 00:00 in Beijing.
  assert.equal(new Date(nextScheduledAt(settings, now)).toISOString(), "2027-01-01T15:59:00.000Z");
});

test("settings accept only supported wall times, zones, and booleans", () => {
  assert.deepEqual(validateSettings({ time: "09:30", timeZone: "UTC", enabled: false }), {
    ...DEFAULT_SETTINGS, time: "09:30", timeZone: "UTC", enabled: false
  });
  assert.throws(() => validateSettings({ time: "24:00" }), /时间/);
  assert.throws(() => validateSettings({ time: "9:30" }), /时间/);
  assert.throws(() => validateSettings({ timeZone: "Pacific/Honolulu" }), /时区/);
  assert.throws(() => validateSettings({ enabled: "false" }), /开关/);
});

test("automatic execution catches up today, then stops after login, block, or retry cap", () => {
  const settings = { ...DEFAULT_SETTINGS, time: "08:05" };
  const now = Date.parse("2026-11-25T01:00:00Z"); // 09:00 Beijing.
  assert.equal(automaticRunDue(settings, {}, now), true);
  assert.equal(automaticRunDue(settings, { lastLoginDay: "2026-11-25" }, now), false);
  assert.equal(automaticRunDue(settings, { blockedDay: "2026-11-25" }, now), false);
  assert.equal(automaticRunDue(settings, { attemptDay: "2026-11-25", automaticAttempts: 3 }, now), false);
  assert.equal(automaticRunDue({ ...settings, enabled: false }, {}, now), false);
  assert.equal(automaticRunDue(settings, { run: { tabId: 4 } }, now), false);
  assert.equal(automaticRunDue(settings, { retryAt: now + 1000 }, now), false);
});

test("Agent Router retries a failed balance read after today's OAuth login succeeded", () => {
  const settings = { ...DEFAULT_SETTINGS, time: "08:05" };
  const now = Date.parse("2026-11-25T01:00:00Z");
  const state = {
    lastLoginDay: "2026-11-25", agentrouterBalanceErrorDay: "2026-11-25",
    retryAt: now - 1000, attemptDay: "2026-11-25", automaticAttempts: 1
  };
  assert.equal(dailyTaskDue(settings, state, "agentrouter", now), true);
  assert.equal(pendingTaskSequence(settings, state, now)[0], "agentrouter");
  assert.equal(dailyTaskDue(settings, { ...state, automaticAttempts: 3 }, "agentrouter", now), false);
  const completedState = { lastLoginDay: "2026-11-25" };
  assert.equal(agentrouterBalanceNeedsRetry(completedState, "2026-11-25"), false);
  assert.equal(pendingTaskSequence(settings, completedState, now)[0], "apikey");
  assert.equal(dailyTaskDue(settings, completedState, "agentrouter", now), false);
});

test("apikey.casa uses browser login state and has its own Beijing schedule", () => {
  const settings = validateSettings({ apikeyTime: "09:10" });
  const before = Date.parse("2026-11-25T01:09:00Z");
  const after = Date.parse("2026-11-25T01:10:00Z");
  assert.equal(new Date(nextScheduledAt({ time: settings.apikeyTime, timeZone: "Asia/Shanghai" }, before)).toISOString(), "2026-11-25T01:10:00.000Z");
  assert.equal(dailyTaskDue(settings, {}, "apikey", before), false);
  assert.equal(dailyTaskDue(settings, {}, "apikey", after), true);
  assert.equal(dailyTaskDue({ ...settings, apikeyEnabled: false }, {}, "apikey", after), false);
  assert.equal(dailyTaskDue(settings, { apikeyLastSuccessDay: "2026-11-25" }, "apikey", after), false);
  assert.deepEqual(validateSettings({ enabled: true, apikeyEmail: "user@example.invalid", apikeyPassword: "[test-only]" }), {
    ...DEFAULT_SETTINGS, enabled: true
  });
  assert.throws(() => validateSettings({ apikeyTime: "25:00" }), /时间/);
});

test("ChatflowsAI has an independent Beijing schedule and skips a day already checked in", () => {
  const settings = validateSettings({ chatflowsTime: "12:05" });
  const before = Date.parse("2026-11-25T04:04:00Z");
  const due = Date.parse("2026-11-25T04:05:00Z");
  assert.equal(new Date(nextScheduledAt({ time: settings.chatflowsTime, timeZone: "Asia/Shanghai" }, before)).toISOString(), "2026-11-25T04:05:00.000Z");
  assert.equal(dailyTaskDue(settings, {}, "chatflows", before), false);
  assert.equal(dailyTaskDue(settings, {}, "chatflows", due), true);
  assert.equal(dailyTaskDue(settings, { chatflowsLastSuccessDay: "2026-11-25" }, "chatflows", due), false);
  assert.equal(dailyTaskDue({ ...settings, chatflowsEnabled: false }, {}, "chatflows", due), false);
  assert.equal(validateSettings({ chatflowsTime: "11:30" }).chatflowsTime, "12:00");
  assert.throws(() => validateSettings({ chatflowsTime: "25:00" }), /ChatflowsAI/);
  assert.throws(() => validateSettings({ chatflowsEnabled: "yes" }), /ChatflowsAI/);
  const beforeOpening = Date.parse("2026-11-25T03:59:00Z");
  assert.equal(dailyTaskDue({ ...settings, chatflowsTime: "00:01" }, {}, "chatflows", beforeOpening), false);
  assert.equal(dailyTaskDue({ ...settings, chatflowsTime: "00:01" }, {}, "chatflows", due), true);
});

test("Xingchi has an independent Beijing schedule and defaults to 08:05", () => {
  const settings = validateSettings({});
  assert.equal(settings.xingchiTime, "08:05");
  const before = Date.parse("2026-11-25T00:04:00Z");
  const due = Date.parse("2026-11-25T00:05:00Z");
  assert.equal(OMNIAI_SITE, "https://sub.omniai.cc");
  assert.equal(dailyTaskDue(settings, {}, "xingchi", before), false);
  assert.equal(dailyTaskDue(settings, {}, "xingchi", due), true);
  assert.equal(dailyTaskDue(settings, { xingchiLastSuccessDay: "2026-11-25", freeggLastSuccessDay: "2026-11-25" }, "xingchi", due), false);
  assert.equal(dailyTaskDue({ ...settings, xingchiEnabled: false }, {}, "xingchi", due), false);
  assert.equal(validateSettings({ xingchiTime: "09:30" }).xingchiTime, "09:30");
  assert.throws(() => validateSettings({ xingchiTime: "25:00" }), /星驰 API/);
  assert.throws(() => validateSettings({ xingchiEnabled: "yes" }), /星驰 API/);
});

test("OmniAI has an independent Beijing schedule and is placed after FreeGG", () => {
  const settings = validateSettings({});
  const before = Date.parse("2026-11-25T00:04:00Z");
  const due = Date.parse("2026-11-25T00:05:00Z");
  assert.equal(settings.omniaiEnabled, true);
  assert.equal(settings.omniaiTime, "08:05");
  assert.equal(dailyTaskDue(settings, {}, "omniai", before), false);
  assert.equal(dailyTaskDue(settings, {}, "omniai", due), true);
  assert.equal(dailyTaskDue(settings, { omniaiLastSuccessDay: "2026-11-25", qingxiangLastSuccessDay: "2026-11-25", apifuliLastSuccessDay: "2026-11-25", openmindsLastSuccessDay: "2026-11-25" }, "omniai", due), false);
  assert.equal(dailyTaskDue({ ...settings, omniaiEnabled: false }, {}, "omniai", due), false);
  assert.deepEqual(pendingTaskSequence(settings, {}, Date.parse("2026-11-25T04:05:00Z")),
    ["agentrouter", "apikey", "chatflows", "xingchi", "freegg", "omniai", "qingxiang", "apifuli", "openminds"]);
  assert.throws(() => validateSettings({ omniaiEnabled: "yes" }), /OmniAI/);
  assert.throws(() => validateSettings({ omniaiTime: "25:00" }), /OmniAI/);
  assert.equal(validateSettings({ omniaiTime: "09:30" }).omniaiTime, "09:30");
});

test("manual apikey.casa runs do not count against the daily automatic retry cap", () => {
  const settings = { ...DEFAULT_SETTINGS, apikeyEnabled: true };
  const now = Date.parse("2026-11-25T01:00:00Z");
  assert.equal(dailyTaskDue(settings, { apikeyAttemptDay: "2026-11-25", apikeyAutomaticAttempts: 3 }, "apikey", now), false);
});

test("manual sequence runs Agent Router first and skips sites already completed today", () => {
  const settings = validateSettings({});
  const now = Date.parse("2026-11-25T04:05:00Z");
  assert.deepEqual(pendingTaskSequence(settings, {}, now), ["agentrouter", "apikey", "chatflows", "xingchi", "freegg", "omniai", "qingxiang", "apifuli", "openminds"]);
  assert.deepEqual(pendingTaskSequence(settings, { lastLoginDay: "2026-11-25" }, now), ["apikey", "chatflows", "xingchi", "freegg", "omniai", "qingxiang", "apifuli", "openminds"]);
  assert.deepEqual(pendingTaskSequence(settings, { apikeyLastSuccessDay: "2026-11-25" }, now), ["agentrouter", "chatflows", "xingchi", "freegg", "omniai", "qingxiang", "apifuli", "openminds"]);
  assert.deepEqual(pendingTaskSequence(settings, {
    lastLoginDay: "2026-11-25", apikeyLastSuccessDay: "2026-11-25", chatflowsLastSuccessDay: "2026-11-25", xingchiLastSuccessDay: "2026-11-25", freeggLastSuccessDay: "2026-11-25", omniaiLastSuccessDay: "2026-11-25", qingxiangLastSuccessDay: "2026-11-25", apifuliLastSuccessDay: "2026-11-25", openmindsLastSuccessDay: "2026-11-25"
  }, now), []);
  assert.deepEqual(pendingTaskSequence(settings, {
    lastLoginDay: "2026-11-25", apikeyLastSuccessDay: "2026-11-25", chatflowsLastSuccessDay: "2026-11-25", xingchiLastSuccessDay: "2026-11-25", freeggLastSuccessDay: "2026-11-25", omniaiLastSuccessDay: "2026-11-25", qingxiangLastSuccessDay: "2026-11-25", apifuliLastSuccessDay: "2026-11-25", openmindsLastSuccessDay: "2026-11-25"
  }, now, { manual: false }), []);
  assert.deepEqual(pendingTaskSequence({ ...settings, enabled: false, apikeyEnabled: false, chatflowsEnabled: false, xingchiEnabled: false, freeggEnabled: false, omniaiEnabled: false, qingxiangEnabled: false, apifuliEnabled: false, openmindsEnabled: false }, {}, now), ["agentrouter", "apikey", "chatflows", "xingchi", "freegg", "omniai", "qingxiang", "apifuli", "openminds"]);
  assert.deepEqual(pendingTaskSequence({ ...settings, enabled: false, apikeyEnabled: false, chatflowsEnabled: false, xingchiEnabled: false, freeggEnabled: false, omniaiEnabled: false, qingxiangEnabled: false, apifuliEnabled: false, openmindsEnabled: false }, {}, now, { manual: false }), []);
  const beforeChatflowsOpening = Date.parse("2026-11-25T03:59:00Z");
  assert.deepEqual(pendingTaskSequence(settings, {}, beforeChatflowsOpening), ["agentrouter", "apikey", "xingchi", "freegg", "omniai", "qingxiang", "apifuli", "openminds"]);
});

test("protocol accounts expand in site and registration order without legacy site tasks", () => {
  const settings = validateSettings({});
  const now = Date.parse("2026-11-25T04:05:00Z");
  const accounts = [
    { id: "omni-1", site: "omniai" },
    { id: "chat-1", site: "chatflows" },
    { id: "api-1", site: "apikey" },
    { id: "chat-2", site: "chatflows" },
    { id: "xing-1", site: "xingchi" }
  ];
  const tasks = pendingTaskSequence(settings, {
    lastLoginDay: "2026-11-25",
    apikeyLastSuccessDay: "2026-11-25",
    chatflowsLastSuccessDay: "2026-11-25",
    xingchiLastSuccessDay: "2026-11-25",
    freeggLastSuccessDay: "2026-11-25",
    omniaiLastSuccessDay: "2026-11-25", qingxiangLastSuccessDay: "2026-11-25", apifuliLastSuccessDay: "2026-11-25", openmindsLastSuccessDay: "2026-11-25"
  }, now, { accounts });
  assert.deepEqual(tasks, [
    { task: "apikey", accountId: "api-1" },
    { task: "chatflows", accountId: "chat-1" },
    { task: "chatflows", accountId: "chat-2" },
    { task: "xingchi", accountId: "xing-1" },
    { task: "omniai", accountId: "omni-1" }
  ]);
});

test("protocol account completion is isolated per account and ignores legacy site completion", () => {
  const settings = validateSettings({});
  const now = Date.parse("2026-11-25T04:05:00Z");
  const tasks = pendingTaskSequence(settings, {
    lastLoginDay: "2026-11-25",
    apikeyLastSuccessDay: "2026-11-25",
    chatflowsLastSuccessDay: "2026-11-25",
    xingchiLastSuccessDay: "2026-11-25",
    freeggLastSuccessDay: "2026-11-25",
    omniaiLastSuccessDay: "2026-11-25", qingxiangLastSuccessDay: "2026-11-25", apifuliLastSuccessDay: "2026-11-25", openmindsLastSuccessDay: "2026-11-25"
  }, now, {
    accounts: [
      { id: "a1", site: "apikey" }, { id: "a2", site: "apikey" },
      { id: "c1", site: "chatflows" }
    ],
    accountStates: {
      a1: { lastSuccessDay: "2026-11-25" },
      a2: { lastSuccessDay: "2026-11-24" },
      c1: { lastSuccessDay: "2026-11-25" }
    }
  });
  assert.deepEqual(tasks, [{ task: "apikey", accountId: "a2" }]);
});

test("automatic protocol accounts honor due time, retry, blocked day and per-account retry cap", () => {
  const settings = validateSettings({});
  const now = Date.parse("2026-11-25T13:00:00Z");
  const accounts = [
    { id: "ready", site: "apikey" },
    { id: "future-retry", site: "apikey" },
    { id: "blocked", site: "apikey" },
    { id: "capped", site: "chatflows" },
    { id: "done", site: "omniai" }
  ];
  const tasks = pendingTaskSequence(settings, {
    lastLoginDay: "2026-11-25",
    xingchiLastSuccessDay: "2026-11-25",
    freeggLastSuccessDay: "2026-11-25", qingxiangLastSuccessDay: "2026-11-25", apifuliLastSuccessDay: "2026-11-25", openmindsLastSuccessDay: "2026-11-25"
  }, now, {
    manual: false,
    accounts,
    accountStates: {
      "future-retry": { retryAt: now + 1 },
      blocked: { blockedDay: "2026-11-25" },
      capped: { attemptDay: "2026-11-25", automaticAttempts: 3 },
      done: { lastSuccessDay: "2026-11-25" }
    }
  });
  assert.deepEqual(tasks, [{ task: "apikey", accountId: "ready" }]);
});

test("automatic scheduler also prioritizes Agent Router when both sites are due", () => {
  const settings = validateSettings({});
  const now = Date.parse("2026-11-25T04:05:00Z");
  assert.equal(nextDueTask(settings, {}, now), "agentrouter");
  assert.equal(nextDueTask(settings, { lastLoginDay: "2026-11-25" }, now), "apikey");
  assert.equal(nextDueTask(settings, { lastLoginDay: "2026-11-25" }, now), "apikey");
  assert.equal(nextDueTask(settings, {
    lastLoginDay: "2026-11-25", apikeyLastSuccessDay: "2026-11-25"
  }, now), "chatflows");
  assert.equal(nextDueTask(settings, {
    lastLoginDay: "2026-11-25", apikeyLastSuccessDay: "2026-11-25", chatflowsLastSuccessDay: "2026-11-25"
  }, now), "xingchi");
  assert.equal(nextDueTask(settings, {
    lastLoginDay: "2026-11-25", apikeyLastSuccessDay: "2026-11-25",
    chatflowsLastSuccessDay: "2026-11-25", xingchiLastSuccessDay: "2026-11-25", freeggLastSuccessDay: "2026-11-25"
  }, now), "omniai");
  const late = Date.parse("2026-11-25T13:00:00Z");
  assert.deepEqual(pendingTaskSequence(settings, { lastLoginDay: "2026-11-25", apikeyLastSuccessDay: "2026-11-25" }, late, { manual: false }), ["chatflows", "xingchi", "freegg", "omniai", "qingxiang", "apifuli", "openminds"]);
});

test("attention, login prompts, and cancellation pause a manual sequence", () => {
  assert.equal(shouldContinueSequence({ status: "rewarded" }), true);
  assert.equal(shouldContinueSequence({ status: "error" }), true);
  assert.equal(shouldContinueSequence({ status: "needs_attention" }), false);
  assert.equal(shouldContinueSequence({ status: "needs_login" }), false);
  assert.equal(shouldContinueSequence({ status: "cancelled" }), false);
});

test("apikey.casa maps confirmed reward, already checked in, and unknown outcomes", () => {
  assert.deepEqual(resultForTask("apikey", {
    status: "rewarded", message: "apikey.casa 签到成功，已领取 $10.00", amount: 10,
    balance: 120, balanceDelta: 10, userId: 42, email: "user@example.invalid"
  }), {
    status: "rewarded", message: "apikey.casa 签到成功，已领取 $10.00",
    userId: 42, amount: 10, balance: 120, balanceDelta: 10
  });
  assert.equal(resultForTask("apikey", { status: "already_checked_in" }).status, "already_checked_in");
  assert.equal(resultForTask("apikey", { status: "needs_login" }).status, "needs_login");
  assert.equal(resultForTask("apikey", { status: "unexpected" }).status, "error");
});

test("ChatflowsAI only reports a confirmed reward or an already checked in status", () => {
  assert.deepEqual(resultForTask("chatflows", {
    status: "rewarded", amount: 50, balance: 150, balanceDelta: 50
  }), {
    status: "rewarded", message: "ChatflowsAI 每日签到成功，奖励 +50.00 额度",
    userId: null, amount: 50, balance: 150, balanceDelta: 50
  });
  assert.match(resultForTask("chatflows", { status: "already_checked_in", balance: 150 }).message, /ChatflowsAI 今天已签到/);
  assert.equal(resultForTask("chatflows", { status: "needs_login" }).status, "needs_login");
});

test("Xingchi maps server-confirmed 300 quota and today's already-claimed status", () => {
  assert.deepEqual(resultForTask("xingchi", { status: "rewarded", amount: 300 }), {
    status: "rewarded", message: "星驰 API 每日签到成功，奖励 +300 额度",
    userId: null, amount: 300, balance: null, balanceDelta: null
  });
  assert.deepEqual(resultForTask("xingchi", { status: "already_checked_in", amount: 300 }), {
    status: "already_checked_in", message: "星驰 API 今天已签到",
    userId: null, amount: 300, balance: null, balanceDelta: null
  });
  assert.equal(resultForTask("xingchi", { status: "needs_login" }).status, "needs_login");
});

test("OmniAI maps only bounded confirmed reward and already-claimed data", () => {
  assert.deepEqual(resultForTask("omniai", { status: "rewarded", amount: 27, balance: 527, message: "secret", token: "secret" }), {
    status: "rewarded", message: "OmniAI 签到成功，已领取 $27.00", amount: 27, balance: 527
  });
  assert.deepEqual(resultForTask("omniai", { status: "already_checked_in", amount: 27, balance: 527 }), {
    status: "already_checked_in", message: "OmniAI 今天已签到，今日领取 $27.00", amount: 27, balance: 527
  });
  assert.deepEqual(resultForTask("omniai", { status: "rewarded", amount: -1, balance: Infinity }), {
    status: "rewarded", message: "OmniAI 签到成功", amount: null, balance: null
  });
  assert.equal(resultForTask("omniai", { status: "unknown", token: "secret" }).status, "error");
  assert.equal(shouldContinueSequence(resultForTask("omniai", { status: "already_checked_in" })), true);
});

test("reward status depends on an actual OAuth login result and the true checked_in value", () => {
  const login = { success: true, userId: 42 };
  assert.equal(loginResult({ ...login, checkedIn: true }).status, "rewarded");
  assert.equal(loginResult({ ...login, checkedIn: false }).status, "logged_in");
  assert.equal(loginResult(login).status, "unconfirmed");
  for (const userId of [undefined, null, 0, -1, true, "42"]) {
    assert.equal(loginResult({ success: true, checkedIn: true, userId }).status, "error");
  }
  assert.equal(loginResult({ success: false, checkedIn: true }).status, "error");
});

test("Agent Router balance uses the requested quota-to-dollar conversion", () => {
  assert.equal(AGENTROUTER_QUOTA_PER_UNIT, 500000);
  assert.deepEqual(formatBalance(1000000, AGENTROUTER_QUOTA_PER_UNIT, true), {
    value: 2, label: "$2.00", unit: "USD"
  });
});

test("callback redirect is a temporary single-tab rule for the two known origins", () => {
  const rule = callbackRule(42);
  assert.equal(rule.id, CALLBACK_RULE_ID);
  assert.deepEqual(rule.condition.tabIds, [42]);
  assert.deepEqual(rule.condition.resourceTypes, ["main_frame"]);
  assert.equal(rule.action.type, "redirect");
  assert.equal("isUrlFilterCaseSensitive" in rule.condition, false);
  assert.match(rule.action.redirect.regexSubstitution, /ps\.air-outer\.com/);
  assert.equal(SITE, "https://ps.air-outer.com");
  assert.equal(CANONICAL, "https://agentrouter.org");
});

test("only the exact GitHub authorization URL and this site's client ID pass validation", () => {
  const valid = "https://github.com/login/oauth/authorize?client_id=ClientId012345&state=opaque-state&scope=user%3Aemail";
  assert.equal(validateAuthorization(valid, "ClientId012345"), valid);
  for (const invalid of [
    valid.replace("github.com", "github.attacker.example"),
    valid.replace("scope=user%3Aemail", "scope=repo"),
    valid.replace("ClientId012345", "AnotherClient123456"),
    `${valid}&redirect_uri=https://attacker.example/callback`,
    `${valid}#fragment`,
    "javascript:alert(1)"
  ]) {
    assert.throws(() => validateAuthorization(invalid, "ClientId012345"));
  }
});

test("recorded usernames are bounded and stripped of control characters", () => {
  assert.equal(safeName("air\u0000\nouter"), "airouter");
  assert.equal(safeName("x".repeat(100)).length, 64);
  assert.equal(safeName(null), "");
});
