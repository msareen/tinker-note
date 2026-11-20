# Phase 3 — Devices, recovery, password change, rotation

**Status: ✅ Core complete and verified. "Disable encryption" (reverse enrollment) was deferred here and landed in [Phase 3.6](phase-3.6-enrollment-and-disable.md).**

## Scope (from `design.md`, §3g, §3h, §3e, §3f, and the "Phase 3" line in §6)

> Device wraps + IndexedDB (bump `lib/db.ts` to `DB_VERSION = 4`, add a `vault` store); device list
> with revoke in Settings; QR onboarding with `react-qr-code` (already a dependency); recovery flow;
> password change (rewrap only); VK rotation with a resumable progress UI.

Full design context: §3g (multi-device model, QR diagram), §3h (rotation — rewrap RK per note,
never re-encrypt bodies), §3e (password change is a rewrap), §3f (recovery model — no server-side
reset, forces a new password afterward) in `design.md`.

## What was built

**Crypto backend (`lib/crypto/`):**
- `device.ts` — device X25519 keypair generation and IndexedDB storage, using *native* WebCrypto
  X25519 (`generateNativeX25519KeyPair` etc. in `primitives.ts`) rather than `@noble/curves`,
  specifically so the private key can be a genuinely non-extractable `CryptoKey` — the two
  implementations interoperate freely on the wire (a public key is just 32 raw bytes either way).
- `keyring.ts` additions: `trustThisDeviceWithPassword` (re-derives VK from the password — not the
  live session, which can't export it — to wrap it for a device), `unlockWithDeviceWrap` (the
  silent-unlock path, ECDH → HKDF → AES-GCM), `prepareSeparatePasswordChange` and
  `unlockWithRecoveryKeyAndSetPassword` (the `separate-password`/Google-account rewrap paths —
  `preparePasswordChange` from Phase 1.5 already covered `login-password`), and
  `startRotation`/`rewrapNoteForRotation`/`rewrapAttachmentForRotation`/`finishRotation`.
- `devicePairing.ts` (new this pass) — encode/decode for the manual pairing code (see below).
- **A documented deviation from the plan found while implementing rotation**: `design.md` describes
  rotation as changing only the `rk:` header field, keeping note bodies byte-identical. That isn't
  achievable with the envelope format this codebase actually shipped — `records.ts` binds the
  *entire* header (including `rk`/`gen`) into the AEAD's additional authenticated data specifically
  so the server can't tamper with any header field undetectably, so changing `rk`/`gen` necessarily
  invalidates the body's existing authentication tag. Rotation therefore fully decrypts and
  re-encrypts each note's body under a fresh Record Key — the plan's actual goals (cheap, resumable,
  one PUT per note, old-generation access revoked) all still hold exactly as described; only the
  literal "byte-identical ciphertext" claim doesn't. Documented in `keyring.ts`'s rotation section
  doc comment.

**UI wiring:**
- `store/vaultStore.ts` — `checkVault()` now attempts a silent device unlock (reading, never
  creating, a device identity) before falling back to `'locked'`. New actions:
  `unlockAndTrustDevice`, `addDeviceByCode`, `recoverAndSetPassword`, `revokeDevice`.
- `components/vault/UnlockGate.tsx` — a "Remember this device" checkbox on the password-unlock form;
  the recovery form now collects the recovery key *and* a new password together (not sequentially,
  per the design's explicit requirement) and calls `unlockWithRecoveryKeyAndSetPassword`; a
  `PairingOfferPanel` on the locked screen shows this device's pairing code (as text and a
  `react-qr-code` QR) plus a "check again" button.
- `components/settings/DevicesModal.tsx` (new) — device list with revoke, and the receiving side of
  pairing (paste a code + password + label).
- `components/settings/VaultSecurityModal.tsx` (new) — password change (branches on `kekSource`:
  `login-password` calls `preparePasswordChange` + `PUT /api/auth/password`; `separate-password`
  calls `prepareSeparatePasswordChange` + a direct `PUT /api/vault`), and the rotation wizard
  (confirm password → walk the file tree via `GET /api/files`/`GET /api/media/list`, rewrap each
  note/attachment, `finishRotation`, PUT the result — resumable via checking each envelope's
  `header.gen` before rewrapping).
- Both wired into `SettingsPaneContent.tsx` under a new "Vault" section, shown only when
  `useVaultStore().vault !== null`.

**Manual device pairing** (the QR/paste-code decision): a full camera-based QR *reader* was not
built, per the plan's own explicit allowance — the pairing code is copy/pasted (with a QR code
rendered for convenience via the already-present `react-qr-code`, in case scanning is added later).
This still exercises the real ECDH/HKDF/AES-GCM wrap — `trustThisDeviceWithPassword` doesn't
distinguish "this browser's own device" from "a pasted-in peer's public key."

## Two real pre-existing bugs found and fixed while wiring this phase

