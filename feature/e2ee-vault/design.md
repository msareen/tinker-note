# Zero-Knowledge End-to-End Encrypted Vault for tinker-note

## Context

tinker-note stores every note as a plaintext `.md` file under a per-user vault directory
(`getUserDataDir()` in `lib/fileSystem.ts`). Today the server can read everything: it greps note
bodies for search, renders markdown to HTML, injects YAML frontmatter on every write, parses
frontmatter to publish to the blog, and serves note bodies as plaintext to anonymous visitors on
`/share/<token>` and `/blog/<slug>/<post>`. The app is self-hosted and reachable over Tailscale
Funnel, so "the server disk" is a Raspberry Pi that can be stolen, imaged, or backed up somewhere
careless.

The goal is a vault where **the server never holds enough information to decrypt note content**.
Identity stays with Google OAuth ("who is the user?"); a separate Vault Password answers "can this
client decrypt?". All key derivation and all decryption happen client-side. A stolen server disk
must reduce the attacker to offline guessing against Argon2id.

Four product decisions were settled before this design (see the four `AskUserQuestion` answers):

1. **Staged metadata protection.** Phase 1–5 encrypt note bodies and attachments; filenames, folder
   structure, sizes and mtimes stay server-visible. Phase 6 (designed here, not built now) adds an
   encrypted directory index so names go dark too.
2. **Vault Password + trusted devices.** Password on first unlock per device; silent unlock
   afterwards via a device-key wrap.
3. **Publishing is explicit declassification.** The blog and share links keep working by uploading a
   separate plaintext copy; the vault copy stays encrypted.
4. **An API key is a device.** The `tnk_` token carries an X25519 private key, so the CLI unwraps the
   Vault Key with `node:crypto` alone and stays dependency-free.

Encryption is **opt-in per user and reversible**; a vault with no `.vault.json` behaves exactly as it
does today, forever. §7 covers how existing vaults are taken up.

A fifth requirement was added after the design was first drafted: **a first-party email/password
login alongside Google, where the registration password doubles as the vault password.** That is
designed in §8 — it reuses this key hierarchy unchanged by splitting the one password locally into an
independent authentication proof and key-encryption key, so the server still never sees anything it
could decrypt with.

---

## 1. Key hierarchy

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
        │                 └─► authProof (§8 only)  sent to the server to log in
        │
        │ KEK_wrap: AES-KW unwrap of  wraps.password.ct
        ▼
  ┌───────────────────────────────────────────────────────────────────┐
  │  VK — Vault Key.  32 random bytes. NEVER derived from anything.    │
  │  The single root of vault confidentiality.                        │
  └───────────────────────────────────────────────────────────────────┘
        │
        ├─ HKDF(VK, "tnk.v1.wrap")     → VK_wrap  (AES-KW)  wraps RK and AK
        ├─ HKDF(VK, "tnk.v1.identity") → VK_idn   (AES-GCM) wraps the identity private key
        └─ HKDF(VK, "tnk.v1.index")    → VK_idx   (AES-GCM) encrypts the directory index (Phase 6)
        │
        ├──► RK — Record Key.  Random 32B per note, regenerated on every save.
        │       wrapped by VK_wrap, stored inline in that note's envelope header.
        │       AES-256-GCM encrypts the note body.
        │
        ├──► AK — Attachment Key. Random 32B per attachment.
        │       wrapped by VK_wrap, stored in `.media.json`.
        │       Chunked AES-256-GCM over 64 KiB plaintext chunks.
        │
        └──► IK — Identity keypair (X25519). Public half published; private half
                wrapped by VK_idn. Used ONLY for user-to-user sharing and device wraps.
```

**Alternative unwrap paths to the same VK** — each is an independent wrap of the same 32 bytes, so
adding or removing one never re-encrypts a single note:

```
  wraps.password   AES-KW(KEK_wrap, VK)                        ← Vault Password
  wraps.recovery   AES-KW(HKDF(recoveryKey,"tnk.v1.rec"), VK)  ← 256-bit printed recovery key
  wraps.devices[d] X25519-ECDH(ephemeral, device_pub)
                     → HKDF → AES-GCM(VK)                      ← trusted browser or API key
```

### Design decisions worth defending

- **Terminology:** `MK` is the raw Argon2id output; **KEK** is used throughout as shorthand for the
  password-derived key-encryption key, whose concrete AES-KW instance is `KEK_wrap`. Only `KEK_wrap`
  ever touches `wraps.password`.
- **No password verifier is stored.** The AES-KW integrity check on `wraps.password` *is* the
  verifier: a wrong password fails to unwrap. Storing a separate `H(password)` would hand an
  attacker a cheaper oracle than Argon2id, which is exactly backwards.
- **Per-record RK rather than deriving a key from VK + path.** Three payoffs: a single note can be
  shared by handing over one RK without exposing VK; VK rotation rewraps N small RKs instead of
  re-encrypting N bodies; and a rename never touches ciphertext (a derived-from-path key would).
- **RK regenerated on every save, not reused.** AES-GCM nonce reuse under the same key is
  catastrophic, and a fresh RK per save makes nonce management a non-problem.
- **AES-KW for key wrapping, AES-GCM for data.** AES-KW is deterministic and needs no nonce, which
  removes a whole class of "where do I store the wrap nonce" bugs.
- **Subkeys via HKDF instead of using VK directly.** One key, one purpose. Costs nothing.
- **Asymmetric crypto appears only where it earns its place** — device wraps and user-to-user
  sharing, both of which are "encrypt to a party who is not here right now". Single-user vault
  encryption is entirely symmetric.

---

## 2. Client vs server responsibility

```
┌─────────────────────────── CLIENT (browser / CLI) ───────────────────────────┐
│  Vault Password entry                                                        │
│  Argon2id  (hash-wasm)                    ─────► KEK                         │
│  AES-KW unwrap                             ─────► VK  (non-extractable)      │
│  Generate RK / AK / IK / device keys       (crypto.getRandomValues)          │
│  Encrypt + decrypt note bodies, attachments                                  │
│  Markdown → HTML rendering                 (remark/rehype, moved client-side) │
│  Full-text search                          (already: noteCache.searchNotes)   │
│  Conflict resolution, frontmatter handling  (already: lib/editorMarkdown.ts)  │
│  Decide what to declassify (publish/share/AI)                                │
└──────────────────────────────────────────────────────────────────────────────┘
                    │  ciphertext envelopes + opaque key material only
                    ▼
