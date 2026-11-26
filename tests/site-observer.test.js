import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { SITE } from "../core.js";

const observer = await readFile(new URL("../site-observer.js", import.meta.url), "utf8");

async function observeLogin(loginId, balanceId) {
  const headers = [];
  let report;
  const reported = new Promise(resolve => { report = resolve; });
  const window = {
    async fetch(path, options) {
      if (path === "/api/oauth/github") return Response.json({ success: true, data: { id: loginId, checked_in: true } });
      assert.equal(path, "/api/user/self");
      headers.push(options.headers["New-API-User"]);
      return Response.json({ success: true, data: { id: balanceId, quota: 100 } });
    },
    postMessage({ result }) { report(result); }
  };
  runInNewContext(observer, {
    window, URL, Request, AbortSignal, location: new URL(SITE), XMLHttpRequest: class {},
    setTimeout: callback => setTimeout(callback, 0)
  });
  await window.fetch("/api/oauth/github");
  return { result: await reported, headers };
}

test("Agent Router reads the balance for the account returned by each login", async () => {
  for (const id of [7, 42]) {
    const { result, headers } = await observeLogin(String(id), id);
    assert.equal(result.success, true);
    assert.equal(result.userId, id);
    assert.equal(result.quota, 100);
    assert.deepEqual(headers, [String(id)]);
  }
});

test("Agent Router discards another account's balance and rejects invalid login IDs", async () => {
  const mismatch = await observeLogin(7, 42);
  assert.equal(mismatch.result.quota, null);
  assert.deepEqual(mismatch.headers, Array(4).fill("7"));
  for (const invalid of [null, 0, -1, true, "invalid"]) {
    const { result, headers } = await observeLogin(invalid, invalid);
    assert.equal(result.success, false);
    assert.equal(result.userId, null);
    assert.deepEqual(headers, []);
  }
});
