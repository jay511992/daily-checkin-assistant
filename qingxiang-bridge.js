(() => {
  if (window.top !== window || location.origin !== "https://gogo.aiqingxiang.xyz") return;
  const validToken = value => typeof value === "string" && value.length >= 20 && value.length <= 8192;
  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (window.top !== window || location.origin !== "https://gogo.aiqingxiang.xyz" ||
        message?.type !== "CAPTURE_PROTOCOL_ACCOUNT_TOKEN" || message.site !== "qingxiang") return;
    try {
      const token = localStorage.getItem("auth_token");
      if (!validToken(token)) return;
      const refreshToken = localStorage.getItem("refresh_token");
      const expiresAt = Number(localStorage.getItem("token_expires_at"));
      sendResponse({ token, ...(validToken(refreshToken) ? { refreshToken } : {}),
        ...(Number.isFinite(expiresAt) && expiresAt > 0 ? { expiresAt } : {}) });
    } catch {}
  });
  if (!/^\/(?:check-in|login)\/?$/.test(location.pathname)) return;

  const send = message => chrome.runtime.sendMessage(message);
  const statusPath = "/api/v1/check-in/status?timezone=Asia%2FShanghai";
  const boundedNumber = value => {
    if (typeof value !== "number" && !(typeof value === "string" && value.trim())) return null;
    const number = Number(value);
    return Number.isFinite(number) && number >= 0 && number <= 1e15 ? number : null;
  };
  let runId;
  let deadline;
  let finished = false;

  function finish(status, data = {}) {
    if (!runId || finished) return;
    finished = true;
    void send({ type: "QINGXIANG_TASK_RESULT", runId, result: { status, ...data } }).catch(() => {});
  }

  async function active() {
    const context = await send({ type: "QINGXIANG_TASK_CONTEXT" });
    return context?.runId === runId && context.deadline === deadline && Date.now() < deadline;
  }

  async function assertSession(token) {
    if (!await active()) throw new Error("cancelled");
    if (!/^\/check-in\/?$/.test(location.pathname) || localStorage.getItem("auth_token") !== token) throw new Error("session_changed");
  }

  async function request(token, path, method = "GET") {
    await assertSession(token);
    const response = await fetch(path, {
      method, credentials: "same-origin", cache: "no-store",
      headers: { Accept: "application/json", "Content-Type": "application/json", Authorization: `Bearer ${token}`, "X-User-UI-Request": "1" },
      signal: AbortSignal.timeout(25000)
    });
    if (response.status === 401) throw new Error("needs_login");
    if (response.status === 403) throw new Error("needs_attention");
    const body = await response.json();
    await assertSession(token);
    if (body?.code === 401) throw new Error("needs_login");
    if (body?.code === 403) throw new Error("needs_attention");
    if (response.status === 409 || body?.code === 409) throw new Error("already_checked_in");
    if (!response.ok || body?.code !== 0 || !body.data || typeof body.data !== "object" || Array.isArray(body.data)) throw new Error("invalid_response");
    return body.data;
  }

  async function checkIn(token) {
    const current = await request(token, statusPath);
    if (typeof current.enabled !== "boolean" || typeof current.checked_in_today !== "boolean") throw new Error("invalid_response");
    if (current.checked_in_today) {
      finish("already_checked_in", { amount: boundedNumber(current.today_reward), balance: boundedNumber(current.balance) });
      return;
    }
    if (!current.enabled) { finish("unavailable"); return; }
    let claim;
    let conflict = false;
    try { claim = await request(token, "/api/v1/check-in", "POST"); }
    catch (error) {
      if (error.message !== "already_checked_in") throw error;
      conflict = true;
    }
    const updated = await request(token, statusPath);
    if (updated.checked_in_today !== true) throw new Error("invalid_response");
    const alreadyChecked = conflict || claim?.already_checked_in === true;
    finish(alreadyChecked ? "already_checked_in" : "rewarded", {
      amount: alreadyChecked ? boundedNumber(updated.today_reward) : boundedNumber(claim?.reward_amount) ?? boundedNumber(updated.today_reward),
      balance: boundedNumber(updated.balance)
    });
  }

  async function initialize() {
    const context = await send({ type: "QINGXIANG_TASK_CONTEXT" });
    if (!context?.runId || !Number.isFinite(context.deadline) || Date.now() >= context.deadline) return;
    runId = context.runId;
    deadline = context.deadline;
    let rejectedToken = null;
    let rejections = 0;
    while (Date.now() < deadline - 10000 && await active()) {
      const token = localStorage.getItem("auth_token");
      if (validToken(token) && token !== rejectedToken && /^\/check-in\/?$/.test(location.pathname)) {
        try { await checkIn(token); return; }
        catch (error) {
          if (error.message === "cancelled") return;
          if (error.message !== "needs_login") {
            finish(["needs_attention", "session_changed"].includes(error.message) ? "needs_attention" : "error");
            return;
          }
          rejectedToken = token;
          if (++rejections >= 3) { finish("needs_login"); return; }
        }
      }
      await new Promise(resolve => setTimeout(resolve, 3000));
    }
    if (await active()) finish("needs_login");
  }
  void initialize().catch(() => finish("error"));
})();
