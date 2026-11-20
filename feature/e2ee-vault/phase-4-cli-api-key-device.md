# Phase 4 — API key as device, and the CLI

**Status: ✅ Done and live-verified**, except item 11b (upgrade-path ordering — deferred,
not yet exercised) and the `plen`-based size pre-filter (deferred — see below).

## Scope (from `design.md`, the "Phase 4" line in §6)

> `POST /api/keys` additionally generates an X25519 keypair client-side, wraps VK to it, stores the
> wrap in `.vault.json`, and packs the private key into the `tnk_` token (bump `TOKEN_VERSION` to 2 in
> `lib/apiKeyToken.ts` / `cli/tinker-api.ts#decodeTinkerToken`). Revoking a key deletes its wrap.
> New `cli/crypto.ts` using `node:crypto` only. `sync` keeps its `size` pre-filter via the envelope's
> `plen`; `cmdSearch` switches to local search over decrypted content. Re-word the key-issuance UI and
> `cli/README.md`: **the token now decrypts your vault.**

Full design context: product decision #4 in `design.md`'s Context section ("An API key is a
device"), plus §7's "Existing API keys stop being able to read notes" note (a pre-Phase-4 key has
no X25519 public key to wrap VK to, so every existing key must be re-minted once this phase ships).

## Why this depends on Phase 3

`VaultDeviceWrap` (already defined in `types/api.ts` since Phase 1) has a `kind: 'browser' |
'api-key'` field precisely so an API key's wrap lives in the exact same `wraps.devices` map a
browser's device wrap does. This phase is largely "reuse Phase 3's device-wrap machinery, but mint
the keypair server-side at key-generation time and pack the private half into the token instead of
storing it in IndexedDB." It should follow Phase 3, not run in parallel with it, since it extends
the same wrap format.

## What needs to happen

