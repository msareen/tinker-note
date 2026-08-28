# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project Overview

**tinker-note** is a Markdown Notes PWA — a Next.js 16 (App Router) web app for reading and editing `.md` files stored on disk. No database; files are the source of truth. Designed for private-network use with a future React Native client consuming the same REST API.

## Commands

```bash
bun install
bun run setup       # interactive wizard: prompts for env vars, writes .env.local or persists them at the OS level (Windows setx / shell profile)
bun run dev         # http://localhost:3000
bun run build
bun run start       # production
bun run pm2:update  # build + pm2 restart (production deploy)
```

No test runner is configured yet.

## Required Environment

`.env.local` must define:
```
ORGANIZER_DIR=/absolute/path/to/notes
```

All API routes resolve paths relative to `ORGANIZER_DIR`. Path traversal is prevented by sanitizing all inputs before `fs` operations.

Optional: `AUDIT_RETENTION_DAYS` (default 15) — the system-wide retention window for the per-user activity log and for revoked/expired API key records.

## Architecture

### API Layer (`app/api/`)

REST endpoints, all returning JSON, all React-Native-compatible (no cookies/sessions):

- `GET/POST/PUT/DELETE /api/files` — file CRUD; `GET` without params returns cached file tree, `GET ?path=` returns file content
- `POST /api/files/rename` — rename/move (`{ oldPath, newPath }`); used for both rename and drag-and-drop move
- `GET/POST/DELETE /api/folders` — folder operations
- `GET /api/search?q=` — full-text + filename search across all `.md` files
- `GET /api/version` — the app's `package.json` version; authenticated, and the cheapest authenticated endpoint, so the CLI uses it as its `whoami` credential probe
- `POST /api/render` — server-side markdown → HTML rendering (used by WysiwygPane)

Every write operation must call `invalidateCache()` from `lib/fileCache.ts`.

### Server-Side Cache (`lib/fileCache.ts`)

Module-level singleton (`let cache: CacheEntry | null`). Lazily populated on first `GET /api/files`. Set to `null` on any write. Rebuilt from disk on next read. Excludes hidden files/folders (`.` prefix) and non-`.md` files. Does not survive server restarts.

### Client State (`store/editorStore.ts`)

Zustand store tracking: `openTabs` (path + isDirty + content), `activeTabPath`, `viewMode` (`'view' | 'code'`), `sidebarOpen`. Actions: `openFile`, `closeTab`, `markDirty`, `markSaved`, `renameTab`, `setViewMode`, `setSidebarOpen`. Tab state is not persisted across page loads.

### Markdown Pipeline (`lib/markdown.ts`)

`remark` → `remark-html` with `remark-gfm` (GFM tables/strikethrough/task lists) + `rehype-highlight` (syntax highlighting) + `isomorphic-dompurify` (sanitization).

### Editor

Two view modes toggled in the header:

- **`view` mode** — `WysiwygPane` (TipTap + `tiptap-markdown`). YAML frontmatter is stripped from the editor body and preserved separately for save round-trips via `rawFrontmatterRef`. Frontmatter is **not displayed** in view mode (hidden by design — visible only in code mode).
- **`code` mode** — `EditorPane` (CodeMirror 6 via `@uiw/react-codemirror` + `@codemirror/lang-markdown`). Shows raw markdown including `---` frontmatter. Toolbar available for markdown formatting shortcuts.

Auto-save: 30s debounce on keystroke (`hooks/useEditor.ts`) + silent 60s interval save for dirty tabs. `Ctrl+S` saves immediately. Last view mode persisted in localStorage.

### Sidebar & File Tree

`FileTree` + `TreeNode` components. Drag-and-drop move via `@dnd-kit/core`:
- Desktop: 5px movement activates drag (MouseSensor)
- Mobile: 600ms long-press activates drag (TouchSensor); separate 600ms long-press in TreeNode opens the context menu
- Drop targets: folder nodes (blue highlight) + root area
- Move calls `POST /api/files/rename` with `{ oldPath, newPath }` and updates open tab paths via `renameTab`

Right-click context menu (`ContextMenu.tsx`): rename, delete, new file/folder in context.

Note title bar (`Breadcrumb.tsx`) has a ⋯ menu (`NoteMenu.tsx`): close tab, copy to clipboard, delete file.

Sidebar header has a ↻ refresh button; fetches use `cache: 'no-store'` to bypass PWA service worker cache.

### URL Structure

