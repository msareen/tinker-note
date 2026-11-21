# Code Structure

Tinker Note is a Next.js 16 (App Router) Markdown PWA. Files on disk are the source of truth — no database. Designed for private-network use with a future React Native client consuming the same REST API.

---

## Root Config Files

| File | Purpose |
|---|---|
| `next.config.js` | Next.js config; PWA setup via `@ducanh2912/next-pwa`, service worker rules |
| `tailwind.config.js` | Tailwind CSS config with custom theme variables |
| `postcss.config.js` | PostCSS config (required by Tailwind) |
| `tsconfig.json` | TypeScript config; `@/` path alias maps to project root |
| `proxy.ts` | Next.js middleware (renamed from `middleware.ts` for Next 16+); JWT auth guard — redirects unauthenticated page requests to `/login`, returns 401 for unauthenticated API calls; `/blog/*`, `/discover`, and public blog API routes bypass auth |
| `package.json` | Dependencies and scripts (`bun run dev`, `bun run build`, `bun run pm2:update`, `bun run mcp:*`) |
| `ecosystem.mcp.config.cjs` | pm2 process definition for the standalone MCP server (`tinker-note-mcp`) |

---

## `app/` — Next.js App Router

### Pages

| File | Purpose |
|---|---|
| `app/layout.tsx` | Root layout; wraps app in `<AuthProvider>` (next-auth SessionProvider) |
| `app/page.tsx` | Root route `/`; redirects authenticated users to `/editor`, unauthenticated users to `/discover` |
| `app/editor/page.tsx` | Main editor page; renders `<AppShell>` |
| `app/login/page.tsx` | Login page; "Sign in with Google" button, error display for denied users |
| `app/signup/page.tsx` | Self-signup request page |
| `app/signup/complete/page.tsx` | Post-signup confirmation page |
| `app/pending/page.tsx` | Shown to users awaiting admin approval |
| `app/discover/page.tsx` | Public landing page — blog cards (all users) + global chronological feed of latest posts (top 20); no auth required |
| `app/blog/page.tsx` | Redirects to `/discover` |
| `app/blog/[blogSlug]/page.tsx` | Per-user blog listing; shows `blogDisplayName` (falls back to `formatSlug(blogSlug)`); paginated 10 per page |
| `app/blog/[blogSlug]/[...slug]/page.tsx` | Individual blog post page; server-side markdown render |
| `app/share/[token]/page.tsx` | Public share page for a note shared via token |

### API Routes

