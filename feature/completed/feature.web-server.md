---
title: Not(e) Viewer — Web PWA
status: complete
version: 2.0
started: 2025-01
completed: 2026-03-26
stack: Next.js 15 · React 18 · TipTap · CodeMirror 6 · Zustand · @dnd-kit · Tailwind · PWA
repo: tinker-note
---

Markdown Notes App — Web PWA
=============================

> **Stack:** Next.js 15 (App Router) · React 18 · Node (via Next API routes) · No DB · `.md` files on disk
> **Target:** PWA on private network, future React Native client via same API

* * *

1. Project Structure
--------------------

    tinker-note/
    ├── app/
    │   ├── layout.tsx                   # Root layout, inline theme script (no flash)
    │   ├── page.tsx                     # Redirects to /editor
    │   └── editor/
    │       └── [[...path]]/
    │           └── page.tsx             # Main editor page (catch-all route)
    ├── app/api/
    │   ├── files/
    │   │   ├── route.ts                 # GET (list + read), POST (create, 409 on dup), PUT (save), DELETE
    │   │   └── rename/
    │   │       └── route.ts             # POST rename/move (used for both rename and DnD)
    │   ├── folders/
    │   │   └── route.ts                 # GET (list), POST (create), DELETE (if empty)
    │   ├── search/
    │   │   └── route.ts                 # GET full-text + filename search
    │   └── render/
    │       └── route.ts                 # POST markdown → HTML (remark pipeline)
    ├── components/
    │   ├── Sidebar/
    │   │   ├── FileTree.tsx             # DndContext, RootDroppable, sensors; receives tree state as props
    │   │   ├── TreeNode.tsx             # useDraggable + useDroppable per node; context menu trigger
    │   │   └── ContextMenu.tsx          # Right-click: rename, delete, new file/folder
    │   ├── Editor/
    │   │   ├── WysiwygPane.tsx          # TipTap + tiptap-markdown; strips YAML for editing, re-attaches on save
    │   │   ├── EditorPane.tsx           # CodeMirror 6 — raw markdown including frontmatter
    │   │   └── Toolbar.tsx              # Markdown formatting shortcuts (code mode only)
    │   ├── SearchModal.tsx
    │   └── layout/
    │       ├── AppShell.tsx             # Single useFileTree owner; passes tree to FileTree + SearchModal
    │       ├── Breadcrumb.tsx           # File path + ⋯ NoteMenu trigger
    │       └── NoteMenu.tsx             # ⋯ menu: close tab, copy to clipboard, delete file
    ├── lib/
    │   ├── fileCache.ts                 # Server-side in-memory file tree cache (module singleton)
    │   ├── fileSystem.ts                # All fs ops; resolveSafePath (traversal guard); FileExistsError
    │   └── markdown.ts                  # remark → remark-html + remark-gfm + rehype-highlight + dompurify
    ├── hooks/
    │   ├── useEditor.ts                 # Auto-save: 2s debounce on keystroke + 10s silent interval
    │   ├── useFileTree.ts               # Fetches /api/files; used only in AppShell (single instance)
    │   └── useSearch.ts
    ├── store/
    │   └── editorStore.ts               # Zustand: openTabs, activeTabPath, viewMode, sidebarOpen
    ├── public/
    │   ├── manifest.json                # PWA manifest (name: Not(e) Viewer)
    │   └── icons/
    ├── next.config.js                   # @ducanh2912/next-pwa; API routes NetworkOnly
    └── .env.local                       # ORGANIZER_DIR=/path/to/notes

* * *

2. Environment Config
---------------------

    # .env.local
    ORGANIZER_DIR=/absolute/path/to/notes

All API routes resolve paths relative to `ORGANIZER_DIR`. Path traversal prevented by `resolveSafePath()` in `lib/fileSystem.ts` — throws before any `fs` operation.

* * *

3. API Layer (React Native compatible)
--------------------------------------

All responses JSON. All paths relative to `ORGANIZER_DIR`. No cookies or sessions.

### 3.1 Files API — `/api/files`

| Method   | Params              | Action                                                           |
| -------- | ------------------- | ---------------------------------------------------------------- |
| `GET`    | _(none)_            | Returns cached file tree (folders + `.md` files, no hidden)      |
| `GET`    | `?path=a/b.md`      | Returns `{ path, content, mtime }`                               |
| `POST`   | `{ path, content }` | Creates file; returns **409** if file already exists             |
| `PUT`    | `{ path, content }` | Saves/overwrites file content                                    |
| `DELETE` | `?path=a/b.md`      | Deletes file                                                     |

