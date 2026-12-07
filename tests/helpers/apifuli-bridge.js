import { readFile } from "node:fs/promises";
import { runInNewContext } from "node:vm";

export async function createApifuliBridge(options = {}) {
  const source = await readFile(new URL("../../apifuli-bridge.js", import.meta.url), "utf8");
  const now = Date.now();
  const state = {
    now, location: new URL(options.url || "https://apifuli.com/checkin"),
    token: options.token === undefined ? "apifuli-page-fixture".repeat(2) : options.token,
    context: { runId: "apifuli-run", deadline: now + 1200000 },
    profile: { id: 41, username: "fuli-a", balance: 12.5 },
    status: { enabled: true, checked_in: false, reward: 1, date: "2026-12-07", ...options.status },
    requests: [], messages: [], results: [], timers: [], listeners: []
  };
  const window = {};
  window.top = options.topFrame === false ? {} : window;
  runInNewContext(source, {
    window, location: state.location, Date: { now: () => state.now },
    localStorage: { getItem(key) { return key === "auth_token" ? state.token : options.storage?.[key] ?? null; } },
    AbortSignal: { timeout: () => undefined },
    setTimeout(callback, delay) { state.timers.push({ callback, at: state.now + delay }); },
    fetch: async (path, init = {}) => {
      state.requests.push({ path, ...init });
      if (options.fetch) return options.fetch(path, init, state);
      if (init.method === "POST") {
        state.status = { ...state.status, checked_in: true };
        state.profile = { ...state.profile, balance: 13.5 };
      }
      return Response.json({ code: 0, data: path.includes("/auth/me") ? state.profile : state.status });
    },
    chrome: { runtime: {
      onMessage: { addListener(listener) { state.listeners.push(listener); } },
      async sendMessage(message) {
        const copy = structuredClone(message);
        state.messages.push(copy);
        if (message.type === "APIFULI_TASK_RESULT") state.results.push(copy.result);
        return options.transport ? options.transport(copy)
          : message.type === "APIFULI_TASK_CONTEXT" ? state.context : { ok: true };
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
