# MCP server (local, in the CLI)

tinker-note exposes your vault to MCP clients (Claude Code, Claude Desktop, Codex, Cursor, Gemini CLI, and any other client that can launch a **stdio** MCP server) through the CLI package, `@msareen/tinker-note-cli`. The server is the `tinkernote mcp` command, and it runs **on your own machine**.

## Why it runs locally

An end-to-end encrypted vault is only zero-knowledge if the server never holds a key that can decrypt it. A remote MCP endpoint would have to receive your `tnk_…` API key on every request, and for an encrypted vault that key includes the X25519 private key that unwraps the Vault Key. The server would then hold both the ciphertext and the key that decrypts it, which is exactly what E2EE is meant to rule out. An earlier remote MCP server (an HTTP endpoint at `/mcp`) was removed for this reason.

> **Remote mode (Phase 3.7), opt-in:** for vaults that are **not** zero-knowledge — *server-managed* vaults, where the user chose to let the server unlock, and accounts with no vault. `tinkernote mcp --http` serves the same tools over Streamable HTTP, `tinkernote mcp service install` keeps it running (pm2, systemd or launchd), and the app forwards `/mcp` to it when `MCP_PORT` is set in the app environment at startup. From a checkout of this repo, `bun run pm2:mcp:install` builds the CLI and installs the pm2 service in one step, and `bun run pm2:mcp:update` rebuilds and restarts it. Each request carries a **remote MCP key** (Settings → Connect coding agents, after switching remote MCP on); the service refuses any key that could decrypt a zero-knowledge vault, and the app refuses remote keys for a zero-knowledge vault, outside the note/folder/search routes, or while the setting is off. `tinkernote install --remote <url> --token tnk_…` registers the endpoint with Claude Code, Cursor, Codex or Gemini CLI (the one case where a key is written into an agent config). Local stdio stays the default. See `feature/e2ee-vault/phase-3.7-server-managed-encryption.md`.

Running locally, `tinkernote mcp` decrypts and encrypts on your machine through the same `VaultSession` code the other CLI commands use (`connected-lib/src/vault.ts`), and only envelopes travel to the server. The agent you connect does see the plaintext of the notes it reads, because that's the point of connecting it. The tinker-note server doesn't.

## Setup

```bash
npm install -g @msareen/tinker-note-cli   # Node 18+
tinkernote auth                           # sign in through the browser (--url for another server)
tinkernote install                        # pick agents; registers MCP + installs the skill
```

`tinkernote install`:

1. Offers to run `auth` first if no API key is configured.
2. Lists the supported agents, pre-selects the ones **found on this machine** (detected by their global config folder, or their CLI on `PATH`), and asks which to set up. Press Enter to accept, or type numbers (`1,3`), `all` or `none`. `--agent claude-code,cursor` (or `all`) skips the prompt; `--yes` (or no TTY, or `--json`) takes the detected ones.
3. Registers the server and installs the `tinkernote` skill where the agent supports skills:

