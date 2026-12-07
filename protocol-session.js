// Self-contained so executeScript can run it under the website's refresh lock.
export async function refreshProtocolSession(session, { fetchImpl = fetch, signal } = {}) {
  const origins = {
    apikey: "https://apikey.casa", chatflows: "https://ai.chatflowsai.com",
    xingchi: "https://xingchiapi.com", omniai: "https://sub.omniai.cc", qingxiang: "https://gogo.aiqingxiang.xyz", apifuli: "https://apifuli.com",
    openminds: "https://openminds.one"
  };
  const origin = origins[session.site];
  if (!origin) return { status: "needs_login" };
  const apiOrigin = session.site === "xingchi" ? "https://api.xingchiapi.com" : origin;
  const validToken = value => typeof value === "string" && value.length >= 20 && value.length <= 8192;
  const failure = error => ({ status: signal?.aborted ? "cancelled"
    : ["needs_login", "needs_attention"].includes(error?.message) ? error.message : "error" });

  async function request(path, options = {}) {
    const response = await fetchImpl(`${apiOrigin}/api/v1/auth/${path}`, {
      method: "GET", credentials: "omit", cache: "no-store", ...options,
      // A dispatched refresh can rotate server credentials; retain its response after cancellation.
      signal: signal && path !== "refresh" ? AbortSignal.any([signal, AbortSignal.timeout(25000)]) : AbortSignal.timeout(25000)
    });
    if (response.status === 401) throw new Error("needs_login");
    if (response.status === 403) throw new Error("needs_attention");
    const body = await response.json();
    if (Number(body?.code) === 401 || ["UNAUTHORIZED", "TOKEN_EXPIRED", "INVALID_TOKEN", "TOKEN_REVOKED",
      "TOKEN_REFRESH_FAILED", "REFRESH_TOKEN_INVALID", "REFRESH_TOKEN_EXPIRED", "SESSION_BINDING_MISMATCH"].includes(body?.code)) {
      throw new Error("needs_login");
    }
    if (Number(body?.code) === 403) throw new Error("needs_attention");
    if (!response.ok || ("code" in body && body.code !== 0)) throw new Error("invalid_response");
    return body?.data !== undefined ? body.data : body;
  }

  async function renew(current) {
    if (!validToken(current.refreshToken)) return { status: "needs_login" };
    const body = await request("refresh", {
      method: "POST", headers: { Accept: "application/json", "Content-Type": "application/json" },
      body: JSON.stringify({ refresh_token: current.refreshToken })
    });
    const seconds = Number(body?.expires_in);
    if (!validToken(body?.access_token) || !validToken(body?.refresh_token) ||
        !Number.isFinite(seconds) || seconds <= 0 || seconds > 31536000) throw new Error("invalid_response");
    return { status: "refreshed", token: body.access_token, refreshToken: body.refresh_token,
      expiresAt: Date.now() + seconds * 1000 };
  }

  try {
    if (signal?.aborted) return { status: "cancelled" };
    if (!session.page) return await renew(session);
    if (window.top !== window || location.origin !== origin || !navigator.locks) return { status: "unavailable" };
    return await navigator.locks.request("sub2api-auth-token-refresh", async () => {
      const token = localStorage.getItem("auth_token");
      const refreshToken = localStorage.getItem("refresh_token");
      const expiresAt = Number(localStorage.getItem("token_expires_at"));
      let externalId;
      try { externalId = String(JSON.parse(localStorage.getItem("auth_user"))?.id); } catch {}
      const sameCredentials = token === session.token || (validToken(refreshToken) && refreshToken === session.refreshToken);
      if (!validToken(token) || (!sameCredentials && (!session.externalId || externalId !== session.externalId))) {
        return { status: "unavailable" };
      }
      let result;
      if (token !== session.token && Number.isFinite(expiresAt) && expiresAt > Date.now() + 30000) {
        result = { status: "refreshed", token, ...(validToken(refreshToken) ? { refreshToken } : {}), expiresAt };
      } else {
        result = await renew({ refreshToken });
        if (result.status !== "refreshed") return result;
        // A login switch during the request must never be overwritten.
        if (localStorage.getItem("auth_token") === token && localStorage.getItem("refresh_token") === refreshToken) {
          localStorage.setItem("auth_token", result.token);
          localStorage.setItem("refresh_token", result.refreshToken);
          localStorage.setItem("token_expires_at", String(result.expiresAt));
        }
      }
      if (!sameCredentials) {
        const profile = await request("me", { headers: { Accept: "application/json", Authorization: `Bearer ${result.token}` } });
        if (String(profile?.id) !== session.externalId) return { status: "unavailable" };
      }
      return result;
    });
  } catch (error) {
    return failure(error);
  }
}
