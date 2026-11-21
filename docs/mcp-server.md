# MCP Server

An [MCP](https://modelcontextprotocol.io) server that lets MCP clients (Claude Code, Cursor, … — any client that supports remote HTTP servers with custom headers) read, write and search your notes. It is a **standalone process** — it is not part of the Next.js app, has its own port and its own pm2 process, and is reached at `/mcp` through a path mapping at the edge.

```
MCP client ──HTTPS──▶  https://<host>/mcp  ──(Tailscale Funnel path map)──▶  mcp/ process  ──HTTP──▶  tinker-note app (REST API)
   Authorization: Bearer tnk_…                  :3100                           (decodes the key, calls the API as that user)
```

## Tools

| Tool | What it does |
|---|---|
| `list_notes` | List notes and folders, optionally under one folder |
| `read_note` | Read a note (decrypted if the vault is end-to-end encrypted) |
| `write_note` | Create a note, or replace its whole content |
| `delete_note` | Delete a note (goes to the recycle bin) |
| `move_note` | Rename or move a note or folder |
| `create_folder` / `remove_folder` | Create a folder / delete an empty folder |
| `search_notes` | Case-insensitive search of contents and file names (works on encrypted vaults, slower) |
| `whoami` | Show the authenticated account and server version |

There is deliberately no `sync` tool: a remote server has no local folder to sync.

## Authentication

Every request must carry **the caller's own API key** as a bearer token:

```
Authorization: Bearer tnk_…
```

Create one in the app: **Settings → Manage API Keys**. The server stores no credential; it decodes the key per request and acts as that user, so revoking the key in the app cuts access immediately.

Things worth knowing:

- **HTTPS only.** The key is a full credential. Keep the server on loopback (the default) and put TLS in front (Tailscale Funnel, Cloudflare Tunnel, nginx). A request whose `X-Forwarded-Proto` is set and isn't `https` gets `403`. On a non-loopback `MCP_HOST` that header could come straight from a client, so the server **refuses to start** there unless `MCP_ALLOW_INSECURE=1` — which also disables the header check, for a trusted proxy on another host.
- **Header only.** A token in the query string is never accepted, and the `Authorization` header is never logged.
- **The URL inside the key is ignored.** The server always calls `TINKER_API_URL`; trusting the key's embedded URL would let a crafted key turn a public endpoint into a proxy to internal hosts.
- **Encrypted vaults.** The key carries the X25519 key that unwraps your Vault Key, so the MCP server decrypts and encrypts notes **in memory** on your behalf. Plaintext exists in that process while a request is handled; the process keeps no files of its own, and notes are re-encrypted before they are sent to the app. If you don't want the server to be able to read your notes, don't connect an MCP client to an encrypted vault.
- A key minted before you enabled encryption can't read an encrypted vault; create a new one.

## Configuration

Set in the environment, or in the repo's `.env.local` (the server reads **only** these keys from that file; real environment variables win):

| Variable | Default | Purpose |
|---|---|---|
| `MCP_PORT` | `3100` | Port to listen on |
| `MCP_HOST` | `127.0.0.1` | Bind address. Keep it on loopback and terminate TLS in front |
| `TINKER_API_URL` | `http://127.0.0.1:3000` | Base URL of the tinker-note app the server talks to |
| `MCP_ALLOW_INSECURE` | unset | Set to `1` to allow a non-loopback `MCP_HOST` (otherwise the server refuses to start there) and skip the HTTPS check — only for a trusted proxy on another host |
| `MCP_PUBLIC_URL` | unset | Read by the **app** (not the MCP process): the URL shown in Settings → MCP. Unset means `<site origin>/mcp` |

`bun run setup` prompts for `MCP_PUBLIC_URL`.

## Running it

```bash
bun run mcp            # dev: runs mcp/src/server.ts directly
bun run mcp:build      # npm ci + bundle into mcp/dist/server.js
bun run mcp:start      # node mcp/dist/server.js
bun run mcp:pm2        # pm2 startOrRestart (process: tinker-note-mcp)
```

`bun run pm2:update` builds the app **and** the MCP server and restarts both; `pm2:start`, `pm2:stop`, `pm2:restart` and `pm2:logs` cover both processes too.

`GET /health` returns `{"ok":true}` without authentication, for uptime checks.

## Exposing it at `/mcp`

With Tailscale Funnel already set up for the app (`scripts/setup-funnel.sh`), map just the `/mcp` path to the MCP process:

```bash
bash scripts/setup-mcp-funnel.sh        # optional arg: MCP port, default 3100
```

The app keeps serving everything else on the same hostname. The server accepts the endpoint at both `/mcp` and `/`, so it works whether or not the proxy strips the path prefix. For Cloudflare Tunnel, `bash scripts/setup-cloudflare-tunnel.sh <host>` adds the `/mcp` ingress rule for you (`--no-mcp` leaves it out); by hand, add a `path: ^/mcp(/|$)` rule above the app's catch-all — see [Step 11 of the Cloudflare Tunnel guide](setup-cloudflair-tunnel.md). For nginx, route `/mcp` to `http://127.0.0.1:3100` ahead of the catch-all route to the app.

## Connecting a client

**Settings → MCP Server** in the app shows your endpoint and copy-ready snippets. They look like:

```bash
claude mcp add --transport http tinkernote https://<host>/mcp \
  --header "Authorization: Bearer tnk_YOUR_API_KEY"
```

```json
{
  "mcpServers": {
    "tinkernote": {
      "type": "http",
      "url": "https://<host>/mcp",
      "headers": { "Authorization": "Bearer tnk_YOUR_API_KEY" }
    }
  }
}
```

Replace `tnk_YOUR_API_KEY` with a key from **Manage API Keys**. A key is shown only once, when it is created.

## How it's built

- `mcp/` — the server (`src/server.ts` HTTP + routing, `src/auth.ts` bearer handling, `src/tools.ts` tool definitions, `src/env.ts` config).
- `connected-lib/` — code shared with the CLI: the API client and token decoding (`src/api.ts`), the `node:crypto` envelope codec (`src/crypto.ts`) and `VaultSession` (`src/vault.ts`), which does decrypt-on-read, encrypt-on-write and local search for encrypted vaults. It is an unpublished source folder (no `package.json`), bundled by tsup into both packages at build time.
- Transport is MCP Streamable HTTP in **stateless** mode: each request gets a fresh server and transport, so there is no session store and every request is independently authenticated. `GET` and `DELETE` on `/mcp` return `405`.
