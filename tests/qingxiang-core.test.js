import assert from "node:assert/strict";
import test from "node:test";
import { validateSettings, dailyTaskDue, pendingTaskSequence, nextDueTask, resultForTask } from "../core.js";

const now = Date.parse("2026-12-07T04:05:00Z");
const completedOthers = {
  lastLoginDay: "2026-12-07", apikeyLastSuccessDay: "2026-12-07", chatflowsLastSuccessDay: "2026-12-07",
  xingchiLastSuccessDay: "2026-12-07", freeggLastSuccessDay: "2026-12-07", omniaiLastSuccessDay: "2026-12-07", apifuliLastSuccessDay: "2026-12-07", openmindsLastSuccessDay: "2026-12-07"
};

test("Qingxiang catches up at its Beijing time after OmniAI and skips a confirmed day", () => {
  const settings = validateSettings({});
  assert.equal(settings.qingxiangEnabled, true);
  assert.equal(settings.qingxiangTime, "08:05");
  assert.equal(dailyTaskDue(settings, {}, "qingxiang", Date.parse("2026-12-07T00:04:00Z")), false);
  assert.equal(dailyTaskDue(settings, {}, "qingxiang", now), true);
  assert.equal(pendingTaskSequence(settings, {}, now).at(-3), "qingxiang");
  assert.equal(nextDueTask(settings, completedOthers, now), "qingxiang");
  assert.deepEqual(pendingTaskSequence(settings, completedOthers, now), ["qingxiang"]);
  assert.deepEqual(pendingTaskSequence(settings, { ...completedOthers, qingxiangLastSuccessDay: "2026-12-07" }, now), []);
  assert.equal(dailyTaskDue(settings, { qingxiangRetryAt: now + 1 }, "qingxiang", now), false);
  assert.equal(dailyTaskDue(settings, { qingxiangBlockedDay: "2026-12-07" }, "qingxiang", now), false);
  assert.equal(dailyTaskDue(settings, { qingxiangAttemptDay: "2026-12-07", qingxiangAutomaticAttempts: 3 }, "qingxiang", now), false);
});

test("Qingxiang settings validate independently and disabled schedules do not run", () => {
  const settings = validateSettings({ qingxiangEnabled: false, qingxiangTime: "10:30" });
  assert.equal(settings.qingxiangTime, "10:30");
  assert.equal(dailyTaskDue(settings, {}, "qingxiang", now), false);
  for (const qingxiangTime of ["25:00", "8:05", null, 805]) {
    assert.throws(() => validateSettings({ qingxiangTime }), /轻享/);
  }
  assert.throws(() => validateSettings({ qingxiangEnabled: "true" }), /轻享/);
});

test("Qingxiang accounts replace the legacy task in registration order with independent completion", () => {
  const accounts = [
    { id: "qing-b", site: "qingxiang" }, { id: "omni-a", site: "omniai" }, { id: "qing-a", site: "qingxiang" }
  ];
  const options = { accounts, accountStates: { "omni-a": { lastSuccessDay: "2026-12-07" } } };
  assert.deepEqual(pendingTaskSequence(validateSettings({}), completedOthers, now, options), [
    { task: "qingxiang", accountId: "qing-b" }, { task: "qingxiang", accountId: "qing-a" }
  ]);
  options.accountStates["qing-b"] = { lastSuccessDay: "2026-12-07" };
  assert.deepEqual(pendingTaskSequence(validateSettings({}), completedOthers, now, options), [
    { task: "qingxiang", accountId: "qing-a" }
  ]);
});

test("Qingxiang result mapping only keeps bounded server-confirmed values", () => {
  const result = resultForTask("qingxiang", { status: "rewarded", amount: 0.25, balance: 12.75,
    message: "raw service response", token: "private-session" });
  assert.equal(result.status, "rewarded");
  assert.match(result.message, /轻享站.*\$0\.25/);
  assert.equal(result.balance, 12.75);
  assert.doesNotMatch(JSON.stringify(result), /raw service response|private-session/);
  const invalid = resultForTask("qingxiang", { status: "already_checked_in", amount: -1, balance: Infinity });
  assert.equal(invalid.amount, null);
  assert.equal(invalid.balance, null);
  for (const status of ["unavailable", "needs_login", "needs_attention", "interrupted", "cancelled"]) {
    assert.equal(resultForTask("qingxiang", { status }).status, status);
  }
});
