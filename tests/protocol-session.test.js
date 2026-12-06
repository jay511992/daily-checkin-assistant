import assert from "node:assert/strict";
import { runInNewContext } from "node:vm";
import test from "node:test";
import { refreshProtocolSession } from "../protocol-session.js";

const token = "test-session-access-" + "a".repeat(20);
const refreshToken = "test-session-refresh-" + "a".repeat(20);
const nextToken = "test-session-access-" + "b".repeat(20);
const nextRefreshToken = "test-session-refresh-" + "b".repeat(20);
const renewed = () => Response.json({ code: 0, data: {
  access_token: nextToken, refresh_token: nextRefreshToken, expires_in: 3600, token_type: "Bearer"
} });

test("refresh failures keep authorization, verification and temporary service failures distinct", async () => {
  for (const [status, expected] of [[401, "needs_login"], [403, "needs_attention"], [429, "error"], [503, "error"]]) {
    const result = await refreshProtocolSession({ site: "apikey", token, refreshToken }, {
      fetchImpl: async () => status < 500 ? new Response("site response", { status }) : Response.json({ code: status }, { status })
    });
    assert.deepEqual(result, { status: expected });
  }
  const result = await refreshProtocolSession({ site: "apikey", token, refreshToken }, {
    fetchImpl: async () => { throw new Error(`network error ${refreshToken}`); }
  });
  assert.deepEqual(result, { status: "error" });
});

test("missing refresh authorization does not send an invented refresh request", async () => {
  let calls = 0;
  assert.deepEqual(await refreshProtocolSession({ site: "apikey", token }, {
    fetchImpl: async () => { calls++; return renewed(); }
  }), { status: "needs_login" });
  assert.equal(calls, 0);
});

function pageSession(options = {}) {
  const storage = new Map(Object.entries({
    auth_token: token, refresh_token: refreshToken, auth_user: JSON.stringify({ id: 17 }), token_expires_at: "1",
    ...options.storage
  }));
  const window = {};
  window.top = window;
  const requests = [], locks = [];
  return {
    storage, requests, locks,
    run: () => runInNewContext(`(${refreshProtocolSession.toString()})(session)`, {
      session: { site: "xingchi", token, refreshToken, externalId: "17", page: true },
      window, location: new URL("https://xingchiapi.com/dashboard"), AbortSignal,
      navigator: { locks: { async request(name, work) { locks.push(name); return work(); } } },
      localStorage: { getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value) },
      fetch: async (url, init) => { requests.push({ url, ...init }); return options.fetch ? options.fetch(url, init, storage) : renewed(); }
    })
  };
}

test("the serialized page function rotates under the site's lock and keeps the browser session usable", async () => {
  const page = pageSession();
  const result = await page.run();
  assert.equal(result.status, "refreshed");
  assert.equal(result.token, nextToken);
  assert.deepEqual(page.locks, ["sub2api-auth-token-refresh"]);
  assert.equal(page.requests[0].url, "https://api.xingchiapi.com/api/v1/auth/refresh");
  assert.equal(page.requests[0].credentials, "omit");
  assert.equal(page.storage.get("auth_token"), nextToken);
  assert.equal(page.storage.get("refresh_token"), nextRefreshToken);
  assert.ok(Number(page.storage.get("token_expires_at")) > Date.now());
});

test("a session already renewed by the website is adopted after checking its server identity", async () => {
  const page = pageSession({
    storage: { auth_token: nextToken, refresh_token: nextRefreshToken, token_expires_at: String(Date.now() + 3600000) },
    fetch: () => Response.json({ code: 0, data: { id: 17 } })
  });
  const result = await page.run();
  assert.equal(result.token, nextToken);
  assert.equal(result.refreshToken, nextRefreshToken);
  assert.deepEqual(page.requests.map(request => request.method), ["GET"]);
  assert.equal(page.requests[0].url, "https://api.xingchiapi.com/api/v1/auth/me");
});

test("another browser account is never adopted or refreshed for a saved account", async () => {
  const page = pageSession({ storage: {
    auth_token: nextToken, refresh_token: nextRefreshToken, auth_user: JSON.stringify({ id: 18 })
  } });
  assert.equal((await page.run()).status, "unavailable");
  assert.equal(page.requests.length, 0);
});

test("a stale local identity cannot make another user's access token replace a saved login", async () => {
  const page = pageSession({
    storage: { auth_token: nextToken, refresh_token: nextRefreshToken, token_expires_at: String(Date.now() + 3600000) },
    fetch: () => Response.json({ code: 0, data: { id: 18 } })
  });
  assert.equal((await page.run()).status, "unavailable");
  assert.deepEqual(page.requests.map(request => request.method), ["GET"]);
});

test("switching browser accounts during refresh does not overwrite the new browser login", async () => {
  const page = pageSession({ fetch(_url, _init, storage) {
    storage.set("auth_token", "other-account-access-token-12345");
    storage.set("refresh_token", "other-account-refresh-token-12345");
    return renewed();
  } });
  const result = await page.run();
  assert.equal(result.token, nextToken);
  assert.equal(page.storage.get("auth_token"), "other-account-access-token-12345");
  assert.equal(page.storage.get("refresh_token"), "other-account-refresh-token-12345");
});
