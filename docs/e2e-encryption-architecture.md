# End-to-End Encryption Architecture

How the zero-knowledge vault works: the server never holds enough information to decrypt a
note, even if the disk is stolen or imaged. (The [MCP server](mcp-server.md) is no exception: it
runs on your own machine as part of the CLI, so notes are decrypted there, never on the server.)
Identity (Google OAuth, or a first-party
email/password account) stays separate from the Vault Password that only the client ever sees.

Encryption is **opt-in per user and reversible** — an account with no `.vault.json` behaves
exactly as the app always has, forever. This doc describes what's actually built. For the full
original design (threat model, alternatives considered, verification plan) and a per-phase
build/status tracker, see [`feature/e2ee-vault/`](../feature/e2ee-vault/README.md).

## Files involved

| File | Role |
|------|------|
| `lib/crypto/primitives.ts` | Argon2id, HKDF, AES-KW, AES-GCM, X25519, random bytes, base64url, zeroize |
| `lib/crypto/envelope.ts` | On-disk envelope format — encode/decode/`isEnvelope`/canonical AAD |
| `lib/crypto/records.ts` | `encryptNote`/`decryptNote` — stateless, takes `VK_wrap` bytes directly |
| `lib/crypto/attachments.ts` | Chunked AES-256-GCM for images/audio/video (Range-friendly) |
| `lib/crypto/recordIds.ts` | Stable per-path envelope id tracking across saves/renames |
| `lib/crypto/recovery.ts` | Recovery-key generation, base32 grouping, parse/validate |
| `lib/crypto/device.ts`, `devicePairing.ts` | Device X25519 keypairs, IndexedDB storage, manual pairing |
| `lib/crypto/mediaBlobCache.ts` | Decrypt-and-cache layer producing `blob:` URLs for `<img>`/`<audio>`/`<video>` |
| `lib/crypto/keyring.ts` | The session singleton — the only place the Vault Key lives in memory |
| `lib/crypto/vaultFile.ts` | Client-side `GET/PUT /api/vault` with compare-and-swap retry |
| `lib/vaultStore.ts`, `app/api/vault/` | Server-side `.vault.json` storage (opaque to the server) |
| `lib/authStore.ts`, `lib/rateLimit.ts`, `app/api/auth/{salt,register,password}/` | Email/password accounts |
| `store/vaultStore.ts`, `components/vault/UnlockGate.tsx` | UI: locked/unlocked state, the unlock/creation gate |
| `components/settings/DevicesModal.tsx`, `VaultSecurityModal.tsx` | Device list/revoke, password change, VK rotation |
| `connected-lib/src/crypto.ts` | Dependency-free `node:crypto` reimplementation of the envelope format, shared by the CLI and its local MCP server (`tinkernote mcp`) |

---

## Key hierarchy

```
  Vault Password (never stored, never transmitted)
        │
        ├──────── per-user random salt (16B, server-stored, public)
        ▼
  Argon2id  m=64 MiB, t=3, p=1, 32B out          ← client-side only
        │
        ▼
       MK — master key material, never stored anywhere
        │
        ├── HKDF-SHA256 ──┬─► KEK_wrap  (AES-KW)  wraps/unwraps VK  ── stays on the device
        │                 └─► authProof (email/password accounts only) sent to the server to log in
        │
        │ KEK_wrap: AES-KW unwrap of  wraps.password.ct
        ▼
  ┌───────────────────────────────────────────────────────────────────┐
  │  VK — Vault Key.  32 random bytes. NEVER derived from anything.    │
  │  The single root of vault confidentiality.                        │
  └───────────────────────────────────────────────────────────────────┘
        │
        ├─ HKDF(VK, "tnk.v1.wrap")     → VK_wrap  (AES-KW)  wraps Record Keys and Attachment Keys
        └─ HKDF(VK, "tnk.v1.identity") → VK_idn   (AES-GCM) wraps the identity private key
        │
        ├──► RK — Record Key. Random 32B, regenerated on every save. Wrapped by VK_wrap,
        │       stored inline in that note's envelope header. AES-256-GCM encrypts the body.
        │
        ├──► AK — Attachment Key. Random 32B per attachment. Wrapped by VK_wrap, stored in
        │       `.media.json`. Chunked AES-256-GCM over 64 KiB plaintext chunks.
        │
        └──► IK — Identity keypair (X25519). Public half published in `.vault.json`; private
                half wrapped by VK_idn. Used for device wraps. Was designed to also support
                user-to-user sharing of individual notes, but that (and metadata/filename
                encryption) has been explicitly decided against — see the last section below.
```

