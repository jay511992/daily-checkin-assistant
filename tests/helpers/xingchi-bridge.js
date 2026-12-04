import { readFile } from "node:fs/promises";
import { runInNewContext } from "node:vm";

const source = await readFile(new URL("../../xingchi-bridge.js", import.meta.url), "utf8");
export const OLD_TOKEN = "expired-demo-auth-token-123456";
export const NEW_TOKEN = "restored-demo-auth-token-123456";
export const statusResponse = (claimed = false, extra = {}) => ({
  ok: true, httpStatus: 200, body: { code: 0, data: { enabled: true, claimed_today: claimed, ...extra } }
});
export const rewardResponse = { ok: true, httpStatus: 200, body: { code: 0, data: { status: { claimed_today: true }, amount: 300 } } };
export const expiredResponse = { ok: false, httpStatus: 401, body: { code: "TOKEN_EXPIRED" } };

export async function createBridge({ token = OLD_TOKEN, url = "https://xingchiapi.com/dashboard", request, transport, remaining = 20 * 60 * 1000 } = {}) {
  const now = Date.now();
  const state = {
    now, token, location: new URL(url), context: { runId: "test-run", deadline: now + remaining },
    messages: [], requests: [], results: [], timers: []
  };
  async function sendMessage(message) {
    const copy = structuredClone(message);
    state.messages.push(copy);
    if (message.type === "XINGCHI_API_REQUEST") state.requests.push(copy);
    if (message.type === "XINGCHI_RESULT") state.results.push(copy.result);
    if (transport) return transport(message);
    if (message.type === "XINGCHI_TASK_CONTEXT") return state.context;
    if (message.type === "XINGCHI_API_REQUEST") {
      if (message.path === "/auth/me") return { ok: true, httpStatus: 200, body: { code: 0, data: { id: 18, balance: 12.5 } } };
      return request ? request(message, state) : message.method === "GET" ? statusResponse() : rewardResponse;
    }
    return { ok: true };
  }
  runInNewContext(source, {
    chrome: { runtime: { onMessage: { addListener() {} }, sendMessage } }, location: state.location,
    localStorage: { getItem: key => key === "auth_token" ? state.token : null },
    Date: { now: () => state.now },
    setTimeout(callback, delay) { state.timers.push({ callback, at: state.now + delay }); }
  });
  const flush = async () => {
    for (let i = 0; i < 3; i++) await new Promise(resolve => setImmediate(resolve));
  };
  const advance = async ms => {
    state.now += ms;
    const due = state.timers.filter(timer => timer.at <= state.now);
    state.timers = state.timers.filter(timer => timer.at > state.now);
    for (const timer of due) timer.callback();
    await flush();
  };
  await flush();
  return { state, flush, advance };
}