**Files**
| Route | Method(s) | Purpose |
|---|---|---|
| `app/api/files/route.ts` | GET, POST, PUT, DELETE | File CRUD; GET without params returns cached file tree, GET `?path=` returns file content |
| `app/api/files/rename/route.ts` | POST | Rename or move a file/folder `{ oldPath, newPath }` |
| `app/api/folders/route.ts` | GET, POST, DELETE | Folder list, create, delete (only if empty) |
| `app/api/search/route.ts` | GET `?q=` | Full-text + filename search across all `.md` files |
| `app/api/render/route.ts` | POST | Server-side markdown → HTML render (used by the public blog/share pages) |
| `app/api/media/route.ts` | GET | Serve a media file by `?path=` |
| `app/api/media/upload/route.ts` | POST | Upload image/audio/video to the media store |
| `app/api/media/list/route.ts` | GET | List all entries in `.media.json` |
| `app/api/manifest/route.ts` | GET | Returns `{ notes: { path: { mtime } } }` — used by sync loop for diff |
| `app/api/order/route.ts` | GET, PUT | Read/write sidebar ordering from `.app-state.json` |
| `app/api/order/pin/route.ts` | PUT | Pin or unpin a path in the sidebar |
| `app/api/app-state/recents/route.ts` | GET, PUT | Read/write recent files list in `.app-state.json` |
| `app/api/recycle/route.ts` | GET, DELETE | List recycle bin contents; permanently delete |
| `app/api/recycle/restore/route.ts` | POST | Restore a file from the recycle bin |
| `app/api/share/route.ts` | GET, POST, DELETE | Create, list, revoke share tokens |
| `app/api/share/status/route.ts` | GET | Check if the current file has an active share token |
| `app/api/blog/route.ts` | GET | List all published blog posts |
| `app/api/blog/post/route.ts` | GET `?path=` | Fetch a single published blog post (HTML + metadata) |
| `app/api/blog/status/route.ts` | GET | Map of published file paths → publish timestamps |
| `app/api/blog/publish/route.ts` | POST | Publish a note to the blog; `.blog.json` is the sole source of publish state — the note itself is never rewritten |
| `app/api/blog/unpublish/route.ts` | POST | Unpublish a note from the blog |
| `app/api/blog/media/route.ts` | GET | Serve blog-scoped media files |
| `app/api/blog/config/route.ts` | GET, PUT | Read/write blog config (`blogName` URL slug + `blogDisplayName`); GET auto-generates `blogName` if missing; PUT validates format, checks uniqueness across all users, and syncs `blogSlug` in `.users.json` |
| `app/api/vault/route.ts` | GET, PUT | Read/write `.vault.json` (E2EE key material: KDF salt/params, wrapped Vault Key, identity public key); PUT enforces compare-and-swap on `rev` |
| `app/api/ai/transcribe/route.ts` | POST | Transcribe audio via Gemini; returns text |
| `app/api/ai/transcribe-image/route.ts` | POST | Transcribe/describe an already-uploaded image via Gemini; returns text |
| `app/api/ai/transform/route.ts` | POST | Transform a markdown selection via AI prompt |
| `app/api/admin/users/route.ts` | GET, POST, DELETE | Admin: list, approve, remove users from `.users.json` |
| `app/api/auth/[...nextauth]/route.ts` | GET, POST | NextAuth.js Google OAuth handler |
| `app/api/signup/route.ts` | POST | Submit a signup request (writes to pending list) |
| `app/api/mcp-config/route.ts` | GET | Public URL of the MCP server (`MCP_PUBLIC_URL`, or `null`) for Settings → MCP; authenticated, exposes nothing else |
| `app/share-target/route.ts` | POST | PWA Web Share Target handler; accepts shared audio/images, processes them, redirects to editor |

---

## `components/` — React Components

### `components/layout/`

| File | Purpose |
|---|---|
| `AppShell.tsx` | Thin viewport router (~18 lines); detects `isLg` (≥1024px) and renders `AppShellDesktop` or `AppShellMobile` |
| `AppShellDesktop.tsx` | Desktop layout: resizable sidebar in document flow, draft mode (blank editor when no tabs open), resize handle; uses `useAppShellCore(true)` + `useSidebarResize` |
| `AppShellMobile.tsx` | Mobile layout: fixed full-width sidebar overlay, backdrop dimmer, auto-close sidebar on file open; uses `useAppShellCore(false)` |
| `Breadcrumb.tsx` | Top bar showing current file path; contains the ⋯ note menu and view-mode toggle (view/code) |
| `NoteMenu.tsx` | Dropdown from Breadcrumb ⋯ button; close tab, copy to clipboard, delete file, share, publish to blog |
| `HelpModal.tsx` | Keyboard shortcut reference modal |

### `components/Editor/`

