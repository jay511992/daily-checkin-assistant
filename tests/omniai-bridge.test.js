import assert from "node:assert/strict";
import test from "node:test";
import { createOmniaiBridge } from "./helpers/omniai-bridge.js";

test("OmniAI checks the current status before claiming once and reports the confirmed reward", async () => {
  const bridge = await createOmniaiBridge();
  assert.deepEqual(bridge.state.requests.map(({ path, method }) => [path, method]), [
    ["/api/checkin/status", "GET"], ["/api/checkin", "POST"], ["/api/checkin/status", "GET"]
  ]);
  assert.deepEqual(bridge.state.results, [{ status: "rewarded", amount: 27, balance: 527 }]);
  assert.equal(JSON.stringify(bridge.state.messages).includes("page-token"), false);
  assert.equal(bridge.state.requests[0].headers.Authorization, "Bearer page-token");
});

test("OmniAI already-claimed status never submits another reward request", async () => {
  const bridge = await createOmniaiBridge({ status: { enabled: true, can_checkin: false, checked_in: true, amount: 27, balance: 527 } });
  assert.deepEqual(bridge.state.requests.map(({ path, method }) => [path, method]), [["/api/checkin/status", "GET"]]);
  assert.deepEqual(bridge.state.results, [{ status: "already_checked_in", amount: 27, balance: 527 }]);
});

test("OmniAI preserves missing reward and balance values instead of converting them to zero", async () => {
  const bridge = await createOmniaiBridge({
    claim: { amount: null },
    status: { enabled: true, can_checkin: true, checked_in: false, balance: null }
  });
  assert.deepEqual(bridge.state.results, [{ status: "rewarded", amount: null, balance: null }]);
});

test("OmniAI never claims while disabled and treats a lost claim response as unconfirmed", async () => {
  const disabled = await createOmniaiBridge({ status: { enabled: false, can_checkin: false, checked_in: false, amount: 27, balance: 527 } });
  assert.equal(disabled.state.requests.some(request => request.method === "POST"), false);
  assert.deepEqual(disabled.state.results, [{ status: "unavailable" }]);
  const lost = await createOmniaiBridge({ claimHttp: 503 });
  assert.deepEqual(lost.state.results, [{ status: "error" }]);
});

test("OmniAI requires its own top-level check-in page and current task context", async () => {
  for (const options of [
    { topFrame: false }, { url: "https://sub.omniai.cc/login" }, { url: "https://evil.example/checkin/" },
    { remaining: 0 }, { transport: async () => ({}) }
  ]) {
    const bridge = await createOmniaiBridge(options);
    assert.equal(bridge.state.requests.length, 0, JSON.stringify(options));
    assert.equal(bridge.state.results.length, 0, JSON.stringify(options));
  }
  const loggedOut = await createOmniaiBridge({ token: null });
  assert.equal(loggedOut.state.requests.length, 0);
  assert.deepEqual(loggedOut.state.results, [{ status: "needs_login" }]);
});

test("OmniAI bridges an already-claimed page without requiring a claim-eligible account", async () => {
  const bridge = await createOmniaiBridge({
    status: { enabled: true, can_checkin: false, checked_in: true, amount: 27, balance: 527 },
    url: "https://sub.omniai.cc/checkin/?theme=light&lang=zh&ui_mode=embedded"
  });
  assert.deepEqual(bridge.state.results, [{ status: "already_checked_in", amount: 27, balance: 527 }]);
});
