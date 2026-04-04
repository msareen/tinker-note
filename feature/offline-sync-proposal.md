# Offline-First Sync: Requirements & Solution Proposal

## Context

This is a personal markdown notes app running on a Raspberry Pi (`aibot1`) at home,
exposed publicly via Cloudflare Tunnel at `tinkernote.in`. The Pi is on a home network
and can go down at any time.

Notes are plain `.md` files on disk under `ORGANIZER_DIR/{userEmail}/`. They are written
and modified by **multiple independent writers**, none of which coordinate with each other:

- **The app itself** (via API)
- **Obsidian** (desktop/mobile editor)
- **Syncthing** (file sync, may propagate changes from other devices)
- **Telegram Bot** (AI-assisted note capture, writes via Claude Code CLI)

The app is a Next.js 15 (App Router) project, managed by PM2 (`note-viewer`), with an
existing file tree cache (`lib/fileCache.ts`) and `@ducanh2912/next-pwa` already configured.
Each user has their own subdirectory; the server is multi-user with Google OAuth.

---

## Problem Statement

When the Pi is unreachable (power cut, network drop, router restart), the app is
completely inaccessible — no reads, no writes. The user needs **at minimum read access**
to their notes when offline or when the Pi is down.

---

## Requirements

### Functional

- **R1** — Notes must be readable in the browser even when the Pi is unreachable
- **R2** — The client must detect when the Pi is online vs offline and show a clear indicator
- **R3** — Sync must pick up changes made by *any* writer (Obsidian, Syncthing, Telegram bot,
  the app itself), not just changes made through the app
- **R4** — Only *changed* notes should be fetched during a sync cycle, not all notes
- **R5** — Deletions made on the Pi must be reflected in the client cache
- **R6** — The sync mechanism must not require any coordination or awareness from external
  writers (Obsidian, Syncthing, Telegram bot)

### Non-Functional

- **NF1** — Manifest generation must not be a bottleneck; Pi should handle it in <100ms
  even for large note collections
- **NF2** — No additional infrastructure required (no Redis, no database, no separate sync
  server)
- **NF3** — Must work within the existing Next.js + PM2 deployment on the Pi
- **NF4** — PWA offline support should be leveraged where it already exists

### Out of Scope (for now)

- Real-time collaborative editing
- Three-way merge conflict resolution (last-write-wins by mtime is acceptable)

---

## Proposed Solution

### Core Idea: Bidirectional Sync — Filesystem-as-Manifest + IndexedDB as Local Truth

IndexedDB is the **primary read/write store** on the client. The Pi filesystem is the
**persistent store**. Neither is unconditionally authoritative — whichever side has the
newer `mtime` for a given note wins (last-write-wins).

The filesystem already tracks `mtime` (last modified time) for every file. Instead of
maintaining a separate manifest file (which would require all writers to update it — an
impossible coordination requirement), we expose a lightweight `/api/manifest` endpoint
that walks the user's note directory and returns a `{ relativePath → mtime }` map.

The client polls this endpoint periodically, diffs it against IndexedDB mtimes, and
resolves each note in one of four ways:

| Situation | Action |
|---|---|
| Only on server | Pull from server → store in IndexedDB |
| Only in IndexedDB | Push to server → write to disk |
| Server newer (higher mtime) | Pull from server → overwrite IndexedDB |
| Client newer (higher mtime) | Push to server → overwrite disk |
| Pi unreachable | Skip sync, client reads/writes IndexedDB only |

Writes made while the Pi is offline are stored in IndexedDB with the client-generated
`mtime`. When the Pi comes back online, the next sync cycle will detect the client is
newer and push those changes to disk automatically. The server stamps the file with the
client-supplied mtime (via `fs.utimes`) so the filesystem timestamp reflects when the
note was actually written, not when the Pi came back online.

---

### Server: `/api/manifest`

**Behaviour:**
- Requires auth (same cookie-based session as all `/api/` routes — calls `requireAuth()` from `lib/apiAuth.ts`)
- Walks the user's `userBaseDir` recursively, collects all `.md` files
- Returns `{ notes: { [relativePath]: { mtime: number } }, generatedAt: number }`
- Response is cached **in memory** per user with a short TTL (e.g. 15 seconds)
- On any app write, the cache is invalidated immediately alongside the existing `invalidateCache(userEmail)` call
- For external writes (Obsidian, Syncthing, Telegram bot), the TTL expiry handles discovery automatically — no watcher or coordination needed

