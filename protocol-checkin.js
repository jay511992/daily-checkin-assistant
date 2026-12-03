export const PROTOCOL_SITES = Object.freeze(["apikey", "chatflows", "xingchi", "omniai"]);

const ACCOUNT_API = Object.freeze({
  apikey: { origin: "https://apikey.casa", profile: "/api/v1/auth/me" },
  chatflows: { origin: "https://ai.chatflowsai.com", profile: "/api/checkin/status" },
  xingchi: { origin: "https://api.xingchiapi.com", profile: "/api/v1/user/checkin?timezone=Asia%2FShanghai" },
  omniai: { origin: "https://sub.omniai.cc", profile: "/api/checkin/status" }
});

const boundedNumber = value => {
  if (typeof value !== "number" && !(typeof value === "string" && value.trim())) return null;
  const number = Number(value);
  return Number.isFinite(number) && number >= 0 && number <= 1e15 ? number : null;
};

function assertToken(site, token) {
  if (!ACCOUNT_API[site] || typeof token !== "string" || token.length < 20 || token.length > 8192) {
    throw new Error("账号登录状态无效，请重新添加账号");
  }
}

async function apiRequest(site, token, path, method = "GET", fetchImpl = fetch, signal) {
  const config = ACCOUNT_API[site];
  const headers = { Accept: "application/json", Authorization: `Bearer ${token}` };
  const options = {
    method,
    credentials: "omit",
    cache: "no-store",
    headers,
    signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(25000)]) : AbortSignal.timeout(25000)
  };
  if (site === "xingchi") {
    headers["Content-Type"] = "application/json";
    headers["X-User-UI-Request"] = "1";
  }
  if (method === "POST" && site === "apikey") headers["Content-Type"] = "application/json";

  let response;
  try {
    response = await fetchImpl(`${config.origin}${path}`, options);
  } catch {
    if (signal?.aborted) throw new Error("cancelled");
    throw new Error("network");
  }

  if (signal?.aborted) throw new Error("cancelled");
  if (response.status === 401) throw new Error("needs_login");
  let body;
  try { body = await response.json(); } catch {
    if (response.status === 403) throw new Error("needs_attention");
    throw new Error("invalid_response");
  }
  if (site === "xingchi" && (response.status === 409 || body?.reason === "CHECKIN_ALREADY_CLAIMED" || body?.code === "CHECKIN_ALREADY_CLAIMED")) {
    return body;
  }
  if (response.status === 401 || body?.code === 401 || body?.code === "UNAUTHORIZED") throw new Error("needs_login");
  if (response.status === 403) {
    if (site === "omniai" && body?.message === "每日签到已暂停") throw new Error("unavailable");
    throw new Error("needs_attention");
  }
  if (!response.ok) throw new Error(response.status >= 500 ? "network" : "invalid_response");
  if (site !== "xingchi" && "code" in (body || {}) && body.code !== 0) {
    if (body.code === 409) throw new Error("already_checked_in");
    throw new Error("invalid_response");
  }
  return body;
}

function apiKeyData(body) {
  return body?.data !== undefined ? body.data : body;
}

function wrappedData(body) {
  if (body?.code !== 0 || !body.data || typeof body.data !== "object") throw new Error("invalid_response");
  return body.data;
}

function xingchiData(body) {
  if (body?.code !== undefined && body.code !== 0 && body.code !== "CHECKIN_ALREADY_CLAIMED" && body.reason !== "CHECKIN_ALREADY_CLAIMED") {
    throw new Error(body.code === 401 ? "needs_login" : body.code === 403 ? "needs_attention" : "invalid_response");
  }
  return body?.code === 0 && body.data && typeof body.data === "object" ? body.data : body;
}

function unauthorizedResult(error) {
  const status = error?.message === "needs_login" ? "needs_login"
    : error?.message === "needs_attention" ? "needs_attention"
      : error?.message === "unavailable" ? "unavailable"
        : error?.message === "cancelled" ? "cancelled" : "error";
  return { status };
}

function accountMetadata(site, data) {
  if (!data || typeof data !== "object") throw new Error("账号登录状态无效，请重新添加账号");
  if (site === "apikey") {
    const id = Number(data.id);
    if (!Number.isSafeInteger(id) || id <= 0) throw new Error("账号登录状态无效，请重新添加账号");
    return { externalId: String(id), identityLabel: typeof data.username === "string" ? data.username.slice(0, 64) : "" };
  }
  if (site === "chatflows" || site === "omniai") {
    if (typeof data.can_checkin !== "boolean") throw new Error("账号登录状态无效，请重新添加账号");
    return {};
  }
  if (typeof data.enabled !== "boolean" || typeof data.claimed_today !== "boolean") {
    throw new Error("账号登录状态无效，请重新添加账号");
  }
  return {};
}

export async function validateProtocolAccount(site, token, fetchImpl = fetch) {
  assertToken(site, token);
  try {
    const body = await apiRequest(site, token, ACCOUNT_API[site].profile, "GET", fetchImpl);
    const data = site === "apikey" ? apiKeyData(body) : site === "xingchi" ? xingchiData(body) : wrappedData(body);
    return accountMetadata(site, data);
  } catch (error) {
    if (["needs_login", "needs_attention", "unavailable"].includes(error?.message)) {
      throw new Error(error.message === "needs_login" ? "账号令牌已失效，请重新添加账号"
        : error.message === "unavailable" ? "站点当前暂停签到，暂时无法验证账号"
          : "站点要求人工验证，请完成验证后重新添加账号");
    }
    throw new Error("无法验证账号，请检查站点登录状态和网络");
  }
}

