import { clock } from "../../core.js";

let index = 0;

export async function createProtocolAccountWorker(context, options = {}) {
  const listeners = {};
  const event = name => ({ addListener(listener) { listeners[name] = listener; } });
  const stored = {
    settings: { enabled: false, apikeyEnabled: false, chatflowsEnabled: false, xingchiEnabled: false,
      freeggEnabled: false, omniaiEnabled: false, qingxiangEnabled: false, apifuliEnabled: false, openmindsEnabled: false, notify: false, autoClose: false, ...options.settings },
    state: { qingxiangLastSuccessDay: clock(Date.now(), "Asia/Shanghai").day,
      apifuliLastSuccessDay: clock(Date.now(), "Asia/Shanghai").day,
      openmindsLastSuccessDay: clock(Date.now(), "Asia/Shanghai").day, ...options.state },
    accounts: options.accounts ?? [], accountStates: options.accountStates ?? {}, logs: []
  };
  const tabs = options.tabs ?? [{ id: 20, url: "https://sub.omniai.cc/checkin/", active: true, status: "complete" }];
  const sentMessages = [], requests = [], created = [], removed = [], injected = [], alarms = new Map();
  const previousChrome = globalThis.chrome;
  const previousFetch = globalThis.fetch;
  globalThis.chrome = {
    runtime: {
      id: "test", getURL: file => `chrome-extension://test/${file}`,
      onMessage: event("message"), onStartup: event("startup"), onInstalled: event("installed")
    },
    storage: { local: {
      get: async keys => Array.isArray(keys)
        ? Object.fromEntries(keys.filter(key => key in stored).map(key => [key, structuredClone(stored[key])]))
        : structuredClone(stored),
      set: async value => Object.assign(stored, structuredClone(value))
    } },
    scripting: { executeScript: async details => {
      injected.push(details);
      return [{ frameId: 0, result: typeof options.authorization === "function"
        ? await options.authorization(details.args[0]) : options.authorization }];
    } },
    tabs: {
      query: async query => tabs.filter(tab => !query.active || tab.active).map(tab => structuredClone(tab)),
      sendMessage: async (id, message) => {
        sentMessages.push({ id, message });
        return options.capturedSession ?? (options.capturedToken ? { token: options.capturedToken } : undefined);
      },
      get: async id => { const tab = tabs.find(item => item.id === id); if (!tab) throw new Error("missing tab"); return structuredClone(tab); },
      create: async info => { const tab = { ...info, id: 100 + created.length, windowId: 1, status: "loading" }; created.push(tab); tabs.push(tab); return tab; },
      update: async id => ({ ...(tabs.find(item => item.id === id) || {}), windowId: 1 }),
      remove: async id => removed.push(id), onRemoved: event("removed")
    },
    windows: { update: async () => {} },
    alarms: {
      get: async name => alarms.get(name), create: async (name, value) => alarms.set(name, value),
      clear: async name => alarms.delete(name), onAlarm: event("alarm")
    },
    action: { setBadgeText: async () => {}, setBadgeBackgroundColor: async () => {} },
    notifications: { create: async () => {}, onClicked: event("click") },
    declarativeNetRequest: { updateSessionRules: async () => {} }
  };
  globalThis.fetch = async (url, init = {}) => {
    const request = { url: String(url), ...init, method: init.method || "GET", authorization: init.headers?.Authorization };
    requests.push(request);
    if (options.fetch) return options.fetch(request, requests.length - 1);
    return Response.json({ code: 0, data: request.url.endsWith("/auth/me") ? { id: 17, username: "alpha", balance: 10 }
      : { enabled: true, can_checkin: true, checked_in: false, balance: 10 } });
  };
  context.after(() => {
    if (previousChrome === undefined) delete globalThis.chrome;
    else globalThis.chrome = previousChrome;
    if (previousFetch === undefined) delete globalThis.fetch;
    else globalThis.fetch = previousFetch;
  });
  await import(options.moduleUrl || `../../background.js?protocol-account-test=${++index}`);
  const popup = { id: "test", url: "chrome-extension://test/popup.html" };
  const send = (message, sender = popup) => new Promise(resolve => listeners.message(message, sender, resolve));
  return { stored, listeners, tabs, sentMessages, requests, created, removed, injected, alarms, popup, send,
    snapshot: () => send({ type: "SNAPSHOT" }) };
}
