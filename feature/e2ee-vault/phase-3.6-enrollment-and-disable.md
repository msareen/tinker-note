# Phase 3.6 — Encrypt existing notes (enrollment) and Disable encryption

**Status: ✅ Complete, live-verified** — see [Status](#status) at the end.

Closes two items [Phase 1](phase-1-key-hierarchy-and-unlock.md) and [Phase 3](phase-3-devices-recovery-rotation.md)
explicitly deferred: the enrollment wizard for an *existing plaintext* account (`design.md` §7), and
"Disable encryption" (reverse enrollment, §7 "The escape hatch").

## What was wrong

- A Google account that created a vault got `enrollment.state: 'running'` and **nothing ever moved it to
  `'done'`**: new and re-saved notes were encrypted, every older note stayed plaintext on disk forever, and
  nothing told the user.
- The server never rejected a plaintext write, despite `design.md` calling that "the important guarantee".
- There was no way back out of encryption.

## Design

### One engine, two directions

`lib/crypto/vaultConversion.ts#runConversion(direction, io, options)` converts every note, recycled note and
attachment to the target form. It is **stateless**: each item is checked on its own (already in the target
form ⇒ skip), so there is no cursor to lose. Close the tab halfway, run it again, it finishes. A half-converted
vault is always usable because every reader already branches on `isEnvelope()` per file.

Safety properties, each covered by a test:

- **Verify before overwrite.** The converted note/attachment is decrypted again in memory and compared with its
  source *before* it replaces the original. A mismatch fails that one item and the file is untouched.
- **One failure doesn't strand the rest.** Failures are collected per item; the pass continues.
- **Modification time is preserved** (`PUT /api/files` already accepts `mtime`), so "sort by modified" isn't
  reshuffled and CLI `sync` sees `touch`/`identical`, not a vault-wide conflict.
- **Byte-exact round trip.** `bytesToUtf8` now uses `ignoreBOM: true`; the default silently strips a leading BOM.
- Attachments convert one at a time (an attachment of ≤100 MB is held in memory ~3×: source, ciphertext, check copy).

All I/O goes through an injected `ConversionIO` (`vaultConversionIO.ts` is the real `fetch` one) so the logic is
tested with the real keyring against an in-memory fake.

### Orchestration (`lib/crypto/vaultLifecycle.ts`)

1. **Pre-flight** (`assessPreflight`): blocks on a locked vault, being offline, open tabs with unsaved edits, notes
   cached with unpushed edits, and queued offline mutations. All blocking; all listed at once.
2. **Pause background sync** (`lib/syncPause.ts`, checked at the top of `useSyncLoop`'s `runSync`).
3. **Convert**, then ask the **server** what is left (`GET /api/vault/scan`, header-only) and convert again — up to
   3 passes — which also catches a note another device saved in the old form mid-run.
4. **Only if nothing failed and the server's scan is clean,** make the one state change: `enrollment.state → 'done'`
   (enroll) or `DELETE /api/vault` (disable). A run that didn't finish never does this.
5. Clear the IndexedDB note/doc caches (wrong form either way) and resume sync.

Enrollment tolerates leftover **plaintext attachments** (reported, not blocking). Disable does **not** tolerate
leftover **encrypted** attachments — deleting the vault would orphan them.

### Server guardrails (header-only — no zero-knowledge spent)

| Guard | Where | Effect |
|---|---|---|
| Can't claim "done" over plaintext | `PUT /api/vault`, `running → done` | `409 enrollment-incomplete` + counts if any plaintext note or recycled note remains |
| Can't delete a vault that still guards ciphertext | `DELETE /api/vault?rev=` | `409 vault-not-empty` + counts if any envelope or encrypted attachment remains; also requires `running` + `direction: 'decrypting'` (`409 not-disabling`) |
| No Disable for password accounts | `DELETE /api/vault` | `400` for `kekSource: 'login-password'` — its login derives from the vault's KDF salt (`/api/auth/salt`), so removing the vault would make the account impossible to sign in to |
| No plaintext in an encrypted vault | `POST`/`PUT /api/files` | `409 vault-encrypted` for a non-envelope `.md` body when state is `done` |
| No orphaned ciphertext | `POST`/`PUT /api/files` | `409 no-vault` for an **envelope** when the account has no vault |

The last row is a multi-device hazard found while designing Disable: a second device that still has the key in
memory would, after Disable on the first, autosave an envelope into a vault that no longer exists — a note nobody
can ever decrypt. The server now refuses it; the unsaved text stays in that tab's editor.

`PUT /api/vault` also had a latent bug fixed in the client (`putVault`): it treated every `409` as a CAS conflict
and read `body.current`, which the new `enrollment-incomplete` `409` doesn't have — the retry loop would have
retried against `undefined`.

### `enrollment.direction`

`'encrypting'` | `'decrypting'` (optional; absent = encrypting). A `running` vault is ambiguous without it: a
resumed session would otherwise offer to *re-encrypt* notes that were half-decrypted. With it, the UI offers
"finish disabling" or "keep encryption" (`abortDisableEncryption` flips it back).

### New/changed endpoints

| Endpoint | Purpose |
|---|---|
| `GET /api/vault/scan` | header-only counts: plaintext/envelope notes, recycle, attachments |
| `DELETE /api/vault?rev=` | final step of Disable (guarded as above) |
| `PUT /api/media` | replace an attachment's bytes **and** `encryption` metadata in place (multipart: `id`, `file`, optional `enc*`); omitting `enc*` stores plaintext and clears the field |
| `GET /api/recycle?id=`, `PUT /api/recycle` | read / replace one recycled note |
| `GET /api/media` | `Cache-Control: private, no-cache` + weak `ETag` (was `immutable`), `304` on match |

The `ETag` change is load-bearing: attachment bytes now change in place, and a browser holding `immutable` bytes
for the URL would keep serving the old form — a plaintext copy after enabling, or undecryptable ciphertext after
disabling.

### UI (`components/settings/EncryptionSection.tsx`, inside Vault Security)

- **Encrypt existing notes** — shown while the vault is `running`. Intro lists exactly what will be encrypted,
  pre-flight blockers, the API keys that will lose access (by label), an optional "delete the recycle bin instead",
  the backup requirement, and the honest limits (below). Progress bar, Stop (finishes the current item, safe),
  and a result screen with per-item failures and "Run again". An empty vault skips the backup requirement.
- **Disable encryption** — shown when `done`; hidden (with the reason) for password accounts. Requires the Vault
  Password (`keyring.verifyVaultPassword`, which doesn't touch the session) and the backup tick. An interrupted
  disable resurfaces as "unfinished" with *Finish disabling* / *Keep encryption*.
- Settings shows **"Action needed →"** on Vault Security whenever a vault is `running`, so a half-encrypted vault
  isn't discovered by accident.
- After a completed Disable, `vaultStore#finishDisable` locks the keyring, forgets this browser's device identity,
  and marks the account as having declined a vault (so the gate doesn't immediately offer a new one).

### Decrypted backup (`lib/crypto/exportZip.ts`)

A stored (uncompressed) zip built in the browser — notes and recycled notes, decrypted, original paths kept, deleted
notes under `_recycle-bin/`. Dependency-free; throws past 65,535 files / 4 GiB rather than write a corrupt archive.
**Attachments are deliberately not included** (they can be gigabytes; a browser can't safely zip them in memory) —
the wizard says so.

### What the wizard tells the user it can't do

- Overwriting a file does not erase the old plaintext from the disk: on flash/SD, wear-levelled or copy-on-write
  storage the pre-encryption bytes can remain recoverable. Only full-disk encryption, or a fresh vault with the old
  folder deleted, is a complete remedy.
- Published posts and share links stay public and unencrypted by design.
- API keys created before encryption can't read an encrypted vault; create new ones and update the CLI.
- Disabling leaves notes readable by anyone with access to the server's files, including its backups.
- A note with no frontmatter gets the standard `date`/`source` header when decrypted back (the server injects it
  into any plaintext `.md` write — the same thing that happens to a note saved in a plaintext vault).

## Status

### Files

| Area | Files |
|---|---|
| Engine | `lib/crypto/vaultConversion.ts`, `vaultConversionIO.ts`, `vaultLifecycle.ts`, `exportZip.ts`; `lib/syncPause.ts`; `keyring.ts#verifyVaultPassword`; `primitives.ts#bytesToUtf8` |
| Server | `lib/vaultScan.ts`, `lib/vaultStore.ts` (`deleteVault`, `enrollment.direction` validation), `lib/media.ts#replaceMediaContent`, `lib/recycle.ts` (`readRecycleContent`/`writeRecycleContent`); routes `app/api/vault/route.ts` (`PUT` guard, `DELETE`), `app/api/vault/scan/route.ts`, `app/api/files/route.ts`, `app/api/media/route.ts`, `app/api/recycle/route.ts` |
| Client | `lib/crypto/vaultFile.ts` (`fetchVaultScan`, `deleteVaultFile`, `VaultIncompleteError`, `putVault` 409 fix), `lib/noteCache.ts#clearAllNotes`, `hooks/useSyncLoop.ts`, `store/vaultStore.ts#finishDisable`, `components/settings/EncryptionSection.tsx`, `VaultSecurityModal.tsx`, `SettingsPaneContent.tsx` |
| Types | `types/api.ts` (`enrollment.direction`, `VaultScan`, `VaultIncompleteResponse`, `VaultEncryptedResponse`, recycle content types) |
| Tests | `lib/crypto/vaultConversion.test.ts`, `vaultLifecycle.test.ts`, `exportZip.test.ts`, `lib/vaultScan.test.ts`, `primitives.test.ts` (BOM) |

### Verified

1. `bunx tsc --noEmit` clean; `bun test` — 294 pass, 0 fail; `bun run build` succeeds (the only warning is the
   pre-existing `libheif` one, identical on the untouched baseline; `public/manifest.json` touch reverted).
2. **Live end-to-end run** against a throwaway server (`AUTH_DISABLED=true`, `ORGANIZER_DIR` in a scratch dir, port
   3098), real HTTP routes and real crypto, inspecting on-disk bytes. Seeded a plaintext vault (nested note, a note in
   the recycle bin, a 70 KB PNG spanning two encryption chunks, a note with an old mtime):
   - enrollment interrupted after one note → vault still `running`, mixed state, usable; resumed → `done`;
   - **every** note and recycled note starts `---\ntnk: ` on disk; a grep for the secret phrase finds nothing in any
     note; the attachment's bytes differ from the original and its entry carries encryption metadata;
   - mtime preserved; a converted note decrypts back to its exact original text;
   - `PUT`/`POST` plaintext into a `done` vault → `409 vault-encrypted`; an envelope is accepted;
   - marking `done` while plaintext remains → `409 enrollment-incomplete`;
   - media `GET` sends an `ETag`, `no-cache`, not `immutable`; a matching `If-None-Match` → `304`;
   - disable interrupted after one note → vault `running`+`decrypting`; a direct `DELETE /api/vault` is **refused**
     (`vault-not-empty`) and the vault file survives; resumed → `.vault.json` deleted;
   - **every original note is byte-identical** to before, mtime survived the round trip, the attachment is
     byte-identical and no longer marked encrypted;
   - an envelope written after disable → `409 no-vault`; plaintext writes work again;
   - `DELETE /api/vault` for a `login-password` account → `400`.
3. The backup zip was built from known entries and verified by an **independent** tool (Windows `tar.exe`): lists all
   entries, extracts with valid CRCs, unicode/nesting/empty files preserved.

### Not verified

- **The UI was typechecked and built but not clicked through in a browser.** The components drive the same
  `vaultLifecycle` functions exercised live above; the React state handling, layout and copy are unexercised.
- The in-browser parts of the lifecycle that need IndexedDB (cache clearing, `gatherPreflight`'s dirty-note and
  queue counts) can't run under Bun; `clearAllNotes`/`clearAllDocs` fail safe there and were logged as such. Their
  pure logic (`assessPreflight`, `remainingToConvert`) is unit-tested.
- A second browser tab/device mid-conversion was reasoned about (the 3-pass rescan, the `no-vault` guard) and the
  server side tested, but not exercised with two real clients.
- Very large vaults (thousands of notes) and ~100 MB attachments weren't load-tested.

### Known limitations

- Attachments aren't in the backup zip.
- Disable is unavailable for email/password accounts (see above) — they'd need a different design.
- Existing API keys aren't re-minted automatically; the wizard names them.
- HEIC transcoding and AI image transcription for encrypted attachments remain unbuilt (Phase 2 gaps).
