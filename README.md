# Tinker Note

A Markdown Notes PWA — a Vite + React app served by a single Bun server, for reading and editing `.md` files stored on disk. No database; files are the source of truth.

## Goals

The goal is universal, secure access to personal notes — without requiring the user to set up Syncthing, Tailscale, or any other infrastructure on every device they use.

- **Secure** — Google OAuth (or email/password) with an approval allowlist; optional end-to-end encryption means the server itself can't read your notes even if compromised
- **Globally accessible** — works behind Tailscale Funnel (easiest), Cloudflare Tunnel, or any reverse proxy; no special software needed on client devices
- **Free-tier friendly** — designed to stay within free tiers of any services used

## Features

### Editor
- Two editing modes: **view** (WYSIWYG via TipTap) and **code** (raw Markdown via CodeMirror 6)
- Auto-save: debounce on keystroke + silent interval save; Ctrl+S for immediate save
- YAML frontmatter preserved on save; hidden in view mode, visible in code mode
- Image upload with drag-to-resize and size presets; audio and video embed support
- AI text transform and voice transcription (requires Gemini API key)

### File Management
- Sidebar file tree with create, rename, delete, and drag-and-drop move
- Right-click (desktop) / long-press (mobile) context menu per file and folder
- Note action menu (⋯): close tab, copy to clipboard, share, publish, delete
- Full-text and filename search (Ctrl+P)
- Recycle bin — soft delete with restore

### Sharing & Publishing
- **Share links** — generate a public read-only link for any note
- **Blog publishing** — publish notes to a per-user public blog at `/blog/<blogSlug>`
- **Discover feed** — public page at `/discover` listing all blogs and latest posts; unauthenticated `/` redirects here

### Security
- **End-to-end encryption (opt-in)** — a Vault Password, separate from your login, encrypts notes and attachments client-side; the server never holds enough information to decrypt them, even with full disk access. See [docs/e2e-encryption-architecture.md](docs/e2e-encryption-architecture.md).
- Email/password accounts (alongside Google), where the password can double as the Vault Password with no separate prompt
- Per-device trust, printed recovery key, password change, and Vault Key rotation — all without ever sending the password or key to the server
- **Encrypt existing notes** and **Disable encryption** wizards that convert a whole vault (notes, recycle bin, attachments) in place, resumably, with a decrypted `.zip` backup first (Disable is not offered for email/password accounts, whose login depends on the vault)
- Forgotten email/password login? The recovery key resets it from the login page ("Forgot password?")
- An account with no vault created behaves exactly as it always has — encryption never changes existing behavior

### App
- PWA — installable, works offline with background sync
- Dark / light / sepia / obsidian / high-contrast / system theme; configurable font size
- Google OAuth or email/password accounts, with an admin approval allowlist
- Per-user isolated vaults; all data stored as plain files on disk

### Programmatic access
- **API keys** — per-user Ed25519 keys (Settings → Manage API Keys); the server stores only the public half, and keys made for an encrypted vault can decrypt it
- **CLI** — [`@msareen/tinker-note-cli`](cli/README.md) (`tinkernote`): list, read, write, move, search and two-way `sync` with a local folder, from a terminal or a coding agent
- **MCP** — [`tinkernote mcp`](docs/mcp-server.md): a local stdio MCP server in the CLI that lets coding agents (Claude Code, Claude Desktop, Codex, Cursor, Gemini CLI) read, write and search notes. `tinkernote install` registers it, plus the agent skill, with the agents it finds. It runs on your machine, so an encrypted vault is decrypted there and the key never reaches the server

## Security model in short

- **Your notes are files on your own server.** With end-to-end encryption on (always for email/password accounts), the server stores ciphertext and never receives the Vault Password or key, so a stolen disk or a compromised server shows nothing readable. File names, folder structure, sizes and timestamps are **not** hidden, and notes you publish or share are public copies in plaintext. An opt-in *server-managed* mode lets the server read your vault (for search and remote MCP) and says so.
- Report a vulnerability privately: see [SECURITY.md](SECURITY.md). Contributing: [CONTRIBUTING.md](CONTRIBUTING.md). The hardening work and its status: [`feature/security-hardening/`](feature/security-hardening/README.md).

