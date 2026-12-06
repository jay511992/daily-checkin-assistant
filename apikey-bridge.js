(() => {
  const captureToken = message => {
    if (window.top !== window || location.origin !== "https://apikey.casa" ||
        message?.type !== "CAPTURE_PROTOCOL_ACCOUNT_TOKEN" || message.site !== "apikey") return undefined;
    try {
      const token = localStorage.getItem("auth_token");
      if (typeof token !== "string" || token.length < 20 || token.length > 8192) return undefined;
      const refreshToken = localStorage.getItem("refresh_token");
      const expiresAt = Number(localStorage.getItem("token_expires_at"));
      return { token,
        ...(typeof refreshToken === "string" && refreshToken.length >= 20 && refreshToken.length <= 8192 ? { refreshToken } : {}),
        ...(Number.isFinite(expiresAt) && expiresAt > 0 ? { expiresAt } : {}) };
    } catch { return undefined; }
  };
  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    const result = captureToken(message);
    if (result) sendResponse(result);
  });

  let runId = null;
  let checked = false;
  let busy = false;
  let user = null;
  const send = message => chrome.runtime.sendMessage(message);

  function finish(status, message, extra = {}) {
    if (!runId) return;
    void send({ type: "APIKEY_RESULT", runId, result: { status, message, ...extra } }).catch(() => {});
  }

  async function request(path, method = "GET", body, authenticated = true) {
    const headers = { Accept: "application/json", "Content-Type": "application/json" };
    const token = authenticated ? localStorage.getItem("auth_token") : null;
    if (token) headers.Authorization = `Bearer ${token}`;
    const response = await fetch(`/api/v1${path}`, {
      method, headers, credentials: "include", cache: "no-store",
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(25000)
    });
    let json;
    try { json = await response.json(); } catch { throw new Error("站点返回无效响应"); }
    if (!response.ok || ("code" in (json || {}) && json.code !== 0)) {
      throw new Error(typeof json?.message === "string" ? json.message : `请求失败 (${response.status})`);
    }
    return json?.data !== undefined ? json.data : json;
  }

  async function checkin() {
    if (busy || !runId || checked) return;
    busy = true;
    checked = true;
    try {
      if (!user) user = await request("/auth/me");
      if (!Number.isInteger(Number(user?.id)) || Number(user.id) <= 0) {
        finish("error", "apikey.casa 登录状态无效，已停止签到");
        return;
      }
      const before = typeof user.balance === "number" && Number.isFinite(user.balance) ? user.balance : null;
      const availability = await request("/redeem/checkin");
      if (availability?.checked_in === true || availability?.checkedIn === true) {
        finish("already_checked_in", `apikey.casa 今天已签到${typeof availability.reward === "number" ? `，今日奖励 $${availability.reward.toFixed(2)}` : ""}`, {
          userId: Number(user.id), amount: typeof availability.reward === "number" && Number.isFinite(availability.reward) ? availability.reward : null,
          balance: before
        });
        return;
      }
      if (availability?.enabled === false || (typeof availability?.reward === "number" && availability.reward <= 0)) {
        finish("error", "apikey.casa 今日签到尚未开放", { userId: Number(user.id), balance: before });
        return;
      }
      const result = await request("/redeem/checkin", "POST");
      if (!(result?.checked_in === true || result?.checkedIn === true)) {
        finish("error", "站点没有确认签到成功；已停止自动操作，请检查任务页面", {
          userId: Number(user.id), amount: Number.isFinite(Number(result?.reward)) ? Number(result.reward) : null,
          balance: before
        });
        return;
      }
      let updated = null;
      try { updated = await request("/auth/me"); } catch {}
      const balance = typeof updated?.balance === "number" && Number.isFinite(updated.balance) ? updated.balance : null;
      const reward = typeof result.reward === "number" && Number.isFinite(result.reward) ? result.reward
        : typeof availability.reward === "number" && Number.isFinite(availability.reward) ? availability.reward : null;
      finish("rewarded", `apikey.casa 签到成功${reward === null ? "" : `，已领取 $${reward.toFixed(2)}`}`, {
        userId: Number(user.id), amount: reward, balance, balanceBefore: before,
        balanceDelta: before === null || balance === null ? null : balance - before
      });
    } catch (error) {
      const text = String(error.message || "请检查登录状态和网络").slice(0, 150);
      const status = /unauthori[sz]ed|not authenticated|login|token|登录/i.test(text) ? "needs_login"
        : /双重|验证码|captcha|turnstile|verification/i.test(text) ? "needs_attention" : "error";
      finish(status, `apikey.casa ${status === "needs_login" ? "登录状态无效" : "签到请求失败"}：${text}`, { userId: Number(user?.id) || null });
    } finally {
      busy = false;
    }
  }

  async function waitForManualLogin() {
    const deadline = Date.now() + 19 * 60 * 1000;
    while (runId && Date.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, 3000));
      try {
        const context = await send({ type: "APIKEY_TASK_CONTEXT" });
        if (context?.runId !== runId) return;
        user = await request("/auth/me");
        if (!Number.isInteger(Number(user?.id)) || Number(user.id) <= 0) {
          finish("error", "apikey.casa 登录状态无效，已停止签到");
          return;
        }
        await checkin();
        return;
      } catch {}
    }
    if (runId) finish("needs_login", "请先在任务页面手动登录 apikey.casa；登录成功后会自动继续签到");
  }

  async function initialize() {
    if (location.origin !== "https://apikey.casa") return;
    try {
      const context = await send({ type: "APIKEY_TASK_CONTEXT" });
      if (!context?.runId) return;
      runId = context.runId;
      try {
        user = await request("/auth/me");
      } catch {
        void waitForManualLogin();
        return;
      }
      if (!Number.isInteger(Number(user?.id)) || Number(user.id) <= 0) {
        finish("error", "apikey.casa 登录状态无效，已停止签到");
        return;
      }
      await checkin();
    } catch (error) {
      if (runId) finish("error", `apikey.casa 任务未完成：${String(error.message || "请检查站点").slice(0, 140)}`);
    }
  }

  void initialize();
})();