Every write operation calls `invalidateCache()`.

### 3.2 Files Rename — `/api/files/rename`

| Method | Body                   | Action                                           |
| ------ | ---------------------- | ------------------------------------------------ |
| `POST` | `{ oldPath, newPath }` | Renames or moves file/folder (`fs.rename`)       |

Used for both sidebar rename and drag-and-drop move. Handles folders too.

### 3.3 Folders API — `/api/folders`

| Method   | Params/Body | Action                                        |
| -------- | ----------- | --------------------------------------------- |
| `GET`    | _(none)_    | Returns folder-only tree                      |
| `POST`   | `{ path }`  | Creates folder (mkdir -p)                     |
| `DELETE` | `?path=a/b` | Deletes folder **only if empty**              |

### 3.4 Search API — `/api/search`

| Method | Params    | Action                                                   |
| ------ | --------- | -------------------------------------------------------- |
| `GET`  | `?q=term` | Full-text search across all `.md` files + filename match |

### 3.5 Render API — `/api/render`

| Method | Body           | Action                             |
| ------ | -------------- | ---------------------------------- |
| `POST` | `{ markdown }` | Returns `{ html }` (server-side)   |

* * *

4. Server-Side File Cache (`lib/fileCache.ts`)
----------------------------------------------

- Module-level singleton (`let cache: CacheEntry | null`).
- Lazily populated on first `GET /api/files`.
- Set to `null` on any write; rebuilt from disk on next read.
- Excludes hidden files/folders (`.` prefix) and non-`.md` files.
- Does not survive server restarts.

* * *

5. UI — Web PWA
---------------

### 5.1 Layout (AppShell)

    ┌──────────────────────────────────────────────────────┐
    │  [≡] Not(e) Viewer    [view|code]  [💾] [🔍] [⚙️]   │  ← Header (48px)
    ├───────────────┬──────────────────────────────────────┤
    │               │  Breadcrumb: projects / ideas  [⋯]   │
    │  File Tree    ├──────────────────────────────────────┤
    │  (240px)      │                                      │
    │               │   WysiwygPane (view)                 │
    │  [+ File]     │   — or —                             │
    │  [+ Folder]   │   Toolbar + EditorPane (code)        │
    │               │                                      │
    └───────────────┴──────────────────────────────────────┘

