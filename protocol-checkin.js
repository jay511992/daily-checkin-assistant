export const PROTOCOL_SITES = Object.freeze(["apikey", "chatflows", "xingchi", "freegg", "omniai", "qingxiang", "apifuli", "openminds"]);
export const BALANCE_SITES = Object.freeze(["apikey", "xingchi", "freegg", "qingxiang", "apifuli", "openminds"]);

const ACCOUNT_API = Object.freeze({
  apikey: { origin: "https://apikey.casa", profile: "/api/v1/auth/me" },
  chatflows: { origin: "https://ai.chatflowsai.com", profile: "/api/checkin/status" },
  xingchi: { origin: "https://api.xingchiapi.com", profile: "/api/v1/user/checkin?timezone=Asia%2FShanghai", balance: "/api/v1/auth/me" },
  freegg: { origin: "https://freegg.app", profile: "/api/user/self" },
  omniai: { origin: "https://sub.omniai.cc", profile: "/api/checkin/status" },
  qingxiang: { origin: "https://gogo.aiqingxiang.xyz", profile: "/api/v1/check-in/status?timezone=Asia%2FShanghai", balance: "/api/v1/auth/me" },
  apifuli: { origin: "https://apifuli.com", profile: "/api/v1/redeem/checkin?timezone=Asia%2FShanghai", balance: "/api/v1/auth/me" },
  openminds: { origin: "https://openminds.one", profile: "/claim/api/status", balance: "/api/v1/auth/me" }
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
  if (signal?.aborted) throw new Error("cancelled");
  const config = ACCOUNT_API[site];
  const headers = { Accept: "application/json", Authorization: `Bearer ${token}` };
  const options = {
    method,
    credentials: "omit",
    cache: "no-store",
    headers,
    signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(25000)]) : AbortSignal.timeout(25000)
  };
  if (site === "xingchi" || site === "qingxiang" || site === "apifuli") {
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
    if (signal?.aborted) throw new Error("cancelled");
    if (response.status === 403) throw new Error("needs_attention");
    throw new Error("invalid_response");
  }
  if (signal?.aborted) throw new Error("cancelled");
  if (body?.code === 401 || ["UNAUTHORIZED", "TOKEN_EXPIRED", "INVALID_TOKEN", "TOKEN_REVOKED", "TOKEN_REFRESH_FAILED"].includes(body?.code)) {
    throw new Error("needs_login");
  }
  if (response.status === 403 || body?.code === 403) {
    if (site === "omniai" && body?.message === "每日签到已暂停") throw new Error("unavailable");
    throw new Error("needs_attention");
  }
  if (response.status === 409 || body?.code === 409 || (site === "xingchi" &&
      (body?.reason === "CHECKIN_ALREADY_CLAIMED" || body?.code === "CHECKIN_ALREADY_CLAIMED"))) {
    throw new Error(method === "POST" ? "already_checked_in" : "invalid_response");
  }
  if (!response.ok) throw new Error(response.status >= 500 ? "network" : "invalid_response");
  if (!body || typeof body !== "object" || Array.isArray(body)) throw new Error("invalid_response");
  if (site === "freegg" && body.success !== true) throw new Error("invalid_response");
  if (site !== "xingchi" && "code" in body && body.code !== 0) throw new Error("invalid_response");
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
  const id = Number(data.id);
  if (!Number.isSafeInteger(id) || id <= 0) throw new Error("账号登录状态无效，请重新添加账号");
  const label = [data.username, data.email].find(value => typeof value === "string" && value.trim());
  const identityLabel = label ? label.replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, 64) : `账号 #${id}`;
  return { externalId: String(id), identityLabel };
}

export async function readProtocolAccountIdentity(site, token, fetchImpl = fetch, { expectedExternalId, signal } = {}) {
  assertToken(site, token);
  try {
    const path = site === "freegg" ? "/api/user/self" : "/api/v1/auth/me";
    const profile = apiKeyData(await apiRequest(site, token, path, "GET", fetchImpl, signal));
    const metadata = accountMetadata(site, profile);
    if (expectedExternalId && metadata.externalId !== expectedExternalId) throw new Error("needs_login");
    return { status: "identity_verified", ...metadata };
  } catch (error) {
    return unauthorizedResult(error);
  }
}

