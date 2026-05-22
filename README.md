# Tinker Note

A Markdown Notes PWA — a Next.js 16 web app for reading and editing `.md` files stored on disk. No database; files are the source of truth.

## Goals of the Project
- This is an addition to its sister project https://github.com/msareen/not-bot
- The goal of this project is to provide universal access to notes securely. (The main developer at home might do the Syncthing and Tailscale tinkering, but we can't expect that from everyone.) You might have a restricted computer like an office machine where installing these apps is not allowed or recommended.
- Secure Access: Google OAuth limited to a whitelist of allowed users.
- Global Access: Tailscale Funnel for simple global access, Cloudflare for custom domains and more secure setups.
    - If you can install Tailscale (it is easy, fast, and the most secure option), there is no need for the above global access setup.
- Remain in the free tier of premium services.
- Independent: complements not-bot but remains free from its influence for the most part.


## Features

- Two editing modes: **view** (WYSIWYG via TipTap) and **code** (raw markdown via CodeMirror 6)
- Sidebar file tree with create, rename, delete, and drag-and-drop move
- Long-press drag on mobile (300ms), click-drag on desktop
- Right-click context menu per file/folder: rename, delete, new file/folder
- Note action menu (⋯): close tab, copy to clipboard, delete
- Full-text and filename search (Ctrl+P)
- Auto-save: 2s debounce on keystroke + silent 10s interval; Ctrl+S for immediate save
- YAML frontmatter hidden in view mode, visible in code mode
- PWA — installable, offline app shell
- Dark / light / obsidian / system theme, configurable font size
- Google OAuth authentication with email mapping via `.users.json`
- Auth bypass mode (`AUTH_DISABLED=true`) for local/trusted-network use — no Google credentials needed

## Requirements

- [Bun](https://bun.sh) 1.x
- A directory on disk to store `.md` files

## Local Development

```bash
git clone https://github.com/msareen/tinker-note.git
cd tinker-note
bun install
```

Create `.env`:

```
ORGANIZER_DIR=/absolute/path/to/your/notes
AUTH_DISABLED=true
```

```bash
bun run dev
```

Open [http://localhost:3000](http://localhost:3000).

> When `AUTH_DISABLED=true`, a `local@localhost` user is auto-registered in `.users.json`
> and a `local/` vault folder is created inside `ORGANIZER_DIR` on first request.

## Running on a Server

### 1. Clone and install

```bash
git clone https://github.com/msareen/tinker-note.git
cd tinker-note
bun install
```

### 2. Configure environment

Create `.env`:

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
- `.next/server/app/` — server component bundles (app name, descriptions, blog headings)
- `.next/static/chunks/` — client bundles (login page, Telegram bot info)

No source files are modified — only the compiled output.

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
In `AUTH_DISABLED` mode this is handled automatically.

### On-disk app state

Notes remain plain `.md` files. App metadata is kept in hidden JSON files beside the
notes so it can sync with the same vault and stay out of the visible file tree.

Example structure:

```text
ORGANIZER_DIR/
  .users.json
  alice/
    Work.md
    Projects/
      Roadmap.md
    .app-state.json
    .media.json
    .shares.json
    .blog.json
    .media/
      image-id.jpg
    .recycle/
      .recycle.json
      deleted-note__uuid.md
```

Hidden state files:

| Path | Purpose |
|------|---------|
| `ORGANIZER_DIR/.users.json` | Global login-to-vault mapping. |
| `<vault>/.app-state.json` | Cross-device app state: recent notes, sidebar ordering, and pinned paths. |
| `<vault>/.media.json` | Media library index for files in `.media/`. |
| `<vault>/.shares.json` | Share-link tokens and target note paths. |
| `<vault>/.blog.json` | Published blog entry index. |
| `<vault>/.recycle/.recycle.json` | Recycle bin index for files moved into `.recycle/`. |

Example `.app-state.json`:

```json
{
  "recents": ["Work.md", "Projects/Roadmap.md"],
  "ordering": {
    "userRoot": ["Work.md", "Projects"],
    "Projects": ["Roadmap.md"],
    "__pinned__": ["Projects/Roadmap.md"]
  }
}
```

Hidden files and folders are skipped by the note tree, search, manifest, and folder
builders. The markdown files remain the primary user data; these JSON files only
store application state around them.

Older vaults may still have `<vault>/.order.json`. Run `bun run migrate-schema`
to merge that legacy ordering file into `<vault>/.app-state.json`; the script writes
timestamped backups before removing the old `.order.json`.

## Keyboard Shortcuts

| Shortcut | Action |
|----------|--------|
| Ctrl+S | Save immediately |
| Ctrl+P | Open search |
| Ctrl+W | Close current tab |
| Ctrl+\ | Toggle sidebar |
| Escape | Close search / settings |

## Environment Variables

| Variable | Description |
|----------|-------------|
| `ORGANIZER_DIR` | Absolute path to the directory containing user vaults and `.users.json` |
| `PORT` | Port to listen on (default: 3000) |
| `AUTH_DISABLED` | Set to `true` to bypass Google OAuth. **Local/trusted network only — never use on a public URL.** |
| `NEXTAUTH_URL` | Public URL of the app (required when `AUTH_DISABLED=false`). Also used as the canonical origin for Web Share Target redirects when running behind a reverse proxy. |
| `APP_URL` | Optional override for the public origin used by share-target redirects (defaults to `NEXTAUTH_URL`). |
| `NEXTAUTH_SECRET` | Random secret for JWT signing — `openssl rand -base64 32` |
| `GOOGLE_CLIENT_ID` | Google OAuth client ID |
| `GOOGLE_CLIENT_SECRET` | Google OAuth client secret |