**Alternative unwrap paths to the same VK** — each is an independent wrap of the same 32 bytes,
so adding or removing one (trusting a new device, changing the password) never touches a single
note:

```
  wraps.password    AES-KW(KEK_wrap, VK)                          ← Vault Password
  wraps.recovery    AES-KW(HKDF(recoveryKey, "tnk.v1.rec"), VK)   ← printed recovery key
  wraps.devices[d]  X25519-ECDH(ephemeral, device_pub) → HKDF → AES-GCM(VK)
                                                                   ← a trusted browser, or an API key
```

Why a fresh Record Key per save rather than one key per vault: a single note can be shared by
handing over one RK without exposing VK; rotating VK only rewraps small RK/AK headers instead of
re-encrypting every note body; and AES-GCM nonce reuse under a shared key would be catastrophic —
a fresh key per save makes nonce management a non-issue.

## The on-disk envelope

A note stops being plain markdown and becomes an armored envelope. It's deliberately shaped
like YAML frontmatter, so it survives `gray-matter`, `git`, `vim`, `cp` — and the server's own
frontmatter-injection logic on plaintext notes, which checks `isEnvelope()` first specifically so
it never mangles one:

```
---
tnk: 1                      # envelope version
id: 9f3c1e6a-…              # stable record id, survives renames
alg: A256GCM
gen: 1                      # Vault Key generation, bumped by rotation
rk: PXk2…                   # base64url AES-KW(VK_wrap, RK)
iv: kQ7fS…                  # base64url 12-byte GCM nonce
plen: 4213                  # plaintext byte length
---
X7bQpFm2nR8sKdT4vY1zHjLwEc9aUgIoP5xNqMrBtS6yWfCvA3hZuD0eJkG…
```

The **entire header is the AEAD's additional authenticated data** — every field, including `id`
and `gen`, is tamper-evident. The path is deliberately *not* in the AAD, since a rename is a
server-side `fs.rename` with no re-encryption; `id` provides the anti-substitution property
instead. `plen` leaks nothing new (ciphertext length on disk already reveals plaintext length
deterministically) — it exists so tooling that pre-filters by size doesn't need to fetch content
just to compare.

