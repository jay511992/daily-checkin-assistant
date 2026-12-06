(() => {
  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (window.top !== window || location.origin !== "https://xingchiapi.com" ||
        message?.type !== "CAPTURE_PROTOCOL_ACCOUNT_TOKEN" || message.site !== "xingchi") return;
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

  let runId = null;
  let finished = false;
  let busy = false;
  let loginDeadline = 0;
  const send = message => chrome.runtime.sendMessage(message);

  function finish(status, message, extra = {}) {
    if (!runId || finished) return;
    finished = true;
    void send({ type: "XINGCHI_RESULT", runId, result: { status, message, ...extra } }).catch(() => {});
  }

  function authToken() {
    try {
      const token = localStorage.getItem("auth_token");
      return typeof token === "string" && token.length > 0 && token.length < 8192 ? token : null;
    } catch { return null; }
  }

  function loginError(rejectedToken = null) {
    return Object.assign(new Error("needs_login"), { rejectedToken });
  }

  async function request(path, method = "GET", expectedToken = null) {
    const token = authToken();
    if (!token) throw loginError();
    if (expectedToken && token !== expectedToken) throw loginError(expectedToken);
    const response = await send({ type: "XINGCHI_API_REQUEST", runId, path, method, token });
    if (response?.error) throw new Error(response.error);
    let body = response?.body;
    const message = typeof body?.message === "string" ? body.message.slice(0, 160) : "";
    if (response?.httpStatus === 403 || Number(body?.code) === 403 || /验证码|captcha|turnstile|verification|安全验证/i.test(message)) {
      throw Object.assign(new Error(message || "请求被拒绝，请检查账号权限或站点安全验证"), { status: "needs_attention" });
    }
    if (response?.httpStatus === 401 || Number(body?.code) === 401 ||
        [body?.code, body?.reason].some(code => ["UNAUTHORIZED", "TOKEN_EXPIRED", "INVALID_TOKEN", "TOKEN_REVOKED", "TOKEN_REFRESH_FAILED"].includes(code))) {
      throw loginError(token);
    }
    if (body?.code !== undefined && body.code !== 0 && body.code !== "CHECKIN_ALREADY_CLAIMED" && body.reason !== "CHECKIN_ALREADY_CLAIMED") {
      throw new Error(message || "星驰 API 请求失败");
    }
    if (body?.code === 0 && body.data && typeof body.data === "object") body = body.data;
    return { httpStatus: response?.httpStatus, ok: response?.ok, body, token };
  }

  function amountOrNull(value) {
    if (typeof value !== "number" && !(typeof value === "string" && value.trim())) return null;
    const amount = Number(value);
    return Number.isFinite(amount) && amount >= 0 ? amount : null;
  }

  async function getStatus() {
    const { ok, body, token } = await request("/user/checkin");
    if (!ok || !body || typeof body !== "object" || typeof body.enabled !== "boolean" ||
        typeof body.claimed_today !== "boolean") {
      throw new Error(typeof body?.message === "string" ? body.message.slice(0, 160) : "读取星驰 API 签到状态失败");
    }
    return {
      enabled: body.enabled,
      claimedToday: body.claimed_today,
      amount: amountOrNull(body.amount),
      totalAmount: amountOrNull(body.total_amount),
      token
    };
  }

  async function waitForLogin(previousToken = null) {
    // The site's own startup/401 interceptor refreshes its session. Do not
    // rotate refresh tokens independently or finish before that work completes.
    while (runId && !finished && Date.now() < loginDeadline) {
      try {
        const context = await send({ type: "XINGCHI_TASK_CONTEXT" });
        if (context?.runId !== runId) { runId = null; return false; }
        const currentToken = authToken();
        if (currentToken && currentToken !== previousToken && !location.pathname.startsWith("/login")) return true;
      } catch {}
      await new Promise(resolve => setTimeout(resolve, 3000));
    }
    finish("needs_login", "星驰 API 登录会话未恢复，请在任务页面完成登录后重新执行签到");
    return false;
  }

  async function finishWithBalance(status, message, extra, token) {
    let balance = null;
    try {
      const profile = await request("/auth/me", "GET", token);
      if (profile.ok) balance = amountOrNull(profile.body?.balance);
    } catch {}
    finish(status, message, { ...extra, balance });
  }

  async function runCheckin() {
    const initial = await getStatus();
    if (initial.claimedToday) {
      await finishWithBalance("already_checked_in", `星驰 API 今天已签到${initial.totalAmount === null ? "" : `，累计领取 ${initial.totalAmount} 额度`}`, {
        amount: initial.amount
      }, initial.token);
      return;
    }
    if (!initial.enabled) {
      finish("error", "星驰 API 当前未开放每日签到");
      return;
    }

    // If the site renews its token or switches accounts after GET, re-query
    // before POST instead of submitting against a different login session.
    const { ok, httpStatus, body } = await request("/user/checkin", "POST", initial.token);
    if ((ok || httpStatus === 409) && (body?.reason === "CHECKIN_ALREADY_CLAIMED" || body?.code === "CHECKIN_ALREADY_CLAIMED")) {
      await finishWithBalance("already_checked_in", "星驰 API 今天已签到", {}, initial.token);
      return;
    }
    if (!ok || !body || typeof body !== "object") {
      throw new Error(typeof body?.message === "string" ? body.message.slice(0, 160) : `签到请求失败 (${httpStatus})`);
    }
    if (body.status && typeof body.status === "object" && body.status.claimed_today === true) {
      const reward = amountOrNull(body.amount);
      await finishWithBalance("rewarded", `星驰 API 签到成功${reward === null ? "" : `，领取 +${reward} 额度`}`, {
        amount: reward
      }, initial.token);
      return;
    }
    throw new Error(typeof body.message === "string" ? body.message.slice(0, 160) : "站点未确认签到成功");
  }

  async function checkin() {
    if (!runId || busy || finished) return;
    busy = true;
    try {
      for (let attempt = 0; attempt < 3 && runId && !finished; attempt++) {
        try {
          await runCheckin();
          return;
        } catch (error) {
          if (error?.message === "needs_login") {
            if (attempt === 2) {
              finish("error", "星驰 API 登录会话恢复后仍未通过验证，请检查账号状态后重试");
              return;
            }
            if (await waitForLogin(error.rejectedToken)) continue;
            return;
          }
          const message = String(error?.message || "请检查账号状态和网络").slice(0, 160);
          const status = error?.status === "needs_attention" || /验证码|captcha|turnstile|verification|安全验证/i.test(message)
            ? "needs_attention" : "error";
          finish(status, `星驰 API 签到请求失败：${message}`);
          return;
        }
      }
    } finally {
      busy = false;
    }
  }

  async function initialize() {
    if (location.origin !== "https://xingchiapi.com") return;
    try {
      const context = await send({ type: "XINGCHI_TASK_CONTEXT" });
      if (!context?.runId) return;
      runId = context.runId;
      loginDeadline = Math.min(Date.now() + 19 * 60 * 1000,
        Number.isFinite(context.deadline) ? context.deadline - 10000 : Infinity);
      if ((!authToken() || location.pathname.startsWith("/login")) && !(await waitForLogin())) return;
      await checkin();
    } catch (error) {
      if (runId) finish("error", `星驰 API 任务未完成：${String(error?.message || "请检查站点").slice(0, 140)}`);
    }
  }

  void initialize();
})();
