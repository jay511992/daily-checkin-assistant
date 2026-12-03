import assert from "node:assert/strict";
import test from "node:test";
import { createFreeggBridge } from "./helpers/freegg-bridge.js";

test("FreeGG waits for full loading plus stable positive overview content before recording a refresh", async () => {
  const bridge = await createFreeggBridge({ readyState: "loading" });
  await bridge.advance(3000);
  assert.equal(bridge.state.results.length, 0);
  bridge.state.readyState = "complete";
  await bridge.advance(1000);
  await bridge.advance(1000);
  assert.equal(bridge.state.results.length, 0);
  await bridge.advance(1000);
  assert.deepEqual(bridge.state.results, [{ status: "page_refreshed" }]);
  assert.equal(bridge.state.timers.length, 0);
});

test("FreeGG never succeeds from URL alone, login, challenge, errors or unfinished overview content", async () => {
  for (const variant of [{ page: "blank" }, { page: "login" }, { page: "challenge" }, { page: "error" },
    { url: "https://freegg.app/sign-in" }, { url: "https://freegg.app/dashboard/models" }]) {
    const bridge = await createFreeggBridge(variant);
    await bridge.advance(3000);
    assert.equal(bridge.state.results.length, 0, JSON.stringify(variant));
  }
  for (const [key, value] of [["skeleton", true], ["metrics", false], ["nav", false], ["heading", false], ["values", false], ["httpStatus", 500]]) {
    const bridge = await createFreeggBridge();
    bridge.state[key] = value;
    await bridge.advance(3000);
    assert.deepEqual(bridge.state.results, key === "httpStatus" ? [{ status: "error" }] : [], key);
  }
});

test("FreeGG login can continue in the same task after normal SPA navigation", async () => {
  const bridge = await createFreeggBridge({ page: "login", url: "https://freegg.app/sign-in" });
  await bridge.advance(3000);
  assert.equal(bridge.state.results.length, 0);
  bridge.state.location.href = "https://freegg.app/dashboard/overview";
  bridge.state.page = "overview";
  await bridge.advance(1000);
  await bridge.advance(2000);
  assert.deepEqual(bridge.state.results, [{ status: "page_refreshed" }]);
});

test("FreeGG normal full navigation gets the same active task context and can complete", async () => {
  const login = await createFreeggBridge({ page: "login", url: "https://freegg.app/sign-in" });
  assert.equal(login.state.results.length, 0);
  const overview = await createFreeggBridge();
  await overview.advance(2000);
  assert.equal(overview.state.messages.at(-1).runId, login.state.context.runId);
  assert.equal(overview.state.results.length, 1);
});

test("FreeGG cancellation, expired deadlines and replaced runs stop the old bridge", async () => {
  for (const replacement of [null, { runId: "other-run", deadline: Date.now() + 2000000 }]) {
    const bridge = await createFreeggBridge();
    bridge.state.context = replacement;
    await bridge.advance(3000);
    assert.equal(bridge.state.results.length, 0);
    assert.equal(bridge.state.timers.length, 0);
  }
  const expired = await createFreeggBridge({ remaining: 1000 });
  await expired.advance(1000);
  assert.equal(expired.state.results.length, 0);
  assert.equal(expired.state.timers.length, 0);
});

test("FreeGG bridge ignores non-FreeGG and non-top-frame documents", async () => {
  for (const options of [{ topFrame: false }, { url: "https://example.com/dashboard/overview" }]) {
    const bridge = await createFreeggBridge(options);
    assert.equal(bridge.state.messages.length, 0);
  }
});

test("FreeGG retries the initial task-tab save race only briefly and never adopts a later task", async () => {
  const bridge = await createFreeggBridge({ transport: async () => ({}) });
  await bridge.advance(5000);
  assert.equal(bridge.state.timers.length, 0);
});