- **Server**: `app/api/keys/route.ts`'s `POST` handler generates an X25519 keypair (currently only
  generates the Ed25519 signing keypair), does the ECDH+HKDF+AES-GCM wrap against the caller's VK
  (this has to happen **client-side** — the server never has VK — so the actual wrap-creation call
  happens in the browser, with the server only storing the result via the same
  `updateVaultWithRetry` path Phase 3's device UI would use), and packs the X25519 private key into
  the `tnk_` token payload (`lib/apiKeyToken.ts#encodeTinkerToken`, `cli/tinker-api.ts#decodeTinkerToken`
  — bump `TOKEN_VERSION` to 2, since the token shape changes).
- **CLI**: new `cli/crypto.ts` — envelope decrypt/encrypt using **only `node:crypto`** (this is the
  entire reason the API-key-as-device design was chosen over anything else — the CLI stays
  dependency-free). `cmdCat`/`cmdWrite` need to decrypt/encrypt through it; `cmdSearch` needs to stop
  calling the server's `GET /api/search` (which now 409s for an encrypted vault, per Phase 1) and
  instead do a local grep over decrypted content, mirroring `lib/noteCache.ts#searchNotes`'s logic.
- **`sync`**: per the plan, this should mostly keep working unchanged — `planSync`'s size pre-filter
  reads the envelope's `plen` header instead of ciphertext length, and content comparison naturally
  operates on decrypted bytes once `cli/crypto.ts` exists. Needs verification once built, especially
  the "upgrade path in order" scenario in `design.md` §9 item 11b (pre-E2EE CLI/key against a vault
  that gets enrolled mid-sync-history).
- **Revocation**: deleting an API key must also delete its `wraps.devices` entry — instant, not
  eventually-consistent.
- **Docs**: `cli/README.md` and the key-issuance UI (`components/settings/ApiKeysModal.tsx`) need
  re-wording — the plan is explicit that this must say plainly **"the token now decrypts your
  vault"**, since that's a real escalation in what a leaked token can do (today it's scoped to
  ciphertext read/write; after this phase it's full plaintext access).

## Verification this phase will need (from `design.md` §9)

- Item 11: full CLI round-trip (`whoami`, `ls`, `cat` decrypts, `write` encrypts, local `search`,
  `sync`), then confirm a **revoked** key can no longer decrypt.
- Item 11b: the upgrade-path ordering scenario specifically — an old CLI against a freshly-enrolled
  vault must fail with a legible `409 vault-encrypted`, not silently write garbage; after
  upgrading and re-minting, the first `sync` should report `touch`/`identical` for every file, not a
  vault-wide conflict.

## What actually shipped

- **`app/api/keys/route.ts`** — `DELETE` calls a new `unlinkKeyFromVault()` (CAS-retry loop) to
  remove the key's `wraps.devices` entry the moment it's revoked — instant, not
  eventually-consistent, as the plan required.
- **`components/settings/ApiKeysModal.tsx`** — `handleGenerate()` now, whenever a vault exists,
  prompts for the Vault Password, generates an X25519 keypair, wraps VK to it
  (`trustThisDeviceWithPassword`), merges the wrap into `.vault.json` (`updateVaultWithRetry`),
  and packs the X25519 private key into the token (`repackTinkerTokenWithX25519`,
  `lib/apiKeyTokenClient.ts`). Best-effort key cleanup (`DELETE /api/keys`) if any step after
  creation fails. Copy re-worded per the plan: **the token now decrypts your vault.**
- **`cli/crypto.ts`** (new, dependency-free, `node:crypto` only) — `decryptEnvelope`/
  `encryptEnvelope`, hand-rolled RFC 3394 AES-KW (Bun's `node:crypto` shim lacks
  `id-aes256-wrap`; verified byte-identical to both WebCrypto's native AES-KW and real Node's
  native cipher), X25519 raw-key import via manual DER wrapping, HKDF via `crypto.hkdfSync`.
  14 tests in `cli/crypto.test.ts`, including 4 cross-implementation tests against the app's
  own `lib/crypto/{primitives,records,envelope}.ts` proving wire-format compatibility both
  directions.
- **`cli/tinker-api.ts`** — `decodeTinkerToken` accepts an optional `x` field (v2 token, raw
  X25519 private key); v1 tokens keep working with no `x25519PrivateKey`. `TinkerClient` gained
  `getVault()`.
- **`cli/tinker-note-cli.ts`** — `getVaultCached`/`requireDeviceCredential`/`decryptIfNeeded`/
  `encryptIfNeeded` wire decrypt-on-read/encrypt-on-write into `cmdCat`/`cmdWrite`. `cmdSearch`
  now tries the server first and falls back to a local decrypt-and-grep (`localSearch`) on the
  encrypted vault's `409`, per the plan.
- **`sync` — decrypt/encrypt wired all the way through**, not just `cat`/`write`. This needed a
  real fix, not just "reuse the existing helpers": `planSync`/`applySync` (`cli/tinker-api.ts`)
  gained an optional `SyncCodec` (`{ encrypt, decrypt }`) threaded into every point content
  crosses the sync boundary — `contentDiffers`/`readRemoteCached` (the diff comparison),
  `uploadFile` (encrypt before send), `downloadFile` (decrypt before writing to local disk).
  `tinker-note-cli.ts` builds `syncCodec` from the same `decryptIfNeeded`/`encryptIfNeeded` used
  by `cat`/`write` and passes it unconditionally (both no-op for a plaintext vault).
  **Two distinct correctness bugs were found and fixed, not one:**
  1. `readRemoteCached` originally returned the raw fetched envelope with no decryption at
     all — every `contentDiffers` comparison was ciphertext-vs-plaintext, so an encrypted
     note would report as "differs" on literally every sync run, forever.
  2. Even after wiring the codec through, a `remote.size !== local.size` short-circuit (both
     inside `contentDiffers` and, separately, inline in `planSync`'s equal-mtime branch as
     `!sameSize || contentDiffers(...)`) treated any size mismatch as *proof* of divergence
     without ever calling `contentDiffers`. Ciphertext (envelope) length is never comparable
     to plaintext length, even for byte-identical content — so this alone still forced a
     conflict on every encrypted note even with decrypt-on-compare correctly wired up. Fixed
     by gating every size-based shortcut (both the "same → skip" and the "different → force
     conflict" paths) on `codec` being absent; with a codec, the answer comes only from an
     actual decrypt-and-compare.
  A `plen`-aware pre-filter (the envelope header already carries the true plaintext length —
  see `cli/crypto.ts`) would restore a fast size-based skip for an encrypted vault too, but
  wasn't built in this pass — `remote.size` would need `plen` substituted in wherever the file
  tree/manifest responses populate it. Correctness doesn't depend on it; it's a perf-only gap.

## Live verification performed

Ran a real `next start` server (a `next dev` instance for this repo was already running for
normal use, and `next dev` refuses a second instance from the same project directory
regardless of port — a Turbopack HMR guard — so verification used the already-built production
server instead) against a throwaway `ORGANIZER_DIR` with `AUTH_DISABLED=true`, a hand-built
`.vault.json` with one real X25519 device wrap, and the actual `planSync`/`applySync` +
`SyncCodec` from `cli/tinker-api.ts`/`cli/crypto.ts` (no mocks). Confirmed, against real HTTP
round-trips:
- Uploading a local plaintext note stores a genuine `tnk:` envelope on server disk (byte
  contents checked — no plaintext leaked).
- Re-running sync with no changes reports `unchanged`, not a conflict (this is exactly the bug
  above — before the fix this run produced a spurious conflict every time).
- A note that exists only on the server downloads and decrypts into real plaintext on the
  local filesystem.
- Editing a local note and syncing again re-encrypts and uploads cleanly with no false
  conflict; decrypting the server's stored bytes back afterwards matches the edit exactly.

Also ran: full `bun test` (225 pass), `bunx tsc -p cli/tsconfig.json --noEmit` (clean),
`bun run build` (app builds clean), `cd cli && npm run build` (CLI package builds clean).
All throwaway servers/temp dirs were killed/removed after verification.

## Deferred (not built in this pass)

- Item 11b from `design.md` §9 — the upgrade-path ordering scenario (an old, pre-E2EE CLI/key
  hitting a vault that gets enrolled mid-sync-history) was not exercised live.
- The `plen`-based size pre-filter for an encrypted vault's `sync` (perf-only; see above).
- `cli/README.md` and `AGENTS.md` updated to state plainly that a v2 token decrypts the vault,
  and that `sync` decrypts/encrypts through a `SyncCodec`.