| File | Purpose |
|---|---|
| `WysiwygPane.tsx` | TipTap rich-text editor (view mode); handles frontmatter stripping, content sync, image context menu, floating `+` media button |
| `EditorPane.tsx` | CodeMirror 6 raw markdown editor (code mode); exposes `EditorView` ref via `onViewReady` |
| `WysiwygToolbar.tsx` | Formatting toolbar for view mode (bold, italic, headings, lists, tables, links, alignment, colour, etc.) |
| `Toolbar.tsx` | Formatting toolbar for code mode (markdown shortcuts inserted at cursor) |
| `ResizableImage.ts` | TipTap `Image` extension with drag-to-resize (desktop) and pinch-to-zoom (mobile); serialises pixel width as `![alt\|w:NNN](media://...)` |
| `TabIndent.ts` | TipTap extension that inserts two spaces on Tab (outside list items) |
| `AudioBlock.tsx` | TipTap extension that renders `<audio>` HTML nodes as playable blocks in the editor |
| `MermaidCodeBlock.tsx` | TipTap extension that renders fenced ` ```mermaid ` blocks as live diagrams |
| `EditorAiDock.tsx` | Floating AI assistant panel attached to the editor; voice recording, text transform, review/accept/reject AI suggestions |
| `TreeAiDock.tsx` | AI dock integrated into the sidebar footer; file-aware AI actions (summarise, create notes from voice) |

### `components/Sidebar/`

| File | Purpose |
|---|---|
| `FileTree.tsx` | Renders the full file tree with drag-and-drop reorder/move via `@dnd-kit`; handles root-level new file/folder buttons and refresh |
| `TreeNode.tsx` | Single node in the file tree (file or folder); expand/collapse, selection, right-click context menu trigger, drag handle |
| `ContextMenu.tsx` | Right-click context menu on tree nodes; rename, delete, new file in folder, new subfolder |

### `components/ui/`

| File | Purpose |
|---|---|
| `Toaster.tsx` | Toast notification renderer (reads from `toastStore`) |
| `RevalidationBar.tsx` | Top-of-screen banner shown when a background revalidation is in progress |
| `ConflictDialog.tsx` | Modal shown when a server conflict is detected on save; offers keep-local or accept-server options |
| `OfflineIndicator.tsx` | Header icon showing online/offline status; "Sync Now" button when offline |

### `components/media/`

| File | Purpose |
|---|---|
| `MediaManager.tsx` | Grid view of all uploaded media; preview, copy markdown reference, delete |
| `MediaCard.tsx` | Single card in MediaManager (thumbnail, name, type, actions) |

### `components/admin/`

| File | Purpose |
|---|---|
| `UserManagement.tsx` | Admin panel section inside Settings; approve pending signups, remove users |

### `components/blog/`

| File | Purpose |
|---|---|
| `BlogSettings.tsx` | Blog-specific settings panel (publish/unpublish current note, copy share URL) |
| `BlogConfigModal.tsx` | Modal for configuring `blogName` (URL slug) and `blogDisplayName`; validates slug format, checks uniqueness server-side, shows inline errors without closing |

### `components/login/` / `components/signup/`

| File | Purpose |
|---|---|
| `LoginClient.tsx` | Client component for the login page (Google sign-in button) |
| `SignupClient.tsx` | Client component for signup request form |
| `SignupCompleteClient.tsx` | Confirmation screen after signup submitted |
| `PendingClient.tsx` | "Awaiting approval" screen |

### Root components

| File | Purpose |
|---|---|
| `AuthProvider.tsx` | Wraps the app in `<SessionProvider>` from next-auth |
| `MermaidLoader.tsx` | Lazy-loads the Mermaid library on demand |
| `SearchModal.tsx` | Full-text search modal (Ctrl+P); fuzzy search over file tree + content |
| `RecycleBinModal.tsx` | Modal listing soft-deleted files with restore and permanent-delete actions |

---

## `hooks/` — React Hooks

| File | Purpose |
|---|---|
| `useAppShellCore.ts` | Central state + all business logic for AppShell; takes `isLg: boolean`; returns all state, derived values, and handlers consumed by AppShellDesktop/Mobile; includes `userBlogSlug` (fetched from `/api/blog/config` on mount) for the "My Blog" header link |
| `useSidebarResize.ts` | Desktop-only: `sidebarWidth` state + `handleResizeStart` mouse handler; persists to localStorage |
| `useEditor.ts` | Auto-save logic: 30s debounce on keystroke, silent 60s interval save, immediate `saveNow()` on Ctrl+S; calls `/api/files` PUT |
| `useFileTree.ts` | Fetches and manages the file tree; handles optimistic local reorder/move, falls back to offline `noteCache` when server unreachable |
| `useOpenFile.ts` | Opens a file into a tab; reads from `docCache` first, falls back to `noteCache`, then fetches from server; triggers conflict resolution |
| `useMediaUpload.ts` | Uploads files to `/api/media/upload`; returns resolved `MediaEntry` + a ready-to-insert markdown reference string |
| `useSyncLoop.ts` | Background offline sync: on Pi reconnect, pulls server changes into `noteCache`, pushes dirty notes, drains the `mutationQueue` |
| `useSearch.ts` | Debounced search hook that calls `/api/search?q=` and returns results |
| `useVoiceRecorder.ts` | Manages `MediaRecorder` lifecycle (start/stop/pause); returns audio blob on stop |

---

## `store/` — Zustand Stores

| File | Purpose |
|---|---|
| `editorStore.ts` | Core editor state: `openTabs` (path + content + isDirty), `activeTabPath`, `viewMode` (`view`/`code`), `sidebarOpen`; actions: `openFile`, `closeTab`, `markDirty`, `markSaved`, `renameTab`, `setViewMode`, `requestExpandPaths` |
| `toastStore.ts` | Toast queue; `info`, `error`, `success` actions; auto-dismiss after timeout |
| `blogStore.ts` | Cache of published file paths → publish timestamps; fetches from `/api/blog/status` |
| `shareStore.ts` | Cache of share-token status for the active file; fetches from `/api/share/status` |
| `mediaStore.ts` | Invalidation flag for the media list; triggers MediaManager refetch after uploads |
| `recentsStore.ts` | Recently opened file paths (persisted locally + synced to server via `/api/app-state/recents`); Zustand `persist` middleware |

---

## `lib/` — Shared Utilities

### Auth & Security

| File | Purpose |
|---|---|
| `auth.ts` | NextAuth `authOptions`: Google provider, JWT session, `signIn` callback rejecting non-whitelisted emails; `getSession()` helper |
| `apiAuth.ts` | `requireAuth()` — returns a 401 `NextResponse` or `null`; called at the top of every API route handler |

### File System

| File | Purpose |
|---|---|
| `fileSystem.ts` | All `fs` operations (read, write, delete, rename, list); path traversal prevention; every write calls `invalidateCache()` |
| `fileCache.ts` | Module-level server-side file tree cache; lazily populated on first `GET /api/files`; set to `null` on any write; rebuilt from disk on next read |
| `appState.ts` | Reads/writes `.app-state.json` in the vault; holds recents list and sidebar ordering/pins |
| `orderStore.ts` | Server-side: reads ordering from `.app-state.json`, applies drag-and-drop reorder, normalises tree order |
| `treeOrdering.ts` | Client-side: tree ordering utilities (`folderKey`, `parentOf`, `nameOf`) used during optimistic drag-and-drop moves |
| `recycle.ts` | Soft-delete logic: moves files to `.recycle/` folder with metadata; list, restore, permanent-delete operations |

### Offline & Sync

| File | Purpose |
|---|---|
| `db.ts` | Shared IndexedDB connection (`tinker-note-docs`, v3); defines stores: `documents`, `notes`, `meta`, `mutations` |
| `docCache.ts` | IndexedDB `documents` store: per-tab conflict-detection cache (content + server/local mtimes + dirty flag); `resolveSync()` handles 3-way merge |
| `noteCache.ts` | IndexedDB `notes` + `meta` stores: bulk offline cache of all notes; used by sync loop for pull/push and as fallback when server is unreachable |
| `mutationQueue.ts` | IndexedDB `mutations` store: FIFO queue of offline create/delete/rename ops; drained by sync loop on reconnect |
| `offlineMutations.ts` | Network-first wrappers for file/folder mutations; on network failure, enqueues to `mutationQueue` and applies optimistic updates to `noteCache` |
| `manifest.ts` | Per-user in-memory TTL cache of `{ path: { mtime } }` manifest; used by sync loop to diff local vs server state |

### Markdown & Editor

| File | Purpose |
|---|---|
| `markdown.ts` | Server-side markdown → HTML pipeline (`remark` → `remark-html` + GFM + syntax highlight + DOMPurify); exports `IMAGE_EXTS`, `AUDIO_EXTS`, `VIDEO_EXTS`, `TEXT_EXTS` regex constants |
| `editorMarkdown.ts` | Client-side editor markdown utilities: `extractRawFrontmatter`, `parseContent`, `normalizeNewlines`, `resolveMediaRefs` (`media://` → `/api/media?path=`), `restoreMediaRefs` (reverse) |
| `editorUtils.ts` | CodeMirror helpers; `insertAtCursor(view, text)` inserts text at the current cursor position |
| `imageSizePresets.ts` | `ImageSizePreset` enum: `small=200`, `medium=500`, `large=800` (px); used by context menu and `resolveMediaRefs` |
| `activeEditor.ts` | Singleton pub/sub for the currently focused TipTap editor instance; lets `EditorAiDock` call `editor.commands` and `onAccept` without prop drilling |
| `aiDockShared.ts` | Shared types and constants for both AI docks (`EditorAiDock`, `TreeAiDock`): `Phase` union type, recording thresholds |

