# react-migration — design

## 1. What Next.js is actually doing today

Measured on the repo, not assumed:

| Concern | Today | Count |
|---|---|---|
| API | `app/api/**/route.ts` handlers on `NextRequest`/`NextResponse` | 47 files, 51 `next/server` imports |
| Auth gate | `proxy.ts` (middleware, `getToken`) + `requireAuth()` in every handler | 1 + 6 `getServerSession`/`getToken` callers (`lib/auth.ts`, `proxy.ts`, `app/page.tsx`, `/discover`, two `/blog` pages) |
| Session | `next-auth@4` (Google + Credentials, JWT cookie) | 13 client imports of `next-auth/react`, 9 server |
| Pages | App Router: `/`, `/editor` (+ `app/editor/layout.tsx`), `/login`, `/register`, `/reset`, `/cli-auth`, `/signup`, `/signup/complete`, `/pending` | CSR; `'use client'` on 62 files |
| Public SSR | `/blog`, `/blog/[slug]`, `/blog/[slug]/[...slug]`, `/discover`, `/share/[token]` | server components, `generateMetadata`, `notFound()`, `redirect()` |
| Route handler as page | `/share-target` (Web Share Target POST → 303) | 1 |
| PWA | `@ducanh2912/next-pwa` (Workbox: API NetworkOnly, navigations NetworkFirst, `/_next/static` CacheFirst) | 1 config |
| Rewrites | `/mcp`, `/mcp/health` → `127.0.0.1:$MCP_PORT`, **baked at build time** | 1 |
| Misc | `next/link` (7), `next/navigation` (13), `next/dynamic` (2 files, 4 `ssr:false` panes), `next/font/google`, `next/script`, `NEXT_PUBLIC_APP_VERSION`; `next/image` unused | ~80 files import something from `next*` |
| `next/headers` | `lib/apiAuth.ts`, `lib/audit.ts`, `app/api/app-state/remote-mcp/route.ts` (read `authorization` / `x-tinker-remote-mcp`) | 3 |
| Build | `next build --webpack && node customization/customization.js` (patches `public/manifest.json`, copies icons; customization config is read at runtime) | 1 |

The editor, sync loop, E2EE keyring, IndexedDB caches and Zustand stores are already pure client code. That is the part worth keeping untouched.

## 2. Target architecture

```
                 ┌──────────── web / desktop renderer ────────────┐
                 │  Vite + React 19 SPA (React Router)            │
                 │  editor, tree, sync loop, E2EE keyring (as is) │
                 │            │                                   │
                 │     NotesBackend  (Phase 6)                    │
                 │      ├─ HttpBackend  → REST (same contract)    │
                 │      └─ LocalFsBackend → Electron IPC (Ph. 8)  │
                 └────────────────────────────────────────────────┘
                                   │ REST + cookie/bearer
   ┌───────────────────────────────▼──────────────────────────────┐
   │ server/  (Hono on Bun, Node-compatible)                       │
   │  middleware: log → auth gate → rate limit                     │
   │  47 handlers, unchanged signature (Request) → Response       │
   │  static SPA + service worker, SSR for blog/share/discover    │
   │  optional /mcp reverse proxy (runtime, not build-time)       │
   └───────────────────────────────────────────────────────────────┘
   lib/ (fileCache, vaultStore, crypto, blog …)  shared by server and client as today
```

Repo layout stays flat, in the style of `cli/`: root = web app + server; `desktop/` is its own package (like `cli/`) that bundles from the root by relative path. `cli/` is already a bun workspace (root `workspaces: ["cli"]`), so `desktop/` is added to the same list; `connected-lib/` stays a plain source folder with no `package.json`.

## 3. Decisions

Each has a recommendation; **D1–D4 must be confirmed in Phase 0** because everything downstream depends on them.

### D1. Client toolchain: Vite + React Router (data-less, library mode)
Alternatives: Next static export (keeps the thing being removed), Remix/React Router framework mode (SSR we do not need), Parcel/Rsbuild. Vite is the default for Electron too (`electron-vite`), and Tailwind 3 / PostCSS / TipTap all work unchanged. React Router v7 in plain SPA mode: file layout `src/routes/*.tsx`, no loaders needed (all data via `fetch` as today).