┌─────────────────────────── SERVER (Next.js on the Pi) ───────────────────────┐
│  MAY store:  OAuth identity (.users.json)                                    │
│              a slow hash of the password-derived authProof (.auth.json, §8)   │
│              KDF salt + params, wrapped VK, device wraps, recovery wrap       │
│              identity public key, wrapped identity private key                │
│              encrypted note envelopes (as the .md file bytes)                 │
│              encrypted attachment blobs + wrapped AKs                         │
│              nonces, auth tags, record ids, generation counters               │
│              paths, sizes, mtimes, ordering, audit log  ◄── Phase 1 leak      │
│                                                                              │
│  MUST NEVER store or see:  Vault Password · KEK · VK · RK · AK ·             │
│                            plaintext note content · plaintext attachments     │
│                                                                              │
│  Responsibilities that REMAIN:  auth, approval gating, path traversal guard,  │
│  file tree + manifest, ordering, recycle bin, rename/copy/move, audit log,    │
│  range-serving opaque blobs, serving the app bundle.                          │
│                                                                              │
│  Responsibilities that are REMOVED:  frontmatter injection on write,          │
│  content grep for search, markdown rendering of vault notes, frontmatter      │
│  parsing for publish, reading images for AI transcription.                    │
└──────────────────────────────────────────────────────────────────────────────┘
```

### The record envelope

A note file on disk stops being markdown and becomes an armored envelope. Critically it is **shaped
like a YAML frontmatter document**, which makes `PUT /api/files`'s injection at
`app/api/files/route.ts:190` (`if (!fileContent.startsWith('---'))`) inert, keeps `gray-matter`
able to parse the header, and keeps `git`/`cp`/`vim` from mangling the file:

```
---
tnk: 1                      # envelope version
id: 9f3c1e6a-…              # stable record id, survives renames
alg: A256GCM
gen: 1                      # VK generation, for rotation
rk: PXk2…                   # base64url AES-KW(VK_wrap, RK)
iv: kQ7fS…                  # base64url 12-byte GCM nonce
plen: 4213                  # plaintext byte length
---
X7bQpFm2nR8sKdT4vY1zHjLwEc9aUgIoP5xNqMrBtS6yWfCvA3hZuD0eJkG…
… (base64url ciphertext, wrapped at 76 columns)
```

- **AAD = the canonical header bytes** (everything from the opening `---` through the closing
  `---\n`). This makes `id`, `gen` and `plen` tamper-evident, and binding `id` means the server
  cannot swap two notes' bodies undetectably.
- **The path is deliberately *not* in the AAD**, because rename is a server-side `fs.rename` with no
  re-encryption. `id` provides the anti-substitution property instead.
- **`plen` leaks nothing new** — `size` on the tree node already reveals ciphertext length, from
  which plaintext length follows deterministically. It is there so the CLI's `sync` size pre-filter
  keeps working. When length-hiding padding arrives (Phase 6), `plen` must be dropped.
- A file that does **not** start with `tnk:` in its header is plaintext — that is how enrollment
  detects un-migrated notes and how a mixed vault stays readable mid-migration.

---

## 3. Flows

### 3a. Account creation (unchanged) and vault creation (new)

```
  Google Sign-In ──► signIn callback (lib/auth.ts) ──► .users.json approval gate
                                                            │
                                            approved, but no .vault.json yet
                                                            ▼
                               ┌──────── "Create your vault" wizard ────────┐
                               │  1. choose Vault Password (strength meter)  │
                               │  2. salt = random(16)                       │
                               │  3. KEK = Argon2id(pw, salt, 64MiB, t=3)    │
                               │  4. VK  = random(32)                        │
                               │  5. wraps.password = AES-KW(KEK_wrap, VK)   │
                               │  6. recoveryKey = random(32) → SHOWN ONCE   │
                               │     wraps.recovery = AES-KW(…, VK)          │
                               │  7. IK = X25519 keypair;                    │
                               │     wrappedPriv = AES-GCM(VK_idn, priv)     │
                               │  8. this device: X25519 kp → wraps.devices[] │
                               │  9. PUT /api/vault  (rev 0 → 1)             │
                               └─────────────────────────────────────────────┘
                                                            │
                                    existing plaintext notes?
                                                            ▼
                                    Enrollment: for each note — GET plaintext,
                                    encrypt client-side, PUT envelope. Resumable,
                                    idempotent, skips notes already enveloped.
```

The server sees a `PUT /api/vault` body of salt + three opaque wraps. It cannot derive anything
from it. **Enrollment must run in the browser, not as a node script** — the migration needs the VK,
so `scripts/migrate-schema.js` is the wrong shape here; the precedent to follow is its
backup-then-write idempotence, not its location.

### 3b. Unlock (the common case)

```
  app/editor/page.tsx mounts
        │
        ▼
  GET /api/vault  ──► { kdf: {salt, m, t, p}, wraps: {...}, rev }
        │
        ├── this device has a stored X25519 private key AND a matching wraps.devices entry?
        │        └─► YES: ECDH → HKDF → AES-GCM unwrap → VK.  Silent. No prompt.
        │
        └─► NO: render the Unlock gate (blocks AppShell from mounting at all)
                  │
                  │  user types Vault Password
                  ▼
             Argon2id in a Web Worker (~0.5–1 s, progress shown)
                  │
                  ▼
             AES-KW unwrap wraps.password ──► VK   (tag failure = wrong password)
                  │
                  ├─ import VK as non-extractable CryptoKey in a module singleton
                  ├─ offer "trust this device" → new X25519 kp, store private key as a
                  │  NON-EXTRACTABLE CryptoKey in IndexedDB, PUT the new wrap (CAS on rev)
                  └─ zero the raw VK bytes
                  │
                  ▼
             AppShell mounts → useFileTree / useSyncLoop / useEditor start
```

**The gate must sit above `AppShell` in `app/editor/page.tsx`**, before the `useLayoutEffect` that
restores `activeTabPath` and calls `openFile`. That is the only client boundary above
`useAppShellCore`, and therefore above `useSyncLoop`'s unconditional `runSync()` on mount
(`hooks/useSyncLoop.ts:248`) and `useFileTree`'s `refresh()` (`hooks/useFileTree.ts:150`). Gating
lower means the sync loop pulls envelopes into IndexedDB with no key to read them.

### 3c. Google OAuth flow — identity only

```
  Google Sign-In ──► JWT session cookie ──► "you are manasvi@…"
        │
        │  This answers WHO. It grants access to CIPHERTEXT and metadata.
        │  It NEVER yields a decryption key.
        ▼
  GET /api/vault, GET /api/files, GET /api/manifest   ← all authorized by the cookie
        │
        ▼
  Vault Password (or device wrap)  ──► "this client CAN DECRYPT"
```

The Vault Key is never derived from, mixed with, or wrapped by anything Google returns. An OAuth
token, an `id_token`, a refresh token, or a full Google account takeover yields ciphertext only.
Equally, a Google outage does not lock you out of an already-unlocked device, and rotating your
Google password has no effect on the vault.

### 3d. Passwordless alternatives, and what they cost

If the product later wants "Sign in with Google, no Vault Password", zero knowledge survives only by
introducing another **client-controlled** secret. Ranked by what this codebase can actually support:

| Mechanism | How VK is protected | Recovery implication | New-device implication |
|---|---|---|---|
| **Device key + recovery key** (recommended passwordless form) | X25519 device keypair in IndexedDB as a non-extractable CryptoKey; `wraps.devices[d]` | The printed recovery key is the *only* fallback. Lose all devices without it → vault is mathematically unrecoverable. | Must be onboarded from an already-unlocked device (QR), or by typing the recovery key. |
| **Passkey / WebAuthn with PRF** | `prf` extension output → HKDF → wrapping key. Hardware-bound, phishing-resistant. | Platform passkey sync (iCloud/Google Password Manager) becomes the recovery path — which moves trust to that vendor. A non-synced passkey on a lost device is unrecoverable without a recovery key. | Works on any device the passkey syncs to; otherwise same QR/recovery-key path. PRF support is uneven, so a recovery key is still mandatory. |
| **Trusted-device key transfer** | Existing device rewraps VK to the new device's public key after an in-person QR scan | none by itself | Requires a second working device. Good as an *addition*, never as the only path. |
| **Derive from OAuth token** | — | — | **Rejected.** The IdP (and anyone who compromises it, or the server that receives the token) could derive VK. This is the one thing the design must not do. |

The honest summary of passwordless: **it trades "you can forget a password" for "you can lose every
device".** Zero knowledge means the server genuinely cannot help. Any passwordless mode must
therefore force the recovery key to be recorded — and should verify it by asking the user to type a
few words back before the vault is usable.

### 3e. Password change — rewrap only

```
  old password ──► Argon2id(old salt) ──► old KEK ──► unwrap ──► VK   (unchanged!)
                                                                  │
  new password + NEW salt ──► Argon2id ──► new KEK ──► AES-KW ─────┘
                                                                  │
                                                                  ▼
                               PUT /api/vault  { kdf.salt, wraps.password, rev }
```

Exactly one small JSON field changes. **No note is re-encrypted; no record key changes; `gen` does
not move.** Sync is unaffected — other devices keep working on their device wraps and never notice.
Device wraps and the recovery wrap are deliberately left alone, since they wrap VK directly, not
the KEK. A "sign out everywhere" option should additionally drop `wraps.devices` — that is a
separate, explicit choice, because it forces a password re-entry on every device.

### 3f. Recovery model

- At vault creation, a 256-bit recovery key is generated and rendered **once** as 24 groups of
  base32 (`XXXXX-XXXXX-…`), with copy and print affordances, modelled on the existing
  `components/settings/ApiKeysModal.tsx` show-once pattern.
- `wraps.recovery = AES-KW(HKDF(recoveryKey, "tnk.v1.rec"), VK)`.
- Recovery flow: enter recovery key → unwrap VK → **immediately force setting a new Vault Password**
  (new salt, new `wraps.password`) and offer to rotate the recovery key.
- **There is no server-side reset, by construction.** The UI must say this at creation time in plain
  words, not in a tooltip. A server-assisted reset would mean the server could decrypt — which is
  the whole thing we are buying.
- Optional later: a second recovery wrap to a trusted contact's identity public key (social
  recovery). Designed for, not built.

### 3g. Multi-device model

```
        ┌──────────────┐   QR (offer: ephemeral X25519 pub + nonce)   ┌──────────────┐
        │  Device A    │ ───────────────────────────────────────────► │  Device B    │
        │  (unlocked)  │                                             │  (new)       │
        │              │ ◄─── B's device public key, via /api/vault ──│              │
        │  wrap VK →   │                                             │              │
        │  wraps.      │ ──────────── PUT /api/vault (CAS) ─────────► │  ECDH unwrap │
        │  devices[B]  │                                             │  → VK        │
        └──────────────┘                                             └──────────────┘