**Codebase alignment:**
- `lib/fileSystem.ts` → `buildFileTree()` already calls `fs.stat()` and stores `mtime` per file.
  The new `buildManifest(baseDir)` function in `lib/manifest.ts` reuses the same recursive
  `fs.readdir` walk — no new I/O pattern needed.
- The cache is a `Map<userEmail, { data, builtAt }>`, exactly parallel to `lib/fileCache.ts`
  which is also a `Map<userEmail, CacheEntry>`.
- `invalidateManifestCache(userEmail)` must be called alongside `invalidateCache(userEmail)`
  in all 6 existing write routes: `POST/PUT/DELETE /api/files`, `POST/DELETE /api/folders`,
  and `POST /api/files/rename`.

**Why in-memory, not on-disk?**
- A manifest file would need to be kept in sync by all writers — not feasible
- In-memory cache is local to the Next.js process, always consistent with a fresh walk
- PM2 restart wipes the cache; first request after restart triggers a fresh walk (acceptable)

**Performance:**
- Directory walk on Pi for ~500 files: ~20–50ms
- With 15s TTL, worst-case walk frequency is 4 times/minute regardless of client count
- Response payload for 500 notes: ~30–50KB (path strings + timestamps)

**Rough shape:**

```ts
// lib/manifest.ts
interface ManifestEntry { mtime: number }
interface ManifestResponse { notes: Record<string, ManifestEntry>; generatedAt: number }
interface CacheEntry { data: ManifestResponse; builtAt: number }

const caches = new Map<string, CacheEntry>()  // keyed by userEmail, same as fileCache.ts
const TTL_MS = 15_000

export async function getManifest(userEmail: string, userBaseDir: string): Promise<ManifestResponse> {
  const cached = caches.get(userEmail)
  if (cached && Date.now() - cached.builtAt < TTL_MS) return cached.data
  const data = await buildManifest(userBaseDir)  // walks userBaseDir via fs.readdir recursive
  caches.set(userEmail, { data, builtAt: Date.now() })
  return data
}

export function invalidateManifestCache(userEmail: string): void {
  caches.delete(userEmail)
}
```

---

### Client: IndexedDB Schema

The app already has an IndexedDB database (`tinker-note-docs`) with a `documents` store
managed by `lib/docCache.ts`. That store handles conflict detection for **currently open
tabs** and is not touched by this feature.

The offline sync adds a **second store** (`notes`) to the same database (DB version bump
required in `lib/docCache.ts` `onupgradeneeded` handler). Uses raw `indexedDB` API,
following the existing patterns in `lib/docCache.ts` — no third-party library needed.

```ts
// New store: "notes" in the existing "tinker-note-docs" DB
interface CachedNote {
  path: string;        // key, e.g. "work/standup.md"
  mtime: number;       // authoritative mtime — updated on every local write
  content: string;     // raw markdown
  syncedAt: number;    // timestamp of last successful push/pull with Pi
  dirty: boolean;      // true = written locally, not yet confirmed synced to Pi
}
```

A second small store `meta` (also new) holds sync state:

```ts
interface SyncMeta {
  key: 'lastSync';
  manifestFetchedAt: number;
  piOnline: boolean;
}
```

`dirty: true` marks notes written while the Pi was offline. On reconnect, these are
prioritised in the sync cycle — pushed to the Pi before pulling anything down.

---

### Client: Online Detection

Online status is determined by **two complementary layers**:

**Layer 1 — Manifest fetch is the health check**

There is no separate ping endpoint. Every sync cycle starts by fetching `/api/manifest`.
The outcome of that fetch is the ground truth for Pi reachability:

- Fetch succeeds → Pi reachable → proceed with sync
- Fetch throws (network error, timeout) → Pi unreachable → skip sync, work from IndexedDB
- Fetch returns 503/504 → Pi down → same as above
- Fetch returns 401 → session expired → redirect to `/login`, do not retry

