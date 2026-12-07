(() => {
  const sites = {
    "https://apikey.casa": "apikey", "https://ai.chatflowsai.com": "chatflows",
    "https://xingchiapi.com": "xingchi", "https://sub.omniai.cc": "omniai", "https://gogo.aiqingxiang.xyz": "qingxiang", "https://apifuli.com": "apifuli",
    "https://openminds.one": "openminds"
  };
  const site = sites[location.origin];
  if (!site || window.top !== window) return;
  let previous;
  const validToken = value => typeof value === "string" && value.length >= 20 && value.length <= 8192;

  function sync() {
    try {
      const token = localStorage.getItem("auth_token");
      const refreshToken = localStorage.getItem("refresh_token");
      const expiresAt = Number(localStorage.getItem("token_expires_at"));
      const externalId = String(JSON.parse(localStorage.getItem("auth_user"))?.id);
      if (!validToken(token) || !validToken(refreshToken) || !Number.isFinite(expiresAt) || expiresAt <= 0 || !/^[1-9]\d*$/.test(externalId)) return;
      if (previous?.token === token && previous.refreshToken === refreshToken && previous.expiresAt === expiresAt) return;
      const current = { token, refreshToken, expiresAt };
      previous = current;
      void chrome.runtime.sendMessage({ type: "SYNC_PROTOCOL_ACCOUNT_SESSION", site, externalId, ...current, observedAt: Date.now() })
        .then(result => { if (result?.ok === false && previous === current) previous = null; })
        .catch(() => { if (previous === current) previous = null; });
    } catch {}
  }

  // Same-document localStorage writes do not emit a storage event.
  setInterval(sync, 15000);
  window.addEventListener("storage", sync);
  window.addEventListener("pagehide", sync);
  document.addEventListener("visibilitychange", sync);
  sync();
})();
