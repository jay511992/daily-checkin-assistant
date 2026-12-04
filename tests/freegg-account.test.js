import assert from "node:assert/strict";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { authorizeFreeggAccount } from "../freegg-account.js";

async function authorize(options = {}) {
  const calls = { grants: [], verification: [], removed: false, unmounted: false, cancelled: false, queryProvided: false, queryCleared: false };
  let listener;
  const auth = { user: { id: 21 }, session: { sid: "session-a" } };
  const effects = [];
  const cleanups = [];
  const window = {};
  window.top = options.topFrame === false ? {} : window;
  const store = { getState: () => ({ auth }), subscribe(callback) { listener = callback; return () => { listener = null; }; } };
  class Component { constructor(props) { this.props = props; } }
  const React = {
    Component,
    createElement: (type, props, ...children) => ({ type, props: { ...props, children: children.length === 1 ? children[0] : children } }),
    useEffect(effect) { effects.push(effect); }
  };
  class QueryClient { clear() { calls.queryCleared = true; } }
  function render(node) {
    if (!node || typeof node.type !== "function") return;
    if (node.type.prototype instanceof Component) render(new node.type(node.props).render());
    else render(node.type(node.props));
  }
  const modules = {
    52523: { n: store },
    8620: { BF: async () => ({ kind: options.loggedOut ? "anonymous" : "authenticated" }) },
    68413: React,
    77839: { E: QueryClient },
    96962: { Ht: ({ client, children }) => {
      assert.ok(client instanceof QueryClient);
      calls.queryProvided = true;
      return children;
    } },
    34869: { createRoot: () => ({
      render(node) {
        render(node);
        for (const effect of effects) cleanups.push(effect());
      },
      unmount() { calls.unmounted = true; for (const cleanup of cleanups) cleanup?.(); }
    }) },
    32859: {
      x9: () => {
        assert.equal(calls.queryProvided, true, "the native Passkey panel requires a QueryClientProvider");
        return null;
      },
      Yu: () => ({ dialogProps: {}, cancel() { calls.cancelled = true; }, async requestVerification(request) {
        calls.verification.push(request);
        if (options.changeAccount) { auth.user.id = 22; listener?.(); }
        return options.cancel ? null : { proof_token: "native-security-proof" };
      } })
    },
    8423: {
      bJ: async () => ({ max_tokens: 20, groups: [{ group: "personal", resources: [
        { resource: "self", actions: [{ action: "read", description_key: options.unknownScope ? "Different permission"
          : "View your profile, groups, and available models." }] }
      ] }] }),
      V4: async () => ({ items: options.atLimit ? Array(20).fill({}) : [] }),
      Q5: async (request, proof) => { calls.grants.push({ request, proof }); return { token: "official-dashboard-token-for-account-21" }; }
    }
  };
  const app = id => modules[id];
  app.e = async () => {};
  window.rspackChunknewapi_web = [];
  window.rspackChunknewapi_web.push = entry => { entry[2](app); return 0; };
  const result = await runInNewContext(`(${authorizeFreeggAccount.toString()})(${JSON.stringify({
    name: "A", existingIds: options.existingIds || [], pendingIds: options.pendingIds || []
  })})`, {
    window, location: new URL(options.url || "https://freegg.app/dashboard/overview"),
    crypto: { randomUUID: () => "test-operation" }, AbortController, setTimeout, clearTimeout,
    document: { body: { append() {} }, createElement: () => ({ remove() { calls.removed = true; } }) }
  });
  return { result: structuredClone(result), calls };
}

test("FreeGG explicit add obtains a durable personal read grant through native verification", async () => {
  const { result, calls } = await authorize();
  assert.equal(result.externalId, "21");
  assert.equal(result.token, "official-dashboard-token-for-account-21");
  assert.deepEqual(structuredClone(calls.grants), [{
    request: { name: "签到助手 · A", scopes: ["self:read"], expires_at: 0 }, proof: "native-security-proof"
  }]);
  assert.equal(calls.verification[0].scope, "access_token.generate");
  assert.equal(calls.unmounted, true);
  assert.equal(calls.removed, true);
  assert.equal(calls.queryProvided, true);
  assert.equal(calls.queryCleared, true);
});

test("FreeGG account registration requires a matching top-level page and login", async () => {
  assert.deepEqual((await authorize({ url: "https://example.com/" })).result, { error: "wrong_page" });
  assert.deepEqual((await authorize({ topFrame: false })).result, { error: "wrong_page" });
  const loggedOut = await authorize({ loggedOut: true });
  assert.deepEqual(loggedOut.result, { error: "needs_login" });
  assert.equal(loggedOut.calls.grants.length, 0);
});

test("FreeGG duplicate and pending identities avoid another token creation", async () => {
  const duplicate = await authorize({ existingIds: ["21"] });
  assert.deepEqual(duplicate.result, { error: "duplicate" });
  assert.equal(duplicate.calls.grants.length, 0);
  const pending = await authorize({ pendingIds: ["21"] });
  assert.deepEqual(pending.result, { externalId: "21", reuse: true });
  assert.equal(pending.calls.grants.length, 0);
});

test("FreeGG cancelled verification removes its UI and creates no grant", async () => {
  const { result, calls } = await authorize({ cancel: true });
  assert.deepEqual(result, { error: "cancelled" });
  assert.equal(calls.grants.length, 0);
  assert.equal(calls.unmounted, true);
  assert.equal(calls.removed, true);
});

test("FreeGG account changes during verification stop registration", async () => {
  const { result, calls } = await authorize({ changeAccount: true });
  assert.deepEqual(result, { error: "account_changed" });
  assert.equal(calls.grants.length, 0);
});

test("FreeGG unknown scopes and a full token list fail without broader authorization", async () => {
  const unknown = await authorize({ unknownScope: true });
  assert.deepEqual(unknown.result, { error: "page_changed" });
  assert.equal(unknown.calls.grants.length, 0);
  const full = await authorize({ atLimit: true });
  assert.deepEqual(full.result, { error: "token_limit" });
  assert.equal(full.calls.grants.length, 0);
});
