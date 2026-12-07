import assert from "node:assert/strict";
import test from "node:test";
import { FREEGG_SITE, validateSettings, dailyTaskDue, pendingTaskSequence, nextDueTask, resultForTask, shouldContinueSequence } from "../core.js";

const due = Date.parse("2026-11-25T00:05:00Z");
const day = "2026-11-25";

test("FreeGG defaults to its own Beijing 08:05 schedule and validates only supported settings", () => {
  const settings = validateSettings({ timeZone: "UTC", freeggToken: "discard", freeggPassword: "discard" });
  assert.equal(FREEGG_SITE, "https://freegg.app");
  assert.equal(settings.freeggEnabled, true);
  assert.equal(settings.freeggTime, "08:05");
  assert.equal(settings.freeggToken, undefined);
  assert.equal(settings.freeggPassword, undefined);
  assert.equal(dailyTaskDue(settings, {}, "freegg", due - 1), false);
  assert.equal(dailyTaskDue(settings, {}, "freegg", due), true);
  assert.equal(dailyTaskDue({ ...settings, freeggEnabled: false }, {}, "freegg", due), false);
  assert.equal(validateSettings({ freeggTime: "09:30" }).xingchiTime, "08:05");
  for (const freeggTime of ["24:00", "9:30", ["08:05"], null]) assert.throws(() => validateSettings({ freeggTime }), /FreeGG/);
  assert.throws(() => validateSettings({ freeggEnabled: "true" }), /FreeGG/);
});

test("FreeGG daily success, block, automatic cap, active run and retry delay all prevent duplicates", () => {
  const settings = validateSettings({});
  for (const state of [
    { freeggLastSuccessDay: day }, { freeggBlockedDay: day },
    { freeggAttemptDay: day, freeggAutomaticAttempts: 3 }, { run: {} }, { freeggRetryAt: due + 1 }
  ]) assert.equal(dailyTaskDue(settings, state, "freegg", due), false);
  assert.equal(dailyTaskDue(settings, { xingchiLastSuccessDay: day, xingchiBlockedDay: day, xingchiAutomaticAttempts: 3 }, "freegg", due), true);
  assert.equal(dailyTaskDue(settings, { freeggLastSuccessDay: day }, "freegg", due + 86400000), true);
});

test("FreeGG is fifth and OmniAI sixth in sequence, with independent completion and manual toggles", () => {
  const settings = validateSettings({ freeggEnabled: false });
  const noon = due + 4 * 3600000;
  assert.deepEqual(pendingTaskSequence(settings, {}, noon), ["agentrouter", "apikey", "chatflows", "xingchi", "freegg", "omniai", "qingxiang", "apifuli", "openminds"]);
  assert.equal(pendingTaskSequence(settings, {}, noon, { manual: false }).includes("freegg"), false);
  const completed = { lastLoginDay: day, apikeyLastSuccessDay: day, chatflowsLastSuccessDay: day, xingchiLastSuccessDay: day };
  assert.deepEqual(pendingTaskSequence(settings, completed, noon), ["freegg", "omniai", "qingxiang", "apifuli", "openminds"]);
  assert.equal(nextDueTask({ ...settings, freeggEnabled: true }, completed, noon), "freegg");
  assert.deepEqual(pendingTaskSequence(settings, { ...completed, freeggLastSuccessDay: day }, noon), ["omniai", "qingxiang", "apifuli", "openminds"]);
});

test("FreeGG records only page refresh, drops arbitrary text and account values, and rejects reward claims", () => {
  assert.deepEqual(resultForTask("freegg", { status: "page_refreshed", message: "reward credited", amount: 100, balance: 100, userId: 1, token: "secret" }), {
    status: "page_refreshed", message: "FreeGG 页面已刷新（按站点规则签到）"
  });
  for (const payload of [null, {}, { status: "rewarded" }, { status: "already_checked_in" }, { status: "__proto__" }]) {
    assert.equal(resultForTask("freegg", payload).status, "error");
  }
  assert.equal(resultForTask("freegg", { status: "needs_login" }).status, "needs_login");
  assert.equal(shouldContinueSequence(resultForTask("freegg", { status: "page_refreshed" })), true);
});
