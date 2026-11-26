(() => {
  let runId = null;
  let finished = false;
  let busy = false;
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

  async function request(path, method = "GET") {
    const token = authToken();
    if (!token) throw new Error("needs_login");
    const response = await send({ type: "XINGCHI_API_REQUEST", runId, path, method, token });
    if (response?.error) throw new Error(response.error);
    let body = response?.body;
    if ([401, 403].includes(response?.httpStatus) || [401, 403].includes(body?.code) || body?.code === "UNAUTHORIZED") throw new Error("needs_login");
    if (body?.code !== undefined && body.code !== 0 && body.code !== "CHECKIN_ALREADY_CLAIMED" && body.reason !== "CHECKIN_ALREADY_CLAIMED") {
      throw new Error(typeof body.message === "string" ? body.message.slice(0, 160) : "星驰 API 请求失败");
    }
    if (body?.code === 0 && body.data && typeof body.data === "object") body = body.data;
    return { httpStatus: response?.httpStatus, ok: response?.ok, body };
  }

  async function getStatus() {
    const { ok, body } = await request("/user/checkin");
    if (!ok || !body || typeof body !== "object" || typeof body.enabled !== "boolean" ||
        typeof body.claimed_today !== "boolean") {
      throw new Error(typeof body?.message === "string" ? body.message.slice(0, 160) : "读取星驰 API 签到状态失败");
    }
    const amount = Number(body.amount);
    return {
      enabled: body.enabled,
      claimedToday: body.claimed_today,
      amount: Number.isFinite(amount) && amount >= 0 ? amount : null,
      totalAmount: Number.isFinite(Number(body.total_amount)) && Number(body.total_amount) >= 0 ? Number(body.total_amount) : null,
      totalCount: Number.isFinite(Number(body.total_count)) && Number(body.total_count) >= 0 ? Number(body.total_count) : null
    };
  }

  async function checkin() {
    if (!runId || busy || finished) return;
    busy = true;
    try {
      const initial = await getStatus();
      if (!initial.enabled) {
        finish("error", "星驰 API 当前未开放每日签到");
        return;
      }
      if (initial.claimedToday) {
        finish("already_checked_in", `星驰 API 今天已签到${initial.totalAmount === null ? "" : `，累计领取 ${initial.totalAmount} 额度`}`, {
          amount: initial.amount,
          balance: null
        });
        return;
      }

      const { ok, httpStatus, body } = await request("/user/checkin", "POST");
      if (!ok || !body || typeof body !== "object") {
        throw new Error(typeof body?.message === "string" ? body.message.slice(0, 160) : `签到请求失败 (${httpStatus})`);
      }
      if (body.reason === "CHECKIN_ALREADY_CLAIMED" || body.code === "CHECKIN_ALREADY_CLAIMED") {
        finish("already_checked_in", "星驰 API 今天已签到", { amount: initial.amount });
        return;
      }
      if (body.status && typeof body.status === "object" && body.status.claimed_today === true) {
        const amount = Number(body.amount);
        const reward = Number.isFinite(amount) && amount >= 0 ? amount : initial.amount;
        finish("rewarded", `星驰 API 签到成功${reward === null ? "" : `，领取 +${reward} 额度`}`, {
          amount: reward,
          balance: null
        });
        return;
      }
      throw new Error(typeof body.message === "string" ? body.message.slice(0, 160) : "站点未确认签到成功");
    } catch (error) {
      const message = String(error?.message || "请检查账号状态和网络").slice(0, 160);
      const status = message === "needs_login" || /unauthori[sz]ed|登录|token/i.test(message)
        ? "needs_login"
        : /验证码|captcha|turnstile|verification|安全验证/i.test(message) ? "needs_attention" : "error";
      finish(status, status === "needs_login"
        ? "请在星驰 API 页面登录账号后重新执行签到"
        : `星驰 API 签到请求失败：${message}`);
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
      if (!authToken()) {
        finish("needs_login", "请在星驰 API 页面手动登录，然后再次点击“立即执行”");
        return;
      }
      await checkin();
    } catch (error) {
      if (runId) finish("error", `星驰 API 任务未完成：${String(error?.message || "请检查站点").slice(0, 140)}`);
    }
  }

  void initialize();
})();
