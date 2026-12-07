import { readFile } from "node:fs/promises";
import { runInNewContext } from "node:vm";

export async function createQingxiangBridge(options = {}) {
  const source = await readFile(new URL("../../qingxiang-bridge.js", import.meta.url), "utf8");
  const now = Date.now();
  const state = {
    now, location: new URL(options.url || "https://gogo.aiqingxiang.xyz/check-in"),
    token: options.token === undefined ? "qingxiang-page-access-1234567890" : options.token,
    context: { runId: "qingxiang-run", deadline: now + 1200000 },
    status: { enabled: true, checked_in_today: false, today_reward: 0.25, balance: 12.5, ...options.status },
    claim: { already_checked_in: false, reward_amount: 0.25, ...options.claim },
    requests: [], messages: [], results: [], timers: [], listeners: []
  };
  const window = {};
  window.top = options.topFrame === false ? {} : window;
  runInNewContext(source, {
    window, location: state.location, Date: { now: () => state.now },
    localStorage: { getItem(key) { return key === "auth_token" ? state.token : null; } },
    AbortSignal: { timeout: () => undefined },
    setTimeout(callback, delay) { state.timers.push({ callback, at: state.now + delay }); },
    fetch: async (path, init = {}) => {
      state.requests.push({ path, ...init });
      if (options.fetch) return options.fetch(path, init, state);
      if (init.method === "POST") state.status = { ...state.status, checked_in_today: true, balance: 12.75 };
      return Response.json({ code: 0, data: init.method === "POST" ? state.claim : state.status });
    },
    chrome: { runtime: {
      onMessage: { addListener(listener) { state.listeners.push(listener); } },
      async sendMessage(message) {
        const copy = structuredClone(message);
        state.messages.push(copy);
        if (message.type === "QINGXIANG_TASK_RESULT") state.results.push(copy.result);
        return options.transport ? options.transport(copy)
          : message.type === "QINGXIANG_TASK_CONTEXT" ? state.context : { ok: true };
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
