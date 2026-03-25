# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project Overview

**not-viewer** is a Markdown Notes PWA — a Next.js 14 (App Router) web app for reading and editing `.md` files stored on disk. No database; files are the source of truth. Designed for private-network use with a future React Native client consuming the same REST API.

## Commands

```bash
npm install
# Create .env.local with: ORGANIZER_DIR=/absolute/path/to/notes
npm run dev        # http://localhost:3000
npm run build
npm start          # production
```

No test runner is configured yet.

## Required Environment

`.env.local` must define:
```
ORGANIZER_DIR=/absolute/path/to/notes
```

All API routes resolve paths relative to `ORGANIZER_DIR`. Path traversal is prevented by sanitizing all inputs before `fs` operations.

## Architecture

### API Layer (`api/`)

Four REST endpoints, all returning JSON, all React-Native-compatible (no cookies/sessions):

- `GET/POST/PUT/DELETE /api/files` — file CRUD; `GET` without params returns cached file tree, `GET ?path=` returns file content
- `POST /api/files/rename` — rename/move (`{ oldPath, newPath }`)
- `GET/POST/DELETE /api/folders` — folder operations
- `GET /api/search?q=` — full-text + filename search across all `.md` files

Every write operation must call `invalidateCache()` from `lib/fileCache.ts`.

### Server-Side Cache (`lib/fileCache.ts`)

Module-level singleton (`let cache: CacheEntry | null`). Lazily populated on first `GET /api/files`. Set to `null` on any write. Rebuilt from disk on next read. Excludes hidden files/folders (`.` prefix) and non-`.md` files. Does not survive server restarts.

### Client State (`store/editorStore.ts`)

Zustand store tracking: `openTabs` (path + isDirty + content), `activeTabPath`, `viewMode` (edit/split/preview), `sidebarOpen`. Tab state is not persisted across page loads.

### Markdown Pipeline (`lib/markdown.ts`)

`remark` → `remark-html` with `remark-gfm` (GFM tables/strikethrough/task lists) + `rehype-highlight` (syntax highlighting) + `isomorphic-dompurify` (sanitization).

### Editor

CodeMirror 6 (`@uiw/react-codemirror` + `@codemirror/lang-markdown`). Three view modes: Edit, Split (50/50), Preview. Auto-save debounced at 2000ms → `PUT /api/files`. Last mode persisted in localStorage.

### URL Structure

Active file path is encoded in the URL: `/editor/path/to/file.md` (catch-all route `app/editor/[[...path]]/page.tsx`).

## Key Implementation Details

- **File tree** only includes `.md` files and folders; hidden entries are excluded
- **Folder delete** is guarded — only allowed if empty
- **Settings** (theme, font size, auto-save delay, view preference) are all localStorage-only
- **Folder expand state** persisted in localStorage keyed by folder path
- **PWA** via `next-pwa`: app shell cached with StaleWhileRevalidate; API routes are network-only
- **Out of scope for v1:** auth, image upload, drag-and-drop file move (`v1.1`), `chokidar` watch, git integration, multi-user
