// Serialized by chrome.scripting: keep every dependency inside this function.
// Only called by the explicit Add account action, never by page observation.
export async function authorizeFreeggAccount({ name, existingIds = [], pendingIds = [] }) {
  if (window.top !== window || location.origin !== "https://freegg.app") return { error: "wrong_page" };
  let unsubscribe;
  let root;
  let host;
  let queryClient;
  const controller = new AbortController();
  const signal = controller.signal;
  const fail = code => { throw new Error(code); };
  const aborted = new Promise((_, reject) => {
    signal.addEventListener("abort", () => reject(new Error(signal.reason || "cancelled")), { once: true });
  });
  const timeout = setTimeout(() => controller.abort("timeout"), 180000);

  async function authorize() {
    // FreeGG's current frontend exposes its own module loader. Use its auth
    // client and verification UI so refresh locks, session rotation, password
    // encryption, passkeys and OAuth remain owned by the website.
    const chunks = window.rspackChunknewapi_web;
    if (!Array.isArray(chunks)) fail("page_changed");
    let app;
    const entry = [[`checkin-account-${crypto.randomUUID()}`], {}, runtime => { app = runtime; }];
    chunks.push(entry);
    const index = chunks.indexOf(entry);
    if (index >= 0) chunks.splice(index, 1);
    if (typeof app !== "function" || typeof app.e !== "function") fail("page_changed");
    const store = app(52523)?.n;
    const authClient = app(8620);
    if (typeof store?.getState !== "function" || typeof store.subscribe !== "function" ||
        typeof authClient?.BF !== "function") fail("page_changed");
    const login = await authClient.BF();
    signal.throwIfAborted();
    if (login?.kind !== "authenticated") fail(login?.kind === "anonymous" ? "needs_login" : "authorization_failed");
    const current = store.getState().auth;
    const externalId = String(current?.user?.id || "");
    const sid = current?.session?.sid;
    if (!/^[1-9]\d*$/.test(externalId) || typeof sid !== "string" || !sid) fail("needs_login");
    if (existingIds.includes(externalId)) fail("duplicate");
    if (pendingIds.includes(externalId)) return { externalId, reuse: true };

    function assertSession() {
      signal.throwIfAborted();
      const auth = store.getState().auth;
      if (String(auth?.user?.id) !== externalId || auth?.session?.sid !== sid) fail("account_changed");
    }
    unsubscribe = store.subscribe(() => {
      const auth = store.getState().auth;
      if (String(auth?.user?.id) !== externalId || auth?.session?.sid !== sid) controller.abort("account_changed");
    });

    // These are the dependencies of FreeGG's own /security/ route. Resolve
    // their URLs through the running app rather than pinning asset filenames.
    await Promise.all([28984, 97280, 2385, 65290, 99940, 2860, 57836, 69928, 4878, 77302, 82637]
      .map(id => app.e(id)));
    assertSession();
    const tokens = app(8423);
    const verification = app(32859);
    const React = app(68413);
    const ReactDOM = app(34869);
    const QueryClient = app(77839)?.E;
    const QueryClientProvider = app(96962)?.Ht;
    if (typeof tokens?.bJ !== "function" || typeof tokens.V4 !== "function" || typeof tokens.Q5 !== "function" ||
        typeof verification?.Yu !== "function" || typeof verification.x9 !== "function" ||
        typeof React?.createElement !== "function" || typeof ReactDOM?.createRoot !== "function" ||
        typeof QueryClient !== "function" || typeof QueryClientProvider !== "function") fail("page_changed");
    const [catalog, list] = await Promise.all([tokens.bJ(), tokens.V4()]);
    assertSession();
    if (!Array.isArray(catalog?.groups) || !Array.isArray(list?.items) ||
        !Number.isInteger(catalog.max_tokens) || catalog.max_tokens < 1) fail("page_changed");
    if (list.items.length >= catalog.max_tokens) fail("token_limit");
    const permissions = catalog.groups.filter(group => group.group === "personal")
      .flatMap(group => Array.isArray(group.resources) ? group.resources : [])
      .flatMap(resource => (Array.isArray(resource.actions) ? resource.actions : [])
        .filter(action => action.action === "read" &&
          action.description_key === "View your profile, groups, and available models.")
        .map(() => `${resource.resource}:read`));
    if (permissions.length !== 1 || !/^[a-z][a-z0-9_]*:read$/.test(permissions[0])) fail("page_changed");
    const request = {
      name: [...`签到助手 · ${name}`].slice(0, 64).join(""),
      scopes: permissions,
      expires_at: 0
    };

    const proof = await new Promise((resolve, reject) => {
      class VerificationBoundary extends React.Component {
        state = { failed: false };
        static getDerivedStateFromError() { return { failed: true }; }
        componentDidCatch() { reject(new Error("page_changed")); }
        render() { return this.state.failed ? null : this.props.children; }
      }
      function VerificationPrompt() {
        const native = verification.Yu();
        React.useEffect(() => {
          const cancel = () => native.cancel();
          signal.addEventListener("abort", cancel, { once: true });
          native.requestVerification({
            scope: "access_token.generate",
            context: { scopes: request.scopes, expires_at: request.expires_at },
            title: "添加 FreeGG 账号",
            description: "为签到助手授权读取当前账号的资料和余额，完成验证后会自动添加。"
          }).then(resolve, reject);
          return () => {
            signal.removeEventListener("abort", cancel);
            native.cancel();
          };
        }, [native.requestVerification, native.cancel]);
        return React.createElement(verification.x9, native.dialogProps);
      }
      host = document.createElement("div");
      document.body.append(host);
      // A separate React root does not inherit the website's query context.
      // The native Passkey domain selector reads /api/status through useQuery.
      queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } } });
      root = ReactDOM.createRoot(host);
      root.render(React.createElement(QueryClientProvider, { client: queryClient },
        React.createElement(VerificationBoundary, null, React.createElement(VerificationPrompt))));
    });
    assertSession();
    if (!proof) fail("cancelled");
    if (typeof proof.proof_token !== "string" || !proof.proof_token) fail("authorization_failed");
    // The native client uses singleUseAuthorization and never retries this
    // POST with a different login session.
    const created = await tokens.Q5(request, proof.proof_token, signal);
    assertSession();
    if (typeof created?.token !== "string" || created.token.length < 20 || created.token.length > 8192) fail("authorization_failed");
    return { token: created.token, externalId };
  }

  try {
    return await Promise.race([authorize(), aborted]);
  } catch (error) {
    const code = signal.aborted ? signal.reason : error?.code === "AUTH_CANCELLED" ? "cancelled" : error?.message;
    const known = ["wrong_page", "page_changed", "needs_login", "duplicate", "account_changed", "token_limit", "cancelled", "timeout"];
    return { error: known.includes(code) ? code : "authorization_failed" };
  } finally {
    clearTimeout(timeout);
    unsubscribe?.();
    root?.unmount();
    queryClient?.clear();
    host?.remove();
    controller.abort("cancelled");
  }
}