A file that doesn't start with `tnk:` is plaintext. Detection is per-file, not per-vault, by
design — see [Where this doesn't *yet* apply](#where-this-doesnt-yet-apply--genuinely-unbuilt-could-still-happen).

## Client vs. server responsibility

```
CLIENT (browser / CLI)                          SERVER
─────────────────────                           ──────
Vault Password entry                             MAY store:
Argon2id → KEK                                     OAuth/password-hash identity
AES-KW unwrap → VK (non-extractable)               KDF salt + params, wrapped VK,
Generate RK/AK/IK/device keys                        device wraps, recovery wrap
Encrypt/decrypt note & attachment bodies           identity public key (+ wrapped private)
Full-text search (over decrypted content)          encrypted note envelopes (as the .md bytes)
Conflict resolution, frontmatter handling          encrypted attachment blobs + wrapped keys
                                                    nonces, tags, record ids, generation counters
                                                    paths, sizes, mtimes, ordering, audit log ◄─ still visible

                                                  MUST NEVER see:
                                                    Vault Password · KEK · VK · RK · AK ·
                                                    plaintext note content · plaintext attachments
```

The server never derives, mixes, or wraps VK with anything an OAuth token or a session cookie
returns. A full Google account takeover, a stolen session, or a stolen `.auth.json` all yield
ciphertext and metadata only.

## Unlock flow

```
app/editor/page.tsx mounts
      │
      ▼
GET /api/vault  ──►  { kdf: {salt, m, t, p}, wraps: {...}, rev }
      │
      ├── a trusted device key exists locally AND matches a wraps.devices entry?
      │       └─► YES: ECDH → HKDF → AES-GCM unwrap → VK.  Silent. No prompt.
      │
      └─► NO: render UnlockGate (blocks the rest of the app from mounting at all)
                │
                │  user enters the Vault Password (or a recovery key)
                ▼
           Argon2id → AES-KW unwrap wraps.password ──► VK
                │  (a wrong password/recovery key fails the AES-KW tag check — clean rejection)
                ├─ import VK as a non-extractable CryptoKey (module singleton)
                ├─ optionally: "trust this device" → new device wrap, PUT /api/vault (CAS on rev)
                └─ zero the raw VK bytes
                ▼
           App shell mounts → file tree, sync loop, editor all start
```

The unlock gate sits *above* the app shell specifically so nothing starts fetching or caching
content before a key exists to read it. Email/password accounts unlock in one step: the same
password derives both the login proof and the unwrap key in one pass, so there's no second
prompt after signing in (a forced full page reload still falls back to the ordinary gate above —
a graceful degradation, not a failure).

## Where content is encrypted and decrypted

Content only ever crosses the client/server boundary, or IndexedDB, as an envelope when a vault
is unlocked:

- **IndexedDB cache** (`lib/docCache.ts`, `lib/noteCache.ts`) — reads decrypt transparently;
  writes encrypt transparently, guarded so already-encrypted content is never double-wrapped.
  This symmetry matters: a naive read-modify-write would otherwise silently launder ciphertext
  back into plaintext at rest.
- **Note save/sync** (`hooks/useEditor.ts`, `hooks/useSyncLoop.ts`, `lib/offlineMutations.ts`) —
  encrypt before every `PUT`/`POST /api/files`; decrypt a freshly-fetched envelope before any
  conflict comparison (comparing raw ciphertext would look like a conflict on every save, since a
  fresh Record Key changes the bytes even for identical content).
- **Search** — `GET /api/search` returns `409` once an account has a vault; the browser already
  searches decrypted content locally, so there's no server round-trip to give up.
- **Attachments** (`lib/crypto/attachments.ts`, `mediaBlobCache.ts`) — uploads are chunked and
  encrypted client-side before `POST /api/media/upload`; display resolves each `<img>`/`<audio>`/
  `<video>` element's `src` to a decrypted `blob:` URL, while the underlying markdown always keeps
  the plain `/api/media?path=...` reference — no crypto awareness needed in the editor's
  serialization logic.
- **The CLI and its MCP server** (`connected-lib/src/crypto.ts`, used through `VaultSession`) — a
  completely independent `node:crypto`-only implementation of the same envelope format, so the
  CLI stays dependency-free. `tinkernote mcp` is a stdio server that the user's agent launches
  locally, so it decrypts with the X25519 key in the user's own CLI config, on the user's machine.
  An API key, which for an encrypted vault can unwrap the Vault Key, is never sent to a server-side
  MCP endpoint, because there isn't one (see `docs/mcp-server.md`). Cross-checked directly against the
  browser's WebCrypto implementation to confirm the two agree byte-for-byte on the wire format.

## Multi-device and recovery

- Every device (a browser, or an API key) gets its own X25519 wrap in `wraps.devices`, added via
  compare-and-swap on `.vault.json`'s `rev` so two devices adding a wrap concurrently can't
  silently lose one.
- A device's private key lives in IndexedDB as a **non-extractable `CryptoKey`** — script running
  on the page can use it to unlock but can never export it, which meaningfully narrows what an
  XSS bug can exfiltrate.
- Revoking a device deletes its wrap instantly; it does **not** rotate the Vault Key (a device
  that already had VK keeps what it extracted). For a device you don't trust at all, revoke *and*
  rotate.
- **Vault Key rotation** decrypts and re-encrypts every note under a fresh VK, rewraps the
  identity key, and rewraps every kept credential (password, recovery, remaining devices) —
  resumable, since a reader accepts whatever generation (`gen`) it holds a key for.
- **Recovery has no server-side reset, by construction.** A server that could reset your way back
  in would be a server that could derive your key. The printed recovery key is the only fallback,
  and using it always forces setting a new Vault Password immediately afterward.
- **Forgotten email/password login.** For these accounts the login credential (`authProof`) derives
  from the same password, so the recovery key must replace it too. `POST /api/auth/recover/challenge`
  and `POST /api/auth/recover` authorize that by *proof of Vault Key possession* (an HMAC over the exact
  change, keyed from an ECDH between the identity key and a stateless server ephemeral key), not by a
  session; unknown emails get a decoy challenge so account existence is not revealed.

## Converting an existing vault: enrollment and disable

A Google (or opted-out) account starts with its existing notes in plaintext. The **Encrypt existing
notes** wizard converts every note, recycled note and attachment to its encrypted form, and
**Disable encryption** converts them all back and removes the vault. Both run in the browser
(the server cannot encrypt) through one engine that is **stateless and resumable**: each item is
checked on its own, so a closed tab is finished by running it again, and a half-converted vault is
always usable because an envelope is recognised per file. Every converted item is decrypted again
in memory and compared with its source *before* it overwrites the original.

The server enforces the invariants from file headers only, so no zero-knowledge is spent:
it refuses to mark enrollment done while plaintext notes remain (`409 enrollment-incomplete`),
refuses plaintext notes once a vault is done (`409 vault-encrypted`), refuses encrypted notes
when the account has no vault (`409 no-vault`), and refuses to delete a vault while ciphertext
remains (`409 vault-not-empty`). Both wizards require a decrypted `.zip` backup first (attachments
excluded). Honest limits: old plaintext can survive in freed disk blocks, published and shared
copies stay public, and API keys created before enrollment cannot read an encrypted vault. Design
and status: `feature/e2ee-vault/phase-3.6-enrollment-and-disable.md`.

## Declassified publishing (blog posts, share links)

Publishing a note or creating a share link is a deliberate, explicit act of disclosure, not
something the server does on your behalf. The client already holds the note's plaintext (the
editor buffer is always plaintext, regardless of vault mode) and POSTs it directly to
`/api/blog/publish` / `/api/share`, which write it into a separate `.published/<path>` /
`.shared/<path>` plaintext copy. The blog and share pages read only from these areas — never the
live vault file — so a published post or share link is genuinely public and genuinely not
end-to-end encrypted, while the vault's own copy of the note stays encrypted throughout. The UI
shows a confirmation naming this trade-off before publishing or sharing. Editing a published or
shared note re-pushes the fresh plaintext automatically so the public copy never goes stale, and
unpublishing/unsharing deletes the declassified copy from disk.

