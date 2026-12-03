# Protocol multi-account check-in implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans. Implement task-by-task and keep each checkbox current.

**Goal:** Add multiple locally captured bearer-token accounts for apikey.casa, ChatflowsAI, Xingchi API, and OmniAI, then run their confirmed GET/status/conditional-POST check-in APIs serially without opening task tabs.

**Architecture:** Keep existing browser-task flows for Agent Router and FreeGG, and keep the existing single-session site flows for users who have not configured protocol accounts. When accounts are configured for a supported site, expand that site task to account-specific protocol work items, execute each with only its stored bearer token, and store per-account state separately. Capture tokens only from the active logged-in site tab; validate by a read-only endpoint before local storage; omit credentials from every popup response and log.

**Tech Stack:** Manifest V3 service worker, content scripts, chrome.storage.local, native `fetch`, Node.js `node:test`.

**Spec:** `docs/superpowers/specs/2026-12-03-protocol-multi-account-design.md`

## Global Constraints

- Only apikey.casa, ChatflowsAI, Xingchi API, and OmniAI use protocol-based account execution in this change.
- Agent Router and FreeGG preserve their existing task-tab behavior.
- A protocol task must GET account status before a claim POST and must not POST if status is already claimed, malformed, unavailable, unauthorized, or blocked by human verification.
- Bearer tokens remain only in `chrome.storage.local` and in the HTTPS Authorization header; never return them from `SNAPSHOT`, logs, status messages, or checked-in fixtures.
- Edge must remain running for alarms; no companion or external credential manager is introduced.
- Existing no-account task flows and public site-level state fields remain usable.

## Review Focus

- Token or account switch between capture and execution: reject/require recapture when API identity does not match; apikey.casa must compare returned user ID with captured user ID.
- Request carries browser cookies in addition to a stored bearer token: account requests set `credentials: "omit"` and send only that account's Authorization header.
- Two accounts share the same token: reject duplicate token for the same site so records cannot falsely imply two independent sessions.
- One account needs login or verification in a batch: record it against that account and continue to the next account; explicit cancellation stops the batch.
- Existing users without registered accounts: retain current site task flow; Agent Router and FreeGG remain unchanged.

---

### Task 1: Protocol adapters and safe account-token capture

**Files:**
- Create: `protocol-checkin.js`
- Create: `tests/protocol-checkin.test.js`
- Modify: `apikey-bridge.js`, `chatflows-bridge.js`, `xingchi-bridge.js`, `omniai-bridge.js`
- Modify: `tests/manifest.test.js`

**Interfaces:**
- `captureSession(site)` remains a content-script message response containing `{ token }` only.
- `validateProtocolAccount(site, token, fetchImpl = fetch)` returns safe metadata `{ externalId?, identityLabel? }` or throws a fixed/redacted error.
- `runProtocolCheckin(site, token, fetchImpl = fetch, {expectedExternalId?, signal?})` returns a bounded site result `{status, amount?, balance?, balanceDelta?, externalId?}`. Errors and responses must never retain request headers or token strings; the run signal cancels status and claim requests.

- [x] **Step 1: Write failing adapter tests** for each site's validation/status endpoint, status-before-POST ordering, no POST when already claimed/unavailable, and token/cookie redaction.
- [x] **Step 2: Run `node --test tests/protocol-checkin.test.js`** and confirm the expected missing-module failures.
- [x] **Step 3: Implement the adapters** with each host's existing response contract and `credentials: "omit"`; enforce token bounds and HTTPS fixed origins.
- [x] **Step 4: Add capture listeners** to the four existing content bridges that return the page's own bounded `auth_token` only when the worker explicitly asks.
- [x] **Step 5: Add origin/host behavior tests and run `node --test tests/protocol-checkin.test.js tests/manifest.test.js`**; confirm no new permission is needed.

### Task 2: Account registry, local protection, and popup management

**Files:**
- Modify: `background.js`, `popup.html`, `popup.js`, `popup.css`
- Create/modify: protocol account popup tests and worker helper

**Interfaces:**
- Local storage key `accounts` contains records `{id, site, name, token, createdAt, externalId?}`.
- Local storage key `accountStates` is keyed by account ID; each value contains that account's independent daily result/retry/blocked/attempt fields.
- `SNAPSHOT` returns `accounts` with token removed and `accountStates` by ID.
- Popup actions: `ADD_ACCOUNT` with `{site, name}` captures from the active matching site tab and validates before save; `REMOVE_ACCOUNT` with `{accountId}` removes the token and state unless running.

- [x] **Step 1: Write failing worker tests** for wrong-origin/missing token, endpoint validation, duplicate token rejection, snapshot token redaction, removal cleanup, and removal-while-running rejection.
- [x] **Step 2: Run the focused test and confirm failure** because account messages are not implemented.
- [x] **Step 3: Implement storage operations** and ensure the only public account projection is token-free.
- [x] **Step 4: Add account rows and actions** to each supported site's card; add requires an already-open active logged-in site tab and never accepts typed credentials.
- [x] **Step 5: Test UI add/remove feedback and run focused worker/popup tests.**

### Task 3: Account-aware ordered queue and background execution

**Files:**
- Modify: `core.js`, `background.js`, relevant core/background tests and helpers

**Interfaces:**
- `pendingTaskSequence(settings, state, now, {manual, accounts, accountStates})` includes configured supported sites when any account remains pending; existing no-account behavior remains site-based.
- Expanded sequence entries for configured protocol sites are `{task, accountId}`; non-account tasks remain site strings.
- A protocol run is `state.run = {id, task, accountId, startedAt, manual, automatic, stage: "protocol"}` and owns no tab.
- Account completion updates `accountStates[accountId]`, never the site's legacy result fields; it skips only that account on subsequent runs.

- [x] **Step 1: Write failing core tests** for site order, account insertion order, independent completion days, scheduled due checks per account, retry caps, and accounts being independent of legacy site-level completion.
- [x] **Step 2: Run core tests and verify the account-aware expectations fail.**
- [x] **Step 3: Implement sequence expansion and per-account due-state checks.**
- [x] **Step 4: Write failing worker tests** proving protocol runs create no tabs, use only the selected account token, continue after a failed account, and stop on cancellation.
- [x] **Step 5: Implement protocol dispatch and account-specific finish/retry state.**
- [x] **Step 6: Run the focused core/background tests plus existing site bridge tests; keep legacy no-account results unchanged.**

### Task 4: Documentation and acceptance

**Files:**
- Modify: `README.md`
- Verify: all `tests/*.test.js`

- [x] **Step 1: Document account setup and local token storage** including the fact that account creation does a read-only validation request and requires Edge to remain running.
- [x] **Step 2: Document manual order, per-account result isolation, retries, and unchanged Agent Router/FreeGG behavior.**
- [x] **Step 3: Run `node --test tests/*.test.js` and inspect the exact failures/output.**
- [ ] **Step 4: Run Edge acceptance checklist from the spec for two accounts on at least one site, then same-day skip and no task tabs (blocked until the user re-shares Edge and grants control).**
