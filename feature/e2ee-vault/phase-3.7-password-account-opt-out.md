# Phase 3.7 — Opt in and out of encryption on an email/password account

**Status: 📝 Planned — not started.** See [Status](#status) at the end.

Builds on [Phase 1.5](phase-1.5-password-accounts.md) (email/password accounts),
[Phase 3.5](phase-3.5-login-password-recovery.md) (recovery key resets the login) and
[Phase 3.6](phase-3.6-enrollment-and-disable.md) (the whole-vault conversion engine, enrollment and Disable).

## Goal

Encryption should be a switch on **every** account, not just Google ones. For an email/password account:

- **One password stays one password.** The account password is the Vault Password, both while encryption is on
  and after turning it back on. We never ask the user to pick a second password.
- **Opt out:** turn encryption off, and every note, recycled note and attachment is decrypted back to plaintext.
- **Opt in:** turn it back on (or on for the first time), and the vault is encrypted again with the same password.
- **Optional at sign-up:** registration lets the user choose to start with encryption on or off.
- **Visible progress.** Conversion happens in the browser and can take a while, so the user can always see how far
  it has got, including after closing the Settings dialog.
- **Nothing else breaks or loses data.** That covers other open tabs, offline devices, the CLI, a long-running
  `tinkernote mcp`, and an older published CLI. [Side effects](#side-effects) records what the review found and how
  each case is handled.

## Why it isn't possible today

Phase 3.6's engine already converts in both directions with a progress bar. Disable is blocked for password
accounts for one reason: **signing in depends on the vault file.**

```
POST /api/auth/salt  ──reads──▶  .vault.json  kdf.salt, m, t, p
                                        │
password ──Argon2id(salt)──▶ MK ──HKDF "tnk.v1.auth"──▶ authProof   (sent to the server to sign in)
                                └─HKDF "tnk.v1.kek" ──▶ KEK          (stays on the device, unwraps VK)
```

`app/api/auth/salt/route.ts#lookupRealSalt` takes the salt from `.vault.json`. Deleting the vault deletes the salt,
so `deriveLoginCredential` can never reproduce `authProof` again, and the account can't sign in. That's why
`DELETE /api/vault` returns `400` for `kekSource: 'login-password'` and `EncryptionSection.tsx` hides Disable.

Registration is the same story in reverse: `POST /api/auth/register` requires a `login-password` vault, because
without one there would be nowhere to keep the salt.

The review also showed a second problem. **Turning encryption off and back on is new: the vault is replaced, not
just rotated.** Until now, a vault was created once and then rotated in place. Nothing in the system can tell
"the old vault" from "the new vault": both start at `rev: 1, gen: 1`, the server's write guard only asks
"is there a vault?", and every client (open browser tabs, offline devices, a running `tinkernote mcp`) caches the
vault it saw first. Most of the side effects below come from this, and §1 is the fix for it.

## Design

### 1. Vault epochs — telling one vault from the next (prerequisite)

Every vault is given a place in an ever-increasing sequence. The server remembers where the last vault ended, even
after deleting it.

- **Tombstone.** `DELETE /api/vault` writes `<userDir>/.vault-tombstone.json` = `{ lastRev, lastGen, deletedAt }`
  before removing `.vault.json`. It's a per-user file next to the vault, so it covers Google accounts as well.
- **A new vault continues the sequence.** Creating a vault when a tombstone exists requires
  `rev > lastRev` and `gen > lastGen`. The server sets these itself and ignores what the client sent. It also
  records `genBase` (the first `gen` of this vault), and `rev`/`gen` only increase from there. An old tab's
  `expectedRev` can then never match the new vault, and an old envelope's header `gen` is always below the new
  `genBase`.
- **Stale-envelope guard.** `rejectedVaultWrite` (`app/api/files/route.ts`) adds one rule: an envelope whose header
  `gen` is below `vault.genBase` gets `409 stale-vault`. It reads the header only, so no zero-knowledge is spent.
  Rotation inside one vault keeps working, because rotated notes have `gen ≥ genBase`. The same check goes on
  `POST /api/media/upload`, `PUT /api/media` and `PUT /api/recycle`. Media upload currently has **no vault guard
  at all**, so it also gets the existing `no-vault` / `vault-encrypted` checks.
- **Creating is explicit.** `PUT /api/vault` with no existing file is a *create*. It requires `create: true` in the
  body, so an update can never quietly turn into one. Today `updateVaultWithRetry` (`lib/crypto/vaultFile.ts`)
  sends `current ?? vault` with `expectedRev: 0` when the vault is gone, which lets a stale tab write the deleted
  vault back. The client never builds the new body from its own cached vault when the server says there is none:
  it stops and calls `checkVault()` instead.

This closes the critical and high data-loss cases (S1–S4, C1–C3 below). It's worth shipping **first, on its own**,
because the stale-tab revival bug (S3) already exists today for Google accounts that use Phase 3.6's Disable.

### 2. Store the login KDF parameters with the login record

Add the KDF parameters to `AuthRecord` in `.auth.json`:

```ts
interface AuthRecord {
  // ...existing fields
  /** Argon2id salt and cost the client derives MK from. Mirrors .vault.json's kdf while a login-password vault exists. */
  kdf?: { alg: 'argon2id'; salt: string; m: number; t: number; p: number }
}
```

**Invariant:** for an account with a `login-password` vault, `auth.kdf` equals `vault.kdf`. Both are derived from
the same `MK`, so they must move together.

- `POST /api/auth/salt` reads `auth.kdf` first, then falls back to `vault.kdf` (accounts created before this phase,
  **only** when `vault.kekSource === 'login-password'`), then the decoy.
- **`m/t/p` are pinned to `DEFAULT_ARGON2_PARAMS`** for every write: registration, password change and recovery.
  Today those routes only check `alg` and `salt`. With `auth.kdf` handed out as-is, custom parameters would make a
  real account look different from the decoy, which would let anyone check whether an account exists. A huge `m`
  would also be a way to tie up a device's memory.
- **Lazy migration, server-side, `login-password` only.** A record with no `kdf` gets one copied from
  `.vault.json`:
  - during the write `verifyAndTrack` already makes on a successful sign-in, so it costs no extra write, and
  - inside `DELETE /api/vault`, before the vault is removed. The handler then re-reads the record and refuses with
    `409 auth-kdf-missing` if the copy isn't there.

  A `separate-password` vault on a password account is never copied. Its salt isn't the login salt, so copying it
  would break sign-in.
- **`.auth.json` gets a lock (prerequisite, exists today).** `verifyAndTrack` rewrites the whole file on every login
  attempt, and `setAuthRecord` rewrites the whole file unlocked. Two writes at the same moment, even for different
  users, can drop one. Today that can undo a password change; with `kdf` it could also undo a salt change and lock
  someone out. Fix: one in-process async mutex around every `.auth.json` read-modify-write. `setAuthRecord` and
  `replaceAuthProof` **merge** into the existing record instead of replacing it (today they reset `createdAt` and
  would drop `kdf`). `replaceAuthProof(email, proof, kdf)` writes both in one write.
- **Every place that changes the salt writes both copies.** `lib/passwordReset.ts#applyLoginPasswordChange`
  (password change and Phase 3.5 recovery) writes the vault, then `authProof` + `kdf` together. Its rollback
  already restores the vault's old `kdf`. Between the two writes, the salt route serves the old `auth.kdf` for a
  moment, so a sign-in in that window could get through login and then fail to unlock. That's acceptable: it's
  milliseconds long, and a retry fixes it.
- **A `login-password` vault's `kdf` and `kekSource` can't be changed by a generic `PUT /api/vault`** (`400`).
  Today the server accepts any change. Only `applyLoginPasswordChange` may change them. Rotation already keeps the
  salt.

### 3. Opt out — Disable for password accounts

With sign-in no longer needing the vault, Disable works the same way it does for Google accounts:

- Remove the `login-password` `400` from `DELETE /api/vault` and the early return in
  `EncryptionSection.tsx#DisableEncryption`. Instead, the handler copies `kdf` (§2) and writes the tombstone (§1)
  before deleting.
- **Decrypting back adds no frontmatter.** `PUT /api/files` gains `preserveContent: true`, which skips the
  `date`/`source` injection, and the conversion engine sends it. Today a note that never had frontmatter gets it on
  the way back to plaintext. CLI `sync` then sees changed bytes and reports a conflict for every such note (X6).
- The flow is otherwise unchanged: preflight → pause sync → `runDisableEncryption` (up to 3 passes,
  verify-before-overwrite) → `DELETE /api/vault` → clear the IndexedDB caches → `vaultStore#finishDisable` (lock,
  forget the device identity, set `vaultSkipped`).
- The wizard calls the password **"your password"** rather than "Vault Password" for this account. So does the
  CLI-auth page (`CliAuthClient.tsx`).

### 4. Opt in — enable encryption again with the same password

The vault must be created from the **login salt**, or `KEK` and `authProof` would come from different `MK`s and the
one-prompt login (`unlockWithDerivedKek`) would fail.

- `keyring.createVault(password, 'login-password', { kdf, enrollment: 'running' })` reuses the salt from
  `POST /api/auth/salt`. It starts in `{ state: 'running', direction: 'encrypting' }`. **`'done'` is refused for a
  create unless the server's scan finds no plaintext.** Today a `login-password` `createVault` sets `done`, and
  the create path skips the incomplete check, so a vault full of plaintext would be marked encrypted and every
  plaintext save would fail.
- **The password has to be proven.** A create of a `login-password` vault requires an `authProof`, which the server
  checks against `.auth.json` (`verifyAndTrack`, so it counts toward lockout), and `vault.kdf === auth.kdf`. If the
  user mistypes, we'd otherwise create a vault wrapped under the wrong `KEK`. The next login would sign in, fail to
  unlock, and the notes would be unreadable.
- **A password account can't create a `separate-password` vault** (`400` when the email has an `.auth.json`
  record). Otherwise the stale-form path (B1) could quietly give the account a second password.
- A new recovery key is generated and shown once, exactly as at registration.
- **Existing API keys are re-linked automatically.** `/api/keys` now stores each key's X25519 *public* key in its
  `ApiKeyRecord` (`xPub`), and every token carries an X25519 key, including ones minted when the account had no
  vault (today they don't). At the end of enrollment, the wizard wraps the new Vault Key to every live key's `xPub`
  (`lib/apiKeyVaultLink.ts`), so the CLI and MCP keep working without `tinkernote auth`. Keys minted before this
  phase have no `xPub`. The wizard lists those by label and says "run `tinkernote auth` again".
- **Where it starts:** Settings → Vault → "Enable encryption" opens the create form **in a modal**. Today, clearing
  `vaultSkipped` makes `UnlockGate` replace the whole app, which drops unsaved tabs and the sync loop. For a
  password account the form has one field, the account password: no "choose a Vault Password" and no confirm
  field, since the server-side `authProof` check replaces the confirm field. The enrollment wizard follows directly.

### 5. Optional at registration

- `app/register/` gets an **"Encrypt my notes"** checkbox, ticked by default, with one line explaining that a
  forgotten password can't be recovered by the user when it's off (§7).
- `POST /api/auth/register` accepts either today's body (with `vault`), or `{ email, name?, folderName, authProof,
  kdf }` with no `vault`. In the second form it writes `.auth.json` with `kdf`, and sets `vaultSkipped` so
  `UnlockGate` doesn't immediately offer to create a vault. Today `vaultSkipped` is never set at registration (B1).
- Login needs no change: `LoginClient.tsx` already signs in and skips the unlock when `fetchVault()` returns `null`.

### 6. Password change without a vault

`PUT /api/auth/password` currently needs a vault (`applyLoginPasswordChange` returns `404 No vault to update`).
Add a no-vault branch: `{ authProofOld, authProofNew, kdf }` with no `passwordWrap`/`expectedRev`. It verifies
`authProofOld` and writes `authProof` + `kdf` together, with `m/t/p` pinned. Settings shows a plain "Change password"
item for a password account without a vault (`VaultSecurityModal` is gated on `vault !== null`).

### 7. Forgotten password — the real trade-off

Phase 3.5's self-service reset proves possession of the Vault Key using the recovery key. **With encryption off
there is no Vault Key and no recovery key**, so that path can't work, and there's no email service to fall back on.

- The Disable wizard and the registration checkbox say it plainly: *"Without encryption there's no recovery key. If
  you forget your password, the server admin has to reset it."*
- **Admin reset:** `bun run reset-password <email>` removes the account's `.auth.json` record so the user can
  register the same email onto the existing folder. It refuses when a vault exists, because a reset would orphan
  the encrypted notes. Because the server keeps `.auth.json` behind an in-process lock (§2), the script must not
  write while the server runs. It checks for a running instance (pm2 / the port) and refuses, or it goes through
  an authenticated admin route.
- "Forgot password?" keeps its wording and behaviour. A no-vault account already gets the same decoy challenge as
  an unknown email, so nothing leaks. Its failure message gains: *"If your notes aren't encrypted, ask the server
  admin to reset your password."*

### 8. Clients cope with the vault changing underneath them

§1 makes the server refuse stale writes. Every client also has to react to those refusals instead of retrying
forever or silently dropping work.

**Browser** (`hooks/useSyncLoop.ts`, `hooks/useEditor.ts`, `lib/mutationQueue.ts`, `store/vaultStore.ts`):

- A `409` with `no-vault`, `vault-encrypted` or `stale-vault` means *the vault changed*. The client runs
  `checkVault()`, which re-locks if the vault's `genBase` or identity differs from the one in memory. It shows a
  toast ("Encryption was turned on/off on another device"), and keeps the item dirty. It does **not** drop it.
  Today, a queued `createFile` that gets a `409` is treated as resolved and removed from the queue, and a dirty
  note that gets one is retried every 30 seconds forever.
- After re-unlock (or when there's no vault), dirty notes are re-pushed in the right form. Plaintext is in the
  editor, and `noteCache` decrypts on read with whatever key is current.
- **Dirty notes encrypted under a key that no longer exists** (offline device, vault deleted or replaced, tab
  reloaded so the key is gone): they can't be recovered by anyone. The best possible fix is prevention. Disable and
  Enable preflight already refuse while *this* device has dirty notes. The wizard also warns that *other* devices
  should sync first, and lists devices by last-seen. A device that comes back holding such notes keeps them in
  IndexedDB and shows a "N unsynced notes can't be decrypted" notice, rather than deleting them silently.
- **Detecting the change without polling `/api/vault`:** `GET /api/manifest` (already fetched every 30 seconds)
  gains `vaultEpoch: genBase | null`. When it differs from the store's value, the client runs `checkVault()`.
  That's one number, and there's no new endpoint.

**CLI and MCP** (`connected-lib/src/vault.ts`):

- `VaultSession` drops its cached vault on `409 no-vault | vault-encrypted | stale-vault` and on `GET /api/manifest`'s
  `vaultEpoch` changing, then retries the operation **once**. This matters most for `tinkernote mcp`, which today
  keeps one vault for the life of the agent session. After turning encryption off and on, it would keep encrypting
  under the old key, and the server would accept those notes. With §1 the server refuses them, and with this change
  the session recovers.
- With a cached `null` vault, a read that returns an envelope triggers a re-fetch rather than handing ciphertext to
  the agent as if it were the note. Today that's what happens, and an agent that edits and writes it back corrupts
  the note.
- While a vault is `running` + `decrypting`, writes go out as plaintext, so a CLI write doesn't re-encrypt a note
  the Disable run already converted.
- `sync`: no codec when there's no vault, so the size pre-filter works again. A vault with no wrap for this key
  fails up front, before planning, with one message. Today every note turns into a conflict.
- Error messages point at the real fix: *"Encryption was turned on after this key was created — run `tinkernote
  auth` again"* replaces "This API key predates vault-decryption support" when the token simply has no `x`.
- `whoami` (CLI and the MCP tool) reports the vault state (`none` / `encrypting` / `encrypted` / `decrypting`) and
  whether this key has a wrap.

### 9. Progress that survives closing the dialog

The engine already reports `{ phase, done, total, pass }` and `ProgressView` draws it. The run state lives in
`EncryptionSection`'s component state, though. Closing Vault Security loses the Stop button while the run carries
on unseen. A reload ends the run (resumable, but nothing says so), and `ResumeDisable` has no abort at all.

- Move the run into `store/conversionStore.ts`: `{ direction, progress, result, start(), abort() }`. It holds the
  `AbortController` and the run promise, and refuses a second `start()` while one is active.
- **Global indicator** mounted *outside* `UnlockGate`: a compact pill, *"Encrypting… 312 / 1,048"*, in the sidebar
  footer on desktop and a slim bar under the header on mobile. Tapping it reopens Vault Security. It shows a done
  or failed state at the end.
- **Auto-lock and manual lock are refused during a run** (`keyring.lock` checks the store). Locking would unmount
  the app and make `encryptNote` throw mid-run.
- `beforeunload` prompts while a run is active. The existing handler only checks dirty tabs.
- After a reload, the existing `running` + `direction` state resurfaces as *"Unfinished: resume"* on the indicator,
  not only inside Settings.

### 10. Activity log

`AuditAction` gains `vault-create`, `vault-delete` and `password-change`, so Settings → Recent changes shows when
encryption was turned on or off and from which credential.

### What stays the same

- The conversion engine, its safety properties, the backup-zip requirement and Phase 3.6's honest-limits text.
- Published and shared copies, which are plaintext by design either way.
- Google accounts, apart from the §1 epoch/tombstone fix, which they need too.

## Side effects

Findings from a three-way review (browser, server, CLI/MCP) of the code as of `acd22af`. **Today** marks bugs that
already exist without this phase.

### Critical / high — data loss or lock-out

| # | Scenario | What happens without the fix | Fix |
|---|---|---|---|
| S1 | Turn off → turn on while another tab or offline device holds the **old** Vault Key | It pushes old-key envelopes. The server accepts them (vault exists, envelope-shaped, same `gen: 1`) and a good note is replaced with one nobody can decrypt | §1 epochs + `stale-vault` guard; §8 |
| S2 | `tinkernote mcp` running across off → on | Same as S1, from the MCP's cached vault | §1; §8 cache invalidation |
| S3 | **Today.** After Disable, a stale tab trusts this device, revokes a device or changes the password | `updateVaultWithRetry` writes the deleted vault back from the tab's cache, marked `done` | §1 explicit create; never use the cached vault as a template |
| S4 | Re-enable on A, then B "trusts this device" with its stale wrap | The **old** key gets wrapped into the new vault's device list | §1 (`rev`/`gen` jump makes B's write fail) + re-check before trusting |
| B1 | Password account with no vault, without `vaultSkipped` | The gate shows the Google-style form and creates a `separate-password` vault with a new password. The next login signs in but fails to unlock | §4 server refusal + single-field form; §5 sets `vaultSkipped` |
| B2 | Device B offline with plaintext edits; A turns encryption on | `409 vault-encrypted`. The note is retried forever with no message; a queued create is **dropped** (today) | §8 |
| B3 | Device B offline with old-key envelopes; A turns encryption off | `409 no-vault` forever; after a reload the edits can't be decrypted | §8 prevention + notice |
| A1 | **Today.** Concurrent `.auth.json` writes | A lost update; with `kdf`, a lost salt = locked out | §2 mutex + merge |
| A2 | `replaceAuthProof` / `setAuthRecord` without `kdf` | The record is replaced and `kdf` dropped → decoy salt → can't sign in | §2 merge |
| A3 | Lazy copy from a `separate-password` vault | The wrong salt in `auth.kdf` → can't sign in | §2 `login-password` only |
| A4 | `createVault('login-password')` → `done` on a plaintext vault | Every plaintext save fails `409` | §4 `running` required |

### Medium

| # | Scenario | Without the fix | Fix |
|---|---|---|---|
| M1 | Client-chosen `m/t/p` on registration, password change or recovery | Account-existence oracle via the salt response; a memory DoS on login | §2 pinned params |
| M2 | Generic `PUT /api/vault` changes `kdf`/`kekSource` | Login and unlock disagree | §2 refuse |
| M3 | "Enable encryption" clears `vaultSkipped` | The whole app is swapped for the gate; unsaved tabs unmount | §4 modal |
| M4 | **Today.** Media upload has no vault guard | A stale tab stores encrypted attachments with no vault, or under the old key | §1 |
| M5 | Notes without frontmatter after Disable | Frontmatter injected → CLI `sync` conflict for each such note | §3 `preserveContent` |
| M6 | CLI `sync` with a key that has no wrap for the new vault | Decrypt errors swallowed → every note reported as a conflict | §8 fail up front |
| M7 | Key minted while no vault existed | No `x` in the token; misleading "predates vault support" error | §4 always `x`; §8 message |
| M8 | Re-linking keys after re-enable | Impossible: the server never kept the X25519 public key | §4 `xPub` on the key record |
| M9 | Published CLI 0.5.0 against a re-enabled vault | `sync` sees mass conflicts; `--prefer server` writes **ciphertext over local plaintext** | `/api/version` gains `minCli` (`cli-v0.6.0`); the Enable wizard warns. Document in release notes; nothing more can be done for an old client |
| M10 | No-vault password account | No way to change the password | §6 |

### Low

- CLI write during `decrypting` re-encrypts a note → `DELETE` returns `409 vault-not-empty` and Disable needs
  another pass (§8 handles it).
- Other devices keep a dead device identity in IndexedDB; after re-enable they show the locked gate. That's the
  correct outcome.
- `mediaBlobCache` blob URLs survive lock; they're stale but harmless, and clearing them in `finishDisable` is cheap.
- **Today.** Recovery decoys always say `rev: 1, gen: 1`, while a real vault with history has higher numbers. §1
  makes this more visible. Decoys should draw plausible `rev`/`gen` from the HMAC.
- The admin reset script racing the server's in-memory lock (§7).

### Checked, no change needed

`authorize()` / `jwt` / `approvedSessionForEmail` / `apiKeyAuth` never read `.vault.json`. `GET /api/search` works
again once the vault is deleted. The manifest and file-tree caches need no invalidation for `.vault.json`. The
recovery challenge for a no-vault password account is identical to an unknown email's. Publish/share/redeclassify
work on plaintext. `whoami`, `logout`, `install` don't depend on the vault. The AI dock, photo, voice, import and
draft paths branch on `isUnlocked()` correctly. Rotation keeps the salt.

## Changes by file

| Area | Change |
|---|---|
| `lib/vaultStore.ts`, `app/api/vault/route.ts` | tombstone, `genBase`, `rev`/`gen` continuation; explicit `create`; `login-password` create needs `authProof`, matching `kdf`, `running`; refuse `kdf`/`kekSource` change; refuse `separate-password` create for password accounts; `DELETE` copies `kdf` + writes tombstone |
| `app/api/files/route.ts`, `app/api/media/{upload/,}route.ts`, `app/api/recycle/route.ts` | `stale-vault` guard; vault guard on media upload; `preserveContent` on `PUT /api/files` |
| `app/api/manifest/route.ts`, `lib/manifest.ts` | `vaultEpoch` |
| `lib/authStore.ts` | `AuthRecord.kdf`; mutex; merge-not-replace; `replaceAuthProof(email, proof, kdf)`; lazy copy in `verifyAndTrack` |
| `app/api/auth/salt/route.ts` | `auth.kdf` → `vault.kdf` (`login-password` only) → decoy |
| `lib/passwordReset.ts`, `app/api/auth/{password,recover,register}/route.ts` | pinned `m/t/p`; write `kdf` with `authProof`; no-vault password change; no-vault registration |
| `lib/recoverChallenge.ts` | plausible decoy `rev`/`gen` |
| `app/api/keys/route.ts`, `lib/apiKeyStore.ts`, `lib/apiKeyToken.ts`, `cli/login.ts`, `components/cliAuth/CliAuthClient.tsx` | `xPub` on key records; always mint `x`; wording |
| `lib/crypto/keyring.ts` | `createVault(..., { kdf, enrollment })`; `lock()` refused during a run |
| `lib/crypto/vaultFile.ts` | no create-from-template on `current === null` |
| `lib/crypto/vaultLifecycle.ts`, `vaultConversionIO.ts`, `lib/apiKeyVaultLink.ts` | `preserveContent`; re-wrap all keys after enrollment; preflight warns about other devices |
| `store/vaultStore.ts`, `components/vault/UnlockGate.tsx` | password-account create form (one field); modal entry from Settings; epoch re-check |
| `hooks/useSyncLoop.ts`, `hooks/useEditor.ts`, `lib/mutationQueue.ts` | treat `no-vault`/`vault-encrypted`/`stale-vault` as "re-check the vault", never drop |
| `store/conversionStore.ts` (new), sidebar footer / mobile header, `components/settings/EncryptionSection.tsx` | global run state + indicator; `beforeunload`; Disable allowed for password accounts; wording |
| `components/settings/SettingsPaneContent.tsx` | "Change password" without a vault; Enable as a modal |
| `connected-lib/src/vault.ts`, `connected-lib/src/api.ts`, `cli/mcp/tools.ts`, `cli/tinker-note-cli.ts` | cache invalidation + one retry; no envelope passthrough on a `null` vault; plaintext while `decrypting`; `sync` without codec when no vault, fail fast without a wrap; messages; `whoami` vault state |
| `lib/audit.ts` | `vault-create`, `vault-delete`, `password-change` |
| `app/api/version/route.ts` | `minCli` |
| `scripts/reset-password.ts` (new) | admin reset for no-vault accounts |
| `types/api.ts` | request/response unions, `vaultEpoch`, `stale-vault`, `xPub` |
| `AGENTS.md`, `cli/README.md`, this folder's `README.md` | describe the new behaviour; remove "Disable is unavailable for email/password accounts" |

### Suggested order

1. **§1 epochs + §2 `.auth.json` lock/merge** — they fix today's bugs (S3, A1, M4) and are prerequisites for
   everything else. Ship and verify them alone.
2. §2 `auth.kdf` + salt route + lazy migration; §6 no-vault password change.
3. §3 Disable for password accounts; §4 Enable; §5 registration.
4. §8 client handling (browser, then `connected-lib`) — **the CLI is released (`cli-v0.6.0`) before the app turns
   on Disable for password accounts**, so a current CLI never meets a replaced vault.
5. §9 progress indicator; §10 audit; §7 admin reset.

## Existing tests that encode the old behaviour

Update these rather than delete them:

- `e2ee-tests/gherkins/03-email-password-accounts.feature` — `:50` (registration ⇒ `done`), `:102` (registration
  requires `kekSource`), `:219-223` (DELETE is `400`), `:227-232` (Disable not offered).
- `e2ee-tests/gherkins/05-enrollment-and-disable.feature` — `:417-421`, `:459-463`.
- `lib/crypto/keyring.test.ts:280` ("starts enrollment as done").
- `lib/authStore.test.ts:132-147` — extend for `kdf` survival.
- `e2ee-tests/api-tests/session.ts:30-36` always registers a `login-password` vault, while `02-vault-crud.sh:8`
  expects `404` with no vault. These look inconsistent already. Switch `session.ts` to the no-vault registration
  and re-run the whole suite.

## Agent test checklist

Run all of it. Report results honestly, including anything not exercised. Never point a test server at the live
vault: use `env ORGANIZER_DIR=<scratch dir> NEXTAUTH_URL=http://localhost:3097 NEXTAUTH_SECRET=<any 32+ chars>
bun run dev --port 3097`. AGENTS.md explains why the `env` prefix matters.

### Gate (every step)

`bunx tsc --noEmit` · `bun test` (full suite) · `cd cli && npm run build` · `bun run build` (revert the
`public/manifest.json` touch).

### Unit (`bun test`)

| File | Cases |
|---|---|
| `lib/authStore.test.ts` | `kdf` survives `verifyAndTrack` and `replaceAuthProof`; 50 parallel `verifyAndTrack` + one `replaceAuthProof` lose nothing; lazy copy only for `login-password` |
| `lib/passwordReset.test.ts` (new) | `auth.kdf === vault.kdf` after success; a failed `.auth.json` write restores both |
| `app/api/auth/salt` test (new) | order `auth.kdf` → `vault.kdf` → decoy; a `separate-password` vault never used; non-default `m/t/p` refused on write |
| `lib/vaultStore.test.ts` / vault route test | tombstone written; a new vault's `rev`/`gen` > tombstone; a create without `create: true` refused; a `login-password` create rejects a missing/wrong `authProof`, mismatched `kdf`, `done`; an update can't change `kdf`/`kekSource`; a password account can't create `separate-password`; `DELETE` copies `kdf` first |
| files/media/recycle route tests | an envelope with `gen < genBase` → `409 stale-vault`; media upload gets `no-vault`/`vault-encrypted`; `preserveContent` skips frontmatter |
| `lib/crypto/vaultFile.test.ts` | `updateVaultWithRetry` with `current === null` never re-creates |
| `lib/mutationQueue` / `useSyncLoop` logic | a `409 vault-encrypted`/`stale-vault` create is **kept**, not dropped |
| `lib/crypto/keyring.test.ts` | `createVault` with a supplied `kdf` → `deriveLoginCredential` → `unlockWithDerivedKek` succeeds; `lock()` refused during a run |
| `lib/recoverChallenge.test.ts` | a no-vault password account's challenge is the same as an unknown email's |
| `connected-lib/vault.test.ts` | cached vault + `no-vault` → invalidate + one retry; cached `null` + envelope read → re-fetch, never return ciphertext; new `genBase` → re-fetch; `decrypting` writes plaintext; token without `x` → new message |
| `connected-lib` `planSync` tests | no codec + no vault → size pre-filter used; vault without a wrap → fails before planning |

### Live — server (curl, `e2ee-tests/api-tests/`)

1. Register with no vault → salt for that email has default `m/t/p` and is stable.
2. Create a vault with a wrong `authProof` → `401`, no file; with `done` → `400`; with the right one → `running`.
3. Encrypt, then `DELETE` → `200`; `.auth.json` has `kdf`; `.vault-tombstone.json` exists.
4. Sign in with the same `authProof` → `200`; `GET /api/search` → `200`.
5. `PUT /api/vault` with `expectedRev: 0` and the old body → refused.
6. Re-create → `rev`/`gen` above the tombstone; `PUT` an envelope with the old `gen` → `409 stale-vault`.
7. Password change with no vault: the old proof fails and the new one works.
8. Recovery challenge for the no-vault account looks like an unknown email's.

### Live — browser (two tabs, plus DevTools offline)

1. Register **with** encryption, seed notes (one without frontmatter), a recycled note and a two-chunk attachment.
   Disable, close Vault Security mid-run (the indicator keeps counting), reload mid-run (`beforeunload` prompts,
   *Resume* appears), finish. Sign out, then sign in with the same password: no gate, notes byte-identical, the
   no-frontmatter note still has none.
2. Tab B open during step 1: B autosaves → a toast, no data lost. B "trust this device" → `.vault.json` **not**
   recreated.
3. Enable from Settings: it opens as a modal and unsaved tabs survive. A wrong password is refused; the right
   password → recovery key → enrollment → every file is an envelope. Sign out/in: one prompt unlocks.
4. Tab B still holding the old key during step 3: its save is refused (`stale-vault`), it re-locks, and after unlock
   the edit is pushed encrypted under the new key. Check the on-disk header `gen`.
5. B offline with a new note and edits while A turns encryption on and finishes → B online: nothing dropped, the
   notice is shown, the notes end up encrypted.
6. Register **without** encryption: no gate, no create form; force-clear `vaultSkipped` → the form asks only for
   the account password.
7. An account created before this phase (no `auth.kdf`): sign in → the copy happens → Disable → sign in again.

### Live — CLI and MCP

1. `bun run cli auth` against the test server, then `bun run cli sync <scratch-local>` (include a no-frontmatter note).
2. Disable in the browser → `bun run cli sync <scratch-local> --dry-run` shows **0 conflicts**; `cat`/`write`/`search`
   work as plaintext.
3. Enable → with the same token (it has `xPub`, so it was re-linked): `cat`, `search`, `sync --dry-run` work, 0 changes.
   With a pre-3.7 token: one clear "run `tinkernote auth` again" error, not mass conflicts.
4. MCP: start `bun run cli mcp` from a stdio client **before** Disable. `write_note` after Disable succeeds after
   one retry, and again after Enable. A fresh `bun run cli cat` decrypts it. `whoami` reports the vault state.
5. `npx @msareen/tinker-note-cli@0.5.0 sync --dry-run` against a re-enabled vault: record the behaviour for the
   release notes (expected: conflicts; nothing written in `--dry-run`).
6. `cd cli && bun run test-live.ts` (needs `npm run build` and a `cli/.tinker-cli.env` for the test server).

## Open questions

1. **Recovery without a vault.** §7 relies on an admin reset. The alternative is a *login-only* recovery key: a
   random secret whose hash lives in `.auth.json`, shown at Disable or at no-encryption registration, that
   authorizes replacing `authProof`. It's self-service, but it's one more secret to explain and store. Admin reset
   is recommended for now, since this is a self-hosted, small-user-count app.
2. **Default for the registration checkbox.** It's proposed as on, since this is the more protective default.
3. **Should §1 ship first as a standalone fix?** It is recommended: S3 and M4 are live bugs for Google accounts that
   use Disable today.

## Status

Not started. Nothing in this file has been implemented or verified yet. The side-effect review was a code read of
`acd22af`. None of its findings were reproduced live.