- Sidebar: `w-60` when open, `w-0 overflow-hidden` when closed; toggle via `[≡]` or `Ctrl+\`
- Mobile: sidebar closes automatically when a file is tapped

### 5.2 File Tree (Sidebar)

**Rendering:**
- Recursive `TreeNode` — folders show chevron toggle; files show name without `.md`
- Active file highlighted; unsaved files show `●`
- Folder expand state persisted in localStorage (`folder-expanded:{path}`)

**Interactions:**
- Click file → opens, pushes URL (`/editor/path/to/file.md`), closes sidebar on mobile
- Right-click context menu (`ContextMenu.tsx`): rename, delete, new file/folder in context

**Drag-and-drop move (`@dnd-kit/core`) — implemented:**
- Desktop: `MouseSensor` with `{ distance: 5 }` activation
- Mobile: `TouchSensor` with `{ delay: 300, tolerance: 5 }` (long-press)
- Drop targets: folder nodes (blue ring highlight) + root area (`__root__`)
- Move calls `POST /api/files/rename` with `{ oldPath, newPath }` and updates open tab paths via `renameTab` store action
- Guards: can't drop to same parent, can't drop folder into its own descendant

**File creation:**
- `useFileTree` owned by `AppShell` only (single instance); `FileTree` receives `tree/loading/error/refresh` as props
- Creating a file/folder calls `refreshTree()` immediately — sidebar updates without manual ↻
- Duplicate file name returns 409 → user sees alert

### 5.3 Editor

**Two view modes** (toggled in header, persisted in localStorage):

- **`view` mode** — `WysiwygPane` (TipTap + `tiptap-markdown`)
  - YAML frontmatter stripped from editor body via `gray-matter`; preserved in `rawFrontmatterRef` for save round-trips
  - Frontmatter **not displayed** in view mode (visible only in code mode)
- **`code` mode** — `EditorPane` (CodeMirror 6 via `@uiw/react-codemirror` + `@codemirror/lang-markdown`)
  - Shows raw markdown including `---` frontmatter blocks
  - Toolbar above for markdown formatting shortcuts

**Save behavior:**
- Auto-save: 2s debounce on keystroke + silent 10s interval for dirty tabs
- `Ctrl+S` → immediate save
- Unsaved indicator: `●` in breadcrumb; `beforeunload` warning

**Preview rendering (`lib/markdown.ts`):**
- `remark` → `remark-html` + `remark-gfm` + `rehype-highlight` + `isomorphic-dompurify`

### 5.4 Note Title & Menu

- `Breadcrumb.tsx` shows the active file path
- `⋯` (`NoteMenu.tsx`) per-note actions: close tab, copy to clipboard, delete file

### 5.5 Search Modal (`Ctrl+P`)

- Full-screen overlay; debounced 300ms
- Filename fuzzy match client-side; full-text via `GET /api/search?q=`
- `↑↓` navigate, `Enter` open, `Esc` close

### 5.6 PWA

Via `@ducanh2912/next-pwa` (maintained fork, compatible with Next.js 15):
- API routes: `NetworkOnly`
- App shell (JS, CSS) cached via service worker
- Generated files (`public/sw.js`, `public/workbox-*.js`) gitignored

### 5.7 Settings Panel

- Theme: Dark / Light / System
- Font size: 12 / 14 / 16 / 18px
- All localStorage-only

* * *

6. Client State (`store/editorStore.ts` — Zustand)
--------------------------------------------------

    interface EditorStore {
      openTabs: Tab[];            // { path, isDirty, content }
      activeTabPath: string | null;
      viewMode: 'view' | 'code';
      sidebarOpen: boolean;

      openFile: (path: string, content: string) => void;
      closeTab: (path: string) => void;
      markDirty: (path: string, content: string) => void;
      markSaved: (path: string) => void;
      renameTab: (oldPath: string, newPath: string) => void;  // used after DnD move
      setViewMode: (mode: ViewMode) => void;
      setSidebarOpen: (open: boolean) => void;
    }

Tab state not persisted across page loads.

* * *

7. Keyboard Shortcuts
---------------------

| Shortcut  | Action              |
| --------- | ------------------- |
| `Ctrl+S`  | Save current file   |
| `Ctrl+P`  | Open search modal   |
| `Ctrl+\`  | Toggle sidebar      |
| `Ctrl+W`  | Close current tab   |
| `Esc`     | Close modal/search  |

* * *

8. Package List (as built)
--------------------------

    dependencies:
      next: ^15
      react / react-dom: ^18
      @tiptap/react, @tiptap/starter-kit, tiptap-markdown
      @uiw/react-codemirror, @codemirror/lang-markdown
      @dnd-kit/core
      remark, remark-gfm, remark-html
      rehype-highlight
      isomorphic-dompurify
      zustand
      gray-matter
      @ducanh2912/next-pwa

    devDependencies:
      typescript ^5, @types/node, @types/react
      tailwindcss ^3

* * *

9. What Was Deferred / Out of Scope
------------------------------------

| Feature                   | Status                                        |
| ------------------------- | --------------------------------------------- |
| Auth / login              | Out of scope — private network only           |
| Multi-user / collab       | Out of scope                                  |
| Image upload              | Out of scope                                  |
| Git integration           | Out of scope                                  |
| `chokidar` external watch | Out of scope                                  |
| Split / preview mode      | Not built — replaced by view/code toggle      |
| Tabs bar                  | Removed — single active file, title in header |
| `Ctrl+Tab` tab cycling    | Removed with tab bar                          |
| Auto-save delay setting   | Not exposed — hardcoded 2s/10s                |

* * *

10. React Native Compatibility
------------------------------

API is RN-ready:
- All JSON over HTTP — no cookies/sessions
- `GET /api/files` tree maps to `FlatList`/`SectionList`
- `GET /api/search` works as-is for a search screen
- `ORGANIZER_DIR` is server-side only — RN client talks to base URL

**Recommended:** Keep Next.js server running, point RN app at `http://192.168.x.x:3000`.

* * *

11. Build & Run
---------------

    npm install
    # Set ORGANIZER_DIR in .env.local
    npm run dev              # http://localhost:3000
    npm run build
    npm start                # production (port 3000)
    npm run pm2:update       # build + pm2 restart (production deploy)

* * *

_Spec version: 2.0 — implementation complete._
