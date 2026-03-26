# Not(e) Viewer

A Markdown Notes PWA — a Next.js 15 web app for reading and editing `.md` files stored on disk. No database; files are the source of truth.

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

## Requirements

- Node.js 18+
- A directory on disk to store `.md` files

## Local Development

```bash
git clone https://github.com/msareen/not-viewer.git
cd not-viewer
npm install
```

Create `.env.local`:

```
ORGANIZER_DIR=/absolute/path/to/your/notes
```

```bash
npm run dev
```

Open [http://localhost:3000](http://localhost:3000).

## Running on a Server

### 1. Clone and install

```bash
git clone https://github.com/msareen/not-viewer.git
cd not-viewer
npm install
```

### 2. Configure environment

Create `.env.local`:

```
ORGANIZER_DIR=/home/user/notes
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
| `ORGANIZER_DIR` | Absolute path to the directory containing `.md` files |
| `PORT` | Port to listen on (default: 3000) |
