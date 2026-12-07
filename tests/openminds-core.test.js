import assert from "node:assert/strict";
import test from "node:test";
import { validateSettings, dailyTaskDue, pendingTaskSequence, nextDueTask, resultForTask } from "../core.js";

const now = Date.parse("2026-12-07T04:05:00Z");
const completed = Object.fromEntries(["lastLoginDay", ...["apikey", "chatflows", "xingchi", "freegg", "omniai", "qingxiang", "apifuli"]
  .map(site => `${site}LastSuccessDay`)].map(key => [key, "2026-12-07"]));

test("OpenMinds runs after APIFuli, has an independent Beijing schedule and skips today's result", () => {
  const settings = validateSettings({});
  assert.equal(settings.openmindsEnabled, true);
  assert.equal(settings.openmindsTime, "08:05");
  assert.equal(dailyTaskDue(settings, {}, "openminds", Date.parse("2026-12-07T00:04:00Z")), false);
  assert.equal(dailyTaskDue(settings, {}, "openminds", now), true);
  assert.deepEqual(pendingTaskSequence(settings, {}, now).slice(-2), ["apifuli", "openminds"]);
  assert.equal(nextDueTask(settings, completed, now), "openminds");
  assert.deepEqual(pendingTaskSequence(settings, { ...completed, openmindsLastSuccessDay: "2026-12-07" }, now), []);
  const disabled = validateSettings({ openmindsEnabled: false, openmindsTime: "10:35" });
  assert.deepEqual(pendingTaskSequence(disabled, completed, now, { manual: false }), []);
  assert.deepEqual(pendingTaskSequence(disabled, completed, now), ["openminds"]);
  for (const openmindsTime of ["24:00", "8:05", null, 805]) assert.throws(() => validateSettings({ openmindsTime }), /OpenMinds/);
  assert.throws(() => validateSettings({ openmindsEnabled: "true" }), /OpenMinds/);
});

test("OpenMinds replaces page tasks with ordered saved accounts and keeps retry limits", () => {
  const settings = validateSettings({});
  assert.deepEqual(pendingTaskSequence(settings, completed, now, {
    accounts: [{ id: "a", site: "openminds" }, { id: "b", site: "openminds" }],
    accountStates: { a: { lastSuccessDay: "2026-12-07" } }
  }), [{ task: "openminds", accountId: "b" }]);
  for (const state of [{ openmindsRetryAt: now + 1 }, { openmindsBlockedDay: "2026-12-07" },
    { openmindsAttemptDay: "2026-12-07", openmindsAutomaticAttempts: 3 }]) {
    assert.equal(dailyTaskDue(settings, state, "openminds", now), false);
  }
});

test("OpenMinds results show confirmed dollars and describe full balances without claiming success", () => {
  const result = resultForTask("openminds", { status: "already_checked_in", amount: 8.66, balance: 720.19, token: "private-value" });
  assert.equal(result.status, "already_checked_in");
  assert.match(result.message, /OpenMinds.*\$8\.66/);
  assert.equal(result.balance, 720.19);
  assert.doesNotMatch(JSON.stringify(result), /private-value/);
  const full = resultForTask("openminds", { status: "unavailable", reason: "balance_full" });
  assert.equal(full.reason, "balance_full");
  assert.match(full.message, /余额已满/);
  assert.equal(resultForTask("openminds", { status: "already_checked_in", amount: Infinity }).amount, null);
});