### Media & AI

| File | Purpose |
|---|---|
| `media.ts` | Reads/writes `.media.json` (media registry); `addMediaEntry`, `getMediaDirPath`, `listMedia`; handles UUID-based filenames |
| `voiceNote.ts` | Sends audio blob to Gemini for transcription via `/api/ai/transcribe`; handles size limit and "no voice" detection |
| `photoNote.ts` | Processes uploaded images/HEIC: converts HEIC→JPEG, writes to media store, returns `MediaEntry` |
| `imageTranscribe.ts` | Sends an image buffer to Gemini for transcription via `/api/ai/transcribe-image`; OCR-transcribes legible text or falls back to a one-sentence description |

### App Infrastructure

| File | Purpose |
|---|---|
| `appShellUtils.ts` | `getFilenameFromContent(content)` — derives a slugified filename from the first heading/line of note content |
| `appUrl.ts` | Constructs absolute URLs for share links and PWA manifest based on `NEXTAUTH_URL` |
| `blog.ts` | Blog publish/unpublish logic; `.blog.json` is the sole source of publish state (the note itself is never read or rewritten — `title` comes from the caller, which already has the plaintext open) — exports `BlogJson` interface (`blogName`, `blogDisplayName`, `entries`), `readBlogJson`, `writeBlogJson`, `formatSlug` (slug → readable title fallback), `getPaginatedEntries`, `getBlogUserBaseDirBySlug` |
| `vaultStore.ts` | Server-side storage for `.vault.json` — opaque E2EE key material (KDF salt/params, wrapped Vault Key, identity public key); `readVault`, `updateVault` (compare-and-swap on `rev`, atomic tmp+rename write) |
| `shares.ts` | Reads/writes `.shares.json` (share token registry) in the vault; create, list, revoke tokens |
| `customization.ts` | Reads `customization/customization.js` (app name, blog title, Telegram bot info, etc.) for white-label configuration |
| `os.ts` | `isMac()`, `getModifierKey()` — browser OS detection for keyboard shortcut display |
| `logger.ts` | Thin server-side logger wrapper (timestamps + log levels) |
| `auth.ts` | (see Auth section above) |