function confirmedResult(site, status, amount, balance) {
  return {
    status,
    ...(amount === null ? {} : { amount }),
    ...(balance === null ? {} : { balance })
  };
}

export async function runProtocolCheckin(site, token, fetchImpl = fetch, { expectedExternalId, signal } = {}) {
  assertToken(site, token);
  try {
    let current;
    if (site === "apikey") {
      const user = apiKeyData(await apiRequest(site, token, "/api/v1/auth/me", "GET", fetchImpl, signal));
      if (signal?.aborted) throw new Error("cancelled");
      const identity = accountMetadata(site, user);
      if (expectedExternalId && identity.externalId !== expectedExternalId) throw new Error("needs_login");
      current = user;
      const availability = apiKeyData(await apiRequest(site, token, "/api/v1/redeem/checkin", "GET", fetchImpl, signal));
      if (signal?.aborted) throw new Error("cancelled");
      if (availability?.checked_in === true || availability?.checkedIn === true) {
        return { ...confirmedResult(site, "already_checked_in", boundedNumber(availability.reward), boundedNumber(current.balance)), externalId: identity.externalId };
      }
      const available = availability?.checked_in === false || availability?.checkedIn === false;
      if (!available) throw new Error("invalid_response");
      if (typeof availability.enabled !== "boolean") throw new Error("invalid_response");
      if (availability.enabled !== true || (typeof availability.reward === "number" && availability.reward <= 0)) {
        return { status: "unavailable", externalId: identity.externalId };
      }
      if (!availability || typeof availability !== "object") throw new Error("invalid_response");
      if (signal?.aborted) throw new Error("cancelled");
      const claim = apiKeyData(await apiRequest(site, token, "/api/v1/redeem/checkin", "POST", fetchImpl, signal));
      if (!(claim?.checked_in === true || claim?.checkedIn === true)) throw new Error("invalid_response");
      try { current = apiKeyData(await apiRequest(site, token, "/api/v1/auth/me", "GET", fetchImpl, signal)); } catch {}
      const amount = boundedNumber(claim.reward) ?? boundedNumber(availability.reward);
      const balance = boundedNumber(current?.balance);
      const balanceBefore = boundedNumber(user.balance);
      return {
        ...confirmedResult(site, "rewarded", amount, balance),
        externalId: identity.externalId,
        ...(balance === null || balanceBefore === null ? {} : { balanceDelta: balance - balanceBefore })
      };
    }

    const statusPath = ACCOUNT_API[site].profile;
    const initialBody = await apiRequest(site, token, statusPath, "GET", fetchImpl, signal);
    if (signal?.aborted) throw new Error("cancelled");
    current = site === "xingchi" ? xingchiData(initialBody) : wrappedData(initialBody);
    if (site === "chatflows") {
      if (typeof current.can_checkin !== "boolean") throw new Error("invalid_response");
      const balance = boundedNumber(current.balance);
      if (current.can_checkin !== true) return confirmedResult(site, "already_checked_in", null, balance);
      if (signal?.aborted) throw new Error("cancelled");
      const claim = wrappedData(await apiRequest(site, token, "/api/checkin", "POST", fetchImpl, signal));
      let updatedBalance = null;
      try { updatedBalance = boundedNumber(wrappedData(await apiRequest(site, token, statusPath, "GET", fetchImpl, signal)).balance); } catch {}
      const amount = boundedNumber(claim.amount);
      return {
        ...confirmedResult(site, "rewarded", amount, updatedBalance),
        ...(balance === null || updatedBalance === null ? {} : { balanceDelta: updatedBalance - balance })
      };
    }
    if (site === "xingchi") {
      if (typeof current.claimed_today !== "boolean" || typeof current.enabled !== "boolean") throw new Error("invalid_response");
      if (current.claimed_today === true) return confirmedResult(site, "already_checked_in", boundedNumber(current.amount), null);
      if (current.enabled !== true) return { status: "unavailable" };
      if (signal?.aborted) throw new Error("cancelled");
      const submitted = xingchiData(await apiRequest(site, token, "/api/v1/user/checkin", "POST", fetchImpl, signal));
      if (submitted?.status?.claimed_today !== true) throw new Error("invalid_response");
      return confirmedResult(site, "rewarded", boundedNumber(submitted.amount), null);
    }
    if (site === "omniai") {
      if (typeof current.enabled !== "boolean" || typeof current.can_checkin !== "boolean" || typeof current.checked_in !== "boolean") {
        throw new Error("invalid_response");
      }
      const balance = boundedNumber(current.balance);
      if (current.checked_in === true) {
        return confirmedResult(site, "already_checked_in", boundedNumber(current.amount), balance);
      }
      if (current.enabled !== true || current.can_checkin !== true) return { status: "unavailable" };
      if (signal?.aborted) throw new Error("cancelled");
      const claim = wrappedData(await apiRequest(site, token, "/api/checkin", "POST", fetchImpl, signal));
      let updatedBalance = null;
      try { updatedBalance = boundedNumber(wrappedData(await apiRequest(site, token, statusPath, "GET", fetchImpl, signal)).balance); } catch {}
      const amount = boundedNumber(claim.amount);
      return {
        ...confirmedResult(site, "rewarded", amount, updatedBalance),
        ...(balance === null || updatedBalance === null ? {} : { balanceDelta: updatedBalance - balance })
      };
    }
    throw new Error("unsupported_site");
  } catch (error) {
    return unauthorizedResult(error);
  }
}
