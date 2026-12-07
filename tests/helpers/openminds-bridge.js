import { readFile } from "node:fs/promises";
import { runInNewContext } from "node:vm";

export async function createOpenmindsBridge(options = {}) {
  const source = await readFile(new URL("../../openminds-bridge.js", import.meta.url), "utf8");
  const now = Date.now();
  const state = {
    now, location: new URL(options.url || "https://openminds.one/custom/claim"),
    token: options.token === undefined ? "openminds-page-fixture".repeat(2) : options.token,
    context: { runId: "openminds-run", deadline: now + 1200000 },
    profile: { id: 317, username: "open-a", balance: 191.34 },
    status: { enabled: true, claimed_today: false, claimed_amount: 0, available: 8.66, target_usd: 200, balance: 191.34, ...options.status },
    requests: [], results: [], timers: [], listeners: []
  };
  const window = {};
  window.top = options.topFrame === false ? {} : window;
  runInNewContext(source, {
    window, location: state.location, Date: { now: () => state.now },
    localStorage: { getItem: key => key === "auth_token" ? state.token : options.storage?.[key] ?? null },
    AbortSignal: { timeout: () => undefined },
    setTimeout(callback, delay) { state.timers.push({ callback, at: state.now + delay }); },
    fetch: async (path, init = {}) => {
      state.requests.push({ path, ...init });
      if (options.fetch) return options.fetch(path, init, state);
      if (init.method === "POST") state.status = { ...state.status, claimed_today: true, claimed_amount: 8.66, balance: 200 };
      return Response.json(path === "/api/v1/auth/me" ? { code: 0, data: state.profile }
        : init.method === "POST" ? { amount: 8.66 } : state.status);
    },
    chrome: { runtime: {
      onMessage: { addListener(listener) { state.listeners.push(listener); } },
      async sendMessage(message) {
        const copy = structuredClone(message);
        if (message.type === "OPENMINDS_TASK_RESULT") state.results.push(copy.result);
        return options.transport ? options.transport(copy)
          : message.type === "OPENMINDS_TASK_CONTEXT" ? state.context : { ok: true };
      }
    } }
  });
  const flush = async () => { for (let i = 0; i < 8; i++) await new Promise(resolve => setImmediate(resolve)); };
  await flush();
  return { state, flush, async advance(milliseconds) {
    state.now += milliseconds;
    const due = state.timers.filter(timer => timer.at <= state.now);
    state.timers = state.timers.filter(timer => timer.at > state.now);
    for (const timer of due) timer.callback();
    await flush();
  } };
}