---

## `types/`

| File | Purpose |
|---|---|
| `types/index.ts` | Shared types: `FileTreeNode`, `Tab`, `ViewMode`, `FileContent` |
| `types/api.ts` | API response shapes: `MediaEntry`, `TranscribeResponse`, `AiTransformResponse`, `CreateFileResponse`, etc. |
| `types/heic-convert.d.ts` | Type declaration for the `heic-convert` npm package (no official types) |

---

## `cli/`, `connected-lib/`, `mcp/` — headless clients

Three self-contained packages outside the Next app (no workspaces; they import each other by relative path and are bundled at build time).

| Path | Purpose |
|---|---|
| `cli/` | The published `@msareen/tinker-note-cli` package: arg parsing, prompts, output, `skill install`. Built with `tsup`; `cli/tinker-api.ts` re-exports the shared API as `@msareen/tinker-note-cli/api` |
| `connected-lib/src/api.ts` | Shared: token decoding, Ed25519 assertion minting, `TinkerClient`, sync planner |
| `connected-lib/src/crypto.ts` | Shared: dependency-free `node:crypto` implementation of the E2EE envelope format |
| `connected-lib/src/vault.ts` | Shared: `VaultSession` — decrypt on read, encrypt on write, local search for an encrypted vault |
| `mcp/` | Standalone MCP server (Streamable HTTP at `/mcp`, per-request `tnk_` bearer auth) — see `docs/mcp-server.md` |