| Agent | MCP registration | Skill |
|---|---|---|
| Claude Code | `claude mcp add-json -s user` (falls back to editing `~/.claude.json`) | `~/.claude/skills/tinkernote/` |
| Claude Desktop | `claude_desktop_config.json` (`%APPDATA%\Claude\`; for the Microsoft Store build, its package's `LocalCache\Roaming\Claude\`; `~/Library/Application Support/Claude/`; `~/.config/Claude/`) | — |
| Codex | `[mcp_servers.tinkernote]` in `$CODEX_HOME/config.toml` (default `~/.codex`) | `$CODEX_HOME/skills/tinkernote/` |
| Cursor | `~/.cursor/mcp.json` | — |
| Gemini CLI | `~/.gemini/settings.json` | `~/.gemini/skills/tinkernote/` |

Restart the agent afterwards. The agent starts `tinkernote mcp` itself whenever it needs it and stops it afterwards, so there is no background service, tray icon, port or local auth to manage.

Other flags: `--force` replaces an existing registration or skill, `--dry-run` shows what would change, and `--no-mcp` / `--no-skill` restrict install to one part. `tinkernote uninstall` (with the same `--agent`, `--yes` and `--dry-run` flags) removes what `install` added.

Config edits keep every other key, write a `<file>.tinkernote.bak` copy first, and replace the file atomically.

### What gets registered

- **Global install** (or running from source): the absolute path of the current Node (or Bun) binary plus the absolute path of `dist/tinker-note-cli.js`, with the argument `mcp`. No `PATH` lookup is involved, and it avoids the `.cmd` shim that agents can't spawn on Windows without a shell.
- **Run via `npx`/`bunx`**: that cache path is temporary, so `npx -y @msareen/tinker-note-cli mcp` is registered instead (`cmd /c npx …` on Windows). That works, but every start resolves the package first, so a global install is faster.

**The API key is never written into an agent's config.** `tinkernote mcp` reads it the same way every CLI command does: `TINKER_TOKEN`, then `~/.tinker-cli/config.env` (mode 600), then a legacy `./.tinker-cli.env`. If no key is configured, the server still starts, and every tool returns an error telling the agent to have you run `tinkernote auth`. Once you have, the next tool call picks the key up without a restart.

### Any other client

For any other stdio MCP client:

```json
{ "mcpServers": { "tinkernote": { "command": "tinkernote", "args": ["mcp"] } } }
```

## Web apps (claude.ai, ChatGPT)

Apps that take a **connector URL** can't send a header you paste, so the server signs them in with OAuth instead. It needs the same preconditions as any remote MCP: a server-managed (or unencrypted) vault, the MCP service running (`bun run pm2:mcp:install`) and `MCP_PORT` set on the app.

1. In the app, add a custom connector with the URL shown in Settings → Connect coding agents → Remote (`https://<your-server>/mcp`). Leave any client id / secret fields empty: the app registers itself.
2. The app sends you to `/oauth/authorize` on your server. Sign in as usual and read the page: it names the address the app will return you to and what it will be able to do. Allow.
3. Disconnect any time from the same Remote tab. That ends the connection immediately.

What happens underneath is in AGENTS.md ("OAuth for web connectors"): PKCE is required, the access token is a one-hour remote-MCP key (so it can read and write notes and nothing else), refresh tokens rotate, and a replayed code or old refresh token revokes the connection. Your own end-to-end vault is never served this way.

### ChatGPT through Cloudflare Tunnel

1. Follow the [Cloudflare Tunnel setup](setup-cloudflair-tunnel.md) to route your public hostname to the Tinker Note app on the Pi. Use that same hostname for MCP and OAuth. Set `TRUST_PROXY=cloudflare` and set the app's public `APP_URL` (or `NEXTAUTH_URL`) to your HTTPS origin, for example `https://tinkernote.in`.
2. On the Pi, run `bun run pm2:mcp:install` for a new MCP service. Afterwards `bun run pm2:update` updates both the app and the MCP service (it rebuilds the CLI and restarts `tinkernote-mcp` whenever pm2 has it); `bun run pm2:mcp:update` updates only the MCP service. Set `MCP_PORT` in the app environment to the MCP service's local port (default `3100`), then run `bun run pm2:update`. The app proxies `/mcp` to the loopback service, so the tunnel only needs to point at the app.
3. Check the public endpoints:

   ```bash
   curl -fsS https://tinkernote.in/mcp/health
   curl -isS https://tinkernote.in/mcp
   curl -fsS https://tinkernote.in/.well-known/oauth-authorization-server
   ```

   Health should return `{"ok":true,...}`. The unauthenticated MCP request should return `401` with a `WWW-Authenticate` header pointing to the public OAuth resource metadata. The authorization metadata should advertise the same HTTPS origin and a registration endpoint ending in `/oauth/register`.

4. In ChatGPT, add a custom MCP server with **Server URL** set to `https://tinkernote.in/mcp`. Choose **OAuth** and **Dynamic Client Registration** if the form offers a registration choice. Leave client ID and secret blank. Click **Create**, then sign in and approve access in Tinker Note. ChatGPT's **Tunnel** option is for OpenAI's Secure MCP Tunnel. [ChatGPT custom MCP setup](https://developers.openai.com/api/docs/guides/custom-mcp-server)

**If Create fails before sign-in with “Dynamic client registration failed” and HTTP `403`**, open Cloudflare **Security Events** for the hostname and look for a block or challenge on `POST /oauth/register`. If the event shows **Bot Fight Mode** and **Managed Challenge**, go to **Security → Settings**, filter by **Bot traffic**, and turn **Bot Fight Mode** off. Then retry **Create**. ChatGPT's backend cannot complete the browser challenge, and changing this Cloudflare setting takes effect without restarting either Pi process. [Cloudflare's Bot Fight Mode instructions](https://developers.cloudflare.com/bots/get-started/bot-fight-mode/#disable-bot-fight-mode)

Standard Bot Fight Mode applies to the entire Cloudflare zone and has no path exceptions. Turning it off removes that bot protection across the site. If you use Super Bot Fight Mode, you can scope a skip rule to the host and affected machine endpoints, such as `/oauth/register`, `/oauth/token`, and `/mcp`. Tinker Note still requires OAuth consent and checks credentials on MCP requests. [Cloudflare's skip options](https://developers.cloudflare.com/waf/custom-rules/skip/options/)

## Tools

`list_notes`, `read_note`, `write_note`, `delete_note`, `move_note`, `reorder_note`, `create_folder`, `remove_folder`, `search_notes`, `publish_note`, `unpublish_note`, `list_published` and `whoami`. Each tool matches a CLI command with the same behaviour and output. `publish_note` puts a note on the user's public blog as a public, unencrypted copy and returns its URL; its description tells the model to call it only when the user asked. `write_note` on a published note also updates its public copy. Publishing and unpublishing are refused through remote MCP (`list_published` works there). `reorder_note` changes where a note or folder sits inside its folder (the sidebar's manual order): `position` (`"top"`, `"bottom"` or a 1-based number), or `before`/`after` a sibling. `list_notes` returns each folder in that order and `reorder_note` replies with the new order as a numbered list, so "put Ideas above Roadmap" works without seeing the sidebar. There is deliberately no `sync` tool: use the `tinkernote sync` command for that. Errors come back as tool results with `isError: true`, so the model can read them and react. `search_notes` works on an encrypted vault by decrypting notes one at a time, locally.

## Code

- `cli/mcp/server.ts`: `runMcpServer()`, an `McpServer` over `StdioServerTransport` with one `VaultSession` per process. stdout is the protocol channel, so diagnostics go to stderr.
- `cli/mcp/tools.ts`: the tool definitions.
- `cli/install.ts`: agent detection, launch-command selection, and the JSON/TOML config merging (`install.test.ts`).
- `cli/tsdown.config.ts` builds the server as its own bundle, `dist/tinker-mcp.js`, with the MCP SDK and zod bundled in. They are devDependencies, so the published package keeps **zero runtime dependencies**. `tinker-note-cli.ts` imports that bundle by a computed path, so other commands never load the SDK.
- `cli/mcp/server.test.ts` spawns the server over real stdio with the SDK client.
