import { readFile } from "node:fs/promises";
import { runInNewContext } from "node:vm";

const source = await readFile(new URL("../../freegg-bridge.js", import.meta.url), "utf8");
export async function createFreeggBridge({ transport, page = "overview", url = "https://freegg.app/dashboard/overview", readyState = "complete", remaining = 1200000, topFrame = true, httpStatus = 200, navigationUrl = url } = {}) {
  const state = {
    now: Date.now(), location: new URL(url), page, readyState, httpStatus, navigationUrl,
    context: null, messages: [], results: [], timers: [], skeleton: false, mainBusy: false, mainSkeleton: false, mainPulse: false, metrics: true, nav: true, heading: true, values: true
  };
  state.context = { runId: "freegg-run", deadline: state.now + remaining };
  const node = (innerText, href) => ({ innerText, getClientRects: () => [1], getAttribute: name => name === "href" ? href : null });
  const main = node("");
  main.matches = selector => {
    if (selector === '[aria-busy="true"], [data-slot="skeleton"], .animate-pulse') return state.mainBusy || state.mainSkeleton || state.mainPulse;
    throw new Error(`unhandled main matches selector: ${selector}`);
  };
  Object.defineProperty(main, "innerText", { get: () => state.metrics ? "概览 历史使用情况 请求计数 近 24 小时消耗" : "概览" });
  main.querySelectorAll = selector => {
    if (selector.includes("aria-busy")) return state.skeleton ? [node("")] : [];
    if (selector.includes("role=\"heading\"")) return state.heading ? [node("概览")] : [];
    if (selector === ".tabular-nums") return state.values ? [node("$0.00"), node("0")] : [];
    throw new Error(`unhandled main selector: ${selector}`);
  };
  const document = {
    get readyState() { return state.readyState; },
    querySelectorAll(selector) {
      if (selector.startsWith("input")) return state.page === "login" || state.page === "challenge" ? [node("")] : [];
      if (selector.includes("role=\"alert\"")) return [node(state.page === "error" ? "Something went wrong" : state.page === "login" ? "登录" : "概览")];
      if (selector.includes("role=\"heading\"")) return state.heading ? [node("概览")] : [];
      if (selector.startsWith("main")) return state.page === "blank" ? [] : [main];
      if (selector === "a[href]") return state.nav ? [node("概览", "/dashboard/overview"), node("API Keys", "/keys")] : [];
      throw new Error(`unhandled document selector: ${selector}`);
    }
  };
  const window = {};
  window.top = topFrame ? window : {};
  runInNewContext(source, {
    window, document, getComputedStyle: () => ({ display: "block", visibility: "visible", opacity: "1" }),
    location: state.location, URL, Date: { now: () => state.now },
    performance: { getEntriesByType: () => [{ responseStatus: state.httpStatus, name: state.navigationUrl }] },
    chrome: { runtime: { async sendMessage(message) {
      const copy = structuredClone(message);
      state.messages.push(copy);
      if (message.type === "FREEGG_TASK_RESULT") state.results.push(copy.result);
      return transport ? transport(copy) : message.type === "FREEGG_TASK_CONTEXT" ? state.context : { ok: true };
    } } },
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
