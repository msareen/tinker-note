# Phase 3.8 — Password pepper (server-assisted password hardening)

**Status: 📝 Planned — not started.**

## Goal

Make a stolen copy of the data folder useless for **offline password guessing**.

Today, anyone holding a user's `.vault.json` (a backup, a copied disk, a leaked snapshot) can guess that
user's password offline. Each guess costs one Argon2id derivation, then an AES-KW unwrap of
`wraps.password` that tells them at once whether the guess was right. Argon2id makes each guess slow, but a
weak or reused password still falls eventually, and then the Vault Key and every note fall with it. That
holds for **end-to-end** vaults too: zero-knowledge is only as strong as the password.

`.auth.json` is a second oracle for the same guesses. For a `login-password` account it stores an Argon2id
hash of `authProof`, with cheap parameters on the grounds that `authProof` is 256 bits of HKDF output. But
`authProof` is derived from the password: an attacker who guesses the password derives `authProof` and
compares it against the hash. So `.auth.json` alone also lets someone test passwords offline.

After this phase, every password guess needs the **server's participation**, which the server can
rate-limit, and the server still learns nothing about the password. A thief with the files but without
the server's pepper secret can't test a single guess.

This is the same idea as 1Password's Secret Key and the HSM-backed key-recovery schemes behind encrypted
messaging backups: mix a secret the attacker doesn't have into the password derivation. It is done here
with an **OPRF** rather than a plain pepper value, so the server never sees the password or anything that
lets it test one.

## Non-goals

- **Not a defence against the server operator.** The operator holds the pepper secret and the files, so it
  can still guess offline at Argon2id cost, exactly as today. It can also serve modified JavaScript; that
  limit of web-delivered E2EE is unchanged and already documented in `design.md`.
- **No change to the Vault Key or the data.** Notes, attachments, device wraps, the recovery wrap, API-key
  wraps and the server wrap (Phase 3.7) are untouched. Only the password wrap and `authProof` change.
- **Not for the recovery key.** It is 256 random bits, so offline guessing is already hopeless.
- **No "password AND server key to decrypt".** The Vault Key still opens with any one of its wraps;
  see "Why not require both" below.

## Design

### OPRF in one paragraph

An OPRF (oblivious pseudo-random function, RFC 9497) lets the client compute `F(k, x)` where the server
holds `k` and the client holds `x`, without the server learning `x` or the output, and without the client
learning `k`. The client sends a **blinded** `x`; the server applies `k` and returns it; the client
unblinds. Each evaluation is one request, and the server can count and limit those requests. The
ciphersuite is `ristretto255-SHA512`, already shipped in `@noble/curves` 2.4.0 (`ristretto255_oprf`), so
there is no new dependency. The server side runs the same library under Node.

### Derivation, before and after

```
Today
  MK        = Argon2id(password, salt, m/t/p)
  KEK       = HKDF(MK, "tnk.v1.kek")       → unwraps wraps.password
  authProof = HKDF(MK, "tnk.v1.auth")      → login (login-password accounts)

Phase 3.8
  MK        = Argon2id(password, salt, m/t/p)          (unchanged, still on the client)
  R         = OPRF(k_user, MK)                         (one round trip; the server sees only a blinded MK)
  MK'       = HKDF(MK ‖ R, "tnk.v1.pepper")
  KEK       = HKDF(MK', "tnk.v1.kek")
  authProof = HKDF(MK', "tnk.v1.auth")
```

The OPRF input is `MK`, not the raw password, so the slow Argon2id step stays on the client and the
server's evaluation is cheap. `R` never leaves the client. The server never sees `MK`, `R`, `MK'`, `KEK` or
`authProof` beyond the login proof it already receives.

### Per-user OPRF keys

Same pattern as the Phase 3.7 server keys, but a **separate secret**:

```
k_user = ristretto255 scalar from HKDF-SHA256(VAULT_PEPPER_KEY, salt = kid, info = "tnk.v1.oprf\n" + email)
```

- `VAULT_PEPPER_KEY` (32 bytes, base64url) plus `VAULT_PEPPER_KEY_ID` (default `pk1`), and
  `VAULT_PEPPER_KEY_PREVIOUS` (`kid:seed`) for rotation. Like `SERVER_VAULT_KEY`, it lives outside
  `ORGANIZER_DIR`.
- **Separate from `SERVER_VAULT_KEY` on purpose.** End-to-end users must be able to get the pepper without
  the server holding any decrypting wrap. Two secrets also let an admin enable either feature alone and back
  them up separately.
- Per-email derivation means a response computed for one user is useless for another, and the endpoint
  answers **every** email the same way (there is no per-user state to look up), so it can't be used to find
  out which accounts exist.

### Vault record

`.vault.json` `kdf` gains an optional field:

```json
"kdf": { "alg": "argon2id", "m": …, "t": …, "p": …, "salt": "…",
         "pepper": { "alg": "oprf-ristretto255-sha512", "kid": "pk1" } }
