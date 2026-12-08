# Phase 3.7 — Server-managed encryption, and a remote MCP endpoint for it

**Status: 🔨 Built on `feature/server-managed-encryption`, verified locally, not yet merged or released.** See [Status](#status) at the end.

Builds on [Phase 1.5](phase-1.5-password-accounts.md) (email/password accounts),
[Phase 3](phase-3-devices-recovery-rotation.md) (device wraps, rotation),
[Phase 3.6](phase-3.6-enrollment-and-disable.md) (enrollment / Disable) and the local MCP server in the CLI
(`docs/mcp-server.md`).

> **History.** The first draft of this phase (commit `2f65656`) planned a full plaintext opt-out for
> email/password accounts. A review of it found that switching a vault off and back on *replaces* the vault,
> which opens a set of data-loss paths for stale tabs, offline devices and a running `tinkernote mcp`. This
> revision replaces that with a middle mode that keeps the vault in place. The parts of the review that are bugs
> **today** are kept as [prerequisite fixes](#prerequisite-fixes). The plaintext opt-out is
> [deferred](#deferred-plaintext-opt-out-for-password-accounts).

## Goal

Give every account a choice of how its vault is protected, without ever asking a password account for a second
password:

| Mode | Notes on disk | Who can decrypt | Unlock | Remote `/mcp` |
|---|---|---|---|---|
| **Zero-knowledge** (today's E2EE, default) | encrypted | only your devices and keys | password / device / recovery key | ❌ never |
| **Server-managed** (new) | encrypted | your devices **and the server** | as above, **plus the server unlocks for you** | ✅ opt-in |
| **Off** (no vault — Google accounts via Phase 3.6 Disable, older plaintext accounts) | plaintext | anyone with server access | — | ✅ opt-in |

Server-managed mode:

- **Is a switch, not a migration.** Turning it on adds one more wrapped copy of the *same* Vault Key, for the
  server, and takes seconds. No note is re-encrypted. There's no conversion to wait for, and nothing for stale tabs
  or offline devices to trip over.
- **Keeps notes encrypted at rest.** A copy of the notes folder (a stolen SD card, a backup, a synced folder) is
  still unreadable without the server's secret, which lives outside it.
- **Lets the server do what zero-knowledge forbids:** unlock after sign-in without a password prompt, search on the
  server, let an admin reset a forgotten password, and serve **a remote MCP endpoint at `/mcp`**, so agents that
  can't launch a local process (claude.ai connectors, mobile, a different machine) can reach the vault.
- **Is honest about what it gives up.** Whoever runs or compromises the server can read the notes. The UI calls it
  *"Encrypted, server-managed"* and never *"end-to-end"*.

## Design

### 1. The server key

- A new server secret, **`SERVER_VAULT_KEY`**: a random 32-byte master seed (base64url) plus a key id
  (`SERVER_VAULT_KEY_ID`, default `sk1`). `bun run setup` generates it, and `docs/app-configuration.md` documents it.
  It must **not** be stored inside `ORGANIZER_DIR`. That separation is the whole at-rest guarantee: a copy of the
  notes folder alone can't be decrypted.
- **One secret per server; a separate key for each user.** `SERVER_VAULT_KEY` is a 32-byte master seed and is
  never used directly. For each user the server derives their own X25519 key pair:
  `userSeed = HKDF-SHA256(master, salt = kid, info = "tnk.v1.server-wrap" ‖ userId)`. `userId` is the account's
  stable id, the lowercased email that `getUserDataDir` resolves. There's still only one secret to store and back
  up, but:
  - **A copy can't be moved between users.** A server copy taken from user A's `.vault.json` and pasted into user
    B's is wrapped to A's public key, so B's key fails to unwrap it, instead of the server quietly handing A's
    Vault Key to B. The unwrap also checks that the copy's `pub` equals B's derived public key before trying.
  - **Each request can only unlock its own user.** `unlockForUser` takes the email from the verified session or
    API key, never from the request body, and derives only that user's key.
  - **Key rotation works user by user** (below).
  
  **Limit, stated plainly in the docs:** whoever holds the master seed *and* the notes folder can read every
  server-managed vault on that server. Users who chose zero-knowledge aren't exposed, since their vault has no
  server copy. Narrowing this further would need an external key service (a cloud KMS or hardware key), which is
  out of scope for a self-hosted server.
- `GET /api/vault/server-key` (authenticated) returns **that user's** derived `{ kid, pub }`, or
  `404 server-key-not-configured`. With no
  key configured, the server-managed option is hidden and the app behaves exactly as today.
- **Rotating the server key:** set the new seed as `SERVER_VAULT_KEY` (with a new `SERVER_VAULT_KEY_ID`) and the old
  one as `SERVER_VAULT_KEY_PREVIOUS`. On each server-side unlock, a user's copy made under the previous `kid` is
  re-made under the current one. `bun run server-key status` lists how many users are still on the old `kid`. When
  it reaches zero, the old variable can be removed. A user who never signs in during the changeover just falls back
  to unlocking with their password, and is re-shared on their next unlock.
- **Losing the server key** doesn't lose any notes. Every vault still has its password wrap, recovery wrap and
  device wraps, so users fall back to unlocking with their password. Only the server-side features stop until the
  vault is re-shared with a new key.

### 2. The server wrap — reusing device wraps

`VaultFile.wraps` gains an optional **`server`** entry with exactly the `VaultDeviceWrap` shape
(`X25519-HKDF-A256GCM`: `pub`, `epk`, `iv`, `ct`), with `kind: 'server'` and `keyId` = the server key id. The
server is, in effect, one more trusted device, so the client-side code is `keyring.trustThisDeviceWithPassword`
pointed at the server's public key. `VaultFile` also gains `access: 'zero-knowledge' | 'server-managed'` (absent
means zero-knowledge), so the mode is explicit rather than inferred from whether a wrap exists.

Server-side (`lib/serverVault.ts`, new): `unlockForUser(email): Promise<Uint8Array | null>` reads `.vault.json`,
refuses unless `access === 'server-managed'` and `wraps.server` exists, and does the ECDH + HKDF + AES-GCM unwrap
with `node:crypto`. The algorithms are the same as `connected-lib/src/crypto.ts`, which the server can import.
The result is cached **in memory only**, per user, for 10 minutes. The cache is cleared on any `PUT /api/vault`
for that user and zeroized on expiry. It is never logged and never written to disk.

### 3. Turning it on and off

**On** (Settings → Vault Security → *"Let the server unlock my vault"*, or chosen at sign-up):
1. The user enters the password once. For a password account that's the account password; for a Google account
   it's the Vault Password.
2. The browser re-derives the Vault Key, fetches `/api/vault/server-key`, wraps the key for it, and sends
   `PUT /api/vault` with `wraps.server` + `access: 'server-managed'`. That's one request and takes about a second.
3. The server checks the wrap by unwrapping it and comparing the key's identity against `vault.identity`. That
   proves the wrap holds the *real* key, so a buggy client can't store an unusable one.
4. A confirmation explains the trade-off in two lines, and a "Remote MCP" toggle appears (§6).

**Off** (back to zero-knowledge):
1. `PUT /api/vault` removes `wraps.server` and sets `access: 'zero-knowledge'`. The server also clears its cached key.
2. **A key rotation is required and starts straight away**, using the existing rotation wizard (`startRotation` →
   rewrap every note and attachment → `finishRotation`). The server has seen the old key, so only a new key it
   has never seen restores zero-knowledge. Rotation stays inside **the same vault** (`gen` goes up and `rev` keeps
   counting), so none of the vault-replacement hazards apply.
3. Until rotation finishes, Settings shows *"Action needed — finish securing your vault"*, the same way an
   unfinished enrollment does today.
4. Honest limit, stated in the wizard: anything the server already decrypted while it held the key (notes read by
   the remote MCP, search, past versions) could have been copied. Rotation protects the future, not the past.

**Registration** (`app/register/`) offers two choices instead of today's one:
*"End-to-end encrypted — only your devices can read your notes (recommended)"* and
*"Server-managed — the server can unlock your notes, for remote access and password reset by the admin"*.
Both create a vault, so login doesn't change at all. The salt stays in `.vault.json` exactly as now.

### 4. Unlocking in server-managed mode

- **Browser:** `store/vaultStore.ts#checkVault` tries device wrap → **server unlock** → locked.
  `POST /api/vault/unlock` (session-authenticated, `Cache-Control: no-store`) returns the raw Vault Key over TLS.
  `keyring.unlockWithServerKey` imports it as a non-extractable `CryptoKey` and zeroizes the bytes. From there the
  browser encrypts and decrypts exactly as today, so the client-side code paths don't change.
- **Password accounts** still unlock in one step at login, using the password-derived key. Server unlock covers
  every later page load on a device that isn't trusted.
- **CLI / local MCP** (`connected-lib/src/vault.ts`): when `access === 'server-managed'` and this key has no device
  wrap (or the token has no X25519 key), `VaultSession` calls `POST /api/vault/unlock` with its bearer assertion.
  So **API keys never need re-linking** in this mode, and a key minted before the vault existed simply works.
- **Rate limit and audit:** `POST /api/vault/unlock` is rate-limited per user and per IP, and logged to the activity
  log (`vault-unlock`, with the credential that asked), so a user can see every time the server handed out the key.

### 5. Server-side features in server-managed mode

| Feature | Zero-knowledge today | Server-managed |
|---|---|---|
| `GET /api/search` | `409 vault-encrypted` (the browser searches locally) | decrypts one note at a time on the server, like `noteCache.searchNotes` |
| AI image transcription (`POST /api/ai/transcribe-image`) | `501` for encrypted attachments | decrypts the attachment server-side |
| HEIC → JPEG for encrypted uploads | skipped | follow-up, not in this phase |
| Forgotten password | recovery key only | recovery key **or** an admin reset (§7) |
| Remote MCP `/mcp` | refused | opt-in (§6) |

Every server-side decrypt goes through `lib/serverVault.ts`, and nothing decrypted is cached on disk.

### 6. Remote MCP — the CLI's MCP server, running continuously behind `/mcp`

The MCP server **stays in the CLI package** (`@msareen/tinker-note-cli`). It gains a second transport and a way to
run it as a long-lived service next to the app. Local stdio remains the default and the recommended setup for
coding agents on your own machine. The remote endpoint is for clients that can't spawn a local process.

#### Who may use it

Only accounts whose vault is **server-managed** or **off**, *and* who turned on **Settings → Connect coding agents
→ Remote MCP**. This is enforced by the app server, not the MCP process. A key minted for remote MCP has
`scope: 'remote-mcp'` on its `.api-keys.json` record. `requireAuth` refuses a `remote-mcp` key with
`403 remote-mcp-not-allowed` whenever the account's vault is zero-knowledge or the toggle is off. Turning server
management off therefore cuts off remote MCP on the very next request.

#### What the MCP service holds: nothing

- It has **no secrets of its own**: no server vault key, no user keys, and no notes folder access. It's a plain
  client of the app's REST API, exactly like the local `tinkernote mcp`, using the same `VaultSession` and tools.
- Each MCP request carries the caller's credential in `Authorization: Bearer tnk_…`. The service decodes it per
  request, mints the short-lived EdDSA assertions to call the app, and keeps it only for the request (plus an
  in-memory session cache keyed by key id, 5 minutes).
- **It refuses any token that carries an X25519 key** (a device key that can unwrap a zero-knowledge vault) with
  *"This key can decrypt your vault on its own — don't send it to a server. Create a Remote MCP key in Settings."*
  This keeps the rule that removed the old remote server: a zero-knowledge key never reaches a server.
- To decrypt, it calls `POST /api/vault/unlock` like any server-managed client (§4). The app holds the server key;
  the MCP process never does.

#### CLI changes

```bash
tinkernote mcp                                  # unchanged: stdio, local
tinkernote mcp --http [--port 3100] [--host 127.0.0.1] [--app-url http://127.0.0.1:3000]
                                                # Streamable HTTP transport, stateless, path /mcp
tinkernote mcp service install [--port 3100] [--app-url …] [--manager pm2|systemd|launchd]
tinkernote mcp service uninstall | status | logs
tinkernote install --remote https://notes.example.com/mcp [--agent …]
                                                # register the remote endpoint with an agent
```

- `--http` uses the MCP SDK's `StreamableHTTPServerTransport` in stateless mode (no session stickiness, so it can
  restart freely). It listens on **`127.0.0.1` by default**: it's meant to be reached through the app's `/mcp` path
  (below), not exposed directly. `--app-url` is the app's internal URL. Credentials come from each request, never
  from `config.env`; with `--http`, `config.env` is ignored.
- `mcp service install` sets it up to run continuously and survive reboots. It uses **pm2** when it's on `PATH`
  (the app is already deployed with pm2: process name `tinker-note-mcp`, saved with `pm2 save`). Otherwise it uses
  a systemd **user** unit on Linux (`~/.config/systemd/user/tinkernote-mcp.service` + `loginctl enable-linger`
  advice) or a launchd agent on macOS (`~/Library/LaunchAgents/in.tinkernote.mcp.plist`). On Windows, pm2 is the
  only option. The registered command is the absolute runtime path + the absolute `dist/tinker-note-cli.js`, the
  same reasoning as `install`. It refuses an `npx` cache path (it would vanish) and asks for a global install.
- `install --remote` registers an HTTP MCP server with the agent (Claude Code:
  `claude mcp add --transport http tinkernote <url> --header "Authorization: Bearer …"`; Cursor/Gemini/Codex: their
  `url` + `headers` config). **This is the one case where a key is written into an agent's config.** For HTTP
  there's no other way to send it. The key is a `remote-mcp` key that can't unlock a zero-knowledge vault, and the
  command says so. Without `--remote`, `install` keeps registering local stdio exactly as now.
- `whoami` (command and MCP tool) reports the vault mode and whether remote MCP is allowed.

#### Putting it behind `/mcp`

- **Default: the app proxies it.** `next.config.js` gains a rewrite `/mcp` → `http://127.0.0.1:${MCP_PORT:-3100}/mcp`,
  active only when `MCP_PORT` is set, and `proxy.ts` lets `/mcp` through to the bearer check instead of the login
  redirect. Whatever already exposes the app (Cloudflare Tunnel, Tailscale Funnel, LAN) exposes `/mcp` with no
  extra config, and TLS comes from the same place.
- Optional: `scripts/setup-cloudflare-tunnel.sh --mcp-port 3100` adds a direct ingress rule for `/mcp`, for
  setups where the app and the MCP service run on different hosts.
- **OAuth** (the MCP authorization spec, which claude.ai custom connectors require) is a follow-up phase. This
  phase supports bearer-key clients: Claude Code, Cursor, Codex, Gemini CLI, and generic HTTP MCP clients.

#### Abuse limits

Per-key rate limit on `/mcp`. Request bodies capped at 2 MB (`write_note`). Logs carry tool names and paths only,
never content. Every write is in the activity log with `via: 'api-key'` and the key's label, as now.

### 7. Forgotten password in server-managed mode

`bun run reset-password <email>` (admin, on the server) works **only** for a server-managed vault:
1. It creates a one-time reset token and prints a link, `/reset#email=…&token=…`, for the admin to pass on. Only a
   SHA-256 of the token is stored, valid for 24 h, in its own file `.password-resets.json` at the organizer root —
   **not** `.auth.json`: the script is a separate process and can't take the server's in-process `.auth.json` lock.
   The token travels in the `#fragment`, so it never reaches access logs. Re-running replaces the link.
2. The user opens it and picks a new password. The page (`POST /api/auth/reset`, `step: 'begin'`) gets the Vault Key
   from the server via the token, then (`step: 'finish'`, which uses the token up)
   re-derives `MK` with a fresh salt, and sends `authProofNew` + the new `kdf` + a new password wrap. It uses the
   same `lib/passwordReset.ts#applyLoginPasswordChange` path as recovery, so the vault and the login stay in step.
3. The new password is never seen by the server or the admin.

For a zero-knowledge vault the script refuses: only the recovery key can reset it, by design.

### 8. What doesn't change

- Zero-knowledge vaults behave exactly as today. Everything in this phase is gated on `access === 'server-managed'`
  or on there being no vault.
- Login, the salt location, `authProof`, the envelope format, attachments, publishing and sync.
- Local `tinkernote mcp` over stdio and `tinkernote install` without `--remote`.

## Prerequisite fixes

These came out of the first draft's review and are real **today**, independent of this phase. Ship them first.

1. **A disabled vault can come back.** After a Phase 3.6 Disable, a stale tab's "trust this device", device revoke
   or password change calls `updateVaultWithRetry` with `current === null`, which writes the tab's cached vault back
   with `expectedRev: 0`. Fix: creating a vault requires `create: true`, and the client never rebuilds a vault from
   its cache.
2. **Old-key writes into a new vault.** A Google account that disables and later re-enables gets a new vault at
   `rev 1, gen 1` again, the same as the old one. A stale tab, offline device or running `tinkernote mcp` holding the
   old key can then write notes nobody can decrypt, and the server accepts them. Fix: `DELETE /api/vault` keeps
   `.vault-tombstone.json` (`lastRev`, `lastGen`), a new vault starts above them, and the server refuses an envelope
   whose header `gen` is below the vault's starting `gen`, or below the current `gen` once a rotation has finished,
   with `409 stale-vault`. The same check also catches a stale writer after the rotation in §3.
3. **Attachment uploads have no vault check.** Give `POST /api/media/upload` and `PUT /api/media` the same
   `no-vault` / `vault-encrypted` / `stale-vault` checks as notes.
4. **`.auth.json` writes can be lost.** Every login rewrites the whole file without a lock, so concurrent logins can
   undo a password change. Fix: an in-process mutex around every read-modify-write, and records merged rather than
   replaced (today `setAuthRecord` also resets `createdAt`).
5. **Clients give up silently on these refusals.** A queued offline create that gets a `409` is dropped, and a
   dirty note that gets one is retried every 30 s forever. Fix: `no-vault`, `vault-encrypted` and `stale-vault`
   mean *re-check the vault*. The browser runs `checkVault()`, shows a toast and keeps the item.
   `connected-lib`'s `VaultSession` drops its cached vault and retries once. `GET /api/manifest` gains
   `vaultEpoch`, so clients notice a change on the next 30-second sync without an extra request.
6. **Recovery decoys always claim `rev: 1, gen: 1`.** Draw plausible values from the HMAC instead.

## Side effects

| Area | Effect | Handling |
|---|---|---|
| Zero-knowledge promise in docs | `AGENTS.md`, `docs/mcp-server.md` and `docs/e2e-encryption-architecture.md` say the MCP must never be a server endpoint | Reword to *"never for a zero-knowledge vault"*: the rule's reason (the server would hold the key) doesn't apply when the user already chose to let it hold the key |
| Other open tabs when the mode changes | **On:** nothing (same key). **Off:** the rotation's new `gen` makes stale tabs' writes `409 stale-vault` → re-check → unlock with the new key | Prerequisite 2 + 5 |
| Offline devices | **On:** nothing. **Off:** dirty notes under the old `gen` are refused rather than accepted; the user is told | Prerequisite 2 + 5; the wizard says to sync other devices first |
| `tinkernote mcp` (local) running across a mode change | **On:** keeps working. **Off:** after rotation, its writes are refused → it re-fetches and retries; a key without a device wrap gets *"run `tinkernote auth` again"* | Prerequisite 5 |
| Remote MCP after switching back to zero-knowledge | Every request `403 remote-mcp-not-allowed` | By design |
| Published CLI 0.5.0 | No vault support at all: unchanged from today for any encrypted vault | `/api/version` gains `minCli` for the remote features; release notes |
| Older CLI (0.6.x before this) with a server-managed vault | Works if its key has a device wrap; otherwise the old *"no wrap"* error | New CLI uses server unlock |
| Server key lost or misconfigured | Server-side features stop; notes are still safe | Users unlock with their password; admin re-shares |
| Backups | A backup of `ORGANIZER_DIR` alone can't be decrypted. A backup that also includes the env file can, for server-managed vaults | `docs/app-configuration.md` says to keep `SERVER_VAULT_KEY` out of note backups |
| `vault-unlock` audit volume | Every page load on an untrusted device logs an unlock | Coalesced by the existing 5-minute rule |

## Changes by file

| Area | Change |
|---|---|
| `scripts/setup-env.js`, `docs/app-configuration.md` | `SERVER_VAULT_KEY`, `SERVER_VAULT_KEY_ID`, `SERVER_VAULT_KEY_PREVIOUS`, `MCP_PORT` |
| `lib/serverVault.ts` (new) | master seed loading, per-user key derivation, unwrap (with `pub` check), in-memory key cache, re-wrap on key rotation |
| `scripts/server-key.ts` (new) | `bun run server-key status` — users per `kid` during a server key rotation |
| `types/api.ts` | `VaultFile.access`, `wraps.server`, `VaultDeviceWrap.kind: 'server'`, `ApiKeyRecord.scope`, `stale-vault` / `remote-mcp-not-allowed` errors, `vaultEpoch` |
| `app/api/vault/route.ts`, `app/api/vault/server-key/`, `app/api/vault/unlock/` | mode switch + wrap check; server key endpoint; unlock; prerequisites 1–2 |
| `app/api/search/route.ts`, `app/api/ai/transcribe-image/route.ts` | server-side decrypt when server-managed |
| `app/api/files/route.ts`, `app/api/media/*`, `app/api/recycle/route.ts`, `app/api/manifest/route.ts` | `stale-vault`; media vault checks; `vaultEpoch` |
| `lib/apiAuth.ts`, `lib/apiKeyStore.ts`, `app/api/keys/route.ts` | `remote-mcp` scope and its gate |
| `lib/authStore.ts` | mutex, merge, reset tokens |
| `lib/crypto/keyring.ts`, `store/vaultStore.ts`, `lib/crypto/vaultFile.ts` | `shareWithServer`, `unlockWithServerKey`, server step in `checkVault`; no create-from-cache |
| `components/settings/VaultSecurityModal.tsx`, `McpModal.tsx`, `app/register/`, `app/reset/` (new) | mode switch + forced rotation; Remote MCP toggle and key; registration choice; reset page |
| `hooks/useSyncLoop.ts`, `hooks/useEditor.ts`, `lib/mutationQueue.ts` | prerequisite 5 |
| `connected-lib/src/vault.ts`, `connected-lib/src/api.ts` | server unlock; cache invalidation + one retry; vault mode in `whoami` |
| `cli/mcp/server.ts`, `cli/mcp/http.ts` (new), `cli/mcp/service.ts` (new), `cli/install.ts`, `cli/tinker-note-cli.ts` | `--http`; per-request credentials; refuse X25519 tokens; `mcp service …`; `install --remote` |
| `next.config.js`, `proxy.ts`, `scripts/setup-cloudflare-tunnel.sh` | `/mcp` rewrite; bearer passthrough for `/mcp`; optional direct ingress |
| `scripts/reset-password.ts` (new) | admin reset for server-managed vaults |
| `lib/audit.ts` | `vault-unlock`, `vault-access-change`, `password-reset` |
| `AGENTS.md`, `docs/mcp-server.md`, `docs/e2e-encryption-architecture.md`, `cli/README.md`, `cli/skills/tinkernote/SKILL.md` | the three modes; reworded remote-MCP rule; new commands |

### Suggested order

1. **Prerequisite fixes 1–6.** They're independent, fix live bugs, and every later step relies on them.
2. Server key + `wraps.server` + on/off with forced rotation + browser server unlock (§1–§4).
3. Server-side search and transcription (§5); admin reset (§7).
4. CLI `0.6.0`: server unlock in `VaultSession`, `mcp --http`, `mcp service`, `install --remote` (§6). Publish to npm
   **before** the app release that adds the Remote MCP toggle.
5. App: `remote-mcp` key scope, `/mcp` rewrite, Settings toggle; docs.

## Agent test checklist

Report results honestly, including anything not exercised. Never point a test server at the live vault: use
`env ORGANIZER_DIR=<scratch> NEXTAUTH_URL=http://localhost:3097 NEXTAUTH_SECRET=<32+ chars>
SERVER_VAULT_KEY=<test key> MCP_PORT=3197 bun run dev --port 3097` (the `env` prefix matters; see AGENTS.md).

**Gate, every step:** `bunx tsc --noEmit` · `bun test` (full suite) · `cd cli && npm run build` · `bun run build`
(revert the `public/manifest.json` touch).

### Unit (`bun test`)

| Where | Cases |
|---|---|
| `lib/serverVault.test.ts` | a wrap made by the browser keyring unwraps with `node:crypto` to the same key (cross-implementation); refuses when `access` isn't server-managed; previous-key fallback re-wraps; cache cleared on vault change; per-user keys are deterministic and differ between users; **user A's server copy pasted into user B's vault is refused** (pub mismatch) and, with the check bypassed, still fails to unwrap; `unlockForUser` ignores any email in the request body |
| vault route tests | turning on with a wrap of the **wrong** key → `400`; off clears `wraps.server`; create needs `create: true`; tombstone → new `rev`/`gen` above it; envelope below the start `gen` → `409 stale-vault` |
| `lib/apiAuth` tests | `remote-mcp` key: allowed when server-managed + toggle on; `403` when zero-knowledge, toggle off, or no vault + toggle off |
| `lib/authStore.test.ts` | 50 parallel `verifyAndTrack` + one `replaceAuthProof` lose nothing; merge keeps `createdAt`; reset token single-use and expiring |
| `lib/crypto/vaultFile.test.ts`, mutation-queue logic | `current === null` never re-creates; a `409` create is kept |
| `connected-lib/vault.test.ts` | server unlock used when there's no device wrap; cache invalidation + one retry on `stale-vault` / `no-vault`; `whoami` reports the mode |
| `cli/mcp/http.test.ts` (new) | a token with an X25519 key → refused before any request to the app; per-request credentials isolate two users; no `config.env` read with `--http` |
| `cli/install.test.ts` | `--remote` writes `url` + header for each agent; `mcp service install` produces the right pm2/systemd/launchd definition (paths only, no spawn) |

### Live — server (curl, `e2ee-tests/api-tests/`)

1. Server-key endpoint returns `{kid, pub}`; with `SERVER_VAULT_KEY` unset → `404`, and the Settings option is hidden.
2. Turn server-managed on for a test account; `POST /api/vault/unlock` with the session returns 32 bytes; the
   activity log shows `vault-unlock`.
3. `GET /api/search?q=` finds a phrase inside an encrypted note; on a zero-knowledge account it still returns `409`.
4. Turn it off → `unlock` → `403`; finish rotation; write an envelope with the pre-rotation `gen` → `409 stale-vault`.
5. Disable a Google test vault, then PUT the old body with `expectedRev: 0` (no `create`) → refused; create a new
   vault → `rev`/`gen` above the tombstone.
6. `reset-password` on a zero-knowledge account → refuses; on a server-managed one → the link works once, and
   sign-in with the new password unlocks.

### Live — browser

1. Register as server-managed → seed notes (one without frontmatter), a recycled note and a 2-chunk attachment →
   open in a second browser profile (untrusted device): no password prompt after sign-in, the notes decrypt.
2. Switch to zero-knowledge in tab A while tab B is open → the rotation wizard runs to the end → tab B's next save
   gets a toast and re-locks, and after unlock the save lands with the new `gen` (check the header on disk).
3. Take tab B offline, edit, switch the mode in A, bring B online: nothing dropped, the notice is shown.
4. A Google account: Disable → in a stale tab, "trust this device" → `.vault.json` is **not** recreated.

### Live — CLI and MCP

1. `bun run cli auth` against the test server for a server-managed account with a **pre-vault** key →
   `cat`/`write`/`search`/`sync --dry-run` work through server unlock.
2. `bun run cli mcp --http --port 3197 --app-url http://127.0.0.1:3097`, then drive `http://localhost:3097/mcp`
   (through the Next rewrite) with the MCP SDK client and a `remote-mcp` key: `list_notes`, `read_note` (decrypted),
   `write_note` (an envelope on disk), `search_notes`.
3. The same request with a zero-knowledge device token (has `x`) → refused, and the app server's log shows no
   request from the MCP process.
4. Switch the account to zero-knowledge → the next `/mcp` call returns `remote-mcp-not-allowed`.
5. `bun run cli mcp service install --manager pm2 --port 3197` on a test machine → `pm2 ls` shows
   `tinker-note-mcp` → `status`/`logs` work → `uninstall` removes it. (Skip and record it if pm2 isn't available.)
6. `bun run cli install --remote http://localhost:3097/mcp --agent claude-code --dry-run` shows the exact config
   it would write.
7. Local stdio `tinkernote mcp` with a zero-knowledge vault: unchanged (`bun test cli/mcp/server.test.ts`).

## Deferred: plaintext opt-out for password accounts

Turning encryption fully off for an email/password account (plain `.md` files on disk) is still possible later, but
it is no longer part of this phase. Server-managed mode covers its main reasons: remote access, server search and
password reset by an admin. The one reason it doesn't cover is wanting **plain files on disk**, to edit them
outside the app or keep them in git. If that's needed, the first draft's design applies (commit `2f65656`): move
the login salt into `.auth.json`, pin `m/t/p`, re-enable from the same salt with an `authProof` check, and a global
conversion progress indicator. It depends on the prerequisite fixes above.

## Open questions

1. **Registration default:** zero-knowledge (proposed) or server-managed?
2. **Remote MCP for "off" (no vault) accounts:** allow it with the same toggle (proposed), or only for server-managed?
3. **OAuth for `/mcp`** so claude.ai connectors work: next phase, or part of this one?

## Status

Built on `feature/server-managed-encryption` (uncommitted at time of writing). Verified:

- `bun test`: all suites pass, including new `lib/serverVault.test.ts` (browser keyring wrap ↔ node unwrap,
  per-user keys, cross-user refusal, server-key rotation, unlock cache), `lib/vaultWriteGuard.test.ts` (guard,
  tombstone, validation), `lib/remoteMcp.test.ts`, `connected-lib/vault-server.test.ts` (server unlock, retry on
  vault change) and `cli/remote.test.ts` (`install --remote`, service definitions, `mcp --http` key rules).
- `tsc` (app and CLI), `cd cli && npm run build`, `bun run build`.
- Live, on a throwaway server (scratch `ORGANIZER_DIR`, test `SERVER_VAULT_KEY`, `MCP_PORT`), three users — two
  registered server-managed, one end-to-end then switched on and back off: 64 checks covering server unlock with no
  password, lock → re-unlock, ciphertext on disk, per-user server keys, a server copy planted in another user's
  vault (403) or PUT for another user's key (400), server search, switching back (unlock/search refused at once),
  `stale-vault` after a rotation, the activity log, remote MCP through the `/mcp` rewrite (off by default, decrypted
  read, encrypted write, search, refused for an end-to-end vault and after switching back, no key management), and
  the admin reset (refused for end-to-end, one-time, hash-only, old password stops working, notes still open).

Not verified: the browser UI by hand (Settings toggle, registration choice, `/reset` page, remote MCP section),
`mcp service install` on a real pm2/systemd/launchd host, and `scripts/setup-cloudflare-tunnel.sh --mcp-port`
(not built; the `/mcp` rewrite covers the single-host case).

Decisions taken while building (open questions above): registration defaults to end-to-end; remote MCP is allowed
for no-vault accounts with the same toggle; OAuth for `/mcp` is left to a later phase. Switching back to end-to-end
records `serverAccessRevokedAtGen` on the vault, and Settings shows "Action needed" until a rotation moves `gen`
past it.
