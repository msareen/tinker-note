# Zero-Knowledge End-to-End Encrypted Vault

Design and build tracker for tinker-note's E2EE vault feature. The full original design
(context, key hierarchy diagrams, threat model, data model, verification plan) lives in
`design.md` in this folder — a straight copy of the plan as approved, kept unedited as the
reference. **This README and the per-phase files are the living status tracker**; update them
as work lands, don't edit `design.md`.

## What this is

The server (a self-hosted Next.js app, typically on a Raspberry Pi reachable over Tailscale
Funnel) must never hold enough information to decrypt a note. Identity (Google OAuth, or a
first-party email/password account) stays separate from a Vault Password that only the client
ever sees. All key derivation and decryption happen client-side; a stolen server disk reduces
an attacker to offline guessing against Argon2id.

Encryption is **opt-in per user and reversible** — a vault with no `.vault.json` behaves exactly
as the app always has.

## Status at a glance

| Phase | What it is | Status |
|---|---|---|
| [Phase 0](phase-0-server-content-agnostic.md) | Make the server content-agnostic (no crypto yet) | ✅ Complete |
| [Phase 1](phase-1-key-hierarchy-and-unlock.md) | Key hierarchy, unlock gate, note content encryption | ✅ Complete (enrollment wizard for *existing* plaintext vaults landed in Phase 3.6) |
| [Phase 1.5](phase-1.5-password-accounts.md) | Email + password accounts | ✅ Complete (account linking UI deferred) |
| [Phase 2](phase-2-attachments.md) | Attachment (image/audio/video) encryption | ✅ Complete (AI image transcription + HEIC-for-encrypted deferred, documented gaps) |
| [Phase 3](phase-3-devices-recovery-rotation.md) | Devices, recovery, password change, VK rotation | ✅ Complete ("Disable encryption" landed in Phase 3.6; the login-password recovery gap closed in Phase 3.5) |
| [Phase 3.5](phase-3.5-login-password-recovery.md) | Recovery key resets the login credential (closes Phase 3's login-password gap) | ✅ Complete, live-verified (the Settings password-change regression check was not re-run live — see phase file) |
| [Phase 3.6](phase-3.6-enrollment-and-disable.md) | Encrypt existing notes (enrollment wizard) and Disable encryption | ✅ Complete, live-verified (UI typechecked and built but not clicked through in a browser — see phase file) |
| [Phase 3.7](phase-3.7-server-managed-encryption.md) | Server-managed encryption mode (server holds a wrap of the same Vault Key: server unlock, search, admin reset) and an opt-in remote MCP at `/mcp` run by the CLI as a service; plus prerequisite fixes for stale-vault writes | 🔨 Built, verified locally (branch `feature/server-managed-encryption`) |
| [Phase 3.8](phase-3.8-password-pepper.md) | Password pepper: an OPRF round trip mixes a per-user server secret into the password derivation, so a stolen `.vault.json` or `.auth.json` can't be used to guess passwords offline | 📝 Planned |
| [Phase 4](phase-4-cli-api-key-device.md) | API key as device, CLI decrypt support | ✅ Complete, live-verified (upgrade-path ordering item 11b and the `plen` size pre-filter deferred — see phase file) |
| [Phase 5](phase-5-declassified-publishing.md) | Declassified publishing (blog/share) | ✅ Complete, live-verified (both plaintext and encrypted vaults) |
| [Phase 6](phase-6-metadata-encryption.md) | Metadata (filename/structure) encryption | 🛑 Not building — explicit decision, not just unscheduled. See phase file. |
| [Phase 7](phase-7-sharing.md) | Sharing notes between users | 🛑 Not building — explicit decision. **Does not exist today**: the only sharing mechanism is Phase 5's public link sharing (a plaintext, unauthenticated, non-E2EE copy) — there is no way to share a note with one specific other user while keeping it encrypted for everyone else. See phase file. |

Each phase file below has: the original plan text for that phase's scope, then a **Status**
section naming exactly which files implement it, what was verified and how, and what — if
anything — was explicitly deferred and why.

## Verification discipline used throughout

Every phase that's marked complete was verified the same way, not just typechecked:
1. `bunx tsc --noEmit` clean
2. `bun test` — full suite, not just new tests
3. `bun run build` (production build succeeds; `public/manifest.json`'s build-time touch is
   reverted afterward to keep the git diff clean — it's an unrelated customization-script side
   effect)
4. A live end-to-end run against a **throwaway** dev server (`ORGANIZER_DIR` pointed at a fresh
   temp directory, never the real vault — see the root `AGENTS.md`'s warning about
   `ORGANIZER_DIR` precedence), exercising the real HTTP routes and real crypto, with the
   on-disk bytes inspected directly to confirm ciphertext, not just "the API returned 200"
5. Cross-platform care: no hardcoded `/tmp/...` or `C:\...` paths anywhere, including verification
   scripts — always `path.join`/`os.tmpdir()`/`process.env.ORGANIZER_DIR` derived. tinker-note
   supports both Windows and Linux hosts.

## Where the crypto actually lives

```
lib/crypto/
  envelope.ts       on-disk envelope format: encode/decode/isEnvelope/canonicalHeader (AAD)
  primitives.ts      Argon2id, HKDF, AES-KW, AES-GCM, X25519, random bytes, base64url, zeroize
  records.ts         encryptNote / decryptNote (stateless — takes VK_wrap bytes directly)
  recordIds.ts       stable per-path envelope id tracking across saves/renames
  recovery.ts        recovery-key generation, base32 grouping, parse/validate
  attachments.ts     chunked (64 KiB) AES-256-GCM for media, Range-friendly
  mediaBlobCache.ts  decrypt-and-cache layer producing blob: URLs for <img>/<audio>/<video>
  keyring.ts         the session singleton — the only place the Vault Key lives in memory
  vaultFile.ts       client-side GET/PUT /api/vault with CAS retry
  device.ts          device keypair + IndexedDB storage
  devicePairing.ts   manual device-pairing code encode/decode (copy/paste, QR-displayed)
```

Server side: `lib/vaultStore.ts` (`.vault.json`), `lib/authStore.ts` (`.auth.json`,
password accounts), `lib/rateLimit.ts`, `app/api/vault/`, `app/api/auth/{salt,register,password}/`.

See the root `AGENTS.md`'s "End-to-end encryption" section for the authoritative, continuously
updated description of exactly what's built — this tracker points at it rather than duplicating
it, since AGENTS.md is what gets read automatically every session.