```

- Absent means today's derivation (so old vaults keep working, and a server without `VAULT_PEPPER_KEY`
  behaves exactly as now).
- `lib/vaultStore.ts#validateVaultInput` validates it structurally.
- `POST /api/auth/salt` returns `pepper` alongside the salt so the login page knows which derivation to use.
  Its decoy for unknown emails also includes `pepper` (with the current `kid`) whenever the server has a
  pepper key, so decoys still match real accounts. One small leak remains during migration: an account
  that has *not* yet been migrated answers without `pepper`, unlike a decoy. That lasts only until that
  user's next unlock, and is noted under "Open questions".

### Endpoint

`POST /api/auth/oprf` — `{ email, kid?, blinded }` → `{ kid, evaluated, proof }`

- **Unauthenticated**, because the login page needs it before sign-in (as `/api/auth/salt` does). With a
  session it ignores `email` and uses the session's.
- **Verifiable:** return a DLEQ proof (the OPRF's "VOPRF" mode) so a client can tell it was evaluated with
  that user's real published key, not a different key a compromised server uses to tell users apart.
  Each user's public key `K_user = k_user·G` is stored in `.vault.json` at migration (`kdf.pepper.pub`), so
  the client checks the proof against a value it already trusts.
- **Rate limits** (`lib/rateLimit.ts`): per IP, per email, plus a daily per-email budget, with backoff. A
  real user evaluates once per unlock, so a limit of about 10 per hour and 50 per day per email never touches
  normal use, while it caps a thief to a handful of guesses a day. Over the limit it returns `429` with
  `Retry-After`. Like the recovery proof (Phase 3.5), a failed guess can't be detected here (the server
  can't tell a right password from a wrong one), so the limit counts evaluations, not failures.
- Not counted toward the login lockout in `.auth.json`. The lockout still counts failed `authProof` checks.
- Audited as `pepper-eval` in that user's activity log, so a user can see guessing attempts against their
  account.
- `kid` may name the previous key during a pepper-key rotation (see below); anything else is `400`.

### Client: one place to derive

All 12 `argon2idDerive` call sites in `lib/crypto/keyring.ts` go through one new helper:

```ts
derivePasswordKeys(password, kdf, email): Promise<{ kek: Bytes; authProof: Bytes }>
```

It runs Argon2id, then the OPRF round trip (when `kdf.pepper` is set), then HKDF. The call sites to switch
over:

| Function | Today |
|---|---|
| `unlockWithPassword` | unlock gate |
| `verifyVaultPassword` | re-proving the password (API-key linking, mode switches) |
| `deriveLoginCredential` | login page (derives both outputs in one prompt) |
| `trustThisDeviceWithPassword` | trusting a device |
| `createVault` | registration and vault creation; peppered from birth when the server has a key |
| `preparePasswordChange` (old + new) | login-password change |
| `prepareSeparatePasswordChange` (old) | separate-password change |
| `rewrapLoginPasswordFromRawVk` | recovery for login-password accounts (Phase 3.5) |
| `rewrapPasswordFromRawVk` | recovery / admin reset (Phase 3.7) |
| `finishRotation` (check + new wrap) | Vault Key rotation |

The helper takes the email because the OPRF key is per user; every caller already knows it (session, login
form, or the vault's owner). `lib/crypto/recoverProof.ts` and the recovery flows are unaffected apart from
the new password wrap they write.

### Migration

No forced migration and no downtime. **Upgrade on the next successful password unlock:**

1. The user unlocks with today's derivation (they just proved the password).
2. If the server advertises a pepper key and `kdf.pepper` is absent, the client derives the peppered `KEK'`
   (and `authProof'`) from the same password and salt, and re-wraps the Vault Key under `KEK'`.
3. It writes the new `wraps.password` plus `kdf.pepper` with one `PUT /api/vault` (compare-and-swap on
   `rev`, as always). For a `login-password` account it updates `.auth.json` in the same step through
   `lib/passwordReset.ts#applyLoginPasswordChange`, which already does vault-then-auth with rollback, using
   the same password.
4. Until a user's first unlock after the upgrade, nothing about their account changes.

`bun run pepper-key status` (beside `server-key status`) reports how many vaults are peppered, on which
`kid`, and how many are not yet migrated.

### Pepper-key rotation

Same shape as `SERVER_VAULT_KEY` rotation: set a new `VAULT_PEPPER_KEY` + `_ID` and move the old one into
`VAULT_PEPPER_KEY_PREVIOUS`. At the next unlock the client evaluates with the vault's `kid` (still served),
then re-derives under the current `kid` and re-wraps, as in Migration. Once `pepper-key status` shows no
vault on the old `kid`, remove it.

### Losing the pepper key

This is the main operational risk, and the docs and setup wizard must say it plainly. **If
`VAULT_PEPPER_KEY` is lost, every peppered password stops working.** No data is lost: the Vault Key still
opens with the recovery key, trusted devices, API keys and (for server-managed vaults) the server wrap.
But each user would have to recover with their recovery key and set their password again.

Mitigations:
- The setup wizard generates it, prints a backup reminder, and refuses to drop it while any vault uses it
  (the same check `server-key status` already does).
- Server start-up logs a loud warning if vaults reference a `kid` the server doesn't have.
- `pepper-key status` lists the affected accounts.

### Offline behaviour

The password unlock already needs the server (`checkVault` fetches `.vault.json`), so the extra round trip
costs nothing in availability. Silent device unlock, the recovery key and the CLI's API-key wraps don't use
the password, so they are unaffected and need no OPRF call.

## Threat model, before and after

| Attacker has | Today | After Phase 3.8 |
|---|---|---|
| `.vault.json` or `.auth.json` (backup, disk copy, leak) | Unlimited offline guessing at Argon2id cost | **No guessing at all** without `VAULT_PEPPER_KEY` |
| The files plus network access to the live server | Same as above | Online guessing only, a handful a day per account, each one in the user's activity log |
| The files plus `VAULT_PEPPER_KEY` | Offline guessing | Offline guessing (unchanged): keep the two apart |
| The server operator | Can guess offline; can serve modified JS | Unchanged (out of scope) |
| Server-managed vault, files plus `SERVER_VAULT_KEY` | Full access | Full access (unchanged; the pepper protects the *password*, not the server wrap) |

## Why not require both the password and the server key to decrypt?

Covered in the discussion that led to this plan. A data key derived from password plus server secret would:
- require re-encrypting every note on a password change;
- make devices, API keys, the recovery key and server unlock all need the password;
- lose all data with a forgotten password;
- rule out server-managed mode.

The pepper gets the security benefit (a stolen file isn't enough to guess the password) while keeping the
Vault Key's one-key, many-wraps structure.

## Files

| File | Change |
|---|---|
| `lib/crypto/pepper.ts` (new) | Client OPRF: blind, finalize, verify the proof; `derivePasswordKeys` |
| `lib/crypto/keyring.ts` | Route the 12 derivation sites through `derivePasswordKeys`; migration step after unlock |
| `lib/pepperKey.ts` (new) | Server: per-user scalar from `VAULT_PEPPER_KEY`, evaluate + prove, `kid` handling |
| `app/api/auth/oprf/route.ts` (new) | The endpoint, rate limits, audit |
| `app/api/auth/salt/route.ts` | Return `pepper` (real and decoy) |
| `lib/vaultStore.ts`, `types/api.ts` | `kdf.pepper` field and validation |
| `lib/passwordReset.ts` | Reused for the login-password migration write |
| `scripts/pepper-key.ts` (new), `package.json` | `bun run pepper-key generate|status` |
| `scripts/setup-env.js` | Prompt for and generate `VAULT_PEPPER_KEY`, with the backup warning |
| `components/settings/VaultSecurityModal.tsx` | Show "Password hardened by server" and the last OPRF activity |
| `AGENTS.md`, `docs/`, `feature/e2ee-vault/README.md` | Document the env vars, the risk and the flows |

## Tests

- **Cross-implementation:** browser `lib/crypto/pepper.ts` against the Node server evaluation, using the
  RFC 9497 test vectors for `ristretto255-SHA512`.
- **Keyring:** every one of the 12 derivation sites with and without `kdf.pepper`; migration on unlock;
  rotation keeps `kdf.pepper`; recovery and admin reset write a peppered wrap.
- **Server:** per-user keys differ, the same email always gets the same key, decoys look like real
  accounts, rate limits and `429`, proof verification fails for a wrong key, previous-`kid` evaluation works
  during rotation.
- **Offline-guessing check:** with `.vault.json` and `.auth.json` but not the pepper key, a correct
  password can't be confirmed (the unwrap fails).
- **Live:** a throwaway server with several users (login-password, Google + separate password, end-to-end
  and server-managed), migration on first unlock, a password change, recovery, admin reset, a pepper-key
  rotation, and the "lost pepper key → recovery key still works" path.

## Open questions

1. **Default on or opt-in?** Proposed: on when `VAULT_PEPPER_KEY` is set, since it is invisible to users,
   but the setup wizard asks before generating it because of the backup duty.
2. **Migration leak in `/api/auth/salt`.** Accept that an unmigrated account differs from a decoy until its
   next unlock, or hide `pepper` from all salt responses and let the client learn it from the vault after
   login (costs an extra round trip on the login page)?
3. **Rate-limit numbers.** 10 per hour and 50 per day per email is a guess; it should be checked against
   real unlock frequency (several devices, auto-lock).
4. **Hardware keys later?** `k_user` derivation could move into an HSM or a separate small service without
   changing the client; worth keeping that boundary clean (`lib/pepperKey.ts`) from the start.