test("FreeGG completed overview 5xx responses immediately report error, including a success-looking DOM", async () => {
  for (const httpStatus of [500, 502, 503, 504, 599]) {
    for (const page of ["error", "overview"]) {
      const bridge = await createFreeggBridge({ httpStatus, page });
      assert.deepEqual(bridge.state.results, [{ status: "error" }], `${httpStatus} ${page}`);
      assert.equal(bridge.state.timers.length, 0);
    }
  }
});

test("FreeGG waits for complete loading before treating a 503 overview response as retryable", async () => {
  const bridge = await createFreeggBridge({ httpStatus: 503, readyState: "loading" });
  await bridge.advance(1000);
  assert.deepEqual(bridge.state.results, []);
  bridge.state.readyState = "complete";
  await bridge.advance(1000);
  assert.deepEqual(bridge.state.results, [{ status: "error" }]);
});

test("FreeGG does not classify authentication, challenges or uncertain status/DOM as retryable server failures", async () => {
  for (const options of [
    { httpStatus: 401 }, { httpStatus: 403 }, { httpStatus: 499 }, { httpStatus: 600 },
    { httpStatus: "503" }, { httpStatus: 503.5 }, { httpStatus: 0, page: "error" },
    { httpStatus: null, page: "error" }, { httpStatus: 200, page: "blank" },
    { httpStatus: 503, page: "login" }, { httpStatus: 503, page: "challenge" },
    { httpStatus: 503, url: "https://freegg.app/sign-in", page: "error" },
    { httpStatus: 503, navigationUrl: "https://freegg.app/sign-in", page: "error" },
    { httpStatus: 503, navigationUrl: "https://example.com/dashboard/overview", page: "error" },
    { httpStatus: 503, navigationUrl: "invalid", page: "error" }
  ]) {
    const bridge = await createFreeggBridge(options);
    await bridge.advance(3000);
    assert.deepEqual(bridge.state.results, [], JSON.stringify(options));
    assert.equal(bridge.state.timers.length, 1);
  }
});

test("FreeGG 503 reports retain cancellation, deadline, old-run, origin and top-frame gates", async () => {
  for (const options of [
    { remaining: 0 }, { topFrame: false }, { url: "https://example.com/dashboard/overview" }, { transport: async () => ({}) }
  ]) {
    const bridge = await createFreeggBridge({ ...options, httpStatus: 503 });
    assert.deepEqual(bridge.state.results, []);
  }
  for (const context of [null, { runId: "replacement", deadline: Date.now() + 1200000 }]) {
    const bridge = await createFreeggBridge({ httpStatus: 503, readyState: "loading" });
    bridge.state.context = context;
    bridge.state.readyState = "complete";
    await bridge.advance(1000);
    assert.deepEqual(bridge.state.results, []);
    assert.equal(bridge.state.timers.length, 0);
  }
});

test("FreeGG loading markers on main itself block success until cleared and stable for two seconds", async () => {
  for (const marker of ["mainBusy", "mainSkeleton", "mainPulse"]) {
    const bridge = await createFreeggBridge();
    bridge.state[marker] = true;
    await bridge.advance(3300);
    assert.deepEqual(bridge.state.results, [], marker);
    bridge.state[marker] = false;
    await bridge.advance(1000);
    await bridge.advance(1999);
    assert.deepEqual(bridge.state.results, [], `${marker} must restart the readiness interval`);
    await bridge.advance(1000);
    assert.deepEqual(bridge.state.results, [{ status: "page_refreshed" }], marker);
  }
});

test("FreeGG main loading markers interrupt an otherwise stable overview and still obey cancellation", async () => {
  const bridge = await createFreeggBridge();
  await bridge.advance(1000);
  bridge.state.mainBusy = true;
  await bridge.advance(1000);
  assert.deepEqual(bridge.state.results, []);
  bridge.state.mainBusy = false;
  await bridge.advance(1000);
  await bridge.advance(1000);
  assert.deepEqual(bridge.state.results, []);
  bridge.state.context = null;
  await bridge.advance(1000);
  assert.deepEqual(bridge.state.results, []);
  assert.equal(bridge.state.timers.length, 0);
});