### D2. Server: Hono on Bun, handlers kept as web-standard `(Request) → Response`
The 47 handlers already use the Fetch API objects (`NextRequest extends Request`). Plan: a ~100-line `lib/http.ts` shim exporting the few things handlers use from `next/server` (`NextResponse.json`, `.redirect`, cookie helpers, `nextUrl.searchParams`), then codemod `from 'next/server'` → `from '@/lib/http'`. Handlers stay where they are; `server/routes.ts` maps method+path → handler (generated from the `app/api` tree so Next and the new server cannot drift during the dual-run phase). Alternatives: Express/Fastify (adapter code per handler, no gain), Elysia (Bun-only; blocks Node/Electron embedding), rewriting handlers (risk for zero benefit).
Why Hono: Fetch-native (no adapter), runs on Bun, Node and in Electron's main/utility process, small, has middleware for cookies/CORS/static/compression.
**Session bridge during dual-run:** `getSession()` is `getServerSession(authOptions)` with no arguments, which reads cookies through Next's request scope and throws outside it. Until Phase 2, the new server resolves cookie sessions with `next-auth/jwt`'s `decode()` (framework-free) on the session cookie, behind the same `getSession()` signature. Without this, Phase 1 could serve only bearer requests.

### D3. Auth: replace `next-auth@4` with a thin own layer (`jose` + `arctic`)
`next-auth@4` is built around Next's request/response model and cannot cleanly run in Hono. Surface actually used: Google OAuth, one Credentials provider (the `authProof` flow), JWT cookie, `signIn`/`signOut`/`useSession`, `callbackUrl`. That is small enough to own and it removes the `NEXTAUTH_*` coupling. Alternative: `@auth/core` (the maintained successor) via `@hono/auth-js` — less code, but a different cookie name/salt and more behaviour to re-verify; keep as the fallback if the spike in Phase 2 shows the own layer exceeding ~400 lines.
**Session continuity:** recommended: the own layer *reads* the legacy cookie as well. A next-auth v4 session is a `dir`/`A256GCM` JWE keyed by HKDF-SHA256 of `NEXTAUTH_SECRET` (info `NextAuth.js Generated Encryption Key`), named `next-auth.session-token` or `__Secure-next-auth.session-token`, possibly chunked (`.0`, `.1`, …). Decoding it is ~30 lines of `jose`. On the next request the layer reissues the session in its own format, so nobody is signed out. Fallback, if the spike shows otherwise: one forced re-login, documented in the release notes. API keys (Ed25519 bearer) are unaffected either way.
Keep env var names (`NEXTAUTH_URL`, `NEXTAUTH_SECRET`, `GOOGLE_*`) so existing `.env.local`/pm2 setups keep working; alias in docs only. `NEXTAUTH_SECRET` is load-bearing beyond sessions: it keys the stateless recovery challenges (`lib/recoverChallenge.ts`) and the decoy salts (`/api/auth/salt`). It must not be rotated or re-derived as part of the migration.

### D4. Public pages: server-rendered HTML, not SPA routes
`/blog/*`, `/discover`, `/share/*` are public, indexable, and carry Open Graph metadata; an SPA would regress that. They stay server-rendered, by the new server, using `react-dom/server` `renderToString` on the *same* components where they are presentational, plus a tiny HTML shell. URLs identical. Alternative (plain template strings) is acceptable if the components turn out to drag in client-only code; decide in Phase 4 after a spike.

### D5. PWA: `vite-plugin-pwa` (Workbox), same strategies
Port the four `runtimeCaching` rules 1:1: `/api/` NetworkOnly (non-negotiable; AGENTS.md: note content is *not* service-worker cached), navigations NetworkFirst 5 s (`pages`, 32 entries, 7 days), hashed assets CacheFirst (`next-static` → `/assets/`, 256 entries, 30 days), images/fonts StaleWhileRevalidate (`static-assets`). Keep `register: true`, `skipWaiting: true`, and SW disabled in development. Asset path `/_next/static/` → `/assets/`. `customization/customization.js` still runs after the build and must patch the manifest that `vite-plugin-pwa` emits. Add an explicit test that an offline cold reload renders the shell (Gherkin 13 covers it; it needs a production build).

### D6. `/mcp` proxy moves from build-time rewrite to a runtime route
Today changing `MCP_PORT` needs a rebuild. In the new server it is a runtime reverse-proxy mounted only when `MCP_PORT` is set at start. Strictly an improvement; behaviour (same paths, `x-tinker-remote-mcp` handling by the MCP service) is unchanged. `proxy.ts` whitelisting for `/mcp` becomes a middleware rule.

