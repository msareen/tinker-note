# Phase 3 — Vite SPA client

**Goal:** the editor and every app page run as a Vite + React Router SPA with no `next/*` import.

## Scope
New `src/` entry (`index.html`, `main.tsx`, `routes`), existing `components/`, `hooks/`, `store/`, `lib/` reused in place (path aliases keep `@/…` imports working). Pages: `/editor`, `/login`, `/register`, `/reset`, `/cli-auth`, `/signup`, `/signup/complete`, `/pending`, `/`.

## Tasks
1. Vite config: React plugin, `@` alias from `tsconfig`, Tailwind 3 via the existing PostCSS config, `define` for `NEXT_PUBLIC_APP_VERSION` (→ `import.meta.env`), dev proxy `/api` and `/mcp` to the server, `build.target` matching today's supported browsers.
2. Mechanical replacements (codemod + review): `next/link` → React Router `Link` (7), `next/navigation` (`useRouter/usePathname/useSearchParams/redirect`) → router hooks (13), `next/dynamic` → `React.lazy` + `Suspense` (2 files, `AppShellDesktop`/`AppShellMobile`: `EditorPane`, `WysiwygPane`, `EditorAiDock`, `TreeAiDock`, all `ssr: false`), `next/font/google` → self-hosted `@fontsource` (also removes a build-time network fetch), `next/script` → a plain tag/effect, `next/image` → `<img>`.
3. Remove `'use client'` directives (harmless but noise); watch for code that assumed SSR safety (`typeof window`) and for hydration-only workarounds that can now be deleted.
4. Routes: `/` session-aware redirect (was `app/page.tsx`), `/editor` keeps the `UnlockGate` + `EditorContent` split exactly (it exists to delay the mount-time fetches, see AGENTS.md), transient query string from `useAppShellCore` preserved, `/editor/<path>` stays a 404, `/blog` → `/discover` handled server-side (Phase 4).
5. **PWA** (D5): `vite-plugin-pwa` with the same four runtime caching rules; `/api/` NetworkOnly; navigations NetworkFirst 5 s; `/assets/` CacheFirst; images/fonts StaleWhileRevalidate; manifest and icons moved verbatim; keep `node customization/customization.js` as the post-build step, and make it patch the manifest the plugin emits; Web Share Target entry points at `/share-target` (server, Phase 4). Version the cache names.
6. Error and 404 pages, metadata (`<title>`, theme-color) previously from `app/layout.tsx`, and whatever `app/editor/layout.tsx` provides, moved to a route layout.
7. Dev ergonomics: `bun run dev` switches from `next dev` to Vite + server here (Next stays available as `dev:next` until Phase 5); HMR for the editor must not drop unsaved state in a way that loses text (auto-save timers, `activeTabPath`).
8. Keep a production-build smoke: load `/editor`, unlock, open/save a note, go offline, reload (shell renders), come back online (sync drains).

## Acceptance
- No `next*` import under `components/ hooks/ store/ lib/ src/` (CI grep).
- Stagehand `@smoke` and suites 01, 10 pass at baseline; Gherkin 10–12 `@ui` equal baseline.
- Bundle size of the editor chunk ≤ baseline +5%; first load not slower (Phase 0 numbers).
- Offline cold-reload scenario passes on a production build; SW never caches `/api/*`.

## Regression
Add `E2E_TARGET` to the Stagehand harness (`web-dev`, `web-prod`, `next`); run the SW/offline scenarios on `web-prod` only; replace Next-specific wording and `_next/static` URLs in the Gherkins. All suites run on both `next` and `web-dev` until Phase 5 and results are diffed (`testing.md` §4).

## Rollback
Next app untouched until Phase 5; delete `src/`.

## Open questions
- Route-level code splitting boundaries (editor vs auth pages) to keep the login page light.