## Threat model, briefly

Assume the entire server disk is stolen. An attacker gets ciphertext envelopes, wrapped keys, and
metadata (paths, sizes, mtimes) — and is reduced to offline guessing against Argon2id, with a
unique salt per user defeating rainbow tables and cross-user amortization. What this **doesn't**
protect against: a malicious server serving backdoored JavaScript (the honest limit of any
web-app E2EE design — self-hosting is the mitigation), and access-pattern metadata (who reads
what, when).

## Where this doesn't apply — decided against, not just unbuilt

- **Filenames, folder structure, sizes, and modification times are visible to the server, and
  this will stay that way.** Only note and attachment *content* is encrypted. Closing this gap
  (Phase 6) was explicitly decided against, not merely deferred: notes stop being real files with
  readable names on disk, and features like filename search and the sidebar tree would need to
  move behind a client-side decrypt-the-index step. See
  `feature/e2ee-vault/phase-6-metadata-encryption.md`.
- **There is no way to share a note with one specific other user while keeping it encrypted for
  everyone else.** This (Phase 7) was also explicitly decided against. **Don't confuse this with
  link sharing, which does exist** (see above) — a share link is a public, unauthenticated URL
  serving a *plaintext, non-E2EE* copy to anyone who has it, fundamentally different from
  encrypted note-to-one-recipient sharing. See `feature/e2ee-vault/phase-7-sharing.md`.

## Where this doesn't *yet* apply — genuinely unbuilt, could still happen

- **Google↔password account linking** hasn't been built.
- **HEIC transcoding and AI image transcription don't work on encrypted attachments** — both are
  server-side byte readers with no way to decrypt.
- **"Disable encryption" is not offered to email/password accounts**: their login derives from the
  vault's salt, so removing the vault would make the account impossible to sign in to.

For the full phase-by-phase build status, see [`feature/e2ee-vault/README.md`](../feature/e2ee-vault/README.md).