## Three components, three release channels

| Component | What | Where to get it | Tags |
|---|---|---|---|
| App / server | the Bun server and the web app | self-host (this repo, `bun run pm2:update`) | `app-v*` |
| CLI + local MCP server | `tinkernote` | `npm i -g @msareen/tinker-note-cli` | `cli-v*` |
| Desktop | Electron app, with a no-account Local mode | GitHub Releases | `desktop-v*` |

The **desktop installers are not code-signed yet**: Windows SmartScreen and macOS Gatekeeper will warn, and macOS cannot auto-update an unsigned app. Each release carries SHA-256 sums and a build-provenance attestation (`gh attestation verify <file> --repo msareen/tinker-note`); see [desktop/README.md](desktop/README.md).

Licensed under the [ISC License](LICENSE).

## Requirements

- [Bun](https://bun.sh) 1.x
- A directory on disk to store `.md` files
- Node.js 18+ and npm — only for building the CLI

## Local Development

```bash
git clone https://github.com/msareen/tinker-note.git
cd tinker-note
bun install
```

Create `.env.local` — either run the interactive setup wizard (Windows, macOS, Linux):

```bash
bun run setup
```

...or create it by hand:

```
ORGANIZER_DIR=/absolute/path/to/your/notes
NEXTAUTH_URL=http://localhost:3000
NEXTAUTH_SECRET=<openssl rand -base64 32>
```

```bash
bun run dev
```

Open [http://localhost:3000](http://localhost:3000).

> There is no auth-bypass mode. Open `/register` to create an email/password account, then set its
> `"approval"` to `"approved"` in `.users.json` (you're the first user, so nobody else can approve you).

## Running on a Server

### 1. Clone and install

```bash
git clone https://github.com/msareen/tinker-note.git
cd tinker-note
bun install
```

### 2. Configure environment

Run the interactive setup wizard — it prompts for each value, can save to `.env.local` (project-local) or persist the variables at the OS level (Windows user env vars via `setx`, or your shell profile on macOS/Linux), and creates `ORGANIZER_DIR` if it doesn't exist:

```bash
bun run setup
```

Or create `.env.local` by hand:

```
ORGANIZER_DIR=/home/user/notes
NEXTAUTH_URL=https://your-domain.com
NEXTAUTH_SECRET=           # openssl rand -base64 32
GOOGLE_CLIENT_ID=
GOOGLE_CLIENT_SECRET=
```

Make sure the directory exists:

```bash
mkdir -p /home/user/notes
```

### 3. Build and start

```bash
bun run build
bun run start
```

The app listens on port 3000 by default. To use a different port:

```bash
PORT=8080 bun run start
```

### 4. Run with PM2 (recommended for production)

```bash
bun add -g pm2

bun run pm2:start    # build + start on port 3000
# or
bun run pm2:start:80 # build + start on port 80

bun run pm2:save     # persist process list across reboots
pm2 startup          # follow the printed command to enable auto-restart
```

Deploy updates:

```bash
git pull && bun install && bun run pm2:update  # build + restart
```

Other PM2 commands:

```bash
bun run pm2:logs     # tail logs
bun run pm2:restart  # restart without rebuild
bun run pm2:stop     # stop
```

#### MCP (nothing to deploy)

There is no MCP process on the server. Each user runs the MCP server locally from the CLI (`npm i -g @msareen/tinker-note-cli && tinkernote auth && tinkernote install`), so an encrypted vault is never decrypted server-side. **Settings → Connect coding agents** shows the same steps. Full guide: [docs/mcp-server.md](docs/mcp-server.md).

### 5. Reverse proxy with Nginx (optional)

```nginx
server {
    listen 80;
    server_name your-domain.com;

    location / {
        proxy_pass http://localhost:3000;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection 'upgrade';
        proxy_set_header Host $host;
        proxy_cache_bypass $http_upgrade;
    }
}
```

```bash
sudo nginx -t && sudo systemctl reload nginx
```

### 6. Expose it publicly (Tailscale Funnel or Cloudflare Tunnel)

Both give you HTTPS without opening ports. Each has an idempotent script:

```bash
# Tailscale Funnel — no domain needed (https://<machine>.<tailnet>.ts.net)
bash scripts/setup-tailscale.sh
bash scripts/setup-funnel.sh          # the app

# Cloudflare Tunnel — your own domain; installs or updates the tunnel
bash scripts/setup-cloudflare-tunnel.sh yourdomain.com
bash scripts/setup-cloudflare-tunnel.sh             # re-run later to update (e.g. --app-port)
```

Guides: [Tailscale Funnel](docs/tailscale-funnel-setup.md) · [Cloudflare Tunnel](docs/setup-cloudflair-tunnel.md). Afterwards set `NEXTAUTH_URL` to the public URL.

## Customization

The `customization/` folder lets you white-label the app for a specific deployment without modifying any git-tracked source files. All changes are applied to the compiled output after `bun run build`.

### Config

Edit `public/customization-config.json` (all fields optional — defaults match the built-in values):

```json
{
  "appName": "Tinker Note",
  "appShortName": "Tinker Note",
  "appDescription": "Markdown notes reader and editor",
  "manifestId": "com.tinkernote.app",
  "loginTagline": "Private markdown notes",
  "blogTitle": "Blog",
  "blogSubtitle": "Published notes",
  "telegramBotName": "TinkerNoteBot",
  "telegramBotUrl": "https://t.me/TinkerNoteBot"
}
```

### Icons

Drop replacement icons into `customization/icons/` (gitignored):

```
customization/icons/192x192.png
customization/icons/512x512.png
```

They are copied over `public/icons/` during the build.

### How it works

`customization/customization.js` runs automatically at the end of `bun run build`. It patches:

- `public/manifest.json` — PWA name, short name, description, and ID
- `dist/manifest.json` and `dist/icons/` — the same changes applied to the build output

The app name, descriptions and blog headings are read from `customization/customization-config.json` by the server at runtime, so changing them needs a restart, not a rebuild. No source files are modified.

## User Vaults

Each user gets an isolated subfolder inside `ORGANIZER_DIR`. The mapping is stored in
`ORGANIZER_DIR/.users.json`:

```json
[
  {
    "email": "alice@gmail.com",
    "folderName": "alice",
    "approval": "approved"
  },
  {
    "email": "bob@gmail.com",
    "folderName": "bob",
    "approval": "approved"
  }
]
```

Add a user entry and create the matching folder before they sign in for the first time.
Email/password registration (`/register`) creates the folder for you.

### On-disk app state

Notes remain plain `.md` files. App metadata is kept in hidden JSON files beside the notes so it can sync with the same vault and stay out of the visible file tree.

See [docs/app-configuration.md](docs/app-configuration.md) for the full reference: directory layout, all configuration files and their fields, and data directories.

## Editor Options & Shortcuts

See [docs/editor-options.md](docs/editor-options.md) for the full reference: toolbar features, keyboard shortcuts, image resize, sidebar gestures, and TipTap extensions.

## Environment Variables

| Variable | Description |
|----------|-------------|
| `ORGANIZER_DIR` | Absolute path to the directory containing user vaults and `.users.json` |
| `PORT` | Port to listen on (default: 3000) |
| `NEXTAUTH_URL` | Public URL of the app (required). Also used as the canonical origin for Web Share Target redirects when running behind a reverse proxy. |
| `APP_URL` | Optional override for the public origin used by share-target redirects (defaults to `NEXTAUTH_URL`). |
| `NEXTAUTH_SECRET` | Random secret for JWT signing — `openssl rand -base64 32` |
| `GOOGLE_CLIENT_ID` | Google OAuth client ID |
| `GOOGLE_CLIENT_SECRET` | Google OAuth client secret |
| `GEMINI_API_KEY` | Google Gemini API key — required for AI text transform, voice transcription, and photo-note transcription |
| `GEMINI_MODEL` | Optional. Model for text transform and image transcription (default `gemini-3.8-flash`) |
| `GEMINI_VOICE_MODEL` | Optional. Model for voice notes (default `gemini-4-hydrogen`, chosen for how rarely it invents text from silence; Google routes `gemini-2.5-flash` to `gemini-3.5-flash-lite` since 2026-12-01 — see `lib/geminiConfig.ts`) |
| `ADMIN_EMAIL` | Email address granted admin access (user management panel). Optional — omit to disable admin features. |