```

- `react-qr-code` is **already a dependency** — the QR onboarding path needs no new library for
  display (a QR *reader* needs `BarcodeDetector` where available, with a typed-code fallback).
- Every device is a row in `wraps.devices` with a label, kind (`browser` | `api-key`), creation and
  last-seen timestamps. Settings gets a device list with per-device revoke, which deletes the wrap —
  after which that device can never unwrap VK again.
- **Revoking a device does not rotate VK.** A device that already extracted VK keeps what it has.
  For a genuinely lost-and-untrusted device, revoke *and* rotate (§3h).
- `PUT /api/vault` needs **compare-and-swap on `rev`**, because two devices adding wraps
  concurrently would otherwise silently lose one — `.users.json` and `.api-keys.json` already have
  exactly this lost-update bug today, and `.vault.json` is the one file where losing a write can
  lock someone out. Write it with the tmp-file + `fs.rename` pattern from `lib/appState.ts`, which
  is the only atomic writer in the codebase.

### 3h. Vault Key rotation

Needed after a suspected VK compromise, or when revoking a device you no longer trust.

```
  VK_old ──► decrypt each record's RK   (N × AES-KW unwrap, cheap)
  VK_new = random(32)
  for each record:  rewrap RK under VK_new_wrap, bump gen, PUT the SAME ciphertext body
  rewrap identity private key under VK_new_idn
  rewrap VK_new under: password KEK, recovery key, every device to keep
  PUT /api/vault { gen: 2, wraps: … }
```

**Note bodies are never re-encrypted** — only the small `rk:` header field changes, so a rotation is
N cheap PUTs rather than a full vault re-upload. Readers accept any `gen` for which they hold a key,
so rotation is resumable and a half-rotated vault stays fully readable. Attachment AKs rewrap the
same way. Rotation is the only operation that *must* touch every record, which is precisely why
password change was designed not to.

### 3i. Record synchronization

The existing loop in `hooks/useSyncLoop.ts` survives almost intact, because it keys on `path` +
`mtime` and never inspects content:

```
  GET /api/manifest  (paths + mtimes; no content)   ← unchanged, still the health check
        │
        ├─ drain mutation queue                     ← unchanged ordering semantics
        ├─ push dirty notes:   encrypt → PUT envelope + mtime
        ├─ diff manifest:      serverMtime > client.mtime && !client.dirty → pull → decrypt
        └─ reconcile deletes   (dirty beats mtime; a dirty note is resurrected)
```

- **The conflict rule is unchanged and unaffected by encryption:** `dirty` beats mtime, because in
  the browser a dirty note is what the user is typing into right now. Note that the `useSyncLoop`
  docstring currently mislabels this as "last-write-wins by mtime"; fix that comment while in there.
- **IndexedDB stores envelopes, not plaintext.** `lib/noteCache.ts`'s `CachedNote.content` becomes
  the ciphertext envelope, with decryption at the accessor boundary (`getNote`) and `searchNotes()`
  decrypting as it scans. Cost: a full-vault content search decrypts as it goes (AES-GCM is
  hardware-accelerated; ~20 MB of notes is well under a second, and it belongs in a Worker if it
  ever isn't). Benefit: a locked or abandoned browser profile leaks nothing at rest. This also fixes
  the fact that `lib/mutationQueue.ts` currently persists plaintext note bodies in a queue.
- `docCache.ts`'s `resolveSync()` three-way merge operates on **decrypted** content — comparing
  ciphertext would report every save as a conflict, since a fresh RK makes every envelope differ.
  This is the single most important correctness detail in the whole sync change.

### 3j. Attachment encryption

```
  upload:  file ──► AK = random(32)
                ──► split plaintext into 64 KiB chunks
                ──► chunk_i = AES-256-GCM(AK, nonce = prefix8 ‖ counter32(i),
                                          AAD = mediaId ‖ i ‖ totalChunks)
                ──► POST /api/media/upload  (ciphertext blob, opaque to the server)
                ──► .media.json entry gains { wrappedKey: AES-KW(VK_wrap, AK), noncePrefix,
                                              chunkSize, plaintextSize, gen }

  display: JS fetch ──► decrypt chunks ──► Blob ──► URL.createObjectURL ──► <img>/<audio>/<video>
