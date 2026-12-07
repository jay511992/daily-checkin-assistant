import assert from "node:assert/strict";
import test from "node:test";
import { validateSettings, dailyTaskDue, pendingTaskSequence, nextDueTask, resultForTask } from "../core.js";

const now = Date.parse("2026-12-07T04:05:00Z");
const completedOthers = Object.fromEntries([
  "lastLoginDay", "apikeyLastSuccessDay", "chatflowsLastSuccessDay", "xingchiLastSuccessDay",
  "freeggLastSuccessDay", "omniaiLastSuccessDay", "qingxiangLastSuccessDay", "openmindsLastSuccessDay"
].map(key => [key, "2026-12-07"]));

test("APIFuli runs after Qingxiang at its own Beijing time and skips confirmed days", () => {
  const settings = validateSettings({});
  assert.equal(settings.apifuliEnabled, true);
  assert.equal(settings.apifuliTime, "08:05");
  assert.equal(dailyTaskDue(settings, {}, "apifuli", Date.parse("2026-12-07T00:04:00Z")), false);
  assert.equal(dailyTaskDue(settings, {}, "apifuli", now), true);
  assert.deepEqual(pendingTaskSequence(settings, {}, now).slice(-3), ["qingxiang", "apifuli", "openminds"]);
  assert.equal(nextDueTask(settings, completedOthers, now), "apifuli");
  assert.deepEqual(pendingTaskSequence(settings, completedOthers, now), ["apifuli"]);
  assert.deepEqual(pendingTaskSequence(settings, { ...completedOthers, apifuliLastSuccessDay: "2026-12-07" }, now), []);
  for (const state of [{ apifuliRetryAt: now + 1 }, { apifuliBlockedDay: "2026-12-07" },
    { apifuliAttemptDay: "2026-12-07", apifuliAutomaticAttempts: 3 }]) {
    assert.equal(dailyTaskDue(settings, state, "apifuli", now), false);
  }
});

test("APIFuli settings reject invalid inputs and disable only its automatic runs", () => {
  const settings = validateSettings({ apifuliEnabled: false, apifuliTime: "10:35" });
  assert.equal(settings.apifuliTime, "10:35");
  assert.equal(dailyTaskDue(settings, {}, "apifuli", now), false);
  assert.deepEqual(pendingTaskSequence(settings, completedOthers, now, { manual: false }), []);
  assert.deepEqual(pendingTaskSequence(settings, completedOthers, now), ["apifuli"]);
  for (const apifuliTime of ["24:00", "8:05", null, 805]) {
    assert.throws(() => validateSettings({ apifuliTime }), /AI福利站/);
  }
  assert.throws(() => validateSettings({ apifuliEnabled: "true" }), /AI福利站/);
});

test("APIFuli accounts replace the page task and retain independent registration order", () => {
  const options = { accounts: [{ id: "b", site: "apifuli" }, { id: "a", site: "apifuli" }],
    accountStates: { b: { lastSuccessDay: "2026-12-07" } } };
  assert.deepEqual(pendingTaskSequence(validateSettings({}), completedOthers, now, options), [
    { task: "apifuli", accountId: "a" }
  ]);
});

test("APIFuli result messages use yuan and preserve small server-confirmed rewards", () => {
  const result = resultForTask("apifuli", { status: "rewarded", amount: 0.00012345, balance: 12.75,
    message: "raw service", token: "private-session" });
  assert.equal(result.status, "rewarded");
  assert.match(result.message, /AI福利站.*¥0\.00012345/);
  assert.equal(result.balance, 12.75);
  assert.doesNotMatch(JSON.stringify(result), /raw service|private-session|\$/);
  const invalid = resultForTask("apifuli", { status: "already_checked_in", amount: -1, balance: Infinity });
  assert.equal(invalid.amount, null);
  assert.equal(invalid.balance, null);
  for (const status of ["unavailable", "needs_login", "needs_attention", "interrupted", "cancelled"]) {
    assert.equal(resultForTask("apifuli", { status }).status, status);
  }
});
