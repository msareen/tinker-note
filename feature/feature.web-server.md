Markdown Notes App — Full Feature Specification
===============================================

> **Stack:** Next.js 14 (App Router) · React · Node (via Next API routes) · No DB · `.md` files on disk  
> **Target:** PWA on private network, future React Native client via same API

* * *

1. Project Structure

--------------------

    markdown-notes/
    ├── app/
    │   ├── layout.tsx              # Root layout, theme provider
    │   ├── page.tsx                # Redirects to /editor
    │   └── editor/
    │       └── [[...path]]/
    │           └── page.tsx        # Main editor page (catch-all route)
    ├── api/
    │   ├── files/
    │   │   ├── route.ts            # GET (list + read), POST (create), PUT (update), DELETE
    │   │   └── rename/
    │   │       └── route.ts        # POST rename/move
    │   ├── folders/
    │   │   └── route.ts            # GET (list), POST (create), DELETE
    │   └── search/
    │       └── route.ts            # GET full-text + filename search
    ├── components/
    │   ├── Sidebar/
    │   │   ├── FileTree.tsx
    │   │   ├── TreeNode.tsx
    │   │   └── ContextMenu.tsx
    │   ├── Editor/
    │   │   ├── EditorPane.tsx      # CodeMirror instance
    │   │   ├── PreviewPane.tsx     # Rendered markdown
    │   │   └── Toolbar.tsx
    │   ├── SearchModal.tsx
    │   └── layout/
    │       ├── AppShell.tsx
    │       └── Breadcrumb.tsx
    ├── lib/
    │   ├── fileCache.ts            # Server-side in-memory file tree cache
    │   ├── fileSystem.ts           # All fs operations (read/write/delete/rename)
    │   └── markdown.ts             # remark pipeline
    ├── hooks/
    │   ├── useEditor.ts
    │   ├── useFileTree.ts
    │   └── useSearch.ts
    ├── store/
    │   └── editorStore.ts          # Zustand store (open tabs, unsaved state)
    ├── public/
    │   ├── manifest.json
    │   └── icons/
    ├── next.config.js
    └── .env.local                  # ORGANIZER_DIR=/path/to/notes

* * *

2. Environment Config

---------------------

    # .env.local
    ORGANIZER_DIR=/Users/you/notes        # Absolute path to markdown root

All API routes resolve file paths relative to `ORGANIZER_DIR`. No path traversal is possible — all paths are sanitized before any `fs` operation.

* * *

3. API Layer (React Native compatible)

--------------------------------------

All responses are JSON. All paths are relative to `ORGANIZER_DIR`.

### 3.1 Files API — `/api/files`

| Method   | Params              | Action                                                      |
| -------- | ------------------- | ----------------------------------------------------------- |
| `GET`    | _(none)_            | Returns cached file tree (folders + `.md` files, no hidden) |
| `GET`    | `?path=a/b.md`      | Returns `{ path, content, mtime }`                          |
| `POST`   | `{ path, content }` | Creates file, **invalidates cache**                         |
| `PUT`    | `{ path, content }` | Updates file content, **invalidates cache**                 |
| `DELETE` | `?path=a/b.md`      | Deletes file, **invalidates cache**                         |

**File tree response shape:**
    {
      "tree": [
        {
          "name": "projects",
          "type": "folder",
          "path": "projects",
          "children": [
            { "name": "ideas.md", "type": "file", "path": "projects/ideas.md", "mtime": 1710000000 }
          ]
        },
        { "name": "readme.md", "type": "file", "path": "readme.md", "mtime": 1710000000 }
      ],
      "cachedAt": 1710000001
    }

### 3.2 Files Rename — `/api/files/rename`

| Method | Body                   | Action                                       |
| ------ | ---------------------- | -------------------------------------------- |
| `POST` | `{ oldPath, newPath }` | Renames or moves file, **invalidates cache** |

### 3.3 Folders API — `/api/folders`

| Method   | Params/Body | Action                                           |
| -------- | ----------- | ------------------------------------------------ |
| `GET`    | _(none)_    | Returns folder-only tree                         |
| `POST`   | `{ path }`  | Creates folder (mkdir -p), **invalidates cache** |
| `DELETE` | `?path=a/b` | Deletes folder if empty, **invalidates cache**   |

### 3.4 Search API — `/api/search`

| Method | Params    | Action                                                   |
| ------ | --------- | -------------------------------------------------------- |
| `GET`  | `?q=term` | Full-text search across all `.md` files + filename match |

**Search response shape:**
    {
      "results": [
        {
          "path": "projects/ideas.md",
          "matches": [
            { "line": 12, "text": "...the **term** is important because..." }
          ]
        }
      ]
    }

