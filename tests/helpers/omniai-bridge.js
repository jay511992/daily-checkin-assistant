import { readFile } from "node:fs/promises";
import { runInNewContext } from "node:vm";

const source = await readFile(new URL("../../omniai-bridge.js", import.meta.url), "utf8");

export async function createOmniaiBridge({
  transport, url = "https://sub.omniai.cc/checkin/", topFrame = true, token = "page-token",
  status = { enabled: true, can_checkin: true, checked_in: false, amount: 27, balance: 527 },
  claim = { amount: 27 }, statusHttp = 200, claimHttp = 200, requests = null, remaining = 1200000
} = {}) {
  const state = {
    now: Date.now(), location: new URL(url), topFrame, token, status, claim,
    statusHttp, claimHttp, requests: requests || [], messages: [], results: [], timers: [],
    context: { runId: "omniai-run", deadline: Date.now() + remaining }
  };
  const window = {};
  window.top = topFrame ? window : {};
  const response = (http, body) => ({ ok: http >= 200 && http < 300, status: http, async json() { return structuredClone(body); } });
  runInNewContext(source, {
    window, location: state.location,
    localStorage: { getItem(key) { if (key !== "auth_token") return null; return state.token; } },
    fetch: async (path, options = {}) => {
      const method = options.method || "GET";
      state.requests.push({ path, method, headers: options.headers });
      const payload = path === "/api/checkin/status" ? state.status : state.claim;
      const http = path === "/api/checkin/status" ? state.statusHttp : state.claimHttp;
      return response(http, { code: http >= 200 && http < 300 ? 0 : http, data: payload });
    },
    chrome: { runtime: { onMessage: { addListener() {} }, async sendMessage(message) {
      const copy = structuredClone(message);
      state.messages.push(copy);
      if (message.type === "OMNIAI_TASK_RESULT") state.results.push(copy.result);
      return transport ? transport(copy) : message.type === "OMNIAI_TASK_CONTEXT" ? state.context : { ok: true };
    } } },
    AbortSignal: { timeout: () => undefined }, Date: { now: () => state.now },
    setTimeout(callback, delay) { state.timers.push({ callback, at: state.now + delay }); }
  });
  const flush = async () => { for (let i = 0; i < 4; i++) await new Promise(resolve => setImmediate(resolve)); };
  const advance = async milliseconds => {
    state.now += milliseconds;
    const due = state.timers.filter(timer => timer.at <= state.now);
    state.timers = state.timers.filter(timer => timer.at > state.now);
    for (const timer of due) timer.callback();
    await flush();
  };
  await flush();
  return { state, advance, flush };
}
