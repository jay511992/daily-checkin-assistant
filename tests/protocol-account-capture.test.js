import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { runInNewContext } from "node:vm";
import test from "node:test";

const bridges = [
  { site: "apikey", file: "apikey-bridge.js", origin: "https://apikey.casa" },
  { site: "chatflows", file: "chatflows-bridge.js", origin: "https://ai.chatflowsai.com" },
  { site: "xingchi", file: "xingchi-bridge.js", origin: "https://xingchiapi.com" },
  { site: "omniai", file: "omniai-bridge.js", origin: "https://sub.omniai.cc" },
  { site: "qingxiang", file: "qingxiang-bridge.js", origin: "https://gogo.aiqingxiang.xyz" },
  { site: "apifuli", file: "apifuli-bridge.js", origin: "https://apifuli.com" },
  { site: "openminds", file: "openminds-bridge.js", origin: "https://openminds.one" }
];

async function loadBridge({ site, file, origin }, {
  url = `${origin}/account`, topFrame = true, token = "captured-session-token-123456789", refreshToken = null, expiresAt = null
} = {}) {
  const source = await readFile(new URL(`../${file}`, import.meta.url), "utf8");
  const window = {};
  window.top = topFrame ? window : {};
  const listeners = [];
  runInNewContext(source, {
    window,
    location: new URL(url),
    localStorage: { getItem(key) {
      return key === "auth_token" ? token : key === "refresh_token" ? refreshToken : key === "token_expires_at" ? expiresAt : null;
    } },
    chrome: { runtime: {
      onMessage: { addListener(listener) { listeners.push(listener); } },
      async sendMessage() { return {}; }
    } },
    setTimeout() { return 0; },
    AbortSignal: { timeout() { return undefined; } }
  });
  return {
    site,
    async request(message) {
      for (const listener of listeners) {
        let response;
        const returned = listener(message, { id: "extension-id", url }, value => { response = value; });
        if (returned && typeof returned.then === "function") return await returned;
        if (returned !== undefined) return returned;
        if (response !== undefined) return response;
      }
      return undefined;
    }
  };
}

for (const bridge of bridges) {
  test(`${bridge.site} bridge returns its bounded page token only for an explicit same-site capture request`, async () => {
    const path = bridge.site === "omniai" ? "/checkin/" : "/account";
    const page = await loadBridge(bridge, { url: `${bridge.origin}${path}` });
    assert.equal((await page.request({ type: "CAPTURE_PROTOCOL_ACCOUNT_TOKEN", site: bridge.site }))?.token,
      "captured-session-token-123456789");
    assert.equal(await page.request({ type: "UNRELATED_MESSAGE", site: bridge.site }), undefined);
    assert.equal(await page.request({ type: "CAPTURE_PROTOCOL_ACCOUNT_TOKEN", site: "other-site" }), undefined);
  });

  test(`${bridge.site} bridge never returns a token from an iframe, another origin, or an invalid token`, async () => {
    const request = { type: "CAPTURE_PROTOCOL_ACCOUNT_TOKEN", site: bridge.site };
    const path = bridge.site === "omniai" ? "/checkin/" : "/account";
    assert.equal(await (await loadBridge(bridge, { url: `${bridge.origin}${path}`, topFrame: false })).request(request), undefined);
    assert.equal(await (await loadBridge(bridge, { url: "https://attacker.example/account" })).request(request), undefined);
    assert.equal(await (await loadBridge(bridge, { url: `${bridge.origin.replace("https:", "http:")}${path}` })).request(request), undefined);
    assert.equal(await (await loadBridge(bridge, { token: "too-short" })).request(request), undefined);
    assert.equal(await (await loadBridge(bridge, { token: "x".repeat(19) })).request(request), undefined);
    assert.equal(await (await loadBridge(bridge, { token: "x".repeat(8193) })).request(request), undefined);
    assert.equal(await (await loadBridge(bridge, { token: null })).request(request), undefined);
  });

  test(`${bridge.site} captures the refresh credential and expiry with the access token`, async () => {
    const page = await loadBridge(bridge, {
      refreshToken: "test-refresh-token-1234567890", expiresAt: "1900000000000"
    });
    const session = await page.request({ type: "CAPTURE_PROTOCOL_ACCOUNT_TOKEN", site: bridge.site });
    assert.equal(session.refreshToken, "test-refresh-token-1234567890");
    assert.equal(session.expiresAt, 1900000000000);
    const invalid = await loadBridge(bridge, { refreshToken: "x".repeat(8193), expiresAt: "invalid" });
    const captured = await invalid.request({ type: "CAPTURE_PROTOCOL_ACCOUNT_TOKEN", site: bridge.site });
    assert.equal(captured.refreshToken, undefined);
    assert.equal(captured.expiresAt, undefined);
  });
}

test("OmniAI account capture works from its custom daily-check-in page", async () => {
  const page = await loadBridge(bridges.find(bridge => bridge.site === "omniai"), {
    url: "https://sub.omniai.cc/custom/daily-checkin"
  });
  assert.equal((await page.request({ type: "CAPTURE_PROTOCOL_ACCOUNT_TOKEN", site: "omniai" }))?.token,
    "captured-session-token-123456789");
});