* * *

4. Server-Side File Cache (`lib/fileCache.ts`)

----------------------------------------------

* **Cache** is a module-level singleton (`let cache: FileTree | null`).

* **Populated lazily** on first `GET /api/files` request.

* **Invalidated** (set to `null`) on every write operation (POST, PUT, DELETE, rename, folder create/delete).

* **Re-built** from disk on next read after invalidation.

* Hidden files/folders (names starting with `.`) are **excluded at build time**.

* Only `.md` files are included — no other extensions.

* Cache does **not persist** across server restarts (cold start re-reads disk — acceptable for private network use).
    // lib/fileCache.ts (shape)
    interface CacheEntry {
  
      tree: FileTreeNode[];
      builtAt: number;         // Date.now()
  
    }
    let cache: CacheEntry | null = null;
    export function getCache(): CacheEntry | null { return cache; }
    export function setCache(entry: CacheEntry): void { cache = entry; }
    export function invalidateCache(): void { cache = null; }

* * *

5. UI — Web PWA

---------------

### 5.1 Layout (AppShell)

    ┌─────────────────────────────────────────────┐
    │  [≡] MarkNotes          [search] [new] [⚙]  │  ← Header (48px)
    ├──────────────┬──────────────────────────────┤
    │              │  Breadcrumb: projects / ideas │
    │  File Tree   ├──────────────────────────────┤
    │  (240px)     │                              │
    │              │   Editor / Preview           │
    │  [+ File]    │   (full remaining height)    │
    │  [+ Folder]  │                              │
    │              │                              │
    └──────────────┴──────────────────────────────┘

* Sidebar collapses to icon-only on `< 768px`.
* On mobile: sidebar becomes a bottom-sheet drawer, triggered by header `[≡]`.
* Editor area is full-height, no footer.

### 5.2 File Tree (Sidebar)

**Rendering:**

* Recursive `TreeNode` component.
* Folders render a chevron toggle + folder icon.
* Files render a document icon + filename (without `.md` extension in display).
* Active file highlighted.
* Unsaved files show a `●` dot next to name.

**Interactions:**

* Click file → opens in editor, pushes to URL (`/editor/path/to/file.md`).
* Click folder → expand/collapse (state in localStorage per folder path).
* `+` buttons at top of sidebar for new file / new folder.
* **Right-click context menu** on any node:
  * File: Rename, Delete, Move to…
  * Folder: New file here, New folder here, Rename, Delete (if empty)

**Drag and drop (v1.1):** Listed as future, not in initial build.

### 5.3 Editor

**Engine:** CodeMirror 6 (`@codemirror/lang-markdown`)

**View modes:**

* `Edit` — raw markdown, full width
* `Split` — editor left 50%, preview right 50% (hidden on mobile)
* `Preview` — rendered HTML only

Mode toggle buttons in editor header. Last mode persisted in localStorage.

**Toolbar (above editor, edit mode only):**