**Layer 2 — Browser `online`/`offline` events for faster recovery**

`navigator.onLine` and the browser's native events detect when the device regains a
network connection. This triggers an immediate sync attempt instead of waiting up to 30s:

```ts
window.addEventListener('online', () => triggerSyncNow())
window.addEventListener('offline', () => setOfflineIndicator())
```

Important caveat: the `online` event only means the browser has *a* network connection —
not that the Pi specifically is reachable (e.g. you could be on a cafe WiFi with the
home tunnel still down). So the `online` event triggers an early sync attempt, but the
manifest fetch is still what confirms Pi reachability.

The `offline` event can immediately flip the indicator to 🟡 without waiting for the
next manifest fetch to fail — a small UX improvement.

**Combined hook shape (`hooks/useSyncLoop.ts`):**

```ts
useEffect(() => {
  runSync()                                        // on mount
  const interval = setInterval(runSync, 30_000)   // every 30s
  window.addEventListener('online', runSync)       // faster recovery on reconnect
  return () => {
    clearInterval(interval)
    window.removeEventListener('online', runSync)
  }
}, [])
```

---

### Client: Sync Loop

Lives in `hooks/useSyncLoop.ts`, called from `components/layout/AppShell.tsx` (the
existing client shell that already runs `useEditor`, `useFileTree`, and manages Zustand
state).

```
1. Fetch /api/manifest
   → 401 (session expired): redirect to /login — do NOT retry
   → FAIL (network error / timeout / 5xx): Pi is offline
       - Set piOnline: false in SyncMeta
       - Set OfflineIndicator to 🟡
       - Client reads and writes IndexedDB (notes store) normally (dirty: true on writes)
       - Stop sync cycle until next interval or 'online' event
   → SUCCESS: Pi is online, proceed

2. Push dirty notes first (written offline, client is newer)
   → For each note in IndexedDB "notes" store where dirty === true:
       - PUT /api/files with { path, content, mtime: note.mtime }
       - Server writes file and calls fs.utimes to stamp with client mtime
       - On success: set dirty = false, update syncedAt

3. Diff manifest against IndexedDB
   → Note only on server          → pull → upsert IndexedDB (dirty: false)
   → Note only in IndexedDB       → push → write to Pi disk
   → Server mtime > client mtime  → pull → overwrite IndexedDB
   → Client mtime > server mtime  → push → overwrite Pi disk
   → mtimes equal                 → no-op

4. Handle deletions
   → In IndexedDB but absent from manifest AND not dirty → delete from IndexedDB
   → Dirty note absent from manifest → push it (recreate on Pi)

5. Update SyncMeta (lastSync timestamp, piOnline: true)
6. Update OfflineIndicator to 🟢
```

All reads in the UI come from IndexedDB. The API is only touched during sync cycles.

---

### Connection Status Indicator

The existing `components/ui/RevalidationBar.tsx` is a save-progress animation — it should
be left as-is. A separate `OfflineIndicator` component (small persistent widget, e.g.
bottom-right corner) shows the Pi connection state derived from `SyncMeta` in IndexedDB:

| State | Indicator |
|---|---|
| Pi reachable, synced recently | 🟢 Synced — `2 min ago` |
| Pi reachable, sync in progress | 🔵 Syncing... |
| Pi unreachable, reading from cache | 🟡 Offline — cached `Mar 29, 10:45` |
| IndexedDB empty and Pi unreachable | 🔴 No cache available |

The indicator derives from `SyncMeta` in IndexedDB and does not require a separate
health-check endpoint — the manifest fetch *is* the health check.

---

### Handling the Pi Coming Back Online

When the sync loop detects the Pi is reachable again (either via 30s poll or `online` event):
1. Push all `dirty: true` notes to the Pi first (with client mtime via `fs.utimes`)
2. Run a full manifest diff — pull anything the Pi has that is newer (e.g. changes made
   by Obsidian or Syncthing while the client was working offline)
3. Conflict rule: if both sides changed the same note, **client wins** (higher local mtime)
   since the user was actively editing offline
4. Update status indicator to 🟢

Offline edits are never silently lost — they always get a push attempt on reconnect.

---

## Implementation Plan

