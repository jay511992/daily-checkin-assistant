(() => {
  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (window.top !== window || location.origin !== "https://ai.chatflowsai.com" ||
        message?.type !== "CAPTURE_PROTOCOL_ACCOUNT_TOKEN" || message.site !== "chatflows") return;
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
  const send = message => chrome.runtime.sendMessage(message);

  function finish(status, message, extra = {}) {
    if (!runId || finished) return;
    finished = true;
    void send({ type: "CHATFLOWS_RESULT", runId, result: { status, message, ...extra } }).catch(() => {});
  }

  function authToken() {
    try {
      const token = localStorage.getItem("auth_token");
      return typeof token === "string" && token.length > 0 && token.length < 8192 ? token : null;
    } catch { return null; }
  }

  async function request(path, method = "GET") {
    const token = authToken();
    if (!token) throw new Error("needs_login");
    const response = await fetch(path, {
      method,
      credentials: "same-origin",
      cache: "no-store",
      headers: { Accept: "application/json", "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(25000)
    });
    let body;
    try { body = await response.json(); } catch { throw new Error("站点返回无效响应"); }
    if ([401, 403].includes(response.status) || [401, 403].includes(body?.code)) throw new Error("needs_login");
    return { response, body };
  }

  function statusData(body) {
    if (body?.code !== 0 || !body.data || typeof body.data !== "object" || typeof body.data.can_checkin !== "boolean") {
      throw new Error(typeof body?.message === "string" ? body.message.slice(0, 160) : "读取签到状态失败");
    }
    const balance = Number(body.data.balance);
    return {
      canCheckin: body.data.can_checkin === true,
      balance: Number.isFinite(balance) && balance >= 0 ? balance : null
    };
  }

  async function runCheckin() {
    if (!runId || busy || finished) return;
    busy = true;
    try {
      const initial = await request("/api/checkin/status");
      const current = statusData(initial.body);
      if (!current.canCheckin) {
        finish("already_checked_in", `ChatflowsAI 今天已签到${current.balance === null ? "" : `，当前余额 ${current.balance.toFixed(2)} 额度`}`, {
          balance: current.balance
        });
        return;
      }

      const submitted = await request("/api/checkin", "POST");
      const body = submitted.body;
      if (submitted.response.status === 409 || body?.code === 409) {
        let balance = current.balance;
        try { balance = statusData((await request("/api/checkin/status")).body).balance; } catch {}
        finish("already_checked_in", `ChatflowsAI 今天已签到${balance === null ? "" : `，当前余额 ${balance.toFixed(2)} 额度`}`, { balance });
        return;
      }
      if (!submitted.response.ok || body?.code !== 0 || !body.data || typeof body.data !== "object") {
        throw new Error(typeof body?.message === "string" ? body.message.slice(0, 160) : `签到请求失败 (${submitted.response.status})`);
      }

      let balance = null;
      try { balance = statusData((await request("/api/checkin/status")).body).balance; } catch {}
      const amount = Number(body.data.amount);
      const reward = Number.isFinite(amount) && amount >= 0 ? amount : null;
      finish("rewarded", `ChatflowsAI 签到成功${reward === null ? "" : `，领取 +${reward} 额度`}${balance === null ? "" : `，当前余额 ${balance.toFixed(2)} 额度`}`, {
        amount: reward,
        balance,
        balanceDelta: current.balance === null || balance === null ? null : balance - current.balance
      });
    } catch (error) {
      const message = String(error?.message || "请检查账号状态和网络").slice(0, 160);
      const status = message === "needs_login" || /unauthori[sz]ed|未登录|token|登录/i.test(message)
        ? "needs_login"
        : /验证码|captcha|turnstile|verification|安全验证/i.test(message) ? "needs_attention" : "error";
      if (status === "needs_login") void waitForLogin(authToken());
      else finish(status, `ChatflowsAI 签到请求失败：${message}`);
    } finally {
      busy = false;
    }
  }

  async function waitForLogin(previousToken = null) {
    const deadline = Date.now() + 19 * 60 * 1000;
    while (runId && !finished && Date.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, 3000));
      try {
        const context = await send({ type: "CHATFLOWS_TASK_CONTEXT" });
        if (context?.runId !== runId) return;
        const currentToken = authToken();
        if (!currentToken || currentToken === previousToken) continue;
        await runCheckin();
        return;
      } catch {}
    }
    if (runId && !finished) finish("needs_login", "请在 ChatflowsAI 页面完成登录后重新执行签到");
  }

  async function initialize() {
    if (location.origin !== "https://ai.chatflowsai.com") return;
    try {
      const context = await send({ type: "CHATFLOWS_TASK_CONTEXT" });
      if (!context?.runId) return;
      runId = context.runId;
      if (!authToken() || location.pathname.startsWith("/login")) {
        void waitForLogin(authToken());
        return;
      }
      await runCheckin();
    } catch (error) {
      if (runId) finish("error", `ChatflowsAI 任务未完成：${String(error?.message || "请检查站点").slice(0, 140)}`);
    }
  }

  void initialize();
})();
