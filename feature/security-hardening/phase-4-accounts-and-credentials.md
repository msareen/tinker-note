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
**Implemented, uncommitted** (2026-12-13). 25 tests in `server/accountsHardening.test.ts`, the authStore tests rewritten for the new lockout; full suite 1008 pass, typecheck clean; regression run of the real CLI (`whoami`, `write`, `cat`, `ls`, `search`) against a throwaway server with a key minted from a session, which also proved `jti` assertions work across many requests and that a key cannot mint a key.

What changed:
1. **Lockout (S-08)**: `lib/authStore.ts#verifyAndTrack(email, proof, ip)`. Failures are counted in memory per **(email, IP)** (5 → 30 s, doubling to 30 min) and per **IP across emails** (30 per 15 min blocks the address). A correct proof from another address still signs in. Nothing is written to `.auth.json` on a failure any more (the old `failedAttempts`/`lockedUntil` fields stay in the type for old files; a stale lock in an old file is ignored). A restart forgets the counters.
2. **Enumeration (S-08/S-09)**: an unknown account runs a real Argon2 verify against a decoy hash and counts against the caller's IP. `POST /api/auth/register` answers `{ ok: true }` for an email that already has an account in `.users.json` **or** an orphaned `.auth.json` record (which used to be overwritten, handing that address to a stranger) and changes nothing; its `409` depends on the folder name only. The register page treats `CredentialsSignin` after a successful register as "pending approval" so the next screen doesn't reveal it either.
3. **Registration (S-09)**: `lib/registrationPolicy.ts`: pending registrations expire after 14 days (`PENDING_REGISTRATION_DAYS`) on a register call or the admin user list; the folder is removed only if it holds nothing but the vault descriptor; `ADMIN_EMAIL` and non-pending accounts are never expired. At most 25 registrations per rolling day (`REGISTRATION_DAILY_CAP`) → `429`. The admin approval table now shows the registration time, not just the date.
4. **Assertions (S-10)**: `lib/apiKeyAuth.ts` rejects `exp - iat > 300`; an assertion with a `jti` is accepted once per `kid` (in memory, until its expiry, 50,000 max, checked only after the signature verified). `connected-lib` and the desktop's `bearer.ts` now send a `jti`; older CLIs without one keep working.
5. **Minting**: `requireAuth({ sessionOnly: true })` → `403 session-required` for any bearer on `POST /api/keys` and `PUT /api/auth/password`. `DELETE /api/keys` (used by `tinkernote logout`) still accepts a bearer.
6. **Sessions (S-11)**: `UserEntry.sessionEpoch`, stamped into the JWE (`epoch`) at sign-in and checked on every session read (`decodeCurrentSessionToken`: API auth, the gate, `/api/auth/session`). No epoch = 0 on both sides, so the deploy signs nobody out. `POST /api/auth/signout-all` bumps it; so does every password change/recovery/admin reset (`applyLoginPasswordChange`), and the caller of a password change gets a fresh cookie so they stay signed in.
7. **Google**: `email_verified` must be `true` (or `"true"`), else `AccessDenied`.
8. **Logging**: note paths, rename targets and search queries moved to `logDebug` (`LOG_LEVEL=debug`).

Deviations / notes:
- The lockout is **in memory**, not persisted (the plan didn't say). One process, restart-forgiving, and the proof is 256 bits; the point is bounding hashing work and not letting anyone lock someone else out.
- There is **no UI button for "sign out everywhere" yet**, only the endpoint (`POST /api/auth/signout-all`); a settings button is a small follow-up.
- A **desktop app signed in with an API credential** can no longer mint keys or change the password from Settings (the proxy attaches a bearer to everything); use the browser or a cookie sign-in for those.
- `GET /api/keys` and the rest of the key routes are unchanged; only minting was restricted.
- Method/path binding of assertions (the `aud` bump) is still deliberately not done.
- Not exercised: a real Google round trip (the token endpoint is stubbed in the tests).
- Open question left as recommended: admin approval stays the control; no email verification.
