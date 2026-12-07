import { clock, FREEGG_SITE, RUN_TIMEOUT } from "../../core.js";

let index = 0;
export async function createFreeggWorker(context, options = {}) {
  const now = Date.now();
  const listeners = {};
  const event = name => ({ addListener(listener) { listeners[name] = listener; } });
  const defaultState = { omniaiLastSuccessDay: clock(now, "Asia/Shanghai").day, qingxiangLastSuccessDay: clock(now, "Asia/Shanghai").day,
    apifuliLastSuccessDay: clock(now, "Asia/Shanghai").day, openmindsLastSuccessDay: clock(now, "Asia/Shanghai").day };
  const stored = {
    settings: { enabled: false, apikeyEnabled: false, chatflowsEnabled: false, xingchiEnabled: false, freeggEnabled: false, omniaiEnabled: false, qingxiangEnabled: false, apifuliEnabled: false, openmindsEnabled: false, notify: false, autoClose: false, ...options.settings },
    state: options.state ? { ...defaultState, ...options.state }
      : { ...defaultState, run: { id: "freegg-run", task: "freegg", stage: "freegg", tabId: 5, startedAt: now, timeoutSet: true } }, logs: []
  };
  const tabs = new Map([[5, { id: 5, windowId: 1, url: `${FREEGG_SITE}/dashboard/overview`, status: "complete" }]]);
  const alarms = new Map();
  const created = [], removed = [], requests = [], notifications = [], badges = [];
  const previousChrome = globalThis.chrome, previousFetch = globalThis.fetch;
  globalThis.chrome = {
    runtime: { id: "test", getURL: file => `chrome-extension://test/${file}`, onMessage: event("message"), onStartup: event("startup"), onInstalled: event("installed") },
    storage: { local: { get: async () => structuredClone(stored), set: async value => Object.assign(stored, structuredClone(value)) } },
    tabs: {
      get: async id => { if (!tabs.has(id)) throw new Error("missing tab"); return structuredClone(tabs.get(id)); },
      create: async info => { if (options.createFails) throw new Error("create failed"); const tab = { ...info, id: 10 + created.length, status: "loading" }; created.push(tab); tabs.set(tab.id, tab); return structuredClone(tab); },
      update: async id => ({ ...tabs.get(id), windowId: 1 }),
      remove: async id => { removed.push(id); tabs.delete(id); }, onRemoved: event("removed")
    },
    windows: { update: async () => {} },
    alarms: { get: async name => alarms.get(name), create: async (name, value) => alarms.set(name, value), clear: async name => alarms.delete(name), onAlarm: event("alarm") },
    action: { setBadgeText: async value => badges.push(value.text), setBadgeBackgroundColor: async () => {} },
    notifications: { create: async value => notifications.push(value), onClicked: event("click") },
    declarativeNetRequest: { updateSessionRules: async () => {} }
  };
  globalThis.fetch = async (...args) => { requests.push(args); throw new Error("FreeGG must not fetch an API"); };
  context.after(() => { globalThis.chrome = previousChrome; globalThis.fetch = previousFetch; });
  await import(`../../background.js?freegg-test=${++index}`);
  const popup = { id: "test", url: "chrome-extension://test/popup.html" };
  const sender = { tab: { id: 5 }, frameId: 0, url: `${FREEGG_SITE}/dashboard/overview` };
  const send = (message, from = sender) => new Promise(resolve => listeners.message(message, from, resolve));
  return { stored, listeners, tabs, alarms, created, removed, requests, notifications, badges, popup, sender, send,
    snapshot: () => send({ type: "SNAPSHOT" }, popup), expire: () => { stored.state.run.startedAt = Date.now() - RUN_TIMEOUT; } };
}