### D7. Script names and ports do not change
`bun run dev|build|start|start:80|pm2:*|pm2:mcp:*|mcp:build|setup|cli|test|migrate-schema|reset-password|server-key|loadtest*` keep their names; dev server still listens where `--port` says (3097 for tests). Gherkin conventions, Stagehand and pm2 recipes keep working. `dev` runs Vite (client) + the server with proxying; `start` runs one process. Until the SPA exists (Phases 1–2), `dev` stays `next dev`, because the Stagehand harness starts the full app through it; the new server runs as `dev:server`.

### D8. Desktop local mode is a *backend swap*, not a second app
The editor must not know whether a note lives on a server or on disk. Phase 6 introduces `NotesBackend` (list/read/write/rename/delete/mkdir/media/search/manifest); `HttpBackend` wraps today's `fetch` calls; `LocalFsBackend` talks to Electron's main process over a typed IPC. Everything above that line (editor, tree, tabs, search, sort) is shared. Offline sync/mutation queue only applies to `HttpBackend`.

### D9. Local mode code lives only in `desktop/`; the web app never contains it
The desktop renderer is the shared SPA plus desktop-only additions, and only the shared part is shared. The local editor is a desktop feature, not a hidden web feature.
- **Shared code** (root `src/`, `components/`, `hooks/`, `store/`, `lib/`) knows nothing about Electron: it never imports `electron`, anything under `desktop/`, or the preload bridge (`window.tinkerDesktop`), and has no `isElectron` branches. It exposes two seams: `NotesBackend` (D8) and an **`AppHost`** registry: extra backends, sidebar panes, menu commands, file-open handlers, settings sections, a title provider, and an image-paste handler (the editor's `useMediaUpload` default posts to `/api/media`; Local mode saves next to the note). The web entry mounts the app with the default host (`HttpBackend` only).
- **`desktop/` owns** the main process, the preload, its own renderer entry (`desktop/src/renderer/main.tsx`) that mounts the shared app with a `desktopHost`, `LocalFsBackend`, all Local mode UI (Open File/Folder, recents, "changed on disk" bar, Reveal in Explorer, Save As), the `local-media://` handler, the Local pane and drag-to-vault UI, and desktop login.
- **When desktop needs a shared component to behave differently**, add a seam (prop, slot, capability or `AppHost` entry) in shared code; never fork the component into `desktop/` and never branch on the runtime.
- **Enforced:** a CI check fails if shared directories import from `desktop/` or `electron`, and if the web `dist/` contains a desktop marker (`LocalFsBackend`, `tinkerDesktop`). The web build therefore cannot offer "Open local file", even by accident.
- **Local mode reuses the whole editor and needs nothing else.** WYSIWYG, code mode, toolbar, tabs, tree, search, settings and autosave are the same components as on the web. Local mode is a plain editor: no login, no encryption, no network. Auth (`useSession`, `UnlockGate`) and the keyring belong to the connected (`HttpBackend`) side and are never mounted for Local mode.
- Alternative rejected: keep `LocalFsBackend` in shared code behind a runtime check. That ships the code to every browser, invites `isElectron` branches in components, and makes the web build's surface depend on a flag.

## 4. Electron design constraints

- **Security first.** `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`, a single typed `contextBridge` API, strict CSP, navigation locked to the app origin, `shell.openExternal` only for `https:`. The renderer never gets raw `fs`; the main process validates every path (must be inside an opened file/folder/workspace the user granted).
- **Loading.** Production: custom `app://` protocol serving the built SPA (not `file://`: service worker, IndexedDB and `fetch` behave properly; the SW is disabled in Electron, it adds nothing). Dev: Vite dev server URL.
- **Two modes in one window.** *Local* (no account, no server, files on disk) and *Connected* (a vault on a server). A local file can be dragged into the connected vault. The user can run Local only and never see a login.
- **Connected auth.** Reuse the CLI browser-login protocol (`connected-lib/src/cliAuth.ts`): the app registers its own Ed25519/X25519 keys, the server never sees a private key, the desktop app holds a `tnk_…` credential in the OS keychain (`safeStorage`), and requests are signed bearer assertions made in the main process. For an encrypted vault the renderer still unlocks with the Vault Password via the existing keyring; the device wrap makes later launches silent. Decision to confirm in Phase 9: signing in the main process (key never in renderer) vs the renderer using cookie auth against a remote origin (CORS and `SameSite` friction). Recommendation: main process.
- **Embedded server (optional).** The same `server/` can run in a utility process on `127.0.0.1` with a per-launch random secret, giving a "my notes on this laptop" vault with the full feature set (publish, share, search) without a remote server. Phase 7 builds the shell to work without it; Phase 8 decides whether Local mode needs it (recommendation: no, Local mode is plain files; the embedded server is a later add-on, not a dependency).
- **File association.** `.md`, `.markdown`, optionally `.html`/`.htm`. Windows/Linux: file path in `argv` plus `second-instance`; macOS: `open-file` event (fires before `ready`, must be queued). One window per file vs one window with tabs: tabs (the app already has `openTabs`).

## 5. HTML view and inline editing

Rendering untrusted HTML is the risk, not the feature.

- **Render** in a sandboxed `<iframe srcdoc>` with `sandbox=""` (no scripts, no same-origin, no forms, no popups) and a CSP `default-src 'none'; img-src data: blob: <app media>; style-src 'unsafe-inline'`. Scripts are *never* run in the default view. An explicit per-file "Run scripts" toggle is out of scope for v1.
- **Three modes**, like Markdown's view/code: *Rendered*, *Source* (CodeMirror `lang-html`), *Edit* (inline).
- **Inline edit** = the iframe document in `contentEditable`/designMode with a restricted toolbar (bold/italic/link/heading/list, text edits). Safe-to-edit check up front: no `<script>`, no inline event handlers, no `<template>`/shadow DOM, well-formed enough to parse; otherwise Edit is disabled with a reason and Source remains. Saving serialises the *original parse tree with only the edited text/inline nodes patched* rather than `outerHTML` of a browser-normalised DOM, so `<head>`, doctype, comments, attribute order and whitespace survive. A round-trip test corpus guards this.
- **Vault integration.** `.html` becomes a first-class note type next to `.md` (tree, search, rename, encrypted envelope, recycle bin). The file tree and `fileCache` currently exclude non-`.md`; that filter becomes a registry of editable extensions. HTML is **not** publishable/shareable in v1 (the declassified-publish path serves markdown; shipping arbitrary HTML publicly is its own XSS review).
- **Encrypted vaults:** an envelope is opaque to the server regardless of extension; the `.html` file on disk is the envelope, the decrypted text is HTML. No new crypto.

## 6. What must not change (acceptance invariants)

REST paths, methods, status codes and `error` strings; `.vault.json`, `.users.json`, `.api-keys.json`, `.auth.json`, `.blog.json`, `.app-state.json`, `.audit.json` formats; envelope format; `tnk_` token; CLI and MCP behaviour; `ORGANIZER_DIR` semantics; the URLs `/editor`, `/blog/*`, `/discover`, `/share/*`, `/cli-auth`, `/reset`, `/register`; IndexedDB schema (`tinker-note-docs`); localStorage keys.

## 7. Risks

| Risk | Mitigation |
|---|---|
| A handler depends on a Next-only behaviour (caching headers, streaming, `after()`, body size limits) | Phase 0 greps `next/*` usage per handler; Phase 1 runs `api-tests` per route family; explicit body-size limit parity (media upload up to ~100 MB) |
| Phase 1 server cannot see cookie sessions (`getServerSession` needs Next's request scope) | Cookie bridge via `next-auth/jwt` `decode()` until Phase 2 (D2) |
| Auth rewrite locks people out | Dual-run: own session layer lands behind a flag in Phase 2 while next-auth still serves; password lockout state (`.auth.json`) is untouched |
| Service worker regresses offline silently | Production-build offline test in the parity gate; keep `skipWaiting` behaviour; version the SW cache names |
| SSR pages lose OG tags/SEO | Snapshot test of `<head>` for blog/share before and after |
| `bun` vs Node differences in Electron | Server code stays Node-API-only (no `Bun.*` in handlers); Bun only in scripts |
| Desktop file access = new attack surface | Path allow-list in main, no renderer `fs`, tests for traversal and symlink escape |
| HTML inline editor corrupts a file | Refuse unsafe docs, patch don't re-serialise, round-trip corpus, auto-backup to the recycle bin before the first save of a session |
| Scope creep | Phases 6–11 are separable releases; the migration (0–5) must be shippable alone |
