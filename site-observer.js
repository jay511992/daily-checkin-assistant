(() => {
  // Only the actual OAuth response establishes login and reward success.
  // No code, state, cookie, access token, or full user object leaves this page.
  function isCallback(value) {
    try {
      const url = new URL(value, location.href);
      return url.origin === location.origin && url.pathname === "/api/oauth/github";
    } catch { return false; }
  }

  function accountId(value) {
    const id = typeof value === "string" && /^\d+$/.test(value) ? Number(value) : value;
    return Number.isSafeInteger(id) && id > 0 ? id : null;
  }

  async function report(body) {
    if (!body || typeof body.success !== "boolean") return;
    const user = body.data;
    const userId = accountId(user?.id);
    const result = {
      success: body.success && body.message !== "bind" && userId !== null,
      checkedIn: typeof user?.checked_in === "boolean" ? user.checked_in
        : user?.checked_in === 1 ? true : user?.checked_in === 0 ? false : null,
      quota: null,
      userId,
      username: typeof user?.username === "string" ? user.username.slice(0, 64) : ""
    };
    if (result.success) {
      for (let attempt = 0; attempt < 4 && result.quota === null; attempt++) {
        try {
          if (attempt) await new Promise(resolve => setTimeout(resolve, 250 * attempt));
          const response = await Reflect.apply(originalFetch, window, ["/api/user/self", {
            credentials: "include", cache: "no-store",
            headers: { Accept: "application/json", "New-API-User": String(userId) },
            signal: AbortSignal.timeout(10000)
          }]);
          const balance = await response.json();
          const current = balance?.success === true ? balance.data : null;
          if (response.ok && accountId(current?.id) === userId && typeof current?.quota === "number" && Number.isFinite(current.quota)) {
            result.quota = current.quota;
          }
        } catch {
          // Login state may become visible just after the OAuth callback response.
        }
      }
    }
    window.postMessage({ source: "air-outer-daily-login-v1", result }, location.origin);
  }

  function inspectResponse(url, method, response) {
    try {
      const parsed = new URL(url, location.href);
      if (parsed.origin !== location.origin) return;
      if (parsed.pathname === "/api/oauth/github" && method === "get") {
        response.clone().json().then(report).catch(() => {});
      }
    } catch {}
  }

  const originalFetch = window.fetch;
  window.fetch = async function (...args) {
    const response = await Reflect.apply(originalFetch, this, args);
    const request = args[0] instanceof Request ? args[0] : null;
    const url = request ? request.url : args[0];
    const method = (args[1]?.method || request?.method || "get").toLowerCase();
    inspectResponse(url, method, response);
    return response;
  };

  const open = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function (method, url, ...rest) {
    // Remove a previous listener if this XHR instance is reused.
    if (this.__airOuterListener) this.removeEventListener("load", this.__airOuterListener);
    if (isCallback(url)) {
      this.__airOuterListener = () => {
        try {
          const body = this.responseType === "json" ? this.response : JSON.parse(this.responseText);
          if (String(method).toLowerCase() === "get") void report(body);
        } catch {}
      };
      this.addEventListener("load", this.__airOuterListener);
    }
    return Reflect.apply(open, this, [method, url, ...rest]);
  };
})();
