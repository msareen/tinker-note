# MarkNotes

A Markdown Notes PWA — a Next.js 14 web app for reading and editing `.md` files stored on disk. No database; files are the source of truth.

## Features

- WYSIWYG and raw code editing modes
- File tree sidebar with create, rename, delete, and move
- Full-text and filename search (Ctrl+P)
- Split-free two-mode editor: **wysiwyg** (rich text) or **code** (raw markdown)
- Auto-save with 2s debounce + Ctrl+S for immediate save
- PWA — installable, works offline for the app shell
- Dark / light / system theme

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

```bash
cp .env.local.example .env.local   # or create it manually
```

Edit `.env.local`:

```
ORGANIZER_DIR=/home/user/notes
```

Make sure the directory exists:

```bash
mkdir -p /home/user/notes
```

### 3. Build

```bash
npm run build
```

### 4. Start

```bash
npm start
```

The app listens on port 3000 by default. To use a different port:

```bash
PORT=8080 npm start
```

### 5. Run with PM2 (recommended for production)

```bash
npm install -g pm2

pm2 start npm --name "not-viewer" -- start
pm2 save
pm2 startup   # follow the printed command to enable auto-restart on reboot
```

To check logs:

```bash
pm2 logs not-viewer
```

### 6. Reverse proxy with Nginx (optional)

To serve the app on port 80/443, add a site config:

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

Then reload Nginx:

```bash
sudo nginx -t && sudo systemctl reload nginx
```

## Keyboard Shortcuts

| Shortcut | Action |
|----------|--------|
| Ctrl+S | Save immediately |
| Ctrl+P | Open search |
| Ctrl+W | Close current tab |
| Ctrl+Tab | Next tab |
| Ctrl+\ | Toggle sidebar |
| Escape | Close search / settings |

## Environment Variables

| Variable | Description |
|----------|-------------|
| `ORGANIZER_DIR` | Absolute path to the directory containing `.md` files |
| `PORT` | Port to listen on (default: 3000) |
