(() => {
  let runId = null;
  let pendingResult = null;
  let sent = false;
  const send = message => chrome.runtime.sendMessage(message);

  async function forwardResult() {
    if (!runId || !pendingResult || sent) return;
    sent = true;
    try {
      const response = await send({ type: "OAUTH_RESULT", runId, result: pendingResult });
      if (!response?.ok) sent = false;
    } catch { sent = false; }
  }

  window.addEventListener("message", event => {
    if (event.source !== window || event.origin !== location.origin || event.data?.source !== "air-outer-daily-login-v1") return;
    const value = event.data.result;
    if (event.data.type) return;
    if (!value || typeof value.success !== "boolean") return;
    pendingResult = {
      success: value.success,
      checkedIn: typeof value.checkedIn === "boolean" ? value.checkedIn : null,
      userId: Number.isInteger(value.userId) ? value.userId : null,
      quota: typeof value.quota === "number" && Number.isFinite(value.quota) ? value.quota : null,
      username: typeof value.username === "string" ? value.username.slice(0, 64) : ""
    };
    void forwardResult();
  });

  async function getJson(path) {
    const response = await fetch(path, {
      credentials: "include", cache: "no-store", signal: AbortSignal.timeout(25000),
      headers: { Accept: "application/json" }
    });
    if (!response.ok) throw new Error("站点请求失败");
    const body = await response.json();
    if (body.success !== true) throw new Error("站点返回失败");
    return body.data;
  }

  async function prepare() {
    try {
      const status = await getJson("/api/status");
      if (!status.github_oauth || !status.github_client_id) throw new Error("站点未启用 GitHub 登录");
      const state = await getJson("/api/oauth/state?mode=login");
      if (typeof state !== "string" || !state) throw new Error("OAuth 状态无效");
      localStorage.setItem("oauth_mode", "login");
      const auth = new URL("https://github.com/login/oauth/authorize");
      auth.searchParams.set("client_id", status.github_client_id);
      auth.searchParams.set("state", state);
      auth.searchParams.set("scope", "user:email");
      const canonical = status.server_address ? new URL(status.server_address).origin : "";
      const quotaPerUnit = Number(status.quota_per_unit);
      const result = await send({ type: "PREPARED", runId, clientId: status.github_client_id, authUrl: auth.href, canonical,
        quotaPerUnit, displayInCurrency: status.display_in_currency === true });
      if (!result?.ok) throw new Error("无法开始 OAuth 登录");
    } catch {
      await send({ type: "PREPARE_FAILED", runId }).catch(() => {});
    }
  }

  send({ type: "TASK_CONTEXT" }).then(context => {
    if (!context?.runId) return;
    runId = context.runId;
    void forwardResult();
    if (context.prepare) void prepare();
  }).catch(() => {});
})();
