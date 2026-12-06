(() => {
  if (window.top !== window || location.origin !== "https://sub.omniai.cc") return;
  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (window.top !== window || location.origin !== "https://sub.omniai.cc" ||
        message?.type !== "CAPTURE_PROTOCOL_ACCOUNT_TOKEN" || message.site !== "omniai") return;
    try {
      const token = localStorage.getItem("auth_token");
      if (typeof token !== "string" || token.length < 20 || token.length > 8192) return;
      const refreshToken = localStorage.getItem("refresh_token");
      const expiresAt = Number(localStorage.getItem("token_expires_at"));
      sendResponse({ token,
        ...(typeof refreshToken === "string" && refreshToken.length >= 20 && refreshToken.length <= 8192 ? { refreshToken } : {}),
        ...(Number.isFinite(expiresAt) && expiresAt > 0 ? { expiresAt } : {}) });
    } catch {}
  });
  if (!/^\/checkin\/?$/.test(location.pathname)) return;
  let runId = null;
  let finished = false;
  const send = message => chrome.runtime.sendMessage(message);
  const boundedNumber = value => {
    if (typeof value !== "number") return null;
    const number = Number(value);
    return Number.isFinite(number) && number >= 0 && number <= 1e15 ? number : null;
  };
  function finish(status, data = {}) {
    if (!runId || finished) return;
    finished = true;
    void send({ type: "OMNIAI_TASK_RESULT", runId, result: { status, ...data } }).catch(() => {});
  }
  async function request(path, method = "GET") {
    const token = localStorage.getItem("auth_token");
    if (typeof token !== "string" || !token || token.length > 8192) throw new Error("needs_login");
    const response = await fetch(path, {
      method,
      headers: { Accept: "application/json", Authorization: `Bearer ${token}` },
      credentials: "same-origin", cache: "no-store", signal: AbortSignal.timeout(25000)
    });
    let body;
    try { body = await response.json(); } catch { throw new Error("invalid_response"); }
    if (response.status === 401) throw new Error("needs_login");
    if (response.status === 409 || body?.code === 409) throw new Error("already_checked_in");
    if (response.status === 403) throw new Error(body?.message === "每日签到已暂停" ? "unavailable" : "needs_attention");
    if (!response.ok || body?.code !== 0 || !body.data || typeof body.data !== "object") {
      throw new Error(response.status >= 500 ? "service_error" : "invalid_response");
    }
    return body.data;
  }
  async function checkIn() {
    try {
      const current = await request("/api/checkin/status");
      if (current.checked_in === true) {
        finish("already_checked_in", { amount: boundedNumber(current.amount), balance: boundedNumber(current.balance) });
        return;
      }
      if (current.enabled !== true || current.can_checkin !== true) {
        finish("unavailable");
        return;
      }
      let claim;
      try { claim = await request("/api/checkin", "POST"); }
      catch (error) {
        if (error.message === "already_checked_in") {
          finish("already_checked_in", { amount: boundedNumber(current.amount), balance: boundedNumber(current.balance) });
          return;
        }
        throw error;
      }
      let updated = null;
      try { updated = await request("/api/checkin/status"); } catch {}
      finish("rewarded", {
        amount: boundedNumber(claim.amount),
        balance: boundedNumber(updated?.balance)
      });
    } catch (error) {
      const status = error.message === "needs_login" ? "needs_login"
        : error.message === "needs_attention" ? "needs_attention"
          : error.message === "unavailable" ? "unavailable" : "error";
      finish(status);
    }
  }
  void send({ type: "OMNIAI_TASK_CONTEXT" }).then(context => {
    if (!context?.runId || !Number.isFinite(context.deadline) || Date.now() >= context.deadline) return;
    runId = context.runId;
    return checkIn();
  }).catch(() => {});
})();
