import { clock, OMNIAI_SITE } from "../../core.js";

let index = 0;

export async function createOmniaiWorker(context, options = {}) {
  const listeners = {};
  const event = name => ({ addListener(listener) { listeners[name] = listener; } });
  const stored = {
    settings: {
      enabled: false, apikeyEnabled: false, chatflowsEnabled: false, xingchiEnabled: false,
      freeggEnabled: false, omniaiEnabled: true, qingxiangEnabled: false, apifuliEnabled: false, openmindsEnabled: false, notify: false, autoClose: false,
      ...options.settings
    },
    state: { qingxiangLastSuccessDay: clock(Date.now(), "Asia/Shanghai").day, apifuliLastSuccessDay: clock(Date.now(), "Asia/Shanghai").day,
      openmindsLastSuccessDay: clock(Date.now(), "Asia/Shanghai").day, ...options.state },
    logs: []
  };
  const tabs = new Map();
  const alarms = new Map();
  const created = [], removed = [], requests = [], notifications = [], badges = [];
  const previousChrome = globalThis.chrome;
  const previousFetch = globalThis.fetch;
  globalThis.chrome = {
    runtime: {
      id: "test",
      getURL: file => `chrome-extension://test/${file}`,
      onMessage: event("message"), onStartup: event("startup"), onInstalled: event("installed")
    },
    storage: {
      local: {
        get: async () => structuredClone(stored),
        set: async value => Object.assign(stored, structuredClone(value))
      }
    },
    tabs: {
      get: async id => {
        if (!tabs.has(id)) throw new Error("missing tab");
        return structuredClone(tabs.get(id));
      },
      create: async info => {
        if (options.createFails) throw new Error("create failed");
        const tab = { ...info, id: 10 + created.length, windowId: 1, status: "loading" };
        created.push(tab);
        tabs.set(tab.id, tab);
        return structuredClone(tab);
      },
      update: async id => ({ ...tabs.get(id), windowId: 1 }),
      remove: async id => { removed.push(id); tabs.delete(id); },
      onRemoved: event("removed")
    },
    windows: { update: async () => {} },
    alarms: {
      get: async name => alarms.get(name),
      create: async (name, value) => alarms.set(name, value),
      clear: async name => alarms.delete(name),
      onAlarm: event("alarm")
    },
    action: {
      setBadgeText: async value => badges.push(value.text),
      setBadgeBackgroundColor: async () => {}
    },
    notifications: { create: async value => notifications.push(value), onClicked: event("click") },
    declarativeNetRequest: { updateSessionRules: async () => {} }
  };
  globalThis.fetch = async (...args) => { requests.push(args); throw new Error("OmniAI must use its page bridge"); };
  context.after(() => {
    globalThis.chrome = previousChrome;
    globalThis.fetch = previousFetch;
  });
  await import(`../../background.js?omniai-test=${++index}`);

  const popup = { id: "test", url: "chrome-extension://test/popup.html" };
  const senderFor = (run = stored.state.run) => ({
    tab: { id: run?.tabId }, frameId: 0, url: tabs.get(run?.tabId)?.url || `${OMNIAI_SITE}/checkin/`
  });
  const send = (message, sender = senderFor()) => new Promise(resolve => listeners.message(message, sender, resolve));
  return {
    stored, listeners, tabs, alarms, created, removed, requests, notifications, badges, popup, send, senderFor,
    snapshot: () => send({ type: "SNAPSHOT" }, popup),
    expire: () => { stored.state.run.startedAt = Date.now() - 20 * 60 * 1000; },
    async flush() { await send({ type: "SNAPSHOT" }, popup); }
  };
}
