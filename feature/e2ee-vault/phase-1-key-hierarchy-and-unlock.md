# Phase 1 — Key hierarchy, unlock gate, note content

**Status: ✅ Core complete and verified. ⬜ Enrollment wizard for *existing* plaintext vaults not built (see below).**

## Scope (from `design.md`, §6)

> - `lib/crypto/*` per the tree above, with unit tests as the first tests in this repo (see §7).
> - `VaultProvider` + `UnlockGate` in `app/editor/page.tsx`, wrapping `<AppShell/>` and rendering
>   before the `activeTabPath` restore. Model the always-mounted, store-driven shape on
>   `components/ui/ConflictDialog.tsx`; borrow the modal chrome from `components/ui/NewFolderDialog.tsx`.
>   Add `store/vaultStore.ts` (`locked | unlocking | unlocked`, never the key itself).
> - Vault creation wizard + show-once recovery key (pattern: `components/settings/ApiKeysModal.tsx`).
> - Enrollment wizard per §7: pre-flight checks, resumable stateless conversion pass, recycle-bin
>   handling, and the `enrollment.state` transition. Plus the two server-side halves of the state
>   machine — `409 vault-encrypted` on a non-envelope write once `state = "done"`, and
>   `features: ["e2ee-v1"]` on `GET /api/version` so the CLI can tell what it is talking to.
> - "Export a decrypted copy" (client-side `.zip`), which is also the pre-enrollment backup.
> - Encrypt/decrypt at exactly six boundaries — everything else is untouched: `hooks/useOpenFile.ts`
>   (decrypt on read), `hooks/useEditor.ts` (encrypt on save), `hooks/useSyncLoop.ts` (decrypt on
>   pull, encrypt on push), `lib/offlineMutations.ts` (encrypt queued creates),
>   `lib/aiDockShared.ts` / `components/Sidebar/ContextMenu.tsx` (encrypt writes),
>   `lib/noteCache.ts` / `lib/docCache.ts` accessors (store envelopes; decrypt transparently).
> - Move markdown rendering client-side for vault content.
> - `GET /api/search` → `409 vault-encrypted` (no UI change needed — the browser already searches
>   locally via `noteCache.searchNotes()`).
> - Auto-lock + manual lock in Settings.

Full design context: §1 (key hierarchy), §2 (client/server responsibility), §3a–3c (account/vault
creation, unlock, OAuth-is-identity-only), §3n (key lifetime rules) in `design.md`.

## What was built

**The crypto core (`lib/crypto/`):**
- `envelope.ts` (Phase 0) — the on-disk format.
- `primitives.ts` — Argon2id (`hash-wasm`), HKDF/AES-KW/AES-GCM (WebCrypto), X25519
  (`@noble/curves`), random bytes, base64url, constant-time compare, zeroize. `Bytes =
  Uint8Array<ArrayBuffer>` type alias used at every WebCrypto boundary (TypeScript 5.7+'s generic
  `Uint8Array<ArrayBufferLike>` default isn't assignable to `BufferSource` otherwise — a real bug
  the test suite caught, see below).
- `records.ts` — `encryptNote`/`decryptNote`, stateless.
- `recordIds.ts` — stable per-path envelope id tracking (minted once, observed from an existing
  envelope on decrypt, carried across renames).
- `recovery.ts` — recovery-key generation/formatting (base32, hyphen-grouped).
- `keyring.ts` — the session singleton. Holds the Vault Key as a non-extractable `CryptoKey`.
  `createVault`, `unlockWithPassword`, `unlockWithRecoveryKey`, `lock`, path-keyed
  `encryptNote(plaintext, path)`/`decryptNote(envelope, path)`, `subscribe()` for UI state, and an
  auto-lock idle timer.
- `vaultFile.ts` — client-side `GET/PUT /api/vault` with CAS retry (`updateVaultWithRetry`).

