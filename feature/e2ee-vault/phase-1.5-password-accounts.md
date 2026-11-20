# Phase 1.5 — Email + password accounts

**Status: ✅ Complete and verified. ⬜ Account linking UI (Google ↔ password) and `scripts/setup-env.js` prompt not built.**

## Scope (from `design.md`, §8 and the "Phase 1.5" line in §6)

> `.auth.json` at the organizer root: `{ email → { authHash, authAlg, serverSalt, createdAt,
> failedAttempts, lockedUntil } }`. Atomic tmp+rename writes — do **not** put credentials in
> `.users.json`, which has a known lost-update problem.
> `POST /api/auth/salt`, `POST /api/auth/register`, `PUT /api/auth/password`; Credentials provider in
> `lib/auth.ts`; `lib/rateLimit.ts`.
> `app/register/page.tsx`, and a password form on `app/login/page.tsx` alongside the existing Google
> button.
> `kekSource` in `.vault.json`; account linking in Settings.
> `scripts/setup-env.js` gains a prompt for enabling password accounts, and the Google client
> id/secret become optional when password login is on.

Full design context: §8 (the whole section — one-password-two-derivations, registration, one-step
login, `kekSource`, password change, recovery asymmetry, the honest trade-off) in `design.md`.

## What was built

- **`lib/authStore.ts`** — `.auth.json`, Argon2id-hashed `authProof` (cheap params — `authProof` is
  already 256 bits of HKDF output, not a guessable password), `failedAttempts`/`lockedUntil` with
  exponential backoff. Its own file, not a `.users.json` field.
- **`lib/rateLimit.ts`** — generic in-memory fixed-window limiter + client-IP helper, used for
  per-IP throttling on `/api/auth/salt` and `/api/auth/register`.
- **`app/api/auth/salt/route.ts`** — unauthenticated (has to be — the client needs the salt before
  it can prove anything), returns a deterministic HMAC-based decoy for any email with no vault, so
  probing a nonexistent account costs the same as a real one.
- **`app/api/auth/register/route.ts`** — creates `.users.json` entry + vault directory +
  `.vault.json` + `.auth.json` atomically.
- **`app/api/auth/password/route.ts`** — password change with the two-write rollback-on-failure
  logic the plan specifies (update `.vault.json` first, roll it back if the `.auth.json` write then
  fails).
- **`lib/auth.ts`** — added `CredentialsProvider` alongside Google. The `signIn`/`jwt` callbacks were
  rewritten to branch on `account.provider`, since a Credentials sign-in has no OAuth `profile`, only
  whatever `authorize()` returned as `user`.
- **`lib/crypto/keyring.ts`** — `createVault(password, kekSource)` (`'login-password'` additionally
  derives `authProof` and sets `enrollment.state: 'done'` immediately, since a password account has
  no plaintext phase to convert); `deriveLoginCredential`/`unlockWithDerivedKek` split registration's
  one-shot derivation into two steps so login can `signIn()` with `authProof` and unlock with the
  already-derived `KEK` in the same round of user input; `preparePasswordChange`.
- **`app/register/page.tsx`** + a password form on the login page.
- **`lib/vaultStore.ts#validateVaultInput`** extracted out of `app/api/vault/route.ts` so
  `POST /api/auth/register` (which also creates a vault) reuses the exact same structural check.
- `/api/auth/*` needed no `proxy.ts` whitelisting — that whole prefix was already excluded from the
  middleware for NextAuth's own `[...nextauth]` routes. `PUT /api/auth/password` is *not* public;
  it gates itself with `requireAuth()` plus a check of the *old* `authProof`, matching the plan's
  requirement that a valid session alone isn't enough to change the credential.

## Verified

- 160 unit tests as of this phase, `tsc --noEmit` clean, production build green.
- **Two full live-server integration runs.** One exercised the crypto/vault round-trip. A second
  exercised the entire real auth stack: decoy-salt determinism, registration, on-disk state
  (`.users.json`/`.auth.json`/`.vault.json`) correctness, real-salt-after-registration, a **genuine
  NextAuth Credentials sign-in** with actual CSRF token and cookie-jar handling (not mocked), an
  authenticated API call on that session, and vault unlock via the derived KEK. All 9 checks passed.

## Deferred (explicitly, not silently)

- **Account linking in Settings** (Google account adding a password login, or vice versa, per
  `design.md`'s "Account linking falls out of the same field" paragraph). The `kekSource` field and
  underlying crypto support both directions; no UI exists to trigger it.
- **`scripts/setup-env.js` prompt for enabling password accounts** and making Google client
  id/secret optional when password login is the chosen path — not touched.
- **A settings-panel password-change UI** — `preparePasswordChange` (client) and
  `PUT /api/auth/password` (server) both exist and are tested, but nothing in the Settings UI calls
  them yet. (This is called out again in the Phase 3 file, since "password change UI" was grouped
  there in the plan's phase list even though the crypto landed here.)
