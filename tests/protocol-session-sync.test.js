import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { runInNewContext } from "node:vm";
import test from "node:test";

const source = await readFile(new URL("../protocol-session-sync.js", import.meta.url), "utf8");

function load({ url = "https://apikey.casa/redeem", topFrame = true } = {}) {
  const storage = new Map(Object.entries({ auth_user: JSON.stringify({ id: 17 }),
    auth_token: "access-for-sync-test-" + "a".repeat(20), refresh_token: "refresh-for-sync-test-" + "a".repeat(20),
    token_expires_at: "1900000000000" }));
  const window = {};
  window.top = topFrame ? window : {};
  const events = new Map(), messages = [];
  let check;
  window.addEventListener = (name, listener) => events.set(name, listener);
  runInNewContext(source, {
    window, location: new URL(url), localStorage: { getItem: key => storage.get(key) ?? null },
    document: { addEventListener: (name, listener) => events.set(name, listener) },
    chrome: { runtime: { async sendMessage(message) { messages.push(message); return { ok: true }; } } },
    setInterval(work) { check = work; }
  });
  return { storage, messages, events, check: () => check?.() };
}

test("same-document token rotation and closing a tab publish the latest credentials without repeated messages", () => {
  const page = load();
  assert.equal(page.messages.length, 1);
  page.check();
  assert.equal(page.messages.length, 1);
  page.storage.set("auth_token", "access-for-sync-test-second-12345");
  page.storage.set("refresh_token", "refresh-for-sync-test-second-12345");
  page.check();
  assert.equal(page.messages.length, 2);
  assert.equal(page.messages[1].externalId, "17");
  assert.equal(page.messages[1].refreshToken, "refresh-for-sync-test-second-12345");
  page.storage.set("refresh_token", "refresh-for-sync-test-third-12345");
  page.events.get("pagehide")();
  assert.equal(page.messages.length, 3);
  assert.equal(page.messages[2].refreshToken, "refresh-for-sync-test-third-12345");
});

test("session observation stays in the declared top-level HTTPS sites", () => {
  assert.equal(load({ topFrame: false }).messages.length, 0);
  assert.equal(load({ url: "https://attacker.example/" }).messages.length, 0);
  assert.equal(load({ url: "http://apikey.casa/" }).messages.length, 0);
  const page = load();
  page.storage.set("auth_token", "short");
  page.check();
  assert.equal(page.messages.length, 1);
});

test("APIFuli page session rotation is attributed only to its own saved accounts", () => {
  const page = load({ url: "https://apifuli.com/checkin" });
  assert.equal(page.messages.length, 1);
  assert.equal(page.messages[0].site, "apifuli");
  assert.equal(page.messages[0].externalId, "17");
  page.storage.set("refresh_token", "fuli-rotated-refresh-fixture".repeat(2));
  page.check();
  assert.equal(page.messages.length, 2);
  assert.equal(page.messages[1].site, "apifuli");
  assert.equal(load({ url: "http://apifuli.com/checkin" }).messages.length, 0);
});

test("OpenMinds session rotation stays on its top-level origin and preserves account identity", () => {
  const page = load({ url: "https://openminds.one/custom/claim" });
  assert.equal(page.messages.length, 1);
  assert.equal(page.messages[0].site, "openminds");
  assert.equal(page.messages[0].externalId, "17");
  page.storage.set("refresh_token", "openminds-rotated-refresh-fixture".repeat(2));
  page.events.get("pagehide")();
  assert.equal(page.messages.length, 2);
  assert.equal(page.messages[1].site, "openminds");
  assert.equal(page.messages[1].externalId, "17");
  assert.equal(page.messages[1].refreshToken, "openminds-rotated-refresh-fixture".repeat(2));
  assert.equal(load({ url: "https://openminds.one/custom/claim", topFrame: false }).messages.length, 0);
  assert.equal(load({ url: "http://openminds.one/custom/claim" }).messages.length, 0);
});