- **Editor**: active file path encoded in URL — `/editor/path/to/file.md` (catch-all route `app/editor/[[...path]]/page.tsx`)
- **Blog**: `/blog/<blogSlug>` — per-user public blog listing; `/blog/<blogSlug>/<post-slug>` — individual post
- **Discover**: `/discover` — public aggregate page (all blogs + global feed); unauthenticated `/` redirects here
- `/blog` redirects to `/discover`

### Blog Config (`app/api/blog/config/`)

`blogName` in `.blog.json` is the URL slug and must stay in sync with `blogSlug` in `.users.json`. The `PUT /api/blog/config` endpoint updates both atomically. Pattern: `/^[a-z0-9-]{3,40}$/`. `blogDisplayName` is the human-readable title; `formatSlug(slug)` in `lib/blog.ts` is used as a fallback when it is absent.

### PWA

Via `@ducanh2912/next-pwa` (maintained fork of `next-pwa`, compatible with Next.js 15). Config in `next.config.js`. API routes are `NetworkOnly`; app shell uses service worker caching. Generated files (`public/sw.js`, `public/workbox-*.js`) are gitignored.

## Image Resize in WysiwygPane

Images embedded as `media://` refs support drag-to-resize. Pixel widths are persisted in markdown as `![alt|w:300](media://uuid.jpg)`. Legacy size presets (`|small`, `|medium`, `|large`) are migrated to pixel values (200/500/800px) on load.

### How it works

**`ResizableImage`** (module-level extension in `components/Editor/WysiwygPane.tsx`) extends `@tiptap/extension-image` with:
- `inline: true` / `group: 'inline'` — required so the node lives inside paragraphs, matching how `@tiptap/markdown` parses `![alt](url)`
- Custom `width` attribute with `parseHTML`/`renderHTML`
- `renderMarkdown(node)` — serializes back to `![alt|w:NNN](media://...)` format
- `addNodeView()` — custom DOM NodeView with a bottom-right drag handle dot (appears on hover)

**Resize persistence** — On `mouseup`, the NodeView reads `editor.getMarkdown()`, does a regex string replacement to embed the new pixel width in the alt text, then calls `editor.commands.setContent(resolveMediaRefs(newMd), { contentType: 'markdown' })`. This triggers `onUpdate` → `onChange` → the normal auto-save pipeline.

**Critical constraint: never use `setNodeMarkup` or `updateAttributes` on Image nodes.** ProseMirror's content validation (`contentMatchAt`) always throws when trying to mutate image node attributes via transactions, because the schema and document structure don't align. The only reliable approach is the markdown string manipulation + `setContent` pattern above.

**`resolveMediaRefs`** (in `WysiwygPane.tsx`) converts `media://` refs to HTML before TipTap sees them:
- `![alt|w:300](media://img.jpg)` → `<img src="/api/media?path=img.jpg" width="300" ...>`
- `![alt|small](media://img.jpg)` → `<img src="..." width="200" ...>` (legacy migration)
- Images without a size → `![alt](/api/media?path=img.jpg)` (TipTap markdown form; CSS applies 500px default)

**Server-side** (`lib/markdown.ts` `convertMediaRefsToHtml5`): handles `|w:NNN` in `<img>` alt text by emitting a `width` attribute; falls back to `img-small/medium/large` CSS classes for legacy presets.

## Key Implementation Details

- **File tree** only includes `.md` files and folders; hidden entries are excluded
- **Folder delete** is guarded — only allowed if empty
- **Settings** (theme, font size, view preference) are localStorage-only
- **Cross-device app state** is stored in each user vault's `.app-state.json`; it currently contains recent notes plus sidebar ordering and pinned paths under `ordering`
- **Folder expand state** persisted in localStorage keyed by `folder-expanded:{path}`
- **YAML frontmatter** hidden in view mode; preserved in save round-trip via `rawFrontmatterRef` in `WysiwygPane`
- **Drag-and-drop** guards: can't drop to same location, can't drop folder into its own descendant
- **Out of scope for v1:** image upload, `chokidar` watch, git integration, multi-user

### Authentication (`lib/auth.ts`, `proxy.ts`)

Google OAuth via `next-auth@4` with email mapping via `.users.json`.

- **Middleware** (`proxy.ts`): In Next.js 16+, `middleware.ts` is renamed to `proxy.ts`. It checks JWT via `getToken()`. Unauthenticated page requests redirect to `/login`; unauthenticated API requests return `401`. Public routes (no auth): `/`, `/blog/*`, `/discover`, `GET /api/blog`, `GET /api/blog/post`, `GET /api/blog/media`, `/share/*`.
- **Auth config** (`lib/auth.ts`): `authOptions` with Google provider, JWT session strategy, `signIn` callback rejects non-whitelisted emails. `getSession()` helper wraps `getServerSession(authOptions)`.
- **API protection** (`lib/apiAuth.ts`): `requireAuth()` returns a `401 NextResponse` or `null`. Called at the top of every API handler (belt & suspenders with proxy/middleware).
- **Login page** (`app/login/page.tsx`): "Sign in with Google" button, shows error for denied/unauthorized users.
- **Session provider** (`components/AuthProvider.tsx`): Wraps app in `<SessionProvider>` in `app/layout.tsx`.
- **Sign-out**: In the Settings panel (AppShell), shows logged-in email + sign-out button.