1. **`UnlockGate`'s top-level `status === 'unlocked'` check could unmount a reveal screen before it
   ever rendered.** `keyring.createVault`/`unlockWithRecoveryKeyAndSetPassword` flip the keyring's
   lock state to `'unlocked'` *synchronously*, well before the calling component (which still has a
   network round-trip — `putVault`/`updateVaultWithRetry` — ahead of it) gets a chance to show its
   own local "here's your recovery key" state. Since `UnlockGate` re-renders reactively on every
   `status` change, it would switch to rendering `children` and unmount the reveal component first.
   Fixed with a new store-level `pendingNotice` field, set to a placeholder *before* calling into the
   keyring at all (not after it resolves), so there is no window, however small, where `status` could
   read `'unlocked'` while nothing is holding the gate. This was a latent bug in Phase 1's
   `CreateVaultForm`/`RecoveryReveal` flow, not something this phase introduced — it surfaced because
   this phase needed to add a second, structurally identical reveal (`RecoveryDoneNotice`) and would
   have shipped the same bug a second time otherwise.
2. **The bottom-level `status === 'no-vault' ? <CreateVaultForm/> : <UnlockForm/>` branch used the
   wrong signal.** `createVault()` flips `status` to `'unlocking'` immediately on submit, before
   `vault` is ever populated — so this condition would swap `CreateVaultForm` out for `UnlockForm`
   the instant a user submitted the creation form, before any result came back. Fixed by keying on
   `vault === null` instead, which is actually null throughout vault *creation* and already populated
   before any *unlock* attempt begins (from `checkVault()`).

## Verified

- `tsc --noEmit` clean, 211 tests pass (5 new for `devicePairing.ts`'s encode/decode round-trip and
  malformed-input handling; `device.ts` itself has no test file, same as `docCache.ts`/`noteCache.ts`
  — all three need a real browser's IndexedDB, untestable in `bun test`), production build green.
- **Live E2E run against a throwaway server, 9 checks, all passing**: vault creation, a simulated
  device trust (using the same native X25519 primitives `device.ts` wraps, since `device.ts` itself
  needs a real browser — this exercises the actual ECDH/HKDF/AES-GCM wrap crypto, just not
  `device.ts`'s own IndexedDB persistence), a genuinely silent unlock with **zero** password prompts,
  device revocation, a full password change (old password confirmed rejected afterward, the note's
  own envelope confirmed untouched), and a full rotation pipeline (note rewrapped, `gen` bumped,
  `finishRotation` run, the rotated note confirmed to still decrypt correctly).
  - One task-list item from the original directive turned out to be based on a claim `design.md`
    itself doesn't hold in this codebase's actual envelope format: verifying "ciphertext body bytes
    byte-identical before and after rotation" isn't meaningful here, since rotation fully
    re-encrypts each note's body (see the documented deviation above). The E2E script instead
    verifies the property that actually matters: the rotated note decrypts correctly, under the
    correct new generation, after `finishRotation`.

## What is NOT built

- **"Disable encryption" (reverse enrollment)** — decrypt every note in place, delete `.vault.json`.
  Listed under this phase in the plan's escape-hatch section (§7). Explicitly deferred, not
  attempted hastily: it's a distinct, high-stakes, irreversible-if-done-wrong flow (walking every
  note and writing plaintext back, on top of an already large phase) that deserves the same
  dedicated design-and-verify pass rotation just got, not a rushed addition at the end of this one.

## An open design question surfaced while wiring recovery (not a Phase 3 bug — a genuine gap)

`unlockWithRecoveryKeyAndSetPassword` correctly handles `kekSource: 'separate-password'` vaults
(Google accounts, or a password account that opted out of sharing its login password) — recovery
rewraps `wraps.password` with no server involvement at all, since there's no `.auth.json` record for
the server to check.

For a `kekSource: 'login-password'` account, the design (`design.md` §8) says recovery must rewrite
**both** `wraps.password` *and* `authProof`. But there is no safe way to update `.auth.json` in a
true recovery scenario: the existing `PUT /api/auth/password` route requires proving the *old*
`authProof` first — which a user who forgot their password specifically doesn't have — and building
a new, *unauthenticated* "reset my login credential" endpoint would be an account-takeover vector
(anyone who knows the target email could lock the real owner out of logging in, even without being
able to decrypt anything, since the credential and the encryption key are cryptographically
independent by design). This wasn't identified as a risk in the original plan.

**What's shipped instead**: recovery is available to `login-password` accounts too — it correctly
restores vault access for the current and future *sessions*, since a valid session cookie survives
the recovery. `UnlockGate` shows an explicit warning after the fact: if the session ever needs to be
re-established (sign-out, expiry, a different browser), the account will be unable to log in again
with the new password until the login credential is separately updated from Settings — vault access
itself is never at risk, only the ability to re-authenticate later. This is flagged here rather than
resolved with a hasty endpoint; a real fix needs a deliberate decision (e.g. an admin-assisted reset
path, or accepting that `login-password` accounts need their recovery key to *also* double as a
one-time login token through some new mechanism) that's out of scope for this pass.

**Resolved in [Phase 3.5](phase-3.5-login-password-recovery.md)** — recovery now proves possession
of the Vault Key via an identity-key challenge, then resets `authProof` and `wraps.password`
together. The shipped-instead behaviour and `RecoveryDoneNotice` warning described above no longer
apply.