Settings → MCP is `components/settings/McpModal.tsx`.

---

## `scripts/`

| File | Purpose |
|---|---|
| `scripts/init-users.js` | One-time script to seed the initial `.users.json` file |
| `scripts/migrate-schema.js` | One-time schema migration for IndexedDB or app-state format changes |
| `scripts/setup-env.js` | Interactive env setup wizard (`bun run setup`): writes `.env.local` or OS-level env vars |
| `scripts/setup-tailscale.sh` | Install and connect Tailscale on the Pi (idempotent) |
| `scripts/setup-funnel.sh` | Expose the app via Tailscale Funnel |
| `scripts/setup-mcp-funnel.sh` | Map the `/mcp` path on Tailscale Funnel to the standalone MCP server |
| `scripts/setup-cloudflare-tunnel.sh` | Install or update a Cloudflare Tunnel routing `/mcp` to the MCP server and the rest to the app (idempotent) |

---

## `customization/`

| File | Purpose |
|---|---|
| `customization/customization.js` | User-editable config for white-labelling: app name, blog title/subtitle, Telegram bot name/URL, login tagline |

---

## `docs/`

Reference documentation for operators:

| File | Topic |
|---|---|
| `docs/google-oauth-setup.md` | How to create Google OAuth credentials and configure env vars |
| `docs/setup-cloudflair-tunnel.md` | Exposing the app via Cloudflare Tunnel |
| `docs/tailscale-funnel-setup.md` | Exposing the app via Tailscale Funnel |
| `docs/sync-conflict-resolution.md` | How the 3-way merge conflict detection works |
| `docs/app-configuration.md` | All configuration files: `.users.json`, `.blog.json`, `.app-state.json`, `.media.json`, `.shares.json`, and data directories |
| `docs/mcp-server.md` | The standalone MCP server: tools, per-request API-key auth, config, deploy, exposing `/mcp`, client setup |
| `docs/editor-options.md` | Full editor reference: toolbar features, keyboard shortcuts, image resize, sidebar gestures, TipTap extensions |

---

## Key Data Flows

**Opening a file:**
`FileTree click` → `useOpenFile` → check `docCache` (IndexedDB) → fallback `noteCache` → fallback `GET /api/files?path=` → `editorStore.openFile` → `AppShellDesktop/Mobile` renders `WysiwygPane` or `EditorPane`

**Saving a file:**
`keystroke` → `useEditor` debounce (30s) or `Ctrl+S` → `PUT /api/files` → `docCache.updateNoteOnSave` → `fileCache.invalidateCache()` on server

**Offline write:**
`createNewFile` → `offlineCreateFile` → tries `POST /api/files`; on failure → `mutationQueue.enqueue` + optimistic `noteCache` update → `useSyncLoop` drains queue on reconnect

**Media insert (view mode):**
`paste/drop` → `useMediaUpload` → `POST /api/media/upload` → writes UUID file + updates `.media.json` → returns `media://uuid.ext` markdown ref → `WysiwygPane.handleMediaInsert` → TipTap `insertContent`

**AI transform:**
`EditorAiDock` → `POST /api/ai/transform` → Gemini API → returns markdown → `activeEditor.onAccept` → TipTap `setContent` → `onUpdate` → `onChange` → debounced save