Required env vars: `NEXTAUTH_URL`, `NEXTAUTH_SECRET`, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`.

### Activity log (`lib/audit.ts`, `app/api/audit/`)

Per-user, file-based change log. Every mutating route calls `await logAudit(baseDir, action, path, toPath?)` immediately after the mutation succeeds, appending to **`.audit.json`** in that user's own vault. Instrumented: `files` POST/PUT/DELETE, `files/rename`, `files/copy`, `folders` POST/DELETE, `recycle/restore`, `media/upload`, `media` DELETE.

Deliberately kept as explicit call sites rather than a route wrapper: one self-contained line beats hidden per-request context, at this scale.

- **Change log, not a request log** — reads are never recorded (those are in `logApi` server output), and content is never captured, only paths.
- **Credential attribution.** `detectVia()` reads the `authorization` header: a `Bearer` assertion (already verified by `requireAuth` upstream) yields `via: 'api-key'` plus the `kid` and its label; otherwise `via: 'session'`, or `'local'` when `AUTH_DISABLED=true`.
- **Coalescing.** Identical action+path+credential within 5 minutes collapses into one entry carrying `count` and `firstTs` — without this, 30-second autosave PUTs bury everything else.
- **Retention.** `auditRetentionDays()` reads `AUDIT_RETENTION_DAYS` (default 15). Entries outside the window are dropped on the next read or write of the file, so it is self-bounding with no cleanup job. The same window governs API key tombstones: `pruneDeadKeys()` in `lib/apiKeyStore.ts` deletes revoked (measured from `revokedAt`) and expired records past it, and unlinks them from `.users.json`. It runs from `listApiKeys()` — never from `findApiKeyById()`, which is on the per-request verify path and must stay read-only.
- **`logAudit` never throws** — a failed audit write must not fail the request that triggered it. It is a read-modify-write on one JSON file, so two simultaneous writes can drop an entry; acceptable for an activity log, not for anything load-bearing.
- **UI:** Settings → "Recent changes" (`components/settings/ActivityModal.tsx`), reading `GET /api/audit?limit=`; groups by day, filters by credential.

### Programmatic access — Ed25519 API keys (`lib/apiKeyAuth.ts`, `lib/apiKeyStore.ts`, `cli/tinker-note-cli.ts`)

A second credential type for headless/LLM/CLI access, alongside the browser cookie session.

- **Asymmetric.** The server stores only the Ed25519 **public** key; the private key lives only in the CLI's env file. Key records (`ApiKeyRecord`: public key + metadata) live in **`.api-keys.json`** (a map keyed by key id at the organizer root), managed by `lib/apiKeyStore.ts` (`addApiKey`/`listApiKeys`/`findApiKeyById`/`revokeApiKey`/`touchApiKey`). `.users.json` only **references** keys via `UserEntry.apiKeyIds: string[]` — no key material there.
- **Assertion.** The CLI mints a short-lived (120s) EdDSA JWT per request — `header {alg:'EdDSA',typ:'JWT',kid}`, `payload {sub:email,iat,exp,aud:'tinkernote'}` — signed with the private key, sent as `Authorization: Bearer`. `verifyBearerAssertion()` (`lib/apiKeyAuth.ts`) looks up the record by `kid`, asserts `record.email === sub`, verifies the signature with `node:crypto` (`crypto.verify(null, …)`), and enforces `exp` + key `expiresAt`/`revoked`.
- **Integration.** `requireAuth()` checks the bearer assertion first; on success it runs the **same** vault-existence + approval gate as the cookie path (via `approvedSessionForEmail`), so revoking the user or the key takes effect immediately. `proxy.ts` lets `/api/*` requests carrying a `Bearer` header through to route-level `requireAuth` (edge runtime lacks the verify primitive).
- **Key management.** `POST/GET/DELETE /api/keys` (cookie-auth). `POST` generates an Ed25519 keypair, stores the public key, and returns the private key + a single-string `tnk_…` API key **once**. That token (`lib/apiKeyToken.ts` `encodeTinkerToken`, decoded by `decodeTinkerToken` in `cli/tinker-api.ts`) is `tnk_` + base64url JSON packing the server URL, email, key id and the raw 32-byte Ed25519 seed — the PKCS#8 PEM is rebuilt from the seed client-side, keeping the token ~200 chars. It is the credential, so it's a password. UI: Settings → "Manage API Keys" (`components/settings/ApiKeysModal.tsx`).
- **CLI.** `bun run cli <command>` (`cli/tinker-note-cli.ts`, dependency-free). Reads `TINKER_TOKEN` (the packed `tnk_…` key; the pre-token `TINKER_API_URL`/`TINKER_EMAIL`/`TINKER_KEY_ID`/`TINKER_PRIVATE_KEY` vars are still honored when it's unset) from env, then `~/.tinker-cli/config.env` (`%USERPROFILE%\.tinker-cli\config.env` on Windows — `defaultConfigFile()` in `cli/tinker-api.ts`, via `os.homedir()`), then a legacy `./.tinker-cli.env` in the cwd as a fallback (see `.tinker-cli.env.example`). All requests carry a 30s timeout (`Config.timeoutMs`), `write` refuses empty stdin (use `--content ""` to blank a note deliberately), and `--json` errors are emitted as JSON on stderr. Commands: `auth` (aliases `login`/`init` — prompts for the single API key and writes the config file at mode 600, default `~/.tinker-cli/config.env`; `--file` for another path; re-runs show the saved key masked and keep it on Enter), `ls`/`tree`, `cat`/`read`, `write` (--content/--from-file/stdin, POST→PUT-on-409), `rm`, `mv`, `mkdir`, `rmdir`, `search`, `sync <local-dir> [remote-dir]` (or `-l`/`--local`, `-r`/`--remote`), `whoami` (prints the CLI and server versions; the app and CLI are versioned independently), `skill install`/`skill print`, `help`; global `--json` for machine output. `skill install` copies the package's bundled `cli/skills/tinkernote/SKILL.md` (a self-contained brief teaching an agent this command set) into a coding agent's skill directory — `--agent claude|codex|all` (default `claude`; targets `~/.claude/skills` or `~/.codex/skills`/`$CODEX_HOME`), `--project` (repo-local `./.claude/skills` instead of home), `--force` to overwrite; `skill print` dumps the raw file to stdout for agents that use a different skill directory. `sync` is a two-way, mtime-based sync between the vault and a local `.md` folder (newest mtime wins per file, no merge); it prints a change table and prompts for confirmation unless `--dry-run`, `--yes`, or `--json` is passed. A failed file doesn't abort the batch — the rest are attempted, failures are listed, and it exits 1. An unreadable `.sync-track` is a hard error rather than a silent fall back to whole-vault scope. `[remote-dir]` scopes it to a vault subfolder and is remembered client-side in `<local-dir>/.sync-track` (never sent to the server) so later runs don't need to repeat it. Access is scoped to exactly the key owner's vault via `getUserDataDir(email)`. **Full usage doc: `cli/README.md`.**
- **CLI is its own npm package.** `cli/` is a self-contained package (`cli/package.json`, name `@msareen/tinker-note-cli`, bin `tinkernote`, `publishConfig.access: public`) decoupled from the Next app and from Bun: `cd cli && npm install && npm run build` (tsc → `dist/tinker-note-cli.js`, gitignored) produces the publishable Node ≥ 18 binary with a `#!/usr/bin/env node` shebang. The source uses only `node:` builtins + global `fetch` (no deps). `files` whitelist publishes `dist/` + `skills/` + `README.md` + `.tinker-cli.env.example`. The root `bun run cli` script runs the same TS source directly for in-repo dev.

## Deployment Scripts (`scripts/`)

- `setup-env.js` — Interactive, dependency-free (`bun run setup`) wizard for first-time environment setup; cross-platform (Windows/macOS/Linux). Prompts for each `.env.local` var, auto-generates `NEXTAUTH_SECRET`, derives `AUTH_DISABLED` from whether Google OAuth credentials were provided, and creates `ORGANIZER_DIR` if missing. Offers a local vs. global scope choice: local writes `.env.local` (default); global persists the variables at the OS level instead — Windows user env vars via `setx`, or an `export` block appended to the shell profile (`~/.zshrc`/`~/.bash_profile`/`~/.bashrc`) on macOS/Linux.
- `setup-tailscale.sh` — Install and connect Tailscale on Raspberry Pi (idempotent)
- `setup-funnel.sh` — Enable Tailscale Funnel to expose the app publicly (idempotent)

## Important

Never auto commit and push, always ask for explicit permission to commit and push.
