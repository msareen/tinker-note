# Not(e) Viewer

A Markdown Notes PWA — a Next.js 15 web app for reading and editing `.md` files stored on disk. No database; files are the source of truth.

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
- Dark / light / system theme, configurable font size
- Google OAuth authentication with email whitelist (`ALLOWED_USERS`)
- Auth bypass mode (`AUTH_DISABLED=true`) for local/trusted-network use — no Google credentials needed

## Requirements

- Node.js 20+
- A directory on disk to store `.md` files

## Local Development

```bash
git clone https://github.com/msareen/not-viewer.git
cd not-viewer
npm install
```

Create `.env`:

```
ORGANIZER_DIR=/absolute/path/to/your/notes
AUTH_DISABLED=true
```

```bash
npm run dev
```

Open [http://localhost:3000](http://localhost:3000).

> When `AUTH_DISABLED=true`, a `local@localhost` user is auto-registered in `.users.json`
> and a `local/` vault folder is created inside `ORGANIZER_DIR` on first request.

## Running on a Server

### 1. Clone and install

```bash
git clone https://github.com/msareen/not-viewer.git
cd not-viewer
npm install
```

### 2. Configure environment

Create `.env`:

```
ORGANIZER_DIR=/home/user/notes
NEXTAUTH_URL=https://your-domain.com
NEXTAUTH_SECRET=           # openssl rand -base64 32
GOOGLE_CLIENT_ID=
GOOGLE_CLIENT_SECRET=
ALLOWED_USERS=you@gmail.com,friend@gmail.com
```

Make sure the directory exists:

```bash
mkdir -p /home/user/notes
```

### 3. Build and start

```bash
npm run build
npm start
```

The app listens on port 3000 by default. To use a different port:

```bash
PORT=8080 npm start
```

### 4. Run with PM2 (recommended for production)

```bash
npm install -g pm2

npm run pm2:start    # start on port 3000
# or
npm run pm2:start:80 # start on port 80

npm run pm2:save     # persist process list across reboots
pm2 startup          # follow the printed command to enable auto-restart
```

Deploy updates:

```bash
git pull && npm install && npm run pm2:update  # build + restart
```

Other PM2 commands:

```bash
npm run pm2:logs     # tail logs
npm run pm2:restart  # restart without rebuild
npm run pm2:stop     # stop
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

## User Vaults

Each user gets an isolated subfolder inside `ORGANIZER_DIR`. The mapping is stored in
`ORGANIZER_DIR/.users.json`:

```json
{
  "alice": { "email": "alice@gmail.com", "folderName": "alice" },
  "bob":   { "email": "bob@gmail.com",   "folderName": "bob" }
}
```

Add a user entry and create the matching folder before they sign in for the first time.
In `AUTH_DISABLED` mode this is handled automatically.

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
| `NEXTAUTH_URL` | Public URL of the app (required when `AUTH_DISABLED=false`) |
| `NEXTAUTH_SECRET` | Random secret for JWT signing — `openssl rand -base64 32` |
| `GOOGLE_CLIENT_ID` | Google OAuth client ID |
| `GOOGLE_CLIENT_SECRET` | Google OAuth client secret |
| `ALLOWED_USERS` | Comma-separated list of allowed Google account emails |