```

- **Chunking is what preserves HTTP Range.** Fixed plaintext chunk size ⇒ fixed ciphertext chunk
  size (`64 KiB + 16`), so a byte range maps to a chunk range and the existing 206 streaming in
  `app/api/media/route.ts` keeps working for audio/video scrubbing. A single monolithic AES-GCM blob
  would destroy seeking and cap at one `encrypt()` call.
- **Truncation resistance:** `totalChunks` in every chunk's AAD, so dropping trailing chunks fails
  authentication rather than silently yielding a shorter file.
- **The display path is the awkward one.** Today the browser loads media with a plain
  `<img src="/api/media?path=…">` — there is no JS hook. `resolveMediaRefs()` in
  `lib/editorMarkdown.ts:30` must emit `blob:` URLs from a decrypt-and-cache layer, with revocation
  on unmount. `components/Editor/ResizableImage.ts`, `AudioBlock.tsx`, `WysiwygPane.tsx:214` and
  `components/media/MediaCard.tsx:103` all round-trip these URLs and need updating together.
  (A service-worker interceptor is the alternative; it is rejected because `/api/*` is deliberately
  `NetworkOnly` and handing the VK to a SW widens the key's exposure for no real gain.)
- **Two server-side byte readers must move or go:** HEIC→JPEG conversion in `lib/photoNote.ts`
  (`heic-convert`) and `app/api/ai/transcribe-image/route.ts`, which currently takes a *filename*
  and reads the file itself. The latter becomes "client decrypts and posts the bytes". HEIC
  conversion moves client-side or is dropped for encrypted vaults — flagged as a known gap, since
  Safari decodes HEIC natively and other browsers do not.

### 3k. Sharing between users

This is the one place asymmetric crypto is genuinely needed: encrypting to someone who is not
present and whose password you must never learn.

```
  Alice shares note N with Bob:
      GET /api/identity?email=bob@…    ──► Bob's X25519 public key + fingerprint
      Alice verifies the fingerprint OUT OF BAND  ◄── the load-bearing step
      unwrap RK_N with VK_wrap
      grant = X25519-ECDH(ephemeral, bob_pub) → HKDF → AES-GCM(RK_N)
      POST /api/grants { toEmail, ownerPath, recordId, grant, ephemeralPub }

  Bob: GET /api/grants → unwrap RK_N with his identity private key
                       → GET the envelope from Alice's vault (new cross-vault read, grant-scoped)
                       → decrypt
```

- **Fingerprint verification is not optional.** Without it, a malicious server substitutes its own
  public key for Bob's and reads everything Alice shares. This is the irreducible key-distribution
  problem of E2EE; the mitigation is showing both users a short fingerprint to compare out of band.
- Revoking a share deletes the grant, but Bob may have cached the plaintext. Revocation is
  "stop future access", never "unsee". Say so in the UI.
- Folder sharing needs a Folder Key layer (FK wrapped to the recipient; member RKs also wrapped
  under FK). **Deliberately out of scope for v1** — single-note grants first; the key graph for
  folders with moves in and out of them is where these designs usually go wrong.

### 3l. Publishing and share links — explicit declassification

Chosen over fragment-key shares because it keeps SSR, OG previews and `/discover` working.

```
  vault/Work/essay.md   (encrypted envelope)
        │  user clicks Publish
        │  client decrypts, strips/keeps frontmatter, POSTs PLAINTEXT
        ▼
  .published/<slug>.md        ← plaintext. Public. Server-rendered exactly as today.
  .shared/<token>.md          ← same mechanism for share links
```

- `.blog.json` and `.shares.json` become the **sole** source of publish state. The current design
  stores `isPublished` in the note's own frontmatter and has the server rewrite the note
  (`publishFile`/`unpublishFile` in `lib/blog.ts`) — impossible now, and a genuine simplification.
  `rebuildBlog()`, which parses the frontmatter of *every note in the vault*, is deleted.
- **Staleness is a real hazard:** editing a published note must re-push the plaintext copy, or the
  world reads an old version. `useEditor`'s save path checks `blogStore`/`shareStore` for the path
  and re-declassifies on save.
- The UI must state plainly, at the moment of publishing, that **this copy is not end-to-end
  encrypted** — it is readable by the server and by the world. Silent declassification would be the
  worst possible outcome of this design.
- Unpublish deletes `.published/<slug>.md` from disk, not just the index entry.
- Pre-existing issue worth fixing while here: `GET /api/blog/media` serves **any** file in a blog
  owner's `.media/` to anyone who knows the slug and UUID, whether or not it is referenced by a
  published post. Published media must move into `.published/media/`.

### 3m. AI features

`POST /api/ai/transform` already takes content **from the request body** (`app/api/ai/transform/route.ts:59`),
so it is already a client-initiated declassification and survives unchanged: the client decrypts,
posts that one note, and nothing plaintext is stored. What must change is
`/api/ai/transcribe-image`, which today receives a filename and reads the file server-side. All
three AI routes should carry an explicit, dismissible "this sends the note to Google" notice —
truthfully, that was always the case.

### 3n. Client-side key lifetime

| Material | Where it lives | Lifetime |
|---|---|---|
| Vault Password | one React state variable in the unlock form | zeroed on submit; never in a store |
| KEK, raw VK bytes | local variable inside the unlock function | zeroed immediately after wrapping |
| VK | module-level singleton, `CryptoKey` with `extractable: false` | until lock, idle timeout, or tab close |
| RK, AK | function-local `CryptoKey` | one operation |
| Device private key | IndexedDB as a **non-extractable** `CryptoKey` | until "forget this device" |

- **IndexedDB can store `CryptoKey` objects directly, and a non-extractable one cannot be exported
  even by script.** That means XSS on an unlocked page can *use* the device key but cannot exfiltrate
  it — meaningfully better than storing raw key bytes, and the reason this design stores a CryptoKey
  rather than a base64 seed.
- VK must never enter Zustand (devtools serialize state), `localStorage`, `sessionStorage`, or a URL.
- **Auto-lock** on configurable idle (default 30 min) and on `visibilitychange` beyond a threshold:
  drop the VK singleton, clear decrypted content from `editorStore`, and re-render the gate.
- Operations that mint *new* access to the vault — adding a device, changing the password, minting an
  API key, rotating VK — **re-prompt for the Vault Password**, because they need raw VK bytes that
  the non-extractable singleton deliberately cannot produce. This falls out of the key handling
  rather than being bolted on, and it is a good property.

---

## 4. Threat model

**Assume the entire server database is stolen** — the Pi is taken, or a backup leaks.

| Adversary | Gets | Blocked by |
|---|---|---|
| Stolen disk / leaked backup | Ciphertext envelopes, wrapped keys, salt, KDF params, **paths, folder names, sizes, mtimes, audit log** | Reduced to offline guessing of the Vault Password against Argon2id. Per-user salt kills rainbow tables and cross-user amortization; `m=64 MiB, t=3` makes GPU/ASIC parallelism memory-bound rather than compute-bound, costing roughly 5–6 orders of magnitude versus a fast hash. A 4-word-plus random passphrase is infeasible; `hunter2` is not — hence the strength meter is a security control, not decoration. |
| Passive network / Funnel MITM | TLS-protected ciphertext | TLS + E2EE. Even a terminating proxy sees only envelopes. |
| Honest-but-curious server operator | Same as stolen disk, plus live metadata: who reads what, when, how often | Phase 1: content is safe, access patterns are not. Phase 6 closes the name leak; access patterns remain. |
| Malicious server serving backdoored JS | **Everything.** | **Unmitigable in a web app — this is the honest limit.** Mitigations are partial: the user self-hosts (operator ≈ user), an installed PWA pins a service worker version, CSP + SRI raise the bar, and the CLI is an independently-installed npm package whose code is not served by the Pi. State this limitation in user-facing docs rather than implying otherwise. |
| XSS in the app | Everything, while unlocked | Non-extractable keys prevent *exfiltration of key material* but not misuse while the page is open. Existing `DOMPurify` sanitization and a strict CSP are load-bearing security controls now, not hygiene. Note `dangerouslySetInnerHTML` is used on rendered markdown. |
| Stolen unlocked laptop | Everything | Auto-lock, non-extractable device key, "forget this device" (deletes the wrap server-side). |
| Stolen `tnk_` API token | Full vault decryption | The token is now a vault-decrypting secret. Revoking the key deletes its wrap, which is instant. Default 90-day expiry already exists. Docs and the issuance UI must be re-worded accordingly. |
| Compromised Google account | Ciphertext + metadata only | The vault password is a genuine second factor for *content*. This is the headline win of separating identity from encryption. |
| **Online password guessing** (new with §8's password login) | — | Per-email and per-IP rate limiting plus `failedAttempts`/`lockedUntil` backoff. None of this exists in the codebase today; the password login is what makes it mandatory. |
| **User enumeration** via the pre-auth salt endpoint | Which emails have accounts | Deterministic decoy salt `HMAC(serverSecret, email)` for unknown emails, so unknown-account and wrong-password are indistinguishable and equally costly. |
| Leaked `authProof` (server logs, terminating proxy) | A password-derived value | HKDF domain separation means `authProof` yields **no information about KEK**. The attacker is reduced to the same offline Argon2id guessing as with `wraps.password`, and the server-side slow hash means the stored value is not directly replayable. |
| **Credential stuffing against a `login-password` account** | Login **and** vault | The one place the design is weaker than Google + separate Vault Password. Mitigated by a strength meter, a reuse warning, and the `separate-password` option (§8). |
| Malicious server substituting a share recipient's public key | Future shares to that user | Out-of-band fingerprint verification. No cryptographic fix exists without a trusted directory. |

**Explicitly out of scope:** traffic analysis and access-pattern leakage; plaintext the user chose to
publish; content sent to Gemini; a compromised client OS or browser; the Phase 1 metadata leak
(filenames, structure, sizes, timestamps) — which is precisely why Phase 6 exists.

---

## 5. Recommended data model

### `<vault>/.vault.json` — new, served by `GET/PUT /api/vault`

```jsonc
{
  "version": 1,
  "rev": 7,                              // compare-and-swap counter
  "gen": 1,                              // current VK generation
  "kdf": { "alg": "argon2id", "m": 65536, "t": 3, "p": 1, "salt": "b64u" },
  "kekSource": "separate-password",       // or "login-password" (§8)
  "enrollment": { "state": "done" },      // "running" during the §7 conversion pass
  "wraps": {
    "password": { "alg": "AES-KW", "ct": "b64u" },
    "recovery": { "alg": "AES-KW", "ct": "b64u", "createdAt": "ISO" },
    "devices": {
      "<deviceId>": {
        "alg": "X25519-HKDF-A256GCM",
        "pub": "b64u", "epk": "b64u", "iv": "b64u", "ct": "b64u",
        "label": "Pixel 9 · Chrome", "kind": "browser" | "api-key",
        "keyId": "<apiKeyId, when kind=api-key>",
        "createdAt": "ISO", "lastSeenAt": "ISO"
      }
    }
  },
  "identity": { "x25519Pub": "b64u", "wrappedPriv": { "iv": "b64u", "ct": "b64u" } }
}
```

### Changes to existing on-disk shapes

| File | Change |
|---|---|
| note `.md` files | body becomes the armored envelope of §2 |
| `.media.json` | each entry gains `{ wrappedKey, noncePrefix, chunkSize, plaintextSize, gen }`; `name` stays plaintext in Phase 1 |
| `.blog.json` | becomes the sole publish-state source; entries gain `publishedCopy` (the `.published/` filename) |
| `.shares.json` | entries gain `sharedCopy` |
| `.users.json` | **unchanged** — no key material here (it has a known lost-update problem; don't add to it) |
| `.auth.json` | new, organizer root — `{ email → { authHash, authAlg, serverSalt, createdAt, failedAttempts, lockedUntil } }` for password accounts (§8). Atomic writes. |
| `.app-state.json`, `.audit.json`, `.recycle.json`, `.order.json` | **unchanged** (paths only, no content) |
| `.published/`, `.shared/` | new plaintext declassification areas |

### New / changed API surface

| Route | Change |
|---|---|
| `GET /api/vault` | new — salt, KDF params, wraps, identity public key, `rev` |
| `PUT /api/vault` | new — CAS on `rev`, atomic tmp+rename write |
| `POST /api/auth/salt` | new, **public** — per-email KDF salt + params, with a decoy salt for unknown emails (§8) |
| `POST /api/auth/register` | new, **public** — creates user + vault + auth record in one call (§8) |
| `PUT /api/auth/password` | new — atomic rewrap of `wraps.password` + rotation of `authProof` (§8) |
| `GET /api/version` | grows `features: ["e2ee-v1"]` so the CLI can detect server capability |
| `GET /api/identity?email=` | new — a user's X25519 public key + fingerprint (Phase 7) |
| `POST /api/grants`, `GET /api/grants` | new (Phase 7) |
| `POST/PUT /api/files` | **remove frontmatter injection** for enveloped content |
| `GET /api/search` | returns `409 vault-encrypted`; CLI switches to local search |
| `POST /api/render` | keep for the public blog/share plaintext area only; vault rendering moves client-side |
| `POST /api/blog/publish` / `unpublish` | take client-supplied plaintext; stop reading/rewriting the note |
| `POST /api/blog/rebuild` | **deleted** (it scans every note's frontmatter) |
| `POST /api/ai/transcribe-image` | takes decrypted bytes instead of a filename |
| `POST /api/media/upload` | accepts opaque ciphertext; HEIC conversion moves client-side |

---

## 6. Implementation plan

New module tree, all client-safe:

```
lib/crypto/
  primitives.ts   argon2id (hash-wasm), hkdf, aesKw wrap/unwrap, aesGcm, x25519 (@noble/curves),
                  randomBytes, b64u, constantTimeEqual, zeroize
  envelope.ts     encodeEnvelope / decodeEnvelope / isEnvelope / canonicalHeader (AAD)
  keyring.ts      the VK singleton, lock/unlock/isUnlocked, subkey derivation, auto-lock timer
  vaultFile.ts    typed GET/PUT of .vault.json with CAS retry
  device.ts       device keypair generation, IndexedDB storage, wrap/unwrap
  recovery.ts     recovery-key generation, base32 grouping, parse/validate
  records.ts      encryptNote / decryptNote  ← the only thing feature code should import
  attachments.ts  chunked encrypt/decrypt, blob-URL cache
```

**New dependencies (two, both small and established):** `hash-wasm` for Argon2id (WebCrypto has no
memory-hard KDF) and `@noble/curves` for X25519 (audited, pure JS, avoids uneven
`crypto.subtle` X25519 support). Everything else — AES-GCM, AES-KW, HKDF, SHA-256, RNG — is
WebCrypto. **No new dependency for the CLI:** `node:crypto` covers X25519 (`diffieHellman`), HKDF,
and AES-GCM, which is exactly why the API-key-as-device design was chosen.

### Phase 0 — Make the server content-agnostic (no crypto yet, ships independently)

- Gate frontmatter injection in `POST`/`PUT /api/files` (`app/api/files/route.ts:123`, `:190`) on
  `!isEnvelope(body)`. Deliberately **not** removed outright: a plaintext vault must keep behaving
  exactly as it does today, or every existing CLI user silently loses the `date`/`source` stamping.
  The envelope's frontmatter shape already makes the current `startsWith('---')` check pass, but
  relying on that coincidence is how a future refactor corrupts a vault — so the check becomes
  explicit. Encrypted vaults get the stamping client-side in `lib/editorMarkdown.ts`, and
  `cli/tinker-api.ts#uploadFile` skips its read-back workaround only for encrypted vaults.
- Move publish state entirely into `.blog.json`; stop `lib/blog.ts` rewriting notes; delete
  `rebuildBlog` and `POST /api/blog/rebuild`.
- Delete the dead `components/Editor/PreviewPane.tsx` (no importers; the only browser caller of
  `/api/render`).
- Add `GET/PUT /api/vault` with CAS + atomic write, reusing the tmp+rename pattern from
  `lib/appState.ts`. Returns 404 when no vault exists.
- Fix the Windows path bug found en route: `app/api/order/route.ts#validateFolderOrder` and
  `app/api/order/pin/route.ts` hardcode `'/'` instead of `path.sep`, so every non-root path 400s on
  win32.

### Phase 1 — Key hierarchy, unlock gate, note content

- `lib/crypto/*` per the tree above, with unit tests as the first tests in this repo (see §7).
- `VaultProvider` + `UnlockGate` in `app/editor/page.tsx`, wrapping `<AppShell/>` and rendering
  before the `activeTabPath` restore. Model the always-mounted, store-driven shape on
  `components/ui/ConflictDialog.tsx`; borrow the modal chrome from `components/ui/NewFolderDialog.tsx`.
  Add `store/vaultStore.ts` (`locked | unlocking | unlocked`, never the key itself).
- Vault creation wizard + show-once recovery key (pattern: `components/settings/ApiKeysModal.tsx`).
- Enrollment wizard per §7: pre-flight checks, resumable stateless conversion pass, recycle-bin
  handling, and the `enrollment.state` transition. Plus the two server-side halves of the state
  machine — `409 vault-encrypted` on a non-envelope write once `state = "done"`, and
  `features: ["e2ee-v1"]` on `GET /api/version` so the CLI can tell what it is talking to.
- "Export a decrypted copy" (client-side `.zip`), which is also the pre-enrollment backup.
- Encrypt/decrypt at exactly six boundaries — everything else is untouched:
  - `hooks/useOpenFile.ts:32` and `:105` (decrypt on read)
  - `hooks/useEditor.ts:25` (encrypt on save)
  - `hooks/useSyncLoop.ts:24` / `:35` / `:58` (decrypt on pull, encrypt on push)
  - `lib/offlineMutations.ts:41` (encrypt queued creates)
  - `lib/aiDockShared.ts:82`, `components/Sidebar/ContextMenu.tsx:311` (encrypt writes)
  - `lib/noteCache.ts` / `lib/docCache.ts` accessors (store envelopes; decrypt in `getNote`,
    `searchNotes`, and before `resolveSync`)
- Move markdown rendering client-side for vault content; keep `lib/markdown.ts` server-side solely
  for the `.published/` and `.shared/` plaintext areas.
- `GET /api/search` → `409 vault-encrypted`. The browser already searches locally via
  `noteCache.searchNotes()`, so **no UI change is needed here**.
- Auto-lock + manual lock in Settings.

### Phase 1.5 — Email + password accounts

Full design and file list in §8. Depends only on Phase 1's `lib/crypto/*` and `.vault.json`;
independent of Phases 2–7, and worth doing early because a password account is encrypted from birth
and so needs no enrollment.

### Phase 2 — Attachments

`lib/crypto/attachments.ts`; encrypt in `hooks/useMediaUpload.ts:37`; blob-URL layer behind
`resolveMediaRefs` in `lib/editorMarkdown.ts:30`; update `ResizableImage.ts`, `AudioBlock.tsx`,
`WysiwygPane.tsx:214`, `MediaCard.tsx:103`; `.media.json` gains wrapped keys; HEIC conversion and
`/api/ai/transcribe-image` move client-side.

### Phase 3 — Devices, recovery, password change, rotation

Device wraps + IndexedDB (bump `lib/db.ts` to `DB_VERSION = 4`, add a `vault` store); device list
with revoke in Settings; QR onboarding with `react-qr-code` (already a dependency); recovery flow;
password change (rewrap only); VK rotation with a resumable progress UI.

### Phase 4 — API key as device, and the CLI

`POST /api/keys` additionally generates an X25519 keypair client-side, wraps VK to it, stores the
wrap in `.vault.json`, and packs the private key into the `tnk_` token (bump `TOKEN_VERSION` to 2 in
`lib/apiKeyToken.ts` / `cli/tinker-api.ts#decodeTinkerToken`). Revoking a key deletes its wrap.
New `cli/crypto.ts` using `node:crypto` only. `sync` keeps its `size` pre-filter via the envelope's
`plen`; `cmdSearch` switches to local search over decrypted content. Re-word the key-issuance UI and
`cli/README.md`: **the token now decrypts your vault.**

### Phase 5 — Declassified publishing

`.published/` and `.shared/` areas; client-side publish/share that uploads plaintext;
re-declassify-on-save for published paths; the "not end-to-end encrypted" notice; fix
`/api/blog/media` to serve only published media.

### Phase 6 — Metadata encryption (design only, not scheduled)

Notes become `<uuid>.tnk` blobs; an encrypted directory index under `VK_idx` holds names, parents and
ordering; rename becomes an index edit with no file move; Padmé-style length padding replaces `plen`;
`.recycle.json` and the audit log switch to record ids (note `fileRecycleName` currently embeds the
original stem, so that leaks even if the JSON is encrypted). This is where the "files are the source
of truth" premise is knowingly traded away, so it stays a separate, explicit decision.

### Phase 7 — Sharing between users

Identity keypairs are already created in Phase 1; this phase adds `GET /api/identity`, `/api/grants`,
fingerprint verification UI, grant-scoped cross-vault reads, and single-note sharing only.

---

## 7. How existing users are taken up

No flag day, and no forced migration. This matters structurally: `.users.json` is an array of
independently-approved users, so **encryption is opt-in per user** and the server must serve
encrypted and plaintext vaults side by side, indefinitely.

### The state machine

| Vault state | Marker | Behaviour |
|---|---|---|
| **Plaintext** (every user today) | no `.vault.json` | Works exactly as it does now. No gate, no prompt, no change. |
| **Enrolling** | `.vault.json` with `enrollment.state = "running"` | Unlock gate active. Reads accept plaintext *and* envelopes. Writes always produce envelopes. Sync loop paused. |
| **Encrypted** | `enrollment.state = "done"` | Reads still accept both (belt and braces). `POST`/`PUT /api/files` **rejects** non-envelope bodies with `409 vault-encrypted`. |

Detection is **per file, not per vault** — `isEnvelope(content)` tests for a `tnk:` header field. A
half-migrated vault is therefore fully usable: every note that has been converted decrypts, every
note that hasn't renders as plaintext. That "read both, write new" property is what makes enrollment
interruptible without ever leaving the vault in a broken state.

The server-side rejection of plaintext writes once `state = "done"` is the important guarantee. It
only inspects whether the body starts with a `tnk:` header — metadata, not content, so it costs no
zero-knowledge — and it is what stops a stale service worker, an old browser tab, or an outdated CLI
from silently dropping a plaintext note into an encrypted vault.

### The enrollment run

```
  Settings → "Encrypt this vault"
        │
        ├─ 1. PRE-FLIGHT (all blocking)
        │     · drain the offline mutation queue (a queued plaintext create must not replay after)
        │     · confirm no other device is mid-enrollment (rev/CAS on .vault.json)
        │     · "Download a decrypted backup" (client-side .zip) or tick
        │       "I have a backup"  ─── recommend: tinkernote sync ./notes-backup
        │     · list published posts + share links  → will get plaintext public copies (Phase 5)
        │     · list existing API keys → these can no longer read your notes; re-mint after
        │
        ├─ 2. CREATE VAULT   salt · VK · wraps.password · recovery key (shown once) · identity kp
        │                    · this device's wrap  →  PUT /api/vault (state = "running")
        │
        ├─ 3. CONVERT  (sync loop paused; 4–8 requests in flight; resumable)
        │     for each note whose content is not already an envelope:
        │         GET plaintext → encrypt → PUT envelope (preserving mtime)
        │     then: encrypt the recycle bin, or purge it (see residue below)
        │
        └─ 4. FINALISE  PUT /api/vault (state = "done") → server starts rejecting plaintext writes
```

Resumability is **stateless**: there is no cursor to corrupt: "what still needs encrypting?" is
answered by re-scanning for files without a `tnk:` header. Close the tab mid-run, come back, and it
picks up where it left off. Re-running it on a finished vault is a no-op.

Scale: one `GET` + one `PUT` per note. A 5,000-note vault is ~10,000 requests, a few minutes at
modest concurrency. Per-write `invalidateCache()` is not a problem here because enrollment never
re-reads the tree mid-run, so the tree is rebuilt once at the end rather than 5,000 times.

### Plaintext residue — the part that is usually glossed over

Encrypting the notes does not retroactively unpublish the plaintext that already existed. For an
existing user, these must be dealt with explicitly:

| Residue | Disposition |
|---|---|
| `.recycle/` — deleted notes, **plaintext, no expiry, no size cap** | Enrollment encrypts every entry, or offers to purge the bin. Note `fileRecycleName` embeds the original stem, so the on-disk name leaks the title regardless (Phase 6 fixes that). |
| `.media/` — all existing attachments | Plaintext until Phase 2 runs its own attachment enrollment pass. Say so; don't imply otherwise. |
| `.published/`, `.shared/` | Plaintext **by design** and by the user's explicit choice. |
| `.audit.json`, `.app-state.json`, `.order.json` | Paths only, never content. Unchanged. |
| **Freed disk blocks on the Pi** | Overwriting a file in place does not erase the old plaintext from the underlying storage — on flash with wear levelling, or on a copy-on-write filesystem, the pre-encryption bytes can survive in unallocated space and are forensically recoverable. |

That last row is the honest limit of retrofitting encryption onto an existing vault: **E2EE protects
content from the moment of enrollment forward.** A disk imaged after enrollment may still yield
yesterday's plaintext. The only complete remedies are a fresh vault (enroll, verify, then delete and
re-create the vault directory) or full-disk encryption on the Pi. This belongs in the enrollment
wizard's text, not in a footnote.

### What breaks for an existing user, and what doesn't

**Unaffected:** the file tree, folder structure, ordering, pinning, recents, the recycle bin's
mechanics, rename, move, copy, drag-and-drop, sort views, the audit log, offline sync semantics
(`dirty` still beats mtime), and content search — which already runs client-side over IndexedDB via
`noteCache.searchNotes()`, so it needs no UI change at all.

**Requires action from the user:**

- **Existing API keys stop being able to read notes.** A pre-E2EE key record holds only an Ed25519
  *public* key; there is no X25519 public key to wrap VK to, and the server cannot invent one. (Both
  live on Curve25519 and a conversion exists in principle, but reusing one seed across two primitives
  is a footgun, and the server doesn't hold the private half anyway.) So existing keys must be
  **re-minted** after enrollment. The wizard lists them by label so nobody discovers this from a
  broken cron job.
- **The CLI must be updated** (`@msareen/tinker-note-cli` ≥ the Phase 4 release). An old CLI against
  an encrypted vault gets `409 vault-encrypted` on writes and an armored envelope from `cat`. To make
  that diagnosable rather than mysterious, `GET /api/version` grows a `features: ["e2ee-v1"]` array
  (the CLI already probes that endpoint for `whoami`), and the 409 body carries
  `{ error: "vault-encrypted", minCliVersion: "…" }`.
- **`sync` after enrollment behaves correctly for a non-obvious reason.** Enrollment rewrites every
  note, so every remote mtime moves. A mtime-based sync would see a vault-wide conflict. Because
  `sync` settles candidates on **content, not mtime**, and the new CLI compares *decrypted* content,
  every file resolves as `touch`/`identical` — a timestamp correction with no transfer. The
  recommended order is still: `tinkernote sync ./backup` → enrol → upgrade CLI → re-mint the key →
  sync again.
- **Published posts and share links** need their plaintext public copies created. Enrollment does
  this automatically, which means **Phase 5 must ship before enrollment is offered to a user with a
  non-empty `.blog.json` or `.shares.json`.** Until then, enrollment is offered only to users with
  nothing published.

### The escape hatch

An irreversible one-way door on somebody's only copy of their notes is a bad product, regardless of
how good the cryptography is. Two ways out, both client-side:

- **Export a decrypted copy** — download a `.zip` of plaintext notes. Ships in Phase 1, and doubles
  as the pre-enrollment backup.
- **Disable encryption** — reverse enrollment: decrypt every note in place, delete `.vault.json`.
  Ships in Phase 3. The residue caveat applies in reverse, and the UI says so.

### Sequencing note for installs without Google (historical — `AUTH_DISABLED` has since been removed)

The local-only user (`local@localhost`, bootstrapped by `bootstrapLocalUser()`) has no identity layer
at all, so the Vault Password becomes the *only* secret protecting the vault — and there is no OAuth
account to fall back on. Enrollment should point this out and be more insistent about the recovery
key there than anywhere else.

---

## 8. Email + password accounts (non-Google login)

Today the only identity provider is Google (`lib/auth.ts`, Google provider + JWT strategy). Adding a
first-party email/password account raises a question the Google path never had to answer: the server
must verify a password, but the vault password must never reach the server. Using one password for
both is possible — and gives password users a *better* unlock experience than Google users — provided
the password is split locally into two cryptographically independent values.

### One password, two independent derivations

```
                        Vault / account password  (never transmitted, never stored)
                                    │
                          per-user salt (public)
                                    ▼
                    Argon2id  m=64 MiB, t=3, p=1 → MK (32B)       ← client-side only
                                    │
                    ┌───────────────┴───────────────┐
                    ▼                               ▼
      HKDF(MK, "tnk.v1.kek")            HKDF(MK, "tnk.v1.auth")
                    │                               │
                  KEK                          authProof
          stays on the device            sent to the server on login
                    │                               │
          unwraps wraps.password       server stores argon2id(authProof, serverSalt)
                    ▼
                   VK
```

The security property that makes this safe: **HKDF-Expand with different `info` labels produces
independent outputs.** A server (or a TLS-terminating proxy, or a leaked log) that holds `authProof`
cannot compute `KEK` from it — that would require inverting HKDF to recover `MK`. So the server
verifies the password without ever being able to derive the key that decrypts the vault.

`authProof` is still *password-derived*, so a stolen `.auth.json` permits offline guessing — but the
guesser must pay the full Argon2id cost per candidate, which is exactly the same wall as attacking
`wraps.password`. The server-side `argon2id(authProof, serverSalt)` is cheap insurance on top, so a
database leak does not hand out a directly replayable credential.

**Considered and rejected for v1: an augmented PAKE (OPAQUE / SRP).** It is the theoretically better
answer — the server would never see any password-derived value at all. Rejected because there is no
mature, dependency-light JS implementation, and because in a web app the malicious-server threat
(§4) already dominates: a server that wants your password can simply serve modified JavaScript. The
HKDF-split design above is what Bitwarden and Proton ship in practice.

### Registration

```
  /register  (client does everything before the first request)
      salt = random(16)
      MK = Argon2id(password, salt)  →  KEK, authProof
      VK = random(32)  ·  wraps.password = AES-KW(KEK_wrap, VK)
      recoveryKey → shown once → wraps.recovery
      identity X25519 keypair → wrappedPriv
      this device's X25519 keypair → wraps.devices[…]
            │
            ▼
  POST /api/auth/register  { email, displayName, folderName, authProof,
                             kdf: {salt, m, t, p}, wraps, identity }
            │
            ├─ creates the .users.json entry (approval: "pending", as Google signup does)
            ├─ creates the vault directory and writes .vault.json  (state = "done")
            └─ creates the .auth.json record
```

The payoff: **a password account is encrypted from birth.** It never has a plaintext phase, so it
never needs the §7 enrollment pass. That makes the password path the cleanest on-ramp in the product,
and the one to point new users at.

One contained change to existing behaviour: `POST /api/signup` today only *reserves* `folderName` and
leaves directory creation to admin approval (`ensureUserVaultDir`). Registration must create the
directory up front so `.vault.json` has somewhere to live. Consequence: a pending or rejected signup
leaves an empty vault directory behind, so admin *reject* should remove it when empty.

### Login, and why it unlocks in one step

```
  1. POST /api/auth/salt { email }   →  { salt, kdf params }      ← unauthenticated
  2. client: MK = Argon2id(password, salt)  →  KEK, authProof
  3. signIn('credentials', { email, authProof })  →  next-auth JWT session cookie
  4. client ALREADY holds KEK  →  GET /api/vault  →  unwrap  →  VK
  5. router.push('/editor')   — the unlock gate never appears
```

A Google user needs two secrets and therefore two prompts (sign-in, then Vault Password). A password
user types one password once and lands in an unlocked vault. Step 4 happens on the login page, with
the key handed to the `lib/crypto/keyring.ts` singleton and a *client-side* navigation to `/editor`
so module state survives. If anything forces a full page load, the keyring is empty and the user sees
the ordinary unlock gate — a graceful degradation, not a failure.

Implementation notes:

- **next-auth Credentials provider** added to `authOptions` in `lib/auth.ts`. It requires the JWT
  session strategy, which this app already uses. `authorize({ email, authProof })` verifies against
  `.auth.json` and returns the user; the existing `signIn` approval gate and `jwt`/`session`
  callbacks then apply unchanged, so both providers converge on the same session shape.
- **The salt endpoint is a user-enumeration oracle** unless handled. For an unknown email it must
  return a deterministic decoy: `salt = HMAC-SHA256(serverSecret, email)` with the standard KDF
  params, so "no such account" is indistinguishable from "wrong password" and both cost the same.
- **Rate limiting and lockout do not exist anywhere in this codebase today, and this is the feature
  that makes them mandatory** — a password login is the first endpoint where online guessing is
  possible at all. Add `lib/rateLimit.ts` (per-email and per-IP), plus `failedAttempts` /
  `lockedUntil` on the `.auth.json` record with exponential backoff.
- `proxy.ts` must whitelist `/register`, `POST /api/auth/salt` and `POST /api/auth/register` as public.

### Keeping login and vault passwords separable

The vault layer does not care where `KEK` comes from, so one field in `.vault.json` records it:

```jsonc
"kekSource": "login-password" | "separate-password"
```

- `login-password` (default for password accounts) — one password, one prompt, as above.
- `separate-password` — the login password authenticates; a different Vault Password derives `KEK`.
  Two prompts, and the vault survives a compromise of the login credential.
- Google accounts are simply always `separate-password`. **Both identity paths reuse the same key
  hierarchy and the same `wraps.password` slot**, which is why this costs one enum field rather than
  a second code path.

Account linking falls out of the same field: a Google user can add a password login and choose
whether it becomes the vault password (re-wrap `wraps.password` under the new KEK) or stays separate
(store `authProof` only, leave the wraps untouched). A password user can link Google for convenience
with no crypto change at all.

### Password change and recovery for password accounts

Password change now has to move the login credential and the key wrap **together**:

```
  old password → MK_old → authProof_old (authenticates the change) + KEK_old → unwrap VK
  new password + NEW salt → MK_new → authProof_new + KEK_new → rewrap VK
  PUT /api/auth/password { authProofOld, authProofNew, kdf.salt, wraps.password, rev }
```

Still a **rewrap, not a re-encrypt** — no note is touched. But the two writes must be atomic: update
`.vault.json` first (tmp + rename, CAS on `rev`), then `.auth.json`; roll back `.vault.json` if the
second write fails. The failure modes are asymmetric and both bad — a stale wrap means you log in to
an undecryptable vault (recoverable with the recovery key), while a stale `authProof` means you
cannot log in at all (not recoverable without an admin). Write a focused test for each.

Recovery has an important asymmetry worth stating plainly:

| | Google account | Password account (`login-password`) |
|---|---|---|
| Forgot the vault password | Still signed in; vault locked | Locked out of **both** login and vault |
| Recovery path | Recovery key → new vault password | Recovery key → unwrap VK → set a new password, which rewrites **both** `authProof` and `wraps.password` |
| Server-side reset possible? | n/a | The server *can* reset the login credential — but that yields an account full of **undecryptable** notes |

So the recovery key becomes full account recovery for password users, which is a genuinely clean
outcome. The corollary is that an email-based "forgot password" link **must not** be offered in v1:
restoring login without restoring the key would hand someone a working account and unreadable notes,
which reads as data loss no matter how it is worded. Recovery key only, and the registration flow
must therefore be insistent about recording it — for a password account it is the *only* fallback.

### The honest trade-off

Sharing one password between login and vault is **strictly weaker** than the Google + separate
Vault Password combination: a compromised Google account still cannot read a Google user's vault,
whereas a credential-stuffed password account loses everything at once. Mitigations are a strength
meter (a security control here, not decoration), a "don't reuse this password" warning at
registration, and offering `separate-password` to anyone who wants the isolation. Say this in the
docs rather than implying the two options are equivalent.

### Where this lands in the sequence

**Phase 1.5 — Email + password accounts**, after Phase 1 (which builds `lib/crypto/*`, the keyring
and `.vault.json`) and independent of Phases 2–7:

- `.auth.json` at the organizer root: `{ email → { authHash, authAlg, serverSalt, createdAt,
  failedAttempts, lockedUntil } }`. Atomic tmp+rename writes — do **not** put credentials in
  `.users.json`, which has a known lost-update problem.
- `POST /api/auth/salt`, `POST /api/auth/register`, `PUT /api/auth/password`; Credentials provider in
  `lib/auth.ts`; `lib/rateLimit.ts`.
- `app/register/page.tsx`, and a password form on `app/login/page.tsx` alongside the existing Google
  button.
- `kekSource` in `.vault.json`; account linking in Settings.
- `scripts/setup-env.js` gains a prompt for enabling password accounts, and the Google client
  id/secret become optional when password login is on (today `AUTH_DISABLED` is derived from their
  absence, which would otherwise disable auth entirely for a password-only install).

---

## 9. Verification

There is no test runner today, so Phase 1 introduces one (`bun test`) — the crypto layer is the one
part of this codebase where "it seemed to work in the UI" is not an acceptable standard.

**Unit (`lib/crypto/`)**
- Known-answer tests: Argon2id against RFC 9106 vectors; HKDF against RFC 5869; AES-KW against
  RFC 3394. Catching a KDF parameter mistake here is the difference between a strong vault and a
  weak one.
- Round-trip: `encryptNote` → `decryptNote` over empty, ASCII, emoji, CRLF, 1 MB, and
  frontmatter-bearing content.
- Tamper detection: flip a ciphertext byte, a nonce byte, and each header field (`id`, `gen`,
  `plen`) → every case must throw, never return garbage.
- Wrong password, wrong device key, wrong recovery key → clean failure, no partial state.
- Attachment chunking: exact-multiple and ragged final chunk; dropping the last chunk must fail
  authentication; a mid-file byte range must decrypt correctly.

**Integration, against a throwaway vault** — never the live one. Per CLAUDE.md, a second checkout's
`.env.local` is silently overridden by a globally-exported `ORGANIZER_DIR`, so use:
```bash
env ORGANIZER_DIR=/tmp/test-vault bun run dev --port 3097
```

1. Seed a plaintext vault (nested folders, an image, a published post, a share link, a deleted note
   in the recycle bin). Create a vault, run enrollment, confirm every note on disk now begins with
   `tnk: 1` and that `grep -ri "<a known phrase>" /tmp/test-vault` returns **nothing** outside
   `.published/`, `.shared/` and `.media/`.
1b. **Mixed-state migration.** Kill the tab halfway through enrollment. Confirm the app still opens,
   converted notes decrypt, unconverted notes render as plaintext, and resuming finishes the job
   without touching what was already done. Re-run enrollment on a finished vault → no-op.
1c. **Plaintext-write rejection.** With `state = "done"`, `PUT /api/files` a plaintext body directly
   (curl with a valid session) → `409 vault-encrypted`. Then set `state = "running"` and confirm it
   is accepted again.
1d. **A second, still-plaintext user** in the same `.users.json` is completely unaffected: no gate,
   no prompt, reads and writes plaintext as before.
1e. **Export / disable.** Export the decrypted `.zip` and diff it against the pre-enrollment backup —
   byte-identical. Then run "Disable encryption" and confirm `.vault.json` is gone and every note is
   plaintext again.
2. Edit, save, reload: content survives. `Ctrl+S`, the 30 s debounce and the 60 s interval all
   produce valid envelopes.
3. Lock and reload: the gate appears, the tree still renders (paths are plaintext by design), no
   note body is readable until unlock.
4. Wrong password → clear error, no lockout, no state change.
5. Offline: kill the server, edit two notes, create one, delete one, rename one; restore the server;
   confirm the mutation queue drains in order and nothing in IndexedDB holds plaintext (inspect via
   DevTools → Application → IndexedDB).
6. Conflict: edit the same note in two browsers, confirm `ConflictDialog` shows **decrypted** text on
   both sides — the regression most likely to slip through, since comparing ciphertext makes every
   save look like a conflict.
7. Search: content search still finds a phrase; `GET /api/search` returns 409.
8. Second device: unlock with the password, trust the device, reload → silent unlock. Revoke it from
   device one → reload prompts for the password again.
9. Recovery: wipe site data, recover with the recovery key, set a new password, confirm the vault
   opens and **no note was rewritten** (`mtime`s unchanged — this is the proof that password change
   is a rewrap, not a re-encrypt).
10. Rotation: rotate VK, confirm every `gen` bumps, note `mtime`s change but ciphertext bodies are
    byte-identical, and the vault still opens on every device.
11. CLI (`cd cli && npm install && npm run build`): re-mint the API key, then `whoami`, `ls`,
    `cat` (decrypts), `write` (encrypts), `search` (local), then a full `sync` round-trip against a
    local folder. Verify a `touch`-only case and a genuine conflict. Then verify a **revoked** key
    can no longer decrypt.
11b. **The upgrade path in order**: with the *pre-E2EE* published CLI and a pre-E2EE key, confirm
    `sync ./backup` works against the still-plaintext vault; enrol; confirm the old CLI now fails
    with a legible `409 vault-encrypted` rather than writing garbage; upgrade, re-mint, and confirm
    the first post-enrollment `sync` reports every file as `touch`/`identical` (**not** a vault-wide
    conflict) and that the local backup folder is unchanged plaintext.
12. Publish: publish a note, load `/blog/<slug>/<post>` while signed out (renders), edit the note,
    confirm the public copy refreshes on save, unpublish, confirm `.published/<slug>.md` is gone
    from disk and the URL 404s.
13. Attachments: upload an image and an audio file, confirm `.media/` bytes are not a valid
    image/audio file, that both render in the editor, and that audio **seeking** still works
    (the Range-over-chunks path).
14. `bun run build` passes and the PWA still installs; confirm `/api/*` stays `NetworkOnly` so no
    ciphertext or plaintext lands in Cache Storage.

**Password accounts (§8)**

15. Register with email + password. Confirm in DevTools' network panel that **no request body ever
    contains the password** — only `authProof` — and that the vault is encrypted from the first note,
    with no enrollment step offered.
16. Log out, log in: one password entry lands in an unlocked vault with no second prompt. Then force
    a full page reload and confirm the unlock gate appears and accepts the same password (the
    graceful-degradation path).
17. Wrong password → same error, and the **same response time**, as an email with no account. Confirm
    the decoy salt makes the two indistinguishable, then trip the lockout and confirm backoff.
18. Change the password. Confirm both login and unlock work afterwards, and that **no note `mtime`
    changed** — the proof it was a rewrap. Then simulate a failure between the two writes and confirm
    the `.vault.json` rollback leaves a still-loginable, still-decryptable account.
19. Recovery on a password account: recovery key → set a new password → confirm it now works for
    *both* login and unlock.
20. `separate-password` mode: switch a password account to it, confirm login and unlock take different
    passwords. And on a Google account, link a password login both ways (as vault password, and
    separate) and confirm the vault still opens.
21. Mixed estate sanity check: one Google+encrypted user, one password+encrypted user, and one
    Google+plaintext user in the same `.users.json` — all three work, and none can see another's vault.
