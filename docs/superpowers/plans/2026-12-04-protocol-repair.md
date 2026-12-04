# Protocol check-in repair

Goal: deliver the approved OmniAI and four-site multi-account functionality as a consistent 1.15.1 source tree, unpacked extension and ZIP.

Basis: `../specs/2026-12-03-protocol-multi-account-design.md` and session 94. The user's final instruction in that session requests code and packaging only; automated tests, browser interaction and real account check-ins are outside this repair's execution stage.

## Scope and implementation

- [x] Check the declared Edge 120 API compatibility; retain the existing cancellation API because it is already supported.
- [x] Re-read status after a claim conflict for all four protocol sites; accept only confirmed completion and never resubmit a claim in conflict recovery.
- [x] Leave the post-claim apikey.casa balance unconfirmed when the refresh fails, rather than reporting the pre-claim balance as current.
- [x] Preserve specific, credential-free account setup/removal error messages and reset automatic attempt counters by Beijing day.
- [x] Package runtime files from one source tree, keep package/manifest versions equal, and update the established unpacked directory and ZIP together.
- [x] Check syntax, manifest references and packaged file contents. Leave real Edge acceptance to the user.

## Delivery evidence

`npm run package` completed successfully. Inspection of the exported ZIP and unpacked directory confirmed version 1.15.1, 19 runtime files, all manifest resources and module imports present, and all 12 runtime JavaScript files passing syntax checks. Their contents match the source byte for byte. No automated behavior tests or live browser/account operations were run, following the user's final instruction in session 94. Runtime behavior below remains for user acceptance.

Source: `daily-checkin-assistant-protocol-multi-account` in the workspace. Exported artifacts: `../air-outer-checkin-edge-unpacked` and `../air-outer-checkin-edge.zip` relative to the project root.

## User acceptance after loading

- [ ] Extension reports version 1.15.1 and displays OmniAI and account controls.
- [ ] Two registered accounts on a protocol-supported site execute in order with separate results and no task tabs.
- [ ] Same-day completed accounts are skipped; invalid login affects only its account.
- [ ] Account setup explains wrong active site, missing login and duplicate account errors.
