# AGENTS.md

This file provides guidance to coding agents (Claude Code, Codex, and others) when working with code in this repository.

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
bun test            # bun's built-in test runner (bun:test): lib/crypto/, the server vault/recycle/rename libs, and cli/
                    # e2ee-tests/ holds Gherkin scenarios, curl API smoke scripts and a Stagehand smoke test (see its README); it is not run by `bun test`
```

## Required Environment

`.env.local` must define:
```
ORGANIZER_DIR=/absolute/path/to/notes
```

All API routes resolve paths relative to `ORGANIZER_DIR`. Path traversal is prevented by sanitizing all inputs before `fs` operations.

> **Careful when running a second instance for testing.** `bun run setup` in global scope exports `ORGANIZER_DIR` from your shell profile, and Next.js gives a real environment variable precedence over `.env.local` — so a throwaway copy of the repo with its own `.env.local` will silently write into your **live** vault. Override it on the command line instead: `env ORGANIZER_DIR=/tmp/test-vault bun run dev --port 3097`.

Optional: `AUDIT_RETENTION_DAYS` (default 15) — the system-wide retention window for the per-user activity log and for revoked/expired API key records.

## Architecture

### API Layer (`app/api/`)

REST endpoints, all returning JSON, all React-Native-compatible (no cookies/sessions):

- `GET/POST/PUT/DELETE /api/files` — file CRUD; `GET` without params returns cached file tree, `GET ?path=` returns file content
- `POST /api/files/rename` — rename/move (`{ oldPath, newPath }`); used for both rename and drag-and-drop move. Returns `409` (`File already exists`) instead of overwriting when `newPath` is taken; a case-only rename is allowed
- `GET/POST/DELETE /api/folders` — folder operations
- `GET /api/search?q=` — full-text + filename search across all `.md` files; `409 vault-encrypted` once this account has a vault (see "End-to-end encryption" below)
- `GET /api/version` — the app's `package.json` version plus a `features` capability list (currently `['e2ee-v1']`, always present); authenticated, and the cheapest authenticated endpoint, so the CLI uses it as its `whoami` credential probe
- `POST /api/render` — server-side markdown → HTML rendering, used by the public blog/share pages (the editor renders markdown client-side)
- `GET/PUT /api/vault` — reads/writes `.vault.json`, the E2EE key-material record (KDF salt/params, wrapped Vault Key, identity public key); `PUT` enforces compare-and-swap on `rev` so two devices adding a wrap concurrently can't silently lose one. See "End-to-end encryption" below.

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

Right-click context menu (`ContextMenu.tsx`): rename, delete, new file/folder in context, and a **Sort** panel (see below).

**New notes and folders land at the top** of the folder they're created in, not alphabetically — in a large vault an alphabetical insert is effectively invisible. Implemented server-side by `prependToOrdering()` (`lib/orderStore.ts`), which moves the new name to the front of its parent's saved order, materializing the folder's current alphabetical listing first if it had no saved order (otherwise the other siblings would fall into the "unknown" tail). It is **opt-in** via `placeAtTop: true` on `POST /api/files` / `POST /api/folders`: the app's create paths send it, the CLI and offline mutation replays don't, so a `sync` upload never rewrites the vault's order file by file.

**Local sort view** (`store/sortStore.ts`, `lib/treeSort.ts`): `manual` (default — the vault's own saved order) plus name asc/desc and modified newest/oldest. It's a **view on this device only** — persisted in localStorage under `tree-sort-mode`, never written back to `.app-state.json`, so the manual order survives untouched underneath. `sortTree()` returns the input by identity for `manual` so memoized consumers don't re-render; folders sort by their newest descendant's mtime, since folder nodes carry no mtime of their own. While a sorted view is active both the tree and column explorers hide their drop gaps and a reorder drop shows `SORT_LOCK_MESSAGE` instead of silently doing nothing — as a **bottom-left** toast, next to the sidebar the drag happened in rather than across the screen (`ToastPlacement` in `store/toastStore.ts`; the default stays bottom-right); dragging an item **into a folder** still works, because that's a move, not a reorder. The sidebar header always carries a small `SortBadge` left of the folder-view/refresh buttons, opening the picker directly (`initialSortView` on `ContextMenu`): dull and labelled `Order` in Manual, accent-tinted with the mode (`A → Z`, `Newest`, …) while a sorted view is on. The picker's **Save this order** commits what the sorted view shows into `.app-state.json` and returns to Manual: it re-reads the tree, builds one `{ folderPath, order }` entry per folder via `orderingFromTree()`, and sends them as a single batch `PUT /api/order` (`{ folders: [...] }` — one read-modify-write instead of a request per folder). It is only offered while a sorted view is active; in Manual there is nothing to commit.

Note title bar (`Breadcrumb.tsx`) has a ⋯ menu (`NoteMenu.tsx`): close tab, copy to clipboard, delete file.

Sidebar header has a ↻ refresh button; fetches use `cache: 'no-store'` to bypass PWA service worker cache.

### URL Structure

- **Editor**: always `/editor`. The active file is **not** in the URL — URL-based routing was removed in `cf6b604` in favour of `sessionStorage`, so per-note deep links like `/editor/path/to/file.md` return 404 by design. (A transient query string may still be set by `hooks/useAppShellCore.ts`.)
- **Blog**: `/blog/<blogSlug>` — per-user public blog listing; `/blog/<blogSlug>/<post-slug>` — individual post
- **Discover**: `/discover` — public aggregate page (all blogs + global feed); unauthenticated `/` redirects here
- `/blog` redirects to `/discover`

### Blog Config (`app/api/blog/config/`)

`blogName` in `.blog.json` is the URL slug and must stay in sync with `blogSlug` in `.users.json`. The `PUT /api/blog/config` endpoint updates both atomically. Pattern: `/^[a-z0-9-]{3,40}$/`. `blogDisplayName` is the human-readable title; `formatSlug(slug)` in `lib/blog.ts` is used as a fallback when it is absent.

### PWA

Via `@ducanh2912/next-pwa` (maintained fork of `next-pwa`, compatible with Next.js 15). Config in `next.config.js`. API routes are `NetworkOnly`; app shell uses service worker caching. Generated files (`public/sw.js`, `public/workbox-*.js`) are gitignored.

### Offline sync (`hooks/useSyncLoop.ts`, `lib/noteCache.ts`, `lib/mutationQueue.ts`, `lib/manifest.ts`, `lib/offlineMutations.ts`)

Note content is **not** service-worker cached — `/api/*` is `NetworkOnly`. Offline availability is an explicit IndexedDB layer instead.

- **`GET /api/manifest`** returns a `path → { mtime }` map for the whole vault (no content), with a 15s per-user in-memory TTL cache (`lib/manifest.ts`, same pattern as `fileCache`). It's the diff input *and* the Pi health check — no separate ping. Invalidated by `invalidateManifestCache()` alongside `invalidateCache()` on every write.
- **`lib/noteCache.ts`** stores `{ path, content, mtime, syncedAt, dirty }` per note in IndexedDB (`lib/db.ts`).
- **`lib/mutationQueue.ts`** queues structural ops made offline (create/delete/rename/mkdir/rmdir). `useSyncLoop` drains it in order *before* anything else: a 404/409 replay counts as already-resolved and is dropped, a network error aborts the drain so ordering survives, any other error drops the entry so one bad mutation can't wedge the queue.
- **`useSyncLoop`** runs on mount, every 30s, and on the browser `online` event. Order: manifest → drain mutations → push dirty notes → diff manifest → reconcile.
- **Conflict rule: `dirty` beats mtime.** A note is only pulled when `serverMtime > client.mtime && !client.dirty` — a locally-edited note is never overwritten by the server, however much newer the server's copy is. (The `useSyncLoop` docstring calls this "last-write-wins by mtime"; that's inaccurate.) A note absent from the manifest is deleted locally if clean, and resurrected/re-pushed if dirty.
- **This deliberately differs from the CLI's `sync`**, which resolves conflicts toward the vault and never deletes. In the browser a `dirty` note is what the user is typing into right now, so local wins; the CLI can't observe edits at all (its directory is written by vim, `cp`, git), so it refuses to guess and asks.
- `PUT /api/files` accepts an optional `mtime` so an offline push stamps the file with when the note was written rather than when it was replayed.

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
- **Out of scope for v1:** `chokidar` watch, git integration

### Authentication (`lib/auth.ts`, `proxy.ts`)

Google OAuth via `next-auth@4` with email mapping via `.users.json`.

- **Middleware** (`proxy.ts`): In Next.js 16+, `middleware.ts` is renamed to `proxy.ts`. It checks JWT via `getToken()`. Unauthenticated page requests redirect to `/login`; unauthenticated API requests return `401`. Public routes (no auth): `/`, `/blog/*`, `/discover`, `GET /api/blog`, `GET /api/blog/post`, `GET /api/blog/media`, `/share/*`.
- **Auth config** (`lib/auth.ts`): `authOptions` with Google provider, JWT session strategy, `signIn` callback rejects non-whitelisted emails. `getSession()` helper wraps `getServerSession(authOptions)`.
- **API protection** (`lib/apiAuth.ts`): `requireAuth()` returns a `401 NextResponse` or `null`. Called at the top of every API handler (belt & suspenders with proxy/middleware).
- **Login page** (`app/login/page.tsx`): "Sign in with Google" button, shows error for denied/unauthorized users.
- **Session provider** (`components/AuthProvider.tsx`): Wraps app in `<SessionProvider>` in `app/layout.tsx`.
- **Sign-out**: In the Settings panel (AppShell), shows logged-in email + sign-out button.

Required env vars: `NEXTAUTH_URL`, `NEXTAUTH_SECRET`; `GOOGLE_CLIENT_ID`/`GOOGLE_CLIENT_SECRET` only if you want Google sign-in. **There is no auth-bypass mode** (the old `AUTH_DISABLED` flag and its `local@localhost` user were removed) — create an email/password account at `/register`, then set its `approval` to `approved` in `.users.json`.

### Activity log (`lib/audit.ts`, `app/api/audit/`)

Per-user, file-based change log. Every mutating route calls `await logAudit(baseDir, action, path, toPath?)` immediately after the mutation succeeds, appending to **`.audit.json`** in that user's own vault. Instrumented: `files` POST/PUT/DELETE, `files/rename`, `files/copy`, `folders` POST/DELETE, `recycle/restore`, `media/upload`, `media` DELETE.

Deliberately kept as explicit call sites rather than a route wrapper: one self-contained line beats hidden per-request context, at this scale.

- **Change log, not a request log** — reads are never recorded (those are in `logApi` server output), and content is never captured, only paths.
- **Credential attribution.** `detectVia()` reads the `authorization` header: a `Bearer` assertion (already verified by `requireAuth` upstream) yields `via: 'api-key'` plus the `kid` and its label; otherwise `via: 'session'`. (Old entries may carry `via: 'local'` from the removed `AUTH_DISABLED` mode; the UI still renders them.)
- **Coalescing.** Identical action+path+credential within 5 minutes collapses into one entry carrying `count` and `firstTs` — without this, 30-second autosave PUTs bury everything else.
- **Retention.** `auditRetentionDays()` reads `AUDIT_RETENTION_DAYS` (default 15). Entries outside the window are dropped on the next read or write of the file, so it is self-bounding with no cleanup job. The same window governs API key tombstones: `pruneDeadKeys()` in `lib/apiKeyStore.ts` deletes revoked (measured from `revokedAt`) and expired records past it, and unlinks them from `.users.json`. It runs from `listApiKeys()` — never from `findApiKeyById()`, which is on the per-request verify path and must stay read-only.
- **`logAudit` never throws** — a failed audit write must not fail the request that triggered it. It is a read-modify-write on one JSON file, so two simultaneous writes can drop an entry; acceptable for an activity log, not for anything load-bearing.
- **UI:** Settings → "Recent changes" (`components/settings/ActivityModal.tsx`), reading `GET /api/audit?limit=`; groups by day, filters by credential.

### AI (Gemini) (`lib/geminiConfig.ts`, `app/api/ai/`, `lib/imageTranscribe.ts`, `lib/voiceNote.ts`)

All model names and the client live in `lib/geminiConfig.ts`. `GEMINI_MODEL` (default `gemini-3.8-flash`) serves text transform and image transcription; `GEMINI_VOICE_MODEL` (default `gemini-2.5-flash`) serves voice notes. Voice is deliberately on the older model: every Gemini 3.x Flash model tested (3.5-flash, 3.8-flash) fabricates sentences from silence or faint mic hiss even when told to answer `NO_SPEECH`, and 3.5-flash-lite answers "00:00"; 2.5 returns nothing, which the caller maps to "no voice detected". If 2.5 is retired, set `GEMINI_VOICE_MODEL` and re-test silence before switching. Gemini 3 calls use `thinkingLevel: LOW` (`MINIMAL` is rejected with a 400) and leave `temperature` at its default (Google advises against lowering it); 2.x calls keep the explicit temperature. The client pins `apiVersion: 'v1beta'` because the SDK 3.x `v1` default rejects `systemInstruction` for 2.5 models.

### Programmatic access — Ed25519 API keys (`lib/apiKeyAuth.ts`, `lib/apiKeyStore.ts`, `cli/tinker-note-cli.ts`)

A second credential type for headless/LLM/CLI access, alongside the browser cookie session.

- **Asymmetric.** The server stores only the Ed25519 **public** key; the private key lives only in the CLI's env file. Key records (`ApiKeyRecord`: public key + metadata) live in **`.api-keys.json`** (a map keyed by key id at the organizer root), managed by `lib/apiKeyStore.ts` (`addApiKey`/`listApiKeys`/`findApiKeyById`/`revokeApiKey`/`touchApiKey`). `.users.json` only **references** keys via `UserEntry.apiKeyIds: string[]` — no key material there.
- **Assertion.** The CLI mints a short-lived (120s) EdDSA JWT per request — `header {alg:'EdDSA',typ:'JWT',kid}`, `payload {sub:email,iat,exp,aud:'tinkernote'}` — signed with the private key, sent as `Authorization: Bearer`. `verifyBearerAssertion()` (`lib/apiKeyAuth.ts`) looks up the record by `kid`, asserts `record.email === sub`, verifies the signature with `node:crypto` (`crypto.verify(null, …)`), and enforces `exp` + key `expiresAt`/`revoked`.
- **Integration.** `requireAuth()` checks the bearer assertion first; on success it runs the **same** vault-existence + approval gate as the cookie path (via `approvedSessionForEmail`), so revoking the user or the key takes effect immediately. `proxy.ts` lets `/api/*` requests carrying a `Bearer` header through to route-level `requireAuth` (edge runtime lacks the verify primitive).
- **Key management.** `POST/GET/DELETE /api/keys` (cookie-auth). `POST` generates an Ed25519 keypair, stores the public key, and returns the private key + a single-string `tnk_…` API key **once**. That token (`lib/apiKeyToken.ts` `encodeTinkerToken`, decoded by `decodeTinkerToken` in `cli/tinker-api.ts`) is `tnk_` + base64url JSON packing the server URL, email, key id and the raw 32-byte Ed25519 seed — the PKCS#8 PEM is rebuilt from the seed client-side, keeping the token ~200 chars. It is the credential, so it's a password. UI: Settings → "Manage API Keys" (`components/settings/ApiKeysModal.tsx`).
- **CLI.** `bun run cli <command>` (`cli/tinker-note-cli.ts`, dependency-free). Reads `TINKER_TOKEN` (the packed `tnk_…` key; the pre-token `TINKER_API_URL`/`TINKER_EMAIL`/`TINKER_KEY_ID`/`TINKER_PRIVATE_KEY` vars are still honored when it's unset) from env, then `~/.tinker-cli/config.env` (`%USERPROFILE%\.tinker-cli\config.env` on Windows — `defaultConfigFile()` in `cli/tinker-api.ts`, via `os.homedir()`), then a legacy `./.tinker-cli.env` in the cwd as a fallback (see `.tinker-cli.env.example`). All requests carry a 30s timeout (`Config.timeoutMs`), `write` refuses empty stdin (use `--content ""` to blank a note deliberately), and `--json` errors are emitted as JSON on stderr. Commands: `auth` (aliases `login`/`init` — prompts for the single API key and writes the config file at mode 600, default `~/.tinker-cli/config.env`; `--file` for another path; re-runs show the saved key masked and keep it on Enter), `ls`/`tree`, `cat`/`read`, `write` (--content/--from-file/stdin, POST→PUT-on-409), `rm`, `mv`, `mkdir`, `rmdir`, `search`, `sync <local-dir> [remote-dir]` (or `-l`/`--local`, `-r`/`--remote`; `--prefer local|server`), `whoami` (prints the CLI and server versions; the app and CLI are versioned independently), `skill install`/`skill print`, `help`; global `--json` for machine output. `skill install` copies the package's bundled `cli/skills/tinkernote/SKILL.md` (a self-contained brief teaching an agent this command set) into a coding agent's skill directory — `--agent claude|codex|all` (default `claude`; targets `~/.claude/skills` or `~/.codex/skills`/`$CODEX_HOME`), `--project` (repo-local `./.claude/skills` instead of home), `--force` to overwrite; `skill print` dumps the raw file to stdout for agents that use a different skill directory. `sync` is a two-way sync between the vault and a local `.md` folder; it prints a change table and prompts for confirmation unless `--dry-run`, `--yes`, or `--json` is passed. Direction comes from `lastSyncAt` in `.sync-track` (written by `markSynced()` after every run): a sync stamps both copies with the same mtime, so a file past that moment on exactly one side is an unambiguous upload/download, and only a file past it on **both** sides is a candidate conflict. That candidate is then settled on **content**, not mtime — mtime moves for reasons unrelated to editing (`cp -r`, `git checkout`, a restored backup, a no-op save) and is compared across two machines whose clocks need not agree. Equal mtimes are re-checked on content when both sides moved since the baseline, since mtime's one-second granularity otherwise hides a same-second divergence entirely. A file new on one side transfers; a file differing only in mtime gets a `touch` (local timestamp corrected, nothing written); a file whose **bytes** differ is a `SyncConflict` and is never resolved automatically — it's listed with both sizes and both mtimes and decided per-file at the prompt, or in bulk via `--prefer local|server` (which discards the losing version). `--yes` covers the unambiguous transfers only and does not settle conflicts. Sizes come from the new `size` field on file tree nodes and act as a free pre-filter — the remote file is fetched for byte comparison only when the sizes match. `sync` **never deletes** on either side: a note present on one side and absent on the other is treated as new and copied across, because absence can't be distinguished from "never synced here" and resolving it as a delete could empty a vault. For an encrypted vault, every content comparison and transfer goes through a `SyncCodec` (`planSync`/`applySync`'s optional `codec` param in `cli/tinker-api.ts`, built from `cli/crypto.ts`'s `encryptEnvelope`/`decryptEnvelope` in `tinker-note-cli.ts`) — `contentDiffers` decrypts fetched remote content before comparing it to local plaintext, `uploadFile` encrypts before sending, `downloadFile` decrypts before writing to disk. The size pre-filter (`remote.size !== local.size` ⇒ differs) is skipped whenever a codec is present: ciphertext (envelope) length is never comparable to plaintext length even for byte-identical content, so trusting it there would report every encrypted note as conflicting, forever — a real correctness bug the codec threading exists specifically to avoid, not just a lost optimization. A failed file doesn't abort the batch — the rest are attempted, failures are listed, and it exits 1. An unreadable `.sync-track` is a hard error rather than a silent fall back to whole-vault scope; a missing or malformed `lastSyncAt` inside an otherwise-valid file is not an error — it just means "no baseline", which every branch handles conservatively by falling back to a content check. `uploadFile` reads a note back after uploading it when the local copy had no frontmatter, because `PUT /api/files` prepends frontmatter in that case — without the read-back the two copies could never be byte-equal and the next local edit would surface as a conflict the sync itself manufactured. `[remote-dir]` scopes it to a vault subfolder and is remembered client-side in `<local-dir>/.sync-track` (never sent to the server) so later runs don't need to repeat it. Access is scoped to exactly the key owner's vault via `getUserDataDir(email)`. **Full usage doc: `cli/README.md`.**
- **CLI is its own npm package.** `cli/` is a self-contained package (`cli/package.json`, name `@msareen/tinker-note-cli`, bin `tinkernote`, `publishConfig.access: public`) decoupled from the Next app and from Bun: `cd cli && npm install && npm run build` (tsc → `dist/tinker-note-cli.js`, gitignored) produces the publishable Node ≥ 18 binary with a `#!/usr/bin/env node` shebang. The source uses only `node:` builtins + global `fetch` (no deps). `files` whitelist publishes `dist/` + `skills/` + `README.md` + `.tinker-cli.env.example`. The root `bun run cli` script runs the same TS source directly for in-repo dev.

### End-to-end encryption (`lib/crypto/`, `store/vaultStore.ts`, `components/vault/`, `app/api/vault/`) — in progress

A zero-knowledge vault mode is being built per the design in `feature/e2ee-vault/` (`design.md` is the original plan; the per-phase files there are the living status tracker — check it for the current, authoritative build status before this paragraph, which summarizes). The server is meant to never hold enough information to decrypt a note; identity (Google OAuth, or email/password) stays separate from a Vault Password that only the client ever sees. **Landed so far:** the full key hierarchy, the unlock gate, encrypt/decrypt wired into every place note *and attachment* content crosses a boundary, email/password accounts (a password account is encrypted from birth — see below), devices/recovery/password-change/rotation (silent per-device unlock, manual pairing, a rotation wizard), declassified publishing (Phase 5 — blog/share work correctly for an encrypted vault; see below), and the two whole-vault conversions — **Encrypt existing notes** (enrollment) and **Disable encryption** (Phase 3.6; see "Enrollment and Disable" below). **Not yet built:** Google↔password account linking, and HEIC transcoding and AI image transcription for encrypted attachments (both are server-side byte readers with no way to decrypt — see the attachments bullet below).

- **`lib/crypto/envelope.ts`** — pure encode/decode/detection for the on-disk envelope format. An envelope is deliberately shaped like YAML frontmatter (`isEnvelope()` checks for a `tnk:` header field) so it survives `POST`/`PUT /api/files`'s frontmatter-injection guard, `gray-matter`, and `git`/`cp`/`vim`, without those needing to know encryption exists.
- **`lib/crypto/primitives.ts`** — Argon2id (`hash-wasm`), HKDF/AES-KW/AES-GCM (WebCrypto), X25519 (`@noble/curves`), random bytes, base64url, constant-time compare, zeroize. `Bytes = Uint8Array<ArrayBuffer>` is used at every WebCrypto-facing boundary — TypeScript 5.7+'s generic `Uint8Array<ArrayBufferLike>` default isn't assignable to `BufferSource` otherwise.
- **`lib/crypto/records.ts`** — `encryptNote`/`decryptNote`, stateless (takes `VK_wrap` bytes directly). A fresh Record Key wraps every save.
- **`lib/crypto/recordIds.ts`** — tracks each note's stable envelope id by path for the session (minted on first encryption, observed from an existing envelope on decrypt, carried across renames via `renameRecordId`). Keeps every boundary point that encrypts the same path agreeing on one id without passing it around explicitly.
- **`lib/crypto/keyring.ts`** — the session singleton. Holds the Vault Key as a non-extractable `CryptoKey` (imported once on unlock/creation; WebCrypto forbids `extractable: true` for HKDF imports outright, which happens to match the design intent exactly). `createVault`/`unlockWithPassword`/`unlockWithRecoveryKey`/`lock`, path-keyed `encryptNote(plaintext, path)`/`decryptNote(envelope, path)` (the only crypto entry point feature code should use), `subscribe()` for UI state, and an auto-lock idle timer.
- **`.vault.json`** (`lib/vaultStore.ts`, `GET/PUT /api/vault`) — the one file the server is allowed to hold about an encrypted vault: KDF salt/params, wrapped copies of the Vault Key, and the identity public key. `PUT` enforces compare-and-swap on `rev` (unlike `.users.json`/`.api-keys.json`, a lost update here can lock someone out) via the same atomic tmp-file-then-rename pattern as `lib/appState.ts`. Route-level validation is structural only. `enrollment.state` starts `'running'` for a Google/separate-password vault (`'done'` immediately for a password account) and is flipped to `'done'` by the enrollment wizard — see "Enrollment and Disable" below.
- **`store/vaultStore.ts` + `components/vault/UnlockGate.tsx`** — `app/editor/page.tsx` renders `<UnlockGate>` around a child component (`EditorContent`) that owns the `activeTabPath` restore effect; splitting it out (rather than just visually nesting `<AppShell/>`) is what actually delays `useFileTree`'s and `useSyncLoop`'s mount-time fetches until the vault is unlocked, since a `useLayoutEffect` fires on mount regardless of what JSX its owner returns. `UnlockGate` covers: checking / no-vault (creation form + one-time recovery-key reveal) / locked+unlocking (password or recovery-key unlock) / unlocked (renders children) / error+retry.
- **Devices, recovery, password change, and Vault Key rotation** (`lib/crypto/device.ts`, `lib/crypto/devicePairing.ts`, `lib/crypto/keyring.ts`, `components/settings/{DevicesModal,VaultSecurityModal}.tsx`) — Phase 3.
  - `device.ts` gives each browser its own X25519 identity keypair in IndexedDB, using *native* WebCrypto X25519 (`generateNativeX25519KeyPair` in `primitives.ts`) rather than `@noble/curves`, so the private key is a genuinely non-extractable `CryptoKey`; the two interoperate on the wire since a public key is just 32 raw bytes either way. `getDeviceIdentity()` is a non-creating read (used by `checkVault()`'s silent-unlock probe, which must never mint a device identity just by looking) alongside the creating `getOrCreateDeviceIdentity()`.
  - `keyring.ts#trustThisDeviceWithPassword` re-derives `VK` from the password (not the live session, whose `VK` is a non-extractable `CryptoKey`) to ECDH-wrap it to a device's public key; `unlockWithDeviceWrap` is the reverse, silent path `store/vaultStore.ts#checkVault()` tries before falling back to `'locked'`. `devicePairing.ts` encodes/decodes the manual pairing code (`deviceId:base64url(pubkey)`, shown as text + a `react-qr-code` QR) — a full camera QR *reader* wasn't built, per the plan's own explicit allowance; pairing is copy/paste.
  - `keyring.ts#prepareSeparatePasswordChange`/`unlockWithRecoveryKeyAndSetPassword` cover the `kekSource: 'separate-password'` (Google, or opted-out password accounts) rewrap paths — `login-password` accounts use Phase 1.5's `preparePasswordChange` instead, since that path also has to touch `.auth.json`'s `authProof` via `PUT /api/auth/password`. **Recovery for `login-password` accounts** (Phase 3.5, `feature/e2ee-vault/phase-3.5-login-password-recovery.md`) goes through `POST /api/auth/recover/challenge` + `POST /api/auth/recover` instead, because the login credential (`authProof` in `.auth.json`) must be replaced too and the user can't supply the old password. Authorization is a proof of Vault Key possession, not a session: the server issues a stateless challenge (its ephemeral X25519 key is `HMAC(NEXTAUTH_SECRET, email, challengeId, expiresAt)`, nothing stored), the client unwraps `VK` with the recovery key, decrypts the vault's identity private key, and returns an HMAC over the exact change (`lib/crypto/recoverProof.ts`, shared by client and server so the byte format can't drift). Unknown or ineligible emails get a deterministic decoy challenge, so account existence isn't revealed. A failed proof deliberately does **not** count toward the login lockout (a 256-bit MAC can't be guessed; counting would let an attacker lock the owner out) — per-IP/per-email rate limits cover abuse. `keyring.ts#recoverLoginPassword` derives the new `KEK` and `authProof` from one `MK`; `lib/crypto/loginRecovery.ts#runLoginRecovery` is the request sequence shared by the login page's "Forgot password?" form and `vaultStore#recoverAndSetPassword`; `lib/passwordReset.ts#applyLoginPasswordChange` is the vault-then-auth write (with rollback) shared with `PUT /api/auth/password`.
  - `keyring.ts#startRotation`/`rewrapNoteForRotation`/`rewrapAttachmentForRotation`/`finishRotation` — a resumable Vault Key rotation (`VaultSecurityModal.tsx`'s wizard walks the file tree, skips any envelope whose `header.gen` already matches, rewraps the rest, bumps `.vault.json`'s `gen`). Deviates from `design.md`'s claim that rotation only changes the `rk:` header field and leaves note bodies byte-identical: `records.ts` binds the *entire* header — including `rk`/`gen` — into the AEAD's AAD, so changing them necessarily invalidates the existing body's auth tag. Rotation therefore fully decrypts and re-encrypts each note body under a fresh Record Key; the plan's actual goals (cheap, resumable, one PUT per note, old generation's access revoked) still hold.
  - Both modals gate behind `useVaultStore().vault !== null` in `SettingsPaneContent.tsx`'s "Vault" section. Enrollment and Disable live in the same modal (next bullet).
- **Enrollment and Disable** (Phase 3.6, `feature/e2ee-vault/phase-3.6-enrollment-and-disable.md`; UI in `components/settings/EncryptionSection.tsx`, mounted in `VaultSecurityModal`). Two whole-vault conversions sharing one engine, `lib/crypto/vaultConversion.ts#runConversion(direction, io, opts)`: walk every note, recycled note and attachment and put it in the other form. **Stateless and resumable** — no cursor; each item is checked on its own (already in the target form ⇒ skip), so a closed tab is finished by running it again, and a half-converted vault is always usable (`isEnvelope` is per file). All server access goes through an injected `ConversionIO` (`vaultConversionIO.ts` is the `fetch` one), so tests run the real keyring against an in-memory fake. Every converted note/attachment is **decrypted again in memory and compared to its source before it overwrites the original**; a mismatch fails that one item and leaves the file untouched. A note's mtime is preserved (`PUT /api/files` already accepts `mtime`); `bytesToUtf8` uses `ignoreBOM: true` so a leading BOM survives the round trip.
  - `lib/crypto/vaultLifecycle.ts` orchestrates: `assessPreflight`/`gatherPreflight` (blocks on locked, offline, unsaved tabs, dirty notes, queued offline mutations), `runEncryptionEnrollment`, `runDisableEncryption`, `abortDisableEncryption`. Each pauses the sync loop (`lib/syncPause.ts`, checked by `useSyncLoop`), converts up to 3 passes while the server's scan still shows work, and only then makes the one state change — it never does so after a failure. Local IndexedDB caches are cleared afterwards (`noteCache.clearAllNotes`, `docCache.clearAllDocs`): they'd otherwise hold plaintext after enabling, or undecryptable ciphertext after disabling. Attachments convert one at a time (an attachment of up to ~100 MB is held in memory three times).
  - **Server guardrails** — header-only, so no zero-knowledge is spent (`lib/vaultScan.ts`, `GET /api/vault/scan`): `PUT /api/vault` refuses `running → done` while any plaintext note or recycled note remains (`409 enrollment-incomplete` + counts); `DELETE /api/vault?rev=` refuses unless the vault is `running` + `direction: 'decrypting'` and no envelope or encrypted attachment remains (`409 vault-not-empty`), and always `400`s for a `login-password` account (its login derives from the vault's salt, so deleting the vault would make the account impossible to sign in to — Disable is hidden for those). `POST`/`PUT /api/files` return `409 vault-encrypted` for a non-envelope note once the vault is `done`, and `409 no-vault` for an **envelope** when the account has no vault — the latter stops a second device that still has the key in memory from orphaning an undecryptable note after Disable. Plaintext is accepted while `running` in either direction, which is what lets Disable write notes back.
  - `enrollment.direction` (`'encrypting'` | `'decrypting'`, optional) says which way a `running` vault is going, so a resumed session offers to *finish disabling* rather than re-encrypt what was already decrypted; the UI can also back out (`abortDisableEncryption`). Enrollment can optionally purge the recycle bin instead of encrypting it. New routes: `PUT /api/media` (replace an attachment's bytes + `encryption` metadata in place; omit the metadata to store plaintext), `GET /api/recycle?id=` and `PUT /api/recycle` (read/replace a recycled note). `GET /api/media` now sends `Cache-Control: private, no-cache` + a weak `ETag` (was `immutable`) — bytes change in place now, and an immutable browser cache would keep serving the old form.
  - `lib/crypto/exportZip.ts` builds a **decrypted notes backup** (`.zip`, stored/uncompressed, no ZIP64 — it throws past 65,535 files or 4 GiB) entirely in the browser; both wizards require it or an "I have a backup" tick. **Attachments are not included** (can be gigabytes). Honest limits are in the wizard's text: old plaintext bytes can survive in freed disk blocks, published/shared copies stay public, and API keys created before enrollment can't read an encrypted vault.
- **Encrypt/decrypt boundary points** — content only ever crosses the client/server boundary, or IndexedDB, as an envelope when a vault is unlocked:
  - `lib/docCache.ts` / `lib/noteCache.ts`: `getDoc`/`getNote` decrypt transparently on read (fail safe: a locked vault or corrupt envelope returns a cache miss, not ciphertext or a thrown error); `putDoc`/`putNote` encrypt transparently on write, guarded by `isEnvelope()` so already-encrypted content is never double-wrapped. This symmetry matters: a function that reads via the decrypting getter and writes the result straight back (`updateDocOnSave`, `updateNoteOnSave`) would otherwise silently launder ciphertext into plaintext at rest. `searchNotes()` decrypts one note at a time as it scans rather than the whole vault up front.
  - `hooks/useOpenFile.ts`, `hooks/useSyncLoop.ts#fetchNoteContent`: decrypt a freshly-fetched server envelope before use (must happen before `resolveSync`'s three-way merge — comparing raw ciphertext would look like a conflict on every save, since a fresh Record Key makes the bytes differ even for identical content).
  - `hooks/useEditor.ts#save`, `lib/offlineMutations.ts#offlineCreateFile`, `lib/aiDockShared.ts#createFileWithRetry`, `hooks/useAppShellCore.ts` (`createFromDraft`, drag-drop `.md`/`.txt` import), `components/Sidebar/ContextMenu.tsx#handleSummarizeFolder`: encrypt before `POST`/`PUT /api/files`. Each of these also returns/caches the *plaintext* they already had rather than decrypting the server's echoed-back envelope — the server never rewrites an envelope (the frontmatter-injection guard below skips it), so the round-trip would be redundant.
  - `hooks/useSyncLoop.ts#pushNote`, `lib/mutationQueue.ts` replay: deliberately do **not** encrypt — by the time content reaches these, it was already encrypted when cached (via `putNote`), so forwarding it unchanged is correct; encrypting again would double-wrap ciphertext as if it were plaintext.
  - `GET /api/search` returns `409 vault-encrypted` once an account has a vault — the server can't usefully grep ciphertext, and the browser already searches decrypted content locally via `noteCache.searchNotes()`.
- **Frontmatter injection is envelope-aware.** `POST`/`PUT /api/files` (`app/api/files/route.ts`) check `isEnvelope(content)` before injecting `date`/`source` frontmatter, so an envelope's frontmatter-shaped header is never mistaken for a plaintext note missing frontmatter.
- **Email/password accounts** (`lib/authStore.ts`, `lib/rateLimit.ts`, `app/api/auth/{salt,register,password,recover}/`, `app/register/`) — a first-party login alongside Google, where the account password doubles as the Vault Password by default. One password splits into two independent HKDF outputs from the same Argon2id `MK`: `KEK` (`tnk.v1.kek`, stays on the device, unwraps the Vault Key) and `authProof` (`tnk.v1.auth`, sent to the server to log in). HKDF's domain separation is what makes this safe — the server holding `authProof` can't compute `KEK` from it.
  - `.auth.json` at the organizer root (`lib/authStore.ts`) stores only an Argon2id hash of `authProof` (cheap params — `authProof` is already 256 bits of HKDF output, not a guessable password) plus `failedAttempts`/`lockedUntil` for exponential-backoff lockout. Deliberately its own file, not a `.users.json` field, since that file already has a documented lost-update problem.
  - `POST /api/auth/salt` is unauthenticated by necessity (the client needs the vault's KDF salt *before* it can prove anything) and returns a deterministic HMAC-based decoy for any email with no vault, so probing a nonexistent account costs the same as a real one. `/api/auth/*` reaches these routes without any `proxy.ts` whitelisting — that whole prefix was already excluded from the middleware for NextAuth's own `[...nextauth]` routes.
  - `lib/auth.ts` gains a `CredentialsProvider` alongside Google; its `signIn`/`jwt` callbacks were rewritten to branch on `account.provider` (Credentials has no OAuth `profile`, only whatever `authorize()` returned as `user`).
  - `lib/crypto/keyring.ts#createVault(password, kekSource)` — `kekSource: 'login-password'` additionally derives `authProof` and sets `enrollment.state: 'done'` immediately (no plaintext phase to convert). `deriveLoginCredential`/`unlockWithDerivedKek` split registration's one-shot derivation into two steps so the login page can `signIn()` with `authProof` and unlock with the already-derived `KEK` in the same round of user input — one password, one prompt (a full page reload still falls back to the ordinary password-only unlock gate, which works identically regardless of `kekSource`).
  - `lib/vaultStore.ts#validateVaultInput` was extracted out of `app/api/vault/route.ts` so `POST /api/auth/register` (which also creates a vault) reuses the exact same structural check rather than a second, potentially diverging one.
- **Attachment encryption** (`lib/crypto/attachments.ts`, `lib/crypto/mediaBlobCache.ts`) — chunked, so HTTP Range keeps working for audio/video scrubbing; a single AES-GCM call over the whole file would make that impossible (there's no way to decrypt "the middle" of one AEAD ciphertext).
  - `lib/crypto/attachments.ts` splits plaintext into fixed 64 KiB (`PLAINTEXT_CHUNK_SIZE`) chunks, each its own AES-256-GCM ciphertext with nonce `noncePrefix(8B) ‖ chunkIndex(4B)` and AAD binding `mediaId:index:totalChunks` — a chunk can't be replayed into another attachment, reordered, or silently dropped from the end without decryption failing (`decryptAttachment` also hard-checks the assembled length against the claimed `plaintextSize`). Stateless, like `records.ts`: takes the Attachment Key (`AK`) directly, never touches `VK`.
  - `lib/crypto/keyring.ts#encryptAttachmentUpload`/`decryptAttachmentDownload` are what stand between `attachments.ts` and `VK_wrap` — `AK` is wrapped the same AES-KW way a note's Record Key is. `encryptAttachmentUpload` takes `mediaId` as a parameter rather than generating it, because the AAD has to bind a media id the *client* already knows before the server has assigned one — so the client mints the UUID, uploads it alongside the ciphertext, and `lib/photoNote.ts#saveMediaFile` uses that id (via `clientMediaId`) instead of minting its own, only when `encryption` metadata is present.
  - `MediaEntry.encryption` (`types/api.ts`, `lib/media.ts`) carries `{ wrappedKey, noncePrefix, chunkSize, plaintextSize, gen }`, opaque to the server, same as `wraps.password.ct` is to `.vault.json`. `app/api/media/upload/route.ts` treats these fields structurally only, and — this mattered in practice — `hooks/useMediaUpload.ts` sets the uploaded `Blob`'s `type`/filename to the *original* file's, not "application/octet-stream", since the server's HEIC/MIME checks and the stored `MediaEntry.type` used for display both read the declared type, never the actual bytes.
  - **The display path is where this got risky.** A plain `<img src="/api/media?path=...">` has no JS in the loop — the browser fetches it directly. `lib/crypto/mediaBlobCache.ts` intercepts this at the only place that can: the *rendered DOM element's* `src`, swapped to a `blob:` URL after a JS fetch+decrypt, while `node.attrs.src` and the markdown serialization (`ResizableImage.ts#renderMarkdown`, `AudioBlock.tsx#renderMarkdown`) stay on the canonical `/api/media?path=...` form always, so TipTap's round-tripping and `resolveMediaRefs()`/`restoreMediaRefs()` in `lib/editorMarkdown.ts` never have to know encryption exists. `AudioBlock.tsx` gained a custom `addNodeView()` for this (it previously rendered declaratively via `renderHTML`, which gives no post-mount hook). One real bug this surfaced: `element.src = blobUrl` reflects into the `src` *content attribute* too, so `getAttribute('src')` stops returning the canonical URL — `WysiwygPane.tsx`'s image context-menu and long-press handlers read the DOM directly and broke until fixed to read `mediaBlobCache.ts`'s `MEDIA_SRC_ATTR` (`data-media-src`) instead, which `applyMediaSrc()` stamps alongside `src` specifically so the canonical URL survives the swap. `components/media/MediaCard.tsx` (plain React `<img>`, not a TipTap NodeView) uses the module's `useMediaSrc()` hook instead of the imperative `applyMediaSrc()`.
  - Deliberately not a service-worker interceptor — `/api/*` stays `NetworkOnly` on purpose, and handing the Vault Key to a service worker would widen its exposure for no real gain over resolving blob URLs from the page itself.
  - Two server-side byte readers had no way to keep working on ciphertext and were gated off rather than silently left broken: HEIC→JPEG transcoding (`lib/photoNote.ts#saveMediaFile` skips it whenever `encryption` metadata is present — the client is responsible for converting before encrypting) and `POST /api/ai/transcribe-image` (returns `501` for an attachment with `encryption` metadata, since transcribing it would need the client to decrypt and POST plaintext bytes, which this pass didn't build).
- **Publish state moved fully into `.blog.json`.** `publishFile`/`unpublishFile` (`lib/blog.ts`) no longer read or rewrite the note's frontmatter — the note is never touched — because an encrypted note's frontmatter isn't something the server can parse, and `.blog.json` was already the entry point every route actually checked. `title` is now supplied by the caller (`Breadcrumb.tsx` extracts it client-side from the open tab's content via `lib/editorMarkdown.ts#parseContent`) rather than read from disk. `POST /api/blog/rebuild` and the "Rebuild Blog" button are gone — they existed to re-derive `.blog.json` by re-scanning every note's frontmatter, which has nothing left to reconstruct from once `.blog.json` is authoritative.
- **Declassified publishing** (`lib/blog.ts`, `lib/shares.ts`) — Phase 5. Publish/share are client-side declassification, not server-side reads of the (possibly encrypted) vault file: the client already has the note's plaintext in memory (the editor buffer is always plaintext regardless of vault mode) and POSTs it directly to `/api/blog/publish` / `/api/share`, which write it into a new `.published/<path>` / `.shared/<path>` plaintext copy — genuinely public, genuinely not encrypted. `app/api/blog/post/route.ts`, `app/blog/[blogSlug]/[...slug]/page.tsx`, and `app/share/[token]/page.tsx` read from these areas, never the live vault file, so they work identically for a plaintext or encrypted vault. Unpublish/unshare delete the declassified copy (but not referenced published media — see below); `hooks/useEditor.ts#redeclassifyIfNeeded` re-pushes the plaintext after every save to a currently-published/shared path so the public copy never goes stale. `Breadcrumb.tsx`'s Publish/Share actions show a `window.confirm()` warning that the copy is "NOT end-to-end encrypted" before proceeding. Referenced `media://` files are copied into `.published/media/` on publish; `app/api/blog/media/route.ts` was fixed alongside this to check existence in `.published/media/` as its access-control gate, replacing a prior bug where it served any file registered in `.media.json` to anyone who knew the slug and filename.

## Releases

Two independently versioned packages share one git history, so **tags are always prefixed** — never a bare `vX.Y.Z`:

| Component | Package | Manifest | Tag | Latest | Distribution |
|---|---|---|---|---|---|
| App | `@msareen/tinker-note` | `package.json` | `app-v*` | `app-v0.13.0` | `private: true` — self-hosted, deployed with `bun run pm2:update`. Never published to npm. |
| CLI | `@msareen/tinker-note-cli` | `cli/package.json` | `cli-v*` | `cli-v0.5.0` | Published to npm **manually** (`cd cli && npm publish`), before the GitHub release. |

The CLI redeclares the server's response shapes rather than importing them (it has no dependency on the app, by design), so every server field it consumes needs an `undefined` fallback — mixed app/CLI versions are normal, since npm updates independently of the self-hosted server. `size` on file tree nodes is the current example: absent, `sync` falls back to fetching content to compare.

Use the **`git-release` skill** (`.claude/skills/git-release/SKILL.md`) to cut a release. It preflights (clean tree, commit pushed, tag free, typechecks) and, for a CLI release, refuses to tag until `npm view @msareen/tinker-note-cli version` matches `cli/package.json` — a release linking an uninstallable version is worse than none.

## Deployment Scripts (`scripts/`)

- `setup-env.js` — Interactive, dependency-free (`bun run setup`) wizard for first-time environment setup; cross-platform (Windows/macOS/Linux). Prompts for each `.env.local` var, auto-generates `NEXTAUTH_SECRET`, treats Google OAuth credentials as optional (email/password accounts work without them), and creates `ORGANIZER_DIR` if missing. Offers a local vs. global scope choice: local writes `.env.local` (default); global persists the variables at the OS level instead — Windows user env vars via `setx`, or an `export` block appended to the shell profile (`~/.zshrc`/`~/.bash_profile`/`~/.bashrc`) on macOS/Linux.
- `setup-tailscale.sh` — Install and connect Tailscale on Raspberry Pi (idempotent)
- `setup-funnel.sh` — Enable Tailscale Funnel to expose the app publicly (idempotent)

## Important

Never auto commit and push, always ask for explicit permission to commit and push.

<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->