**Server:** `lib/vaultStore.ts` + `app/api/vault/route.ts` (Phase 0), `409 vault-encrypted` on
`GET /api/search`, `features: ["e2ee-v1"]` on `GET /api/version`.

**UI:** `store/vaultStore.ts` (mirrors keyring lock state; never holds the key) +
`components/vault/UnlockGate.tsx` (checking / no-vault-yet creation form with one-time recovery-key
reveal / locked+unlocking password-or-recovery form / unlocked / error+retry). `app/editor/page.tsx`
was restructured so the `activeTabPath`-restore effect lives in a child component (`EditorContent`)
that only mounts once `UnlockGate` renders its children — a `useLayoutEffect` fires on mount
regardless of what JSX its owner returns, so nesting `<AppShell/>` inside `<UnlockGate>` alone would
**not** have delayed `useFileTree`'s/`useSyncLoop`'s mount-time fetches; splitting the effect into a
conditionally-mounted child does.

**The six boundary points, wired:** `hooks/useOpenFile.ts`, `hooks/useEditor.ts`,
`hooks/useSyncLoop.ts`, `lib/offlineMutations.ts`, `lib/aiDockShared.ts` +
`components/Sidebar/ContextMenu.tsx`, and `lib/docCache.ts`/`lib/noteCache.ts`. The cache modules use
a symmetric design: `getDoc`/`getNote` decrypt transparently on read (fail safe — a locked vault or
corrupt envelope is treated as a cache miss, never surfaced as ciphertext or a thrown error);
`putDoc`/`putNote` encrypt transparently on write, guarded by `isEnvelope()` so already-encrypted
content is never double-wrapped. This symmetry is what stops a read-modify-write function
(`updateDocOnSave`, `updateNoteOnSave`) from silently laundering ciphertext back into plaintext at
rest. `searchNotes()` decrypts one note at a time as it scans.

## Verified

- 126 unit tests as of this phase (grew across later phases), `tsc --noEmit` clean, production build
  green.
- **Real end-to-end run against a live dev server**: created a vault via the actual `POST`/`PUT`
  routes, encrypted a note with the real keyring, confirmed the **on-disk bytes are genuinely opaque
  ciphertext** (grepped for the plaintext marker — absent), decrypted it back correctly, confirmed
  wrong-password rejection, confirmed `409`/`features` responses live.
- One real bug caught by the test suite: `importHkdfKey` initially allowed `extractable: true`, but
  WebCrypto forbids that outright for HKDF imports — fixed to be unconditionally non-extractable,
  which turned out to match the design intent even better than the original code.

## Deferred (explicitly, not silently)

> **Update:** the enrollment wizard, the decrypted-backup export and "Disable encryption" listed below all
> landed in [Phase 3.6](phase-3.6-enrollment-and-disable.md). The text is kept as the record of what was deferred.

- **The enrollment wizard for an existing plaintext Google-account vault** (§7 of `design.md`): the
  pre-flight checks, resumable per-note conversion pass, recycle-bin handling, and the
  `enrollment.state: 'running' → 'done'` transition for a vault that already has notes in it.
  Today, `enrollment.state` is set once at creation (`'done'` for `kekSource: 'login-password'`,
  `'running'` for `'separate-password'` — see `keyring.ts#createVault`) and **nothing ever flips a
  `'running'` vault to `'done'`**, because nothing walks the tree converting old notes. In practice
  this means: a brand-new vault (or a Phase 1.5 password account, which is encrypted from birth)
  works correctly end-to-end; an *existing* Google-account user with plaintext notes has no in-app
  path to encrypt them yet.
- **"Export a decrypted copy" (.zip)** — not built. This was meant to double as the pre-enrollment
  backup, so it's tied to the same gap.
- **"Disable encryption" (reverse enrollment)** — not built (this was actually slated for Phase 3 in
  the plan's phase list, not Phase 1, but is closely related to the above).