async function accountBalanceDetails(site, token, fetchImpl, signal) {
  const config = ACCOUNT_API[site];
  const statusBalance = site === "chatflows" || site === "omniai";
  const profilePath = statusBalance ? "/api/v1/auth/me" : config.balance || config.profile;
  const body = await apiRequest(site, token, profilePath, "GET", fetchImpl, signal);
  const profile = apiKeyData(body);
  const metadata = accountMetadata(site, profile);
  let balance = boundedNumber(profile.balance);
  if (statusBalance) {
    const status = wrappedData(await apiRequest(site, token, config.profile, "GET", fetchImpl, signal));
    balance = boundedNumber(status.balance);
  }
  if (site === "freegg") {
    const quota = boundedNumber(profile.quota);
    const settings = apiKeyData(await apiRequest(site, token, "/api/status", "GET", fetchImpl, signal));
    const quotaPerUnit = boundedNumber(settings?.quota_per_unit);
    if (quota === null || quotaPerUnit === null || quotaPerUnit <= 0) throw new Error("invalid_response");
    balance = quota / quotaPerUnit;
  }
  if (balance === null || !Number.isFinite(balance)) throw new Error("invalid_response");
  return { ...metadata, balance };
}

export async function readProtocolAccountBalance(site, token, fetchImpl = fetch, { expectedExternalId, signal } = {}) {
  assertToken(site, token);
  try {
    const profile = await accountBalanceDetails(site, token, fetchImpl, signal);
    if (expectedExternalId && profile.externalId !== expectedExternalId) throw new Error("needs_login");
    return { status: "balance_refreshed", ...profile };
  } catch (error) {
    return unauthorizedResult(error);
  }
}

async function withAccountBalance(site, token, result, fetchImpl, options) {
  const balance = await readProtocolAccountBalance(site, token, fetchImpl, options);
  return balance.status === "balance_refreshed"
    ? { ...result, balance: balance.balance, externalId: balance.externalId }
    : { ...result, balanceError: balance.status };
}

