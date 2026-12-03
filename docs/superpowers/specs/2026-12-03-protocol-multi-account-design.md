# Protocol check-in accounts design

## Intent

Make silent, sequential check-ins possible for the sites whose existing code confirms stable status and claim APIs: apikey.casa, ChatflowsAI, Xingchi API, and OmniAI. Each site can hold multiple separately captured accounts and records each account's daily result. A run keeps the established site order and processes accounts for that site in the order they were added. The Edge browser must remain running for extension alarms, but daily check-ins do not open site tabs.

## Approaches

1. Keep a task tab open and let its content bridge submit requests. This preserves the current session boundary, but requires a browser tab and cannot select multiple accounts in one Edge profile.
2. Store each site's bearer token locally and issue authenticated GET/POST requests from the extension service worker. This is selected because it can target distinct accounts without task tabs. The token is captured only from a logged-in tab during account setup, stored in `chrome.storage.local`, and never returned in popup snapshots or written to logs.
3. Add Edge profile orchestration or a native companion. This adds a separate runtime and is unnecessary for the four confirmed bearer-token flows.

## Goals

- Add, name, and remove multiple accounts for the four protocol-supported sites.
- Capture and validate the current logged-in account from an existing site tab; never request a password or accept a token typed into the popup.
- Keep tokens in extension-local storage and use them only in HTTPS requests with cookies omitted, so an account's request cannot silently inherit another account's browser cookies.
- Query the day's status before every claim POST; submit only when the response explicitly says the account can check in.
- Store success, retry, blocked, balance, and last-result state by account. Never put credentials into account snapshots, logs, status messages, or repository files.
- Process site groups in the existing order, and accounts within each group in add order. Existing Agent Router and FreeGG flows remain as they are.
- Apply each site's existing automatic switch and time to all registered accounts for that site.

## Non-goals and constraints

- Agent Router and FreeGG are not converted in this phase because current code establishes no confirmed direct check-in API for either.
- This does not run while Edge is fully closed; Manifest V3 extension alarms require Edge to be running.
- A site may change or revoke its bearer-token API; account validation or check-in must then report login required and perform no claim.
- Existing users must add their current account once from a logged-in site tab. The extension must not silently copy credentials during update.

## Account capture and storage

The popup's per-site “添加账号” action asks for a local display name, then asks an already-open tab for that site to return its existing `auth_token`. The worker validates the token using that site's read-only status/profile endpoint before storing `{id, site, name, token, createdAt}` under a dedicated `accounts` storage key. No account password is handled. Duplicate tokens for the same site are rejected. Removing an account removes its token and per-account state; removal is rejected while that account is running.

The worker's public snapshot returns account metadata without `token`. The token is never interpolated into errors or logs. HTTP requests omit cookies and use only the selected account's bearer token.

Per-account task state is stored separately under an account ID, with `lastResult`, `lastSuccessDay`, `lastSuccessAt`, `retryAt`, `blockedDay`, `attemptDay`, `automaticAttempts`, and optional site-specific balance fields. Existing non-account state for Agent Router and FreeGG remains unchanged.

## Protocol behavior

- **apikey.casa:** `GET /api/v1/auth/me`; `GET /api/v1/redeem/checkin`; if not checked in and enabled, `POST /api/v1/redeem/checkin`; optionally re-read `/auth/me` for balance. Account identity must still match the captured identity.
- **ChatflowsAI:** `GET /api/checkin/status`; if `can_checkin`, `POST /api/checkin`; re-read status for balance.
- **Xingchi API:** `GET /api/v1/user/checkin?timezone=Asia%2FShanghai`; if enabled and not claimed today, `POST /api/v1/user/checkin` using the same captured bearer token.
- **OmniAI:** `GET /api/checkin/status`; if enabled and `can_checkin`, `POST /api/checkin`; re-read status for balance. A paused site is reported as unavailable, not successful.

Every adapter must stop before POST when status is malformed, unavailable, unauthorized, already claimed, or requires human verification. A network error or interrupted request is recorded as unconfirmed and remains retryable under the existing retry policy.

## Queue and UI

Manual sequence order is Agent Router, apikey.casa accounts, ChatflowsAI accounts, Xingchi API accounts, FreeGG, then OmniAI accounts. Each site's accounts run serially in stored add order. Already-completed accounts are skipped individually. A login/verification failure for one stored account is recorded and does not prevent later accounts from running; explicit cancellation stops the sequence. Automatic site switches and scheduled times apply to each account, with the existing maximum of three automatic attempts per day.

Each of the four status cards renders its own account rows and an add/remove action. Rows show display name, a result labeled against the current Beijing day, and the last confirmed timestamp/balance where available. The active row shows when that account is running. Configured protocol sites do not show the legacy single-session task-page guidance or task-page action during a protocol run. If no protocol account is configured, the existing single-account task-tab flow remains available for compatibility; adding a protocol account switches that site to its protocol queue without opening a task tab.

## Acceptance

- Tests cover each site's status-before-claim flow, already-claimed/no-POST behavior, malformed/unauthorized responses, token redaction, account-specific state, sequential queue order, cancellation, and existing Agent Router/FreeGG continuation.
- Edge acceptance adds two accounts for a supported site in turn, closes the login tabs, runs the sequence, and verifies each account receives a separately recorded result without an opened check-in tab. Re-running on the same day must skip each completed account.
- Edge acceptance confirms an expired token or site verification requirement produces a per-account action-needed result and does not submit a claim.
- Confirm that an automatic task runs while Edge is open but no site page is open; Edge fully closed is outside the extension's runtime capability.
