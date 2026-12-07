(() => {
  if (window.top !== window || location.origin !== "https://openminds.one") return;
  const validToken = value => typeof value === "string" && value.length >= 20 && value.length <= 8192;
  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (window.top !== window || location.origin !== "https://openminds.one" ||
        message?.type !== "CAPTURE_PROTOCOL_ACCOUNT_TOKEN" || message.site !== "openminds") return;
    try {
      const token = localStorage.getItem("auth_token");
      if (!validToken(token)) return;
      const refreshToken = localStorage.getItem("refresh_token");
      const expiresAt = Number(localStorage.getItem("token_expires_at"));
      sendResponse({ token, ...(validToken(refreshToken) ? { refreshToken } : {}),
        ...(Number.isFinite(expiresAt) && expiresAt > 0 ? { expiresAt } : {}) });
    } catch {}
  });
  const claimPage = () => /^\/(?:custom\/claim|claim)\/?$/.test(location.pathname);
  if (!claimPage() && !/^\/login\/?$/.test(location.pathname)) return;

  const send = message => chrome.runtime.sendMessage(message);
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
    void send({ type: "OPENMINDS_TASK_RESULT", runId, result: { status, ...data } }).catch(() => {});
  }

  async function active() {
    const context = await send({ type: "OPENMINDS_TASK_CONTEXT" });
    return context?.runId === runId && context.deadline === deadline && Date.now() < deadline;
  }

  async function assertSession(token) {
    if (!await active()) throw new Error("cancelled");
    if (!claimPage() || localStorage.getItem("auth_token") !== token) throw new Error("session_changed");
  }

  async function request(token, path, method = "GET") {
    await assertSession(token);
    const response = await fetch(path, {
      method, credentials: "same-origin", cache: "no-store",
      headers: { Accept: "application/json", Authorization: `Bearer ${token}`, "X-User-UI-Request": "1" },
      signal: AbortSignal.timeout(25000)
    });
    await assertSession(token);
    if (response.status === 401) throw new Error("needs_login");
    if (response.status === 403) throw new Error("needs_attention");
    if (response.status === 409 && method === "POST") throw new Error("already_checked_in");
    const body = await response.json();
    await assertSession(token);
    if (body?.code === 401 || ["UNAUTHORIZED", "TOKEN_EXPIRED", "INVALID_TOKEN", "TOKEN_REVOKED", "TOKEN_REFRESH_FAILED"].includes(body?.code)) throw new Error("needs_login");
    if (body?.code === 403) throw new Error("needs_attention");
    if (!response.ok || !body || typeof body !== "object" || Array.isArray(body)) throw new Error("invalid_response");
    if (path === "/api/v1/auth/me") {
      if (body.code !== 0 || !body.data || typeof body.data !== "object" || Array.isArray(body.data)) throw new Error("invalid_response");
      return body.data;
    }
    return body;
  }

  async function checkIn(token) {
    const profile = await request(token, "/api/v1/auth/me");
    const userId = Number(profile.id);
    if (!Number.isSafeInteger(userId) || userId <= 0) throw new Error("invalid_response");
    const current = await request(token, "/claim/api/status");
    if (typeof current.enabled !== "boolean" || typeof current.claimed_today !== "boolean") throw new Error("invalid_response");
    if (current.claimed_today) {
      finish("already_checked_in", { amount: boundedNumber(current.claimed_amount), balance: boundedNumber(current.balance) });
      return;
    }
    if (!current.enabled) { finish("unavailable"); return; }
    const available = boundedNumber(current.available);
    if (available === null) throw new Error("invalid_response");
    if (available < 0.01) { finish("unavailable", { reason: "balance_full", balance: boundedNumber(current.balance) }); return; }
    let conflict = false;
    try { await request(token, "/claim/api/daily", "POST"); }
    catch (error) {
      if (error.message !== "already_checked_in") throw error;
      conflict = true;
    }
    const confirmed = await request(token, "/claim/api/status");
    if (confirmed.claimed_today !== true) throw new Error("invalid_response");
    finish(conflict ? "already_checked_in" : "rewarded", {
      amount: boundedNumber(confirmed.claimed_amount), balance: boundedNumber(confirmed.balance)
    });
  }

  async function initialize() {
    const context = await send({ type: "OPENMINDS_TASK_CONTEXT" });
    if (!context?.runId || !Number.isFinite(context.deadline) || Date.now() >= context.deadline) return;
    runId = context.runId;
    deadline = context.deadline;
    let rejectedToken = null;
    let rejections = 0;
    while (Date.now() < deadline - 10000 && await active()) {
      const token = localStorage.getItem("auth_token");
      if (validToken(token) && token !== rejectedToken && claimPage()) {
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
