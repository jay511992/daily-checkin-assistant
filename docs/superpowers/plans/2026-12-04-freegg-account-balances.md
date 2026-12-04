# FreeGG accounts and per-account balances

Goal: add FreeGG multi-account access and show independently refreshed balances for FreeGG, Xingchi and apikey.casa, preserving the existing queue and account storage.

## Decisions

- FreeGG uses its official dashboard access tokens, entered explicitly by the user. Its current website keeps short-lived browser access tokens only in memory; do not extract cookies, intercept sessions or copy browser profiles. Each token is validated against the authenticated self-profile API before local storage. This token is not a model API key.
- FreeGG self-profile returns quota. Convert it to USD using the site's public `quota_per_unit` setting. The site currently reports `checkin_enabled: false`; show a successful balance refresh as a balance refresh, not as confirmed check-in or reward.
- Xingchi balance comes from its authenticated `/api/v1/auth/me` profile and is denominated in USD, separate from the existing check-in reward record. apikey.casa also uses its own self-profile balance.
- Balance records are separate from check-in results. Adding an account immediately records its balance; per-site refresh buttons update balances without submitting check-ins. Failed refreshes retain the last confirmed amount with its timestamp and a visible stale/error label.
- Registered FreeGG accounts run serially in FreeGG's existing position. Unregistered FreeGG retains its existing single-session overview-page flow.
- Tokens stay in extension-local storage, never in snapshots, logs, source or packages. Requests omit browser cookies and check captured account identity.

## Work

- [x] Add profile/balance adapters and the FreeGG account task.
- [x] Integrate account registration, refresh, independent state and queue handling in the worker.
- [x] Add FreeGG account UI and readable balance rows; retain legacy Xingchi balance/reward separation.
- [x] Update documentation, direct test fixtures, and version to 1.16.0.
- [x] Package and inspect syntax, references and exported artifacts. Do not run behavior tests or operate the user's browser, following the existing delivery instruction.

Packaging completed successfully. Exported ZIP and unpacked runtime match the source byte for byte: 19 files, 12 JavaScript files passing syntax checks, all manifest resources and module imports present. Functional tests and real-account/browser acceptance below were not run, following the user's delivery instruction.

## User acceptance

- [ ] Add two FreeGG accounts using their own dashboard access tokens and see separate balances.
- [ ] Refresh FreeGG, Xingchi and apikey.casa balances; compare each amount with its site's account page.
- [ ] Check that balance refresh does not submit check-ins or mark Xingchi/apikey.casa signed in.
- [ ] An invalid token affects only its own account, leaving other balances available.
