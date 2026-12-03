(() => {
  if (window.top !== window || location.origin !== "https://freegg.app") return;
  const startedAt = Date.now();
  let runId = null;
  let readySince = null;
  let readyUrl = null;
  const send = message => chrome.runtime.sendMessage(message).catch(() => null);
  const visible = element => {
    if (!element || element.hidden || !element.getClientRects().length) return false;
    const style = getComputedStyle(element);
    return style.display !== "none" && style.visibility !== "hidden" && style.opacity !== "0";
  };
  const elements = (root, selector) => [...root.querySelectorAll(selector)].filter(visible);
  const text = element => (element?.innerText || "").trim();

  function loginOrChallengeVisible() {
    if (elements(document, 'input[type="password"], iframe[src*="challenges.cloudflare.com"], [id^="cf-chl"], .g-recaptcha, .h-captcha').length) return true;
    return elements(document, 'h1, h2, [role="alert"], [role="dialog"], [data-sonner-toast]').some(element =>
      /(?:sign[ -]?in|log[ -]?in|登录|登入|驗證|验证|captcha|verify you|checking your browser|just a moment|access denied|forbidden|unauthorized)/i.test(text(element)));
  }

  function serverErrorLoaded() {
    if (document.readyState !== "complete" || !/^\/dashboard\/overview\/?$/.test(location.pathname)) return false;
    const navigation = performance.getEntriesByType("navigation")[0];
    const status = navigation?.responseStatus;
    if (!Number.isInteger(status) || status < 500 || status > 599 || loginOrChallengeVisible()) return false;
    try {
      // A previous login document's timing must not become an overview failure after SPA navigation.
      const url = new URL(navigation.name);
      return url.origin === location.origin && /^\/dashboard\/overview\/?$/.test(url.pathname);
    } catch { return false; }
  }

  function overviewReady() {
    if (document.readyState !== "complete" || !/^\/dashboard\/overview\/?$/.test(location.pathname)) return false;
    const navigation = performance.getEntriesByType("navigation")[0];
    if (navigation?.responseStatus >= 400) return false;
    if (loginOrChallengeVisible()) return false;
    const problems = elements(document, 'h1, h2, [role="alert"], [role="dialog"], [data-sonner-toast]');
    if (problems.some(element => /(?:something went wrong|failed to|error|错误|錯誤|失败|失敗|无法|無法)/i.test(text(element)))) return false;
    const main = elements(document, 'main, [role="main"]')[0];
    const loading = '[aria-busy="true"], [data-slot="skeleton"], .animate-pulse';
    if (!main || main.matches(loading) || elements(main, loading).length) return false;
    if (!elements(document, 'h1, h2, [role="heading"]').some(element => /^(?:Overview|概览|概覽)$/i.test(text(element)))) return false;
    const links = elements(document, 'a[href]').map(element => {
      try {
        const url = new URL(element.getAttribute("href"), location.href);
        return url.origin === location.origin ? url.pathname.replace(/\/$/, "") : "";
      } catch { return ""; }
    });
    if (!links.includes("/dashboard/overview") || !links.some(path => ["/keys", "/usage-logs", "/dashboard/models"].includes(path))) return false;
    // Labels and numeric typography are from the site's public overview component.
    // Only the readiness boolean leaves this page; no metric value is collected.
    const body = text(main);
    const metrics = [/Historical Usage|历史使用情况|歷史使用情況/i, /Request Count|请求计数|請求計數/i, /Last 24h usage|近 24 小时消耗|近 24 小時消耗/i];
    if (metrics.filter(pattern => pattern.test(body)).length < 2) return false;
    return elements(main, '.tabular-nums').filter(element => /\d/.test(text(element))).length >= 2;
  }

  async function check() {
    const context = await send({ type: "FREEGG_TASK_CONTEXT" });
    if (!context?.runId) {
      // A document_start bridge may precede tabs.create's saved tab ID.
      if (!runId && Date.now() - startedAt < 5000) setTimeout(check, 500);
      return;
    }
    if (runId && context.runId !== runId) return;
    runId = context.runId;
    if (!Number.isFinite(context.deadline) || Date.now() >= context.deadline) return;
    if (serverErrorLoaded()) {
      const response = await send({ type: "FREEGG_TASK_RESULT", runId, result: { status: "error" } });
      if (!response?.ok) setTimeout(check, Math.min(1000, Math.max(1, context.deadline - Date.now())));
      return;
    }
    const ready = overviewReady();
    if (!ready || readyUrl !== location.href) {
      readySince = ready ? Date.now() : null;
      readyUrl = location.href;
    } else if (readySince === null) {
      readySince = Date.now();
    }
    if (ready && readySince !== null && Date.now() - readySince >= 2000) {
      const response = await send({ type: "FREEGG_TASK_RESULT", runId, result: { status: "page_refreshed" } });
      if (response?.ok) return;
    }
    setTimeout(check, Math.min(1000, Math.max(1, context.deadline - Date.now())));
  }
  void check();
})();