### Phase 1 — Server Side

1. Add `buildManifest(baseDir: string)` in `lib/manifest.ts` — reuses the same
   `fs.readdir` recursive walk as `buildFileTree()` in `lib/fileSystem.ts`, returns
   `Record<string, { mtime: number }>`
2. Add in-memory TTL cache `Map<userEmail, { data, builtAt }>` with
   `invalidateManifestCache(userEmail)` — mirrors `lib/fileCache.ts` pattern exactly
3. Call `invalidateManifestCache(userEmail)` alongside `invalidateCache(userEmail)` in all
   six write routes: `POST/PUT/DELETE /api/files`, `POST/DELETE /api/folders`,
   `POST /api/files/rename`
4. Add `GET /api/manifest` route — calls `requireAuth()`, then
   `getManifest(email, userBaseDir)`
5. Update `PUT /api/files` to accept optional `mtime?: number` in request body; when
   present, call `fs.utimes(filePath, new Date(mtime * 1000), new Date(mtime * 1000))`
   after the write so the filesystem mtime matches the client's offline timestamp

### Phase 2 — Client Side: Read from IndexedDB

1. Bump DB version in `lib/docCache.ts`; add `notes` and `meta` object stores in
   `onupgradeneeded` (existing `documents` store untouched)
2. Add `lib/noteCache.ts` with typed helpers for the `notes` and `meta` stores —
   following the raw IndexedDB pattern already in `lib/docCache.ts`
3. On app boot in `AppShell.tsx`, hydrate file list from the `notes` store (works
   offline immediately); fall back to API if IndexedDB is empty

### Phase 3 — Client Side: Sync Loop

1. Build `hooks/useSyncLoop.ts` implementing the full bidirectional diff + online
   detection logic above
2. Handle `dirty: true` flag on all local writes to the `notes` store
3. Call `useSyncLoop()` from `AppShell.tsx` — runs on mount, 30s interval, and on
   browser `online` event
4. Push dirty notes (with mtime) before pulling on each sync cycle
5. 401 responses: redirect to `/login` — do not retry

### Phase 4 — Connection Status UI

1. `SyncMeta` store reads already covered by `lib/noteCache.ts` (Phase 2)
2. Add `components/ui/OfflineIndicator.tsx` — reads `SyncMeta`, renders 🟢/🟡/🔴 widget
3. Mount `<OfflineIndicator />` in `AppShell.tsx` layout (alongside existing
   `<RevalidationBar />`)

### Phase 5 — PWA Integration (optional polish)

1. Verify `@ducanh2912/next-pwa` service worker caches the app shell so the UI loads offline
2. `/api/` routes are already `NetworkOnly` in `next.config.js` — no change needed
3. IndexedDB data survives SW cache invalidation — no extra work needed here

---

## Resolved Questions

| Question | Answer |
|---|---|
| Does `buildFileTree()` already collect mtime? | Yes — `Math.floor(stat.mtimeMs / 1000)` per file in `lib/fileSystem.ts` |
| Where are the write paths that need `invalidateManifestCache`? | 6 routes already call `invalidateCache(userEmail)` — add alongside each |
| Does `PUT /api/files` accept client-supplied mtime? | No — must add `mtime?` param + `fs.utimes()` call (Phase 1, step 5) |
| Is any IndexedDB library already installed? | No — use raw IndexedDB following `lib/docCache.ts` patterns |
| Where should the sync loop live? | `hooks/useSyncLoop.ts`, called from `components/layout/AppShell.tsx` |
| Does Cloudflare Tunnel pass through fetch calls? | Yes — standard HTTP, no issues with polling |
| Is the note write path a single route? | Yes — `PUT /api/files` with `{ path, content }` body |
| Is the cache per-user? | Yes — `lib/fileCache.ts` is `Map<userEmail, CacheEntry>`; manifest must match |
| What DB and store names are already in use? | DB: `tinker-note-docs`, store: `documents` (`lib/docCache.ts`) |
| How is online status detected? | Two layers: manifest fetch (ground truth) + browser `online`/`offline` events (speed) |
| Should client mtime be honoured on the server? | Yes — bidirectional sync requires `fs.utimes` after write |