export async function validateProtocolAccount(site, token, fetchImpl = fetch) {
  assertToken(site, token);
  try {
    if (BALANCE_SITES.includes(site)) return await accountBalanceDetails(site, token, fetchImpl);
    const body = await apiRequest(site, token, "/api/v1/auth/me", "GET", fetchImpl);
    const data = apiKeyData(body);
    return accountMetadata(site, data);
  } catch (error) {
    if (["needs_login", "needs_attention", "unavailable"].includes(error?.message)) {
      const validationError = new Error(error.message === "needs_login" ? site === "freegg"
        ? "账号令牌已失效，请重新添加账号" : "账号登录已失效，请在网站重新登录并刷新页面后重试"
        : error.message === "unavailable" ? "站点当前暂停签到，暂时无法验证账号"
          : site === "freegg" ? "FreeGG 授权需要处理，请在网站完成验证后重新添加账号"
            : "站点要求人工验证，请完成验证后重新添加账号");
      validationError.code = error.message;
      throw validationError;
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
    if (site === "freegg") return await readProtocolAccountBalance(site, token, fetchImpl, { expectedExternalId, signal });
    if (site === "openminds") {
      const identity = await accountBalanceDetails(site, token, fetchImpl, signal);
      if (expectedExternalId && identity.externalId !== expectedExternalId) throw new Error("needs_login");
      const current = await apiRequest(site, token, "/claim/api/status", "GET", fetchImpl, signal);
      if (typeof current.enabled !== "boolean" || typeof current.claimed_today !== "boolean") throw new Error("invalid_response");
      if (current.claimed_today) return {
        ...confirmedResult(site, "already_checked_in", boundedNumber(current.claimed_amount), boundedNumber(current.balance)),
        externalId: identity.externalId
      };
      if (!current.enabled) return { status: "unavailable" };
      const available = boundedNumber(current.available);
      if (available === null) throw new Error("invalid_response");
      if (available < 0.01) return { status: "unavailable", reason: "balance_full", balance: boundedNumber(current.balance) };
      let conflict = false;
      try { await apiRequest(site, token, "/claim/api/daily", "POST", fetchImpl, signal); }
      catch (error) {
        if (error.message !== "already_checked_in") throw error;
        conflict = true;
      }
      const confirmed = await apiRequest(site, token, "/claim/api/status", "GET", fetchImpl, signal);
      if (confirmed.claimed_today !== true) throw new Error("invalid_response");
      return {
        ...confirmedResult(site, conflict ? "already_checked_in" : "rewarded", boundedNumber(confirmed.claimed_amount), boundedNumber(confirmed.balance)),
        externalId: identity.externalId
      };
    }
    if (site === "apifuli") {
      const identity = await accountBalanceDetails(site, token, fetchImpl, signal);
      if (expectedExternalId && identity.externalId !== expectedExternalId) throw new Error("needs_login");
      const statusPath = ACCOUNT_API[site].profile;
      const current = wrappedData(await apiRequest(site, token, statusPath, "GET", fetchImpl, signal));
      if (typeof current.enabled !== "boolean" || typeof current.checked_in !== "boolean") throw new Error("invalid_response");
      if (current.checked_in) return { ...confirmedResult(site, "already_checked_in", boundedNumber(current.reward), identity.balance), externalId: identity.externalId };
      if (!current.enabled) return { status: "unavailable" };
      let conflict = false;
      try { await apiRequest(site, token, "/api/v1/redeem/checkin", "POST", fetchImpl, signal); }
      catch (error) {
        if (error.message !== "already_checked_in") throw error;
        conflict = true;
      }
      const confirmed = wrappedData(await apiRequest(site, token, statusPath, "GET", fetchImpl, signal));
      if (confirmed.checked_in !== true) throw new Error("invalid_response");
      return await withAccountBalance(site, token,
        confirmedResult(site, conflict ? "already_checked_in" : "rewarded", boundedNumber(confirmed.reward), null),
        fetchImpl, { expectedExternalId: identity.externalId, signal });
    }
    if (site === "qingxiang") {
      const identity = await accountBalanceDetails(site, token, fetchImpl, signal);
      if (expectedExternalId && identity.externalId !== expectedExternalId) throw new Error("needs_login");
    }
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
      if (availability.enabled !== undefined && typeof availability.enabled !== "boolean") throw new Error("invalid_response");
      const reward = boundedNumber(availability.reward);
      if (availability.enabled === false || reward === 0) {
        return { status: "unavailable", externalId: identity.externalId };
      }
      if (reward === null) throw new Error("invalid_response");
      if (signal?.aborted) throw new Error("cancelled");
      const claim = apiKeyData(await apiRequest(site, token, "/api/v1/redeem/checkin", "POST", fetchImpl, signal));
      if (!(claim?.checked_in === true || claim?.checkedIn === true)) throw new Error("invalid_response");
      let updated = null;
      let balanceError;
      try { updated = apiKeyData(await apiRequest(site, token, "/api/v1/auth/me", "GET", fetchImpl, signal)); }
      catch (error) { balanceError = unauthorizedResult(error).status; }
      const amount = boundedNumber(claim.reward) ?? reward;
      const balance = boundedNumber(updated?.balance);
      const balanceBefore = boundedNumber(user.balance);
      return {
        ...confirmedResult(site, "rewarded", amount, balance),
        externalId: identity.externalId,
        ...(balanceError ? { balanceError } : {}),
        ...(balance === null || balanceBefore === null ? {} : { balanceDelta: balance - balanceBefore })
      };
    }

    const statusPath = ACCOUNT_API[site].profile;
    const initialBody = await apiRequest(site, token, statusPath, "GET", fetchImpl, signal);
    if (signal?.aborted) throw new Error("cancelled");
    current = site === "xingchi" ? xingchiData(initialBody) : wrappedData(initialBody);
    if (site === "qingxiang") {
      if (typeof current.enabled !== "boolean" || typeof current.checked_in_today !== "boolean") throw new Error("invalid_response");
      if (current.checked_in_today) {
        return confirmedResult(site, "already_checked_in", boundedNumber(current.today_reward), boundedNumber(current.balance));
      }
      if (!current.enabled) return { status: "unavailable" };
      if (signal?.aborted) throw new Error("cancelled");
      const claim = wrappedData(await apiRequest(site, token, "/api/v1/check-in", "POST", fetchImpl, signal));
      const updated = wrappedData(await apiRequest(site, token, statusPath, "GET", fetchImpl, signal));
      if (updated.checked_in_today !== true) throw new Error("invalid_response");
      const status = claim.already_checked_in === true ? "already_checked_in" : "rewarded";
      const amount = status === "already_checked_in" ? boundedNumber(updated.today_reward)
        : boundedNumber(claim.reward_amount) ?? boundedNumber(updated.today_reward);
      return confirmedResult(site, status, amount, boundedNumber(updated.balance));
    }
    if (site === "chatflows") {
      if (typeof current.can_checkin !== "boolean") throw new Error("invalid_response");
      const balance = boundedNumber(current.balance);
      if (current.can_checkin !== true) return confirmedResult(site, "already_checked_in", null, balance);
      if (signal?.aborted) throw new Error("cancelled");
      const claim = wrappedData(await apiRequest(site, token, "/api/checkin", "POST", fetchImpl, signal));
      let updatedBalance = null;
      let balanceError;
      try { updatedBalance = boundedNumber(wrappedData(await apiRequest(site, token, statusPath, "GET", fetchImpl, signal)).balance); }
      catch (error) { balanceError = unauthorizedResult(error).status; }
      const amount = boundedNumber(claim.amount);
      return {
        ...confirmedResult(site, "rewarded", amount, updatedBalance),
        ...(balanceError ? { balanceError } : {}),
        ...(balance === null || updatedBalance === null ? {} : { balanceDelta: updatedBalance - balance })
      };
    }
    if (site === "xingchi") {
      if (typeof current.claimed_today !== "boolean" || typeof current.enabled !== "boolean") throw new Error("invalid_response");
      if (current.claimed_today === true) return await withAccountBalance(site, token,
        confirmedResult(site, "already_checked_in", boundedNumber(current.amount), null), fetchImpl, { expectedExternalId, signal });
      if (current.enabled !== true) return { status: "unavailable" };
      if (signal?.aborted) throw new Error("cancelled");
      const submitted = xingchiData(await apiRequest(site, token, "/api/v1/user/checkin", "POST", fetchImpl, signal));
      if (submitted?.status?.claimed_today !== true) throw new Error("invalid_response");
      return await withAccountBalance(site, token, confirmedResult(site, "rewarded", boundedNumber(submitted.amount), null),
        fetchImpl, { expectedExternalId, signal });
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
      let balanceError;
      try { updatedBalance = boundedNumber(wrappedData(await apiRequest(site, token, statusPath, "GET", fetchImpl, signal)).balance); }
      catch (error) { balanceError = unauthorizedResult(error).status; }
      const amount = boundedNumber(claim.amount);
      return {
        ...confirmedResult(site, "rewarded", amount, updatedBalance),
        ...(balanceError ? { balanceError } : {}),
        ...(balance === null || updatedBalance === null ? {} : { balanceDelta: updatedBalance - balance })
      };
    }
    throw new Error("unsupported_site");
  } catch (error) {
    if (error?.message === "already_checked_in") {
      // Another client can claim between our GET and POST. Confirm with a
      // read-only request; a conflict must never cause another claim POST.
      try {
        const path = site === "apikey" ? "/api/v1/redeem/checkin" : ACCOUNT_API[site].profile;
        const body = await apiRequest(site, token, path, "GET", fetchImpl, signal);
        const confirmed = site === "apikey" ? apiKeyData(body) : site === "xingchi" ? xingchiData(body) : wrappedData(body);
        const checkedIn = site === "apikey" ? confirmed?.checked_in === true || confirmed?.checkedIn === true
          : site === "chatflows" ? confirmed?.can_checkin === false
            : site === "xingchi" ? confirmed?.claimed_today === true
              : site === "qingxiang" ? confirmed?.checked_in_today === true : confirmed?.checked_in === true;
        if (!checkedIn) throw new Error("invalid_response");
        const amount = site === "chatflows" ? null : boundedNumber(site === "apikey" ? confirmed.reward
          : site === "qingxiang" ? confirmed.today_reward : confirmed.amount);
        const balance = site === "apikey" || site === "xingchi" ? null : boundedNumber(confirmed.balance);
        const result = confirmedResult(site, "already_checked_in", amount, balance);
        return BALANCE_SITES.includes(site) && site !== "qingxiang"
          ? await withAccountBalance(site, token, result, fetchImpl, { expectedExternalId, signal }) : result;
      } catch (confirmationError) {
        return unauthorizedResult(confirmationError);
      }
    }
    return unauthorizedResult(error);
  }
}
