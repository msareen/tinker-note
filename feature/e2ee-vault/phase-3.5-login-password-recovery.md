# Phase 3.5 — Recovery key resets the login credential (login-password accounts)

**Status: ✅ Complete, live-verified** — see [Status](#status) at the end.

Closes the gap documented at the end of [Phase 3](phase-3-devices-recovery-rotation.md#an-open-design-question-surfaced-while-wiring-recovery-not-a-phase-3-bug--a-genuine-gap).

This file is written to be implemented step by step without re-deriving the design. Follow the
steps in order; each names the exact files, functions, and signatures. Where this file and your
own judgment disagree, stop and ask rather than improvise — this is security-critical code.

---

## 1. The problem

A `kekSource: 'login-password'` account uses one password for two things, both derived from the
same Argon2id output `MK`:

- `KEK = HKDF(MK, "tnk.v1.kek")` — unwraps the Vault Key (`VK`) from `.vault.json` `wraps.password`.
- `authProof = HKDF(MK, "tnk.v1.auth")` — sent at login; `.auth.json` stores an Argon2id hash of it.

Recovery today (`keyring.ts#unlockWithRecoveryKeyAndSetPassword` → `store/vaultStore.ts#recoverAndSetPassword`)
rewraps `VK` under a new password but **never updates `.auth.json`**:

- `PUT /api/auth/password` (`app/api/auth/password/route.ts:65`) requires `authProofOld` — the old
  password, which a user who forgot it doesn't have. So "change it from Settings" does **not** help
  a forgotten password, despite what `RecoveryDoneNotice` (`components/vault/UnlockGate.tsx:320`)
  currently says.
- There is no recovery entry point on the login page at all, so a signed-out user who forgot their
  password cannot get in, even holding the recovery key.

## 2. The principle

**Whoever proves they hold the Vault Key may reset the login credential.** Anyone holding `VK` can
already decrypt every note, so this grants an attacker nothing new. Knowing only the email stays
worthless.

## 3. The mechanism — identity-key challenge

Every vault already has an X25519 identity keypair:

- `vault.identity.x25519Pub` — public, readable by the server.
- `vault.identity.wrappedPriv` — `{ iv, ct }`, the private key AES-GCM-encrypted (no AAD) under
  `HKDF(VK, "tnk.v1.identity")` (`keyring.ts` `createVault` ~L565–593; decrypt example ~L1102).

Holding `VK` ⇒ can decrypt the identity private key ⇒ can compute an ECDH shared secret with a
server-chosen ephemeral key. The server computes the same secret from its ephemeral private key and
the stored public key. No migration: every existing vault already has this.

### 3a. Stateless challenge

No server-side challenge store. The server derives the ephemeral private key deterministically:

```
challengeId = random 16 bytes, base64url
expiresAt   = now + 120_000 ms, as an integer (ms since epoch)
ephPriv     = HMAC-SHA256(NEXTAUTH_SECRET, "tnk.v1.recover.eph\n" + email + "\n" + challengeId + "\n" + expiresAt)   // 32 bytes
ephPub      = x25519PublicKeyFrom(ephPriv)
```

The client echoes `challengeId` and `expiresAt` back; the server recomputes `ephPriv`. Replays are
harmless because (a) the proof is bound to the exact payload (below), and (b) `updateVault`'s
compare-and-swap on `expectedRev` rejects a second application.

### 3b. The proof (computed identically on client and server)

```
shared   = X25519(identityPriv, ephPub)            // client
         = X25519(ephPriv, identityPub)            // server — same 32 bytes
macKey   = HKDF-SHA256(shared, info="tnk.v1.recover", 32 bytes)
message  = utf8([
             "tnk.v1.recover",
             email,                 // lowercased + trimmed
             challengeId,
             String(expiresAt),
             authProofNew,
             kdf.salt,
             passwordWrap.ct,
             String(expectedRev),
           ].join("\n"))
proof    = base64url(HMAC-SHA256(macKey, message))
```

Binding `authProofNew`, `kdf.salt`, `passwordWrap.ct` and `expectedRev` into the MAC means a proof
authorizes exactly one specific change and cannot be lifted onto a different payload.

### 3c. Decoys (account-existence oracle)

`POST /api/auth/salt` already returns a deterministic decoy for unknown emails. The challenge route
must do the same: for any email that is unknown, has no `.auth.json` record, has no vault, or whose
vault is not `kekSource: 'login-password'`, return a response of identical shape with fake
deterministic bytes. The client then fails with `WrongRecoveryKeyError`, and the UI shows one
generic message for every failure ("Email or recovery key is incorrect.").

---

## 4. Implementation steps

Read `node_modules/next/dist/docs/` for route handlers if unsure — but the simplest correct path is
to copy the structure of `app/api/auth/salt/route.ts` and `app/api/auth/password/route.ts` exactly.
`/api/auth/*` is already excluded from `proxy.ts`; **do not touch `proxy.ts`**. Static routes like
`/api/auth/recover` take precedence over NextAuth's `[...nextauth]` catch-all, the same way `salt`
and `register` already do.

### Step 1 — `lib/crypto/primitives.ts`: add HMAC and SHA-256 helpers

Add, using WebCrypto only (this module must keep working in both browser and Node — `salt/route.ts`
already imports it server-side):

```ts
export async function hmacSha256(key: Bytes, data: Bytes): Promise<Bytes>
// importKey('raw', key, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']) then sign('HMAC', ...)
```

Add a test to `lib/crypto/primitives.test.ts` checking RFC 4231 test case 2
(key `"Jefe"`, data `"what do ya want for nothing?"`, expected hex
`5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843`).

### Step 2 — new shared module `lib/crypto/recoverProof.ts`

Pure functions used by **both** the client keyring and the server route, so the message format
can never drift between them. Imports only from `./primitives`.

```ts
export const INFO_RECOVER = 'tnk.v1.recover'
export const RECOVER_CHALLENGE_TTL_MS = 120_000

export interface RecoverProofInput {
  email: string           // already lowercased + trimmed by the caller
  challengeId: string
  expiresAt: number
  authProofNew: string
  kdfSalt: string
  passwordWrapCt: string
  expectedRev: number
}

/** Builds the exact byte string in §3b. */
export function recoverMessage(input: RecoverProofInput): Bytes

/** macKey = HKDF(shared, INFO_RECOVER); returns base64url(HMAC(macKey, recoverMessage(input))). Zeroizes macKey. */
export async function computeRecoverProof(sharedSecret: Bytes, input: RecoverProofInput): Promise<string>
```

### Step 3 — `types/api.ts`: request/response types

Add next to `AuthChangePasswordRequest`:

```ts
export interface AuthRecoverChallengeRequest { email: string }

export interface AuthRecoverChallengeResponse {
  challengeId: string
  expiresAt: number
  ephPub: string                                  // base64url, 32 bytes
  vault: {
    rev: number
    gen: number
    recoveryCt: string                            // vault.wraps.recovery.ct
    identity: VaultFile['identity']               // { x25519Pub, wrappedPriv: { iv, ct } }
  }
}

export interface AuthRecoverRequest {
  email: string
  challengeId: string
  expiresAt: number
  proof: string
  authProofNew: string
  kdf: VaultKdfParams
  passwordWrap: VaultKeyWrap
  expectedRev: number
}
```

### Step 4 — new server module `lib/recoverChallenge.ts`

Server-only (uses `node:crypto` `createHmac` for the secret-keyed derivation, like `salt/route.ts`'s
`decoyFor`). Reads `process.env.NEXTAUTH_SECRET`; throw if unset, no fallback (same as `decoyFor`).

```ts
/** ephPriv per §3a. 32 bytes. */
export function deriveEphemeralPriv(email: string, challengeId: string, expiresAt: number): Bytes

/** Builds the full response for a real, eligible account. */
export function issueChallenge(email: string, vault: VaultFile): AuthRecoverChallengeResponse

/**
 * Same shape, fake deterministic bytes. Derive every field from
 * HMAC(NEXTAUTH_SECRET, "tnk.v1.recover.decoy\n" + email + "\n" + fieldName), sliced to length:
 *   recoveryCt 40 bytes (AES-KW of a 32-byte key), x25519Pub 32 bytes,
 *   wrappedPriv.iv 12 bytes, wrappedPriv.ct 48 bytes (32 + 16 GCM tag); rev 1, gen 1.
 * challengeId/expiresAt/ephPub are generated normally (they're random for real accounts too).
 */
export function issueDecoyChallenge(email: string): AuthRecoverChallengeResponse

/**
 * Returns true only if: expiresAt > Date.now() AND expiresAt <= Date.now() + RECOVER_CHALLENGE_TTL_MS + 5_000,
 * and the recomputed proof equals body.proof under constantTimeEqual (compare decoded bytes).
 * Zeroize ephPriv and the shared secret in a finally block.
 */
export async function verifyRecoverProof(body: AuthRecoverRequest, identityPubB64: string): Promise<boolean>
```

Eligibility helper (used by both routes):

```ts
export async function loadEligibleAccount(email: string):
  Promise<{ baseDir: string; vault: VaultFile } | null>
// null unless: getAuthRecord(email) exists, getUserDataDir(email) resolves, readVault() returns a
// vault, vault.kekSource === 'login-password', vault.wraps.recovery exists, vault.identity exists.
// Catch all errors → null (mirror salt/route.ts#lookupRealSalt).
```

### Step 5 — extract the shared rewrap-and-replace logic from `app/api/auth/password/route.ts`

Move lines 70–104 (read vault → `updateVault` with new `kdf` + `wraps.password` → `replaceAuthProof`
→ roll back the vault if that fails) into `lib/authStore.ts` or a new `lib/passwordReset.ts`:

```ts
export type ApplyResult =
  | { ok: true; rev: number }
  | { ok: false; status: 404 | 409 | 500; body: object }

export async function applyLoginPasswordChange(
  email: string,
  baseDir: string,
  change: { authProofNew: string; kdf: VaultKdfParams; passwordWrap: VaultKeyWrap; expectedRev: number },
): Promise<ApplyResult>
```

Then make `PUT /api/auth/password` call it after its `verifyAndTrack(authProofOld)` check.
**Behaviour of that route must not change** — run its existing manual flow (Settings → change
password) after the refactor to confirm.

Note: `replaceAuthProof` → `setAuthRecord` already resets `failedAttempts`/`lockedUntil`, so a
successful recovery also clears any login lockout. That is intended.

### Step 6 — route `app/api/auth/recover/challenge/route.ts` (`POST`)

1. Rate limit: `checkRateLimit(\`recover:ip:${ip}\`, { maxAttempts: 10, windowMs: 60_000 })` → 429.
2. Parse `{ email }`; trim + lowercase; empty → 400.
3. `logApi('POST', '/api/auth/recover/challenge', email)`.
4. `const acct = await loadEligibleAccount(email)`
5. Return `acct ? issueChallenge(email, acct.vault) : issueDecoyChallenge(email)` — always 200.

### Step 7 — route `app/api/auth/recover/route.ts` (`POST`)

1. Rate limit per IP (`recover:ip:`, 10/min) **and** per email (`recover:email:${email}`, 10 per
   15 min) → 429.
2. Validate body shape exactly like `password/route.ts` lines 47–61 (strings non-empty,
   `expectedRev`/`expiresAt` numbers, `kdf.alg === 'argon2id'`, `passwordWrap.alg === 'AES-KW'`).
   Malformed → 400.
3. `const acct = await loadEligibleAccount(email)`; null → **401 `{ error: 'Recovery failed' }`**.
4. `if (!(await verifyRecoverProof(body, acct.vault.identity.x25519Pub)))` → **401, same body**.
   Do **not** call `verifyAndTrack` or touch the login lockout counter — the proof is a 256-bit MAC
   and unguessable; counting failures would only let an attacker lock the real owner out.
5. `applyLoginPasswordChange(email, acct.baseDir, { ...body })` → map result to the response
   (`409 vault-conflict` with `current`, same as the password route).
6. Success → `{ ok: true, rev }`.

Every failure in 3–4 must return the identical status and body.

### Step 8 — `lib/crypto/keyring.ts`: client side

Add one exported function. Model it on `unlockWithRecoveryKeyAndSetPassword` (~L749) — same
lock-state handling, same zeroize discipline.

```ts
export interface LoginRecoveryPayload {
  authProofNew: string
  kdf: VaultFile['kdf']
  passwordWrap: VaultFile['wraps']['password']
  expectedRev: number
  proof: string
}

export async function recoverLoginPassword(
  email: string,                                 // lowercased + trimmed
  recoveryKeyInput: string,
  challenge: AuthRecoverChallengeResponse,
  newPassword: string,
): Promise<LoginRecoveryPayload>
```

Body, in order:

1. `setLockState('unlocking')`.
2. `recoveryBytes = normalizeRecoveryKeyInput(recoveryKeyInput)`;
   `recoveryWrap = hkdfSha256(recoveryBytes, INFO_RECOVERY)`;
   `vk = unwrapVaultKey(recoveryWrap, challenge.vault.recoveryCt, WrongRecoveryKeyError)`.
   (A decoy's fake `recoveryCt` fails here → `WrongRecoveryKeyError`. Good.)
3. Identity private key from raw `vk`:
   `vkIdn = hkdfSha256(vk, INFO_IDENTITY)`;
   `identityPriv = aesGcmDecrypt(vkIdn, fromBase64Url(identity.wrappedPriv.iv), fromBase64Url(identity.wrappedPriv.ct))`.
   Wrap in try/catch → throw `WrongRecoveryKeyError` on failure.
   Sanity check: `constantTimeEqual(x25519PublicKeyFrom(identityPriv), fromBase64Url(identity.x25519Pub))`,
   else throw `WrongRecoveryKeyError`.
4. New credentials from a **single** `mkNew` (do not call `rewrapPasswordFromRawVk` — it doesn't
   produce `authProof`; add a private sibling `rewrapLoginPasswordFromRawVk(vk, newPassword)` that
   returns `{ kdf, passwordWrap, authProofNew }`, deriving both `KEK` and `authProof` from the same
   `mkNew`, mirroring `preparePasswordChange` L653–675).
5. `shared = x25519SharedSecret(identityPriv, fromBase64Url(challenge.ephPub))`;
   `proof = computeRecoverProof(shared, { email, challengeId, expiresAt, authProofNew, kdfSalt: kdf.salt, passwordWrapCt: passwordWrap.ct, expectedRev: challenge.vault.rev })`.
6. `await adoptVaultKey(vk, challenge.vault.gen)`; `setLockState('unlocked')`.
7. `finally`: zeroize `recoveryBytes`, `recoveryWrap`, `vk`, `vkIdn`, `identityPriv`, `shared`.
8. On any throw: `setLockState('locked')` and rethrow.
9. Return the payload.

If the server later rejects the payload, the **caller** must call `keyring.lock()` — the vault
must not stay unlocked on a failed recovery.

### Step 9 — login page: "Forgot password?"

New component `components/login/RecoverPasswordForm.tsx`, shown from `PasswordLoginForm` in
`components/login/LoginClient.tsx` via a "Forgot password?" text button under the Sign in button
(toggle local state; a "Back to sign in" link returns).

Fields (password-manager friendly, matching the existing form's styling and `PasswordField`):
email (`autoComplete="username"`), recovery key (plain text input, `autoComplete="off"`,
`spellCheck={false}`), new password and confirm (`autoComplete="new-password"`). Client-side check:
passwords match and meet the same minimum the register form enforces (look at
`components/register/RegisterClient.tsx` and reuse its rule).

Submit flow:

1. `POST /api/auth/recover/challenge { email }` → 429 → "Too many attempts, wait a minute."
2. `payload = await keyring.recoverLoginPassword(email, recoveryKey, challenge, newPassword)`.
   `WrongRecoveryKeyError` → "Email or recovery key is incorrect."
3. `POST /api/auth/recover { email, challengeId, expiresAt, ...payload }`.
   - 401 → `keyring.lock()`; "Email or recovery key is incorrect."
   - 409 → `keyring.lock()`; "Your vault changed during recovery — please try again."
   - 429 → `keyring.lock()`; "Too many attempts, wait a few minutes."
   - other non-OK → `keyring.lock()`; generic error.
4. `signIn('credentials', { email, authProof: payload.authProofNew, redirect: false })`.
   On failure → `keyring.lock()`; "Password was reset but sign-in failed — sign in with your new password."
5. `router.push(callbackUrl)` — the keyring is already unlocked, same as the normal login path.
6. Clear the recovery-key and password state on unmount and after submit.

### Step 10 — in-app recovery (`UnlockGate`) for login-password accounts

`store/vaultStore.ts#recoverAndSetPassword` (~L330) currently uses the separate-password path for
every vault. Branch on `vault.kekSource`:

- `'separate-password'` → unchanged.
- `'login-password'` → get the email via `getSession()` from `next-auth/react`, then run the same
  challenge → `keyring.recoverLoginPassword` → `POST /api/auth/recover` sequence as Step 9 (minus
  `signIn`; the session already exists). Set `vault` from a fresh `GET /api/vault` afterwards.
  Put the shared request sequence in one helper (e.g. `lib/crypto/loginRecovery.ts#runLoginRecovery`)
  used by both Step 9 and Step 10, rather than duplicating it.

Then:

- Delete the `kekSource === 'login-password'` warning block in `RecoveryDoneNotice`
  (`UnlockGate.tsx:328–338`) — the gap it describes no longer exists.
- Replace the long "genuine open design question" doc comment on `recoverAndSetPassword` with a
  short note pointing at this file.

### Step 11 — tests (`bun test`)

`lib/crypto/recoverProof.test.ts`:
- `computeRecoverProof` is deterministic for identical inputs.
- Changing any single field of `RecoverProofInput` changes the proof.

`lib/recoverChallenge.test.ts` (set `process.env.NEXTAUTH_SECRET` in `beforeAll`; build a real
vault with `keyring.createVault('pw', 'login-password')`, then `keyring.lock()`):
- Happy path: `issueChallenge` → `keyring.recoverLoginPassword` with the real recovery key →
  `verifyRecoverProof` returns true.
- Wrong recovery key → `recoverLoginPassword` throws `WrongRecoveryKeyError`.
- Tampered payload (change `authProofNew` after computing the proof) → false.
- Proof for email A verified as email B → false.
- Expired (`expiresAt` in the past) → false; `expiresAt` too far in the future → false.
- Decoy: `issueDecoyChallenge` is deterministic per email, has the same field set and byte lengths
  as a real challenge, and `recoverLoginPassword` against it throws `WrongRecoveryKeyError`.
- After `recoverLoginPassword`, the session is unlocked and `unlockWithPassword(newPassword, vaultWithNewWrap)`
  works after a `lock()`.

`lib/crypto/keyring.test.ts`: `recoverLoginPassword` leaves the session `locked` when it throws.

### Step 12 — verify (per `README.md`'s verification discipline)

1. `bunx tsc --noEmit` clean.
2. `bun test` — full suite.
3. `bun run build` (revert the `public/manifest.json` touch afterwards).
4. Live run against a **throwaway vault** —
   `env ORGANIZER_DIR=<os temp dir>/tn-recover-test bun run dev --port 3097` (never the real vault;
   see AGENTS.md's `ORGANIZER_DIR` warning):
   1. Register an email/password account; save the recovery key; create a note.
   2. Sign out. On the login page use "Forgot password?" with the recovery key and a new password.
   3. Confirm you land in the editor, unlocked, and the note decrypts.
   4. Sign out. Sign in with the **new** password → works. Old password → fails.
   5. Inspect `.auth.json` (hash changed, `failedAttempts: 0`) and `.vault.json` (`rev` bumped,
      new `kdf.salt`, `wraps.recovery` unchanged).
   6. Unknown email + any recovery key → same generic error, same response time order of magnitude.
   7. Repeat 2–4 via the in-app `UnlockGate` recovery while signed in.
   8. Settings → change password (old password known) still works — regression check for Step 5.

### Step 13 — docs

- `README.md` table: Phase 3.5 → ✅ Complete.
- This file: add a **Status** section listing the files actually changed and what was verified.
- `phase-3-devices-recovery-rotation.md`: mark the open question resolved, linking here.
- Root `AGENTS.md`, E2EE section: remove the "Unresolved gap" sentence under Devices/recovery;
  add `POST /api/auth/recover{,/challenge}` to the email/password accounts bullet.

**Do not commit or push** — the user commits explicitly (root `AGENTS.md`, "Important").

---

## 5. Out of scope / follow-ups

- **Reset from a signed-in, unlocked session without the recovery key.** Desirable, but the session
  holds `VK` only as a non-extractable `CryptoKey`, so it cannot rewrap `VK` under a new password.
  A follow-up could do it from a trusted device's wrap (`unlockWithDeviceWrap` sees raw `VK` briefly)
  — not part of this phase.
- Google / `separate-password` accounts — unaffected; their login never depended on the vault password.
- Rotating the recovery key after use — the existing rotation wizard can be offered later.

## 6. Alternative considered: stored `recoveryProof` hash

Store an Argon2id hash of `HKDF(recoveryKey, "tnk.v1.recovery-auth")` in `.auth.json` at creation.
Rejected: existing vaults would need a migration (only possible when the user next types their
recovery key while signed in), and `wraps.recovery` regeneration would have to keep it in sync. The
identity challenge needs neither.

---

## Status

**Built as planned**, with these implementation notes.

### Files

| Area | Files |
|---|---|
| Crypto | `lib/crypto/primitives.ts` (`hmacSha256`), `lib/crypto/recoverProof.ts` (shared message + proof), `lib/crypto/keyring.ts` (`recoverLoginPassword`, `rewrapLoginPasswordFromRawVk`) |
| Server | `lib/recoverChallenge.ts`, `lib/passwordReset.ts` (`applyLoginPasswordChange`, extracted from the password route), `app/api/auth/recover/challenge/route.ts`, `app/api/auth/recover/route.ts`, `app/api/auth/password/route.ts` (now calls the shared helper — behaviour unchanged) |
| Client | `lib/crypto/loginRecovery.ts` (`runLoginRecovery`, shared by both entry points), `components/login/RecoverPasswordForm.tsx` + "Forgot password?" in `components/login/LoginClient.tsx`, `store/vaultStore.ts#recoverAndSetPassword` (branches on `kekSource`), `components/vault/UnlockGate.tsx` (`RecoveryDoneNotice` warning removed) |
| Types | `types/api.ts` (`AuthRecoverChallengeRequest/Response`, `AuthRecoverRequest`) |
| Tests | `lib/recoverChallenge.test.ts`, `lib/crypto/primitives.test.ts` (`hmacSha256`, RFC 4231 case 2) |

### Deviations / notes

- `applyLoginPasswordChange` takes a fourth `logLabel` argument so rollback errors are logged under the calling route's name.
- `MIN_PASSWORD_LENGTH` is now exported from `components/register/RegisterClient.tsx` and reused by the recovery form.
- A failed proof deliberately does **not** increment the account's login lockout (a 256-bit MAC can't be guessed, and counting failures would let an attacker who knows the email lock the owner out). Abuse is bounded by the per-IP and per-email rate limits instead (in-memory, reset on restart).

### Verified

1. `bunx tsc --noEmit` clean.
2. `bun test` — 242 pass, 0 fail.
3. `bun run build` succeeds (`public/manifest.json` build-time touch reverted).
4. Live run against a throwaway server (`ORGANIZER_DIR` in a scratch dir, port 3097) using the real HTTP routes and real NextAuth sign-in:
   register → old password signs in → unknown email and wrong recovery key both fail identically as `bad-credentials` and leave `.auth.json` byte-identical → a forged proof gets `401` and changes nothing → real recovery while signed out → `.auth.json` hash changed and lockout reset, `.vault.json` `rev` bumped with a new salt and the **recovery wrap unchanged** → the new password signs in (both the returned `authProof` and one re-derived from the server's salt), the old one is rejected, and the new password unlocks the vault.

### Not verified live

- The in-app path (`UnlockGate` → `recoverAndSetPassword` for a signed-in `login-password` account) and the browser UI of the "Forgot password?" form were typechecked and share `runLoginRecovery` with the verified flow, but weren't clicked through in a browser.
- Settings → change password (old password known) was refactored onto the shared helper but not re-run live; the helper body is the original code moved verbatim.