| Button   | Markdown inserted  | Shortcut |
| -------- | ------------------ | -------- |
| **B**    | `**text**`         | Ctrl+B   |
| _I_      | `*text*`           | Ctrl+I   |
| H1/H2/H3 | `#` prefix         | —        |
| Link     | `[text](url)`      | Ctrl+K   |
| `Code`   | `` `code` ``       | —        |
| ` ``` `  | fenced code block  | —        |
| Table    | 3×2 table template | —        |
| ☑        | `- [ ]`            | —        |
| —        | horizontal rule    | —        |

**Save behavior:**

* **Auto-save:** debounced 2000ms after last keystroke → `PUT /api/files`.
* **Manual save:** `Ctrl+S` → immediate `PUT /api/files`.
* Unsaved indicator: `●` in tab + browser `beforeunload` warning.
* New file: auto-prompts for filename (inline rename input, not a modal).

**Preview rendering (`lib/markdown.ts`):**

* `remark` → `remark-html`
* `remark-gfm` for tables, strikethrough, task lists
* `rehype-highlight` for syntax-highlighted code blocks
* Output sanitized with `isomorphic-dompurify`

### 5.4 Tabs

* Open files shown as tabs above editor.
* Max visible tabs scroll horizontally.
* Close button on each tab (warns if unsaved).
* Middle-click to close (desktop).
* Tab order persisted in `editorStore` (Zustand).

### 5.5 Search Modal (`Ctrl+P` / header button)

* Full-screen overlay modal.
* Input at top, results list below.
* **Filename mode** (default): fuzzy match on file paths.
* **Content mode** (toggle or `:`prefix): hits `GET /api/search?q=term`, shows line snippets.
* Keyboard: `↑ ↓` to navigate results, `Enter` to open, `Esc` to close.
* Debounced 300ms.

### 5.6 PWA

**`manifest.json`:**
    {
      "name": "MarkNotes",
      "short_name": "MarkNotes",
      "display": "standalone",
      "start_url": "/editor",
      "background_color": "#0f0f0f",
      "theme_color": "#0f0f0f",
      "icons": [{ "src": "/icons/icon-512.png", "sizes": "512x512", "type": "image/png" }]
    }

**Service Worker (via `next-pwa`):**

* App shell (JS, CSS, fonts) cached via `StaleWhileRevalidate`.
* API routes: **network-only** (no offline editing in v1).
* Offline fallback page shown when network unavailable.

### 5.7 Settings Panel (gear icon, sidebar footer)

* `ORGANIZER_DIR` display (read-only, from server)
* Theme: Dark / Light / System
* Editor font size: 12 / 14 / 16 / 18
* Auto-save delay: Off / 1s / 2s / 5s
* Preview: Split / Toggle / Always Preview

All settings in localStorage.

* * *

6. Client State (`store/editorStore.ts` — Zustand)

--------------------------------------------------

    interface EditorStore {
      openTabs: Tab[];           // { path, isDirty, content }
      activeTabPath: string | null;
      viewMode: 'edit' | 'split' | 'preview';
      sidebarOpen: boolean;
    
      openFile: (path: string, content: string) => void;
      closeTab: (path: string) => void;
      markDirty: (path: string, content: string) => void;
      markSaved: (path: string) => void;
      setViewMode: (mode: ViewMode) => void;
    }

* * *

7. Keyboard Shortcuts (Global)

------------------------------

| Shortcut         | Action             |
| ---------------- | ------------------ |
| `Ctrl+S`         | Save current file  |
| `Ctrl+P`         | Open search modal  |
| `Ctrl+B`         | Bold selection     |
| `Ctrl+I`         | Italic selection   |
| `Ctrl+K`         | Insert link        |
| `Ctrl+\`         | Toggle sidebar     |
| `Ctrl+W`         | Close current tab  |
| `Ctrl+Tab`       | Next tab           |
| `Ctrl+Shift+Tab` | Previous tab       |
| `Esc`            | Close modal/drawer |

* * *

8. Package List

---------------

    {
      "dependencies": {
        "next": "^14",
        "react": "^18",
        "react-dom": "^18",
        "@codemirror/lang-markdown": "^6",
        "@codemirror/view": "^6",
        "@codemirror/state": "^6",
        "@uiw/react-codemirror": "^4",
        "remark": "^15",
        "remark-gfm": "^4",
        "remark-html": "^16",
        "rehype-highlight": "^7",
        "isomorphic-dompurify": "^2",
        "zustand": "^4",
        "next-pwa": "^5",
        "gray-matter": "^4"
      },
      "devDependencies": {
        "typescript": "^5",
        "@types/node": "^20",
        "@types/react": "^18",
        "tailwindcss": "^3"
      }
    }

**Not included (deferred):**

* `chokidar` — external file watch (v1.1)
* Auth of any kind
* Image upload / paste
* Git integration
* Real-time collab

* * *

9. React Native Compatibility Notes

-----------------------------------

The API is fully RN-ready as designed:

* All operations via JSON over HTTP — no cookies, no sessions.
* File paths are plain strings — no file:// URIs.
* `GET /api/files` tree response maps directly to a `FlatList` or `SectionList`.
* `GET /api/search` response works as-is for a search screen.
* For RN editor: swap CodeMirror for `react-native-markdown-editor` or a `TextInput` with live preview.
* `ORGANIZER_DIR` is server-side only — RN client just talks to the base URL.

**Recommended RN approach:** Keep the Next.js server running, point RN app at `http://192.168.x.x:3000` (same private network).

* * *

10. What's Explicitly Out of Scope (v1)

---------------------------------------

| Feature                    | Reason                               |
| -------------------------- | ------------------------------------ |
| Auth / login               | Private network only                 |
| Multi-user / collab        | Single user                          |
| Image upload               | Text `.md` only                      |
| Git commit/push            | Future                               |
| Drag-and-drop file move    | v1.1                                 |
| `chokidar` external watch  | Cache invalidation on external edits |
| Non-`.md` file types       | Out of scope                         |
| Folder delete if non-empty | Safety guard — must empty first      |

* * *

11. Build & Run

---------------

    npm install
    # Set ORGANIZER_DIR in .env.local
    npm run dev        # http://localhost:3000
    npm run build
    npm start          # production

* * *

_Spec version: 1.0 — ready for implementation._
