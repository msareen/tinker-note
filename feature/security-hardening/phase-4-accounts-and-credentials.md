# Phase 4 — Accounts & credentials (S-08, S-09, S-10, rest of S-11)

**Goal:** tighten sign-in, registration and API-key handling without invalidating any key or session that exists today.

## Tasks
1. **Lockout (S-08).** Key the failed-attempt counter on email **and** client IP (using Phase 3's trusted IP), with a per-IP ceiling across emails, so a stranger cannot hold a known account locked. A correct `authProof` from a known device still succeeds while the email+other-IP counter is locked only for the attacker's IP.
2. **Enumeration (S-08/S-09).** On `POST /api/auth/callback/credentials` run a dummy `argon2Verify` for unknown accounts so timing matches; make `POST /api/auth/register` return the same response for an existing and a new email (the pending-approval flow already hides the difference from the user in the UI).
3. **Registration (S-09).** Email verification is a product decision (needs mail sending, which the app does not have). Interim: the admin approval screen shows when an email was registered and whether it matches `ADMIN_EMAIL`; registration for `ADMIN_EMAIL` is refused if that account exists in any form; pending registrations expire after N days and are capped per day.
4. **Key assertions (S-10, decision H8).** `lib/apiKeyAuth.ts`: require `exp - iat <= 300` and `iat` not in the future beyond a skew; add an optional `jti` cache (in memory, 150 s) that rejects a repeated `jti` when present, and have the CLI/connected-lib include one (older CLIs without `jti` keep working). Do not require method/path binding yet (it would break every installed CLI); record it as a later version bump of the assertion (`aud`).
5. **Key minting.** `POST /api/keys` and `/api/auth/password` become session-only (cookie), never bearer-authenticated, so a stolen key cannot mint a successor or change the login proof. Check `tinkernote auth` (browser login) still works: it already goes through a session in the browser.
6. **Sessions (S-11).** Keep stateless JWEs. Add a `sessionEpoch` in `.users.json` per user, embedded in the JWE and checked on read; "Sign out everywhere" and password change bump it. Existing cookies without an epoch are treated as epoch 0, so nobody is signed out by the deploy.
7. **Google sign-in.** Require `email_verified === true` in the userinfo/ID-token claims (`server/googleOAuth.ts`).
8. **Logging.** Stop logging note paths and search queries at default level; keep them behind `LOG_LEVEL=debug`.

## Compatibility
- Tokens (`tnk_…`) and assertions already issued keep working, except any that carry an `exp` more than 300 s after `iat`: the CLI and `connected-lib` mint 120 s assertions, so none in practice.
- A user who minted an API key *with a key* (not possible from the UI) would now need a browser session.

## Tests
`S-08` lockout per email+IP and per-IP ceiling; timing parity smoke (assert the same code path runs, not wall time); `S-09` identical responses and admin-email protection; `S-10` long-`exp` assertion rejected, replayed `jti` rejected, `POST /api/keys` with a bearer returns 403; epoch bump invalidates old cookies and a legacy cookie without an epoch still works; Google callback with `email_verified: false` is refused.

## Acceptance
- Tests pass; the CLI browser login, `whoami`, `sync` and the MCP server work against a throwaway server with a pre-existing key (regression run).
- No existing session is invalidated by the deploy alone.

## Rollback
Revert the PR. The `sessionEpoch` field is ignored by older code.

## Open questions
- Send verification mail (needs an SMTP/API choice) or keep admin approval as the control? Recommendation: keep approval; add verification only if open registration is wanted.

## Status
Not started.
